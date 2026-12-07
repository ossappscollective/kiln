/**
 * Custom sources (docs/adr/0078-custom-sources.md, docs/api/custom-sources.md): the pure view model of the "Sources" settings section, the add-source wizard, the marks manager
 * and the words of an outside event on the Lifecycle page. Marks from outside Kiln (a website followed through git, posts pushed in, a feed) are shown next to the store vitals;
 * everything in a source (its name, a mark's title and link, a feed title, a commit subject) is UNTRUSTED text: it is only ever drawn as text, and a link only after `markLink`.
 * Nothing here reads the network, the clock or the DOM. Written for the ES2017 web build.
 *
 * The rules: a read that failed says why in a sentence of ours (the server sends a code, never text); a source cut by a cap says so; a git mark has no stored title (Kiln
 * never keeps commit text), so a title is "read now, not stored"; an impact reading is never worded as a cause.
 */
import {
  CUSTOM_COLOURS,
  CUSTOM_LIMITS,
  CUSTOM_WINDOW_DAYS,
  type CustomColour,
  type CustomEventInfo,
  type CustomSourceType,
  checkConfig,
  compileSubjectFilter,
  defaultWatchFor,
  type FeedConfig,
  type GitPathConfig,
  isCustomColour,
  normalisePathPrefix,
} from '@kiln/core';
import { formatDay } from '../analytics/analytics.ts';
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
  shape: 'marks' | 'series';
  config: Partial<GitPathConfig> & Partial<FeedConfig>;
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
};

export type CustomImportApi = {
  rows: number;
  added: number;
  duplicates: number;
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
  config: Record<string, unknown>;
  watch?: boolean;
  colour?: CustomColour | null;
  lane?: string | null;
  enabled?: boolean;
  windowDays?: number;
};
export type CustomSourcePatch = Partial<Omit<CustomSourceBody, 'type'>>;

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
export function cutText(s: Pick<CustomSourceApi, 'type' | 'truncated'>): string | null {
  if (!s.truncated) return null;
  return s.type === 'feed'
    ? t('sources:status.cutFeed', { count: CUSTOM_LIMITS.feedItems })
    : t('sources:status.cutGit', { count: CUSTOM_LIMITS.gitFirstCommits });
}

/** The number of days a source reads again before its last good read, in words ("Reads the last 7 days again", "Nothing is read again"). */
export const windowText = (days: number): string =>
  days > 0 ? t('sources:status.window', { count: days }) : t('sources:status.windowNone');

export function sourceStatus(s: CustomSourceApi, now: number): SourceStatusView {
  const facts: string[] = [];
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
  name: string;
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
  /** feed: https address. */
  url: string;
};

export function emptyForm(type: CustomSourceType): SourceForm {
  return {
    type,
    name: '',
    lane: '',
    colour: '',
    watch: defaultWatchFor(type),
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
    name: s.name,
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
  if (form.type !== 'ingest') {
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
  return {
    name: form.name.trim(),
    type: form.type,
    config: configOf(form),
    watch: form.watch,
    colour: form.colour === '' ? null : form.colour,
    lane: form.lane.trim() === '' ? null : form.lane.trim(),
    ...(form.type === 'ingest' ? {} : { windowDays: windowOf(form) }),
  };
}

/** Can the form be tested: the part that is read (folders, filter, branch, address) is valid; the name, lane and window do not matter to a dry run. */
export const testReady = (form: SourceForm): boolean =>
  Object.keys(formProblems(form)).every((f) => f === 'name' || f === 'lane' || f === 'windowDays');

/** The body of a dry run: the type and its config. */
export const testBody = (
  form: SourceForm,
): { type: 'git_path' | 'feed'; config: Record<string, unknown> } => ({
  type: form.type === 'feed' ? 'feed' : 'git_path',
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
  if (form.watch !== was.watch) out.watch = form.watch;
  if (source.type !== 'ingest' && windowOf(form) !== source.windowDays)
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

/** The dry run in words: how many marks a first read would store, the newest few, and the notes. Nothing was stored. */
export function testView(r: CustomTestApi): TestView {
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

/** The sources that take marks by hand: pushed in, and on. */
export const pushedSources = (list: readonly CustomSourceApi[]): CustomSourceApi[] =>
  list.filter((s) => s.type === 'ingest' && s.enabled);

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
