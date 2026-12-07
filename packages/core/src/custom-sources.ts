// Custom external sources of an app's Lifecycle (docs/adr/0078-custom-sources.md, phase L6): dated marks that come from outside Kiln (a website followed
// through git, posts pushed in by a webhook or typed by a person, an RSS or Atom feed) so they can be read next to the store vitals. Phase L7
// (docs/adr/0083-custom-series.md) adds numeric lines (a follower count) to the same model: their pure rules are in custom-series.ts.
//
// The rules, in one place and pure: the source model, the limits, the trailing window (the DATA RULE: saved data is not read again because it is old), the
// subject and path filters of a git source, the day clusters, the mapping of marks to timeline events and the checks of what a person or a webhook sends.
// Nothing here reads a repository, a feed or the database.
import { addDays, dateToDay, dayToMs, isIsoDate } from './analytics.ts';
import type { TimelineEvent } from './timeline-events.ts';

export const CUSTOM_SOURCE_TYPES = ['git_path', 'ingest', 'feed', 'json_url'] as const;
export type CustomSourceType = (typeof CUSTOM_SOURCE_TYPES)[number];
export const isCustomSourceType = (v: unknown): v is CustomSourceType =>
  typeof v === 'string' && (CUSTOM_SOURCE_TYPES as readonly string[]).includes(v);

/** `marks`: dated points (phase L6). `series`: a numeric line such as followers, one value a day (phase L7, docs/adr/0083-custom-series.md). */
export const CUSTOM_SHAPES = ['marks', 'series'] as const;
export type CustomShape = (typeof CUSTOM_SHAPES)[number];

/** Which shape a type can have: `git_path` and `feed` read marks, `json_url` reads one number (a series), `ingest` takes either (the source says which). */
export const shapeFits = (type: CustomSourceType, shape: CustomShape): boolean =>
  shape === 'marks' ? type !== 'json_url' : type === 'ingest' || type === 'json_url';
/** The shape a source of this type has when the person says nothing. */
export const defaultShapeFor = (type: CustomSourceType): CustomShape =>
  type === 'json_url' ? 'series' : 'marks';

/** How a mark came to be stored. `git` and `feed` marks are read from outside and can be read again; `ingest`, `manual` and `csv` marks cannot. */
export const CUSTOM_MARK_VIA = ['git', 'feed', 'ingest', 'manual', 'csv'] as const;
export type CustomMarkVia = (typeof CUSTOM_MARK_VIA)[number];

/** How a point of a series came to be stored: pushed (a webhook), typed, from a CSV file, or read from a JSON address (`poll`). */
export const CUSTOM_POINT_VIA = ['ingest', 'manual', 'csv', 'poll'] as const;
export type CustomPointVia = (typeof CUSTOM_POINT_VIA)[number];

/** Lane colours: a token the web app maps to a theme-safe colour (never a CSS value from outside). */
export const CUSTOM_COLOURS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] as const;
export type CustomColour = (typeof CUSTOM_COLOURS)[number];
export const isCustomColour = (v: unknown): v is CustomColour =>
  typeof v === 'string' && (CUSTOM_COLOURS as readonly string[]).includes(v);

export const CUSTOM_LIMITS = {
  name: 60,
  title: 200,
  url: 500,
  label: 40,
  externalId: 200,
  /** Path prefixes of a git source, and the length of each. */
  pathPrefixes: 10,
  pathPrefix: 200,
  subjectPattern: 200,
  /** The most characters of a commit subject the filter is run on (a bound for the regular expression). */
  subjectSample: 300,
  feedUrl: 500,
  /** Sources of one app. */
  sourcesPerApp: 10,
  /** Marks stored for one source (the oldest are never dropped: a source over the cap stops taking new ones and says so). */
  marksPerSource: 20_000,
  /** One ingest or CSV request. */
  ingestBatch: 100,
  csvRows: 1000,
  csvBytes: 256 * 1024,
  /** Ingest rate: marks per source per hour (a limit on what a leaked token can write). */
  ingestPerHour: 600,
  /** The short unit of a series (`followers`). */
  unit: 16,
  /** Series: points stored for one source (ten years of days; a source over the cap refuses new days and says so), and new points an hour (counted from the stored rows). */
  pointsPerSource: 3660,
  pointsPerHour: 600,
  /** `json_url`: the body read, the redirects followed, the length of the dot path and its segments. */
  jsonBytes: 256 * 1024,
  jsonRedirects: 3,
  jsonPath: 200,
  jsonPathSegments: 10,
  /** Git: the most commits a first sync reads, and the most one incremental read lists. */
  gitFirstCommits: 5000,
  gitCommits: 1000,
  /** Feed: items kept per read, the body size read, redirects followed. */
  feedItems: 200,
  feedBytes: 1024 * 1024,
  feedRedirects: 3,
} as const;

export type IngestRoom = 'ok' | 'rate_limited' | 'source_full';

/**
 * Can a source take `fresh` new marks or points? `recent` are the ones it took in the last hour and `stored` all it holds (both counted from the stored rows, so a
 * retry of what is already stored costs nothing). The hour's limit is checked first: a leaked token cannot fill a source faster than `perHour`, and a source at its
 * ceiling stops taking new ones (what is stored is never dropped to make room).
 */
export function checkIngestRoom(
  counts: { stored: number; recent: number; fresh: number },
  limits: { perHour: number; total: number },
): IngestRoom {
  if (counts.recent + counts.fresh > limits.perHour) return 'rate_limited';
  if (counts.stored + counts.fresh > limits.total) return 'source_full';
  return 'ok';
}

/**
 * The trailing window of a type: the days back that may still change. Git rewrites history (a force push, a rebase) a few days back; a feed edits a
 * recent item; a pushed mark never changes unless a person edits it. Only this window is read on a sync; older is final; a forced refresh is the one way
 * past it (docs/adr/0078-custom-sources.md, the data rule).
 */
export const CUSTOM_WINDOW_DAYS: Readonly<Record<CustomSourceType, number>> = {
  git_path: 7,
  feed: 3,
  ingest: 0,
  // A series source writes only the day it is read on; the days behind it are final.
  json_url: 0,
};
/** Does the type read a window of days again (so a person may set its length)? Pushed and one-number sources have none. */
export const hasTrailingWindow = (type: CustomSourceType): boolean =>
  type === 'git_path' || type === 'feed';
export const CUSTOM_MAX_WINDOW_DAYS = 30;

/**
 * A source is watched by default when a person or a tool wrote the mark on purpose (ingest, manual); git and feed are noisy (one commit per fix), so off.
 * A series is context, never an event: it has no watch.
 */
export const defaultWatchFor = (type: CustomSourceType, shape: CustomShape = 'marks'): boolean =>
  type === 'ingest' && shape === 'marks';

/** Why a read of a source failed, as a code (never the text of an error): the screens write the sentence. */
export const CUSTOM_ERROR_CODES = [
  'no_repository',
  'repository_missing',
  'repository_unreadable',
  'branch_missing',
  'git_failed',
  'feed_blocked',
  'feed_unreachable',
  'feed_status',
  'feed_too_large',
  'feed_not_a_feed',
  'feed_redirect',
  'json_blocked',
  'json_unreachable',
  'json_status',
  'json_too_large',
  'json_not_json',
  'json_redirect',
  'json_path_missing',
  'json_not_a_number',
  'rate_limited',
  'timeout',
  'unexpected',
] as const;
export type CustomErrorCode = (typeof CUSTOM_ERROR_CODES)[number];

/** Does the source read anything on a schedule? Ingest is pushed in. */
export const isPolled = (type: CustomSourceType): boolean => type !== 'ingest';

// ---------------------------------------------------------------------------------------------
// The trailing window

export type SyncPlan =
  /** Nothing to read (an ingest source, or a source that is off). */
  | { mode: 'none'; from: null }
  /** The first read of a source, or a forced refresh: the whole history, bounded by the caller's caps. */
  | { mode: 'full'; from: null }
  /** Incremental: from this day on (the window before the last sync, and everything since). */
  | { mode: 'window'; from: string };

/**
 * What to read on this sync. `lastDay` is the day of the last successful sync (null: never). The window starts `windowDays` before it, so that what may
 * have changed since is read again and what a gap in syncing missed (the server was off for a month) is read too. A day older than `from` is final.
 */
export function planSync(input: {
  type: CustomSourceType;
  windowDays: number;
  lastDay: string | null;
  force: boolean;
}): SyncPlan {
  if (!isPolled(input.type)) return { mode: 'none', from: null };
  if (input.force || input.lastDay === null) return { mode: 'full', from: null };
  const days = Math.min(Math.max(Math.trunc(input.windowDays), 0), CUSTOM_MAX_WINDOW_DAYS);
  return { mode: 'window', from: addDays(input.lastDay, -days) };
}

/** Is a mark of this day final under this plan (never read again)? A full read touches everything. */
export const isFinalDay = (day: string, plan: SyncPlan): boolean =>
  plan.mode === 'window' && day < plan.from;

export type StoredRef = { ref: string; day: string; deleted: boolean };
export type IncomingMark = {
  ref: string;
  day: string;
  at: number | null;
  title: string | null;
  url: string | null;
  label: string | null;
};

export type MarkPlan = {
  /** Marks not stored yet. */
  insert: IncomingMark[];
  /** Marks stored, inside the window, read again (a feed item edited). */
  update: IncomingMark[];
  /** Stored marks whose reference was not read again inside the window (git only: history rewritten away); the caller deletes them. */
  gone: string[];
  /** Incoming marks of a final day that are already stored: left exactly as they are. */
  untouched: number;
};

/**
 * Applies the window to what a read brought. An incoming mark that is not stored is always inserted (a feed that lists an old item for the first time); one
 * that is stored is rewritten only inside the window (older is final). `reconcile` (git): a stored mark of the window that the read did not bring is gone
 * (the history was rewritten); a feed drops old items from its list, so it never reconciles. A mark the person deleted stays deleted (it is stored).
 */
export function planMarks(input: {
  stored: readonly StoredRef[];
  incoming: readonly IncomingMark[];
  plan: SyncPlan;
  reconcile: boolean;
}): MarkPlan {
  const byRef = new Map(input.stored.map((s) => [s.ref, s]));
  const seen = new Set<string>();
  const out: MarkPlan = { insert: [], update: [], gone: [], untouched: 0 };
  for (const m of input.incoming) {
    if (seen.has(m.ref)) continue;
    seen.add(m.ref);
    const known = byRef.get(m.ref);
    if (!known) out.insert.push(m);
    else if (known.deleted || isFinalDay(known.day, input.plan)) out.untouched += 1;
    else out.update.push(m);
  }
  if (input.reconcile && input.plan.mode !== 'none') {
    for (const s of input.stored)
      if (!seen.has(s.ref) && !isFinalDay(s.day, input.plan)) out.gone.push(s.ref);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Git: the path and subject filters

/**
 * A path prefix of a repository: no leading slash, no `.` or `..` segment, no backslash, no `.git`, a trailing slash kept as a folder. `docs-site` and
 * `docs-site/` both name the folder (a prefix without a slash would also match `docs-site-old`, so a prefix is always a folder or a whole file name).
 */
export function normalisePathPrefix(raw: string): string | null {
  const p = raw.trim().replace(/^\.\//, '');
  if (p === '' || p.length > CUSTOM_LIMITS.pathPrefix) return null;
  if (p.startsWith('/') || p.includes('\\') || /[\0-\x1f\x7f]/.test(p) || /[*?[\]]/.test(p))
    return null;
  const segments = p.replace(/\/$/, '').split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git'))
    return null;
  return p.endsWith('/') ? p : `${p}/`;
}

/** Does a changed file sit under one of the prefixes (normalised, folder form)? A prefix `docs-site/` matches `docs-site/a.md` and not `docs-site-old/a.md`. */
export const pathMatches = (path: string, prefixes: readonly string[]): boolean =>
  prefixes.some((p) => path.startsWith(p) || `${path}/` === p);

/** Does a commit that changed these files touch the prefixes? An empty prefix list matches everything (the subject filter decides). */
export const touchesPaths = (files: readonly string[], prefixes: readonly string[]): boolean =>
  prefixes.length === 0 || files.some((f) => pathMatches(f, prefixes));

/** A pattern whose repetition is nested, the shape that makes a regular expression run for ever on a crafted subject. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;

export type SubjectFilter = { ok: true; test: (subject: string) => boolean } | { ok: false };

/**
 * The fallback filter of a git source: a regular expression on the commit subject (`^\w+\(website\)`). Only the first `subjectSample` characters of a
 * subject are tested, a pattern is at most `subjectPattern` long and a pattern with a repeated group that itself repeats is refused. Case is ignored.
 */
export function compileSubjectFilter(pattern: string): SubjectFilter {
  if (
    pattern === '' ||
    pattern.length > CUSTOM_LIMITS.subjectPattern ||
    NESTED_REPEAT.test(pattern)
  )
    return { ok: false };
  try {
    const re = new RegExp(pattern, 'i');
    return { ok: true, test: (subject) => re.test(subject.slice(0, CUSTOM_LIMITS.subjectSample)) };
  } catch {
    return { ok: false };
  }
}

export type GitPathConfig = {
  /** A repository of the workspace; null is the app's own linked repository. */
  repositoryId: string | null;
  /** Folder prefixes (normalised). Empty needs a subject filter. */
  paths: string[];
  /** A branch; null is the default branch. */
  branch: string | null;
  /** A regular expression on the commit subject; null is none. A commit must pass the paths AND the filter when both are given. */
  subjectFilter: string | null;
};
export type FeedConfig = { url: string };
/** `json_url`: a public https address that answers JSON, and the dot path of the ONE number to read (`followers.count`, `data.0.total`). */
export type JsonUrlConfig = { url: string; path: string };
export type IngestConfig = Record<string, never>;
export type CustomConfig = GitPathConfig | FeedConfig | JsonUrlConfig | IngestConfig;

export type ConfigIssue = { path: string; code: string };

/** One step of a JSON path: a key of an object, or an index of an array. */
export type JsonPathSegment = string | number;

const JSON_KEY = /^[A-Za-z0-9_-]{1,50}$/;
const JSON_INDEX = /^(?:0|[1-9]\d{0,5})$/;
/** Names that only exist to reach the prototype chain: never a key of someone's JSON. */
const JSON_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The dot path of a `json_url` source: `a.b.0.c`. A segment is a key (letters, digits, `_` and `-`) or an array index (`0`, `12`). Nothing else: no wildcard,
 * no filter, no bracket, no quoting, no expression, no `..`; at most 10 segments and 200 characters. Null when the path is not one.
 */
export function parseJsonPath(raw: string): JsonPathSegment[] | null {
  if (raw.length === 0 || raw.length > CUSTOM_LIMITS.jsonPath) return null;
  const parts = raw.split('.');
  if (parts.length > CUSTOM_LIMITS.jsonPathSegments) return null;
  const out: JsonPathSegment[] = [];
  for (const part of parts) {
    if (JSON_INDEX.test(part)) out.push(Number(part));
    // A number that is not an index (`01`, `1234567`) is neither an index nor a key: refused, never guessed.
    else if (
      JSON_KEY.test(part) &&
      !/^\d+$/.test(part) &&
      !JSON_FORBIDDEN_KEYS.has(part.toLowerCase())
    )
      out.push(part);
    else return null;
  }
  return out;
}

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

/** Does a commit belong to a git source? `subject` is read from the repository for the test and never kept. */
export function commitQualifies(
  commit: { files: readonly string[] | null; subject: string },
  config: Pick<GitPathConfig, 'paths' | 'subjectFilter'>,
): boolean {
  // `files: null`: the source already applied the paths (git's pathspec, GitHub's `path`), nothing to check.
  if (commit.files !== null && !touchesPaths(commit.files, config.paths)) return false;
  if (config.subjectFilter === null) return config.paths.length > 0;
  const filter = compileSubjectFilter(config.subjectFilter);
  return filter.ok && filter.test(commit.subject);
}

/**
 * Checks and normalises the config a person sent for a type. Returns the config as it is stored (no secrets: a feed or JSON URL with a password is refused, a
 * private one needs a token the project does not store) or the issues by field. The URL's host is checked again by the fetcher (SSRF), not here. A series'
 * unit is not config (it is a column of the source), and a pushed source has none.
 */
export function checkConfig(
  type: CustomSourceType,
  raw: unknown,
): { ok: true; config: CustomConfig } | { ok: false; issues: ConfigIssue[] } {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const issues: ConfigIssue[] = [];
  if (type === 'ingest') return { ok: true, config: {} };
  if (type === 'feed' || type === 'json_url') {
    const url = typeof input.url === 'string' ? input.url.trim() : '';
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (
      url.length === 0 ||
      url.length > CUSTOM_LIMITS.feedUrl ||
      !parsed ||
      parsed.protocol !== 'https:'
    )
      issues.push({ path: 'url', code: 'invalid_url' });
    else if (parsed.username !== '' || parsed.password !== '')
      issues.push({ path: 'url', code: 'url_has_credentials' });
    if (type === 'feed')
      return issues.length > 0 ? { ok: false, issues } : { ok: true, config: { url } };
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    if (parseJsonPath(path) === null) issues.push({ path: 'path', code: 'invalid_json_path' });
    return issues.length > 0 ? { ok: false, issues } : { ok: true, config: { url, path } };
  }
  const paths: string[] = [];
  const rawPaths = Array.isArray(input.paths) ? input.paths : [];
  if (rawPaths.length > CUSTOM_LIMITS.pathPrefixes)
    issues.push({ path: 'paths', code: 'too_many' });
  rawPaths.slice(0, CUSTOM_LIMITS.pathPrefixes).forEach((p, i) => {
    const n = typeof p === 'string' ? normalisePathPrefix(p) : null;
    if (n === null) issues.push({ path: `paths.${i}`, code: 'invalid_path' });
    else if (!paths.includes(n)) paths.push(n);
  });
  const subject =
    typeof input.subjectFilter === 'string' && input.subjectFilter.trim() !== ''
      ? input.subjectFilter.trim()
      : null;
  if (subject !== null && !compileSubjectFilter(subject).ok)
    issues.push({ path: 'subjectFilter', code: 'invalid_pattern' });
  if (paths.length === 0 && subject === null && issues.length === 0)
    issues.push({ path: 'paths', code: 'paths_or_filter_needed' });
  const branch =
    typeof input.branch === 'string' && input.branch.trim() !== '' ? input.branch.trim() : null;
  if (branch !== null && (!BRANCH.test(branch) || /\.\.|\/\/|\.lock$|\/$|@\{/.test(branch)))
    issues.push({ path: 'branch', code: 'invalid_branch' });
  const repositoryId =
    typeof input.repositoryId === 'string' && input.repositoryId !== '' ? input.repositoryId : null;
  if (repositoryId !== null && repositoryId.length > 100)
    issues.push({ path: 'repositoryId', code: 'invalid_repository' });
  return issues.length > 0
    ? { ok: false, issues }
    : { ok: true, config: { repositoryId, paths, branch, subjectFilter: subject } };
}

// ---------------------------------------------------------------------------------------------
// What a person, a webhook or a CSV file sends

/** Text from outside: control characters out, white space collapsed, cut (never rejected for being long). The caller escapes it where it is drawn. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw
    .replace(/[\0-\x08\x0b-\x1f\x7f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t === '') return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A link to keep: an absolute http(s) URL without credentials, at most `url` long; anything else is dropped (a `javascript:` link is never kept). */
export function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (t === '' || t.length > CUSTOM_LIMITS.url) return null;
  try {
    const u = new URL(t);
    if (
      (u.protocol !== 'https:' && u.protocol !== 'http:') ||
      u.username !== '' ||
      u.password !== ''
    )
      return null;
    return u.toString();
  } catch {
    return null;
  }
}

export type MarkInput = {
  title?: unknown;
  day?: unknown;
  timestamp?: unknown;
  url?: unknown;
  kind?: unknown;
  externalId?: unknown;
};

export type CleanMark = {
  day: string;
  at: number | null;
  title: string;
  url: string | null;
  label: string | null;
  ref: string | null;
};

export type MarkIssue = 'title_required' | 'day_required' | 'invalid_day' | 'invalid_timestamp';

/** The earliest day a mark may have (a mistyped year is refused) and how far past today it may be (a time zone's tomorrow). */
export const MARK_EARLIEST_DAY = '2000-01-01';
export const MARK_FUTURE_DAYS = 1;

/**
 * One mark as sent: a title, and a `day` (YYYY-MM-DD) or a `timestamp` (epoch milliseconds, or an ISO 8601 string with a zone). When both are given the day
 * is the person's own day (the post was made at 23:30 in their time zone) and the timestamp is kept as the moment. `externalId` makes a push idempotent.
 */
export function cleanMark(
  input: MarkInput,
  today: string,
): { ok: true; mark: CleanMark } | { ok: false; issue: MarkIssue } {
  const title = cleanText(input.title, CUSTOM_LIMITS.title);
  if (title === null) return { ok: false, issue: 'title_required' };
  let at: number | null = null;
  if (input.timestamp !== undefined && input.timestamp !== null && input.timestamp !== '') {
    const ms =
      typeof input.timestamp === 'number'
        ? input.timestamp
        : typeof input.timestamp === 'string' && /[T ]\d{2}:\d{2}/.test(input.timestamp)
          ? Date.parse(input.timestamp)
          : Number.NaN;
    if (!Number.isFinite(ms) || ms < dayToMs(MARK_EARLIEST_DAY))
      return { ok: false, issue: 'invalid_timestamp' };
    at = Math.trunc(ms);
  }
  let day: string | null = null;
  if (input.day !== undefined && input.day !== null && input.day !== '') {
    if (!isIsoDate(input.day)) return { ok: false, issue: 'invalid_day' };
    day = input.day;
  } else if (at !== null) day = dateToDay(at);
  if (day === null) return { ok: false, issue: 'day_required' };
  if (day < MARK_EARLIEST_DAY || day > addDays(today, MARK_FUTURE_DAYS))
    return { ok: false, issue: 'invalid_day' };
  const ext = cleanText(input.externalId, CUSTOM_LIMITS.externalId);
  return {
    ok: true,
    mark: {
      day,
      at,
      title,
      url: cleanUrl(input.url),
      label: cleanText(input.kind, CUSTOM_LIMITS.label),
      ref: ext,
    },
  };
}

/** The header names of a CSV file of marks, by the column they fill (lower case, spaces and underscores ignored). */
const CSV_COLUMNS: Readonly<Record<string, keyof MarkInput>> = {
  title: 'title',
  text: 'title',
  day: 'day',
  date: 'day',
  timestamp: 'timestamp',
  time: 'timestamp',
  datetime: 'timestamp',
  url: 'url',
  link: 'url',
  kind: 'kind',
  label: 'kind',
  type: 'kind',
  externalid: 'externalId',
  id: 'externalId',
  guid: 'externalId',
};

/** Maps the header cells of a CSV file to the mark fields; the columns it does not know are ignored. Null when there is no title column or no day or timestamp column. */
export function csvColumns(header: readonly string[]): Map<number, keyof MarkInput> | null {
  const map = new Map<number, keyof MarkInput>();
  header.forEach((cell, i) => {
    const key = CSV_COLUMNS[cell.toLowerCase().replace(/[\s_-]+/g, '')];
    if (key && ![...map.values()].includes(key)) map.set(i, key);
  });
  const fields = [...map.values()];
  if (!fields.includes('title') || !(fields.includes('day') || fields.includes('timestamp')))
    return null;
  return map;
}

/** A CSV row as the mark input it describes. */
export function csvRowToInput(
  row: readonly string[],
  columns: ReadonlyMap<number, keyof MarkInput>,
): MarkInput {
  const out: MarkInput = {};
  columns.forEach((key, i) => {
    const cell = (row[i] ?? '').trim();
    if (cell === '') return;
    out[key] = key === 'timestamp' && /^\d{10,13}$/.test(cell) ? Number(cell) : cell;
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Day clusters and events

/** What the lifecycle needs to know of a source to draw its lane. */
export type CustomSourceView = {
  id: string;
  name: string;
  type: CustomSourceType;
  shape: CustomShape;
  colour: CustomColour | null;
  /** A person's own lane label (for example `Website`); null is the source name. */
  lane: string | null;
  watch: boolean;
};

export type CustomMarkView = {
  day: string;
  at: number | null;
  ref: string | null;
  /** Null for a git mark: the title is read from the clone when someone asks. */
  title: string | null;
  url: string | null;
  label: string | null;
};

export type DayCluster = {
  /** `<sourceId>:<day>`. */
  key: string;
  day: string;
  count: number;
  /** The marks of the day, oldest first (a mark with no time after those with one, then by reference). */
  marks: CustomMarkView[];
};

const byMoment = (a: CustomMarkView, b: CustomMarkView): number =>
  (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY) ||
  (a.ref ?? '').localeCompare(b.ref ?? '') ||
  (a.title ?? '').localeCompare(b.title ?? '');

/** Same-day marks of one source are one event: the key is `<sourceId>:<day>`. Oldest day first. */
export function clusterByDay(sourceId: string, marks: readonly CustomMarkView[]): DayCluster[] {
  const days = new Map<string, CustomMarkView[]>();
  for (const m of marks) {
    const list = days.get(m.day);
    if (list) list.push(m);
    else days.set(m.day, [m]);
  }
  return [...days.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([day, list]) => ({
      key: `${sourceId}:${day}`,
      day,
      count: list.length,
      marks: list.slice().sort(byMoment),
    }));
}

/** What a custom event says about where it came from (a TimelineEvent of kind `custom` carries it). */
export type CustomEventInfo = {
  sourceId: string;
  /** UNTRUSTED TEXT: the name a person gave the source. */
  sourceName: string;
  sourceType: CustomSourceType;
  /** The lane label: a person's own, else the source name. */
  lane: string;
  colour: CustomColour | null;
  /** Marks of the source on this day. */
  count: number;
  /** The link of the first mark; null for a git mark (the web app builds nothing from a commit). */
  url: string | null;
  /** The kind label of the first mark (`post`, `release notes`), or null. */
  markLabel: string | null;
  /** The first marks of the day (at most `CUSTOM_EVENT_ITEMS`; `count` is the whole): UNTRUSTED text. A git mark has no title (null): the screen reads it on demand. */
  items: { title: string | null; url: string | null; label: string | null }[];
  /** True: the event is from outside Kiln. Always true for a custom event; the screens say so. */
  outside: true;
  /** The source's own switch: a watch is recorded for this event. */
  watch: boolean;
};

/** The most marks of one day an event carries (the rest are counted). */
export const CUSTOM_EVENT_ITEMS = 5;

export const customEventId = (sourceId: string, day: string): string => `c:${sourceId}:${day}`;

/** The source id and day an event id of a custom event holds; null for any other id. */
export function parseCustomEventId(id: string): { sourceId: string; day: string } | null {
  const m = /^c:(.+):(\d{4}-\d{2}-\d{2})$/.exec(id);
  return m ? { sourceId: m[1] as string, day: m[2] as string } : null;
}

/**
 * The events of one source: one per day with marks. The title is the first mark's (UNTRUSTED text; null for git: Kiln stores no commit text), the count is
 * the marks of the day. No merging with another source or with Kiln's own events, and a day with no mark has no event (null is not zero: nothing is drawn).
 */
export function customEvents(
  source: CustomSourceView,
  marks: readonly CustomMarkView[],
): TimelineEvent[] {
  return clusterByDay(source.id, marks).map((c) => {
    const first = c.marks[0] as CustomMarkView;
    return {
      id: customEventId(source.id, c.day),
      day: c.day,
      kind: 'custom',
      origin: 'custom',
      label: null,
      title: first.title,
      note: null,
      version: null,
      liveDay: c.day,
      waitsForRelease: false,
      custom: {
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
        lane: source.lane ?? source.name,
        colour: source.colour,
        count: c.count,
        url: first.url,
        markLabel: first.label,
        items: c.marks
          .slice(0, CUSTOM_EVENT_ITEMS)
          .map((m) => ({ title: m.title, url: m.url, label: m.label })),
        outside: true,
        watch: source.watch,
      },
    } satisfies TimelineEvent;
  });
}
