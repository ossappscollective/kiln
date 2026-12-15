import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from './analytics.ts';
import {
  ALERT_MIN_CHANGE,
  checkpointState,
  DEFAULT_WATCH_RULE,
  type ExistingWatch,
  evaluateCheckpoint,
  GRACE_DAYS,
  LEVEL_STEP_RATING,
  nextCheckpoint,
  offersRevert,
  overallOf,
  overlapsOf,
  planWatches,
  readyDayOf,
  ruleFor,
  subjectOf,
  WATCH_BACKFILL_DAYS,
  WATCH_CHECKPOINTS,
  WATCH_WAITING_RECORD_DAYS,
  WATCH_WORDING,
  type WatchEventInput,
  type WatchMetric,
  type WatchMetricResult,
  watchAlertOf,
  watchRules,
  watchStatus,
  windowDaysFor,
} from './watches.ts';

const TODAY = '2026-11-30';
const ev = (
  id: string,
  day: string,
  kind = 'release',
  over: Partial<WatchEventInput> = {},
): WatchEventInput => ({ id, day, kind, ...over });

// ---------------------------------------------------------------------------------------------
// Rules

test('releases, rollout steps, graphics, listing text and keywords are watched; derived events are not', () => {
  for (const kind of ['release', 'rollout', 'graphics', 'listing_text', 'keywords'])
    assert.equal(ruleFor(kind).watch, true, kind);
  for (const kind of ['review_spike', 'rating_shift', 'tracker_issue', 'competitor_change'])
    assert.deepEqual(ruleFor(kind), { watch: false, overlap: false }, kind);
});

test('a kind nobody wrote a rule for is not watched and is an overlap: a new source needs no change here', () => {
  assert.deepEqual(ruleFor('website_commit'), DEFAULT_WATCH_RULE);
  assert.deepEqual(DEFAULT_WATCH_RULE, { watch: false, overlap: true });
  // Inherited object keys are not kinds.
  assert.deepEqual(ruleFor('constructor'), DEFAULT_WATCH_RULE);
  assert.deepEqual(ruleFor('__proto__'), DEFAULT_WATCH_RULE);
  // A rule table handed in decides, so a new source adds one line.
  const rules = { ...watchRules, social_post: { watch: true, overlap: true } };
  assert.equal(ruleFor('social_post', rules).watch, true);
});

test('the wording never claims a cause', () => {
  for (const code of Object.values(WATCH_WORDING)) assert.doesNotMatch(code, /caus|work/i);
  assert.deepEqual(Object.keys(WATCH_WORDING), [
    'higher',
    'lower',
    'no_clear_change',
    'not_enough_data',
  ]);
});

// ---------------------------------------------------------------------------------------------
// Recording

test('subjects whose change reached the store on the same day are one watch listing all of them', () => {
  const plan = planWatches({
    today: TODAY,
    existing: [],
    events: [
      ev('k:release:r1', '2026-11-20', 'release', { version: '3.4.0' }),
      ev('k:step:s1', '2026-11-20', 'rollout'),
      ev('k:push:p1:text', '2026-11-18', 'listing_text', {
        liveDay: '2026-11-20',
        waitsForRelease: true,
      }),
      ev('k:step:s2', '2026-11-25', 'rollout'),
    ],
  });
  assert.equal(plan.create.length, 2);
  const first = plan.create.find((c) => c.liveDay === '2026-11-20');
  assert.deepEqual(first?.subjects.map((s) => s.key).sort(), [
    'k:push:p1:text',
    'k:release:r1',
    'k:step:s1',
  ]);
  assert.equal(plan.create.find((c) => c.liveDay === '2026-11-25')?.subjects.length, 1);
  assert.deepEqual([plan.attach, plan.setLiveDay, plan.remove], [[], [], []]);
});

test('a subject is held by one watch: a second pass records nothing, and a dismissed watch keeps its subjects', () => {
  const events = [ev('k:release:r1', '2026-11-20'), ev('k:release:r2', '2026-11-22')];
  const existing: ExistingWatch[] = [
    { id: 'w1', liveDay: '2026-11-20', subjectKeys: ['k:release:r1'], evaluated: 1 },
    { id: 'w2', liveDay: '2026-11-22', subjectKeys: ['k:release:r2'], evaluated: 0 },
  ];
  assert.deepEqual(planWatches({ today: TODAY, existing, events }), {
    create: [],
    attach: [],
    setLiveDay: [],
    remove: [],
  });
});

test('a watch that read nothing and follows no event any more is removed, one that read a checkpoint stays', () => {
  const plan = planWatches({
    today: TODAY,
    existing: [
      { id: 'w1', liveDay: '2026-11-20', subjectKeys: ['k:release:gone'], evaluated: 0 },
      { id: 'w2', liveDay: '2026-11-18', subjectKeys: ['k:release:old'], evaluated: 1 },
      {
        id: 'w3',
        liveDay: '2026-11-22',
        subjectKeys: ['k:release:r3', 'k:release:gone2'],
        evaluated: 0,
      },
    ],
    events: [ev('k:release:r3', '2026-11-22')],
  });
  assert.deepEqual(plan.remove, ['w1']);
  assert.deepEqual([plan.create, plan.attach, plan.setLiveDay], [[], [], []]);
});

test('a new subject on the day of an existing watch joins it', () => {
  const plan = planWatches({
    today: TODAY,
    existing: [{ id: 'w1', liveDay: '2026-11-20', subjectKeys: ['k:release:r1'], evaluated: 0 }],
    events: [ev('k:release:r1', '2026-11-20'), ev('k:step:s1', '2026-11-20', 'rollout')],
  });
  assert.deepEqual(plan.create, []);
  assert.equal(plan.attach.length, 1);
  assert.equal(plan.attach[0]?.to, 'w1');
  assert.equal(plan.attach[0]?.subject.key, 'k:step:s1');
});

test('kinds that are not watched, old changes and future days are not recorded', () => {
  const old = addDays(TODAY, -WATCH_BACKFILL_DAYS - 1);
  const edge = addDays(TODAY, -WATCH_BACKFILL_DAYS);
  const plan = planWatches({
    today: TODAY,
    existing: [],
    events: [
      ev('a', '2026-11-25', 'review_spike'),
      ev('b', '2026-11-25', 'website_commit'),
      ev('c', old, 'release'),
      ev('d', edge, 'release'),
      ev('e', addDays(TODAY, 2), 'release'),
    ],
  });
  assert.deepEqual(
    plan.create.map((c) => c.subjects.map((s) => s.key)),
    [['d']],
  );
});

test('a change that waits for a release is its own watch, then joins or gives a day when the release is known', () => {
  const waiting = ev('k:push:p1:graphics', '2026-11-22', 'graphics', {
    liveDay: null,
    waitsForRelease: true,
  });
  const first = planWatches({ today: TODAY, existing: [], events: [waiting] });
  assert.deepEqual(first.create, [{ liveDay: null, subjects: [subjectOf(waiting)] }]);
  // Not recorded again while it waits, nor when it is older than the waiting limit.
  const stale = ev('k:old', addDays(TODAY, -WATCH_WAITING_RECORD_DAYS - 1), 'graphics', {
    liveDay: null,
  });
  assert.deepEqual(planWatches({ today: TODAY, existing: [], events: [stale] }).create, []);

  const held: ExistingWatch = { id: 'w1', liveDay: null, subjectKeys: [waiting.id], evaluated: 0 };
  assert.deepEqual(
    planWatches({ today: TODAY, existing: [held], events: [waiting] }).setLiveDay,
    [],
  );
  // The release comes out: no watch holds that day, so the waiting one takes it.
  const live = { ...waiting, liveDay: '2026-11-28' };
  assert.deepEqual(planWatches({ today: TODAY, existing: [held], events: [live] }).setLiveDay, [
    { watchId: 'w1', liveDay: '2026-11-28' },
  ]);
  // The release's own watch exists: the waiting watch gives its subject to it and is removed.
  const release: ExistingWatch = {
    id: 'w2',
    liveDay: '2026-11-28',
    subjectKeys: ['r'],
    evaluated: 0,
  };
  const merged = planWatches({
    today: TODAY,
    existing: [held, release],
    events: [live, ev('r', '2026-11-28', 'release')],
  });
  assert.deepEqual(merged.remove, ['w1']);
  assert.equal(merged.attach[0]?.to, 'w2');
  assert.equal(merged.attach[0]?.subject.key, waiting.id);
  assert.deepEqual(merged.setLiveDay, []);
});

test('a watch that read nothing follows a corrected store day; one that read a checkpoint stays', () => {
  const events = [ev('r', '2026-11-18', 'release')];
  const fresh: ExistingWatch = {
    id: 'w1',
    liveDay: '2026-11-20',
    subjectKeys: ['r'],
    evaluated: 0,
  };
  assert.deepEqual(planWatches({ today: TODAY, existing: [fresh], events }).setLiveDay, [
    { watchId: 'w1', liveDay: '2026-11-18' },
  ]);
  const read = { ...fresh, evaluated: 1 };
  assert.deepEqual(planWatches({ today: TODAY, existing: [read], events }).setLiveDay, []);
  // A dated watch never merges into another one (only a waiting watch does).
  const other: ExistingWatch = {
    id: 'w2',
    liveDay: '2026-11-18',
    subjectKeys: ['x'],
    evaluated: 0,
  };
  const plan = planWatches({
    today: TODAY,
    existing: [fresh, other],
    events: [...events, ev('x', '2026-11-18')],
  });
  assert.deepEqual([plan.remove, plan.attach, plan.setLiveDay], [[], [], []]);
});

test('two subjects of one watch that disagree on the day keep the watch where it is', () => {
  const plan = planWatches({
    today: TODAY,
    existing: [{ id: 'w1', liveDay: '2026-11-20', subjectKeys: ['a', 'b'], evaluated: 0 }],
    events: [ev('a', '2026-11-18'), ev('b', '2026-11-19')],
  });
  assert.deepEqual(plan.setLiveDay, []);
});

test('the subject keeps an open reference: a kind as text, a key, a day, a title and an optional source id', () => {
  const s = subjectOf({
    id: 'webhook:abc',
    day: '2026-11-20',
    kind: 'website_commit',
    title: 'x'.repeat(500),
    sourceId: 'delivery-7',
  });
  assert.deepEqual(
    { kind: s.kind, key: s.key, day: s.day, sourceId: s.sourceId, label: s.label },
    {
      kind: 'website_commit',
      key: 'webhook:abc',
      day: '2026-11-20',
      sourceId: 'delivery-7',
      label: null,
    },
  );
  assert.equal(s.title?.length, 120);
  assert.equal(subjectOf(ev('a', '2026-11-20')).title, null);
});

// ---------------------------------------------------------------------------------------------
// Scheduling

test('a checkpoint is due the day after the compared day plus the lag, and a lagging store is waited for', () => {
  assert.equal(readyDayOf('2026-11-01', 7, 0), '2026-11-09');
  assert.equal(readyDayOf('2026-11-01', 7, 3), '2026-11-12');
  assert.deepEqual(
    checkpointState({
      liveDay: '2026-11-01',
      days: 7,
      today: '2026-11-11',
      lagDays: 3,
      latest: ['2026-11-07'],
    }),
    { state: 'waiting', waitingUntil: '2026-11-12' },
  );
  assert.deepEqual(
    checkpointState({
      liveDay: '2026-11-01',
      days: 7,
      today: '2026-11-12',
      lagDays: 3,
      latest: ['2026-11-08'],
    }),
    { state: 'evaluate' },
  );
});

test('data short after the lag waits a grace period, then reads what there is', () => {
  const base = { liveDay: '2026-11-01', days: 7 as const, lagDays: 2 };
  const ready = readyDayOf(base.liveDay, 7, 2);
  // The newest final day is before the checkpoint: the sync did not deliver.
  const waiting = checkpointState({ ...base, today: ready, latest: ['2026-11-05'] });
  assert.deepEqual(waiting, { state: 'waiting', waitingUntil: addDays(ready, GRACE_DAYS) });
  assert.deepEqual(
    checkpointState({ ...base, today: addDays(ready, GRACE_DAYS), latest: ['2026-11-05'] }),
    { state: 'evaluate' },
  );
  // No vital at all: the same patience, then "not enough data".
  assert.equal(checkpointState({ ...base, today: ready, latest: [] }).state, 'waiting');
  assert.equal(
    checkpointState({ ...base, today: addDays(ready, GRACE_DAYS), latest: [null] }).state,
    'evaluate',
  );
  // A vital that is not connected is not waited for.
  assert.equal(
    checkpointState({ ...base, today: ready, latest: ['2026-11-08', null] }).state,
    'evaluate',
  );
});

test('the next checkpoint is the first not read; nothing while the change is not live or all three are read', () => {
  assert.deepEqual(nextCheckpoint('2026-11-01', [], 2), { days: 7, readyOn: '2026-11-11' });
  assert.deepEqual(nextCheckpoint('2026-11-01', [7], 2), { days: 14, readyOn: '2026-11-18' });
  assert.deepEqual(nextCheckpoint('2026-11-01', [7, 14, 28], 2), null);
  assert.deepEqual(nextCheckpoint(null, [], 2), null);
  assert.deepEqual(WATCH_CHECKPOINTS, [7, 14, 28]);
});

test('the status of a watch', () => {
  assert.equal(
    watchStatus({ dismissed: true, liveDay: '2026-11-01', done: [7, 14, 28] }),
    'dismissed',
  );
  assert.equal(watchStatus({ dismissed: false, liveDay: null, done: [] }), 'waiting_release');
  assert.equal(watchStatus({ dismissed: false, liveDay: '2026-11-01', done: [] }), 'following');
  assert.equal(
    watchStatus({ dismissed: false, liveDay: '2026-11-01', done: [7, 14] }),
    'following',
  );
  assert.equal(
    watchStatus({ dismissed: false, liveDay: '2026-11-01', done: [28, 14, 7] }),
    'finished',
  );
});

// ---------------------------------------------------------------------------------------------
// Evaluation

const LIVE = '2026-10-15';
/** A metric with `before` per day for the 28 days up to the live day and `after` per day from the day after it, to `lastDay`. */
function metric(
  id: string,
  kind: WatchMetric['kind'],
  before: number,
  after: number,
  over: Partial<WatchMetric> & { lastDay?: string; denominator?: number } = {},
): WatchMetric {
  const values = new Map<string, number>();
  const denominators = new Map<string, number>();
  const last = over.lastDay ?? addDays(LIVE, 28);
  for (let d = addDays(LIVE, -28); d <= last; d = addDays(d, 1)) {
    if (d === LIVE) continue;
    values.set(d, d < LIVE ? before : after);
    denominators.set(d, over.denominator ?? 1000);
  }
  const { lastDay: _l, denominator: _d, ...rest } = over;
  return {
    id,
    kind,
    unit: kind === 'ratio' ? 'ratio' : 'count',
    values,
    denominators: kind === 'ratio' ? denominators : undefined,
    latest: last,
    delayDays: 2,
    source: 'apple_analytics',
    ...rest,
  };
}
const run = (metrics: WatchMetric[], days: 7 | 14 | 28 = 14, events: WatchEventInput[] = []) =>
  evaluateCheckpoint({ liveDay: LIVE, days, metrics, events, subjectKeys: ['k:release:r1'] });

test('a clear drop of installs is "lower", bad news; the same size of rise is "higher", good news', () => {
  const down = run([metric('installs', 'count', 500, 380)]).metrics[0] as WatchMetricResult;
  assert.equal(down.verdict, 'lower');
  assert.equal(down.tone, 'bad');
  assert.ok((down.change as number) < -0.2);
  assert.equal(down.beforeDays, 14);
  assert.equal(down.afterDays, 14);
  const up = run([metric('installs', 'count', 380, 500)]).metrics[0] as WatchMetricResult;
  assert.deepEqual([up.verdict, up.tone], ['higher', 'good']);
});

test('crashes going up is bad news: the direction of "bad" is the vital\'s, not the verdict\'s', () => {
  const r = run([metric('crash', 'ratio', 50, 100, { denominator: 5000 })])
    .metrics[0] as WatchMetricResult;
  assert.equal(r.verdict, 'higher');
  assert.equal(r.tone, 'bad');
  const uninstalls = run([metric('uninstalls', 'count', 300, 200)]).metrics[0] as WatchMetricResult;
  assert.deepEqual([uninstalls.verdict, uninstalls.tone], ['lower', 'good']);
});

test('equal windows are no clear change, with the numbers shown', () => {
  const r = run([metric('installs', 'count', 400, 400)]);
  const m = r.metrics[0] as WatchMetricResult;
  assert.equal(m.verdict, 'no_clear_change');
  assert.equal(m.tone, null);
  assert.equal(m.change, 0);
  assert.equal(r.overall, 'no_clear_change');
});

test('a change under 2% is no clear change however sure the test is', () => {
  const r = run([metric('installs', 'count', 100000, 101000)]).metrics[0] as WatchMetricResult;
  assert.equal(r.verdict, 'no_clear_change');
});

test('zero baseline: nothing then something is a move, nothing on both sides is a quiet window, never a division', () => {
  const crash = run([metric('tracker_crash_events', 'count', 0, 30)])
    .metrics[0] as WatchMetricResult;
  assert.equal(crash.verdict, 'higher');
  assert.equal(crash.tone, 'bad');
  assert.equal(crash.change, null);
  assert.ok(crash.caveats.includes('zero_baseline'));
  assert.ok(Number.isFinite(crash.confidence as number));
  const quiet = run([metric('tracker_crash_events', 'count', 0, 0)])
    .metrics[0] as WatchMetricResult;
  assert.equal(quiet.verdict, 'no_clear_change');
  assert.equal(quiet.change, null);
  assert.ok(quiet.caveats.includes('zero_baseline'));
  // Something then nothing is a normal drop.
  const gone = run([metric('uninstalls', 'count', 20, 0)]).metrics[0] as WatchMetricResult;
  assert.equal(gone.verdict, 'lower');
  assert.equal(gone.change, -1);
});

test('no data: a vital with no day, or none after the change, is "not enough data", never zero', () => {
  const none = run([
    { ...metric('installs', 'count', 1, 1), values: new Map(), latest: addDays(LIVE, 14) },
  ]).metrics[0] as WatchMetricResult;
  assert.equal(none.verdict, 'not_enough_data');
  assert.equal(none.before, null);
  assert.equal(none.after, null);
  // The store has not delivered the days after the change.
  const late = run([
    metric('installs', 'count', 400, 100, {
      lastDay: addDays(LIVE, -1),
      latest: addDays(LIVE, -1),
    }),
  ]);
  assert.equal((late.metrics[0] as WatchMetricResult).verdict, 'not_enough_data');
  assert.equal(late.overall, 'not_enough_data');
  assert.equal(run([]).overall, 'not_enough_data');
});

test('lag: a checkpoint is read as of its own day, however late the job runs', () => {
  const m = metric('installs', 'count', 500, 380);
  const early = run([{ ...m, latest: addDays(LIVE, 14) }]).metrics[0];
  // Days after the checkpoint are different numbers: they must not change what +14 days said.
  const values = new Map(m.values);
  for (let d = addDays(LIVE, 15); d <= addDays(LIVE, 28); d = addDays(d, 1)) values.set(d, 5000);
  const late = run([{ ...m, values, latest: addDays(LIVE, 28) }]).metrics[0];
  assert.deepEqual(late, early);
});

test('the +7 checkpoint is an early read against two weeks before: a week of days after, the 99% bar', () => {
  assert.equal(windowDaysFor(7), 14);
  assert.equal(windowDaysFor(14), 14);
  assert.equal(windowDaysFor(28), 28);
  const r = run([metric('installs', 'count', 500, 380)], 7);
  assert.equal(r.early, true);
  assert.equal(r.windowDays, 14);
  const m = r.metrics[0] as WatchMetricResult;
  assert.equal(m.afterDays, 7);
  assert.equal(m.beforeDays, 14);
  assert.equal(m.verdict, 'lower');
  assert.ok((m.caveats as string[]).includes('short_window'));
  assert.equal(run([metric('installs', 'count', 500, 380)], 14).early, false);
  assert.equal(run([metric('installs', 'count', 500, 380)], 28).windowDays, 28);
  // A smaller move that clears 90% but not 99% is not a verdict yet.
  const small = run([metric('installs', 'count', 100, 109)], 7).metrics[0] as WatchMetricResult;
  assert.equal(small.verdict, 'not_enough_data');
});

test('a level (a rating) moves by a step, needs the full window and a few days with a number', () => {
  const rating = (before: number, after: number, over: Partial<WatchMetric> = {}) =>
    metric('rating', 'level', before, after, { unit: 'rating', ...over });
  const down = run([rating(4.6, 4.3)]).metrics[0] as WatchMetricResult;
  assert.deepEqual([down.verdict, down.tone], ['lower', 'bad']);
  assert.ok(down.caveats.includes('level_by_step'));
  assert.equal(down.confidence, null);
  const flat = run([rating(4.6, 4.6 - (LEVEL_STEP_RATING - 0.05))]).metrics[0] as WatchMetricResult;
  assert.equal(flat.verdict, 'no_clear_change');
  const exact = run([rating(4.5, 4.5 + LEVEL_STEP_RATING)]).metrics[0] as WatchMetricResult;
  assert.equal(exact.verdict, 'higher');
  // At +7 the window is not full: a level is not read.
  const early = run([rating(4.6, 4.2)], 7).metrics[0] as WatchMetricResult;
  assert.equal(early.verdict, 'not_enough_data');
  assert.ok(early.caveats.includes('level_needs_full_window'));
  // Two days with a number after the change are too few.
  const values = new Map<string, number>();
  for (let d = addDays(LIVE, -14); d < LIVE; d = addDays(d, 1)) values.set(d, 4.6);
  values.set(addDays(LIVE, 3), 4.2);
  values.set(addDays(LIVE, 9), 4.2);
  const sparse = run([{ ...rating(4.6, 4.2), values }]).metrics[0] as WatchMetricResult;
  assert.equal(sparse.verdict, 'not_enough_data');
  assert.ok(sparse.caveats.includes('level_few_days'));
  // Another level is moved by a share of its mean.
  const share = run([metric('crash', 'level', 0.01, 0.014, { unit: 'ratio' })])
    .metrics[0] as WatchMetricResult;
  assert.deepEqual([share.verdict, share.tone], ['higher', 'bad']);
});

test('the overall reading: any vital the wrong way is "lower" (mixed when another went the right way)', () => {
  const r = run([metric('installs', 'count', 380, 500), metric('uninstalls', 'count', 200, 300)]);
  assert.equal(r.overall, 'lower');
  assert.equal(r.mixed, true);
  const good = run([
    metric('installs', 'count', 380, 500),
    metric('uninstalls', 'count', 300, 200),
  ]);
  assert.deepEqual([good.overall, good.mixed], ['higher', false]);
  const flat = run([
    metric('installs', 'count', 400, 400),
    { ...metric('visits', 'count', 1, 1), values: new Map() },
  ]);
  assert.equal(flat.overall, 'no_clear_change');
  assert.deepEqual(overallOf([]), { overall: 'not_enough_data', mixed: false });
  // A vital the rules know no direction for never makes a good or a bad overall.
  const odd = run([metric('followers', 'count', 100, 900)]);
  assert.equal((odd.metrics[0] as WatchMetricResult).verdict, 'higher');
  assert.equal((odd.metrics[0] as WatchMetricResult).tone, null);
  assert.equal(odd.overall, 'not_enough_data');
});

test('every result carries the lag and the source of its vital: nothing is merged across sources', () => {
  const r = run([
    metric('crash', 'count', 10, 10, { source: 'apple_analytics', delayDays: 3 }),
    metric('tracker_crash_events', 'count', 10, 10, { source: 'error_tracker', delayDays: 0 }),
  ]);
  assert.deepEqual(
    r.metrics.map((m) => [m.metric, m.source, m.delayDays]),
    [
      ['crash', 'apple_analytics', 3],
      ['tracker_crash_events', 'error_tracker', 0],
    ],
  );
});

// ---------------------------------------------------------------------------------------------
// Overlap

test('another change inside the windows is named, never dropped; the verdict stays and says it overlaps', () => {
  const events = [
    ev('k:release:r1', LIVE),
    ev('k:push:p9:graphics', addDays(LIVE, 5), 'graphics', { title: 'New screenshots' }),
  ];
  const r = run([metric('installs', 'count', 500, 380)], 14, events);
  assert.equal(r.overlapped, true);
  assert.equal(r.overlapCount, 1);
  assert.deepEqual(r.overlaps, [
    {
      kind: 'graphics',
      key: 'k:push:p9:graphics',
      day: addDays(LIVE, 5),
      title: 'New screenshots',
      label: null,
    },
  ]);
  assert.equal(r.overall, 'lower');
  const alone = run([metric('installs', 'count', 500, 380)], 14, [ev('k:release:r1', LIVE)]);
  assert.deepEqual([alone.overlapped, alone.overlapCount, alone.overlaps], [false, 0, []]);
});

test('overlap: the window edges, the subjects, effects, the carrier release, unknown kinds and the cap', () => {
  const base = { liveDay: LIVE, beforeDays: 14, afterDays: 14, subjectKeys: ['own'] };
  const list = (events: WatchEventInput[], extra: Partial<Parameters<typeof overlapsOf>[0]> = {}) =>
    overlapsOf({ ...base, events, ...extra });
  // Edges: 14 days before and 14 after are in, one more is out.
  assert.equal(list([ev('in1', addDays(LIVE, -14)), ev('in2', addDays(LIVE, 14))]).total, 2);
  assert.equal(list([ev('out1', addDays(LIVE, -15)), ev('out2', addDays(LIVE, 15))]).total, 0);
  // At +7 only 7 days after are compared.
  assert.equal(overlapsOf({ ...base, afterDays: 7, events: [ev('e', addDays(LIVE, 8))] }).total, 0);
  // Subjects and effects are not overlaps; an unknown kind is.
  const events = [
    ev('own', LIVE),
    ev('spike', addDays(LIVE, 1), 'review_spike'),
    ev('rival', addDays(LIVE, 1), 'competitor_change'),
    ev('issue', addDays(LIVE, 1), 'tracker_issue'),
    ev('site', addDays(LIVE, 2), 'website_commit', { title: 'Landing page' }),
    ev('exp', addDays(LIVE, 3), 'experiment_started'),
  ];
  assert.deepEqual(
    list(events).list.map((o) => o.key),
    ['site', 'exp'],
  );
  // The release that carried a change that waited for one is not an overlap.
  const carrier = [ev('rel', LIVE, 'release'), ev('rel2', addDays(LIVE, 1), 'release')];
  assert.deepEqual(
    list(carrier, { carriedByRelease: true }).list.map((o) => o.key),
    ['rel2'],
  );
  assert.equal(list(carrier).total, 2);
  // Closest first; the list is cut but the count is whole.
  const many = Array.from({ length: 9 }, (_, i) => ev(`m${i}`, addDays(LIVE, 1 + i), 'campaign'));
  const cut = list(many);
  assert.equal(cut.total, 9);
  assert.equal(cut.list.length, 5);
  assert.deepEqual(
    cut.list.map((o) => o.key),
    ['m0', 'm1', 'm2', 'm3', 'm4'],
  );
});

// ---------------------------------------------------------------------------------------------
// Alerts and the revert

const result = (m: Partial<WatchMetricResult>[]): Pick<ReturnType<typeof run>, 'metrics'> => ({
  metrics: m.map((x) => ({
    metric: 'installs',
    kind: 'count',
    verdict: 'no_clear_change',
    tone: null,
    before: 1,
    after: 1,
    change: 0,
    confidence: null,
    beforeDays: 14,
    afterDays: 14,
    source: null,
    delayDays: 0,
    caveats: [],
    ...x,
  })),
});

test('an alert is raised for a vital that moved the wrong way by enough; good news only when nothing is wrong', () => {
  assert.equal(watchAlertOf(result([{ verdict: 'no_clear_change' }])), null);
  assert.equal(watchAlertOf(result([{ verdict: 'not_enough_data' }])), null);
  const worse = watchAlertOf(
    result([
      { metric: 'installs', verdict: 'lower', tone: 'bad', change: -0.15 },
      { metric: 'crash', verdict: 'higher', tone: 'bad', change: 0.6 },
      { metric: 'rating', verdict: 'higher', tone: 'good', change: 0.3 },
    ]),
  );
  assert.deepEqual(worse, {
    tone: 'worse',
    metrics: ['installs', 'crash'],
    lead: 'crash',
    change: 0.6,
  });
  // Under the bar it is not worth a message; the bar is a parameter.
  const small = result([{ verdict: 'lower', tone: 'bad', change: -(ALERT_MIN_CHANGE - 0.01) }]);
  assert.equal(watchAlertOf(small), null);
  assert.equal(watchAlertOf(small, 0.05)?.tone, 'worse');
  assert.equal(
    watchAlertOf(result([{ verdict: 'higher', tone: 'good', change: 0.2 }]))?.tone,
    'better',
  );
  // A zero before has no change and counts as the biggest move.
  const zero = watchAlertOf(
    result([
      { metric: 'installs', verdict: 'lower', tone: 'bad', change: -0.5 },
      { metric: 'tracker_crash_events', verdict: 'higher', tone: 'bad', change: null },
    ]),
  );
  assert.equal(zero?.lead, 'tracker_crash_events');
  assert.equal(zero?.change, null);
});

test('a revert is offered only for a change Kiln holds an earlier text of, and only when something moved the wrong way', () => {
  const bad = result([{ verdict: 'lower', tone: 'bad' }]);
  const fine = result([{ verdict: 'higher', tone: 'good' }]);
  assert.equal(offersRevert(bad, ['listing_text']), true);
  assert.equal(offersRevert(bad, ['release', 'listing_text']), true);
  assert.equal(offersRevert(bad, ['release']), false);
  assert.equal(offersRevert(bad, ['graphics']), false);
  assert.equal(offersRevert(bad, ['website_commit']), false);
  assert.equal(offersRevert(fine, ['listing_text']), false);
});
