import { randomUUID } from 'node:crypto';
import {
  type CustomColour,
  type CustomConfig,
  type CustomMarkVia,
  type CustomPointVia,
  type CustomShape,
  type CustomSourceType,
  isCustomColour,
  isCustomSourceType,
} from '@kiln/core';
import type { Param, Sql } from '@kiln/db';

/**
 * The rows of custom sources, their marks (migration 79, docs/adr/0078-custom-sources.md) and the points of a series (migration 81, docs/adr/0083-custom-series.md). Ids, days, shas, guids and links; the title of a mark of a git source
 * is NEVER stored (`title` is NULL for `via = 'git'`, and this file refuses to write one). Text from outside (a title, a label, a name) is stored as it was
 * cleaned by `@kiln/core` and is untrusted whoever reads it. A delete of a mark is soft (`deleted_at`); only what can be read again (a git row that left a
 * rewritten history) is deleted for good. A point has no soft delete: it is a number that can be pushed again, so a delete is a delete, and a day with no
 * row is a gap, never zero.
 */

export type SyncState = { etag?: string; lastModified?: string };

export type SourceRow = {
  id: string;
  workspaceId: string;
  appId: string;
  name: string;
  type: CustomSourceType;
  shape: CustomShape;
  config: CustomConfig;
  watch: boolean;
  colour: CustomColour | null;
  lane: string | null;
  /** The short unit of a series (UNTRUSTED TEXT); null for marks and for a series with none. */
  unit: string | null;
  enabled: boolean;
  windowDays: number;
  lastSyncAt: number | null;
  lastErrorCode: string | null;
  truncated: boolean;
  syncState: SyncState;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
};

export type MarkRow = {
  id: string;
  workspaceId: string;
  appId: string;
  sourceId: string;
  day: string;
  at: number | null;
  ref: string | null;
  title: string | null;
  url: string | null;
  label: string | null;
  via: CustomMarkVia;
  deletedAt: number | null;
  fetchedAt: number;
  createdAt: number;
  updatedAt: number;
};

export type PointRow = {
  id: string;
  workspaceId: string;
  appId: string;
  sourceId: string;
  day: string;
  value: number;
  via: CustomPointVia;
  createdAt: number;
  updatedAt: number;
};

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw === '') return fallback;
  try {
    const v = JSON.parse(raw) as unknown;
    return typeof v === 'object' && v !== null ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

export const toSource = (r: Record<string, unknown>): SourceRow => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  appId: String(r.app_id),
  name: String(r.name),
  type: isCustomSourceType(r.type) ? r.type : 'ingest',
  shape: r.shape === 'series' ? 'series' : 'marks',
  config: parseJson<CustomConfig>(r.config, {}),
  watch: Number(r.watch) === 1,
  colour: isCustomColour(r.colour) ? r.colour : null,
  lane: str(r.lane),
  unit: str(r.unit),
  enabled: Number(r.enabled) !== 0,
  windowDays: Number(r.window_days ?? 0),
  lastSyncAt: num(r.last_sync_at),
  lastErrorCode: str(r.last_error_code),
  truncated: Number(r.truncated) === 1,
  syncState: parseJson<SyncState>(r.sync_state, {}),
  createdBy: str(r.created_by),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export const toMark = (r: Record<string, unknown>): MarkRow => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  appId: String(r.app_id),
  sourceId: String(r.source_id),
  day: String(r.day),
  at: num(r.at),
  ref: str(r.ref),
  title: str(r.title),
  url: str(r.url),
  label: str(r.label),
  via: String(r.via) as CustomMarkVia,
  deletedAt: num(r.deleted_at),
  fetchedAt: Number(r.fetched_at),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export const toPoint = (r: Record<string, unknown>): PointRow => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  appId: String(r.app_id),
  sourceId: String(r.source_id),
  day: String(r.day),
  value: Number(r.value),
  via: String(r.via) as CustomPointVia,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

// ---------------------------------------------------------------------------------------------
// Sources

export async function listSources(
  sql: Sql,
  workspaceId: string,
  filter: { appId?: string; enabledOnly?: boolean; type?: CustomSourceType } = {},
): Promise<SourceRow[]> {
  const where = ['workspace_id = ?'];
  const params: Param[] = [workspaceId];
  if (filter.appId !== undefined) {
    where.push('app_id = ?');
    params.push(filter.appId);
  }
  if (filter.enabledOnly) where.push('enabled = 1');
  if (filter.type !== undefined) {
    where.push('type = ?');
    params.push(filter.type);
  }
  const rows = await sql.query(
    `SELECT * FROM custom_sources WHERE ${where.join(' AND ')} ORDER BY created_at, id`,
    params,
  );
  return rows.map(toSource);
}

export async function getSource(
  sql: Sql,
  workspaceId: string,
  id: string,
): Promise<SourceRow | undefined> {
  const [row] = await sql.query('SELECT * FROM custom_sources WHERE id = ? AND workspace_id = ?', [
    id,
    workspaceId,
  ]);
  return row ? toSource(row) : undefined;
}

export type NewSource = Pick<
  SourceRow,
  | 'workspaceId'
  | 'appId'
  | 'name'
  | 'type'
  | 'shape'
  | 'config'
  | 'watch'
  | 'colour'
  | 'lane'
  | 'unit'
  | 'enabled'
  | 'windowDays'
  | 'createdBy'
>;

export async function insertSource(sql: Sql, input: NewSource, now: number): Promise<SourceRow> {
  const id = randomUUID();
  await sql.execute(
    `INSERT INTO custom_sources (id, workspace_id, app_id, name, type, shape, config, watch, colour, lane, unit, enabled, window_days, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.workspaceId,
      input.appId,
      input.name,
      input.type,
      input.shape,
      JSON.stringify(input.config),
      input.watch ? 1 : 0,
      input.colour,
      input.lane,
      input.unit,
      input.enabled ? 1 : 0,
      input.windowDays,
      input.createdBy,
      now,
      now,
    ],
  );
  return (await getSource(sql, input.workspaceId, id)) as SourceRow;
}

export type SourcePatch = Partial<
  Pick<
    SourceRow,
    'name' | 'config' | 'watch' | 'colour' | 'lane' | 'unit' | 'enabled' | 'windowDays'
  >
>;

export async function updateSource(
  sql: Sql,
  workspaceId: string,
  id: string,
  patch: SourcePatch,
  now: number,
): Promise<void> {
  const sets: string[] = [];
  const params: Param[] = [];
  const add = (column: string, value: Param) => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  if (patch.name !== undefined) add('name', patch.name);
  // A new config is a new source to read: what was learned about the old one (validators, the cap) no longer holds.
  if (patch.config !== undefined) {
    add('config', JSON.stringify(patch.config));
    add('sync_state', null);
    add('truncated', 0);
    add('last_error_code', null);
  }
  if (patch.watch !== undefined) add('watch', patch.watch ? 1 : 0);
  if (patch.colour !== undefined) add('colour', patch.colour);
  if (patch.lane !== undefined) add('lane', patch.lane);
  if (patch.unit !== undefined) add('unit', patch.unit);
  if (patch.enabled !== undefined) add('enabled', patch.enabled ? 1 : 0);
  if (patch.windowDays !== undefined) add('window_days', patch.windowDays);
  add('updated_at', now);
  await sql.execute(
    `UPDATE custom_sources SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ?`,
    [...params, id, workspaceId],
  );
}

/** The outcome of a sync: when it ran, the code of an error (null on success), whether a cap cut the read and the validators of a conditional GET. */
export async function saveSyncOutcome(
  sql: Sql,
  workspaceId: string,
  id: string,
  outcome: { at: number; errorCode: string | null; truncated: boolean; state?: SyncState | null },
): Promise<void> {
  const sets = ['last_error_code = ?', 'truncated = ?', 'updated_at = ?'];
  const params: Param[] = [outcome.errorCode, outcome.truncated ? 1 : 0, outcome.at];
  // The time of the last READ is only moved by a read that worked: it is the clock of the window, and a failed read must not move it (the next one starts
  // from the last good one, so a gap is never skipped).
  if (outcome.errorCode === null) {
    sets.push('last_sync_at = ?');
    params.push(outcome.at);
  }
  if (outcome.state !== undefined) {
    sets.push('sync_state = ?');
    params.push(outcome.state === null ? null : JSON.stringify(outcome.state));
  }
  await sql.execute(
    `UPDATE custom_sources SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ?`,
    [...params, id, workspaceId],
  );
}

export async function deleteSource(sql: Sql, workspaceId: string, id: string): Promise<void> {
  for (const table of ['custom_marks', 'custom_points'])
    await sql.execute(`DELETE FROM ${table} WHERE source_id = ? AND workspace_id = ?`, [
      id,
      workspaceId,
    ]);
  await sql.execute('DELETE FROM custom_sources WHERE id = ? AND workspace_id = ?', [
    id,
    workspaceId,
  ]);
}

// ---------------------------------------------------------------------------------------------
// Marks

export async function getMark(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  id: string,
): Promise<MarkRow | undefined> {
  const [row] = await sql.query(
    'SELECT * FROM custom_marks WHERE id = ? AND source_id = ? AND workspace_id = ?',
    [id, sourceId, workspaceId],
  );
  return row ? toMark(row) : undefined;
}

export type MarkFilter = {
  sourceId?: string;
  appId?: string;
  from?: string;
  to?: string;
  day?: string;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
};

export async function listMarks(
  sql: Sql,
  workspaceId: string,
  filter: MarkFilter,
): Promise<MarkRow[]> {
  const where = ['workspace_id = ?'];
  const params: Param[] = [workspaceId];
  if (filter.sourceId !== undefined) {
    where.push('source_id = ?');
    params.push(filter.sourceId);
  }
  if (filter.appId !== undefined) {
    where.push('app_id = ?');
    params.push(filter.appId);
  }
  if (filter.day !== undefined) {
    where.push('day = ?');
    params.push(filter.day);
  }
  if (filter.from !== undefined) {
    where.push('day >= ?');
    params.push(filter.from);
  }
  if (filter.to !== undefined) {
    where.push('day <= ?');
    params.push(filter.to);
  }
  if (!filter.includeDeleted) where.push('deleted_at IS NULL');
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 200), 1), 50_000);
  const offset = Math.max(Math.trunc(filter.offset ?? 0), 0);
  const rows = await sql.query(
    `SELECT * FROM custom_marks WHERE ${where.join(' AND ')} ORDER BY day DESC, COALESCE(at, 0) DESC, id LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return rows.map(toMark);
}

export async function countMarks(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
): Promise<{ total: number; live: number }> {
  const [row] = await sql.query(
    'SELECT COUNT(*) AS total, SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS live FROM custom_marks WHERE workspace_id = ? AND source_id = ?',
    [workspaceId, sourceId],
  );
  return { total: Number(row?.total ?? 0), live: Number(row?.live ?? 0) };
}

/** The references stored for a source from a day on (a git read of the window, a feed read): the plan compares an incoming read with them. */
export async function storedRefs(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  refs: { from?: string } = {},
): Promise<{ id: string; ref: string; day: string; deleted: boolean }[]> {
  const rows = await sql.query(
    `SELECT id, ref, day, deleted_at FROM custom_marks WHERE workspace_id = ? AND source_id = ? AND ref IS NOT NULL${refs.from ? ' AND day >= ?' : ''}`,
    refs.from ? [workspaceId, sourceId, refs.from] : [workspaceId, sourceId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    ref: String(r.ref),
    day: String(r.day),
    deleted: r.deleted_at !== null && r.deleted_at !== undefined,
  }));
}

/** Which of these references are stored for the source, whatever their day (a feed lists an old item again; a webhook retries). */
export async function knownRefs(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  refs: readonly string[],
): Promise<Map<string, { id: string; day: string; deleted: boolean }>> {
  const out = new Map<string, { id: string; day: string; deleted: boolean }>();
  for (let i = 0; i < refs.length; i += 200) {
    const batch = refs.slice(i, i + 200);
    if (batch.length === 0) continue;
    const rows = await sql.query(
      `SELECT id, ref, day, deleted_at FROM custom_marks WHERE workspace_id = ? AND source_id = ? AND ref IN (${batch.map(() => '?').join(', ')})`,
      [workspaceId, sourceId, ...batch],
    );
    for (const r of rows)
      out.set(String(r.ref), {
        id: String(r.id),
        day: String(r.day),
        deleted: r.deleted_at !== null && r.deleted_at !== undefined,
      });
  }
  return out;
}

export type NewMark = {
  workspaceId: string;
  appId: string;
  sourceId: string;
  day: string;
  at: number | null;
  ref: string | null;
  title: string | null;
  url: string | null;
  label: string | null;
  via: CustomMarkVia;
};

/**
 * Adds a mark. A mark whose reference the source already holds is not added (two reads of one source at the same time, a retried push): the row that is there stays and
 * `resolve` asks for ITS id instead of the new one (the ingest answers with it; a sync does not need it).
 */
export async function insertMark(
  sql: Sql,
  mark: NewMark,
  now: number,
  options: { resolve?: boolean } = {},
): Promise<string> {
  // A git mark holds no text from a commit: refused here, so no caller can store one by mistake.
  const title = mark.via === 'git' ? null : mark.title;
  const id = randomUUID();
  await sql.execute(
    `INSERT INTO custom_marks (id, workspace_id, app_id, source_id, day, at, ref, title, url, label, via, fetched_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source_id, ref) DO NOTHING`,
    [
      id,
      mark.workspaceId,
      mark.appId,
      mark.sourceId,
      mark.day,
      mark.at,
      mark.ref,
      title,
      mark.url,
      mark.label,
      mark.via,
      now,
      now,
      now,
    ],
  );
  if (options.resolve && mark.ref !== null) {
    const [row] = await sql.query(
      'SELECT id FROM custom_marks WHERE workspace_id = ? AND source_id = ? AND ref = ?',
      [mark.workspaceId, mark.sourceId, mark.ref],
    );
    if (row) return String(row.id);
  }
  return id;
}

/** Rewrites a mark read again inside the window (a feed item edited): the day, the moment, the title and the link; the fetch date moves. A deleted mark is not touched. */
export async function rereadMark(
  sql: Sql,
  workspaceId: string,
  id: string,
  mark: {
    day: string;
    at: number | null;
    title: string | null;
    url: string | null;
    via: CustomMarkVia;
  },
  now: number,
): Promise<void> {
  await sql.execute(
    `UPDATE custom_marks SET day = ?, at = ?, title = ?, url = ?, fetched_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
    [
      mark.day,
      mark.at,
      mark.via === 'git' ? null : mark.title,
      mark.url,
      now,
      now,
      id,
      workspaceId,
    ],
  );
}

export type MarkPatch = Partial<{
  day: string;
  at: number | null;
  title: string;
  url: string | null;
  label: string | null;
}>;

export async function updateMark(
  sql: Sql,
  workspaceId: string,
  id: string,
  patch: MarkPatch,
  now: number,
): Promise<void> {
  const sets: string[] = [];
  const params: Param[] = [];
  for (const [column, value] of [
    ['day', patch.day],
    ['at', patch.at],
    ['title', patch.title],
    ['url', patch.url],
    ['label', patch.label],
  ] as const) {
    if (value === undefined) continue;
    sets.push(`${column} = ?`);
    params.push(value);
  }
  sets.push('updated_at = ?');
  params.push(now);
  await sql.execute(
    `UPDATE custom_marks SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ?`,
    [...params, id, workspaceId],
  );
}

export async function softDeleteMark(
  sql: Sql,
  workspaceId: string,
  id: string,
  by: string,
  now: number,
): Promise<void> {
  await sql.execute(
    'UPDATE custom_marks SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL',
    [now, by, now, id, workspaceId],
  );
}

export async function restoreMark(
  sql: Sql,
  workspaceId: string,
  id: string,
  now: number,
): Promise<void> {
  await sql.execute(
    'UPDATE custom_marks SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ? AND workspace_id = ?',
    [now, id, workspaceId],
  );
}

/** Git marks the history no longer holds (rewritten away): they can be read again if they come back, so they are deleted for good. */
export async function deleteMarksById(
  sql: Sql,
  workspaceId: string,
  ids: readonly string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    await sql.execute(
      `DELETE FROM custom_marks WHERE workspace_id = ? AND via = 'git' AND id IN (${batch.map(() => '?').join(', ')})`,
      [workspaceId, ...batch],
    );
  }
}

/** How many marks a source took in via a push since a time: the rate limit of the ingest. */
export async function countRecentIngest(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  since: number,
): Promise<number> {
  const [row] = await sql.query(
    "SELECT COUNT(*) AS n FROM custom_marks WHERE workspace_id = ? AND source_id = ? AND via IN ('ingest', 'csv', 'manual') AND created_at >= ?",
    [workspaceId, sourceId, since],
  );
  return Number(row?.n ?? 0);
}

export async function countSourcesOfApp(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<number> {
  const [row] = await sql.query(
    'SELECT COUNT(*) AS n FROM custom_sources WHERE workspace_id = ? AND app_id = ?',
    [workspaceId, appId],
  );
  return Number(row?.n ?? 0);
}

// ---------------------------------------------------------------------------------------------
// Points (a series)

export type PointFilter = { from?: string; to?: string };

/** The points of a source, oldest day first (the order of a line). */
export async function listPoints(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  filter: PointFilter = {},
): Promise<PointRow[]> {
  const where = ['workspace_id = ?', 'source_id = ?'];
  const params: Param[] = [workspaceId, sourceId];
  if (filter.from !== undefined) {
    where.push('day >= ?');
    params.push(filter.from);
  }
  if (filter.to !== undefined) {
    where.push('day <= ?');
    params.push(filter.to);
  }
  const rows = await sql.query(
    `SELECT * FROM custom_points WHERE ${where.join(' AND ')} ORDER BY day`,
    params,
  );
  return rows.map(toPoint);
}

export async function getPoint(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  day: string,
): Promise<PointRow | undefined> {
  const [row] = await sql.query(
    'SELECT * FROM custom_points WHERE workspace_id = ? AND source_id = ? AND day = ?',
    [workspaceId, sourceId, day],
  );
  return row ? toPoint(row) : undefined;
}

/** The newest stored point of a source, whatever its day. */
export async function latestPoint(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
): Promise<PointRow | undefined> {
  const [row] = await sql.query(
    'SELECT * FROM custom_points WHERE workspace_id = ? AND source_id = ? ORDER BY day DESC LIMIT 1',
    [workspaceId, sourceId],
  );
  return row ? toPoint(row) : undefined;
}

export async function countPoints(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
): Promise<number> {
  const [row] = await sql.query(
    'SELECT COUNT(*) AS n FROM custom_points WHERE workspace_id = ? AND source_id = ?',
    [workspaceId, sourceId],
  );
  return Number(row?.n ?? 0);
}

/** Which of these days the source already holds a point for (a push of an old day is a replacement, not a new point). */
export async function storedPointDays(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  days: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < days.length; i += 200) {
    const batch = days.slice(i, i + 200);
    const rows = await sql.query(
      `SELECT day FROM custom_points WHERE workspace_id = ? AND source_id = ? AND day IN (${batch.map(() => '?').join(', ')})`,
      [workspaceId, sourceId, ...batch],
    );
    for (const r of rows) out.add(String(r.day));
  }
  return out;
}

/** How many points a source took in by a push, by hand or from a file since a time (the days it holds already do not count: they were replaced): the rate limit. */
export async function countRecentPoints(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  since: number,
): Promise<number> {
  const [row] = await sql.query(
    "SELECT COUNT(*) AS n FROM custom_points WHERE workspace_id = ? AND source_id = ? AND via IN ('ingest', 'csv', 'manual') AND created_at >= ?",
    [workspaceId, sourceId, since],
  );
  return Number(row?.n ?? 0);
}

export type NewPoint = {
  workspaceId: string;
  appId: string;
  sourceId: string;
  day: string;
  value: number;
  via: CustomPointVia;
};

/**
 * Stores the value of a day: a day with no point gets one, a day that has one gets the new value (a webhook sends today's latest count again; a person
 * corrects a day). The way the point came (`via`) stays as the first writer set it, unless `takeOver` says the writer is the poll of a JSON address, which owns
 * the day it read.
 */
export async function upsertPoint(
  sql: Sql,
  point: NewPoint,
  now: number,
  options: { takeOver?: boolean } = {},
): Promise<void> {
  await sql.execute(
    `INSERT INTO custom_points (id, workspace_id, app_id, source_id, day, value, via, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source_id, day) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at${options.takeOver ? ', via = excluded.via' : ''}`,
    [
      randomUUID(),
      point.workspaceId,
      point.appId,
      point.sourceId,
      point.day,
      point.value,
      point.via,
      now,
      now,
    ],
  );
}

/** A point is deleted for good: it can be pushed again. True when there was one. */
export async function deletePoint(
  sql: Sql,
  workspaceId: string,
  sourceId: string,
  day: string,
): Promise<boolean> {
  const n = await sql.execute(
    'DELETE FROM custom_points WHERE workspace_id = ? AND source_id = ? AND day = ?',
    [workspaceId, sourceId, day],
  );
  return n > 0;
}
