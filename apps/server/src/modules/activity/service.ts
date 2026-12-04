import type { Sql } from '@kiln/db';
import {
  type JobProgress,
  type JobSource,
  jobProgress,
  sourceOf,
} from '../../services/job-progress.ts';
import { ACTIVITY_KINDS, activityQueues } from './kinds.ts';

/**
 * The activity of a workspace: the runs in this process's memory (running, and the last that ended) with the queue table beside them, so a job that
 * waits, or runs in another process (`KILN_WORKER=off` on the web server), is still listed, without steps (docs/adr/0070-job-progress.md).
 * Reads only. Ids, codes and times: never the payload of a job and never the text of an error.
 */

export type Activity = {
  id: string;
  kind: string;
  appId: string | null;
  platform: string | null;
  source: JobSource;
  state: 'queued' | 'running' | 'done' | 'failed';
  startedAt: number | null;
  finishedAt: number | null;
  stepsDone: number | null;
  stepsTotal: number | null;
  step: string | null;
  errorCode: string | null;
  lastFinishedAt: number | null;
};

export type ActivityList = { activities: Activity[]; running: number; queued: number };

/** How many runs that ended are listed. */
export const RECENT_LIMIT = 20;
/** Queue rows read per request: a workspace with more waiting than this is shown the oldest and the count says "at least". */
const QUEUE_ROWS = 300;

const kindOf = new Map(ACTIVITY_KINDS.map((k) => [k.queue, k.kind]));

const fromRun = (run: JobProgress, platform: string | null): Activity => ({
  id: run.id,
  kind: run.kind,
  appId: run.appId,
  platform,
  source: run.source,
  state: run.state,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  stepsDone: run.stepsDone,
  stepsTotal: run.stepsTotal,
  step: run.step,
  errorCode: run.errorCode,
  lastFinishedAt: run.lastFinishedAt,
});

const like = (workspaceId: string) => `%"workspaceId":"${workspaceId.replace(/[%_"\\]/g, '')}"%`;

export async function activityFor(
  db: Sql,
  input: { workspaceId: string; now: number; appIds?: readonly string[] | null },
): Promise<ActivityList> {
  const { workspaceId, now } = input;
  const platforms = new Map(
    (await db.query('SELECT id, platform FROM apps WHERE workspace_id = ?', [workspaceId])).map(
      (row) => [String(row.id), String(row.platform)] as const,
    ),
  );
  // An app that was deleted, or that the token may not see, is not listed; a run with no app (a CI poll) is workspace wide.
  const visible = (appId: string | null) =>
    appId === null
      ? input.appIds == null
      : platforms.has(appId) && (input.appIds == null || input.appIds.includes(appId));

  const memory = jobProgress.list(workspaceId, RECENT_LIMIT, now).filter((r) => visible(r.appId));
  const inMemory = new Set(memory.flatMap((r) => (r.jobId === null ? [] : [r.jobId])));

  const rows = await db.query(
    `SELECT id, queue, payload, status, run_at, locked_at, created_at FROM jobs
      WHERE status IN ('queued', 'running') AND queue IN (${activityQueues.map(() => '?').join(', ')}) AND payload LIKE ?
      ORDER BY created_at, id LIMIT ${QUEUE_ROWS}`,
    [...activityQueues, like(workspaceId)],
  );
  const fromQueue: Activity[] = [];
  for (const row of rows) {
    const kind = kindOf.get(String(row.queue));
    if (kind === undefined || inMemory.has(String(row.id))) continue;
    const status = String(row.status);
    // A retry that waits for its backoff is not waiting to run yet.
    if (status === 'queued' && Number(row.run_at) > now) continue;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(row.payload)) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (payload.workspaceId !== workspaceId) continue;
    const appId = typeof payload.appId === 'string' ? payload.appId : null;
    if (!visible(appId)) continue;
    fromQueue.push({
      id: String(row.id),
      kind,
      appId,
      platform: appId === null ? null : (platforms.get(appId) ?? null),
      source: sourceOf(typeof payload.requestedBy === 'string' ? payload.requestedBy : undefined),
      state: status === 'running' ? 'running' : 'queued',
      startedAt: status === 'running' && row.locked_at !== null ? Number(row.locked_at) : null,
      finishedAt: null,
      stepsDone: null,
      stepsTotal: null,
      step: null,
      errorCode: null,
      lastFinishedAt: jobProgress.lastFinishedAt(workspaceId, kind, appId),
    });
  }

  const own = memory.map((r) =>
    fromRun(r, r.appId === null ? null : (platforms.get(r.appId) ?? null)),
  );
  const running = [
    ...own.filter((a) => a.state === 'running'),
    ...fromQueue.filter((a) => a.state === 'running'),
  ].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const queued = fromQueue.filter((a) => a.state === 'queued');
  const recent = own.filter((a) => a.state !== 'running').slice(0, RECENT_LIMIT);
  return {
    activities: [...running, ...queued, ...recent],
    running: running.length,
    queued: queued.length,
  };
}
