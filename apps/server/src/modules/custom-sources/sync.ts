import {
  CUSTOM_LIMITS,
  type CustomErrorCode,
  cleanText,
  cleanUrl,
  dateToDay,
  type FeedConfig,
  type GitPathConfig,
  type IncomingMark,
  isPolled,
  type JsonUrlConfig,
  planMarks,
  planSync,
  type StoredRef,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { enqueue, type JobHandler } from '../../jobs.ts';
import { getApp } from '../../services/apps.ts';
import { reportFailure, reportStep, reportTotal } from '../../services/job-progress.ts';
import type { RepoContext } from '../../services/repositories.ts';
import { type FeedNet, feedMarks, readFeed, readGit, readJsonUrl } from './read.ts';
import {
  countMarks,
  countPoints,
  deleteMarksById,
  getSource,
  insertMark,
  knownRefs,
  rereadMark,
  type SourceRow,
  saveSyncOutcome,
  storedPointDays,
  storedRefs,
  upsertPoint,
} from './store.ts';

/**
 * The sync of a polled source (docs/adr/0078-custom-sources.md): one job per source, a few hours apart (schedule.ts), and by hand (`force`).
 *
 * THE DATA RULE: what is stored is not read again because it is old. A source declares a trailing window (git 7 days, feed 3, ingest 0); a sync reads only from
 * `window` days before the last good sync (`planSync`, core), a row older than that is final (`planMarks`), and only a forced refresh (or the first sync) reads
 * everything, bounded by the caps. Rows keep their fetch date. A failed read changes nothing but the error code, and does not move the clock of the window.
 * A `json_url` source (docs/adr/0083-custom-series.md) has no window at all: a read writes ONLY the server's current day, and a day already past is final.
 */

export type CustomSourcesContext = {
  db: Database;
  now: () => number;
  repo: RepoContext;
  feedNet?: FeedNet | undefined;
};

export type SyncSummary = {
  mode: 'full' | 'window';
  /** Marks (commits passing the filter, feed items) the read brought. */
  read: number;
  inserted: number;
  updated: number;
  /** Git marks the history no longer holds (rewritten away): deleted. */
  gone: number;
  /** Marks of a final day that were already stored and were left as they are. */
  untouched: number;
  /** A cap cut the read (the first read of a git source, a feed over its item cap, a source over its mark cap). */
  truncated: boolean;
  cap: number | null;
  /** Commits Kiln could not say anything about (git's shallow boundary): left out, never guessed. */
  unknown: number;
  /** Feed answered `304 Not Modified`: nothing to read. */
  notModified: boolean;
};

export type SyncResult =
  | { ok: true; summary: SyncSummary }
  | { ok: false; code: CustomErrorCode | 'not_found' | 'disabled' | 'not_polled' };

const SYSTEM = { type: 'system' as const, id: 'custom-sources' };

export async function syncSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; sourceId: string; force?: boolean },
): Promise<SyncResult> {
  const { db } = ctx;
  const source = await getSource(db, input.workspaceId, input.sourceId);
  if (!source) return { ok: false, code: 'not_found' };
  if (!isPolled(source.type)) return { ok: false, code: 'not_polled' };
  if (!source.enabled) return { ok: false, code: 'disabled' };
  const at = ctx.now();
  reportTotal(2);
  reportStep('read');
  const done = await run(ctx, source, input.force === true, at);
  if (!done.ok) {
    reportFailure(done.code);
    await saveSyncOutcome(db, source.workspaceId, source.id, {
      at,
      errorCode: done.code,
      truncated: source.truncated,
    });
  }
  return done;
}

async function run(
  ctx: CustomSourcesContext,
  source: SourceRow,
  force: boolean,
  at: number,
): Promise<SyncResult> {
  const { db } = ctx;
  const plan = planSync({
    type: source.type,
    windowDays: source.windowDays,
    lastDay: source.lastSyncAt === null ? null : dateToDay(source.lastSyncAt),
    force,
  });
  if (plan.mode === 'none') return { ok: false, code: 'not_polled' };
  if (source.type === 'json_url') return runJson(ctx, source, plan.mode, at);
  let incoming: IncomingMark[] = [];
  let truncated = false;
  let cap: number | null = null;
  let unknown = 0;
  let notModified = false;
  let reconcile = false;
  let state: SourceRow['syncState'] | undefined;
  let stored: StoredRef[];
  const idOf = new Map<string, string>();
  const via = source.type === 'git_path' ? ('git' as const) : ('feed' as const);

  if (source.type === 'git_path') {
    const app = await getApp(db, source.workspaceId, source.appId);
    if (!app) return { ok: false, code: 'unexpected' };
    const read = await readGit(ctx.repo, {
      workspaceId: source.workspaceId,
      appRepositoryId: app.repositoryId ?? null,
      config: source.config as GitPathConfig,
      plan,
      actor: SYSTEM,
    });
    if (!read.ok) return read;
    incoming = read.marks;
    truncated = read.truncated;
    cap = read.truncated ? read.cap : null;
    unknown = read.unknown;
    reconcile = true;
    // A read cut by its cap says nothing about days older than what it reached: those rows are out of reach, not gone.
    const from = plan.mode === 'window' ? plan.from : (read.oldestDay ?? undefined);
    const rows = await storedRefs(db, source.workspaceId, source.id, from ? { from } : {});
    // What the read brought that is older than the window is looked up too: a source that lists an old commit again (GitHub ignoring `since`) must find it stored.
    const known = await knownRefs(
      db,
      source.workspaceId,
      source.id,
      incoming.map((m) => m.ref),
    );
    const byRef = new Map(rows.map((r) => [r.ref, r]));
    for (const [ref, k] of known)
      if (!byRef.has(ref)) byRef.set(ref, { id: k.id, ref, day: k.day, deleted: k.deleted });
    for (const r of byRef.values()) idOf.set(r.ref, r.id);
    stored = [...byRef.values()];
  } else {
    const read = await readFeed(ctx.feedNet ?? {}, source.config as FeedConfig, source.syncState);
    if (!read.ok) return read;
    state = read.state;
    if (read.feed === null) {
      notModified = true;
      stored = [];
    } else {
      incoming = feedMarks(read.feed).map((m) => ({
        ...m,
        title: cleanText(m.title, CUSTOM_LIMITS.title),
        url: cleanUrl(m.url),
      }));
      truncated = read.feed.truncated;
      cap = read.feed.truncated ? CUSTOM_LIMITS.feedItems : null;
      const known = await knownRefs(
        db,
        source.workspaceId,
        source.id,
        incoming.map((m) => m.ref),
      );
      for (const [ref, k] of known) idOf.set(ref, k.id);
      stored = [...known.entries()].map(([ref, k]) => ({ ref, day: k.day, deleted: k.deleted }));
    }
  }

  reportStep('store');
  const plan2 = planMarks({ stored, incoming, plan, reconcile });
  const counts = await countMarks(db, source.workspaceId, source.id);
  const room = Math.max(CUSTOM_LIMITS.marksPerSource - counts.total, 0);
  const insert = plan2.insert.slice(0, room);
  const overCap = plan2.insert.length > insert.length;
  await db.transaction(async (tx) => {
    for (const m of insert)
      await insertMark(
        tx,
        {
          workspaceId: source.workspaceId,
          appId: source.appId,
          sourceId: source.id,
          day: m.day,
          at: m.at,
          ref: m.ref,
          title: via === 'git' ? null : m.title,
          url: m.url,
          label: m.label,
          via,
        },
        at,
      );
    for (const m of plan2.update) {
      const id = idOf.get(m.ref);
      if (id) await rereadMark(tx, source.workspaceId, id, { ...m, via }, at);
    }
    const goneIds = plan2.gone.flatMap((ref) => {
      const id = idOf.get(ref);
      return id ? [id] : [];
    });
    if (goneIds.length > 0) await deleteMarksById(tx, source.workspaceId, goneIds);
    await saveSyncOutcome(tx, source.workspaceId, source.id, {
      at,
      errorCode: null,
      truncated: truncated || overCap,
      ...(state !== undefined ? { state } : {}),
    });
  });
  return {
    ok: true,
    summary: {
      mode: plan.mode,
      read: incoming.length,
      inserted: insert.length,
      updated: plan2.update.length,
      gone: plan2.gone.length,
      untouched: plan2.untouched,
      truncated: truncated || overCap,
      cap: overCap ? CUSTOM_LIMITS.marksPerSource : cap,
      unknown,
      notModified,
    },
  };
}

/**
 * A `json_url` read: one number from the address, written as the value of TODAY (the server's UTC day) and nothing else. Today's point is replaced by a later
 * read of the day (the count moves); a day behind today is final: a sync never writes, rewrites or deletes it. Over the ceiling a new day is not stored and
 * the source says it was cut.
 */
async function runJson(
  ctx: CustomSourcesContext,
  source: SourceRow,
  mode: 'full' | 'window',
  at: number,
): Promise<SyncResult> {
  const { db } = ctx;
  const read = await readJsonUrl(ctx.feedNet ?? {}, source.config as JsonUrlConfig);
  if (!read.ok) return read;
  reportStep('store');
  const day = dateToDay(at);
  const known = (await storedPointDays(db, source.workspaceId, source.id, [day])).has(day);
  const full =
    !known &&
    (await countPoints(db, source.workspaceId, source.id)) >= CUSTOM_LIMITS.pointsPerSource;
  await db.transaction(async (tx) => {
    if (!full)
      await upsertPoint(
        tx,
        {
          workspaceId: source.workspaceId,
          appId: source.appId,
          sourceId: source.id,
          day,
          value: read.value,
          via: 'poll',
        },
        at,
        { takeOver: true },
      );
    await saveSyncOutcome(tx, source.workspaceId, source.id, {
      at,
      errorCode: null,
      truncated: full,
    });
  });
  return {
    ok: true,
    summary: {
      mode,
      read: 1,
      inserted: full || known ? 0 : 1,
      updated: known ? 1 : 0,
      gone: 0,
      untouched: 0,
      truncated: full,
      cap: full ? CUSTOM_LIMITS.pointsPerSource : null,
      unknown: 0,
      notModified: false,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The job

export const CUSTOM_SYNC_QUEUE = 'custom_sources.sync';

export type CustomSyncPayload = {
  workspaceId: string;
  /** The app the source belongs to (the activity panel shows it). */
  appId: string;
  sourceId: string;
  force?: boolean;
  requestedBy: string;
};

const isPayload = (v: unknown): v is CustomSyncPayload =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as CustomSyncPayload).workspaceId === 'string' &&
  typeof (v as CustomSyncPayload).sourceId === 'string';

/** The worker's handler: one source. A failed read is recorded on the source (a code) and is not a job failure: the next tick tries again. */
export function createCustomSyncHandler(ctx: CustomSourcesContext): JobHandler {
  return async (payload) => {
    if (!isPayload(payload)) return;
    await syncSource(ctx, {
      workspaceId: payload.workspaceId,
      sourceId: payload.sourceId,
      force: payload.force === true,
    });
  };
}

/** Queues a read of one source now (a person pressed refresh, or a source was just made). */
export async function queueSourceSync(
  db: Database,
  source: Pick<SourceRow, 'id' | 'workspaceId' | 'appId'>,
  options: { now: number; force?: boolean; requestedBy: string },
): Promise<void> {
  const payload: CustomSyncPayload = {
    workspaceId: source.workspaceId,
    appId: source.appId,
    sourceId: source.id,
    ...(options.force ? { force: true } : {}),
    requestedBy: options.requestedBy,
  };
  await enqueue(db, CUSTOM_SYNC_QUEUE, payload, { now: options.now });
}
