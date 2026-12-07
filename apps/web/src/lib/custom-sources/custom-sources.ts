/**
 * Custom sources (docs/adr/0078-custom-sources.md, docs/api/custom-sources.md): the pure view model of the "Sources" settings section, the add-source wizard, the marks manager
 * and the words of an outside event on the Lifecycle page. A source is marks or a line of numbers (docs/adr/0083-custom-series.md): the forms, the points, the CSV of numbers and the
 * wording of a number with its unit are here too, so the Lifecycle chart (lib/lifecycle/outside-series.ts) and the settings say a number the same way. Marks from outside Kiln (a website followed through git, posts pushed in, a feed) are shown next to the store vitals;
 * everything in a source (its name, a mark's title and link, a feed title, a commit subject) is UNTRUSTED text: it is only ever drawn as text, and a link only after `markLink`.
 * Nothing here reads the network, the clock or the DOM. Written for the ES2017 web build.
 *
 * The rules: a read that failed says why in a sentence of ours (the server sends a code, never text); a source cut by a cap says so; a git mark has no stored title (Kiln
 * never keeps commit text), so a title is "read now, not stored"; an impact reading is never worded as a cause.
 */
import {
  addDays,
  CUSTOM_COLOURS,
  CUSTOM_LIMITS,
  CUSTOM_WINDOW_DAYS,
  type CustomColour,
  type CustomEventInfo,
  type CustomPointVia,
  type CustomShape,
  type CustomSourceType,
  checkConfig,
  cleanPoint,
  compileSubjectFilter,
  daysBetween,
  defaultWatchFor,
  type FeedConfig,
  type GitPathConfig,
  hasTrailingWindow,
  isCustomColour,
  type JsonUrlConfig,
  normalisePathPrefix,
  type PointIssue,
  parseSeriesValue,
} from '@kiln/core';
import { formatDay, formatExact } from '../analytics/analytics.ts';
import { timeAgo } from '../format.ts';
import { k, t } from '../i18n/t.ts';
import type { IconName } from '../icons.ts';

// ---------------------------------------------------------------------------------------------
// What the API answers, as far as the screens read it

export type CustomMarkVia = 'git' | 'feed' | 'ingest' | 'manual' | 'csv';

export type CustomSourceApi = {
  id: string;
  appId: string;
  /** UNTRUSTED TEXT. */
  name: string;
  type: CustomSourceType;
  shape: CustomShape;
  config: Partial<GitPathConfig> & Partial<FeedConfig> & Partial<JsonUrlConfig>;
  watch: boolean;
  colour: CustomColour | null;
  /** UNTRUSTED TEXT: a lane label; null is the name. */
  lane: string | null;
  enabled: boolean;
  windowDays: number;
  polled: boolean;
  /** The last GOOD read; null: never. */
  lastSyncAt: number | null;
  lastErrorCode: string | null;
  truncated: boolean;
  marks: { total: number; live: number };
  /** A series: the days with a stored point (0 for marks). */
  points: number;
  /** A series: its newest stored point; null for marks and for a series with none. */
  latest: { day: string; value: number } | null;
  /** UNTRUSTED TEXT: the short unit of a series (at most 16 characters); null for none. */
  unit: string | null;
  next: { mode: 'full' | 'window' | 'none'; from: string | null };
  createdAt: number;
  updatedAt: number;
};

export type CustomMarkApi = {
  id: string;
  sourceId: string;
  day: string;
  at: number | null;
  ref: string | null;
  /** UNTRUSTED TEXT; null for a git mark. */
  title: string | null;
  titleSource: 'stored' | 'repository' | 'none';
  /** UNTRUSTED TEXT. */
  url: string | null;
  /** UNTRUSTED TEXT. */
  label: string | null;
  via: CustomMarkVia;
  deleted: boolean;
  fetchedAt: number | null;
};

export type CustomMarksApi = {
  marks: CustomMarkApi[];
  total: number;
  titlesRead: 'none' | 'repository' | 'failed';
};

export type CustomTestApi = {
  type: CustomSourceType;
  count: number;
  /** The newest ten; for git the title is the commit subject read now and shown here only. */
  sample: { day: string; title: string | null; url: string | null; ref: string }[];
  truncated: boolean;
  cap: number | null;
  source: 'clone' | 'github' | null;
  feedTitle: string | null;
  unknown: number;
  /** `json_url`: the number the address gave now and the day a sync would store it on; null for the other types. */
  reading?: { day: string; value: number } | null | undefined;
};

export type CustomImportApi = {
  rows: number;
  added: number;
  duplicates: number;
  rejected: { row: number; issue: string }[];
  dryRun: boolean;
};

export type CustomPointApi = {
  day: string;
  value: number;
  via: CustomPointVia;
  createdAt: number;
  updatedAt: number;
};

export type CustomPointsApi = {
  points: CustomPointApi[];
  total: number;
  latest: CustomPointApi | null;
};

export type CustomPointImportApi = {
  rows: number;
  added: number;
  replaced: number;
  rejected: { row: number; issue: string }[];
  dryRun: boolean;
};

export type CustomMarkInput = {
  title?: string;
  day?: string;
  timestamp?: number | string;
  url?: string | null;
  kind?: string | null;
  externalId?: string | null;
};

export type CustomSourceBody = {
  name: string;
  type: CustomSourceType;
  /** `series` for a numeric line; omitted for marks. */
  shape?: CustomShape;
  /** A series only. */
  unit?: string | null;
  config: Record<string, unknown>;
  watch?: boolean;
  colour?: CustomColour | null;
  lane?: string | null;
  enabled?: boolean;
  windowDays?: number;
};
export type CustomSourcePatch = Partial<Omit<CustomSourceBody, 'type' | 'shape'>>;

// ---------------------------------------------------------------------------------------------
// Types and colours

/** The most marks one day's list asks for (the drawer's "show the day's marks"). */
export const DAY_MARKS_LIMIT = 100;

/** Marks listed per page in the marks manager. */
export const MARKS_PAGE = 25;

/** The longest branch name the server takes. */
export const BRANCH_MAX = 100;

export const SOURCE_TYPES: readonly CustomSourceType[] = ['git_path', 'ingest', 'feed'];

const typeKeys: Record<CustomSourceType, string> = {
  git_path: k('sources:type.gitPath'),
  ingest: k('sources:type.ingest'),
  feed: k('sources:type.feed'),
  json_url: k('sources:type.jsonUrl'),
};
export const typeText = (type: CustomSourceType): string => t(typeKeys[type]);

/** The two ways a line of numbers comes in: pushed (a webhook, typed by hand, a CSV file) or read from a public JSON address. */
export const SERIES_TYPES: readonly CustomSourceType[] = ['ingest', 'json_url'];

/** Is the source a line of numbers (a series) rather than dated marks? */
export const isSeries = (s: Pick<CustomSourceApi, 'shape'>): boolean => s.shape === 'series';

/** The name of a type in a shape: a pushed line is "Numbers pushed in or typed", not the marks' "Pushed in or typed". */
export const kindText = (type: CustomSourceType, shape: CustomShape): string =>
  shape === 'series' && type === 'ingest' ? t('sources:series.typePushed') : typeText(type);

/** What a type does in a shape, in a sentence. */
export const kindHint = (type: CustomSourceType, shape: CustomShape): string =>
  shape === 'series' && type === 'ingest' ? t('sources:series.typePushedHint') : typeHint(type);

const typeHintKeys: Record<CustomSourceType, string> = {
  git_path: k('sources:type.gitPathHint'),
  ingest: k('sources:type.ingestHint'),
  feed: k('sources:type.feedHint'),
  json_url: k('sources:type.jsonUrlHint'),
};
export const typeHint = (type: CustomSourceType): string => t(typeHintKeys[type]);

/** One icon per type; the type is also always written, so the icon is never the only carrier. */
export const typeIcons: Record<CustomSourceType, IconName> = {
  git_path: 'git-commit',
  ingest: 'external-link',
  feed: 'globe',
  json_url: 'globe',
};

/** The icon of a type in a shape: a pushed line of numbers is a chart, not the marks' arrow. */
export const kindIcon = (type: CustomSourceType, shape: CustomShape): IconName =>
  shape === 'series' && type === 'ingest' ? 'activity' : typeIcons[type];

/** The name of the CSS variable (styles/theme.css `--src1` to `--src6`) of a colour token. */
export const colourVar = (c: CustomColour): string => `var(--src${CUSTOM_COLOURS.indexOf(c) + 1})`;

/**
 * The colour of a source: its own token, else one chosen by the source's place in the app's list (oldest first, so a source keeps its colour when another is added or
 * switched off). A colour that is not one of the six tokens never reaches a style.
 */
export function sourceColour(colour: string | null | undefined, order: number): CustomColour {
  if (isCustomColour(colour)) return colour;
  return CUSTOM_COLOURS[Math.abs(Math.trunc(order)) % CUSTOM_COLOURS.length] as CustomColour;
}

const colourKeys: Record<CustomColour, string> = {
  c1: k('sources:colour.c1'),
  c2: k('sources:colour.c2'),
  c3: k('sources:colour.c3'),
  c4: k('sources:colour.c4'),
  c5: k('sources:colour.c5'),
  c6: k('sources:colour.c6'),
};
/** The name of a colour for the picker: the colour is never the only carrier. */
export const colourText = (c: CustomColour): string => t(colourKeys[c]);

// ---------------------------------------------------------------------------------------------
// The numbers of a line

/**
 * A number of a line in its unit: "1,204 followers". `null` is "No number", never 0. The unit is UNTRUSTED TEXT (at most 16 characters): it is only ever joined to the number
 * as text, and every screen draws it as text.
 */
export function seriesValueText(value: number | null, unit: string | null | undefined): string {
  if (value === null) return t('lifecycle:value.none');
  const text = formatExact('count', value);
  return unit ? `${text}\u00a0${unit}` : text;
}

/** How long ago a day was, in words, from the UTC day `today`: "today", "yesterday", "3 days ago". A day after today (a clock apart) reads as today. */
export function daysAgoText(day: string, today: string): string {
  const n = Math.max(0, daysBetween(day, today));
  if (n === 0) return t('sources:series.today');
  if (n === 1) return t('sources:series.yesterday');
  return t('sources:series.daysAgo', { count: n });
}

/** "Newest number: 1,204 followers on 4 Dec 2026 (3 days ago)", or that the line has none yet. */
export function latestText(s: Pick<CustomSourceApi, 'latest' | 'unit'>, today: string): string {
  if (!s.latest) return t('sources:series.noLatest');
  return t('sources:series.latest', {
    value: seriesValueText(s.latest.value, s.unit),
    date: formatDay(s.latest.day, true),
    ago: daysAgoText(s.latest.day, today),
  });
}

// ---------------------------------------------------------------------------------------------
// Links

/** A link from outside, or null: only an absolute http(s) address without a credential is ever a link. The caller adds `rel="noopener noreferrer"` and `target="_blank"`. */
export function markLink(href: string | null | undefined): string | null {
  if (!href || href.length > CUSTOM_LIMITS.url * 4) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username !== '' || u.password !== '')
    return null;
  return u.toString();
}

// ---------------------------------------------------------------------------------------------
// Why a read failed

const errorKeys: Record<string, string> = {
  no_repository: k('sources:error.noRepository'),
  repository_missing: k('sources:error.repositoryMissing'),
  repository_unreadable: k('sources:error.repositoryUnreadable'),
  branch_missing: k('sources:error.branchMissing'),
  git_failed: k('sources:error.gitFailed'),
  feed_blocked: k('sources:error.feedBlocked'),
  feed_unreachable: k('sources:error.feedUnreachable'),
  feed_status: k('sources:error.feedStatus'),
  feed_too_large: k('sources:error.feedTooLarge'),
  feed_not_a_feed: k('sources:error.feedNotAFeed'),
  feed_redirect: k('sources:error.feedRedirect'),
  json_blocked: k('sources:error.jsonBlocked'),
  json_unreachable: k('sources:error.jsonUnreachable'),
  json_status: k('sources:error.jsonStatus'),
  json_too_large: k('sources:error.jsonTooLarge'),
  json_not_json: k('sources:error.jsonNotJson'),
  json_redirect: k('sources:error.jsonRedirect'),
  json_path_missing: k('sources:error.jsonPathMissing'),
  json_not_a_number: k('sources:error.jsonNotANumber'),
  rate_limited: k('sources:error.rateLimited'),
  timeout: k('sources:error.timeout'),
  unexpected: k('sources:error.unexpected'),
};

/** The sentence of a read failure code (a source's `lastErrorCode`, a dry run's `reason`). A code a newer server sends is a generic sentence, never the raw code. */
export const errorText = (code: string | null | undefined): string =>
  t(
    code && Object.hasOwn(errorKeys, code) ? (errorKeys[code] as string) : k('sources:error.other'),
  );

// ---------------------------------------------------------------------------------------------
// The state of a source

export type StatusTone = 'ok' | 'bad' | 'warn' | 'neutral';

export type SourceStatusView = {
  /** The one word: Reading, Off, Waiting for the first read, Pushed in, Failing. */
  label: string;
  tone: StatusTone;
  /** The facts, one sentence each: the last good read, the marks, the window, the next read. */
  facts: string[];
  /** Why the last read failed, as a sentence of ours; null when it did not. */
  error: string | null;
  /** "Cut at 5,000 commits": the first read was cut by a cap. Null when it was not. */
  cut: string | null;
};

/** The last good read as a phrase: "Last good read 3 hours ago" or "Never read". */
export function lastReadText(s: Pick<CustomSourceApi, 'lastSyncAt'>, now: number): string {
  return s.lastSyncAt === null
    ? t('sources:status.neverRead')
    : t('sources:status.lastRead', { when: timeAgo(s.lastSyncAt, now) });
}

/** What the next scheduled read starts from: the whole history (a source never read, or a forced refresh), a day (older is final), or nothing. */
export function nextReadText(s: Pick<CustomSourceApi, 'next' | 'enabled' | 'polled'>): string {
  if (!s.polled) return t('sources:status.nextPushed');
  if (!s.enabled) return t('sources:status.nextOff');
  if (s.next.mode === 'none') return t('sources:status.nextOff');
  if (s.next.mode === 'full' || !s.next.from) return t('sources:status.nextFull');
  return t('sources:status.nextWindow', { date: formatDay(s.next.from, true) });
}

/** "Cut at 5,000 commits" for a git source, "Cut at 200 items" for a feed. */
export function cutText(s: Pick<CustomSourceApi, 'type' | 'truncated' | 'shape'>): string | null {
  if (!s.truncated) return null;
  if (s.shape === 'series')
    return t('sources:status.cutSeries', { count: CUSTOM_LIMITS.pointsPerSource });
  return s.type === 'feed'
    ? t('sources:status.cutFeed', { count: CUSTOM_LIMITS.feedItems })
    : t('sources:status.cutGit', { count: CUSTOM_LIMITS.gitFirstCommits });
}

/** The number of days a source reads again before its last good read, in words ("Reads the last 7 days again", "Nothing is read again"). */
export const windowText = (days: number): string =>
  days > 0 ? t('sources:status.window', { count: days }) : t('sources:status.windowNone');

export function sourceStatus(s: CustomSourceApi, now: number): SourceStatusView {
  const facts: string[] = [];
  if (isSeries(s)) {
    // A line of numbers: the days it holds and the newest number. A read of a JSON address writes only today's number, so there is no window and no "next read starts from".
    facts.push(t('sources:status.points', { count: s.points }));
    if (s.polled) {
      facts.push(lastReadText(s, now));
      facts.push(s.enabled ? t('sources:status.todayOnly') : t('sources:status.nextOff'));
    } else facts.push(t('sources:status.nextPushedSeries'));
  } else {
    const marksText = t('sources:status.marks', { count: s.marks.live });
    const hidden = s.marks.total - s.marks.live;
    facts.push(
      hidden > 0 ? t('sources:status.marksHidden', { marks: marksText, count: hidden }) : marksText,
    );
    if (s.polled) {
      facts.push(lastReadText(s, now));
      facts.push(windowText(s.windowDays));
    }
    facts.push(nextReadText(s));
  }
  const failing = s.polled && s.enabled && s.lastErrorCode !== null;
  let label: string;
  let tone: StatusTone;
  if (!s.enabled) {
    label = t('sources:status.off');
    tone = 'neutral';
  } else if (failing) {
    label = t('sources:status.failing');
    tone = 'bad';
  } else if (!s.polled) {
    label = t('sources:status.pushed');
    tone = 'ok';
  } else if (s.lastSyncAt === null) {
    label = t('sources:status.waiting');
    tone = 'warn';
  } else {
    label = t('sources:status.reading');
    tone = 'ok';
  }
  return {
    label,
    tone,
    facts,
    error: s.lastErrorCode === null ? null : errorText(s.lastErrorCode),
    cut: cutText(s),
  };
}

/** What the source does to watches, said plainly: the switch and what it means. */
export const watchText = (watch: boolean): string =>
  watch ? t('sources:watch.on') : t('sources:watch.off');

/** The default of the watch switch for a type, explained: pushed marks are rare and on purpose; a commit per fix or a daily feed would fill the strip. */
export const watchDefaultText = (type: CustomSourceType): string =>
  defaultWatchFor(type) ? t('sources:watch.defaultOn') : t('sources:watch.defaultOff');

// ---------------------------------------------------------------------------------------------
// The form (the wizard and the edit form)

export type SourceForm = {
  type: CustomSourceType;
  /** `series`: a line of numbers (a name, a unit, a colour and where the numbers come from); `marks`: dated events. */
  shape: CustomShape;
  name: string;
  /** series: the short unit shown next to a number ("followers"); empty is none. */
  unit: string;
  /** json_url: the dot path of the one number to read (`data.followers_count`). */
  path: string;
  /** A lane label; empty is the name. */
  lane: string;
  /** Empty: automatic by place. */
  colour: CustomColour | '';
  watch: boolean;
  /** Days as text; empty is the type's own window. */
  windowDays: string;
  /** git: a repository of the workspace; empty is the app's own linked repository. */
  repositoryId: string;
  /** git: one folder per row. */
  paths: string[];
  branch: string;
  subjectFilter: string;
  /** feed and json_url: https address. */
  url: string;
};

export function emptyForm(type: CustomSourceType, shape: CustomShape = 'marks'): SourceForm {
  return {
    type,
    shape,
    name: '',
    unit: '',
    path: '',
    lane: '',
    colour: '',
    watch: defaultWatchFor(type, shape),
    windowDays: String(CUSTOM_WINDOW_DAYS[type]),
    repositoryId: '',
    paths: [''],
    branch: '',
    subjectFilter: '',
    url: '',
  };
}

export function formFromSource(s: CustomSourceApi): SourceForm {
  return {
    type: s.type,
    shape: s.shape,
    name: s.name,
    unit: s.unit ?? '',
    path: s.config.path ?? '',
    lane: s.lane ?? '',
    colour: s.colour ?? '',
    watch: s.watch,
    windowDays: String(s.windowDays),
    repositoryId: s.config.repositoryId ?? '',
    paths: s.config.paths && s.config.paths.length > 0 ? [...s.config.paths] : [''],
    branch: s.config.branch ?? '',
    subjectFilter: s.config.subjectFilter ?? '',
    url: s.config.url ?? '',
  };
}

/** The folders as typed, empty rows left out. */
export const pathRows = (form: Pick<SourceForm, 'paths'>): string[] =>
  form.paths.map((p) => p.trim()).filter((p) => p !== '');

/** The `config` of a form as the API takes it. */
export function configOf(form: SourceForm): Record<string, unknown> {
  if (form.type === 'feed') return { url: form.url.trim() };
  if (form.type === 'json_url') return { url: form.url.trim(), path: form.path.trim() };
  if (form.type === 'git_path')
    return {
      repositoryId: form.repositoryId === '' ? null : form.repositoryId,
      paths: pathRows(form),
      branch: form.branch.trim() === '' ? null : form.branch.trim(),
      subjectFilter: form.subjectFilter.trim() === '' ? null : form.subjectFilter.trim(),
    };
  return {};
}

const problemKeys: Record<string, string> = {
  name_required: k('sources:problem.nameRequired'),
  name_too_long: k('sources:problem.nameTooLong'),
  lane_too_long: k('sources:problem.laneTooLong'),
  window_invalid: k('sources:problem.windowInvalid'),
  invalid_path: k('sources:problem.invalidPath'),
  too_many: k('sources:problem.tooManyPaths'),
  invalid_pattern: k('sources:problem.invalidPattern'),
  pattern_too_long: k('sources:problem.patternTooLong'),
  paths_or_filter_needed: k('sources:problem.pathsOrFilter'),
  invalid_branch: k('sources:problem.invalidBranch'),
  invalid_url: k('sources:problem.invalidUrl'),
  invalid_json_path: k('sources:problem.invalidJsonPath'),
  unit_too_long: k('sources:problem.unitTooLong'),
  url_has_credentials: k('sources:problem.urlHasCredentials'),
  invalid_repository: k('sources:problem.invalidRepository'),
};

/** The sentence of a field problem code (ours, or the server's `invalid_request` issue): an unknown code is a generic sentence. */
export const problemText = (code: string): string =>
  t(
    Object.hasOwn(problemKeys, code) ? (problemKeys[code] as string) : k('sources:problem.invalid'),
  );

/** The fields of the form, as `name`, `lane`, `windowDays`, `paths.0`, `paths`, `subjectFilter`, `branch`, `url`, `repositoryId`. */
export type FormProblems = Record<string, string>;

/**
 * Checks a form on the client with the core's own rules (the same `checkConfig` the server runs), so a problem shows before the request. A problem is a sentence of ours; the
 * server's answer is checked again.
 */
export function formProblems(form: SourceForm): FormProblems {
  const out: FormProblems = {};
  const name = form.name.trim();
  if (name === '') out.name = problemText('name_required');
  else if (name.length > CUSTOM_LIMITS.name) out.name = problemText('name_too_long');
  if (form.lane.trim().length > CUSTOM_LIMITS.name) out.lane = problemText('lane_too_long');
  if (form.shape === 'series' && form.unit.trim().length > CUSTOM_LIMITS.unit)
    out.unit = problemText('unit_too_long');
  if (hasTrailingWindow(form.type)) {
    const days = form.windowDays.trim() === '' ? null : Number(form.windowDays);
    if (days !== null && !(Number.isInteger(days) && days >= 0 && days <= 30))
      out.windowDays = problemText('window_invalid');
  }
  if (form.type === 'git_path') {
    form.paths.forEach((p, i) => {
      if (p.trim() !== '' && normalisePathPrefix(p) === null)
        out[`paths.${i}`] = problemText('invalid_path');
    });
    if (form.subjectFilter.trim().length > CUSTOM_LIMITS.subjectPattern)
      out.subjectFilter = problemText('pattern_too_long');
  }
  if (form.type !== 'ingest') {
    const checked = checkConfig(form.type, configOf(form));
    if (!checked.ok)
      for (const issue of checked.issues) {
        const key = issue.path;
        if (out[key] === undefined) out[key] = problemText(issue.code);
      }
  }
  return out;
}

/** Can the form be sent: no problem, and for a git source a folder or a filter. */
export const formValid = (form: SourceForm): boolean =>
  Object.keys(formProblems(form)).length === 0;

/** The window to send: the typed days, else the type's own. */
export const windowOf = (form: SourceForm): number => {
  const n = Number(form.windowDays);
  return form.windowDays.trim() !== '' && Number.isInteger(n) ? n : CUSTOM_WINDOW_DAYS[form.type];
};

/** The body of `POST .../custom-sources`. */
export function createBody(form: SourceForm): CustomSourceBody {
  // A line of numbers has no watch, no lane and no window: it is context, never an event (docs/adr/0083-custom-series.md), so none of them is sent.
  if (form.shape === 'series')
    return {
      name: form.name.trim(),
      type: form.type,
      shape: 'series',
      config: configOf(form),
      unit: form.unit.trim() === '' ? null : form.unit.trim(),
      colour: form.colour === '' ? null : form.colour,
    };
  return {
    name: form.name.trim(),
    type: form.type,
    config: configOf(form),
    watch: form.watch,
    colour: form.colour === '' ? null : form.colour,
    lane: form.lane.trim() === '' ? null : form.lane.trim(),
    ...(hasTrailingWindow(form.type) ? { windowDays: windowOf(form) } : {}),
  };
}

/** Can the form be tested: the part that is read (folders, filter, branch, address) is valid; the name, lane and window do not matter to a dry run. */
export const testReady = (form: SourceForm): boolean =>
  Object.keys(formProblems(form)).every((f) => f === 'name' || f === 'lane' || f === 'windowDays');

/** The body of a dry run: the type and its config. */
export const testBody = (
  form: SourceForm,
): { type: 'git_path' | 'feed' | 'json_url'; config: Record<string, unknown> } => ({
  type: form.type === 'feed' ? 'feed' : form.type === 'json_url' ? 'json_url' : 'git_path',
  config: configOf(form),
});

/** Only what changed since the source was read, so a name edit does not send the config again (a new config starts a read from the beginning). */
export function patchBody(form: SourceForm, source: CustomSourceApi): CustomSourcePatch {
  const was = formFromSource(source);
  const out: CustomSourcePatch = {};
  if (form.name.trim() !== was.name) out.name = form.name.trim();
  if (form.lane.trim() !== was.lane.trim())
    out.lane = form.lane.trim() === '' ? null : form.lane.trim();
  if (form.colour !== was.colour) out.colour = form.colour === '' ? null : form.colour;
  if (source.shape === 'series') {
    if (form.unit.trim() !== was.unit.trim())
      out.unit = form.unit.trim() === '' ? null : form.unit.trim();
  } else if (form.watch !== was.watch) out.watch = form.watch;
  if (hasTrailingWindow(source.type) && windowOf(form) !== source.windowDays)
    out.windowDays = windowOf(form);
  if (JSON.stringify(configOf(form)) !== JSON.stringify(configOf(was))) out.config = configOf(form);
  return out;
}

/** Did the form change anything? */
export const formDirty = (form: SourceForm, source: CustomSourceApi): boolean =>
  Object.keys(patchBody(form, source)).length > 0;

/** Does a regular expression on the subject compile with the core's own bounded rules? Used to say "this pattern is fine" while typing. */
export const filterOk = (pattern: string): boolean =>
  pattern.trim() === '' || compileSubjectFilter(pattern.trim()).ok;

/** The server's `invalid_request` issues (`config.paths.0`, `config.url`, `name`) as the problems of the form. */
export function serverProblems(body: Record<string, unknown> | undefined): FormProblems {
  const out: FormProblems = {};
  const issues = body?.issues;
  if (!Array.isArray(issues)) return out;
  for (const raw of issues) {
    if (typeof raw !== 'object' || raw === null) continue;
    const issue = raw as { path?: unknown; message?: unknown };
    if (typeof issue.path !== 'string' || typeof issue.message !== 'string') continue;
    const field = issue.path.replace(/^config\./, '');
    if (out[field] === undefined) out[field] = problemText(issue.message);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The dry run

export type TestView = {
  headline: string;
  /** The notes under it: the cap, where git was read from, commits left out, the feed title. */
  notes: string[];
  rows: { day: string; title: string; url: string | null; ref: string }[];
};

/**
 * The dry run in words: how many marks a first read would store, the newest few, and the notes. Nothing was stored. A JSON address gives ONE number: the headline says which
 * (with the unit of the form) and the note says that only today's value is ever written.
 */
export function testView(r: CustomTestApi, unit: string | null = null): TestView {
  if (r.type === 'json_url')
    return {
      headline: r.reading
        ? t('sources:test.reading', {
            value: seriesValueText(r.reading.value, unit),
            date: formatDay(r.reading.day, true),
          })
        : t('sources:test.noReading'),
      notes: r.reading ? [t('sources:test.readingNote')] : [],
      rows: [],
    };
  const notes: string[] = [];
  if (r.truncated && r.cap !== null) notes.push(t('sources:test.cut', { count: r.cap }));
  if (r.source === 'github') notes.push(t('sources:test.fromGithub'));
  else if (r.source === 'clone') notes.push(t('sources:test.fromClone'));
  if (r.unknown > 0) notes.push(t('sources:test.unknown', { count: r.unknown }));
  if (r.feedTitle) notes.push(t('sources:test.feedTitle', { title: r.feedTitle }));
  if (r.type === 'git_path' && r.count > 0) notes.push(t('sources:test.notStored'));
  return {
    headline:
      r.count === 0
        ? t(r.type === 'feed' ? k('sources:test.noneFeed') : k('sources:test.noneGit'))
        : t(r.type === 'feed' ? k('sources:test.countFeed') : k('sources:test.countGit'), {
            count: r.count,
          }),
    notes,
    rows: r.sample.map((s) => ({
      day: formatDay(s.day, true),
      title: s.title ?? t('sources:mark.noTitle'),
      url: markLink(s.url),
      ref: s.ref,
    })),
  };
}

/** The sentence of a failed dry run: the `reason` code the server sends. */
export const testFailureText = (body: Record<string, unknown> | undefined): string | null =>
  body && typeof body.reason === 'string' ? errorText(body.reason) : null;

// ---------------------------------------------------------------------------------------------
// The delete flow

/** The server refuses to delete an ingest source that holds marks nobody can read again: `409 has_marks`. */
export const isHasMarks = (e: { status: number; code: string }): boolean =>
  e.status === 409 && e.code === 'has_marks';

/** The same for a line of numbers: `409 has_points` (a day already past cannot be read again, not even from a JSON address). */
export const isHasPoints = (e: { status: number; code: string }): boolean =>
  e.status === 409 && e.code === 'has_points';

// ---------------------------------------------------------------------------------------------
// The ingest recipe

/** The address a tool pushes marks to. `origin` is the address of this Kiln. */
export const ingestUrl = (
  origin: string,
  workspaceId: string,
  appId: string,
  sourceId: string,
): string =>
  `${origin.replace(/\/+$/, '')}/api/workspaces/${encodeURIComponent(workspaceId)}/apps/${encodeURIComponent(appId)}/custom-sources/${encodeURIComponent(sourceId)}/ingest`;

/** A call to paste. The token is a placeholder: the real one is made on the API tokens page and is never shown here. */
export function ingestCurl(url: string, today: string): string {
  const body = JSON.stringify({
    title: 'We shipped dark mode',
    day: today,
    url: 'https://example.com/blog/dark-mode',
    kind: 'post',
    externalId: 'post-1',
  });
  return `curl -X POST "${url}" \\\n  -H "Authorization: Bearer $KILN_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}

/** The address a tool pushes the numbers of a line to (the same narrow scope as marks: `marks.ingest`). */
export const pointsUrl = (
  origin: string,
  workspaceId: string,
  appId: string,
  sourceId: string,
): string =>
  `${origin.replace(/\/+$/, '')}/api/workspaces/${encodeURIComponent(workspaceId)}/apps/${encodeURIComponent(appId)}/custom-sources/${encodeURIComponent(sourceId)}/points`;

/** A call to paste that pushes today's number. The token is a placeholder: the real one is made on the API tokens page and is never shown here. */
export function pointsCurl(url: string, today: string): string {
  const body = JSON.stringify({ day: today, value: 1204 });
  return `curl -X POST "${url}" \\\n  -H "Authorization: Bearer $KILN_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}

/** The API tokens page, where a token limited to `marks.ingest` and this app is made. */
export const tokensHref = '#/tokens';

// ---------------------------------------------------------------------------------------------
// Marks

const viaKeys: Record<CustomMarkVia, string> = {
  git: k('sources:via.git'),
  feed: k('sources:via.feed'),
  ingest: k('sources:via.ingest'),
  manual: k('sources:via.manual'),
  csv: k('sources:via.csv'),
};
/** How a mark came: "From git", "From the feed", "Pushed in", "Typed by hand", "From a file". */
export const viaText = (via: string): string =>
  Object.hasOwn(viaKeys, via) ? t(viaKeys[via as CustomMarkVia]) : via;

/** A mark's title: as written, else why there is none (a git mark's title is read on demand, never stored). */
export function markTitle(m: Pick<CustomMarkApi, 'title' | 'via'>): string {
  if (m.title) return m.title;
  return m.via === 'git' ? t('sources:mark.gitNoTitle') : t('sources:mark.noTitle');
}

/** The sources that take marks by hand: pushed in, marks (never a line of numbers), and on. */
export const pushedSources = (list: readonly CustomSourceApi[]): CustomSourceApi[] =>
  list.filter((s) => s.type === 'ingest' && s.shape !== 'series' && s.enabled);

/** Only an ingest mark is edited; any mark is hidden or brought back. */
export const markEditable = (
  source: Pick<CustomSourceApi, 'type'>,
  m: Pick<CustomMarkApi, 'via' | 'deleted'>,
): boolean =>
  source.type === 'ingest' &&
  !m.deleted &&
  (m.via === 'ingest' || m.via === 'manual' || m.via === 'csv');

/** "20 Nov 2026" plus the time when the mark has one is not shown: a mark is a day. */
export const markDay = (m: Pick<CustomMarkApi, 'day'>): string => formatDay(m.day, true);

export type MarkForm = { title: string; day: string; url: string; kind: string };
export const emptyMarkForm = (today: string): MarkForm => ({
  title: '',
  day: today,
  url: '',
  kind: '',
});
export const markFormOf = (m: CustomMarkApi): MarkForm => ({
  title: m.title ?? '',
  day: m.day,
  url: m.url ?? '',
  kind: m.label ?? '',
});

const markProblemKeys: Record<string, string> = {
  title_required: k('sources:markProblem.titleRequired'),
  day_required: k('sources:markProblem.dayRequired'),
  invalid_day: k('sources:markProblem.invalidDay'),
  invalid_timestamp: k('sources:markProblem.invalidTimestamp'),
  invalid_url: k('sources:markProblem.invalidUrl'),
};
export const markProblemText = (issue: string): string =>
  t(
    Object.hasOwn(markProblemKeys, issue)
      ? (markProblemKeys[issue] as string)
      : k('sources:markProblem.invalid'),
  );

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Checks a mark form with the same limits as the server (a title is cut to 200, a day is between 2000 and tomorrow); a problem is by field. */
export function markProblems(form: MarkForm, today: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (form.title.trim() === '') out.title = markProblemText('title_required');
  if (!DAY.test(form.day))
    out.day = markProblemText(form.day === '' ? 'day_required' : 'invalid_day');
  else if (form.day < '2000-01-01' || form.day > addOneDay(today))
    out.day = markProblemText('invalid_day');
  if (form.url.trim() !== '' && markLink(form.url.trim()) === null)
    out.url = markProblemText('invalid_url');
  return out;
}

const addOneDay = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** The body of a mark: what was typed, a link only when it is one. Empty optional fields are null, so an edit can clear them. */
export const markBody = (form: MarkForm): CustomMarkInput => ({
  title: form.title.trim(),
  day: form.day,
  url: form.url.trim() === '' ? null : form.url.trim(),
  kind: form.kind.trim() === '' ? null : form.kind.trim(),
});

/** What changed in a mark form, for a PATCH. */
export function markPatch(form: MarkForm, m: CustomMarkApi): CustomMarkInput {
  const was = markFormOf(m);
  const next = markBody(form);
  const out: CustomMarkInput = {};
  if (form.title.trim() !== was.title) out.title = next.title as string;
  if (form.day !== was.day) out.day = form.day;
  if (form.url.trim() !== was.url.trim()) out.url = next.url ?? null;
  if (form.kind.trim() !== was.kind.trim()) out.kind = next.kind ?? null;
  return out;
}

// ---------------------------------------------------------------------------------------------
// CSV import

const csvIssueKeys: Record<string, string> = {
  title_required: k('sources:csv.issue.titleRequired'),
  day_required: k('sources:csv.issue.dayRequired'),
  invalid_day: k('sources:csv.issue.invalidDay'),
  invalid_timestamp: k('sources:csv.issue.invalidTimestamp'),
};
/** The sentence of a rejected row's issue. */
export const csvIssueText = (issue: string): string =>
  t(
    Object.hasOwn(csvIssueKeys, issue)
      ? (csvIssueKeys[issue] as string)
      : k('sources:csv.issue.other'),
  );

/** The most rejected lines listed (the rest is a count). */
export const CSV_ISSUES_SHOWN = 20;

export type ImportView = {
  headline: string;
  lines: string[];
  issues: { line: number; text: string }[];
  more: number;
};

/** The result of an import or its dry run in words: rows, new marks, duplicates, and each rejected line with its sentence. */
export function importView(r: CustomImportApi): ImportView {
  const lines = [
    t(r.dryRun ? k('sources:csv.wouldAdd') : k('sources:csv.added'), { count: r.added }),
  ];
  if (r.duplicates > 0) lines.push(t('sources:csv.duplicates', { count: r.duplicates }));
  if (r.rejected.length > 0) lines.push(t('sources:csv.rejected', { count: r.rejected.length }));
  return {
    headline: t(r.dryRun ? k('sources:csv.checked') : k('sources:csv.done'), { count: r.rows }),
    lines,
    issues: r.rejected.slice(0, CSV_ISSUES_SHOWN).map((x) => ({
      line: x.row,
      text: t('sources:csv.line', { line: x.row, issue: csvIssueText(x.issue) }),
    })),
    more: Math.max(0, r.rejected.length - CSV_ISSUES_SHOWN),
  };
}

/** A file is too big for the server before it is sent (256 KiB). */
export const csvTooLarge = (text: string): boolean => text.length > CUSTOM_LIMITS.csvBytes;

// ---------------------------------------------------------------------------------------------
// The points of a line (docs/adr/0083-custom-series.md): one number a day, typed, pushed, imported or read from an address

const pointViaKeys: Record<CustomPointVia, string> = {
  ingest: k('sources:pointVia.ingest'),
  manual: k('sources:pointVia.manual'),
  csv: k('sources:pointVia.csv'),
  poll: k('sources:pointVia.poll'),
};
/** How a day's number came: "Pushed in", "Typed by hand", "A file", "Read from the address". */
export const pointViaText = (via: string): string =>
  Object.hasOwn(pointViaKeys, via) ? t(pointViaKeys[via as CustomPointVia]) : via;

/** Days of numbers one read of the points list asks for, and so how far "Show earlier days" goes back each time. */
export const POINTS_DAYS = 120;

/** The first day of the points list after `pages` pages of `POINTS_DAYS` days back from `today` (the list always reaches today). */
export const pointsFrom = (today: string, pages: number): string =>
  addDays(today, -(POINTS_DAYS * Math.max(1, pages) - 1));

export type PointRow = {
  day: string;
  dayText: string;
  value: string;
  via: string;
  point: CustomPointApi;
};

/** The rows of the points list, newest day first, each number in the unit of its line. */
export function pointRows(points: readonly CustomPointApi[], unit: string | null): PointRow[] {
  return points
    .map((p) => ({
      day: p.day,
      dayText: formatDay(p.day, true),
      value: seriesValueText(p.value, unit),
      via: pointViaText(p.via),
      point: p,
    }))
    .reverse();
}

export type PointForm = { day: string; value: string };
export const emptyPointForm = (today: string): PointForm => ({ day: today, value: '' });
export const pointFormOf = (p: Pick<CustomPointApi, 'day' | 'value'>): PointForm => ({
  day: p.day,
  value: String(p.value),
});

const pointProblemKeys: Record<PointIssue, string> = {
  day_required: k('sources:pointProblem.dayRequired'),
  invalid_day: k('sources:pointProblem.invalidDay'),
  value_required: k('sources:pointProblem.valueRequired'),
  invalid_value: k('sources:pointProblem.invalidValue'),
};
/** The sentence of a point problem (the server's `issues[0].message` or ours); an unknown one is the generic one. */
export const pointIssueText = (issue: string): string =>
  t(
    Object.hasOwn(pointProblemKeys, issue)
      ? pointProblemKeys[issue as PointIssue]
      : k('sources:pointProblem.invalid'),
  );

/**
 * Checks a point form with the core's own rule (the one the server runs: a day from 2000-01-01 up to TODAY, a finite number or a numeric string up to 1e15), so a problem
 * shows before the request. Problems are by field (`day`, `value`), as sentences of ours.
 */
const pointField = (issue: PointIssue): 'day' | 'value' =>
  issue === 'day_required' || issue === 'invalid_day' ? 'day' : 'value';

export function pointProblems(form: PointForm, today: string): Record<string, string> {
  const checked = cleanPoint({ day: form.day, value: form.value.trim() }, today);
  return checked.ok ? {} : { [pointField(checked.issue)]: pointIssueText(checked.issue) };
}

/** The point a valid form says, with the number parsed (a dot for decimals; no thousands separator, no unit), or null when the form is not valid. */
export function pointBody(form: PointForm, today: string): { day: string; value: number } | null {
  const checked = cleanPoint({ day: form.day, value: form.value.trim() }, today);
  return checked.ok ? checked.point : null;
}

/** Is a typed value a number the server takes? Used to say so while typing. */
export const valueOk = (text: string): boolean => parseSeriesValue(text.trim()) !== null;

/** The server's `invalid_request` issues of a point (`issues[0].message`) as the problems of the form: `pointInvalidDay` and the like. */
const pointServerKeys: Record<string, PointIssue> = {
  pointDayRequired: 'day_required',
  pointInvalidDay: 'invalid_day',
  valueRequired: 'value_required',
  invalidValue: 'invalid_value',
};
export function pointServerProblems(
  body: Record<string, unknown> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  const issues = body?.issues;
  if (!Array.isArray(issues)) return out;
  for (const raw of issues) {
    if (typeof raw !== 'object' || raw === null) continue;
    const message = (raw as { message?: unknown }).message;
    if (typeof message !== 'string' || !Object.hasOwn(pointServerKeys, message)) continue;
    const issue = pointServerKeys[message] as PointIssue;
    const field = pointField(issue);
    if (out[field] === undefined) out[field] = pointIssueText(issue);
  }
  return out;
}

const pointCsvIssueKeys: Record<string, string> = {
  day_required: k('sources:pcsv.issue.dayRequired'),
  invalid_day: k('sources:pcsv.issue.invalidDay'),
  value_required: k('sources:pcsv.issue.valueRequired'),
  invalid_value: k('sources:pcsv.issue.invalidValue'),
};
/** The sentence of a rejected row of a file of points. */
export const pointCsvIssueText = (issue: string): string =>
  t(
    Object.hasOwn(pointCsvIssueKeys, issue)
      ? (pointCsvIssueKeys[issue] as string)
      : k('sources:csv.issue.other'),
  );

/**
 * The result of an import of points or its dry run in words. Unlike the marks file, a dry run of points says exactly what a real import would do: how many new days, how many
 * days that already have a number would be replaced, and each rejected line with its sentence.
 */
export function pointImportView(r: CustomPointImportApi): ImportView {
  const lines = [
    t(r.dryRun ? k('sources:pcsv.wouldAdd') : k('sources:pcsv.added'), { count: r.added }),
  ];
  if (r.replaced > 0)
    lines.push(
      t(r.dryRun ? k('sources:pcsv.wouldReplace') : k('sources:pcsv.replaced'), {
        count: r.replaced,
      }),
    );
  if (r.rejected.length > 0) lines.push(t('sources:csv.rejected', { count: r.rejected.length }));
  return {
    headline: t(r.dryRun ? k('sources:csv.checked') : k('sources:csv.done'), { count: r.rows }),
    lines,
    issues: r.rejected.slice(0, CSV_ISSUES_SHOWN).map((x) => ({
      line: x.row,
      text: t('sources:csv.line', { line: x.row, issue: pointCsvIssueText(x.issue) }),
    })),
    more: Math.max(0, r.rejected.length - CSV_ISSUES_SHOWN),
  };
}

/** What a check or an import of a file answered: marks have `duplicates`, numbers have `replaced`. */
export type CustomImportOutcome = CustomImportApi | CustomPointImportApi;

/** The result of a check or an import in words, whichever shape answered. */
export const importViewOf = (r: CustomImportOutcome): ImportView =>
  'replaced' in r ? pointImportView(r) : importView(r);

/** Would a real import change anything (new days or marks, or days whose number would be replaced)? An import with nothing to do is not offered. */
export const importHasEffect = (r: CustomImportOutcome): boolean =>
  r.added > 0 || ('replaced' in r && r.replaced > 0);

export type CsvCopy = { title: string; description: string; format: string; placeholder: string };

/** The words of the import dialog for a shape: marks (a title and a day) or a line of numbers (a day and a value). */
export function csvCopy(shape: CustomShape, source: string): CsvCopy {
  return shape === 'series'
    ? {
        title: t('sources:pcsv.title'),
        description: t('sources:pcsv.description', { source }),
        format: t('sources:pcsv.format'),
        placeholder: t('sources:pcsv.placeholder'),
      }
    : {
        title: t('sources:csv.title'),
        description: t('sources:csv.description', { source }),
        format: t('sources:csv.format'),
        placeholder: t('sources:csv.placeholder'),
      };
}

/** "3 marks imported" or "3 numbers imported". */
export const csvImportedText = (shape: CustomShape, count: number): string =>
  shape === 'series' ? t('sources:pcsv.imported', { count }) : t('sources:csv.imported', { count });

// ---------------------------------------------------------------------------------------------
// An outside event on the Lifecycle page

/** The "Outside Kiln" label of an event: what it is and where it comes from. */
export const outsideText = (): string => t('sources:outside');

/** "Website · Git history of folders", the source and its kind, for the drawer. */
export const sourceLine = (c: Pick<CustomEventInfo, 'sourceName' | 'sourceType'>): string =>
  t('sources:event.source', { name: c.sourceName, type: typeText(c.sourceType) });

/**
 * The sentence of an outside event: the first mark's title (with "and N more" for a busy day), else for a git source the number of commits of the day (Kiln stores no commit
 * text), else the source's name. All of it is text from outside, drawn as text.
 */
export function customEventText(e: {
  title: string | null;
  custom?: CustomEventInfo | undefined;
}): string {
  const c = e.custom;
  if (!c) return e.title ?? t('sources:outside');
  if (e.title)
    return c.count > 1
      ? t('sources:event.titleMore', { title: e.title, count: c.count - 1 })
      : e.title;
  if (c.sourceType === 'git_path')
    return t('sources:event.commits', { count: c.count, source: c.sourceName });
  return t('sources:event.marks', { count: c.count, source: c.sourceName });
}

/** What a watch of an outside change is called: "Outside Kiln: Website". */
export const customWatchText = (source: string): string => t('sources:event.watch', { source });

/** A lead that is an outside mark: "Website: We shipped dark mode" (source and title, both text from outside), or "Outside Kiln: Website" for a mark with no title. */
export const customLeadText = (source: string, title: string | null): string =>
  title ? t('sources:event.sourceTitle', { source, title }) : customWatchText(source);

/** What was read for a day's marks: a git source's titles come from the repository for this answer only, and are not kept. */
export function titlesNote(read: 'none' | 'repository' | 'failed'): string | null {
  if (read === 'repository') return t('sources:drawer.titlesRead');
  if (read === 'failed') return t('sources:drawer.titlesFailed');
  return null;
}
