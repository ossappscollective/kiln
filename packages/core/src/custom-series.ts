// Custom series of an app's Lifecycle (docs/adr/0083-custom-series.md, phase L7): a numeric LINE per source (a follower count), one value a day, drawn next to the
// store vitals and never merged with them. The rules, in one place and pure: what a value and a point may be, the dot path that reads ONE number out of a JSON
// answer, the CSV of points, and the line as the Lifecycle read carries it (aligned to the day axis of the page). Nothing here reads the network or the database.
//
// A series is context, not an event: it creates no event, gets no watch and no before-and-after, and is not a suspect. A day with no stored point is a gap
// (null), never zero and never interpolated.
import { addDays, daysBetween, isIsoDate } from './analytics.ts';
import {
  CUSTOM_LIMITS,
  type CustomColour,
  type CustomSourceType,
  cleanText,
  type JsonPathSegment,
  MARK_EARLIEST_DAY,
} from './custom-sources.ts';

/** The biggest absolute value a point may hold (a follower count, a download total: well inside what a double keeps exactly enough). */
export const SERIES_MAX_ABS = 1e15;

const NUMBER_TEXT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * A number a person, a webhook, a CSV cell or a JSON answer gave: a finite JSON number, or a numeric string (`"1234"`, `"12.5"`, `"1e3"`). Not a hex number, not
 * `Infinity` or `NaN`, no thousands separator, no unit; at most 1e15 in absolute value. Null for anything else. `-0` is 0.
 */
export function parseSeriesValue(raw: unknown): number | null {
  let value: number;
  if (typeof raw === 'number') value = raw;
  else if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.length === 0 || text.length > 40 || !NUMBER_TEXT.test(text)) return null;
    value = Number(text);
  } else return null;
  if (!Number.isFinite(value) || Math.abs(value) > SERIES_MAX_ABS) return null;
  return value === 0 ? 0 : value;
}

export type JsonNumberRead =
  | { ok: true; value: number }
  | { ok: false; code: 'json_path_missing' | 'json_not_a_number' };

/**
 * Reads the ONE number a path points at in a parsed JSON answer. Keys are looked up as the object's OWN properties (a path cannot reach `toString` or the
 * prototype), an index only on an array. A path that leads nowhere is `json_path_missing`; a value that is not a number (null, a boolean, an object, text that is
 * not a number, a number out of range) is `json_not_a_number`.
 */
export function readJsonNumber(root: unknown, path: readonly JsonPathSegment[]): JsonNumberRead {
  let current: unknown = root;
  for (const segment of path) {
    if (Array.isArray(current)) {
      if (typeof segment !== 'number' || segment >= current.length)
        return { ok: false, code: 'json_path_missing' };
      current = current[segment];
    } else if (typeof current === 'object' && current !== null) {
      const key = String(segment);
      if (!Object.hasOwn(current, key)) return { ok: false, code: 'json_path_missing' };
      current = (current as Record<string, unknown>)[key];
    } else return { ok: false, code: 'json_path_missing' };
  }
  const value = parseSeriesValue(current);
  return value === null ? { ok: false, code: 'json_not_a_number' } : { ok: true, value };
}

/** The short unit of a series (`followers`): cleaned text, at most 16 characters; null when empty. UNTRUSTED TEXT, like a name. */
export const cleanUnit = (raw: unknown): string | null => cleanText(raw, CUSTOM_LIMITS.unit);

// ---------------------------------------------------------------------------------------------
// What a person, a webhook or a CSV file sends

export type PointInput = { day?: unknown; value?: unknown };
export type CleanPoint = { day: string; value: number };
export type PointIssue = 'day_required' | 'invalid_day' | 'value_required' | 'invalid_value';

/**
 * One point as sent: a `day` (YYYY-MM-DD, UTC) from 2000-01-01 up to `today` (a point is a count that was true on a day: no future day), and a `value` (a number
 * or a numeric string, see `parseSeriesValue`).
 */
export function cleanPoint(
  input: PointInput,
  today: string,
): { ok: true; point: CleanPoint } | { ok: false; issue: PointIssue } {
  if (input.day === undefined || input.day === null || input.day === '')
    return { ok: false, issue: 'day_required' };
  if (!isIsoDate(input.day) || input.day < MARK_EARLIEST_DAY || input.day > today)
    return { ok: false, issue: 'invalid_day' };
  if (input.value === undefined || input.value === null || input.value === '')
    return { ok: false, issue: 'value_required' };
  const value = parseSeriesValue(input.value);
  if (value === null) return { ok: false, issue: 'invalid_value' };
  return { ok: true, point: { day: input.day, value } };
}

/** The header names of a CSV file of points, by the column they fill (lower case, spaces, hyphens and underscores ignored). */
const POINT_CSV_COLUMNS: Readonly<Record<string, keyof PointInput>> = {
  day: 'day',
  date: 'day',
  value: 'value',
  count: 'value',
  number: 'value',
};

/** Maps the header cells of a CSV file of points to `day` and `value`; the columns it does not know are ignored. Null when either is missing. */
export function csvPointColumns(header: readonly string[]): Map<number, keyof PointInput> | null {
  const map = new Map<number, keyof PointInput>();
  header.forEach((cell, i) => {
    const key = POINT_CSV_COLUMNS[cell.toLowerCase().replace(/[\s_-]+/g, '')];
    if (key && ![...map.values()].includes(key)) map.set(i, key);
  });
  const fields = [...map.values()];
  return fields.includes('day') && fields.includes('value') ? map : null;
}

/** A CSV row as the point input it describes (an empty cell is absent). */
export function csvRowToPointInput(
  row: readonly string[],
  columns: ReadonlyMap<number, keyof PointInput>,
): PointInput {
  const out: PointInput = {};
  columns.forEach((key, i) => {
    const cell = (row[i] ?? '').trim();
    if (cell !== '') out[key] = cell;
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// The line, as the Lifecycle read carries it

export type SeriesPoint = { day: string; value: number };

/**
 * The stored points on the day axis of a range: one entry per day from `from` to `to` in order, the value where a point is stored and `null` where none is (a
 * gap: never zero, never interpolated). The same axis, length and order as the vitals of the same response.
 */
export function alignPoints(
  range: { from: string; to: string },
  stored: readonly SeriesPoint[],
): { day: string; value: number | null }[] {
  const byDay = new Map(stored.map((p) => [p.day, p.value]));
  const out: { day: string; value: number | null }[] = [];
  const days = daysBetween(range.from, range.to);
  for (let i = 0; i <= days; i++) {
    const day = addDays(range.from, i);
    out.push({ day, value: byDay.get(day) ?? null });
  }
  return out;
}

/** The type of a series source: pushed in (typed, a webhook, a CSV file) or read from a JSON address. */
export type CustomSeriesType = Extract<CustomSourceType, 'ingest' | 'json_url'>;

/** What the Lifecycle read says of one series source (`customSeries[]`; docs/api/lifecycle.md). Never inside `series`: that array is the closed list of vitals. */
export type CustomSeriesApi = {
  /** `cs:<sourceId>`. */
  id: string;
  sourceId: string;
  /** UNTRUSTED TEXT: the lane label when a person set one, else the source name. */
  name: string;
  colour: CustomColour | null;
  /** UNTRUSTED TEXT: at most 16 characters, or null. */
  unit: string | null;
  type: CustomSeriesType;
  /** One entry per day of the requested range, as `series[].points` of the same answer; `value` is null where no point is stored. */
  points: { day: string; value: number | null }[];
  /** The newest stored point of the source, even when it is outside the range. */
  latest: SeriesPoint | null;
  /** Stored points inside the range. */
  days: number;
  /** True: the line is from outside Kiln. Always true; the screens say so. */
  outside: true;
};

export const customSeriesId = (sourceId: string): string => `cs:${sourceId}`;

export function customSeriesApi(
  source: {
    id: string;
    name: string;
    lane: string | null;
    colour: CustomColour | null;
    unit: string | null;
    type: CustomSeriesType;
  },
  stored: readonly SeriesPoint[],
  latest: SeriesPoint | null,
  range: { from: string; to: string },
): CustomSeriesApi {
  const points = alignPoints(range, stored);
  return {
    id: customSeriesId(source.id),
    sourceId: source.id,
    name: source.lane ?? source.name,
    colour: source.colour,
    unit: source.unit,
    type: source.type,
    points,
    latest,
    days: points.filter((p) => p.value !== null).length,
    outside: true,
  };
}
