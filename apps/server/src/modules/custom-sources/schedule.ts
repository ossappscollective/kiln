import type { Database } from '@kiln/db';
import { enqueue } from '../../jobs.ts';
import { CUSTOM_SYNC_QUEUE, type CustomSyncPayload } from './sync.ts';

/**
 * The scheduled reads of custom sources (docs/adr/0078-custom-sources.md): one `custom_sources.sync` job per polled, enabled source, once per interval (the time of
 * the last queued job of the source is the clock; the queue table is the only memory, so a restart does not queue a second read at once). A read goes only to the
 * source's own outside (a repository, a feed) and only inside its trailing window.
 */

export const DEFAULT_CUSTOM_SOURCES_INTERVAL_MINUTES = 360;
export const MIN_CUSTOM_SOURCES_INTERVAL_MINUTES = 30;
export const MAX_CUSTOM_SOURCES_INTERVAL_MINUTES = 10_080;
const MINUTE = 60_000;

/** Minutes from KILN_CUSTOM_SOURCES_INTERVAL_MINUTES to milliseconds; 0 stays 0 (off). Throws on a value out of range. */
export function customSourcesIntervalMs(minutes: number): number {
  if (minutes === 0) return 0;
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_CUSTOM_SOURCES_INTERVAL_MINUTES ||
    minutes > MAX_CUSTOM_SOURCES_INTERVAL_MINUTES
  )
    throw new Error(
      `The custom sources interval must be 0 (off) or from ${MIN_CUSTOM_SOURCES_INTERVAL_MINUTES} to ${MAX_CUSTOM_SOURCES_INTERVAL_MINUTES} minutes.`,
    );
  return minutes * MINUTE;
}

export type CustomQueueSummary = {
  queued: number;
  skipped: { recent: number; alreadyQueued: number; capped: number };
};

export async function queueCustomSourceSyncs(
  db: Database,
  options: { now: number; intervalMs: number; perTick?: number; spacingMs?: number },
): Promise<CustomQueueSummary> {
  const { now, intervalMs } = options;
  const perTick = options.perTick ?? 10;
  const spacing = options.spacingMs ?? 5_000;
  const summary: CustomQueueSummary = {
    queued: 0,
    skipped: { recent: 0, alreadyQueued: 0, capped: 0 },
  };
  const sources = await db.query(
    "SELECT id, workspace_id, app_id FROM custom_sources WHERE enabled = 1 AND type <> 'ingest' ORDER BY created_at, id",
  );
  const jobs = await db.query(
    "SELECT payload, status FROM jobs WHERE queue = ? AND (status IN ('queued', 'running') OR created_at > ?)",
    [CUSTOM_SYNC_QUEUE, now - intervalMs],
  );
  const busy = new Set<string>();
  const recent = new Set<string>();
  for (const job of jobs) {
    let id: unknown;
    try {
      id = (JSON.parse(String(job.payload)) as Partial<CustomSyncPayload> | null)?.sourceId;
    } catch {
      continue;
    }
    if (typeof id !== 'string') continue;
    if (String(job.status) === 'queued' || String(job.status) === 'running') busy.add(id);
    else recent.add(id);
  }
  for (const s of sources) {
    const id = String(s.id);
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
    const payload: CustomSyncPayload = {
      workspaceId: String(s.workspace_id),
      appId: String(s.app_id),
      sourceId: id,
      requestedBy: 'scheduler',
    };
    await enqueue(db, CUSTOM_SYNC_QUEUE, payload, { now, runAt: now + summary.queued * spacing });
    summary.queued++;
  }
  return summary;
}
