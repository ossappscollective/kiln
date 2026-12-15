// The vocabulary and the pure rules of the Lifecycle page (docs/adr/0072-lifecycle.md, docs/api/lifecycle.md): which store vitals it draws, how
// each is made from what is stored, and the two events derived from written reviews. Pure: no I/O. Written for the ES2017 web build.
//
// The rules, in one place:
// - A vital is made from stored daily series only. A day with no number is a gap, never a zero (`SeriesLike` points with a null value are not
//   in `values`).
// - Apple crash numbers come only for days with at least 5 crashing users, so the crash rate is crashes over sessions on the days that have
//   both, and a day without crash numbers is a gap (docs/adr/0052-ratings-health.md).
// - Deletions on Apple are an estimate (opted-in users only, noisy under about 5 a day); the report shape is UNVERIFIED.
// - A review spike needs a baseline: the day must be at least `SPIKE_BASELINE_DAYS` after the oldest stored review, because Kiln cannot tell a
//   quiet day from a day it never read.
// - A rating shift compares two fixed blocks of `SHIFT_DAYS` days and needs `MIN_RATING_SAMPLE` written reviews in each (the 30-sample rule of
//   docs/adr/0052-ratings-health.md); fewer is no event.
// - An event is a marker that something HAPPENED, never that it caused a change.
import { addDays, dateToDay, daysBetween, dayToMs } from './analytics.ts';
import { dayMap, type SeriesLike, type TimelineEvent } from './timeline-events.ts';
import type { DayValues, ImpactKind } from './timeline-impact.ts';

export const lifecycleMetricIds = [
  // The store funnel, in the order a person goes through it. Apple gives every step; Google Play gives no impressions (docs/adr/0084-lifecycle-funnel.md).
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
  // The error tracker's crash vital (docs/adr/0075-error-tracker.md): its own measure, NEVER merged with the store's `crash`. One of the two exists for an app:
  // crash-free users or sessions where the backend has release health, else crash events per day.
  'tracker_crash_free',
  'tracker_crash_events',
] as const;
export type LifecycleMetricId = (typeof lifecycleMetricIds)[number];
export const isLifecycleMetricId = (v: unknown): v is LifecycleMetricId =>
  typeof v === 'string' && (lifecycleMetricIds as readonly string[]).indexOf(v) !== -1;

/** Which way a line moving is bad news; null when neither way is (visits and installs are read next to each other, not as good or bad). */
export type LifecycleWorse = 'up' | 'down' | null;
export type LifecycleUnit = 'count' | 'ratio' | 'rating';

/**
 * What the server says about the data of the page as a whole, as codes: the screens write the sentence. Per series the notes are the codes of
 * `coverageNoteCodes` (analytics.ts) plus `lifecycleNoteCodes`.
 */
export const lifecycleSetupCodes = [
  'analytics_not_connected', // no analytics source has delivered anything for the app
  'analytics_no_data_yet', // a source is connected but holds no day in the range
  'ratings_not_read_yet', // Kiln has no stored rating reading for the app
] as const;
export type LifecycleSetupCode = (typeof lifecycleSetupCodes)[number];

export const lifecycleNoteCodes = [
  'rating_since_first_read', // the rating history starts the day Kiln first read it (Apple keeps none)
  'rating_running_average', // the store's average of all ratings, not of the day's ratings
  'crash_days_withheld', // Apple sends crash numbers only for days with at least 5 crashing users
  'crash_rate_per_session', // Apple: crashes over sessions; Google: share of users (a different measure)
  'tap_rate_views_over_impressions', // Apple: product page views over impressions, both counted by Apple's own reports
  'conversion_first_time_downloads', // Apple: first-time downloads over product page views (redownloads and updates are not in it)
  'conversion_acquisitions', // Google: store listing acquisitions over store listing visitors (Google's own count of both)
  'sessions_opted_in_sample', // Apple: only users who share data with developers, a sample and not a total
  'uninstalls_estimate', // Apple deletions: opted-in users only, noisy under about 5 a day, report shape UNVERIFIED
  'tracker_sdk_only', // the tracker sees only the users and sessions that run the SDK; store numbers see everyone who opted in
  'tracker_events_not_a_rate', // events per day (a count), not a crash-free rate: the backend has no release health
  'tracker_events_counted', // GlitchTip: the events were counted from the events list under a cap, so the oldest days of a long read are left out
  'tracker_all_events', // Bugsink: every event of the project per day, not only crashes (the backend cannot tell them apart in a count)
] as const;
export type LifecycleNoteCode = (typeof lifecycleNoteCodes)[number];

export type LifecycleFamily = 'apple' | 'google';

type Part = { num: string; den?: string; fallback?: string };
type Def = {
  id: LifecycleMetricId;
  /**
   * The store families that have this vital at all. A family outside the list is not a gap of its data: the vital is not asked for, not drawn and not
   * reported as `missing` (Google Play has no impressions, so "impressions: no data" would say something false).
   */
  families: readonly LifecycleFamily[];
  unit: LifecycleUnit;
  worse: LifecycleWorse;
  /** How the numbers are compared around an event, per store family (the same vital can be a rate on one store and a level on the other). */
  kind: Record<LifecycleFamily, ImpactKind>;
  estimate: Record<LifecycleFamily, boolean>;
  parts: Record<LifecycleFamily, Part | null>;
  notes: Record<LifecycleFamily, LifecycleNoteCode[]>;
};

/**
 * The vitals in the order the page draws them. `parts` names the analytics series each is made from; the rating is read from the rating
 * history on Apple (`null`: the server supplies it, see `lifecycleMetricsFrom`) and from the store's running average on Google Play.
 */
const both: readonly LifecycleFamily[] = ['apple', 'google'];
const appleOnly: readonly LifecycleFamily[] = ['apple'];

export const lifecycleMetricDefs: readonly Def[] = [
  {
    id: 'impressions',
    families: appleOnly,
    unit: 'count',
    worse: null,
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'impressions' }, google: null },
    notes: { apple: [], google: [] },
  },
  {
    id: 'visits',
    families: both,
    unit: 'count',
    worse: null,
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'product_page_views' }, google: { num: 'store_listing_visitors' } },
    notes: { apple: [], google: [] },
  },
  {
    // Page views over impressions: how many of the people who saw the app opened its page. A rate, tested as one.
    id: 'tap_rate',
    families: appleOnly,
    unit: 'ratio',
    worse: null,
    kind: { apple: 'ratio', google: 'ratio' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'product_page_views', den: 'impressions' }, google: null },
    notes: { apple: ['tap_rate_views_over_impressions'], google: [] },
  },
  {
    id: 'installs',
    families: both,
    unit: 'count',
    worse: null,
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'downloads_first_time' }, google: { num: 'installs_user' } },
    notes: { apple: [], google: [] },
  },
  {
    // Installs over visits: how many of the people who opened the page got the app. The same ratio Insights draws as conversion.
    id: 'conversion',
    families: both,
    unit: 'ratio',
    worse: null,
    kind: { apple: 'ratio', google: 'ratio' },
    estimate: { apple: false, google: false },
    parts: {
      apple: { num: 'downloads_first_time', den: 'product_page_views' },
      google: { num: 'store_listing_acquisitions', den: 'store_listing_visitors' },
    },
    notes: { apple: ['conversion_first_time_downloads'], google: ['conversion_acquisitions'] },
  },
  {
    id: 'redownloads',
    families: appleOnly,
    unit: 'count',
    worse: null,
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'downloads_redownload' }, google: null },
    notes: { apple: [], google: [] },
  },
  {
    id: 'sessions',
    families: appleOnly,
    unit: 'count',
    worse: null,
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: { num: 'sessions' }, google: null },
    notes: { apple: ['sessions_opted_in_sample'], google: [] },
  },
  {
    id: 'uninstalls',
    families: both,
    unit: 'count',
    worse: 'up',
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: true, google: false },
    parts: { apple: { num: 'deletions' }, google: { num: 'uninstalls_device' } },
    notes: { apple: ['uninstalls_estimate'], google: [] },
  },
  {
    id: 'crash',
    families: both,
    unit: 'ratio',
    worse: 'up',
    // Apple: crashes over sessions, tested as a rate. Google: the store's own rate of users, a level that is not tested.
    kind: { apple: 'ratio', google: 'level' },
    estimate: { apple: false, google: false },
    parts: {
      apple: { num: 'crashes', den: 'sessions' },
      google: { num: 'crash_rate_perceived', fallback: 'crash_rate' },
    },
    notes: {
      apple: ['crash_days_withheld', 'crash_rate_per_session'],
      google: ['crash_rate_per_session'],
    },
  },
  {
    id: 'rating',
    families: both,
    unit: 'rating',
    worse: 'down',
    kind: { apple: 'level', google: 'level' },
    estimate: { apple: false, google: false },
    parts: { apple: null, google: { num: 'rating_average_total' } },
    notes: {
      apple: ['rating_since_first_read', 'rating_running_average'],
      google: ['rating_running_average'],
    },
  },
  // The tracker's vitals are supplied by the server (`lifecycleMetricsFrom` input `tracker`), not read from the store's analytics series.
  {
    id: 'tracker_crash_free',
    families: both,
    unit: 'ratio',
    worse: 'down',
    kind: { apple: 'level', google: 'level' },
    estimate: { apple: false, google: false },
    parts: { apple: null, google: null },
    notes: { apple: ['tracker_sdk_only'], google: ['tracker_sdk_only'] },
  },
  {
    id: 'tracker_crash_events',
    families: both,
    unit: 'count',
    worse: 'up',
    kind: { apple: 'count', google: 'count' },
    estimate: { apple: false, google: false },
    parts: { apple: null, google: null },
    notes: {
      apple: ['tracker_sdk_only', 'tracker_events_not_a_rate'],
      google: ['tracker_sdk_only', 'tracker_events_not_a_rate'],
    },
  },
];

/** The vitals a store family has at all, in page order (Google Play has no impressions, tap rate, redownloads or sessions). */
export const lifecycleDefsFor = (family: LifecycleFamily): readonly Def[] =>
  lifecycleMetricDefs.filter((d) => d.families.indexOf(family) !== -1);

/** The two vitals that come from an error tracker. They are not store series: the server supplies them and they have their own source. */
export const isTrackerMetricId = (id: LifecycleMetricId): boolean =>
  id === 'tracker_crash_free' || id === 'tracker_crash_events';

/** What the server reads from the tracker's stored days, for `lifecycleMetricsFrom`. */
export type LifecycleTrackerInput = {
  /** Crash-free rate (0 to 1) per day: users when the backend gives them, else sessions. */
  crashFree?: { metric: 'crash_free_users' | 'crash_free_sessions'; values: DayValues } | undefined;
  /** Crash events per day, with the notes that say how they were counted. */
  crashEvents?: { values: DayValues; notes: LifecycleNoteCode[] } | undefined;
};

export type LifecycleMetric = {
  id: LifecycleMetricId;
  unit: LifecycleUnit;
  worse: LifecycleWorse;
  /** How the days around an event are compared (`impactOf`). */
  kind: ImpactKind;
  /** Deletions on Apple: shown as an estimate. */
  estimate: boolean;
  /** The analytics series the vital is made from (their source and delay are the vital's); empty for the rating history of Apple. */
  parts: string[];
  /** Days with a value; a day without one is not in the map. */
  values: DayValues;
  /** The denominator of a rate (Apple crashes: sessions). */
  denominators: DayValues | undefined;
  notes: LifecycleNoteCode[];
  days: number;
};

/** The value of a day of a vital: a rate is numerator over denominator, null where either is missing or the denominator is not positive. */
export function lifecycleValue(
  m: Pick<LifecycleMetric, 'values' | 'denominators'>,
  day: string,
): number | null {
  const v = m.values.get(day);
  if (v === undefined) return null;
  if (!m.denominators) return v;
  const d = m.denominators.get(day);
  return d === undefined || d <= 0 ? null : v / d;
}

/**
 * The vitals with at least one day of data for an app of this store family. `series` is a day-granularity overview; `rating` is the rating
 * history of Apple (day to the average of all ratings, thousandths already divided out), which analytics does not hold. A vital with no day
 * is left out: the screen says it has no data (never a zero line). Order: `lifecycleMetricDefs`.
 */
export function lifecycleMetricsFrom(input: {
  family: LifecycleFamily;
  series: ReadonlyArray<SeriesLike>;
  rating?: DayValues | undefined;
  tracker?: LifecycleTrackerInput | undefined;
}): LifecycleMetric[] {
  const byId = new Map<string, SeriesLike>();
  for (const s of input.series) byId.set(s.id, s);
  const out: LifecycleMetric[] = [];
  for (const def of lifecycleDefsFor(input.family)) {
    if (isTrackerMetricId(def.id)) continue;
    const part = def.parts[input.family];
    let values: DayValues;
    let denominators: DayValues | undefined;
    let used: string[] = [];
    if (part === null) {
      values = input.rating ?? new Map<string, number>();
    } else {
      let num = part.num;
      let map = dayMap(byId.get(num));
      if (map.size === 0 && part.fallback) {
        num = part.fallback;
        map = dayMap(byId.get(num));
      }
      values = map;
      used = [num];
      if (part.den) {
        denominators = dayMap(byId.get(part.den));
        used.push(part.den);
        if (denominators.size === 0) continue;
      }
    }
    if (values.size === 0) continue;
    out.push({
      id: def.id,
      unit: def.unit,
      worse: def.worse,
      kind: def.kind[input.family],
      estimate: def.estimate[input.family],
      parts: used,
      values,
      denominators,
      notes: def.notes[input.family],
      days: values.size,
    });
  }
  const free = input.tracker?.crashFree;
  const events = input.tracker?.crashEvents;
  for (const def of lifecycleMetricDefs) {
    if (!isTrackerMetricId(def.id)) continue;
    const given = def.id === 'tracker_crash_free' ? free : events;
    if (!given || given.values.size === 0) continue;
    out.push({
      id: def.id,
      unit: def.unit,
      worse: def.worse,
      kind: def.kind[input.family],
      estimate: false,
      parts: def.id === 'tracker_crash_free' && free ? [free.metric] : ['crash_events'],
      values: given.values,
      denominators: undefined,
      notes: events && def.id === 'tracker_crash_events' ? events.notes : def.notes[input.family],
      days: given.values.size,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Events derived from written reviews

/** A written review as far as these rules read it: its day and stars. The text is never read. */
export type ReviewDay = { day: string; rating: number };

/** A day needs at least this many reviews, and this many times the usual day, to be a spike. */
export const SPIKE_MIN = 5;
export const SPIKE_FACTOR = 3;
/** The usual day is the mean of the days before it; the history must reach this far back. */
export const SPIKE_BASELINE_DAYS = 28;
/** The length of the blocks a rating shift compares. */
export const SHIFT_DAYS = 14;
/** The 30-sample rule of docs/adr/0052-ratings-health.md: fewer written reviews in a block is a low sample, and no event. */
export const MIN_RATING_SAMPLE = 30;
/** The smallest move of the average of written reviews (in stars) that is a shift. */
export const MIN_RATING_SHIFT = 0.3;

const round = (v: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

const event = (
  id: string,
  day: string,
  kind: 'review_spike' | 'rating_shift',
  code: string,
  params: Record<string, string | number>,
): TimelineEvent => ({
  id,
  day,
  kind,
  origin: 'kiln',
  label: { code, params },
  title: null,
  note: null,
  version: null,
  liveDay: null,
  waitsForRelease: false,
});

/**
 * A day with far more written reviews than usual. The usual day is the mean of the `SPIKE_BASELINE_DAYS` days before it (a day with no
 * review counts as zero, which is why the history must be long enough). Days in a row that all qualify are one event on the first of them.
 * `through` is the newest day that is complete (yesterday): a day still running is never a spike. Only days from `from` to `through`.
 * The label is `reviewSpike` with `count` (reviews in the run), `days`, `low` (of those, 1 or 2 stars) and `usual` (reviews per day, one decimal).
 */
export function reviewSpikeEvents(
  reviews: ReadonlyArray<ReviewDay>,
  range: { from: string; through: string },
): TimelineEvent[] {
  if (reviews.length === 0) return [];
  const perDay = new Map<string, { n: number; low: number }>();
  let oldest = reviews[0]?.day ?? '';
  for (const r of reviews) {
    const c = perDay.get(r.day) ?? { n: 0, low: 0 };
    c.n += 1;
    if (r.rating <= 2) c.low += 1;
    perDay.set(r.day, c);
    if (r.day < oldest) oldest = r.day;
  }
  const out: TimelineEvent[] = [];
  let run: { day: string; days: number; count: number; low: number; usual: number } | null = null;
  const close = () => {
    if (!run) return;
    out.push(
      event(`k:reviews:spike:${run.day}`, run.day, 'review_spike', 'reviewSpike', {
        count: run.count,
        days: run.days,
        low: run.low,
        usual: round(run.usual, 1),
      }),
    );
    run = null;
  };
  for (let day = range.from; day <= range.through; day = addDays(day, 1)) {
    const c = perDay.get(day);
    let qualifies = false;
    let usual = 0;
    if (c && c.n >= SPIKE_MIN && daysBetween(oldest, day) >= SPIKE_BASELINE_DAYS) {
      let sum = 0;
      for (let i = 1; i <= SPIKE_BASELINE_DAYS; i += 1) sum += perDay.get(addDays(day, -i))?.n ?? 0;
      usual = sum / SPIKE_BASELINE_DAYS;
      qualifies = c.n >= SPIKE_FACTOR * Math.max(1, usual);
    }
    if (qualifies && c) {
      if (run) {
        run.days += 1;
        run.count += c.n;
        run.low += c.low;
      } else run = { day, days: 1, count: c.n, low: c.low, usual };
    } else close();
  }
  close();
  return out;
}

/** The fixed block (of `SHIFT_DAYS` days, counted from 1970-01-01, so a block never moves with the range) a day belongs to. */
export const shiftBlockOf = (day: string): number =>
  Math.floor(dayToMs(day) / 86_400_000 / SHIFT_DAYS);
const shiftBlockStart = (block: number): string => dateToDay(block * SHIFT_DAYS * 86_400_000);

/**
 * The average of written reviews moved between two blocks of `SHIFT_DAYS` days in a row, both complete (they end on or before `through`),
 * both with at least `MIN_RATING_SAMPLE` reviews, and by at least `MIN_RATING_SHIFT` stars. The event is on the first day of the later block
 * and only when that day is in `from`..`through`. The label is `ratingShift` with `before` and `after` (two decimals) and `count` (reviews
 * in the later block). It says the average of written reviews moved, never why.
 */
export function ratingShiftEvents(
  reviews: ReadonlyArray<ReviewDay>,
  range: { from: string; through: string },
): TimelineEvent[] {
  const blocks = new Map<number, { n: number; sum: number }>();
  for (const r of reviews) {
    const b = shiftBlockOf(r.day);
    const c = blocks.get(b) ?? { n: 0, sum: 0 };
    c.n += 1;
    c.sum += r.rating;
    blocks.set(b, c);
  }
  const out: TimelineEvent[] = [];
  const lastComplete = shiftBlockOf(addDays(range.through, 1)) - 1;
  for (const [b, now] of [...blocks.entries()].sort((x, y) => x[0] - y[0])) {
    if (b > lastComplete) continue;
    const day = shiftBlockStart(b);
    if (day < range.from || day > range.through) continue;
    const before = blocks.get(b - 1);
    if (!before || before.n < MIN_RATING_SAMPLE || now.n < MIN_RATING_SAMPLE) continue;
    const a = before.sum / before.n;
    const z = now.sum / now.n;
    if (Math.abs(z - a) < MIN_RATING_SHIFT) continue;
    out.push(
      event(`k:rating:shift:${day}`, day, 'rating_shift', 'ratingShift', {
        before: round(a, 2),
        after: round(z, 2),
        count: now.n,
      }),
    );
  }
  return out;
}
