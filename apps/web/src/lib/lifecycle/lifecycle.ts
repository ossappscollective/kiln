/**
 * The Lifecycle page (docs/adr/0072-lifecycle.md): the pure view model. The store vitals of an app on one time axis with the events of the
 * timeline over them. `GET .../apps/{appId}/lifecycle` (docs/api/lifecycle.md) gives raw daily series and events; this file turns them into
 * what the screens draw: the 7-day average, the normalised lines of the one-chart mode (standard deviations from the series' own average, or an
 * index of 100 for its first 14 days), the panels of the stacked mode, the end labels, the markers, the tooltip rows, the rows of the impact
 * drawer and the table of the same data. Nothing here reads the network, the clock or the DOM. Written for the ES2017 web build.
 *
 * The rules: a day with no number is a gap (null), never a zero, in every transformation; the real values and the unit are what a tooltip and a
 * table show (the normalised line is only a way to put different units on one axis); a marker means "this happened", the drawer says higher or
 * lower, never that the event caused it; the direction that is bad news (uninstalls and crashes up, rating down) is marked, so a rising line is
 * never read as good by default.
 */

import type {
  CustomColour,
  CustomSeriesApi,
  CustomSourceType,
  TrackerCapabilities,
} from '@kiln/core';
import {
  addDays,
  type ImpactCaveat,
  type ImpactVerdict,
  isTrackerMetricId,
  type LifecycleMetricId,
  type LifecycleWorse,
  type Platform,
  type TimelineEvent,
  type TimelineEventKind,
  timelineEventKinds,
} from '@kiln/core';
import {
  formatDay,
  formatExact,
  formatValue,
  lagText,
  noteText,
  parseRange,
  type RangeChoice,
  sourceLabel,
} from '../analytics/analytics.ts';
import { metricLabel } from '../analytics/view.ts';
import { parseViewPath } from '../app-scope.ts';
import { colourVar, sourceColour, typeIcons } from '../custom-sources/custom-sources.ts';
import { formatNumber } from '../i18n/format.ts';
import { k, t } from '../i18n/t.ts';
import type { IconName } from '../icons.ts';
import { eventText } from '../timeline/timeline.ts';

// ---------------------------------------------------------------------------------------------
// What the API answers, as far as the screens read it

export type LifecycleImpactApi = {
  anchor: string;
  days: number;
  before: { value: number | null; dataDays: number; calendarDays: number };
  after: { value: number | null; dataDays: number; calendarDays: number };
  daysAfter: number;
  daysToFirstRead: number;
  daysToFull: number;
  change: number | null;
  confidence: number | null;
  verdict: ImpactVerdict;
  caveats: ImpactCaveat[];
  others: number;
};

export type LifecycleSeriesApi = {
  id: LifecycleMetricId;
  unit: 'count' | 'ratio' | 'rating';
  kind: 'count' | 'ratio' | 'level';
  worse: LifecycleWorse;
  estimate: boolean;
  source: string | null;
  parts: string[];
  delayDays: number;
  latest: string;
  firstDay: string | null;
  lastDay: string | null;
  days: number;
  gapDays: number;
  notes: string[];
  points: { date: string; value: number | null }[];
};

/** The issue behind a `tracker_issue` marker: ids, counts and dates; the issue title is the event's `title` (untrusted text), the release names are the tracker's own. */
export type LifecycleTrackerIssueApi = {
  issueId: string;
  shortId: string | null;
  level: string;
  status: string;
  events: number;
  /** Null when the backend does not report users: never zero. */
  users: number | null;
  firstSeen: number | null;
  lastSeen: number | null;
  firstRelease: string | null;
  firstReleaseVersion: string | null;
  permalink: string | null;
};

export type LifecycleEventApi = Omit<TimelineEvent, 'dateSource'> & {
  /** Release events: where the day came from: the store's release date, the git tag, the day Kiln first saw it (approximate), or the tracker (a release only it knows). Null for other events. */
  dateSource?: 'store' | 'tag' | 'first_seen' | 'tracker' | null;
  /** True when the day is only the day Kiln first saw the version live (`first_seen`): the release may be older. */
  approximate?: boolean;
  /** Tracker issue markers only. */
  tracker?: LifecycleTrackerIssueApi | null;
  impact: Record<string, LifecycleImpactApi | null>;
};

/** The error tracker of the app on this page (docs/api/error-tracker.md). */
export type LifecycleTrackerApi = {
  state: 'not_connected' | 'waiting' | 'ready' | 'error';
  backend: 'sentry' | 'glitchtip' | 'bugsink' | null;
  /** UNTRUSTED TEXT: the name the tracker gives the project. */
  projectName: string | null;
  environment: string | null;
  crashKind: 'crash_free' | 'crash_events' | 'none' | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  lastSeriesDay: string | null;
  capabilities: TrackerCapabilities | null;
  versionSplit: {
    metric: 'tracker_crash_free' | 'tracker_crash_events';
    versions: { version: string; points: { date: string; value: number | null }[] }[];
  } | null;
  /** The biggest issues of each day of the crash EVENTS line (up to three; what is known of the day, not all of it). `title` is UNTRUSTED TEXT. */
  topIssues?:
    | {
        day: string;
        issues: { issueId: string; shortId: string | null; title: string; events: number }[];
      }[]
    | undefined;
};

export type LifecycleApi = {
  app: { id: string; name: string; platform: Platform; store: 'app_store' | 'google_play' };
  from: string;
  to: string;
  days: number;
  series: LifecycleSeriesApi[];
  /**
   * The numeric lines of the app's outside series sources (docs/adr/0083-custom-series.md), on the same day axis as `series[].points`. NEVER inside `series` (the closed list of
   * vitals Kiln measures): they are drawn next to the vitals and never merged with one (lib/lifecycle/outside-series.ts). Absent from a server that does not have them.
   */
  customSeries?: CustomSeriesApi[] | undefined;
  missing: { id: LifecycleMetricId; reason: 'no_data' | 'source_not_connected' }[];
  setup: string[];
  events: LifecycleEventApi[];
  tracker?: LifecycleTrackerApi | undefined;
};

/** The day of an event as shown: the day it reached the store, and for a release only first seen by Kiln "first seen <date>" (approximate, never a release date). */
export function eventDayText(
  e: Pick<LifecycleEventApi, 'day' | 'liveDay' | 'approximate'>,
  withYear = false,
): string {
  const day = formatDay(e.liveDay ?? e.day, withYear);
  return e.approximate ? t('release-links:date.firstSeen', { date: day }) : day;
}

// ---------------------------------------------------------------------------------------------
// Words and colours of the vitals

/** The vitals in the order the page lists them. */
export const metricOrder: readonly LifecycleMetricId[] = [
  'impressions',
  'visits',
  'tap_rate',
  'installs',
  'conversion',
  'redownloads',
  'sessions',
  'uninstalls',
  'crash',
  'rating',
  'tracker_crash_free',
  'tracker_crash_events',
];

/**
 * The vitals that start switched OFF: the steps that explain the headline numbers rather than being them (the rate between two funnel steps is already
 * the conversion; redownloads and the opted-in sessions are context). Their chips are there, with their names, one press away. A person's choice
 * stays across reads (docs/adr/0084-lifecycle-funnel.md).
 */
export const startsOff: ReadonlySet<LifecycleMetricId> = new Set<LifecycleMetricId>([
  'tap_rate',
  'redownloads',
  'sessions',
]);

/** One colour per measure in both layouts: the categorical palette of the page (`--s1` to `--s10`, styles/theme.css), one solid per vital that can be drawn. */
export const metricColor: Record<LifecycleMetricId, string> = {
  visits: 'var(--s1)',
  crash: 'var(--s2)',
  installs: 'var(--s3)',
  uninstalls: 'var(--s4)',
  rating: 'var(--s5)',
  impressions: 'var(--s6)',
  tap_rate: 'var(--s7)',
  conversion: 'var(--s8)',
  redownloads: 'var(--s9)',
  sessions: 'var(--s10)',
  // The tracker's crash vital is the same hue as the store's crash rate. It is told apart by its dashed line, its own name
  // ("Tracker: ...") and its own source on every label, never by colour alone (docs/adr/0075-error-tracker.md).
  tracker_crash_free: 'var(--s2)',
  tracker_crash_events: 'var(--s2)',
};

/** The tracker's vitals are drawn dashed all along, so they are never mistaken for the store's line of the same hue. */
export const isTrackerMetric = (id: LifecycleMetricId): boolean => isTrackerMetricId(id);

const metricKeys: Record<LifecycleMetricId, string> = {
  impressions: k('lifecycle:metric.impressions'),
  tap_rate: k('lifecycle:metric.tapRate'),
  conversion: k('lifecycle:metric.conversion'),
  redownloads: k('lifecycle:metric.redownloads'),
  sessions: k('lifecycle:metric.sessions'),
  visits: k('lifecycle:metric.visits'),
  installs: k('lifecycle:metric.installs'),
  uninstalls: k('lifecycle:metric.uninstalls'),
  crash: k('lifecycle:metric.crash'),
  rating: k('lifecycle:metric.rating'),
  tracker_crash_free: k('lifecycle:metric.trackerCrashFree'),
  tracker_crash_events: k('lifecycle:metric.trackerCrashEvents'),
};

/** The name of a vital; an estimate says so. */
export const metricName = (s: Pick<LifecycleSeriesApi, 'id' | 'estimate'>): string =>
  s.estimate ? t('lifecycle:metric.estimate', { name: t(metricKeys[s.id]) }) : t(metricKeys[s.id]);

/** The name without the estimate mark (chips and end labels carry it as a separate word). */
export const metricBase = (id: LifecycleMetricId): string => t(metricKeys[id]);

const trackerPartKeys: Record<string, string> = {
  crash_free_users: k('lifecycle:detail.trackerCrashFreeUsers'),
  crash_free_sessions: k('lifecycle:detail.trackerCrashFreeSessions'),
  crash_events: k('lifecycle:detail.trackerCrashEvents'),
};

/** What the vital is made of ("Product page views"), from the analytics series it reads; the rating history of Apple has its own name. */
export function metricDetail(s: Pick<LifecycleSeriesApi, 'parts' | 'source'>): string {
  const part = s.parts[0];
  if (part === undefined) return t('lifecycle:detail.ratingHistory');
  if (s.source === 'error_tracker')
    return t(trackerPartKeys[part] ?? k('lifecycle:detail.trackerOther'));
  return metricLabel(part, part);
}

/** Which way is bad news, as a short mark ("▲ bad"); empty for a vital with no bad direction. The mark is text, so colour never carries it. */
export const worseMark = (worse: LifecycleWorse): string =>
  worse === 'up' ? t('lifecycle:worse.up') : worse === 'down' ? t('lifecycle:worse.down') : '';

const noteKeys: Record<string, string> = {
  rating_since_first_read: k('lifecycle:note.ratingSinceFirstRead'),
  rating_running_average: k('lifecycle:note.ratingRunningAverage'),
  crash_days_withheld: k('lifecycle:note.crashDaysWithheld'),
  crash_rate_per_session: k('lifecycle:note.crashRatePerSession'),
  uninstalls_estimate: k('lifecycle:note.uninstallsEstimate'),
  tap_rate_views_over_impressions: k('lifecycle:note.tapRateViewsOverImpressions'),
  conversion_first_time_downloads: k('lifecycle:note.conversionFirstTimeDownloads'),
  conversion_acquisitions: k('lifecycle:note.conversionAcquisitions'),
  sessions_opted_in_sample: k('lifecycle:note.sessionsOptedInSample'),
  tracker_sdk_only: k('lifecycle:note.trackerSdkOnly'),
  tracker_events_not_a_rate: k('lifecycle:note.trackerEventsNotARate'),
  tracker_events_counted: k('lifecycle:note.trackerEventsCounted'),
  tracker_all_events: k('lifecycle:note.trackerAllEvents'),
};

/** The sentences of a series' note codes: its own codes, else the analytics ones. A code nobody knows is left out, never shown raw. */
export function noteLines(codes: readonly string[]): string[] {
  const out: string[] = [];
  for (const code of codes) {
    // The vital's own sentence about the estimate says what the analytics note says: once is enough.
    if (code === 'apple_deletions_estimate' && codes.indexOf('uninstalls_estimate') >= 0) continue;
    const own = noteKeys[code];
    if (own) out.push(t(own));
    else if (code !== 'recent_days_incomplete' && code !== 'gaps')
      out.push(noteText({ code, message: '' }));
  }
  // Two codes can read as one sentence; each sentence once.
  return out.filter((line, i) => out.indexOf(line) === i);
}

const setupKeys: Record<string, string> = {
  analytics_not_connected: k('lifecycle:setup.analyticsNotConnected'),
  analytics_no_data_yet: k('lifecycle:setup.analyticsNoDataYet'),
  ratings_not_read_yet: k('lifecycle:setup.ratingsNotReadYet'),
};
export function setupLine(code: string): string | null {
  const key = setupKeys[code];
  return key === undefined ? null : t(key);
}

const missingKeys: Record<'no_data' | 'source_not_connected', string> = {
  no_data: k('lifecycle:missing.noData'),
  source_not_connected: k('lifecycle:missing.notConnected'),
};
export const missingLine = (m: LifecycleApi['missing'][number]): string =>
  t(missingKeys[m.reason], { name: metricBase(m.id) });

/** "App Store Connect analytics, up to 5 days behind". */
export const sourceLine = (s: Pick<LifecycleSeriesApi, 'source' | 'delayDays'>): string =>
  s.source === null || s.source === 'rating_history'
    ? t('lifecycle:source.ratingHistory')
    : t('lifecycle:source.line', {
        source: sourceLabel(s.source),
        lag: lagText(s.source, s.delayDays),
      });

// ---------------------------------------------------------------------------------------------
// Series: the 7-day average and the normalisations

export type Values = readonly (number | null)[];

/** A day needs this many days with a number in its trailing week to have an average; fewer is a gap, not a guess. */
export const MIN_AVERAGE_DAYS = 3;

/** The trailing average of `window` days (the day and the six before it) over the days that have a number. */
export function smooth(values: Values, window = 7, minDays = MIN_AVERAGE_DAYS): (number | null)[] {
  return values.map((v, i) => {
    if (v === null) return null;
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - window + 1); j <= i; j += 1) {
      const x = values[j];
      if (x !== null && x !== undefined) {
        sum += x;
        n += 1;
      }
    }
    return n >= minDays ? sum / n : null;
  });
}

const present = (values: Values): number[] => values.filter((v): v is number => v !== null);

export type Scale = 'sigma' | 'index';

/** The mean and the (population) standard deviation of the days with a number, or null with fewer than two. */
export function meanAndSd(values: Values): { mean: number; sd: number } | null {
  const a = present(values);
  if (a.length < 2) return null;
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  const sd = Math.sqrt(a.reduce((x, y) => x + (y - mean) * (y - mean), 0) / a.length);
  return { mean, sd };
}

/** Days of the first fortnight that give the base of an index, and how many of them must have a number. */
export const INDEX_BASE_DAYS = 14;
export const INDEX_BASE_MIN = 5;

/** The mean of the first `INDEX_BASE_DAYS` days of the range that have a number, or null when too few have or the mean is not positive. */
export function indexBase(values: Values): number | null {
  const a = present(values.slice(0, INDEX_BASE_DAYS));
  if (a.length < INDEX_BASE_MIN) return null;
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  return mean > 0 ? mean : null;
}

/**
 * A copy of `values` on a common scale: `sigma` is the distance from the average of `reference` in its own standard deviations (0 is typical;
 * a flat series is 0), `index` is 100 times the value over the base of `reference` (its first 14 days). `reference` is `values` itself
 * unless another series of the same measure sets the scale. A series that cannot be scaled (one day, no base) is all gaps.
 */
export function normalise(
  values: Values,
  scale: Scale,
  reference: Values = values,
): (number | null)[] {
  if (scale === 'sigma') {
    const st = meanAndSd(reference);
    if (!st) return values.map(() => null);
    // A flat series has no spread to measure in (rounding can leave a sliver of one): every day is typical.
    const flat = st.sd <= 1e-9 * Math.max(1, Math.abs(st.mean));
    return values.map((v) => (v === null ? null : flat ? 0 : (v - st.mean) / st.sd));
  }
  const base = indexBase(reference);
  if (base === null) return values.map(() => null);
  return values.map((v) => (v === null ? null : (v / base) * 100));
}

// ---------------------------------------------------------------------------------------------
// Axes

const STEPS = [0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

/** A round step that gives at most seven ticks over `range`. */
export function niceStep(range: number): number {
  for (const s of STEPS) if (range / s <= 7) return s;
  return STEPS[STEPS.length - 1] as number;
}

/** Round ticks inside [lo, hi]. */
export function ticksFor(lo: number, hi: number, step = niceStep(hi - lo)): number[] {
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 && out.length < 12; v += step)
    out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

export type Domain = { lo: number; hi: number; ticks: number[] };

export function domainOf(all: Values, include: number[], padShare = 0.06): Domain {
  const a = present(all).concat(include);
  let lo = Math.min(...a);
  let hi = Math.max(...a);
  if (!(hi > lo)) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * padShare;
  lo -= pad;
  hi += pad;
  return { lo, hi, ticks: ticksFor(lo, hi) };
}

export type Line = {
  id: LifecycleMetricId;
  color: string;
  /** What is drawn: normalised in the one-chart layout, the real numbers in a stacked panel. */
  values: (number | null)[];
  /** The real numbers of the days, for the tooltip and the table. */
  real: (number | null)[];
  /** Index of the first day the store may still change (after the vital's `latest`), or null when every day is final. */
  provisionalFrom: number | null;
  /** The error tracker's vital: drawn dashed along its whole length. */
  tracker: boolean;
};

/** Index of the first day after the newest final day of a vital, or null: the end of the line the store may still move. */
export function provisionalFrom(
  s: Pick<LifecycleSeriesApi, 'latest'>,
  dates: readonly string[],
): number | null {
  const i = dates.findIndex((d) => d > s.latest);
  return i < 0 ? null : i;
}

export type OneChart = {
  dates: string[];
  lines: Line[];
  domain: Domain;
  /** The value of the line that means "typical" (0 sigma, index 100). */
  baseline: number;
  scale: Scale;
};

export const datesOf = (api: Pick<LifecycleApi, 'series'>): string[] =>
  api.series[0]?.points.map((p) => p.date) ?? [];

const realOf = (s: LifecycleSeriesApi): (number | null)[] => s.points.map((p) => p.value);

/**
 * The one-chart layout: every shown vital on one axis, normalised. A vital with no number on any day of the range is not a line (the
 * page says so in its notes); the chart never draws a zero in its place.
 */
export function oneChart(
  api: Pick<LifecycleApi, 'series'>,
  options: {
    shown: ReadonlySet<LifecycleMetricId>;
    scale: Scale;
    average: boolean;
    /** Lines of outside series already on this scale (lib/lifecycle/outside-series.ts): they share the axis, so the domain holds their days too. */
    outside?: readonly Values[] | undefined;
  },
): OneChart {
  const lines: Line[] = [];
  for (const s of api.series) {
    if (!options.shown.has(s.id)) continue;
    const real = realOf(s);
    if (present(real).length === 0) continue;
    const drawn = options.average ? smooth(real) : real;
    lines.push({
      id: s.id,
      color: metricColor[s.id],
      values: normalise(drawn, options.scale),
      real,
      provisionalFrom: provisionalFrom(s, datesOf(api)),
      tracker: isTrackerMetricId(s.id),
    });
  }
  const baseline = options.scale === 'sigma' ? 0 : 100;
  const include = options.scale === 'sigma' ? [-1, 1] : [90, 110];
  const all: (number | null)[] = [];
  for (const l of lines) for (const v of l.values) all.push(v);
  for (const values of options.outside ?? []) for (const v of values) all.push(v);
  return {
    dates: datesOf(api),
    lines,
    domain: domainOf(all, include),
    baseline,
    scale: options.scale,
  };
}

/** One line of the split of the tracker's vital by store version: its real values, drawn in the vital's panel, told apart by dash pattern and a label, not by a hue. */
export type SplitLine = { version: string; values: (number | null)[] };
export type Panel = Line & { domain: Domain; split: SplitLine[] };

/** The dash patterns of the version split, in order of the version's rank: the palette keeps its five hues, so the lines differ by pattern and by label. */
export const SPLIT_DASHES: readonly string[] = ['2 3', '8 3 2 3', '1 4', '10 4'];

/** The y domain of a stacked panel over its values: a count starts at or near zero (`zeroBased`), a rating, a rate or an outside number follows its data. */
export function panelDomain(a: readonly number[], zeroBased: boolean): Domain {
  let lo = Math.min(...a);
  let hi = Math.max(...a);
  const pad = (hi - lo) * 0.12 || Math.max(Math.abs(hi) * 0.05, 1e-6);
  lo = zeroBased ? Math.max(0, lo - pad * 2) : lo - pad;
  hi += pad;
  return { lo, hi, ticks: ticksFor(lo, hi, niceStep((hi - lo) * 1.2)) };
}

/** The stacked layout: one panel per vital with its own y axis in real units. Counts start at or near zero; a rating or a rate follows its data. */
export function stackedPanels(
  api: Pick<LifecycleApi, 'series'>,
  options: {
    shown?: ReadonlySet<LifecycleMetricId> | undefined;
    /** The split of the tracker's vital by version (stacked layout only), when the person asked for it. */
    split?: NonNullable<LifecycleTrackerApi['versionSplit']> | null | undefined;
  } = {},
): Panel[] {
  const dates = datesOf(api);
  const out: Panel[] = [];
  for (const s of api.series) {
    if (options.shown && !options.shown.has(s.id)) continue;
    const real = realOf(s);
    const a = present(real);
    if (a.length === 0) continue;
    const split: SplitLine[] =
      options.split && options.split.metric === s.id
        ? options.split.versions.map((v) => ({
            version: v.version,
            values: v.points.map((p) => p.value),
          }))
        : [];
    // The domain holds the split too, so a version that does worse than the total is not drawn outside the panel.
    for (const line of split) for (const v of present(line.values)) a.push(v);
    out.push({
      id: s.id,
      color: metricColor[s.id],
      values: real,
      real,
      domain: panelDomain(a, s.unit === 'count'),
      provisionalFrom: provisionalFrom(s, dates),
      tracker: isTrackerMetricId(s.id),
      split,
    });
  }
  return out;
}

/** The text of an axis tick: a sigma or an index in the one-chart layout, a real value in a panel. */
export function tickText(
  scale: Scale | 'real',
  unit: LifecycleSeriesApi['unit'],
  v: number,
): string {
  if (scale === 'sigma')
    return `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatNumber(Math.abs(v), { maximumFractionDigits: 1 })}σ`;
  if (scale === 'index') return formatNumber(Math.round(v));
  return formatValue(unit, v);
}

/**
 * Where the labels at the line ends go: each at its line's last value, pushed apart so none overlaps (at least `gap` between neighbours),
 * and kept inside [top, bottom]. `ends` are the y of each label in the order given; the result is in the same order.
 */
export function spreadLabels(
  ends: readonly number[],
  gap: number,
  top: number,
  bottom: number,
): number[] {
  const order = ends.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y || a.i - b.i);
  for (let q = 0; q < order.length; q += 1) {
    const item = order[q] as { y: number; i: number };
    item.y = Math.max(item.y, q === 0 ? top : (order[q - 1] as { y: number }).y + gap);
  }
  // Pushing down may have run past the bottom: pull the last ones back up.
  for (let q = order.length - 1; q >= 0; q -= 1) {
    const item = order[q] as { y: number; i: number };
    const limit = q === order.length - 1 ? bottom : (order[q + 1] as { y: number }).y - gap;
    item.y = Math.min(item.y, limit);
  }
  const out: number[] = ends.map(() => 0);
  for (const item of order) out[item.i] = item.y;
  return out;
}

/**
 * The row of the lane each marker sits on: the first row where the marker before it is at least `gap` pixels away, else the row whose last
 * marker is furthest away. `xs` are the pixel positions, left to right. Markers that would overlap are stacked instead of hiding each other.
 */
export function assignRows(xs: readonly number[], gap: number, rows: number): number[] {
  const last: number[] = [];
  for (let r = 0; r < rows; r += 1) last.push(Number.NEGATIVE_INFINITY);
  return xs.map((x) => {
    let row = last.findIndex((l) => x - l >= gap);
    if (row < 0) row = last.indexOf(Math.min(...last));
    last[row] = x;
    return row;
  });
}

/** The index of the last day with a value in `values`, or -1. */
export function lastIndex(values: Values): number {
  for (let i = values.length - 1; i >= 0; i -= 1) if (values[i] !== null) return i;
  return -1;
}

// ---------------------------------------------------------------------------------------------
// Events

export type Marker = {
  /** Position in the dates of the chart. */
  i: number;
  /** The events at that position, most important kind first; the first is the one a click selects. */
  events: LifecycleEventApi[];
};

const kindRank = (kind: TimelineEventKind): number =>
  (timelineEventKinds as readonly string[]).indexOf(kind);

/** The day an event is drawn at: the day it reached the store when that is known and in range, else the day it was made. */
export function eventDay(
  e: Pick<LifecycleEventApi, 'day' | 'liveDay'>,
  dates: readonly string[],
): string | null {
  if (e.liveDay !== null && dates.indexOf(e.liveDay) >= 0) return e.liveDay;
  return dates.indexOf(e.day) >= 0 ? e.day : null;
}

/**
 * The markers of the lane: events of the kinds that are on, one marker per day (a busy day is one marker that stands for several),
 * left to right. An event outside the dates is not drawn.
 */
export function markersFor(
  events: readonly LifecycleEventApi[],
  dates: readonly string[],
  kinds: ReadonlySet<TimelineEventKind> | null,
): Marker[] {
  const byIndex = new Map<number, LifecycleEventApi[]>();
  for (const e of events) {
    if (kinds && !kinds.has(e.kind)) continue;
    const day = eventDay(e, dates);
    if (day === null) continue;
    const i = dates.indexOf(day);
    const list = byIndex.get(i);
    if (list) list.push(e);
    else byIndex.set(i, [e]);
  }
  const out: Marker[] = [];
  byIndex.forEach((list, i) =>
    out.push({
      i,
      events: list
        .slice()
        .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || (a.id < b.id ? -1 : 1)),
    }),
  );
  return out.sort((a, b) => a.i - b.i);
}

/** The kinds that occur, in the fixed order, each with how many events. Marks from outside Kiln are not a kind of the legend: each source has its own lane and its own chip (`sourceLegend`). */
export function kindCounts(
  events: readonly Pick<LifecycleEventApi, 'kind'>[],
): { kind: TimelineEventKind; count: number }[] {
  const counts = new Map<TimelineEventKind, number>();
  for (const e of events)
    if (e.kind !== 'custom') counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  return timelineEventKinds
    .filter((kind) => counts.has(kind))
    .map((kind) => ({ kind, count: counts.get(kind) ?? 0 }));
}

// Outside sources (docs/adr/0078-custom-sources.md): one lane and one legend chip per source, never mixed into Kiln's own lane or the legend of kinds.

/** Is the event a mark from outside Kiln (a custom source's day)? */
export const isCustomEvent = (e: Pick<LifecycleEventApi, 'kind'>): boolean => e.kind === 'custom';

/** Is an event shown: a Kiln event by its kind, an outside event by its source's chip. */
export function eventOn(
  e: Pick<LifecycleEventApi, 'kind' | 'custom'>,
  kinds: ReadonlySet<TimelineEventKind> | null,
  sourcesOff: ReadonlySet<string>,
): boolean {
  if (e.kind === 'custom') return !(e.custom && sourcesOff.has(e.custom.sourceId));
  return kinds === null || kinds.has(e.kind);
}

/** One outside source of the page: its lane, its legend chip and what is drawn for it. */
export type SourceLegendItem = {
  id: string;
  /** UNTRUSTED TEXT: the source's name (the chip). */
  name: string;
  /** UNTRUSTED TEXT: the lane's caption (the source's lane label, else its name). */
  caption: string;
  type: CustomSourceType;
  colour: CustomColour;
  /** The CSS colour of the colour token (`var(--src1)`). */
  css: string;
  icon: IconName;
  /** Marks of the source in the days shown. */
  count: number;
};

/**
 * The sources that have marks in the days shown, in the order of the app's list (oldest source first; `order` is the ids of that list, null when it could not be read: the
 * ids sort instead), each with its colour. A source without a colour of its own takes one by its place in that order, so a colour does not move when another source is added
 * or switched off. The count is marks, not days.
 */
export function sourceLegend(
  events: readonly Pick<LifecycleEventApi, 'kind' | 'custom'>[],
  order: readonly string[] | null,
): SourceLegendItem[] {
  const found = new Map<string, NonNullable<LifecycleEventApi['custom']>>();
  const marks = new Map<string, number>();
  for (const e of events) {
    const c = e.custom;
    if (e.kind !== 'custom' || !c) continue;
    if (!found.has(c.sourceId)) found.set(c.sourceId, c);
    marks.set(c.sourceId, (marks.get(c.sourceId) ?? 0) + c.count);
  }
  const known = (order ?? []).slice();
  const rest = [...found.keys()].filter((id) => known.indexOf(id) < 0).sort();
  const ids = known.concat(rest);
  const out: SourceLegendItem[] = [];
  ids.forEach((id, place) => {
    const c = found.get(id);
    if (!c) return;
    const colour = sourceColour(c.colour, place);
    out.push({
      id,
      name: c.sourceName,
      caption: c.lane,
      type: c.sourceType,
      colour,
      css: colourVar(colour),
      icon: typeIcons[c.sourceType],
      count: marks.get(id) ?? 0,
    });
  });
  return out;
}

export type SourceLane = SourceLegendItem & { markers: Marker[] };

/** The lanes to draw: one per source that is on, its markers one per day (a busy day is one marker). A source with nothing in the days shown has no lane. */
export function sourceLanes(
  events: readonly LifecycleEventApi[],
  dates: readonly string[],
  legend: readonly SourceLegendItem[],
  off: ReadonlySet<string>,
): SourceLane[] {
  const lanes: SourceLane[] = [];
  for (const item of legend) {
    if (off.has(item.id)) continue;
    const own = events.filter((e) => e.kind === 'custom' && e.custom?.sourceId === item.id);
    const markers = markersFor(own, dates, null);
    if (markers.length > 0) lanes.push({ ...item, markers });
  }
  return lanes;
}

/** The sentence of an event in a list or a tooltip: an outside event names its source, any other is its own text. */
export function eventLine(
  e: Pick<LifecycleEventApi, 'kind' | 'origin' | 'title' | 'label' | 'custom'>,
): string {
  const text = eventText(e);
  return e.kind === 'custom' && e.custom && e.title
    ? t('lifecycle:tooltip.outside', { source: e.custom.sourceName, text })
    : text;
}

/** The most events one day's tooltip lists (Kiln's own, then each outside source's); the rest is a count. */
export const TOOLTIP_EVENTS = 5;

/** The most events the drawer lists under "same weeks"; the rest is a count. */
export const SAME_WEEKS_MAX = 8;

/** The other events within `days` days of an event (either side), nearest first: the weeks it shares. Only the kinds that are on, when given. */
export function sameWeeks(
  events: readonly LifecycleEventApi[],
  selected: Pick<LifecycleEventApi, 'id' | 'day' | 'liveDay'>,
  days: number,
  kinds: ReadonlySet<TimelineEventKind> | null = null,
  sourcesOff: ReadonlySet<string> = new Set(),
): LifecycleEventApi[] {
  const anchor = selected.liveDay ?? selected.day;
  const near = (e: LifecycleEventApi) => {
    const d = e.liveDay ?? e.day;
    return Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse(`${anchor}T00:00:00Z`)) / 86_400_000;
  };
  return events
    .filter((e) => e.id !== selected.id && near(e) <= days && eventOn(e, kinds, sourcesOff))
    .sort((a, b) => near(a) - near(b) || (a.id < b.id ? -1 : 1));
}

/** The index of the day to move to with the arrow keys; clamps to the range. */
export const stepDay = (current: number | null, delta: number, count: number): number =>
  Math.max(0, Math.min(count - 1, (current === null ? count - 1 : current) + delta));

// ---------------------------------------------------------------------------------------------
// The impact drawer

export type Tone = 'bad' | 'ok' | 'neutral';

/**
 * Whether a verdict is bad news: higher where up is bad, lower where down is bad. A verdict that says nothing clear, or a vital with no bad
 * direction, is neutral. The words stay "higher" and "lower": the tone is a second cue, never the only one.
 */
export function verdictTone(verdict: ImpactVerdict, worse: LifecycleWorse): Tone {
  if (worse === null) return 'neutral';
  if (verdict === 'higher') return worse === 'up' ? 'bad' : 'ok';
  if (verdict === 'lower') return worse === 'down' ? 'bad' : 'ok';
  return 'neutral';
}

const verdictKeys: Record<ImpactVerdict, string> = {
  higher: k('lifecycle:verdict.higher'),
  lower: k('lifecycle:verdict.lower'),
  no_clear_difference: k('lifecycle:verdict.noClearDifference'),
  too_early: k('lifecycle:verdict.tooEarly'),
  not_tested: k('lifecycle:verdict.notTested'),
  not_live: k('lifecycle:verdict.notLive'),
  no_data: k('lifecycle:verdict.noData'),
};
export const verdictText = (v: ImpactVerdict): string => t(verdictKeys[v]);

const toneKeys: Record<'bad' | 'ok', string> = {
  bad: k('lifecycle:tone.bad'),
  ok: k('lifecycle:tone.ok'),
};

const caveatKeys: Record<ImpactCaveat, string> = {
  short_window: k('lifecycle:caveat.shortWindow'),
  gaps: k('lifecycle:caveat.gaps'),
  small_numbers: k('lifecycle:caveat.smallNumbers'),
  not_tested: k('lifecycle:caveat.notTested'),
  approximate_test: k('lifecycle:caveat.approximateTest'),
  other_events: k('lifecycle:caveat.otherEvents'),
};
export const caveatText = (c: ImpactCaveat): string => t(caveatKeys[c]);

/** A real value in the unit of its series; counts are a per day average, so they say so. */
export function valueText(s: Pick<LifecycleSeriesApi, 'unit' | 'kind'>, v: number | null): string {
  if (v === null) return t('lifecycle:value.none');
  if (s.unit === 'count') return t('lifecycle:value.perDay', { value: formatValue('count', v) });
  return formatExact(s.unit, v);
}

/** How far a number moved: a count by its share, a rate in percentage points, a rating in stars; sign always written. */
export function changeText(
  s: Pick<LifecycleSeriesApi, 'unit'>,
  before: number | null,
  after: number | null,
  relative: number | null,
): string {
  if (before === null || after === null) return t('lifecycle:value.none');
  const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '');
  if (s.unit === 'count') {
    if (relative === null) return t('lifecycle:value.none');
    return `${sign(relative)}${formatNumber(Math.abs(relative) * 100, { maximumFractionDigits: 1 })}%`;
  }
  if (s.unit === 'ratio') {
    const d = (after - before) * 100;
    return t('lifecycle:value.points', {
      value: `${sign(d)}${formatNumber(Math.abs(d), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    });
  }
  const d = after - before;
  return t('lifecycle:value.stars', {
    value: `${sign(d)}${formatNumber(Math.abs(d), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
  });
}

export type ImpactRow = {
  id: LifecycleMetricId;
  name: string;
  before: string;
  after: string;
  change: string;
  verdict: ImpactVerdict;
  verdictLabel: string;
  tone: Tone;
  /** "Higher: bad news" read aloud: the verdict and its direction, so the tone is not colour alone. */
  spoken: string;
  caveats: ImpactCaveat[];
  daysAfter: number;
  daysToFirstRead: number;
};

/** One row per vital that has an impact for the selected event, in the order of the page. A vital with no impact (not live yet) is "not live". */
export function impactRows(
  event: Pick<LifecycleEventApi, 'impact'>,
  series: readonly LifecycleSeriesApi[],
): ImpactRow[] {
  const rows: ImpactRow[] = [];
  for (const s of series) {
    if (!(s.id in event.impact)) continue;
    const im = event.impact[s.id] ?? null;
    const verdict: ImpactVerdict = im === null ? 'not_live' : im.verdict;
    const tone = verdictTone(verdict, s.worse);
    const label = verdictText(verdict);
    rows.push({
      id: s.id,
      name: metricName(s),
      before: im ? valueText(s, im.before.value) : '–',
      after: im ? valueText(s, im.after.value) : '–',
      change: im ? changeText(s, im.before.value, im.after.value, im.change) : '–',
      verdict,
      verdictLabel: label,
      tone,
      spoken:
        tone === 'neutral'
          ? label
          : t('lifecycle:verdict.spokenTone', { verdict: label, tone: t(toneKeys[tone]) }),
      caveats: im ? im.caveats : [],
      daysAfter: im ? im.daysAfter : 0,
      daysToFirstRead: im ? im.daysToFirstRead : 0,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Tooltip and table: the real values

export type TooltipRow = {
  id: LifecycleMetricId;
  color: string;
  name: string;
  value: string;
  /** Source and how late it can be. */
  source: string;
  /** The day is newer than the store has finished (it may still change). */
  provisional: boolean;
};

/** The real value of every shown vital on day `i`, with its unit, source and lag. A day with no number says so; it is never "0". */
export function tooltipRows(
  api: Pick<LifecycleApi, 'series'>,
  i: number,
  shown: ReadonlySet<LifecycleMetricId>,
): TooltipRow[] {
  const rows: TooltipRow[] = [];
  for (const s of api.series) {
    if (!shown.has(s.id)) continue;
    const p = s.points[i];
    if (!p) continue;
    rows.push({
      id: s.id,
      color: metricColor[s.id],
      name: metricName(s),
      value:
        p.value === null
          ? t('lifecycle:value.none')
          : s.unit === 'count'
            ? formatExact('count', p.value)
            : formatExact(s.unit, p.value),
      source: sourceLine(s),
      provisional: p.date > s.latest,
    });
  }
  return rows;
}

export type TooltipIssue = { id: string; title: string; events: string };

/**
 * The biggest issues behind the crash events line on one day, for the tooltip: only while that line is shown, only for a day the sync counted
 * issues for. They are what is KNOWN of the day (the biggest new issues the tracker counted per day), so the tooltip says "Biggest issues".
 */
export function tooltipIssues(
  api: Pick<LifecycleApi, 'tracker'>,
  day: string,
  shown: ReadonlySet<LifecycleMetricId>,
): TooltipIssue[] {
  if (!shown.has('tracker_crash_events')) return [];
  const found = (api.tracker?.topIssues ?? []).find((d) => d.day === day);
  return (found?.issues ?? []).map((i) => ({
    id: i.issueId,
    title: i.title.trim() === '' ? (i.shortId ?? i.issueId) : i.title,
    events: t('lifecycle:tooltip.issueEvents', { count: i.events }),
  }));
}

export type TableData = { headers: string[]; rows: { day: string; cells: string[] }[] };

/** The data table of the same series (the accessible twin of the chart): a row per day, the exact values, "no number" where there is none. */
export function tableData(
  api: Pick<LifecycleApi, 'series'>,
  shown: ReadonlySet<LifecycleMetricId>,
): TableData {
  const list = api.series.filter((s) => shown.has(s.id));
  const dates = datesOf(api);
  return {
    headers: list.map(metricName),
    rows: dates
      .map((day, i) => ({
        day,
        cells: list.map((s) => {
          const v = s.points[i]?.value ?? null;
          return v === null ? t('lifecycle:value.none') : formatExact(s.unit, v);
        }),
      }))
      .reverse(),
  };
}

/** A one-line reading of a series for a screen reader: how many days, the newest value, the source. */
export function seriesSummary(s: LifecycleSeriesApi): string {
  const last = lastIndex(s.points.map((p) => p.value));
  const value = last < 0 ? null : (s.points[last]?.value ?? null);
  return t('lifecycle:series.summary', {
    name: metricName(s),
    days: s.days,
    value: value === null ? t('lifecycle:value.none') : formatExact(s.unit, value),
  });
}

// ---------------------------------------------------------------------------------------------
// States

export type PageState = 'ready' | 'partial' | 'empty';

/** `empty`: nothing to draw (no vital has a day, no event); `partial`: some vitals have no data; `ready`: every vital has data. */
export function pageState(api: Pick<LifecycleApi, 'series' | 'missing' | 'events'>): PageState {
  if (api.series.length === 0) return 'empty';
  return api.missing.length > 0 ? 'partial' : 'ready';
}

/** Vitals whose newest days are still being completed by the store: the page says the end of the lines may move. */
export const laggingSeries = (api: Pick<LifecycleApi, 'series' | 'to'>): LifecycleSeriesApi[] =>
  api.series.filter((s) => s.delayDays > 0 && s.latest < api.to);

// ---------------------------------------------------------------------------------------------
// The address: range, window, layout, scale

export const WINDOWS = [7, 14, 28] as const;
export type Window = (typeof WINDOWS)[number];
export type Layout = 'one' | 'stacked';

export type LifecycleParams = { window: Window; layout: Layout; scale: Scale };
export const DEFAULT_PARAMS: LifecycleParams = { window: 14, layout: 'one', scale: 'sigma' };

/** The range of the page: the address's range, or the last 90 days when it names none (a lifecycle needs more than a month). */
export function lifecycleRange(hash: string): RangeChoice {
  const { query } = parseViewPath(hash);
  if (!query.has('range') && !query.has('from') && !query.has('to'))
    return { kind: 'preset', days: 90 };
  return parseRange(hash);
}

const setQuery = (hash: string, change: (p: URLSearchParams) => void): string => {
  const at = hash.indexOf('?');
  const path = at < 0 ? hash : hash.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : hash.slice(at + 1));
  change(params);
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
};

/** The same address with another range; the 90 days of the page's default leave the address clean, every other range is written. */
export function withLifecycleRange(hash: string, choice: RangeChoice): string {
  return setQuery(hash, (p) => {
    p.delete('range');
    p.delete('from');
    p.delete('to');
    if (choice.kind === 'custom') {
      p.set('from', choice.from);
      p.set('to', choice.to);
    } else if (choice.days !== 90) p.set('range', String(choice.days));
  });
}

export function parseParams(hash: string): LifecycleParams {
  const { query } = parseViewPath(hash);
  const w = Number(query.get('window'));
  return {
    window: (WINDOWS as readonly number[]).indexOf(w) >= 0 ? (w as Window) : DEFAULT_PARAMS.window,
    layout: query.get('layout') === 'stacked' ? 'stacked' : 'one',
    scale: query.get('scale') === 'index' ? 'index' : 'sigma',
  };
}

/** The same address with other page settings; a default is not written. */
export function withParams(hash: string, next: Partial<LifecycleParams>): string {
  const merged = { ...parseParams(hash), ...next };
  return setQuery(hash, (p) => {
    if (merged.window === DEFAULT_PARAMS.window) p.delete('window');
    else p.set('window', String(merged.window));
    if (merged.layout === DEFAULT_PARAMS.layout) p.delete('layout');
    else p.set('layout', merged.layout);
    if (merged.scale === DEFAULT_PARAMS.scale) p.delete('scale');
    else p.set('scale', merged.scale);
  });
}

/** The API reads at most 400 days including the impact window (at most 28): a longer range is cut to its newest days. */
export const MAX_RANGE_DAYS = 372;
export function fitRange(from: string, to: string): { from: string; to: string; cut: boolean } {
  const days =
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return days > MAX_RANGE_DAYS
    ? { from: addDays(to, -(MAX_RANGE_DAYS - 1)), to, cut: true }
    : { from, to, cut: false };
}
