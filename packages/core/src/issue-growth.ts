// Did a tracker issue grow after a release (docs/adr/0079-tracker-daily-counts.md)? The events per day of one issue, the days before the release day against the days
// after it. Pure: no I/O. Written for the ES2017 web build: no flatMap or fromEntries.
//
// The rules, in one place (they follow timeline-impact.ts, the before and after of an event):
// - The release day (the anchor) is left out: it is half old and half new. The before window is the `days` days before it, the after window the `days` days after it,
//   never past `latest`, the newest day that is read. A window still filling is compared on what it has.
// - An issue cannot have events before it was first seen: when its first seen day falls inside the before window, with at least `MIN_EXISTING_DAYS` days of the window
//   behind it, the before window starts that day (the days before it are not "quiet", the issue did not exist). An issue that appeared less than that before the release,
//   or after it, is read against the whole before window, where it had none.
// - A day with no stored count is a gap, not a zero. A day the tracker was read for and had no event is a stored zero. A window needs 80% of its days read, or the
//   answer is `not_enough_data` (reason `gaps`).
// - No answer on fewer than a week of days after the release (`too_early`), the same bar as an event's impact.
// - The two windows are compared as counts, by a Poisson approximation of the difference (the after total against the before rate scaled to the same number of days).
//   The bar is 90% confidence once the after window is full and 99% while it is filling, and the change must be at least 2%. An issue with no event before the
//   release has no relative change to compare; it grew when the Poisson bar says the events after are more than chance.
// - The words are "grew", "shrank", "flat", never "caused": an issue that has more events after a release can be an issue that was found later, a release that
//   went out to more people, or a season. It is a lead and not a verdict.
import { addDays, daysBetween } from './analytics.ts';
import {
  confidenceBar,
  countConfidence,
  type DayValues,
  MIN_CHANGE,
  MIN_COVERAGE,
  MIN_DAYS_AFTER,
  relativeChange,
  SMALL_NUMBERS,
  windowStats,
} from './timeline-impact.ts';

export const GROWTH_STATES = ['grew', 'flat', 'shrank', 'not_enough_data'] as const;
export type GrowthState = (typeof GROWTH_STATES)[number];

/** Why there is no answer: no count stored for the issue, nothing before the release, nothing after it, under a week after it, or too many unread days. */
export const GROWTH_REASONS = ['no_counts', 'no_before', 'no_after', 'too_early', 'gaps'] as const;
export type GrowthReason = (typeof GROWTH_REASONS)[number];

/** The reasons a suspect says "unknown": the ones above, and two that come before any window is read: no release for the move, or a tracker that gives no daily counts. */
export const GROWTH_UNKNOWN_REASONS = [...GROWTH_REASONS, 'no_release', 'not_available'] as const;
export type GrowthUnknownReason = (typeof GROWTH_UNKNOWN_REASONS)[number];

export type GrowthCaveat = 'short_window' | 'gaps' | 'small_numbers' | 'approximate_test';

export type GrowthWindow = {
  from: string;
  to: string;
  /** Days in the window. */
  calendarDays: number;
  /** Days with a stored count. */
  dataDays: number;
  /** Events over the days with a count. */
  sum: number;
  /** Events per day with a count; null without data. */
  perDay: number | null;
};

export type IssueGrowth = {
  state: GrowthState;
  /** Set only when `state` is `not_enough_data`. */
  reason: GrowthReason | null;
  anchor: string;
  days: number;
  before: GrowthWindow;
  after: GrowthWindow;
  /** Whole days from the day after the anchor to `latest` (at most `days`). */
  daysAfter: number;
  /** Relative change of the after rate against the before rate, or null (no events before, or no answer). */
  change: number | null;
  /** Two-sided confidence that the two windows differ, or null. */
  confidence: number | null;
  caveats: GrowthCaveat[];
};

/** The days an issue must have existed before the release for its before window to start at its first seen day. */
export const MIN_EXISTING_DAYS = 3;

export type GrowthInput = {
  /** Events per day of the issue, for the days that were read (zeros included). */
  values: DayValues;
  /** The day the release went live. */
  anchor: string;
  /** The newest day a count is read for. */
  latest: string;
  /** Days on each side (7, 14 or 28). */
  days: number;
  /** The UTC day the issue was first seen, when the tracker says. */
  firstSeenDay?: string | null | undefined;
};

const windowOf = (
  values: DayValues,
  from: string,
  to: string,
): GrowthWindow & { stats: ReturnType<typeof windowStats> } => {
  const stats = windowStats('count', values, undefined, from, to);
  return {
    from,
    to,
    calendarDays: stats.calendarDays,
    dataDays: stats.dataDays,
    sum: stats.sum,
    perDay: stats.value,
    stats,
  };
};

const strip = (w: GrowthWindow & { stats: unknown }): GrowthWindow => ({
  from: w.from,
  to: w.to,
  calendarDays: w.calendarDays,
  dataDays: w.dataDays,
  sum: w.sum,
  perDay: w.perDay,
});

/** Reads one issue's daily counts around a release day. Pure over the map. */
export function issueGrowthOf(input: GrowthInput): IssueGrowth {
  const { anchor, days } = input;
  const beforeFrom = addDays(anchor, -days);
  const beforeTo = addDays(anchor, -1);
  const afterStart = addDays(anchor, 1);
  const afterEnd = addDays(anchor, days);
  const afterTo = input.latest < afterEnd ? input.latest : afterEnd;
  const daysAfter = afterTo >= afterStart ? daysBetween(afterStart, afterTo) + 1 : 0;
  const first = input.firstSeenDay ?? null;
  const existed =
    first !== null && first > beforeFrom && daysBetween(first, beforeTo) + 1 >= MIN_EXISTING_DAYS;
  const before = windowOf(input.values, existed && first !== null ? first : beforeFrom, beforeTo);
  const after =
    daysAfter > 0
      ? windowOf(input.values, afterStart, afterTo)
      : windowOf(input.values, afterStart, addDays(afterStart, -1));
  const base = {
    anchor,
    days,
    before: strip(before),
    after: strip(after),
    daysAfter,
    change: null,
    confidence: null,
  };
  const caveats: GrowthCaveat[] = [];
  if (daysAfter < days) caveats.push('short_window');
  const none = (reason: GrowthReason): IssueGrowth => ({
    ...base,
    state: 'not_enough_data',
    reason,
    caveats,
  });
  if (input.values.size === 0) return none('no_counts');
  if (before.dataDays === 0) return none('no_before');
  if (daysAfter < Math.min(MIN_DAYS_AFTER, days)) return none('too_early');
  if (after.dataDays === 0) return none('no_after');
  const thin = (w: GrowthWindow) =>
    w.calendarDays > 0 && w.dataDays < w.calendarDays * MIN_COVERAGE;
  if (thin(before) || thin(after)) {
    caveats.push('gaps');
    return none('gaps');
  }
  const beforeRate = before.perDay as number;
  const afterRate = after.perDay as number;
  // The before rate over as many days as the after window has: the counts compared are of equal length.
  const scaledBefore = beforeRate * after.dataDays;
  const confidence = countConfidence(scaledBefore, after.sum);
  const change = relativeChange(afterRate, beforeRate);
  caveats.push('approximate_test');
  if (Math.min(scaledBefore, after.sum) < SMALL_NUMBERS) caveats.push('small_numbers');
  const bar = confidenceBar(daysAfter, days);
  let state: GrowthState = 'not_enough_data';
  let reason: GrowthReason | null = null;
  if (
    bar !== null &&
    confidence !== null &&
    confidence >= bar &&
    (change === null || Math.abs(change) >= MIN_CHANGE) &&
    afterRate !== beforeRate
  ) {
    state = afterRate > beforeRate ? 'grew' : 'shrank';
  } else if (daysAfter >= days) {
    // A full window that cannot tell the two apart is an answer (an issue that has no event in either window is flat too).
    state = 'flat';
  } else {
    reason = 'too_early';
  }
  return { ...base, state, reason, change, confidence, caveats };
}
