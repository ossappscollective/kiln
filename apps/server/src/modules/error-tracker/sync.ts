import {
  type AnalyticsPoint,
  type DailySeries,
  type IssueCountRequest,
  type TrackerAdapter,
  TrackerError,
  type TrackerIssue,
  type TrackerProjectRef,
} from '@kiln/connectors';
import {
  type ActorType,
  addDays,
  crashKindOf,
  dateToDay,
  resolveTrackerReleases,
  supports,
  TRACKER_BACKFILL_DAYS,
  TRACKER_COUNT_ISSUES,
  TRACKER_COUNT_LOOKBACK_DAYS,
  TRACKER_COUNT_WINDOW_DAYS,
  type TrackerCapabilities,
  trackerReleaseOwner,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { enqueue, type JobHandler } from '../../jobs.ts';
import { getApp, type ManagedApp } from '../../services/apps.ts';
import { recordAudit } from '../../services/audit.ts';
import {
  jobProgress,
  reportAdvance,
  reportFailure,
  reportStep,
  reportTotal,
} from '../../services/job-progress.ts';
import { type Failure, failure, type Outcome } from '../../services/repositories.ts';
import { upsertPoints } from '../analytics/store.ts';
import { storeReleases } from '../release-links/service.ts';
import { failureCode, trackerFailure, trackerFor } from './client.ts';
import type { TrackerNet } from './net.ts';
import * as store from './store.ts';

/**
 * The sync of one app's tracker project (docs/adr/0075-error-tracker.md): one `error_tracker.sync` job per connected app once a day, and on demand. Read only toward
 * the tracker. Steps (reported to the activity panel, ADR 0070): `projects` (the token still works, what the backend can give), `releases`, `series` (the daily crash
 * numbers), `issues`, `counts` (the events per day of the biggest new issues, docs/adr/0079-tracker-daily-counts.md).
 *
 * - Incremental by day: the series is read from two days before the newest day stored (a day is restated by the tracker as events arrive), or from 30 days back (90 on
 *   Sentry, whose release health is cheap) the first time. The numbers go to `analytics_daily` as source `error_tracker`, the day of the sync as processing date.
 * - The lag: the tracker's numbers are fresh (the newest day is today, partial until the next sync), while the stores' are two to five days late.
 * - What is stored: ids, counts, dates and short names. The title of an issue is capped at 200 characters. No stack trace, event payload or user.
 * - A failure is recorded as a CODE (never the tracker's text) and counted; the scheduler backs off by it. The `counts` step is the exception: it runs after everything else
 *   was stored, and its failure is its own recorded code (`app_tracker_links.daily_counts_error`); the sync stays a success.
 */

export const TRACKER_SYNC_QUEUE = 'error_tracker.sync';
export const TRACKER_SYNC_PURPOSE = 'error_tracker.sync';
export const SENTRY_BACKFILL_DAYS = 90;
/** The days a sync reads again behind the newest day it stored (the tracker restates a day as events arrive). */
export const RESTATE_DAYS = 2;
/** The issues read per sync: the biggest, the newest, and what was seen since the last read. */
export const TOP_ISSUES = 25;
export const NEW_ISSUES = 50;
export const RECENT_ISSUES = 100;
/** Issues whose first release the list did not say are read one by one, at most this many a sync. */
export const MAX_ISSUE_DETAILS = 10;

type Actor = { type: ActorType; id: string };

export type TrackerContext = {
  db: Database;
  masterKey: Buffer;
  now: () => number;
  net?: TrackerNet | undefined;
};

export type TrackerSyncResult = {
  releases: { read: number; linked: number; ignored: number; unmatched: number };
  series: {
    kind: 'crash_free' | 'crash_events' | 'none';
    from: string | null;
    to: string | null;
    points: number;
    notes: string[];
  };
  issues: { stored: number };
  /** The events per day step: `ok`, `not_available` (the backend cannot give them), or `failed` with the code. Its failure does not fail the sync. */
  dailyCounts: CountsReading;
  syncedAt: number;
};

export type CountsReading = {
  state: 'ok' | 'not_available' | 'failed';
  /** Issues asked, days written, and the window that was read again; zero when nothing was asked. */
  issues: number;
  days: number;
  code: string | null;
  notes: string[];
};

/** Everything one read of one app needs, so the steps take one argument. */
type Run = {
  db: Database;
  workspaceId: string;
  app: ManagedApp;
  link: store.TrackerLink;
  adapter: TrackerAdapter;
  at: number;
};

const refOf = (l: store.TrackerLink): TrackerProjectRef => ({
  organization: l.organization,
  projectId: l.projectId,
  projectSlug: l.projectSlug,
  environment: l.environment,
});

export type SyncInput = {
  workspaceId: string;
  appId: string;
  actor: Actor;
  trigger: 'manual' | 'job';
  /** Read the events per day of the issues from the start of the available range again, settled days included (the only way past the rule that old days are final). */
  refreshDailyCounts?: boolean | undefined;
};

/** One sync of one app. The route has already checked the right and counted the request against its budget. */
export function syncTracker(
  ctx: TrackerContext,
  input: SyncInput,
): Promise<Outcome<{ result: TrackerSyncResult }>> {
  return jobProgress.track(
    {
      workspaceId: input.workspaceId,
      kind: 'error_tracker_sync',
      appId: input.appId,
      now: ctx.now,
    },
    async () => {
      const done = await readTracker(ctx, input);
      if (!done.ok) reportFailure(failureCode(done));
      return done;
    },
  );
}

async function readTracker(
  ctx: TrackerContext,
  input: SyncInput,
): Promise<Outcome<{ result: TrackerSyncResult }>> {
  const { db } = ctx;
  const workspaceId = input.workspaceId;
  const app = await getApp(db, workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  if (!supports(app.platform, 'errorTrackerApi'))
    return failure(422, 'not_supported', 'This app cannot use an error tracker.');
  const link = await store.getLink(db, workspaceId, app.id);
  if (!link)
    return failure(404, 'not_linked', 'This app is not connected to an error tracker.', {
      code: 'tracker.notLinked',
    });
  const at = ctx.now();
  await store.recordAttempt(db, workspaceId, app.id, at);
  const failed = async (f: Failure): Promise<Failure> => {
    await store.recordFailure(db, workspaceId, app.id, at, failureCode(f));
    return f;
  };

  const opened = await trackerFor(db, ctx.masterKey, workspaceId, link.credentialId, ctx.net, {
    actor: input.actor,
    purpose: TRACKER_SYNC_PURPOSE,
    now: at,
  });
  if (!opened.ok) return failed(opened);
  const run: Run = { db, workspaceId, app, link, adapter: opened.adapter, at };
  reportTotal(5);
  try {
    // 1. projects: the token still works and says what the backend can give.
    reportStep('projects');
    const probe = await run.adapter.probe();
    const kind = crashKindOf(probe.capabilities);
    reportAdvance('releases');

    // 2. releases: the names the tracker lists, linked to the store versions by the naming rules.
    const releases = await readReleases(run);
    reportAdvance('series');

    // 3. the daily crash numbers.
    const series = await readSeries(run, kind, releases);
    reportAdvance('issues');

    // 4. the issues: the biggest, the newest, and what was seen since the last read.
    const issues = await readIssues(run, probe.capabilities);
    reportAdvance('counts');

    // 5. the events per day of the biggest new issues. Its failure is its own code: the rest of the sync is already stored.
    const counts = await readCounts(run, probe.capabilities, input.refreshDailyCounts === true);
    reportAdvance();

    await store.recordSuccess(db, workspaceId, app.id, {
      at,
      lastSeriesDay: series.to,
      capabilities: probe.capabilities,
      trackerVersion: probe.version,
      seriesKind: kind,
      projectName: link.projectName,
    });
    if (input.trigger === 'manual') {
      await recordAudit(db, {
        workspaceId,
        actor: input.actor,
        action: 'error_tracker.sync',
        target: { type: 'app', id: app.id },
        detail: {
          appId: app.id,
          releases: releases.read,
          linked: releases.linked,
          points: series.points,
          issues: issues.stored,
          dailyCountDays: counts.days,
        },
        at,
      });
    }
    return {
      ok: true,
      result: {
        releases: {
          read: releases.read,
          linked: releases.linked,
          ignored: releases.ignored,
          unmatched: releases.unmatched,
        },
        series: {
          kind,
          from: series.from,
          to: series.to,
          points: series.points,
          notes: series.notes,
        },
        issues: { stored: issues.stored },
        dailyCounts: counts,
        syncedAt: at,
      },
    };
  } catch (error) {
    // The tracker's text never reaches a record: a code does.
    return failed(trackerFailure(error));
  }
}

// ---------------------------------------------------------------------------------------------
// Releases

type ReleaseReading = {
  read: number;
  linked: number;
  ignored: number;
  unmatched: number;
  /** Tracker release name to store version, for every name that was linked. */
  versionOf: Map<string, string>;
  /** The one name of each linked release a rate is read from (several spellings of a release are counted, not averaged). */
  bestNames: Set<string>;
};

async function readReleases(run: Run): Promise<ReleaseReading> {
  const { db, workspaceId, app, link, at } = run;
  const listed = await run.adapter.listReleases(refOf(link));
  const releases = await storeReleases(db, workspaceId, app.id);
  const stored = await store.linkedNames(db, workspaceId, app.id, app.platform);
  // A name already on a release link wins: its version and its name are left out of the resolver, then added back as they are.
  const keptVersions = new Set(stored.map((s) => s.version));
  const keptNames = new Set(stored.map((s) => s.name));
  const names = listed.map((r) => r.name);
  const resolution = resolveTrackerReleases({
    platform: app.platform,
    bundleId: app.identifier,
    releases: releases
      .filter((r) => !keptVersions.has(r.version))
      .map((r) => ({ version: r.version, build: r.build })),
    names: names.filter((n) => !keptNames.has(n)),
  });
  const matches = [
    ...resolution.matches.map((m) => ({
      version: m.version,
      name: m.name,
      alsoNames: m.alsoNames,
      confidence: m.confidence,
    })),
    ...stored
      .filter((s) => names.indexOf(s.name) !== -1)
      .map((s) => ({
        version: s.version,
        name: s.name,
        alsoNames: [] as string[],
        confidence: 'high' as const,
      })),
  ];
  const versionOf = new Map<string, string>();
  const confidenceOf = new Map<string, 'high' | 'medium' | 'low'>();
  for (const m of matches) {
    versionOf.set(m.name, m.version);
    confidenceOf.set(m.name, m.confidence);
    for (const n of m.alsoNames) {
      versionOf.set(n, m.version);
      confidenceOf.set(n, m.confidence);
    }
  }
  const ignored = new Set(resolution.ignored.map((i) => i.name));
  await store.replaceReleases(
    db,
    { workspaceId, appId: app.id, at },
    listed
      .filter((r) => !ignored.has(r.name))
      .map((r) => ({
        name: r.name,
        createdAt: r.createdAt,
        releasedAt: r.releasedAt,
        storeVersion: versionOf.get(r.name) ?? null,
        confidence: confidenceOf.get(r.name) ?? null,
      })),
  );
  await store.fillLinkNames(
    db,
    { workspaceId, appId: app.id, platform: app.platform },
    matches.map((m) => ({ version: m.version, name: m.name })),
  );
  return {
    read: listed.length,
    linked: matches.length,
    ignored: ignored.size,
    unmatched: resolution.unmatched.length,
    versionOf,
    bestNames: new Set(matches.map((m) => m.name)),
  };
}

// ---------------------------------------------------------------------------------------------
// The daily series

/** The days a sync asks for: from two days behind the newest day stored (or the backfill the first time) to today. */
export function seriesWindow(input: {
  today: string;
  lastSeriesDay: string | null;
  backfillDays: number;
}): { from: string; to: string } {
  const floor = addDays(input.today, -(input.backfillDays - 1));
  const from = input.lastSeriesDay ? addDays(input.lastSeriesDay, -RESTATE_DAYS) : floor;
  return { from: from < floor ? floor : from, to: input.today };
}

/**
 * The points of a series as analytics facts. A point with no release is the day's total; a point of a release is stored with the dimension `app_version` under the
 * store version the release is linked to (a release that is not linked is not split out: a wrong version is worse than none). Several names of one release are summed
 * for counts; for a rate only the best name is read (rates cannot be added). A split by version has a zero for each day of the read, so its line does not break.
 */
export function pointsOf(
  series: DailySeries,
  versionOf: ReadonlyMap<string, string>,
  bestNames: ReadonlySet<string>,
): AnalyticsPoint[] {
  const out: AnalyticsPoint[] = [];
  const counts = new Map<string, number>();
  const versions = new Set<string>();
  for (const p of series.points) {
    if (p.release === null) {
      out.push({ date: p.day, metric: p.metric, value: p.value });
      continue;
    }
    const version = versionOf.get(p.release);
    if (version === undefined) continue;
    if (series.kind === 'crash_events') {
      const key = `${p.day}\u0000${version}`;
      counts.set(key, (counts.get(key) ?? 0) + p.value);
      versions.add(version);
    } else if (bestNames.has(p.release)) {
      out.push({
        date: p.day,
        metric: p.metric,
        value: p.value,
        dimension: { type: 'app_version', value: version },
      });
    }
  }
  if (series.kind === 'crash_events' && series.covered) {
    for (const version of versions) {
      for (let d = series.covered.from; d <= series.covered.to; d = addDays(d, 1)) {
        out.push({
          date: d,
          metric: 'crash_events',
          value: counts.get(`${d}\u0000${version}`) ?? 0,
          dimension: { type: 'app_version', value: version },
        });
      }
    }
  }
  return out;
}

async function readSeries(
  run: Run,
  kind: 'crash_free' | 'crash_events' | 'none',
  releases: ReleaseReading,
) {
  const { db, workspaceId, app, link, at } = run;
  if (kind === 'none') return { from: null, to: null, days: 0, points: 0, notes: [] as string[] };
  const today = dateToDay(at);
  const window = seriesWindow({
    today,
    lastSeriesDay: link.lastSeriesDay,
    backfillDays: link.backend === 'sentry' ? SENTRY_BACKFILL_DAYS : TRACKER_BACKFILL_DAYS,
  });
  const series = await run.adapter.dailyCrashSeries(refOf(link), window);
  const points = pointsOf(series, releases.versionOf, releases.bestNames);
  await upsertPoints(
    db,
    {
      workspaceId,
      appId: app.id,
      platform: app.platform,
      source: 'error_tracker',
      processingDate: today,
      origin: 'sync',
      now: at,
    },
    points,
  );
  return {
    from: series.covered?.from ?? null,
    to: series.covered?.to ?? null,
    days: series.covered ? 1 : 0,
    points: points.length,
    notes: series.notes,
  };
}

// ---------------------------------------------------------------------------------------------
// Issues

/** Whether an issue belongs to this app: a tracker project can hold several apps, and the release names say whose an issue is. Unknown stays in. */
export function issueIsOfApp(
  issue: Pick<TrackerIssue, 'firstRelease' | 'lastRelease'>,
  app: Pick<ManagedApp, 'platform' | 'identifier'>,
): boolean {
  const target = { platform: app.platform, bundleId: app.identifier };
  const last = trackerReleaseOwner(issue.lastRelease, target);
  const first = trackerReleaseOwner(issue.firstRelease, target);
  return last !== 'no' && first !== 'no';
}

async function readIssues(run: Run, caps: TrackerCapabilities) {
  const { db, workspaceId, app, link, at } = run;
  const ref = refOf(link);
  const since = (link.lastSuccessAt ?? at - 30 * 86_400_000) - 86_400_000;
  const [top, fresh, recent] = await Promise.all([
    run.adapter.listIssues(ref, { sort: 'volume', pageSize: TOP_ISSUES, maxPages: 1 }),
    run.adapter.listIssues(ref, { sort: 'new', pageSize: NEW_ISSUES, maxPages: 1 }),
    run.adapter.listIssues(ref, { sort: 'recent', since, pageSize: RECENT_ISSUES, maxPages: 3 }),
  ]);
  const byId = new Map<string, TrackerIssue>();
  for (const i of [...recent.issues, ...fresh.issues, ...top.issues]) byId.set(i.id, i);
  const mine = [...byId.values()].filter((i) => issueIsOfApp(i, app));
  // A backend whose list does not say the first release (Sentry): the biggest issues are read one by one, a few a sync.
  if (caps.issue_releases !== 'yes') {
    let budget = MAX_ISSUE_DETAILS;
    for (const i of mine.sort((a, b) => b.events - a.events)) {
      if (budget <= 0) break;
      if (i.firstRelease !== null) continue;
      budget -= 1;
      try {
        const detail = await run.adapter.getIssue(ref, i.id);
        i.firstRelease = detail.firstRelease;
        i.lastRelease = detail.lastRelease ?? i.lastRelease;
      } catch (error) {
        if (error instanceof TrackerError && error.code === 'tracker_rate_limited') throw error;
        // One issue that cannot be read is left without a release; the rest go on.
      }
    }
  }
  const stored = await store.upsertIssues(
    db,
    { workspaceId, appId: app.id, platform: app.platform, at },
    mine.map((i) => ({
      trackerIssueId: i.id,
      shortId: i.shortId,
      title: i.title,
      firstRelease: i.firstRelease,
      lastRelease: i.lastRelease,
      firstSeen: i.firstSeen,
      lastSeen: i.lastSeen,
      // GlitchTip says `0` users on every issue: a backend that does not report users is null, never zero.
      users: caps.issue_users === 'no' ? null : i.users,
      events: i.events,
      level: i.level,
      status: i.status,
      permalink: i.permalink,
    })),
  );
  return { stored };
}

// ---------------------------------------------------------------------------------------------
// The events per day of an issue (docs/adr/0079-tracker-daily-counts.md)

/**
 * The days of one issue a sync asks for, by the data rule: a saved day is never read again just because it is old. An issue with nothing stored (or a forced refresh)
 * is read over the whole available range once; otherwise only the trailing window (`TRACKER_COUNT_WINDOW_DAYS` days ending today: a tracker restates a day as late
 * events arrive), widened back to the day after the newest stored day when a sync was missed, so a hole is filled and a settled day is not touched. Days older than the
 * range (`backfillDays`) are never asked for. Pure.
 */
export function countRange(input: {
  today: string;
  newestStored: string | null;
  backfillDays: number;
  refresh: boolean;
}): { from: string; to: string } {
  const floor = addDays(input.today, -(input.backfillDays - 1));
  if (input.refresh || input.newestStored === null) return { from: floor, to: input.today };
  const window = addDays(input.today, -(TRACKER_COUNT_WINDOW_DAYS - 1));
  const missed = addDays(input.newestStored, 1);
  const from = missed < window ? missed : window;
  return { from: from < floor ? floor : from, to: input.today };
}

async function readCounts(
  run: Run,
  caps: TrackerCapabilities,
  refresh: boolean,
): Promise<CountsReading> {
  const { db, workspaceId, app, link, at } = run;
  const none = (state: CountsReading['state'], code: string | null = null): CountsReading => ({
    state,
    issues: 0,
    days: 0,
    code,
    notes: [],
  });
  try {
    if (caps.issue_daily_counts === 'no') {
      await store.recordDailyCounts(db, workspaceId, app.id, {
        state: 'not_available',
        at,
        error: null,
      });
      return none('not_available');
    }
    const today = dateToDay(at);
    const backfillDays = link.backend === 'sentry' ? SENTRY_BACKFILL_DAYS : TRACKER_BACKFILL_DAYS;
    const issues = await store.listCountIssues(db, workspaceId, app.id, {
      firstSeenFrom: at - TRACKER_COUNT_LOOKBACK_DAYS * 86_400_000,
      limit: TRACKER_COUNT_ISSUES,
    });
    const ids = issues.map((i) => i.trackerIssueId);
    const newest = await store.newestCountDays(db, workspaceId, app.id, ids);
    const requests: IssueCountRequest[] = ids.map((issueId) => ({
      issueId,
      ...countRange({
        today,
        newestStored: newest.get(issueId) ?? null,
        backfillDays,
        refresh,
      }),
    }));
    const result = await run.adapter.issueDailyCounts(refOf(link), requests);
    if (result.state === 'not_available') {
      await store.recordDailyCounts(db, workspaceId, app.id, {
        state: 'not_available',
        at,
        error: null,
      });
      return none('not_available');
    }
    const asked = new Set(ids);
    const rows: store.IssueDayWrite[] = [];
    for (const i of result.issues) {
      // Only what was asked for: an answer for another issue, or a day outside the range of its request, is never written.
      if (!asked.has(i.issueId)) continue;
      const wanted = requests.find((r) => r.issueId === i.issueId);
      if (!wanted) continue;
      for (const c of i.counts)
        if (c.day >= wanted.from && c.day <= wanted.to && c.count >= 0)
          rows.push({ trackerIssueId: i.issueId, day: c.day, events: c.count });
    }
    const days = await store.upsertIssueDays(db, { workspaceId, appId: app.id, at }, rows);
    await store.recordDailyCounts(db, workspaceId, app.id, { state: 'ok', at, error: null });
    return { state: 'ok', issues: ids.length, days, code: null, notes: result.notes };
  } catch (error) {
    // The tracker's text never reaches a record: a code does. What was stored before stays; the sync itself succeeded.
    const code = failureCode(trackerFailure(error));
    await store
      .recordDailyCounts(db, workspaceId, app.id, { state: 'failed', at, error: code })
      .catch(() => undefined);
    return { ...none('failed', code) };
  }
}

// ---------------------------------------------------------------------------------------------
// The queue

export type TrackerSyncPayload = {
  workspaceId: string;
  appId: string;
  requestedBy: string;
  /** A manual sync that reads the events per day over the whole range again. */
  refreshDailyCounts?: boolean;
};

const isPayload = (v: unknown): v is TrackerSyncPayload =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as TrackerSyncPayload).workspaceId === 'string' &&
  typeof (v as TrackerSyncPayload).appId === 'string';

/** The worker's handler: one sync of one app, as the system. A failure is recorded by the sync itself, never thrown into the queue. */
export function createTrackerSyncHandler(ctx: TrackerContext): JobHandler {
  return async (payload) => {
    if (!isPayload(payload)) return;
    await syncTracker(ctx, {
      workspaceId: payload.workspaceId,
      appId: payload.appId,
      actor: { type: 'system', id: TRACKER_SYNC_QUEUE },
      trigger: 'job',
      refreshDailyCounts: payload.refreshDailyCounts === true,
    }).catch(() => undefined);
  };
}

export const DEFAULT_TRACKER_INTERVAL_MINUTES = 24 * 60;
export const MIN_TRACKER_INTERVAL_MINUTES = 60;
export const MAX_TRACKER_INTERVAL_MINUTES = 7 * 24 * 60;
const MINUTE = 60_000;

/** Minutes from KILN_TRACKER_INTERVAL_MINUTES to milliseconds; 0 stays 0 (off). Throws on a value out of range. */
export function trackerIntervalMs(minutes: number): number {
  if (minutes === 0) return 0;
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_TRACKER_INTERVAL_MINUTES ||
    minutes > MAX_TRACKER_INTERVAL_MINUTES
  ) {
    throw new Error(
      `The error tracker interval must be 0 (off) or from ${MIN_TRACKER_INTERVAL_MINUTES} to ${MAX_TRACKER_INTERVAL_MINUTES} minutes.`,
    );
  }
  return minutes * MINUTE;
}

export type TrackerQueueSummary = {
  queued: number;
  skipped: { recent: number; backoff: number; alreadyQueued: number; capped: number };
};

export type TrackerQueueOptions = {
  now: number;
  /** Milliseconds between syncs of one app; once a day by default. */
  intervalMs: number;
  perTick?: number;
  spacingMs?: number;
};

/** The wait after failures in a row: half an hour doubled for each, never more than the interval. */
export const backoffMs = (failures: number, intervalMs: number): number =>
  failures <= 0 ? intervalMs : Math.min(intervalMs, 30 * MINUTE * 2 ** Math.min(failures, 10));

/** Queues `error_tracker.sync` jobs for the apps that are due. Never reads a tracker itself. */
export async function queueTrackerSyncs(
  db: Database,
  options: TrackerQueueOptions,
): Promise<TrackerQueueSummary> {
  const { now, intervalMs } = options;
  const perTick = options.perTick ?? 10;
  const spacing = options.spacingMs ?? 5_000;
  const summary: TrackerQueueSummary = {
    queued: 0,
    skipped: { recent: 0, backoff: 0, alreadyQueued: 0, capped: 0 },
  };
  const links = await db.query(
    `SELECT l.app_id, l.workspace_id, l.last_attempt_at, l.last_success_at, l.consecutive_failures
       FROM app_tracker_links l
       JOIN apps a ON a.id = l.app_id AND a.workspace_id = l.workspace_id
       JOIN credentials c ON c.id = l.credential_id AND c.workspace_id = l.workspace_id AND c.kind = 'error_tracker'
      ORDER BY COALESCE(l.last_attempt_at, 0), l.created_at, l.app_id`,
  );
  const jobs = await db.query(
    "SELECT payload FROM jobs WHERE queue = ? AND status IN ('queued', 'running')",
    [TRACKER_SYNC_QUEUE],
  );
  const queued = new Set<string>();
  for (const job of jobs) {
    try {
      const p = JSON.parse(String(job.payload)) as Partial<TrackerSyncPayload> | null;
      if (typeof p?.appId === 'string') queued.add(p.appId);
    } catch {
      // A payload that is not JSON belongs to nobody we know.
    }
  }
  for (const l of links) {
    const id = String(l.app_id);
    const failures = Number(l.consecutive_failures ?? 0);
    const last = Number(l.last_attempt_at ?? 0);
    const wait = backoffMs(failures, intervalMs);
    if (last > 0 && now - last < wait) {
      if (failures > 0) summary.skipped.backoff++;
      else summary.skipped.recent++;
      continue;
    }
    if (queued.has(id)) {
      summary.skipped.alreadyQueued++;
      continue;
    }
    if (summary.queued >= perTick) {
      summary.skipped.capped++;
      continue;
    }
    const payload: TrackerSyncPayload = {
      workspaceId: String(l.workspace_id),
      appId: id,
      requestedBy: 'scheduler',
    };
    await enqueue(db, TRACKER_SYNC_QUEUE, payload, { now, runAt: now + summary.queued * spacing });
    queued.add(id);
    summary.queued++;
  }
  return summary;
}
