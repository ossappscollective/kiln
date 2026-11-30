import {
  addDays,
  checkpointState,
  dateToDay,
  evaluateCheckpoint,
  isTrackerMetricId,
  type LifecycleMetric,
  liveDayOf,
  offersRevert,
  planWatches,
  WATCH_CHECKPOINTS,
  type WatchCheckpoint,
  type WatchCheckpointResult,
  type WatchEventInput,
  type WatchMetric,
  type WatchOverlap,
  type WatchStatus,
  type WatchSubject,
  watchStatus,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { getApp, type ManagedApp } from '../../services/apps.ts';
import { emitEvent } from '../../services/events.ts';
import { reportAdvance, reportStep, reportTotal } from '../../services/job-progress.ts';
import { type Failure, failure } from '../../services/repositories.ts';
import { getSettings } from '../../services/workspace-settings.ts';
import { type Gathered, gatherLifecycle } from '../lifecycle/service.ts';
import {
  deleteWatch,
  insertSubject,
  insertWatch,
  type LoadedWatch,
  loadWatches,
  type StoredCheckpoint,
  saveCheckpoint,
  saveNext,
  setDismissed,
  setLiveDay,
} from './store.ts';

/**
 * Watches (docs/adr/0077-watches.md, Lifecycle phase L5). `runWatches` is one pass over one app, as a job: it records the changes that reached a store as
 * watches (`planWatches`, core), and reads each checkpoint whose data is final (`checkpointState`, `evaluateCheckpoint`: the maths of the timeline's impact).
 * Everything it reads is stored data (no store is contacted); everything it writes is the watch tables and, when a vital moved the wrong way, an event
 * that alerts follow from. A verdict never triggers an action.
 */

export type WatchesContext = { db: Database; now: () => number };

/** The workspace switch (`watches.enabled`, on by default). */
export async function watchesEnabled(db: Database, workspaceId: string): Promise<boolean> {
  const settings = await getSettings(db, workspaceId);
  return settings.values['watches.enabled'] !== false;
}

/** A checkpoint that became readable more than this many days ago is history (a backfill): it is stored and shown, but it raises no alert. */
export const ALERT_FRESH_DAYS = 3;

const sourceOfMetric = (g: Gathered, m: LifecycleMetric): string | null => {
  if (isTrackerMetricId(m.id)) return 'error_tracker';
  if (m.parts.length === 0) return 'rating_history';
  return (g.read.series.find((s) => s.id === m.parts[0])?.source as string | undefined) ?? null;
};

/** The vitals of the gathered read as the evaluator takes them. */
export function watchMetricsOf(g: Gathered): WatchMetric[] {
  return g.metrics.map((m) => ({
    id: m.id,
    kind: m.kind,
    unit: m.unit,
    values: m.values,
    denominators: m.denominators,
    latest: g.latestOf(m),
    delayDays: g.delayOf(m),
    source: sourceOfMetric(g, m),
  }));
}

export type PassSummary = {
  skipped: 'disabled' | null;
  recorded: number;
  joined: number;
  read: number;
  alerts: number;
};

const eventInputs = (g: Gathered): WatchEventInput[] =>
  g.all.map((e) => ({
    id: e.id,
    day: e.day,
    kind: e.kind,
    label: e.label,
    title: e.title,
    version: e.version,
    liveDay: liveDayOf(e, g.releaseDays),
    waitsForRelease: e.waitsForRelease,
    ...(e.custom
      ? {
          // A mark from outside: its source's own switch decides whether it is watched; the name of the source is the label (untrusted text, escaped by the screens).
          watch: e.custom.watch,
          sourceId: e.custom.sourceId,
          label: {
            code: 'customMark',
            params: { source: e.custom.sourceName, count: e.custom.count },
          },
        }
      : {}),
  }));

/**
 * One pass for one app: record, then read what is due. Steps for the activity panel: `record`, `read`. It never throws for the data it reads (a vital with no
 * data is "not enough data"); a failure of the database is the job's failure.
 */
export async function runWatches(
  ctx: WatchesContext,
  input: { workspaceId: string; appId: string },
): Promise<{ ok: true; summary: PassSummary } | Failure> {
  const { db } = ctx;
  const { workspaceId } = input;
  const app = await getApp(db, workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  if (!(await watchesEnabled(db, workspaceId)))
    return {
      ok: true,
      summary: { skipped: 'disabled', recorded: 0, joined: 0, read: 0, alerts: 0 },
    };
  reportTotal(2);
  reportStep('record');
  const at = ctx.now();
  const today = dateToDay(at);
  const before = await loadWatches(db, workspaceId, { appId: app.id });
  // Far enough back for the oldest watch that still has a checkpoint to read: its before window starts 28 days before it went live.
  const oldestOpen = before
    .filter(
      (w) =>
        w.liveDay !== null &&
        w.checkpoints.length < WATCH_CHECKPOINTS.length &&
        w.dismissedAt === null,
    )
    .reduce<string>(
      (acc, w) => (w.liveDay !== null && w.liveDay < acc ? w.liveDay : acc),
      addDays(today, -70),
    );
  const from = oldestOpen < addDays(today, -360) ? addDays(today, -360) : addDays(oldestOpen, -1);
  const g = await gatherLifecycle(ctx, {
    workspaceId,
    app,
    from,
    to: addDays(today, -1),
    days: 28,
  });
  const events = eventInputs(g);

  const plan = planWatches({
    events,
    existing: before.map((w) => ({
      id: w.id,
      liveDay: w.liveDay,
      subjectKeys: w.subjects.map((s) => s.key),
      evaluated: w.checkpoints.length,
    })),
    today,
  });
  const summary: PassSummary = { skipped: null, recorded: 0, joined: 0, read: 0, alerts: 0 };
  if (plan.create.length + plan.attach.length + plan.setLiveDay.length + plan.remove.length > 0) {
    await db.transaction(async (tx) => {
      // A waiting watch whose subjects moved elsewhere goes first: a subject belongs to one watch.
      for (const id of plan.remove) await deleteWatch(tx, id);
      for (const c of plan.create) {
        await insertWatch(tx, {
          workspaceId,
          appId: app.id,
          platform: app.platform,
          liveDay: c.liveDay,
          subjects: c.subjects,
          at,
        });
        summary.recorded += 1;
      }
      for (const a of plan.attach) {
        await insertSubject(tx, { id: a.to, workspaceId, appId: app.id }, a.subject, at);
        summary.joined += 1;
      }
      for (const s of plan.setLiveDay) await setLiveDay(tx, s.watchId, s.liveDay, at);
    });
  }

  reportAdvance('read');
  const watches = await loadWatches(db, workspaceId, { appId: app.id });
  const metrics = watchMetricsOf(g);
  const lagDays = metrics
    .filter((m) => m.values.size > 0)
    .reduce((acc, m) => Math.max(acc, m.delayDays), 0);
  const latest = metrics.map((m) => (m.values.size > 0 ? m.latest : null));
  for (const w of watches) {
    if (w.dismissedAt !== null || w.liveDay === null) {
      if (w.nextDays !== null) await saveNext(db, w.id, { days: null, readyOn: null, lagDays }, at);
      continue;
    }
    const done = w.checkpoints.map((c) => c.days);
    let pending: { days: WatchCheckpoint; readyOn: string } | null = null;
    for (const days of WATCH_CHECKPOINTS) {
      if (done.indexOf(days) !== -1) continue;
      const state = checkpointState({ liveDay: w.liveDay, days, today, lagDays, latest });
      if (state.state === 'waiting') {
        pending = { days, readyOn: state.waitingUntil };
        break;
      }
      const result = evaluateCheckpoint({
        liveDay: w.liveDay,
        days,
        metrics,
        events,
        subjectKeys: w.subjects.map((s) => s.key),
        carriedByRelease: w.subjects.some((s) => s.waitsForRelease),
      });
      await db.transaction((tx) => saveCheckpoint(tx, w, result, { day: today, at, lagDays }));
      summary.read += 1;
      done.push(days);
      if (await announce(db, app, w, result, { today, lagDays, at })) summary.alerts += 1;
    }
    const next = { days: pending?.days ?? null, readyOn: pending?.readyOn ?? null, lagDays };
    if (next.days !== w.nextDays || next.readyOn !== w.nextReadyDay || lagDays !== w.lagDays)
      await saveNext(db, w.id, next, at);
  }
  reportAdvance();
  return { ok: true, summary };
}

/**
 * Tells the alert layer that a vital moved after a change: an event holding ids, days, a verdict and a relative change per vital that reached a verdict with a
 * tone (never a cause, never a title). The alert types decide what is worth a message (docs/alerts.md). A checkpoint read long after it became readable (a
 * backfill when the switch is first on, or a long outage of the job) says nothing.
 */
async function announce(
  db: Database,
  app: ManagedApp,
  w: LoadedWatch,
  result: WatchCheckpointResult,
  read: { today: string; lagDays: number; at: number },
): Promise<boolean> {
  if (w.liveDay === null) return false;
  const readyOn = addDays(w.liveDay, result.days + 1 + read.lagDays);
  if (read.today > addDays(readyOn, ALERT_FRESH_DAYS)) return false;
  const clear = result.metrics.filter((m) => m.tone !== null);
  if (clear.length === 0) return false;
  const first = w.subjects[0];
  await emitEvent(db, {
    workspaceId: w.workspaceId,
    type: 'watch.verdict',
    subject: { appId: app.id },
    payload: {
      appId: app.id,
      platform: app.platform,
      watchId: w.id,
      days: result.days,
      early: result.early,
      liveDay: w.liveDay,
      overall: result.overall,
      mixed: result.mixed,
      overlapCount: result.overlapCount,
      subjects: w.subjects.length,
      subjectKind: first?.kind ?? null,
      version: first?.version ?? null,
      metrics: clear.map((m) => ({
        metric: m.metric,
        verdict: m.verdict,
        tone: m.tone,
        change: m.change,
      })),
    },
    at: read.at,
  });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Reading

export type WatchView = {
  id: string;
  appId: string;
  platform: string;
  status: WatchStatus;
  liveDay: string | null;
  /** The next checkpoint, and the day it can be read when that is still ahead ("waiting for data until"): null once all three are read or while the change waits for a release. */
  next: { days: WatchCheckpoint; waitingUntil: string | null } | null;
  /** The newest checkpoint's overall verdict; null before the first. */
  overall: StoredCheckpoint['overall'] | null;
  subjects: (Omit<WatchSubject, 'waitsForRelease'> & { waitsForRelease: boolean })[];
  checkpoints: StoredCheckpoint[];
  dismissed: { at: number; by: string | null } | null;
  createdAt: number;
};

export function viewOf(w: LoadedWatch, today: string): WatchView {
  const done = w.checkpoints.map((c) => c.days);
  const status = watchStatus({ dismissed: w.dismissedAt !== null, liveDay: w.liveDay, done });
  const next =
    status === 'following' && w.nextDays !== null
      ? {
          days: w.nextDays,
          waitingUntil: w.nextReadyDay !== null && w.nextReadyDay > today ? w.nextReadyDay : null,
        }
      : null;
  const last = w.checkpoints[w.checkpoints.length - 1];
  return {
    id: w.id,
    appId: w.appId,
    platform: w.platform,
    status,
    liveDay: w.liveDay,
    next,
    overall: last?.overall ?? null,
    subjects: w.subjects,
    checkpoints: w.checkpoints,
    dismissed: w.dismissedAt === null ? null : { at: w.dismissedAt, by: w.dismissedBy },
    createdAt: w.createdAt,
  };
}

export type WatchFilter = 'open' | 'finished' | 'all';

export async function listWatches(
  ctx: WatchesContext,
  input: {
    workspaceId: string;
    appId?: string | undefined;
    appIds?: readonly string[] | null | undefined;
    filter?: WatchFilter | undefined;
    limit?: number | undefined;
  },
) {
  const today = dateToDay(ctx.now());
  const filter = input.filter ?? 'all';
  const loaded = await loadWatches(ctx.db, input.workspaceId, {
    appId: input.appId,
    appIds: input.appIds ?? null,
    limit: 500,
  });
  const views = loaded
    .map((w) => viewOf(w, today))
    .filter((v) => {
      if (filter === 'open') return v.status === 'waiting_release' || v.status === 'following';
      if (filter === 'finished') return v.status === 'finished';
      return true;
    });
  const limit = Math.max(1, Math.min(input.limit ?? 50, 100));
  return {
    enabled: await watchesEnabled(ctx.db, input.workspaceId),
    watches: views.slice(0, limit),
    total: views.length,
  };
}

export async function getWatch(
  ctx: WatchesContext,
  input: { workspaceId: string; id: string; appIds?: readonly string[] | null | undefined },
) {
  const [w] = await loadWatches(ctx.db, input.workspaceId, { id: input.id });
  if (!w || (input.appIds && input.appIds.indexOf(w.appId) === -1))
    return failure(404, 'not_found');
  const view = viewOf(w, dateToDay(ctx.now()));
  const last = w.checkpoints[w.checkpoints.length - 1];
  return {
    ok: true as const,
    watch: view,
    // Whether "Prepare a revert" is offered is decided by the revert module (a restorable text must exist); this says only whether the verdict calls for it.
    revertCalledFor:
      last !== undefined &&
      offersRevert(
        { metrics: last.metrics },
        w.subjects.map((s) => s.kind),
      ),
  };
}

export async function dismissWatch(
  ctx: WatchesContext,
  input: {
    workspaceId: string;
    id: string;
    dismissed: boolean;
    by: string;
    appIds?: readonly string[] | null | undefined;
  },
) {
  const [w] = await loadWatches(ctx.db, input.workspaceId, { id: input.id });
  if (!w || (input.appIds && input.appIds.indexOf(w.appId) === -1))
    return failure(404, 'not_found');
  const at = ctx.now();
  const changed = (w.dismissedAt !== null) !== input.dismissed;
  if (changed) await setDismissed(ctx.db, w.id, input.dismissed ? { at, by: input.by } : null, at);
  const [after] = await loadWatches(ctx.db, input.workspaceId, { id: input.id });
  return { ok: true as const, changed, watch: viewOf(after as LoadedWatch, dateToDay(at)) };
}

export type { WatchOverlap };
