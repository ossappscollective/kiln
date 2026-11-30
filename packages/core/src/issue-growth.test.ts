import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from './analytics.ts';
import { issueGrowthOf } from './issue-growth.ts';

const ANCHOR = '2026-11-10';

/** A map of daily counts: `per(day offset from the anchor) => count`, for the offsets from `from` to `to`. */
const days = (from: number, to: number, per: (offset: number) => number): Map<string, number> => {
  const m = new Map<string, number>();
  for (let o = from; o <= to; o += 1) m.set(addDays(ANCHOR, o), per(o));
  return m;
};

const read = (values: Map<string, number>, over: { latest?: string; days?: number } = {}) =>
  issueGrowthOf({
    values,
    anchor: ANCHOR,
    latest: over.latest ?? addDays(ANCHOR, 14),
    days: over.days ?? 14,
  });

test('an issue with many more events a day after the release than before grew', () => {
  const g = read(days(-14, 14, (o) => (o < 0 ? 5 : o === 0 ? 20 : 30)));
  assert.equal(g.state, 'grew');
  assert.equal(g.reason, null);
  assert.equal(g.before.perDay, 5);
  assert.equal(g.after.perDay, 30);
  assert.ok(g.change !== null && Math.abs(g.change - 5) < 1e-9);
  assert.ok(g.confidence !== null && g.confidence > 0.99);
  assert.equal(g.daysAfter, 14);
});

test('the release day itself is left out: it is half old and half new', () => {
  const g = read(days(-14, 14, (o) => (o === 0 ? 5000 : 10)));
  assert.equal(g.state, 'flat');
  assert.equal(g.before.perDay, 10);
  assert.equal(g.after.perDay, 10);
});

test('fewer events a day after than before is shrank', () => {
  const g = read(days(-14, 14, (o) => (o < 0 ? 40 : 4)));
  assert.equal(g.state, 'shrank');
  assert.ok(g.change !== null && g.change < 0);
});

test('a full window that cannot tell the two apart is flat, with the numbers', () => {
  const g = read(days(-14, 14, (o) => (o % 2 === 0 ? 51 : 50)));
  assert.equal(g.state, 'flat');
  assert.equal(g.reason, null);
});

test('an issue with no event before the release and events after it grew (there is no relative change to compute)', () => {
  const g = read(days(-14, 14, (o) => (o > 0 ? 3 : 0)));
  assert.equal(g.state, 'grew');
  assert.equal(g.change, null);
  assert.equal(g.before.perDay, 0);
});

test('an issue with no event in either window is flat, never grew', () => {
  const g = read(days(-14, 14, () => 0));
  assert.equal(g.state, 'flat');
  assert.equal(g.confidence, null);
});

test('no stored count at all, nothing before the release, or nothing after it is "not enough data" with its reason', () => {
  assert.deepEqual(
    [read(new Map()).state, read(new Map()).reason],
    ['not_enough_data', 'no_counts'],
  );
  const noBefore = read(days(1, 14, () => 9));
  assert.equal(noBefore.state, 'not_enough_data');
  assert.equal(noBefore.reason, 'no_before');
  const noAfter = read(days(-14, -1, () => 9));
  assert.equal(noAfter.state, 'not_enough_data');
  assert.ok(noAfter.reason === 'too_early' || noAfter.reason === 'no_after');
});

test('under a week of days after the release there is no answer, however large the jump', () => {
  const g = read(
    days(-14, 5, (o) => (o < 0 ? 1 : 90)),
    { latest: addDays(ANCHOR, 5) },
  );
  assert.equal(g.state, 'not_enough_data');
  assert.equal(g.reason, 'too_early');
  assert.equal(g.daysAfter, 5);
  assert.ok(g.caveats.includes('short_window'));
});

test('while the after window is still filling the bar is 99%: a week of a small rise is not yet an answer', () => {
  // 7 days after: a rise of 10 to 12 a day is under the 99% bar, so it is not "grew" yet, and not "flat" either (the window is not full).
  const g = read(
    days(-14, 7, (o) => (o < 0 ? 10 : 12)),
    { latest: addDays(ANCHOR, 7) },
  );
  assert.equal(g.state, 'not_enough_data');
  assert.equal(g.reason, 'too_early');
});

test('unread days are gaps, not zeros: under 80% of a window read is no answer', () => {
  const values = days(-14, 14, (o) => (o < 0 ? 5 : 30));
  for (let o = -14; o <= -6; o += 1) values.delete(addDays(ANCHOR, o));
  const g = read(values);
  assert.equal(g.state, 'not_enough_data');
  assert.equal(g.reason, 'gaps');
  assert.ok(g.caveats.includes('gaps'));
});

test('a release older than the stored history has no before window', () => {
  const g = issueGrowthOf({
    values: days(-2, 14, () => 5),
    anchor: ANCHOR,
    latest: addDays(ANCHOR, 14),
    days: 14,
  });
  assert.equal(g.state, 'not_enough_data');
  assert.equal(g.reason, 'gaps');
});

test('small numbers are flagged: a count under 100 in a window is a hint', () => {
  const g = read(days(-14, 14, (o) => (o < 0 ? 1 : 6)));
  assert.equal(g.state, 'grew');
  assert.ok(g.caveats.includes('small_numbers'));
  assert.ok(g.caveats.includes('approximate_test'));
});

test('the window follows the move: 7 days on each side', () => {
  const g = read(
    days(-7, 7, (o) => (o < 0 ? 2 : 20)),
    { days: 7, latest: addDays(ANCHOR, 7) },
  );
  assert.equal(g.state, 'grew');
  assert.equal(g.before.calendarDays, 7);
  assert.equal(g.after.calendarDays, 7);
});

test('an issue first seen inside the before window is compared from its first day: the days before it are not quiet days', () => {
  // First seen 4 days before the release, 14 a day on both sides; the days before that are stored zeros (the tracker answers a zero for a day with no issue).
  const values = days(-14, 14, (o) => (o >= -4 ? 14 : 0));
  const g = issueGrowthOf({
    values,
    anchor: ANCHOR,
    latest: addDays(ANCHOR, 14),
    days: 14,
    firstSeenDay: addDays(ANCHOR, -4),
  });
  assert.equal(g.state, 'flat');
  assert.equal(g.before.calendarDays, 4);
  assert.equal(g.before.from, addDays(ANCHOR, -4));
  assert.equal(g.before.perDay, 14);
  // Without the first seen day the same counts read as a rise from nothing.
  assert.equal(read(values).state, 'grew');
});

test('an issue that appeared less than three days before the release, or after it, is read against the whole before window', () => {
  const values = days(-14, 14, (o) => (o >= -2 ? 14 : 0));
  for (const firstSeenDay of [addDays(ANCHOR, -2), addDays(ANCHOR, 3), null, undefined]) {
    const g = issueGrowthOf({
      values,
      anchor: ANCHOR,
      latest: addDays(ANCHOR, 14),
      days: 14,
      firstSeenDay,
    });
    assert.equal(g.state, 'grew', String(firstSeenDay));
    assert.equal(g.before.calendarDays, 14);
  }
});
