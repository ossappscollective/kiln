/**
 * Suspects, "what could explain this move" (docs/adr/0076-suspects.md, docs/api/lifecycle.md): the pure view model of the panel. `GET .../apps/{appId}/lifecycle/suspects`
 * answers with a ranked list of leads, each with its evidence as codes with parameters, the tracker issue behind a lead with the file of its top frame and the commits
 * that changed that file, and the commits of the release. This file turns that into the words and the rows the screens draw. Nothing here reads the network, the clock or
 * the DOM. Written for the ES2017 web build.
 *
 * The rules: a suspect is a lead to open, never a verdict (the words are "could explain", "likely commit", "file match", never "caused"); the score only orders the list and
 * is never shown as a probability (no percent sign); what Kiln does not know is said ("no file in the stack", "users not reported", "the stack could not be read"), never a
 * zero; issue titles, commit subjects, author names and file paths are text third parties wrote: plain text here (the screens escape them), already capped by the server.
 */
import type { LifecycleMetricId } from '@kiln/core';
import { formatDay } from '../analytics/analytics.ts';
import { parseViewPath } from '../app-scope.ts';
import { customLeadText, outsideText } from '../custom-sources/custom-sources.ts';
import { formatDateTime, formatNumber } from '../i18n/format.ts';
import { k, t } from '../i18n/t.ts';
import {
  changeText,
  type LifecycleSeriesApi,
  metricName,
  valueText,
} from '../lifecycle/lifecycle.ts';
import { eventText } from '../timeline/timeline.ts';

// ---------------------------------------------------------------------------------------------
// What the API answers, as far as the screens read it

export type SuspectKind = 'release' | 'tracker_issue' | 'version_split' | 'other';
export type FileMatchClass = 'exact' | 'long_suffix' | 'short_suffix' | 'directory' | 'none';

export type EvidenceApi = {
  code: string;
  params: Record<string, string | number>;
  points: number;
};

export type SuspectCommitApi = {
  sha: string;
  author: string;
  subject: string;
  at: number | null;
};

export type SuspectIssueApi = {
  id: string;
  shortId: string | null;
  title: string;
  level: string;
  status: string;
  events: number;
  users: number | null;
  firstSeen: number | null;
  lastSeen: number | null;
  firstRelease: string | null;
  permalink: string | null;
  frame: {
    state: 'ok' | 'no_file' | 'no_event';
    file: string | null;
    function: string | null;
    line: number | null;
    frameCount: number;
    unhandled: boolean | null;
  } | null;
  fileMatch: {
    class: FileMatchClass;
    file: string | null;
    suffix: string | null;
    segments: number;
    twin: boolean;
    others: number;
  } | null;
  commits: (SuspectCommitApi & { file: string })[];
  commitsState: 'ok' | 'not_checked' | 'unknown' | 'none_listed';
  /** Whether the issue's events a day grew after the release (docs/adr/0079-tracker-daily-counts.md). Absent from an older server. */
  growth?: GrowthApi;
};

export type GrowthState = 'grew' | 'flat' | 'shrank' | 'not_enough_data';
export type GrowthWindowApi = {
  from: string;
  to: string;
  calendarDays: number;
  dataDays: number;
  sum: number;
  perDay: number | null;
};
export type GrowthApi = {
  state: GrowthState;
  reason: string | null;
  release?: { version: string; day: string };
  days?: number;
  before?: GrowthWindowApi;
  after?: GrowthWindowApi;
  daysAfter?: number;
  change?: number | null;
  confidence?: number | null;
  caveats?: string[];
  series?: { day: string; events: number }[];
};

export type SuspectApi = {
  id: string;
  kind: SuspectKind;
  score: number;
  evidence: EvidenceApi[];
  release?: { version: string; day: string; dateSource: string | null; isMove: boolean };
  event?: {
    id: string;
    day: string;
    kind: string;
    label: { code: string; params: Record<string, string | number> } | null;
    title: string | null;
    version: string | null;
    /** A mark from outside Kiln: the source it came from (UNTRUSTED TEXT, the name a person gave it). */
    source?: { id: string; name: string };
  };
  issue?: SuspectIssueApi;
};

export type RangeState =
  | 'ok'
  | 'no_repository'
  | 'release_not_linked'
  | 'no_previous_release'
  | 'tag_missing'
  | 'no_release'
  | 'unreadable';

export type SuspectsApi = {
  app: { id: string; name: string; platform: string };
  vital: LifecycleMetricId;
  unit: 'count' | 'ratio' | 'rating';
  kind: 'count' | 'ratio' | 'level';
  estimate: boolean;
  worse: 'up' | 'down' | null;
  move: {
    anchor: string;
    days: number;
    direction: 'higher' | 'lower' | 'flat';
    bad: boolean | null;
    clear: boolean;
    verdict: string;
    change: number | null;
    confidence: number | null;
    before: { from: string; to: string; value: number | null; dataDays: number };
    after: { from: string; to: string; value: number | null; dataDays: number };
  };
  release: {
    version: string;
    day: string;
    dateSource: string | null;
    previous: string | null;
  } | null;
  tracker: {
    state: 'not_connected' | 'connected';
    backend: string | null;
    issuesExamined: number;
    issuesCap: number;
    framesRead: number;
    framesCached: number;
    framesState: 'ok' | 'not_supported' | 'rate_limited' | 'error' | null;
    framesError: string | null;
    dailyCounts?: {
      state: 'ok' | 'not_available' | 'failed' | null;
      lastReadAt: number | null;
      lastError: string | null;
    };
  };
  range: {
    state: RangeState;
    error: string | null;
    source: 'clone' | 'github' | null;
    repository: string | null;
    from: { version: string; tag: string } | null;
    to: { version: string; tag: string } | null;
    total: number | null;
    files: number | null;
    filesTruncated: boolean;
    commitPaths: 'git' | 'none' | null;
    commitsTruncated: boolean;
    unlistedCommits: number;
    commits: (SuspectCommitApi & { files: number | null; matchedIssues: string[] })[];
  };
  suspects: SuspectApi[];
  limits: { issuesCap: number; commitsPerFile: number; tooFarDays: number };
};

// ---------------------------------------------------------------------------------------------
// The address: `?suspects=<vital>` opens the panel (from the crash regression alert and the Releases page), `&version=` names the release

const VITALS: readonly LifecycleMetricId[] = [
  'visits',
  'installs',
  'uninstalls',
  'crash',
  'rating',
  'tracker_crash_free',
  'tracker_crash_events',
];

export type SuspectsParam = { vital: LifecycleMetricId; version: string | null };

/** The panel the address asks for, or null. A vital that is not one of the page's is ignored. */
export function suspectsParam(hash: string): SuspectsParam | null {
  const { query } = parseViewPath(hash);
  const vital = query.get('suspects');
  if (!vital || VITALS.indexOf(vital as LifecycleMetricId) < 0) return null;
  const version = query.get('version');
  return {
    vital: vital as LifecycleMetricId,
    version: version && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(version) ? version : null,
  };
}

/**
 * The event the address points at: the release event of the version it names, else the newest release event that has gone live (its live day, or its day, is not
 * after `today`). Null when the page shows no such event (the release is older than the days shown).
 */
export function eventForSuspects(
  events: readonly {
    id: string;
    kind: string;
    version: string | null;
    day: string;
    liveDay: string | null;
  }[],
  param: Pick<SuspectsParam, 'version'>,
  today: string,
): string | null {
  let best: { id: string; day: string } | null = null;
  for (const e of events) {
    if (e.kind !== 'release') continue;
    if (param.version !== null) {
      if (e.version === param.version) return e.id;
      continue;
    }
    const day = e.liveDay ?? e.day;
    if (day > today) continue;
    if (best === null || day > best.day) best = { id: e.id, day };
  }
  return best === null ? null : best.id;
}

/** The Lifecycle address that opens the panel of a vital after a release (the newest release when none is named). */
export function suspectsHref(
  appId: string,
  vital: LifecycleMetricId,
  version: string | null = null,
  platform: string | null = null,
): string {
  const q = [`suspects=${vital}`];
  if (version) q.push(`version=${encodeURIComponent(version)}`);
  if (platform) q.push(`platform=${encodeURIComponent(platform)}`);
  return `#/portfolio/${encodeURIComponent(appId)}/lifecycle?${q.join('&')}`;
}

// ---------------------------------------------------------------------------------------------
// Words

const kindKeys: Record<SuspectKind, string> = {
  release: k('suspects:kind.release'),
  tracker_issue: k('suspects:kind.trackerIssue'),
  version_split: k('suspects:kind.versionSplit'),
  other: k('suspects:kind.other'),
};
export const kindText = (kind: SuspectKind): string => t(kindKeys[kind]);

/** The badge of a lead: its kind, and for a mark from outside Kiln "Outside Kiln" (its source is in the title), never the generic "Other change". */
export const suspectKindText = (s: Pick<SuspectApi, 'kind' | 'event'>): string =>
  s.event?.source ? outsideText() : kindText(s.kind);

/** The score as a number with two decimals. Never a percent: it only orders the list. */
export const scoreText = (score: number): string =>
  formatNumber(score, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const classKeys: Record<FileMatchClass, string> = {
  exact: k('suspects:class.exact'),
  long_suffix: k('suspects:class.longSuffix'),
  short_suffix: k('suspects:class.shortSuffix'),
  directory: k('suspects:class.directory'),
  none: k('suspects:class.none'),
};
export const classText = (c: string): string =>
  c in classKeys ? t(classKeys[c as FileMatchClass]) : c;

const str = (v: string | number | undefined): string => (v === undefined ? '' : String(v));
const num = (v: string | number | undefined): number =>
  typeof v === 'number' ? v : Number(v) || 0;

/** The sentence of one reason a suspect ranks where it does. An unknown code (a newer server) is its code, so nothing is lost. */
export function evidenceText(e: EvidenceApi): string {
  const p = e.params;
  switch (e.code) {
    case 'time_same_day':
      return t('suspects:evidence.timeSameDay');
    case 'time_before':
      return t('suspects:evidence.timeBefore', { count: num(p.days) });
    case 'time_inside_move':
      return t('suspects:evidence.timeInsideMove', { count: num(p.days) });
    case 'too_far':
      return t('suspects:evidence.tooFar', { count: num(p.days) });
    case 'version_split':
      return t('suspects:evidence.versionSplit', {
        version: str(p.version),
        against: str(p.against),
      });
    case 'tracker_volume':
      return p.users === undefined
        ? t('suspects:evidence.volumeNoUsers', { events: formatNumber(num(p.events)) })
        : t('suspects:evidence.volume', {
            events: formatNumber(num(p.events)),
            users: formatNumber(num(p.users)),
          });
    case 'file_match':
      return t('suspects:evidence.fileMatch', {
        class: classText(str(p.matchClass)),
        suffix: str(p.suffix),
      });
    case 'no_file_match':
      return t('suspects:evidence.noFileMatch');
    case 'no_file_in_stack':
      return t('suspects:evidence.noFileInStack');
    case 'frames_not_read':
      return t('suspects:evidence.framesNotRead');
    case 'range_not_read':
      return t('suspects:evidence.rangeNotRead');
    case 'first_seen_in_release':
      return t('suspects:evidence.firstSeenInRelease', { release: str(p.release) });
    case 'unhandled_crash':
      return t('suspects:evidence.unhandled');
    case 'new_issues_in_release':
      return t('suspects:evidence.newIssues', { count: num(p.count) });
    case 'same_release':
      return t('suspects:evidence.sameRelease', { version: str(p.version) });
    case 'issue_grew':
    case 'issue_flat':
    case 'issue_shrank':
      return t(growthEvidenceKeys[e.code], {
        release: str(p.release),
        before: perDayText(num(p.before)),
        after: perDayText(num(p.after)),
      });
    case 'issue_growth_unknown':
      return t('suspects:evidence.issueGrowthUnknown', { reason: growthReasonText(str(p.reason)) });
    default:
      return e.code;
  }
}

const growthEvidenceKeys = {
  issue_grew: k('suspects:evidence.issueGrew'),
  issue_flat: k('suspects:evidence.issueFlat'),
  issue_shrank: k('suspects:evidence.issueShrank'),
} as const;

/** Events per day with at most one decimal (a count a day is a rate: 0.3 is a real number). */
export const perDayText = (n: number | null): string =>
  n === null ? '' : formatNumber(n, { minimumFractionDigits: 0, maximumFractionDigits: 1 });

const growthReasonKeys = {
  no_counts: k('suspects:growth.reason.noCounts'),
  no_before: k('suspects:growth.reason.noBefore'),
  no_after: k('suspects:growth.reason.noAfter'),
  too_early: k('suspects:growth.reason.tooEarly'),
  gaps: k('suspects:growth.reason.gaps'),
  no_release: k('suspects:growth.reason.noRelease'),
  not_available: k('suspects:growth.reason.notAvailable'),
} as const;
/** Why there is no answer, in words. An unknown reason (a newer server) is shown as it is. */
export const growthReasonText = (reason: string): string =>
  reason in growthReasonKeys
    ? t(growthReasonKeys[reason as keyof typeof growthReasonKeys])
    : reason;

/** What a reason added to the score, as `+0.20`; a note (0 points) has none. */
export const pointsText = (points: number): string =>
  points > 0
    ? `+${formatNumber(points, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '';

/** The title line of a suspect: what it is, in the words of the page. Issue titles and event titles are the tracker's and a person's text. */
export function suspectTitle(s: SuspectApi): string {
  if (s.kind === 'release' && s.release)
    return t('suspects:title.release', {
      version: s.release.version,
      date: formatDay(s.release.day, true),
    });
  if (s.kind === 'version_split' && s.release) {
    const split = s.evidence.find((e) => e.code === 'version_split');
    return t('suspects:title.versionSplit', {
      version: s.release.version,
      against: split ? str(split.params.against) : '',
    });
  }
  if (s.kind === 'tracker_issue' && s.issue)
    return s.issue.title !== '' ? s.issue.title : (s.issue.shortId ?? s.issue.id);
  if (s.event)
    return t('suspects:title.event', {
      text: s.event.source
        ? customLeadText(s.event.source.name, s.event.title)
        : eventText({
            kind: s.event.kind as Parameters<typeof eventText>[0]['kind'],
            origin: s.event.label ? 'kiln' : 'manual',
            title: s.event.title,
            label: s.event.label,
          }),
      date: formatDay(s.event.day, true),
    });
  return s.id;
}

// ---------------------------------------------------------------------------------------------
// The move

/** The headline of the panel: which vital moved which way, from what to what. A move that is not clear says so. */
export function moveHeadline(
  api: Pick<SuspectsApi, 'vital' | 'kind' | 'unit' | 'estimate' | 'move'>,
): string {
  const s = {
    id: api.vital,
    estimate: api.estimate,
    unit: api.unit,
    kind: api.kind,
  } as LifecycleSeriesApi;
  const vital = metricName(s);
  const m = api.move;
  if (m.before.value === null || m.after.value === null)
    return t('suspects:move.noNumbers', { vital, date: formatDay(m.anchor, true) });
  const args = {
    vital,
    date: formatDay(m.anchor, true),
    before: valueText(s, m.before.value),
    after: valueText(s, m.after.value),
    change: changeText(s, m.before.value, m.after.value, m.change),
  };
  if (m.direction === 'flat') return t('suspects:move.flat', args);
  return m.direction === 'higher'
    ? t('suspects:move.higher', args)
    : t('suspects:move.lower', args);
}

/** Bad or good news in words (the colour is never the only cue); null when neither or no move. */
export function moveTone(api: Pick<SuspectsApi, 'move'>): {
  tone: 'bad' | 'ok' | 'neutral';
  text: string;
} {
  const bad = api.move.bad;
  if (bad === true) return { tone: 'bad', text: t('suspects:move.bad') };
  if (bad === false) return { tone: 'ok', text: t('suspects:move.good') };
  return { tone: 'neutral', text: '' };
}

/** When the move is not clear the panel says why before the list: the leads are still listed, but the move itself may be noise. */
export function moveCaveat(api: Pick<SuspectsApi, 'move'>): string {
  if (api.move.clear) return '';
  if (api.move.verdict === 'too_early') return t('suspects:move.tooEarly');
  if (api.move.verdict === 'not_tested') return t('suspects:move.notTested');
  if (api.move.verdict === 'no_clear_difference') return t('suspects:move.noClearDifference');
  return t('suspects:move.notClear');
}

// ---------------------------------------------------------------------------------------------
// The tracker issue card

export type IssueCard = {
  id: string;
  title: string;
  facts: string;
  frame: string;
  frameNote: string;
  fileMatch: string;
  fileMatchNote: string;
  commits: { sha: string; short: string; subject: string; byline: string; file: string }[];
  commitsNote: string;
  link: string | null;
  growth: GrowthView | null;
};

export type GrowthBar = {
  day: string;
  events: number;
  /** 0 to 1 of the tallest day shown. */
  height: number;
  /** The day is after the release day. */
  after: boolean;
};

/** What the issue card shows about growth after the release: the state in words, the two windows, a note, and the bars. */
export type GrowthView = {
  state: GrowthState;
  tone: 'bad' | 'ok' | 'neutral';
  /** "Grew after the release", "No clear change", "Shrank after the release", "Not enough data". */
  title: string;
  /** "1 a day in the 14 days before · 6 a day in the 14 days after (release 2.8.0, 20 Nov)", or why there is no answer. */
  detail: string;
  /** "Small numbers: a hint." and the like; empty when there is nothing to add. */
  note: string;
  bars: GrowthBar[];
  /** Index of the release day among the bars (the bars include the days around it), or -1. */
  releaseIndex: number;
  /** The text of the chart for a screen reader: the same as `detail`. */
  label: string;
};

export const shortSha = (sha: string): string => sha.slice(0, 7);
export const commitByline = (c: { author: string; at: number | null }): string =>
  c.at === null
    ? c.author
    : t('suspects:commit.byline', { author: c.author, date: formatDateTime(c.at) });

/** The same rule as the drawer's issue: only an http(s) address is a link. */
function safeHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch (_e) {
    return null;
  }
}

const growthTitleKeys: Record<GrowthState, string> = {
  grew: k('suspects:growth.grew'),
  flat: k('suspects:growth.flat'),
  shrank: k('suspects:growth.shrank'),
  not_enough_data: k('suspects:growth.notEnough'),
};
const growthCaveatKeys = {
  small_numbers: k('suspects:growth.caveat.smallNumbers'),
  short_window: k('suspects:growth.caveat.shortWindow'),
} as const;

/** The bars of the days around the release day: every day of the window that was read (a day that was not read has no bar, it is not zero). */
export function growthBars(g: GrowthApi): { bars: GrowthBar[]; releaseIndex: number } {
  if (!g.release || !g.series || g.series.length === 0 || g.days === undefined)
    return { bars: [], releaseIndex: -1 };
  const release = g.release.day;
  const from = g.before ? g.before.from : release;
  const to = g.after ? g.after.to : release;
  const days = g.series.filter((p) => p.day >= from && p.day <= to);
  const top = days.reduce((m, p) => (p.events > m ? p.events : m), 0);
  const bars = days.map((p) => ({
    day: p.day,
    events: p.events,
    height: top > 0 ? p.events / top : 0,
    after: p.day > release,
  }));
  return { bars, releaseIndex: bars.findIndex((b) => b.day === release) };
}

/** The growth line of an issue card, or null when the server did not say (an older server). Never "caused": the issue has more events after the release, and that is a lead. */
export function growthView(g: GrowthApi | undefined): GrowthView | null {
  if (!g) return null;
  const title = t(growthTitleKeys[g.state]);
  const tone: GrowthView['tone'] =
    g.state === 'grew' ? 'bad' : g.state === 'shrank' ? 'ok' : 'neutral';
  if (g.state === 'not_enough_data' || !g.before || !g.after || !g.release) {
    const why = g.reason ? growthReasonText(g.reason) : '';
    return {
      state: g.state,
      tone,
      title,
      detail: why,
      note: '',
      bars: [],
      releaseIndex: -1,
      label: `${title}. ${why}`.trim(),
    };
  }
  const release = t('suspects:growth.release', {
    version: g.release.version,
    date: formatDay(g.release.day, true),
  });
  const detail = t('suspects:growth.windows', {
    before: perDayText(g.before.perDay),
    beforeDays: g.before.dataDays,
    after: perDayText(g.after.perDay),
    afterDays: g.after.dataDays,
    release,
  });
  const note = (g.caveats ?? [])
    .map((c) =>
      c in growthCaveatKeys ? t(growthCaveatKeys[c as keyof typeof growthCaveatKeys]) : '',
    )
    .filter((x) => x !== '')
    .join(' ');
  const { bars, releaseIndex } = growthBars(g);
  return {
    state: g.state,
    tone,
    title,
    detail,
    note,
    bars,
    releaseIndex,
    label: `${title}. ${detail}`,
  };
}

export function issueCard(i: SuspectIssueApi): IssueCard {
  const users =
    i.users === null
      ? t('suspects:issue.usersNone')
      : t('suspects:issue.users', { count: i.users });
  const facts = [
    t('suspects:issue.events', { count: i.events }),
    users,
    i.firstRelease ? t('suspects:issue.firstRelease', { release: i.firstRelease }) : '',
  ]
    .filter((x) => x !== '')
    .join(' · ');
  let frame = '';
  let frameNote = '';
  const f = i.frame;
  if (f === null) frameNote = t('suspects:issue.frameNotRead');
  else if (f.state === 'ok' && f.file) frame = f.line !== null ? `${f.file}:${f.line}` : f.file;
  else if (f.state === 'no_file') frameNote = t('suspects:issue.noFile');
  else frameNote = t('suspects:issue.noEvent');
  let fileMatch = '';
  let fileMatchNote = '';
  const m = i.fileMatch;
  if (m && m.class !== 'none' && m.suffix) {
    fileMatch = t('suspects:issue.fileMatch', { class: classText(m.class), suffix: m.suffix });
    const notes: string[] = [];
    if (m.twin) notes.push(t('suspects:issue.twin'));
    if (m.others > 0) notes.push(t('suspects:issue.others', { count: m.others }));
    fileMatchNote = notes.join(' ');
  } else if (m && m.class === 'none') fileMatchNote = t('suspects:issue.noFileMatch');
  const commitsNote =
    i.commitsState === 'unknown'
      ? t('suspects:issue.commitsUnknown')
      : i.commitsState === 'none_listed'
        ? t('suspects:issue.commitsNoneListed')
        : '';
  return {
    id: i.id,
    title: i.title,
    facts,
    frame,
    frameNote,
    fileMatch,
    fileMatchNote,
    commits: i.commits.map((c) => ({
      sha: c.sha,
      short: shortSha(c.sha),
      subject: c.subject,
      byline: commitByline(c),
      file: c.file,
    })),
    commitsNote,
    link: safeHref(i.permalink),
    growth: growthView(i.growth),
  };
}

// ---------------------------------------------------------------------------------------------
// The commits of the range

export type RangeRow = {
  sha: string;
  short: string;
  subject: string;
  byline: string;
  matched: boolean;
  filesText: string;
};

export function rangeRows(api: Pick<SuspectsApi, 'range'>): RangeRow[] {
  return api.range.commits.map((c) => ({
    sha: c.sha,
    short: shortSha(c.sha),
    subject: c.subject,
    byline: commitByline(c),
    matched: c.matchedIssues.length > 0,
    filesText:
      c.files === null
        ? t('suspects:range.filesUnknown')
        : t('suspects:range.files', { count: c.files }),
  }));
}

/** "23 commits in v2.7.1…v2.8.0", or the reason there is none. */
export function rangeHeadline(api: Pick<SuspectsApi, 'range'>): string {
  const r = api.range;
  if (r.state !== 'ok' || !r.from || !r.to) return '';
  const span = `${r.from.tag}…${r.to.tag}`;
  const count = r.total === null ? r.commits.length : r.total;
  return t('suspects:range.headline', { count, span });
}

export function rangeNotes(api: Pick<SuspectsApi, 'range'>): string[] {
  const r = api.range;
  if (r.state !== 'ok') return [];
  const notes: string[] = [];
  if (r.files !== null) notes.push(t('suspects:range.filesTotal', { count: r.files }));
  if (r.commits.length < (r.total ?? r.commits.length))
    notes.push(
      t('suspects:range.shown', { shown: r.commits.length, total: r.total ?? r.commits.length }),
    );
  if (r.filesTruncated) notes.push(t('suspects:range.filesTruncated'));
  if (r.commitPaths === 'none') notes.push(t('suspects:range.noCommitPaths'));
  else if (r.unlistedCommits > 0)
    notes.push(t('suspects:range.unlisted', { count: r.unlistedCommits }));
  notes.push(r.source === 'clone' ? t('suspects:range.fromClone') : t('suspects:range.fromGithub'));
  return notes;
}

// ---------------------------------------------------------------------------------------------
// What is missing, said honestly

const stateKeys: Record<Exclude<RangeState, 'ok'>, string> = {
  no_repository: k('suspects:state.noRepository'),
  release_not_linked: k('suspects:state.releaseNotLinked'),
  no_previous_release: k('suspects:state.noPreviousRelease'),
  tag_missing: k('suspects:state.tagMissing'),
  no_release: k('suspects:state.noRelease'),
  unreadable: k('suspects:state.unreadable'),
};
export const rangeStateText = (state: RangeState): string =>
  state === 'ok' ? '' : t(stateKeys[state]);

/** Every honest "not shown, and why" of an answer, in the order a person acts on them. */
export function missingLines(api: Pick<SuspectsApi, 'tracker' | 'range' | 'suspects'>): string[] {
  const lines: string[] = [];
  if (api.tracker.state === 'not_connected') lines.push(t('suspects:state.noTracker'));
  else {
    if (api.tracker.framesState === 'not_supported')
      lines.push(t('suspects:state.framesNotSupported'));
    else if (api.tracker.framesState === 'rate_limited')
      lines.push(t('suspects:state.framesRateLimited'));
    else if (api.tracker.framesState === 'error') lines.push(t('suspects:state.framesError'));
    if (api.tracker.issuesExamined === 0) lines.push(t('suspects:state.noIssues'));
    else {
      const counts = api.tracker.dailyCounts;
      if (counts?.state === 'not_available')
        lines.push(t('suspects:state.dailyCountsNotAvailable'));
      else if (counts?.state === 'failed')
        lines.push(t('suspects:state.dailyCountsFailed', { code: counts.lastError ?? '' }));
    }
  }
  if (api.range.state !== 'ok') lines.push(rangeStateText(api.range.state));
  return lines;
}

/** The standing caution under the list. */
export const cautionText = (): string => t('suspects:caution');
export const privacyText = (): string => t('suspects:privacy');
export const scoreNote = (): string => t('suspects:scoreNote');
