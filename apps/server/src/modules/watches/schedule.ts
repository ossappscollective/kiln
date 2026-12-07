import type { Database } from '@kiln/db';
import { enqueue, type JobHandler } from '../../jobs.ts';
import { runWatches, type WatchesContext } from './service.ts';

/**
 * The scheduled pass of watches (docs/adr/0077-watches.md): one `watches.evaluate` job per app, from the scheduler, a few hours apart. A job records the
 * changes that reached a store and reads the checkpoints whose data is final; it reads stored data only (no store, no tracker, no repository is contacted)
 * and writes the watch tables and, at most, an event for the alerts. It reports into the job progress record (kind `watch_evaluate`, steps `record` and `read`).
 * A workspace that turned the switch off (`watches.enabled`) is skipped when queueing, and checked again by the job.
 */

export const WATCH_QUEUE = 'watches.evaluate';
export const DEFAULT_WATCH_INTERVAL_MINUTES = 360;
export const MIN_WATCH_INTERVAL_MINUTES = 30;
export const MAX_WATCH_INTERVAL_MINUTES = 10_080;
const MINUTE = 60_000;

/** Minutes from KILN_WATCH_INTERVAL_MINUTES to milliseconds; 0 stays 0 (off). Throws on a value out of range. */
export function watchIntervalMs(minutes: number): number {
  if (minutes === 0) return 0;
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_WATCH_INTERVAL_MINUTES ||
    minutes > MAX_WATCH_INTERVAL_MINUTES
  )
    throw new Error(
      `The watches interval must be 0 (off) or from ${MIN_WATCH_INTERVAL_MINUTES} to ${MAX_WATCH_INTERVAL_MINUTES} minutes.`,
    );
  return minutes * MINUTE;
}

export type WatchJobPayload = { workspaceId: string; appId: string; requestedBy: string };

const isPayload = (v: unknown): v is WatchJobPayload =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as WatchJobPayload).workspaceId === 'string' &&
  typeof (v as WatchJobPayload).appId === 'string';

/** The worker's handler: one pass for one app. A failure is the job's (the queue retries it); a missing app or a switch that is off is a quiet end. */
export function createWatchHandler(ctx: WatchesContext): JobHandler {
  return async (payload) => {
    if (!isPayload(payload)) return;
    await runWatches(ctx, { workspaceId: payload.workspaceId, appId: payload.appId });
  };
}

export type WatchQueueSummary = {
  queued: number;
  skipped: { disabled: number; recent: number; alreadyQueued: number; capped: number };
};

export type WatchQueueOptions = {
  now: number;
  intervalMs: number;
  perTick?: number;
  spacingMs?: number;
};

/**
 * Queues `watches.evaluate` jobs for the apps that are due: every app of a workspace whose switch is not off, once per interval (the time of the last queued job
 * of the app is the clock; the queue table is the only memory, so a restart does not queue a second pass at once).
 */
export async function queueWatchPasses(
  db: Database,
  options: WatchQueueOptions,
): Promise<WatchQueueSummary> {
  const { now, intervalMs } = options;
  const perTick = options.perTick ?? 10;
  const spacing = options.spacingMs ?? 5_000;
  const summary: WatchQueueSummary = {
    queued: 0,
    skipped: { disabled: 0, recent: 0, alreadyQueued: 0, capped: 0 },
  };
  const off = new Set(
    (
      await db.query(
        "SELECT workspace_id, value_json FROM workspace_settings WHERE key = 'watches.enabled'",
      )
    )
      .filter((r) => String(r.value_json) === 'false')
      .map((r) => String(r.workspace_id)),
  );
  const apps = await db.query('SELECT id, workspace_id FROM apps ORDER BY created_at, id');
  const jobs = await db.query(
    "SELECT payload, status, created_at FROM jobs WHERE queue = ? AND (status IN ('queued', 'running') OR created_at > ?)",
    [WATCH_QUEUE, now - intervalMs],
  );
  const busy = new Set<string>();
  const recent = new Set<string>();
  for (const job of jobs) {
    let id: unknown;
    try {
      id = (JSON.parse(String(job.payload)) as Partial<WatchJobPayload> | null)?.appId;
    } catch {
      continue;
    }
    if (typeof id !== 'string') continue;
    if (String(job.status) === 'queued' || String(job.status) === 'running') busy.add(id);
    else recent.add(id);
  }
  for (const a of apps) {
    const id = String(a.id);
    const workspaceId = String(a.workspace_id);
    if (off.has(workspaceId)) {
      summary.skipped.disabled++;
      continue;
    }
    if (busy.has(id)) {
      summary.skipped.alreadyQueued++;
      continue;
    }
    if (recent.has(id)) {
      summary.skipped.recent++;
      continue;
    }
    if (summary.queued >= perTick) {
      summary.skipped.capped++;
      continue;
    }
    const payload: WatchJobPayload = { workspaceId, appId: id, requestedBy: 'scheduler' };
    await enqueue(db, WATCH_QUEUE, payload, { now, runAt: now + summary.queued * spacing });
    summary.queued++;
  }
  return summary;
}
