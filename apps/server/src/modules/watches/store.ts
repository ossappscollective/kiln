import { randomUUID } from 'node:crypto';
import type {
  EventLabel,
  WatchCheckpoint,
  WatchCheckpointResult,
  WatchMetricResult,
  WatchOverlap,
  WatchSubject,
  WatchVerdict,
} from '@kiln/core';
import type { Param, Sql } from '@kiln/db';

/**
 * The rows of watches (migration 78, docs/adr/0077-watches.md): the watch, what it is about, each checkpoint read and the verdict of each vital at it. Ids, days,
 * numbers, verdicts and short titles; never commit text. A number that is missing is NULL (never zero); means and rates are stored times 1,000,000,000 and a
 * relative change and a confidence times 10,000, as whole numbers (the convention of the analytics store).
 */

const NANO = 1_000_000_000;
const BP = 10_000;
const toNano = (v: number | null): number | null => (v === null ? null : Math.round(v * NANO));
const fromNano = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v) / NANO;
const toBp = (v: number | null): number | null => (v === null ? null : Math.round(v * BP));
const fromBp = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v) / BP;

export type WatchRow = {
  id: string;
  workspaceId: string;
  appId: string;
  platform: string;
  liveDay: string | null;
  nextDays: WatchCheckpoint | null;
  nextReadyDay: string | null;
  lagDays: number;
  dismissedAt: number | null;
  dismissedBy: string | null;
  createdAt: number;
  updatedAt: number;
};

export type StoredCheckpoint = Omit<WatchCheckpointResult, 'overlaps'> & {
  readDay: string;
  readAt: number;
  lagDays: number;
  overlaps: WatchOverlap[];
};

export type LoadedWatch = WatchRow & {
  subjects: WatchSubject[];
  checkpoints: StoredCheckpoint[];
};

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toWatch = (r: Record<string, unknown>): WatchRow => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  appId: String(r.app_id),
  platform: String(r.platform),
  liveDay: str(r.live_day),
  nextDays:
    r.next_days === null || r.next_days === undefined
      ? null
      : (Number(r.next_days) as WatchCheckpoint),
  nextReadyDay: str(r.next_ready_day),
  lagDays: Number(r.lag_days ?? 0),
  dismissedAt:
    r.dismissed_at === null || r.dismissed_at === undefined ? null : Number(r.dismissed_at),
  dismissedBy: str(r.dismissed_by),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

function json<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw === '') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/** The watches matching a filter, newest live day first (a watch waiting for a release first), with their subjects, checkpoints and per-vital verdicts. */
export async function loadWatches(
  sql: Sql,
  workspaceId: string,
  filter: {
    appId?: string | undefined;
    appIds?: readonly string[] | null;
    id?: string;
    ids?: readonly string[];
    limit?: number;
  },
): Promise<LoadedWatch[]> {
  const where = ['workspace_id = ?'];
  const args: Param[] = [workspaceId];
  if (filter.id) {
    where.push('id = ?');
    args.push(filter.id);
  }
  if (filter.ids) {
    if (filter.ids.length === 0) return [];
    where.push(`id IN (${marks(filter.ids.length)})`);
    args.push(...filter.ids);
  }
  if (filter.appId) {
    where.push('app_id = ?');
    args.push(filter.appId);
  }
  if (filter.appIds) {
    if (filter.appIds.length === 0) return [];
    where.push(`app_id IN (${marks(filter.appIds.length)})`);
    args.push(...filter.appIds);
  }
  const limit = Math.max(1, Math.min(filter.limit ?? 500, 500));
  const rows = await sql.query(
    `SELECT * FROM watches WHERE ${where.join(' AND ')}
      ORDER BY CASE WHEN live_day IS NULL THEN 0 ELSE 1 END, live_day DESC, created_at DESC, id LIMIT ${limit}`,
    args,
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  const [subjects, checkpoints, metrics] = await Promise.all([
    sql.query(
      `SELECT * FROM watch_subjects WHERE watch_id IN (${marks(ids.length)}) ORDER BY day, subject_key`,
      ids,
    ),
    sql.query(
      `SELECT * FROM watch_checkpoints WHERE watch_id IN (${marks(ids.length)}) ORDER BY days`,
      ids,
    ),
    sql.query(
      `SELECT * FROM watch_checkpoint_metrics WHERE watch_id IN (${marks(ids.length)}) ORDER BY days, metric`,
      ids,
    ),
  ]);
  const subjectsOf = new Map<string, WatchSubject[]>();
  for (const s of subjects) {
    const id = String(s.watch_id);
    const label = s.label_code
      ? ({ code: String(s.label_code), params: json(s.label_params, {}) } as EventLabel)
      : null;
    const list = subjectsOf.get(id) ?? [];
    list.push({
      kind: String(s.kind),
      key: String(s.subject_key),
      day: String(s.day),
      title: str(s.title),
      label,
      version: str(s.version),
      sourceId: str(s.source_id),
      waitsForRelease: Number(s.waits_for_release) === 1,
    });
    subjectsOf.set(id, list);
  }
  const metricsOf = new Map<string, WatchMetricResult[]>();
  for (const m of metrics) {
    const key = `${String(m.watch_id)}:${Number(m.days)}`;
    const list = metricsOf.get(key) ?? [];
    list.push({
      metric: String(m.metric),
      kind: String(m.kind) as WatchMetricResult['kind'],
      verdict: String(m.verdict) as WatchVerdict,
      tone: (str(m.tone) as WatchMetricResult['tone']) ?? null,
      before: fromNano(m.before_nano),
      after: fromNano(m.after_nano),
      change: fromBp(m.change_bp),
      confidence: fromBp(m.confidence_bp),
      beforeDays: Number(m.before_days),
      afterDays: Number(m.after_days),
      source: str(m.source),
      delayDays: Number(m.delay_days),
      caveats: String(m.caveats ?? '')
        .split(',')
        .filter((c) => c !== '') as WatchMetricResult['caveats'],
    });
    metricsOf.set(key, list);
  }
  const checkpointsOf = new Map<string, StoredCheckpoint[]>();
  for (const c of checkpoints) {
    const id = String(c.watch_id);
    const days = Number(c.days) as WatchCheckpoint;
    const list = checkpointsOf.get(id) ?? [];
    list.push({
      days,
      windowDays: Number(c.window_days),
      early: Number(c.early) === 1,
      overall: String(c.overall) as WatchVerdict,
      mixed: Number(c.mixed) === 1,
      overlapped: Number(c.overlap_count) > 0,
      overlapCount: Number(c.overlap_count),
      overlaps: json<WatchOverlap[]>(c.overlaps, []),
      metrics: metricsOf.get(`${id}:${days}`) ?? [],
      readDay: String(c.read_day),
      readAt: Number(c.read_at),
      lagDays: Number(c.lag_days),
    });
    checkpointsOf.set(id, list);
  }
  return rows.map((r) => {
    const w = toWatch(r);
    return {
      ...w,
      subjects: subjectsOf.get(w.id) ?? [],
      checkpoints: checkpointsOf.get(w.id) ?? [],
    };
  });
}

export async function insertSubject(
  sql: Sql,
  watch: { id: string; workspaceId: string; appId: string },
  s: WatchSubject,
  at: number,
): Promise<void> {
  await sql.execute(
    `INSERT INTO watch_subjects
       (watch_id, subject_key, workspace_id, app_id, kind, day, title, label_code, label_params, version, source_id, waits_for_release, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      watch.id,
      s.key,
      watch.workspaceId,
      watch.appId,
      s.kind,
      s.day,
      s.title,
      s.label?.code ?? null,
      s.label ? JSON.stringify(s.label.params) : null,
      s.version,
      s.sourceId,
      s.waitsForRelease ? 1 : 0,
      at,
    ],
  );
}

export async function insertWatch(
  sql: Sql,
  input: {
    workspaceId: string;
    appId: string;
    platform: string;
    liveDay: string | null;
    subjects: WatchSubject[];
    at: number;
  },
): Promise<string> {
  const id = randomUUID();
  await sql.execute(
    `INSERT INTO watches (id, workspace_id, app_id, platform, live_day, lag_days, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    [id, input.workspaceId, input.appId, input.platform, input.liveDay, input.at, input.at],
  );
  for (const s of input.subjects)
    await insertSubject(
      sql,
      { id, workspaceId: input.workspaceId, appId: input.appId },
      s,
      input.at,
    );
  return id;
}

export async function setLiveDay(
  sql: Sql,
  watchId: string,
  liveDay: string,
  at: number,
): Promise<void> {
  await sql.execute('UPDATE watches SET live_day = ?, updated_at = ? WHERE id = ?', [
    liveDay,
    at,
    watchId,
  ]);
}

/** Deletes a watch that read no checkpoint, with its subjects (they were moved to another watch). */
export async function deleteWatch(sql: Sql, watchId: string): Promise<void> {
  await sql.execute('DELETE FROM watch_subjects WHERE watch_id = ?', [watchId]);
  await sql.execute('DELETE FROM watches WHERE id = ?', [watchId]);
}

/** The next checkpoint and the first day it can be read (null for both once all three are read, or while the change waits for a release). */
export async function saveNext(
  sql: Sql,
  watchId: string,
  next: { days: WatchCheckpoint | null; readyOn: string | null; lagDays: number },
  at: number,
): Promise<void> {
  await sql.execute(
    'UPDATE watches SET next_days = ?, next_ready_day = ?, lag_days = ?, updated_at = ? WHERE id = ?',
    [next.days, next.readyOn, next.lagDays, at, watchId],
  );
}

export async function saveCheckpoint(
  sql: Sql,
  watch: { id: string; workspaceId: string; appId: string },
  result: WatchCheckpointResult,
  read: { day: string; at: number; lagDays: number },
): Promise<void> {
  await sql.execute(
    `INSERT INTO watch_checkpoints
       (watch_id, days, workspace_id, app_id, window_days, early, overall, mixed, overlap_count, overlaps, lag_days, read_day, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      watch.id,
      result.days,
      watch.workspaceId,
      watch.appId,
      result.windowDays,
      result.early ? 1 : 0,
      result.overall,
      result.mixed ? 1 : 0,
      result.overlapCount,
      JSON.stringify(
        result.overlaps.map((o) => ({
          kind: o.kind,
          key: o.key,
          day: o.day,
          title: o.title,
          label: o.label,
        })),
      ),
      read.lagDays,
      read.day,
      read.at,
    ],
  );
  for (const m of result.metrics)
    await sql.execute(
      `INSERT INTO watch_checkpoint_metrics
         (watch_id, days, metric, workspace_id, kind, verdict, tone, before_nano, after_nano, change_bp, confidence_bp, before_days, after_days, source, delay_days, caveats)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        watch.id,
        result.days,
        m.metric,
        watch.workspaceId,
        m.kind,
        m.verdict,
        m.tone,
        toNano(m.before),
        toNano(m.after),
        toBp(m.change),
        toBp(m.confidence),
        m.beforeDays,
        m.afterDays,
        m.source,
        m.delayDays,
        m.caveats.join(','),
      ],
    );
}

export async function setDismissed(
  sql: Sql,
  watchId: string,
  dismissed: { at: number; by: string } | null,
  at: number,
): Promise<void> {
  await sql.execute(
    'UPDATE watches SET dismissed_at = ?, dismissed_by = ?, updated_at = ? WHERE id = ?',
    [dismissed?.at ?? null, dismissed?.by ?? null, at, watchId],
  );
}

export type ReportedCheckpoint = {
  watchId: string;
  liveDay: string | null;
  subjects: Pick<WatchSubject, 'kind' | 'key' | 'day' | 'title' | 'label' | 'version'>[];
  checkpoint: StoredCheckpoint;
};

/**
 * The checkpoints read between two days (inclusive) for an app, each with the watch it belongs to: the "Watched changes" section of the report. A watch that was
 * dismissed since is still listed (what was read stays). Newest read first, then by checkpoint.
 */
export async function checkpointsReadBetween(
  sql: Sql,
  workspaceId: string,
  appId: string,
  from: string,
  to: string,
): Promise<ReportedCheckpoint[]> {
  const rows = await sql.query(
    `SELECT watch_id, days FROM watch_checkpoints WHERE workspace_id = ? AND app_id = ? AND read_day >= ? AND read_day <= ? ORDER BY read_day DESC, watch_id, days LIMIT 200`,
    [workspaceId, appId, from, to],
  );
  const ids = Array.from(new Set(rows.map((r) => String(r.watch_id))));
  const loaded = new Map(
    (await loadWatches(sql, workspaceId, { ids, limit: 500 })).map((w) => [w.id, w]),
  );
  const out: ReportedCheckpoint[] = [];
  for (const r of rows) {
    const w = loaded.get(String(r.watch_id));
    const checkpoint = w?.checkpoints.find((c) => c.days === Number(r.days));
    if (!w || !checkpoint) continue;
    out.push({
      watchId: w.id,
      liveDay: w.liveDay,
      subjects: w.subjects.map((s) => ({
        kind: s.kind,
        key: s.key,
        day: s.day,
        title: s.title,
        label: s.label,
        version: s.version,
      })),
      checkpoint,
    });
  }
  return out;
}
