import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What the server is doing in the background, as one small record per run (docs/adr/0070-job-progress.md). A module reports into it in a few
 * lines: wrap the work in `jobProgress.track(...)`, and from anywhere inside it call `reportTotal`, `reportStep`, `reportAdvance` and
 * `reportFailure` (they do nothing outside a run, so a function that sometimes runs inline and sometimes in the worker needs no branch).
 *
 * Memory of this process only, like the sync feeds it replaced (`syncActivity`): a restart forgets the finished runs, and the queue rows in the
 * database (`jobs`) still say what waits or runs in another process. Runs that finished are kept a day at most and a few per workspace. Nothing
 * here is a sentence: `kind` and `step` are codes the web app translates, `errorCode` is one of the fixed codes the module already uses.
 */

export type JobSource = 'scheduled' | 'manual';

/** A run in memory is running or over; `queued` is only ever read from the queue table (`modules/activity/service.ts`). */
export type RunState = 'running' | 'done' | 'failed';

export type JobProgress = {
  id: string;
  /** The queue row of the job that runs it, when a worker does; lets the queue table and memory be told apart. */
  jobId: string | null;
  workspaceId: string;
  /** A code such as `analytics_sync`: `shell:activity.kind.<kind>` names it; an unknown kind is shown generically. */
  kind: string;
  appId: string | null;
  source: JobSource;
  state: RunState;
  startedAt: number;
  finishedAt: number | null;
  stepsDone: number | null;
  /** Null when the run does not know how many steps there are: the panel then shows no percentage. */
  stepsTotal: number | null;
  /** A code such as `apple_sales`: `shell:activity.step.<step>`. */
  step: string | null;
  errorCode: string | null;
  /** When the run before this one of the same kind and app ended, in this process. Null when there was none to remember. */
  lastFinishedAt: number | null;
};

export type TrackMeta = {
  workspaceId: string;
  kind: string;
  appId?: string | null;
  source?: JobSource;
  jobId?: string | null;
  /** False for a run that is only worth showing while it runs (a poll that repeats every few seconds): it is not kept when it ends well. */
  history?: boolean;
  /** The clock (epoch milliseconds); defaults to `Date.now`. A module with an injected clock passes its own. */
  now?: () => number;
};

/** Runs of one workspace that ended and are still listed. */
export const KEEP_FINISHED_PER_WORKSPACE = 50;
/** Finished runs are dropped after this long. */
export const KEEP_FINISHED_MS = 24 * 60 * 60_000;
const KEEP_LAST_FINISHED = 5_000;
const CODE = /^[a-z][a-z0-9_]{0,59}$/;

const running = new Map<string, JobProgress>();
const finished = new Map<string, JobProgress[]>();
const lastFinished = new Map<string, number>();
const context = new AsyncLocalStorage<JobProgress>();
let sequence = 0;

const lastKey = (r: Pick<JobProgress, 'workspaceId' | 'kind' | 'appId'>) =>
  `${r.workspaceId}\u0000${r.kind}\u0000${r.appId ?? ''}`;

/** Who asked: the scheduler's own jobs are `scheduled`, everything else (a person, a token, a plan) is `manual`. */
export const sourceOf = (requestedBy: string | undefined): JobSource =>
  requestedBy === 'scheduler' ? 'scheduled' : 'manual';

/** The code an error carries (`error.code`, when it is one of ours), else a generic one. Never the message: that can hold anything. */
export const errorCodeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && CODE.test(code) ? code : 'job_failed';
};

function end(run: JobProgress, at: number, history: boolean): void {
  if (!running.delete(run.id)) return;
  run.state = run.errorCode === null ? 'done' : 'failed';
  run.finishedAt = at;
  if (run.stepsTotal !== null && run.state === 'done') run.stepsDone = run.stepsTotal;
  lastFinished.set(lastKey(run), at);
  while (lastFinished.size > KEEP_LAST_FINISHED) {
    const oldest = lastFinished.keys().next();
    if (oldest.done) break;
    lastFinished.delete(oldest.value);
  }
  if (run.state === 'done' && !history) return;
  const kept = (finished.get(run.workspaceId) ?? []).filter(
    (r) => (r.finishedAt ?? 0) > at - KEEP_FINISHED_MS,
  );
  kept.unshift(run);
  finished.set(run.workspaceId, kept.slice(0, KEEP_FINISHED_PER_WORKSPACE));
}

export const jobProgress = {
  /**
   * Runs `work` as one run of `meta.kind`, ended however it ends: it is `done` unless the work reported a failure or threw (then `failed`, with
   * the code of the error, and the error goes on). Work that is already inside a run of the same app (a sync inside the job that queued it) is a
   * part of that run: it reports into it and does not start a second one.
   */
  async track<T>(meta: TrackMeta, work: () => Promise<T>): Promise<T> {
    const outer = context.getStore();
    if (
      outer &&
      outer.workspaceId === meta.workspaceId &&
      (outer.appId ?? null) === (meta.appId ?? null) &&
      running.has(outer.id)
    ) {
      return work();
    }
    const now = meta.now ?? Date.now;
    const at = now();
    const run: JobProgress = {
      id: `run_${++sequence}`,
      jobId: meta.jobId ?? null,
      workspaceId: meta.workspaceId,
      kind: meta.kind,
      appId: meta.appId ?? null,
      source: meta.source ?? 'manual',
      state: 'running',
      startedAt: at,
      finishedAt: null,
      stepsDone: null,
      stepsTotal: null,
      step: null,
      errorCode: null,
      lastFinishedAt: jobProgress.lastFinishedAt(meta.workspaceId, meta.kind, meta.appId ?? null),
    };
    running.set(run.id, run);
    try {
      return await context.run(run, work);
    } catch (error) {
      run.errorCode ??= errorCodeOf(error);
      throw error;
    } finally {
      end(run, Math.max(at, now()), meta.history ?? true);
    }
  },

  /** The run that the code calling this is part of, if any. */
  current(): JobProgress | undefined {
    return context.getStore();
  },

  /** Runs of a workspace: the ones running (oldest first) and then the ones that ended (newest first, at most `limit`). */
  list(workspaceId: string, limit = KEEP_FINISHED_PER_WORKSPACE, now = Date.now()): JobProgress[] {
    const open = [...running.values()]
      .filter((r) => r.workspaceId === workspaceId)
      .sort((a, b) => a.startedAt - b.startedAt);
    const over = (finished.get(workspaceId) ?? []).filter(
      (r) => (r.finishedAt ?? 0) > now - KEEP_FINISHED_MS,
    );
    return [...open, ...over.slice(0, limit)].map((r) => ({ ...r }));
  },

  /** When the last run of a kind for an app ended in this process, or null. */
  lastFinishedAt(workspaceId: string, kind: string, appId: string | null): number | null {
    return lastFinished.get(lastKey({ workspaceId, kind, appId })) ?? null;
  },

  /** Test helper: forget everything. */
  reset(): void {
    running.clear();
    finished.clear();
    lastFinished.clear();
    sequence = 0;
  },
};

const live = (): JobProgress | undefined => {
  const run = context.getStore();
  return run && running.has(run.id) ? run : undefined;
};

/** How many steps the run has, once that is known. Never a guess: a run that cannot count does not call this. */
export function reportTotal(total: number): void {
  const run = live();
  if (run && Number.isInteger(total) && total >= 0) {
    run.stepsTotal = total;
    run.stepsDone ??= 0;
  }
}

/** The step that runs now (a code). */
export function reportStep(step: string): void {
  const run = live();
  if (run && CODE.test(step)) run.step = step;
}

/** One more step is over; `next` names the one that starts (a code), when there is one. */
export function reportAdvance(next?: string): void {
  const run = live();
  if (!run) return;
  run.stepsDone = Math.min((run.stepsDone ?? 0) + 1, run.stepsTotal ?? Number.MAX_SAFE_INTEGER);
  if (next !== undefined && CODE.test(next)) run.step = next;
}

/** The run failed, with a code, although the work did not throw (a sync that records its failure and returns). The first code stays. */
export function reportFailure(code: string): void {
  const run = live();
  if (run && run.errorCode === null) run.errorCode = CODE.test(code) ? code : 'job_failed';
}
