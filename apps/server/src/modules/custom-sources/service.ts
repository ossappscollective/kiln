import { AnalyticsError, parseTable } from '@kiln/connectors';
import {
  type CleanPoint,
  type ConfigIssue,
  CUSTOM_LIMITS,
  CUSTOM_MAX_WINDOW_DAYS,
  CUSTOM_WINDOW_DAYS,
  type CustomColour,
  type CustomMarkVia,
  type CustomPointVia,
  type CustomSeriesApi,
  type CustomShape,
  type CustomSourceType,
  checkConfig,
  checkIngestRoom,
  cleanMark,
  cleanPoint,
  cleanText,
  cleanUnit,
  csvColumns,
  csvPointColumns,
  csvRowToInput,
  csvRowToPointInput,
  customEvents,
  customSeriesApi,
  dateToDay,
  defaultShapeFor,
  defaultWatchFor,
  type FeedConfig,
  type GitPathConfig,
  hasTrailingWindow,
  isPolled,
  type JsonUrlConfig,
  type MarkIssue,
  type PointIssue,
  planSync,
  shapeFits,
  type TimelineEvent,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import { getApp } from '../../services/apps.ts';
import { type Failure, failure, getRepository } from '../../services/repositories.ts';
import { feedMarks, readFeed, readGit, readJsonUrl, readSubjects } from './read.ts';
import {
  countMarks,
  countPoints,
  countRecentIngest,
  countRecentPoints,
  countSourcesOfApp,
  deletePoint,
  deleteSource,
  getMark,
  getPoint,
  getSource,
  insertMark,
  insertSource,
  knownRefs,
  latestPoint,
  listMarks,
  listPoints,
  listSources,
  type MarkRow,
  type PointRow,
  restoreMark,
  type SourceRow,
  softDeleteMark,
  storedPointDays,
  updateMark,
  updateSource,
  upsertPoint,
} from './store.ts';
import type { CustomSourcesContext } from './sync.ts';

/**
 * Custom sources (docs/api/custom-sources.md, docs/adr/0078-custom-sources.md): the logic behind the routes. A source is outside data an app's Lifecycle can show
 * next to the store vitals; its marks are dated points, or (shape `series`, docs/adr/0083-custom-series.md) it is a numeric line of one value a day. Everything a
 * person, a webhook, a feed or a JSON address sends is untrusted text: it is cleaned and cut here, stored as text, and escaped by every screen and wrapped as
 * untrusted data by MCP.
 */

const MINUTE = 60_000;
export const INGEST_WINDOW_MS = 60 * MINUTE;

/** `invalid_day` as `invalidDay`: the codes of the screens are dot.case with camel case words. */
const camel = (code: string): string =>
  code.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

const bad = (field: string, message: string, code: string): Failure =>
  failure(422, 'invalid_request', message, {
    issues: [{ path: field, message: code }],
    ...coded(`customSources.${camel(code)}`),
  });

const issuesOf = (issues: ConfigIssue[]): Failure =>
  failure(422, 'invalid_request', 'The source settings are not valid.', {
    issues: issues.map((i) => ({ path: `config.${i.path}`, message: i.code })),
    ...coded('customSources.invalidConfig'),
  });

// ---------------------------------------------------------------------------------------------
// Views

export type SourceView = ReturnType<typeof sourceView>;

export function sourceView(
  s: SourceRow,
  marks: { total: number; live: number },
  next: { mode: 'full' | 'window' | 'none'; from: string | null },
  series: { points: number; latest: PointRow | undefined },
) {
  return {
    id: s.id,
    appId: s.appId,
    name: s.name,
    type: s.type,
    shape: s.shape,
    config: s.config,
    watch: s.watch,
    colour: s.colour,
    lane: s.lane,
    unit: s.unit,
    enabled: s.enabled,
    windowDays: s.windowDays,
    polled: isPolled(s.type),
    lastSyncAt: s.lastSyncAt,
    lastErrorCode: s.lastErrorCode,
    truncated: s.truncated,
    marks,
    /** A series: the days with a stored point (0 for marks) and the newest one, or null. */
    points: series.points,
    latest: series.latest ? { day: series.latest.day, value: series.latest.value } : null,
    /** What the next scheduled read starts from: `full` for a source never read, else the first day it reads again (older is final). */
    next,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

async function viewOf(db: Database, s: SourceRow) {
  const isSeries = s.shape === 'series';
  const marks = isSeries ? { total: 0, live: 0 } : await countMarks(db, s.workspaceId, s.id);
  const series = isSeries
    ? {
        points: await countPoints(db, s.workspaceId, s.id),
        latest: await latestPoint(db, s.workspaceId, s.id),
      }
    : { points: 0, latest: undefined };
  const plan = planSync({
    type: s.type,
    windowDays: s.windowDays,
    lastDay: s.lastSyncAt === null ? null : dateToDay(s.lastSyncAt),
    force: false,
  });
  return sourceView(s, marks, { mode: plan.mode, from: plan.from }, series);
}

export type MarkView = {
  id: string;
  sourceId: string;
  day: string;
  at: number | null;
  /** The commit sha (git), the item guid (feed) or the externalId a webhook sent; null for a mark typed in. */
  ref: string | null;
  /** UNTRUSTED TEXT. Null for a git mark (Kiln stores no commit text); `titleSource: 'repository'` marks a title read from the repository for this answer only. */
  title: string | null;
  titleSource: 'stored' | 'repository' | 'none';
  url: string | null;
  label: string | null;
  via: CustomMarkVia;
  deleted: boolean;
  fetchedAt: number;
};

const markView = (m: MarkRow, title: { text: string; source: 'repository' } | null): MarkView => ({
  id: m.id,
  sourceId: m.sourceId,
  day: m.day,
  at: m.at,
  ref: m.ref,
  title: title ? title.text : m.title,
  titleSource: title ? 'repository' : m.title === null ? 'none' : 'stored',
  url: m.url,
  label: m.label,
  via: m.via,
  deleted: m.deletedAt !== null,
  fetchedAt: m.fetchedAt,
});

// ---------------------------------------------------------------------------------------------
// Sources

export async function listAppSources(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string },
): Promise<{ ok: true; sources: SourceView[] } | Failure> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const sources = await listSources(ctx.db, input.workspaceId, { appId: app.id });
  return { ok: true, sources: await Promise.all(sources.map((s) => viewOf(ctx.db, s))) };
}

export async function getAppSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string },
): Promise<{ ok: true; source: SourceView; row: SourceRow } | Failure> {
  const row = await getSource(ctx.db, input.workspaceId, input.sourceId);
  if (!row || row.appId !== input.appId) return failure(404, 'not_found');
  return { ok: true, source: await viewOf(ctx.db, row), row };
}

export type SourceInput = {
  name: string;
  type: CustomSourceType;
  /** `marks` (default) or `series`; a `json_url` source is a series. */
  shape?: CustomShape | undefined;
  /** A series: its short unit (`followers`). */
  unit?: string | null | undefined;
  config?: unknown;
  watch?: boolean | undefined;
  colour?: CustomColour | null | undefined;
  lane?: string | null | undefined;
  enabled?: boolean | undefined;
  windowDays?: number | undefined;
};

const checkName = (raw: string): string | Failure => {
  const name = cleanText(raw, CUSTOM_LIMITS.name);
  return name ?? bad('name', 'A source needs a name.', 'nameRequired');
};

/** The unit of a source: cleaned text for a series, null for none; a marks source has no unit (refused when one is given). */
function unitOf(shape: CustomShape, raw: string | null | undefined): string | null | Failure {
  if (raw === undefined || raw === null) return null;
  if (shape !== 'series')
    return bad('unit', 'Only a line of numbers has a unit.', 'unitOnlySeries');
  return cleanUnit(raw);
}

/** The repository a git source reads must exist in the workspace, or the app must have its own. */
async function checkGitConfig(
  db: Database,
  workspaceId: string,
  appRepositoryId: string | null,
  config: GitPathConfig,
): Promise<Failure | null> {
  if (config.repositoryId !== null) {
    if (!(await getRepository(db, workspaceId, config.repositoryId)))
      return bad('config.repositoryId', 'That repository is not connected.', 'repositoryNotFound');
  } else if (!appRepositoryId)
    return bad('config.repositoryId', 'The app has no repository: name one.', 'noRepository');
  return null;
}

export async function createSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; by: string; data: SourceInput },
): Promise<{ ok: true; source: SourceView; row: SourceRow } | Failure> {
  const { db } = ctx;
  const app = await getApp(db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const name = checkName(input.data.name);
  if (typeof name !== 'string') return name;
  const shape = input.data.shape ?? defaultShapeFor(input.data.type);
  if (!shapeFits(input.data.type, shape))
    return bad('shape', 'A source of this type cannot have this shape.', 'shapeNotForType');
  const unit = unitOf(shape, input.data.unit);
  if (typeof unit !== 'string' && unit !== null) return unit;
  if (shape === 'series' && input.data.watch === true)
    return bad(
      'watch',
      'A line of numbers is context, not an event: it has no watch.',
      'seriesNoWatch',
    );
  const checked = checkConfig(input.data.type, input.data.config ?? {});
  if (!checked.ok) return issuesOf(checked.issues);
  if (input.data.type === 'git_path') {
    const refused = await checkGitConfig(
      db,
      input.workspaceId,
      app.repositoryId ?? null,
      checked.config as GitPathConfig,
    );
    if (refused) return refused;
  }
  if ((await countSourcesOfApp(db, input.workspaceId, app.id)) >= CUSTOM_LIMITS.sourcesPerApp)
    return failure(409, 'too_many_sources', 'An app can have at most 10 sources.', {
      limit: CUSTOM_LIMITS.sourcesPerApp,
      ...coded('customSources.tooMany'),
    });
  const windowDays = hasTrailingWindow(input.data.type)
    ? Math.min(
        Math.max(Math.trunc(input.data.windowDays ?? CUSTOM_WINDOW_DAYS[input.data.type]), 0),
        CUSTOM_MAX_WINDOW_DAYS,
      )
    : 0;
  const row = await insertSource(
    db,
    {
      workspaceId: input.workspaceId,
      appId: app.id,
      name,
      type: input.data.type,
      shape,
      config: checked.config,
      watch: shape === 'series' ? false : (input.data.watch ?? defaultWatchFor(input.data.type)),
      colour: input.data.colour ?? null,
      lane: input.data.lane === undefined ? null : cleanText(input.data.lane, CUSTOM_LIMITS.name),
      unit,
      enabled: input.data.enabled ?? true,
      windowDays,
      createdBy: input.by,
    },
    ctx.now(),
  );
  return { ok: true, source: await viewOf(db, row), row };
}

export type SourcePatchInput = {
  name?: string | undefined;
  unit?: string | null | undefined;
  config?: unknown;
  watch?: boolean | undefined;
  colour?: CustomColour | null | undefined;
  lane?: string | null | undefined;
  enabled?: boolean | undefined;
  windowDays?: number | undefined;
};

export async function patchSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string; data: SourcePatchInput },
): Promise<{ ok: true; source: SourceView; row: SourceRow; changed: string[] } | Failure> {
  const { db } = ctx;
  const row = await getSource(db, input.workspaceId, input.sourceId);
  if (!row || row.appId !== input.appId) return failure(404, 'not_found');
  const patch: Parameters<typeof updateSource>[3] = {};
  const changed: string[] = [];
  const d = input.data;
  if (d.name !== undefined) {
    const name = checkName(d.name);
    if (typeof name !== 'string') return name;
    if (name !== row.name) {
      patch.name = name;
      changed.push('name');
    }
  }
  if (d.config !== undefined) {
    const checked = checkConfig(row.type, d.config);
    if (!checked.ok) return issuesOf(checked.issues);
    if (row.type === 'git_path') {
      const app = await getApp(db, input.workspaceId, input.appId);
      const refused = await checkGitConfig(
        db,
        input.workspaceId,
        app?.repositoryId ?? null,
        checked.config as GitPathConfig,
      );
      if (refused) return refused;
    }
    if (JSON.stringify(checked.config) !== JSON.stringify(row.config)) {
      patch.config = checked.config;
      changed.push('config');
    }
  }
  if (d.unit !== undefined) {
    const unit = unitOf(row.shape, d.unit);
    if (typeof unit !== 'string' && unit !== null) return unit;
    if (unit !== row.unit) {
      patch.unit = unit;
      changed.push('unit');
    }
  }
  if (d.watch !== undefined && d.watch !== row.watch) {
    if (row.shape === 'series')
      return bad(
        'watch',
        'A line of numbers is context, not an event: it has no watch.',
        'seriesNoWatch',
      );
    patch.watch = d.watch;
    changed.push('watch');
  }
  if (d.colour !== undefined && d.colour !== row.colour) {
    patch.colour = d.colour;
    changed.push('colour');
  }
  if (d.lane !== undefined) {
    const lane = d.lane === null ? null : cleanText(d.lane, CUSTOM_LIMITS.name);
    if (lane !== row.lane) {
      patch.lane = lane;
      changed.push('lane');
    }
  }
  if (d.enabled !== undefined && d.enabled !== row.enabled) {
    patch.enabled = d.enabled;
    changed.push('enabled');
  }
  if (d.windowDays !== undefined && hasTrailingWindow(row.type)) {
    const days = Math.min(Math.max(Math.trunc(d.windowDays), 0), CUSTOM_MAX_WINDOW_DAYS);
    if (days !== row.windowDays) {
      patch.windowDays = days;
      changed.push('windowDays');
    }
  }
  if (changed.length > 0) await updateSource(db, input.workspaceId, row.id, patch, ctx.now());
  const next = (await getSource(db, input.workspaceId, row.id)) as SourceRow;
  return { ok: true, source: await viewOf(db, next), row: next, changed };
}

/**
 * Deletes a source. A git or feed source can be read again, so its marks go with it. A source with marks nobody can read again (pushed, typed or imported)
 * is refused with `409 has_marks` unless the caller says it accepts the loss (`deleteMarks`): disabling hides it without deleting anything. A series is the same
 * (`409 has_points`): a day already past cannot be read again, not even from a JSON address.
 */
export async function removeSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string; deleteMarks: boolean },
): Promise<{ ok: true; deletedMarks: number; deletedPoints: number } | Failure> {
  const { db } = ctx;
  const row = await getSource(db, input.workspaceId, input.sourceId);
  if (!row || row.appId !== input.appId) return failure(404, 'not_found');
  const marks = await countMarks(db, row.workspaceId, row.id);
  const points = await countPoints(db, row.workspaceId, row.id);
  if (row.type === 'ingest' && marks.total > 0 && !input.deleteMarks)
    return failure(
      409,
      'has_marks',
      'This source holds marks that cannot be read again. Disable it to hide them, or confirm that they are deleted for good.',
      { marks: marks.total, ...coded('customSources.hasMarks') },
    );
  if (points > 0 && !input.deleteMarks)
    return failure(
      409,
      'has_points',
      'This source holds points that cannot be read again. Disable it to hide the line, or confirm that they are deleted for good.',
      { points, ...coded('customSources.hasPoints') },
    );
  await deleteSource(db, row.workspaceId, row.id);
  return { ok: true, deletedMarks: marks.total, deletedPoints: points };
}

// ---------------------------------------------------------------------------------------------
// The dry run

export type DryRun = {
  ok: true;
  type: CustomSourceType;
  /** Marks a first read would store (commits passing the filters, feed items). */
  count: number;
  /** The newest few: for a git source `title` is the commit subject read now (UNTRUSTED TEXT), shown here and never stored. */
  sample: { day: string; title: string | null; url: string | null; ref: string }[];
  /** A cap cut what was read. */
  truncated: boolean;
  cap: number | null;
  /** Where git was read from: `clone` or `github` (less exact). */
  source: 'clone' | 'github' | null;
  feedTitle: string | null;
  unknown: number;
  /** `json_url`: the number the address gave now and the day a sync would write it on (today); null for the other types. */
  reading: { day: string; value: number } | null;
};

const DRY_RUN_COMMITS = 300;
const DRY_RUN_SAMPLE = 10;

/** What a git, feed or JSON source would import, read now and stored nowhere. A failure is a code in `error`, the same one a sync would record. */
export async function testSource(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; type: CustomSourceType; config: unknown },
): Promise<DryRun | Failure> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  if (input.type === 'ingest')
    return failure(409, 'not_polled', 'A source that is pushed in has nothing to test.', {
      ...coded('customSources.notPolled'),
    });
  const checked = checkConfig(input.type, input.config ?? {});
  if (!checked.ok) return issuesOf(checked.issues);
  if (input.type === 'git_path') {
    const config = checked.config as GitPathConfig;
    const read = await readGit(ctx.repo, {
      workspaceId: input.workspaceId,
      appRepositoryId: app.repositoryId ?? null,
      config,
      plan: { mode: 'full', from: null },
      actor: { type: 'system', id: 'custom-sources' },
      limit: DRY_RUN_COMMITS,
      sample: DRY_RUN_SAMPLE,
    });
    if (!read.ok) return sourceFailure(read.code);
    return {
      ok: true,
      type: 'git_path',
      count: read.marks.length,
      sample: read.samples.map((s) => ({
        day: s.day,
        title: cleanText(s.subject, CUSTOM_LIMITS.title),
        url: null,
        ref: s.ref,
      })),
      truncated: read.truncated,
      cap: read.truncated ? read.cap : null,
      source: read.source,
      feedTitle: null,
      unknown: read.unknown,
      reading: null,
    };
  }
  if (input.type === 'json_url') {
    const read = await readJsonUrl(ctx.feedNet ?? {}, checked.config as JsonUrlConfig);
    if (!read.ok) return sourceFailure(read.code);
    return {
      ok: true,
      type: 'json_url',
      count: 1,
      sample: [],
      truncated: false,
      cap: null,
      source: null,
      feedTitle: null,
      unknown: 0,
      reading: { day: dateToDay(ctx.now()), value: read.value },
    };
  }
  const read = await readFeed(ctx.feedNet ?? {}, checked.config as FeedConfig, {});
  if (!read.ok) return sourceFailure(read.code);
  const feed = read.feed;
  const marks = feed ? feedMarks(feed) : [];
  return {
    ok: true,
    type: 'feed',
    count: marks.length,
    sample: marks.slice(0, DRY_RUN_SAMPLE).map((m) => ({
      day: m.day,
      title: cleanText(m.title, CUSTOM_LIMITS.title),
      url: m.url,
      ref: m.ref,
    })),
    truncated: feed?.truncated ?? false,
    cap: feed?.truncated ? CUSTOM_LIMITS.feedItems : null,
    source: null,
    feedTitle: feed ? cleanText(feed.title, CUSTOM_LIMITS.title) : null,
    unknown: 0,
    reading: null,
  };
}

/** A read that failed, as a response: the code is the one a sync stores on the source. */
export const sourceFailure = (code: string): Failure =>
  failure(
    code === 'rate_limited' ? 429 : code === 'timeout' ? 504 : 422,
    'source_unreadable',
    'The source could not be read.',
    {
      reason: code,
      ...coded(`customSources.read.${camel(code)}`),
    },
  );

// ---------------------------------------------------------------------------------------------
// Marks

const TITLE_SHAS = 40;

export async function listSourceMarks(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    from?: string | undefined;
    to?: string | undefined;
    day?: string | undefined;
    includeDeleted?: boolean | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  },
): Promise<
  | { ok: true; marks: MarkView[]; total: number; titlesRead: 'none' | 'repository' | 'failed' }
  | Failure
> {
  const { db } = ctx;
  const source = await getSource(db, input.workspaceId, input.sourceId);
  if (!source || source.appId !== input.appId) return failure(404, 'not_found');
  if (source.shape !== 'marks') return notMarks();
  const rows = await listMarks(db, input.workspaceId, {
    sourceId: source.id,
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
    ...(input.day ? { day: input.day } : {}),
    ...(input.includeDeleted ? { includeDeleted: true } : {}),
    limit: input.limit ?? 100,
    offset: input.offset ?? 0,
  });
  const counts = await countMarks(db, input.workspaceId, source.id);
  // A git mark has no title: when one DAY is asked for, the subjects are read from the repository for this answer only (never stored).
  let titlesRead: 'none' | 'repository' | 'failed' = 'none';
  const titles = new Map<string, string>();
  if (source.type === 'git_path' && input.day) {
    const shas = rows.flatMap((r) => (r.ref ? [r.ref] : [])).slice(0, TITLE_SHAS);
    if (shas.length > 0) {
      const app = await getApp(db, input.workspaceId, input.appId);
      const read = await readSubjects(ctx.repo, {
        workspaceId: input.workspaceId,
        appRepositoryId: app?.repositoryId ?? null,
        config: source.config as GitPathConfig,
        shas,
        actor: { type: 'system', id: 'custom-sources' },
      });
      if (read.ok) {
        titlesRead = 'repository';
        for (const [sha, text] of read.subjects) {
          const clean = cleanText(text, CUSTOM_LIMITS.title);
          if (clean) titles.set(sha, clean);
        }
      } else titlesRead = 'failed';
    }
  }
  return {
    ok: true,
    marks: rows.map((r) => {
      const t = r.ref ? titles.get(r.ref) : undefined;
      return markView(r, t ? { text: t, source: 'repository' } : null);
    }),
    total: input.includeDeleted ? counts.total : counts.live,
    titlesRead,
  };
}

const markFailure = (issue: MarkIssue): Failure =>
  bad(
    issue === 'invalid_day' || issue === 'day_required'
      ? 'day'
      : issue === 'invalid_timestamp'
        ? 'timestamp'
        : 'title',
    'The mark is not valid.',
    issue,
  );

/** A marks endpoint on a source that holds a line of numbers. */
const notMarks = (): Failure =>
  failure(409, 'not_marks', 'This source holds a line of numbers, not marks.', {
    ...coded('customSources.notMarks'),
  });

/** A points endpoint on a source that holds marks. */
const notSeries = (): Failure =>
  failure(409, 'not_series', 'This source holds marks, not a line of numbers.', {
    ...coded('customSources.notSeries'),
  });

async function ingestSource(
  ctx: CustomSourcesContext,
  workspaceId: string,
  appId: string,
  sourceId: string,
): Promise<SourceRow | Failure> {
  const source = await getSource(ctx.db, workspaceId, sourceId);
  if (!source || source.appId !== appId) return failure(404, 'not_found');
  if (source.shape !== 'marks') return notMarks();
  if (source.type !== 'ingest')
    return failure(
      409,
      'not_ingest',
      'Only a source that is pushed in takes marks by hand or by a webhook.',
      {
        ...coded('customSources.notIngest'),
      },
    );
  return source;
}

export type MarkInputBody = {
  title?: string | undefined;
  day?: string | undefined;
  timestamp?: string | number | undefined;
  url?: string | null | undefined;
  kind?: string | null | undefined;
  externalId?: string | null | undefined;
};

export type AddOutcome = { id: string; duplicate: boolean };

/**
 * Adds marks to a source that is pushed in: by a webhook (`via: 'ingest'`), by a person (`manual`) or from a file (`csv`). Idempotent on `externalId`: a mark
 * with a reference the source already holds (even a deleted one) is not added again and is reported as a duplicate, unchanged. A source takes at most
 * `ingestPerHour` new marks an hour (a leaked token cannot fill the database), and at most `marksPerSource` in all.
 */
export async function addMarks(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    marks: MarkInputBody[];
    via: Extract<CustomMarkVia, 'ingest' | 'manual' | 'csv'>;
    /** The CSV import reports a bad row and goes on; a push is refused whole. */
    lenient?: boolean;
  },
): Promise<
  | {
      ok: true;
      added: number;
      duplicates: number;
      results: (AddOutcome | { rejected: MarkIssue })[];
    }
  | Failure
> {
  const { db } = ctx;
  const source = await ingestSource(ctx, input.workspaceId, input.appId, input.sourceId);
  if ('ok' in source) return source;
  if (!source.enabled)
    return failure(409, 'source_disabled', 'The source is disabled.', {
      ...coded('customSources.disabled'),
    });
  if (
    input.marks.length === 0 ||
    input.marks.length > CUSTOM_LIMITS.ingestBatch * (input.via === 'csv' ? 10 : 1)
  )
    return bad('marks', `Send 1 to ${CUSTOM_LIMITS.ingestBatch} marks.`, 'batchSize');
  const now = ctx.now();
  const today = dateToDay(now);
  const cleaned: ({ mark: ReturnType<typeof cleanMark> & { ok: true } } | { issue: MarkIssue })[] =
    [];
  for (const body of input.marks) {
    const c = cleanMark(body, today);
    cleaned.push(c.ok ? { mark: c } : { issue: c.issue });
  }
  if (!input.lenient) {
    const first = cleaned.find((c): c is { issue: MarkIssue } => 'issue' in c);
    if (first) return markFailure(first.issue);
  }
  const refs = cleaned.flatMap((c) => ('mark' in c && c.mark.mark.ref ? [c.mark.mark.ref] : []));
  const known = await knownRefs(db, input.workspaceId, source.id, refs);
  const counts = await countMarks(db, input.workspaceId, source.id);
  const recent = await countRecentIngest(db, input.workspaceId, source.id, now - INGEST_WINDOW_MS);
  const results: (AddOutcome | { rejected: MarkIssue })[] = [];
  // The ids of the marks this request added, by reference: a repeat inside the same batch is a duplicate of the first.
  const seen: Record<string, string> = Object.create(null);
  let added = 0;
  let duplicates = 0;
  const fresh = cleaned.filter(
    (c) => 'mark' in c && !(c.mark.mark.ref && known.has(c.mark.mark.ref)),
  ).length;
  const room = checkIngestRoom(
    { stored: counts.total, recent, fresh },
    { perHour: CUSTOM_LIMITS.ingestPerHour, total: CUSTOM_LIMITS.marksPerSource },
  );
  if (room === 'rate_limited')
    return failure(429, 'rate_limited', 'This source takes at most 600 new marks an hour.', {
      retryAfterSeconds: 60,
      ...coded('customSources.rateLimited'),
    });
  if (room === 'source_full')
    return failure(409, 'source_full', 'This source holds as many marks as it may.', {
      limit: CUSTOM_LIMITS.marksPerSource,
      ...coded('customSources.full'),
    });
  await db.transaction(async (tx) => {
    for (const c of cleaned) {
      if ('issue' in c) {
        results.push({ rejected: c.issue });
        continue;
      }
      const m = c.mark.mark;
      const existing = m.ref ? (known.get(m.ref)?.id ?? seen[m.ref]) : undefined;
      if (existing) {
        duplicates += 1;
        results.push({ id: existing, duplicate: true });
        continue;
      }
      const id = await insertMark(
        tx,
        {
          workspaceId: input.workspaceId,
          appId: input.appId,
          sourceId: source.id,
          day: m.day,
          at: m.at,
          ref: m.ref,
          title: m.title,
          url: m.url,
          label: m.label,
          via: input.via,
        },
        now,
        { resolve: true },
      );
      if (m.ref) seen[m.ref] = id;
      added += 1;
      results.push({ id, duplicate: false });
    }
  });
  return { ok: true, added, duplicates, results };
}

export async function editMark(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    markId: string;
    data: {
      title?: string | undefined;
      day?: string | undefined;
      timestamp?: string | number | null | undefined;
      url?: string | null | undefined;
      kind?: string | null | undefined;
      deleted?: boolean | undefined;
    };
  },
): Promise<{ ok: true; mark: MarkView; changed: string[] } | Failure> {
  const { db } = ctx;
  const source = await getSource(db, input.workspaceId, input.sourceId);
  if (!source || source.appId !== input.appId) return failure(404, 'not_found');
  if (source.shape !== 'marks') return notMarks();
  const mark = await getMark(db, input.workspaceId, source.id, input.markId);
  if (!mark) return failure(404, 'not_found');
  const now = ctx.now();
  const changed: string[] = [];
  const d = input.data;
  const wantsEdit =
    d.title !== undefined ||
    d.day !== undefined ||
    d.timestamp !== undefined ||
    d.url !== undefined ||
    d.kind !== undefined;
  if (wantsEdit) {
    // A git mark holds no text and a feed item is read again within its window: only a mark typed or pushed in is edited.
    if (source.type !== 'ingest')
      return failure(
        409,
        'not_editable',
        'Only a mark of a source that is pushed in can be edited. Hide this one instead.',
        {
          ...coded('customSources.notEditable'),
        },
      );
    const merged = cleanMark(
      {
        title: d.title ?? mark.title,
        day: d.day ?? mark.day,
        timestamp: d.timestamp === undefined ? mark.at : d.timestamp,
        url: d.url === undefined ? mark.url : d.url,
        kind: d.kind === undefined ? mark.label : d.kind,
      },
      dateToDay(now),
    );
    if (!merged.ok) return markFailure(merged.issue);
    const m = merged.mark;
    await updateMark(
      db,
      input.workspaceId,
      mark.id,
      { day: m.day, at: m.at, title: m.title, url: m.url, label: m.label },
      now,
    );
    changed.push('mark');
  }
  if (d.deleted === true && mark.deletedAt === null) {
    await softDeleteMark(db, input.workspaceId, mark.id, 'user', now);
    changed.push('deleted');
  } else if (d.deleted === false && mark.deletedAt !== null) {
    await restoreMark(db, input.workspaceId, mark.id, now);
    changed.push('restored');
  }
  const next = (await getMark(db, input.workspaceId, source.id, mark.id)) as MarkRow;
  return { ok: true, mark: markView(next, null), changed };
}

// ---------------------------------------------------------------------------------------------
// CSV

export type CsvOutcome =
  | {
      ok: true;
      rows: number;
      added: number;
      duplicates: number;
      rejected: { row: number; issue: MarkIssue }[];
      dryRun: boolean;
    }
  | Failure;

/** Marks from a CSV text: a header with a title column and a day or timestamp column (docs/api/custom-sources.md), at most 1,000 rows and 256 KiB. */
export async function importCsv(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string; csv: string; dryRun: boolean },
): Promise<CsvOutcome> {
  if (Buffer.byteLength(input.csv, 'utf8') > CUSTOM_LIMITS.csvBytes)
    return bad('csv', 'The file is larger than 256 KiB.', 'csvTooLarge');
  let table: ReturnType<typeof parseTable>;
  try {
    table = parseTable(input.csv, { maxRows: CUSTOM_LIMITS.csvRows, maxColumns: 20 });
  } catch (error) {
    if (error instanceof AnalyticsError)
      return bad(
        'csv',
        'The file is not a table.',
        error.code === 'file_too_large' ? 'csvTooManyRows' : 'csvBadFormat',
      );
    throw error;
  }
  const columns = csvColumns(table.header);
  if (!columns)
    return bad(
      'csv',
      'The header needs a title column and a day or timestamp column.',
      'csvColumns',
    );
  const inputs = table.rows.map((row) => csvRowToInput(row, columns));
  const today = dateToDay(ctx.now());
  const rejected: { row: number; issue: MarkIssue }[] = [];
  const good: MarkInputBody[] = [];
  inputs.forEach((body, i) => {
    const c = cleanMark(body, today);
    if (c.ok) good.push(body as MarkInputBody);
    else rejected.push({ row: i + 2, issue: c.issue });
  });
  if (input.dryRun || good.length === 0)
    return {
      ok: true,
      rows: inputs.length,
      added: 0,
      duplicates: 0,
      rejected,
      dryRun: input.dryRun,
    };
  const done = await addMarks(ctx, {
    workspaceId: input.workspaceId,
    appId: input.appId,
    sourceId: input.sourceId,
    marks: good,
    via: 'csv',
    lenient: true,
  });
  if (!done.ok) return done;
  return {
    ok: true,
    rows: inputs.length,
    added: done.added,
    duplicates: done.duplicates,
    rejected,
    dryRun: false,
  };
}

// ---------------------------------------------------------------------------------------------
// Points (a series: docs/adr/0083-custom-series.md)

export type PointView = {
  day: string;
  value: number;
  /** How the day's point was first stored: `ingest`, `manual`, `csv` or `poll`. A repeat for the same day replaces the value and keeps this. */
  via: CustomPointVia;
  createdAt: number;
  updatedAt: number;
};

const pointView = (p: PointRow): PointView => ({
  day: p.day,
  value: p.value,
  via: p.via,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

const POINT_FIELD: Record<PointIssue, string> = {
  day_required: 'day',
  invalid_day: 'day',
  value_required: 'value',
  invalid_value: 'value',
};
const POINT_CODE: Record<PointIssue, string> = {
  day_required: 'pointDayRequired',
  invalid_day: 'pointInvalidDay',
  value_required: 'valueRequired',
  invalid_value: 'invalidValue',
};
const pointFailure = (issue: PointIssue): Failure =>
  bad(POINT_FIELD[issue], 'The point is not valid.', POINT_CODE[issue]);

async function seriesSource(
  ctx: CustomSourcesContext,
  workspaceId: string,
  appId: string,
  sourceId: string,
): Promise<SourceRow | Failure> {
  const source = await getSource(ctx.db, workspaceId, sourceId);
  if (!source || source.appId !== appId) return failure(404, 'not_found');
  if (source.shape !== 'series') return notSeries();
  return source;
}

export async function listSourcePoints(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    from?: string | undefined;
    to?: string | undefined;
  },
): Promise<{ ok: true; points: PointView[]; total: number; latest: PointView | null } | Failure> {
  const source = await seriesSource(ctx, input.workspaceId, input.appId, input.sourceId);
  if ('ok' in source) return source;
  const rows = await listPoints(ctx.db, input.workspaceId, source.id, {
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
  });
  const latest = await latestPoint(ctx.db, input.workspaceId, source.id);
  return {
    ok: true,
    points: rows.map(pointView),
    total: await countPoints(ctx.db, input.workspaceId, source.id),
    latest: latest ? pointView(latest) : null,
  };
}

export type PointBody = { day?: string | undefined; value?: number | string | undefined };

export type PointOutcome = { day: string; value: number; replaced: boolean };

/**
 * Stores points in a series: pushed by a webhook (`ingest`), typed (`manual`) or from a file (`csv`). One value a day: a day the source already holds is REPLACED
 * (a webhook sends today's latest count again) and keeps the way it first came; a day twice in one request keeps the last value. A bad point refuses the whole
 * request. A source takes at most `pointsPerHour` NEW days an hour (counted from the stored rows: a replacement costs nothing) and `pointsPerSource` in all; a
 * source at its ceiling still takes a new value for a day it holds. `dryRun` checks everything and stores nothing.
 */
export async function addPoints(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    points: PointBody[];
    via: Extract<CustomPointVia, 'ingest' | 'manual' | 'csv'>;
    dryRun?: boolean;
  },
): Promise<{ ok: true; added: number; replaced: number; results: PointOutcome[] } | Failure> {
  const { db } = ctx;
  const source = await seriesSource(ctx, input.workspaceId, input.appId, input.sourceId);
  if ('ok' in source) return source;
  if (!source.enabled)
    return failure(409, 'source_disabled', 'The source is disabled.', {
      ...coded('customSources.disabled'),
    });
  if (
    input.points.length === 0 ||
    input.points.length > CUSTOM_LIMITS.ingestBatch * (input.via === 'csv' ? 10 : 1)
  )
    return bad('points', `Send 1 to ${CUSTOM_LIMITS.ingestBatch} points.`, 'pointsBatchSize');
  const now = ctx.now();
  const today = dateToDay(now);
  // One value a day: the last one sent for a day wins.
  const byDay = new Map<string, CleanPoint>();
  for (const body of input.points) {
    const c = cleanPoint(body, today);
    if (!c.ok) return pointFailure(c.issue);
    byDay.set(c.point.day, c.point);
  }
  const known = await storedPointDays(db, input.workspaceId, source.id, [...byDay.keys()]);
  const fresh = byDay.size - known.size;
  const room = checkIngestRoom(
    {
      stored: await countPoints(db, input.workspaceId, source.id),
      recent: await countRecentPoints(db, input.workspaceId, source.id, now - INGEST_WINDOW_MS),
      fresh,
    },
    { perHour: CUSTOM_LIMITS.pointsPerHour, total: CUSTOM_LIMITS.pointsPerSource },
  );
  if (room === 'rate_limited')
    return failure(429, 'rate_limited', 'This source takes at most 600 new points an hour.', {
      retryAfterSeconds: 60,
      ...coded('customSources.pointsRateLimited'),
    });
  if (room === 'source_full')
    return failure(409, 'source_full', 'This source holds as many points as it may.', {
      limit: CUSTOM_LIMITS.pointsPerSource,
      ...coded('customSources.pointsFull'),
    });
  if (!input.dryRun)
    await db.transaction(async (tx) => {
      for (const p of byDay.values())
        await upsertPoint(
          tx,
          {
            workspaceId: input.workspaceId,
            appId: input.appId,
            sourceId: source.id,
            day: p.day,
            value: p.value,
            via: input.via,
          },
          now,
        );
    });
  return {
    ok: true,
    added: fresh,
    replaced: known.size,
    results: [...byDay.values()].map((p) => ({
      day: p.day,
      value: p.value,
      replaced: known.has(p.day),
    })),
  };
}

/** Sets the value of one day by hand (`PUT .../points/{day}`): a new day or a correction of a past one. */
export async function setPoint(
  ctx: CustomSourcesContext,
  input: {
    workspaceId: string;
    appId: string;
    sourceId: string;
    day: string;
    value: number | string;
  },
): Promise<{ ok: true; point: PointView; replaced: boolean } | Failure> {
  const done = await addPoints(ctx, {
    workspaceId: input.workspaceId,
    appId: input.appId,
    sourceId: input.sourceId,
    points: [{ day: input.day, value: input.value }],
    via: 'manual',
  });
  if (!done.ok) return done;
  const row = (await getPoint(ctx.db, input.workspaceId, input.sourceId, input.day)) as PointRow;
  return { ok: true, point: pointView(row), replaced: done.replaced > 0 };
}

/** Deletes the point of a day for good (it can be pushed again): the day becomes a gap. */
export async function removePoint(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string; day: string },
): Promise<{ ok: true } | Failure> {
  const source = await seriesSource(ctx, input.workspaceId, input.appId, input.sourceId);
  if ('ok' in source) return source;
  const gone = await deletePoint(ctx.db, input.workspaceId, source.id, input.day);
  return gone ? { ok: true } : failure(404, 'not_found');
}

export type PointsCsvOutcome =
  | {
      ok: true;
      rows: number;
      /** New days (what a dry run says would be added). */
      added: number;
      /** Days the source holds that the file gives a new value. */
      replaced: number;
      rejected: { row: number; issue: PointIssue }[];
      dryRun: boolean;
    }
  | Failure;

/** Points from a CSV text: a header with a `day` and a `value` column, at most 1,000 rows and 256 KiB; a bad row is reported with its line and the others are imported. */
export async function importPointsCsv(
  ctx: CustomSourcesContext,
  input: { workspaceId: string; appId: string; sourceId: string; csv: string; dryRun: boolean },
): Promise<PointsCsvOutcome> {
  const source = await seriesSource(ctx, input.workspaceId, input.appId, input.sourceId);
  if ('ok' in source) return source;
  if (Buffer.byteLength(input.csv, 'utf8') > CUSTOM_LIMITS.csvBytes)
    return bad('csv', 'The file is larger than 256 KiB.', 'csvTooLarge');
  let table: ReturnType<typeof parseTable>;
  try {
    table = parseTable(input.csv, { maxRows: CUSTOM_LIMITS.csvRows, maxColumns: 20 });
  } catch (error) {
    if (error instanceof AnalyticsError)
      return bad(
        'csv',
        'The file is not a table.',
        error.code === 'file_too_large' ? 'csvTooManyRows' : 'csvBadFormat',
      );
    throw error;
  }
  const columns = csvPointColumns(table.header);
  if (!columns)
    return bad('csv', 'The header needs a day column and a value column.', 'csvPointColumns');
  const today = dateToDay(ctx.now());
  const rejected: { row: number; issue: PointIssue }[] = [];
  const good: PointBody[] = [];
  table.rows.forEach((row, i) => {
    const body = csvRowToPointInput(row, columns);
    const c = cleanPoint(body, today);
    if (c.ok) good.push(c.point);
    else rejected.push({ row: i + 2, issue: c.issue });
  });
  if (good.length === 0)
    return {
      ok: true,
      rows: table.rows.length,
      added: 0,
      replaced: 0,
      rejected,
      dryRun: input.dryRun,
    };
  const done = await addPoints(ctx, {
    workspaceId: input.workspaceId,
    appId: input.appId,
    sourceId: input.sourceId,
    points: good,
    via: 'csv',
    dryRun: input.dryRun,
  });
  if (!done.ok) return done;
  return {
    ok: true,
    rows: table.rows.length,
    added: done.added,
    replaced: done.replaced,
    rejected,
    dryRun: input.dryRun,
  };
}

// ---------------------------------------------------------------------------------------------
// Events for the Lifecycle page

const sourceViewOf = (s: SourceRow) => ({
  id: s.id,
  name: s.name,
  type: s.type,
  shape: s.shape,
  colour: s.colour,
  lane: s.lane,
  watch: s.watch,
});

/**
 * The custom events of an app for a range: one per source and day, from the stored marks (never from the outside). Sources that are disabled and marks that
 * were deleted are not events; a source of shape `series` has no marks (its line is `customLifecycleSeries`). Read only.
 */
export async function customLifecycleEvents(
  db: Database,
  workspaceId: string,
  appId: string,
  range: { from: string; through: string },
): Promise<TimelineEvent[]> {
  if (range.through < range.from) return [];
  const sources = (await listSources(db, workspaceId, { appId, enabledOnly: true })).filter(
    (s) => s.shape === 'marks',
  );
  const out: TimelineEvent[] = [];
  for (const s of sources) {
    const marks = await listMarks(db, workspaceId, {
      sourceId: s.id,
      from: range.from,
      to: range.through,
      limit: 50_000,
    });
    out.push(
      ...customEvents(
        sourceViewOf(s),
        marks.map((m) => ({
          day: m.day,
          at: m.at,
          ref: m.ref,
          title: m.title,
          url: m.url,
          label: m.label,
        })),
      ),
    );
  }
  return out;
}

/**
 * The lines of an app for a range, one per enabled source of shape `series`: the stored points on the day axis of the range (`null` where none is stored: never
 * zero, never interpolated) and the newest point of the source whatever its day. Not events and not part of the vitals: the Lifecycle read carries them as
 * `customSeries`, next to `series`. Read only.
 */
export async function customLifecycleSeries(
  db: Database,
  workspaceId: string,
  appId: string,
  range: { from: string; to: string },
): Promise<CustomSeriesApi[]> {
  const sources = (await listSources(db, workspaceId, { appId, enabledOnly: true })).filter(
    (s) => s.shape === 'series',
  );
  const out: CustomSeriesApi[] = [];
  for (const s of sources) {
    if (s.type !== 'ingest' && s.type !== 'json_url') continue;
    const stored = await listPoints(db, workspaceId, s.id, range);
    const latest = await latestPoint(db, workspaceId, s.id);
    out.push(
      customSeriesApi(
        { id: s.id, name: s.name, lane: s.lane, colour: s.colour, unit: s.unit, type: s.type },
        stored.map((p) => ({ day: p.day, value: p.value })),
        latest ? { day: latest.day, value: latest.value } : null,
        range,
      ),
    );
  }
  return out;
}
