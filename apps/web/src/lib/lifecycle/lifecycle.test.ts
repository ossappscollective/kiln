import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addDays, isTrackerMetricId, type LifecycleMetricId } from '@kiln/core';
import { eventText as eventTextOf } from '../timeline/timeline.ts';
import {
  assignRows,
  DEFAULT_PARAMS,
  datesOf,
  eventDayText,
  eventLine,
  eventOn,
  fitRange,
  impactRows,
  indexBase,
  kindCounts,
  type LifecycleApi,
  type LifecycleEventApi,
  type LifecycleImpactApi,
  type LifecycleSeriesApi,
  lastIndex,
  lifecycleRange,
  markersFor,
  meanAndSd,
  metricColor,
  metricName,
  metricOrder,
  normalise,
  noteLines,
  oneChart,
  pageState,
  parseParams,
  provisionalFrom,
  sameWeeks,
  setupLine,
  smooth,
  sourceLanes,
  sourceLegend,
  sourceLine,
  spreadLabels,
  startsOff,
  stackedPanels,
  stepDay,
  tableData,
  tickText,
  tooltipIssues,
  tooltipRows,
  valueText,
  verdictTone,
  withLifecycleRange,
  withParams,
} from './lifecycle.ts';

const FROM = '2026-10-01';
const days = (n: number, f: (i: number) => number | null) =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(FROM, i), value: f(i) }));

const series = (
  id: LifecycleMetricId,
  values: (i: number) => number | null,
  over: Partial<LifecycleSeriesApi> = {},
  n = 30,
): LifecycleSeriesApi => ({
  id,
  unit: id === 'crash' ? 'ratio' : id === 'rating' ? 'rating' : 'count',
  kind: id === 'crash' ? 'ratio' : id === 'rating' ? 'level' : 'count',
  worse: id === 'uninstalls' || id === 'crash' ? 'up' : id === 'rating' ? 'down' : null,
  estimate: id === 'uninstalls',
  source: id === 'rating' ? 'rating_history' : 'apple_analytics',
  parts: id === 'rating' ? [] : ['product_page_views'],
  delayDays: id === 'rating' ? 0 : 3,
  latest: addDays(FROM, n - 4),
  firstDay: FROM,
  lastDay: addDays(FROM, n - 1),
  days: n,
  gapDays: 0,
  notes: [],
  points: days(n, values),
  ...over,
});

const api = (list: LifecycleSeriesApi[]): Pick<LifecycleApi, 'series'> => ({ series: list });

test('the 7-day average is a trailing mean over the days that have a number; a day without one stays a gap; too few days is a gap, not a guess', () => {
  const v = [10, 20, null, 40, 50, 60, 70, 80];
  const s = smooth(v);
  assert.equal(s[0], null, 'one day in the window is too few');
  assert.equal(s[1], null, 'two days are too few');
  assert.equal(s[2], null, 'a gap day stays a gap');
  assert.equal(s[3], (10 + 20 + 40) / 3);
  assert.equal(
    s[7],
    (20 + 40 + 50 + 60 + 70 + 80) / 6,
    'the window is the day and the six before it',
  );
  assert.deepEqual(smooth([5, 5, 5, 5], 7, 1), [5, 5, 5, 5]);
});

test('sigma: distance from the series average in its own standard deviations; a flat series is 0; one day cannot be scaled', () => {
  const n = normalise([2, 4, 4, 4, 5, 5, 7, 9], 'sigma');
  assert.equal(n[0], -1.5);
  assert.equal(n[7], 2);
  assert.deepEqual(normalise([3, 3, 3], 'sigma'), [0, 0, 0]);
  assert.deepEqual(normalise([3, null, null], 'sigma'), [null, null, null]);
  assert.deepEqual(normalise([1, null, 3], 'sigma')[1], null, 'a gap stays a gap');
  assert.deepEqual(meanAndSd([1]), null);
});

test('index: 100 is the average of the first 14 days of the range; too few days or a zero base is no index', () => {
  const v = [...Array.from({ length: 14 }, () => 50), 100, 25];
  assert.equal(indexBase(v), 50);
  const n = normalise(v, 'index');
  assert.equal(n[0], 100);
  assert.equal(n[14], 200);
  assert.equal(n[15], 50);
  assert.equal(
    indexBase([1, 2, 3, null, null, null, null, null, null, null, null, null, null, null]),
    null,
  );
  assert.equal(indexBase(Array.from({ length: 14 }, () => 0)), null);
  assert.deepEqual(normalise([1, 2], 'index'), [null, null]);
  // A second series of the same measure is drawn on the scale of the first.
  assert.deepEqual(normalise([50], 'index', v), [100]);
});

test('one chart: every shown vital with a number is a line in its own colour; the colour follows the measure, not the count of lines', () => {
  const a = api([
    series('visits', (i) => 100 + i),
    series('installs', (i) => 10 + (i % 3)),
    series('rating', () => null),
  ]);
  const all = new Set<LifecycleMetricId>(['visits', 'installs', 'rating']);
  const one = oneChart(a, { shown: all, scale: 'sigma', average: false });
  assert.deepEqual(
    one.lines.map((l) => l.id),
    ['visits', 'installs'],
    'a vital with no number on any day is not a line, never a zero line',
  );
  const some = oneChart(a, {
    shown: new Set<LifecycleMetricId>(['installs']),
    scale: 'sigma',
    average: false,
  });
  assert.equal(some.lines[0]?.color, metricColor.installs);
  assert.equal(
    one.lines.find((l) => l.id === 'installs')?.color,
    metricColor.installs,
    'filtering does not repaint the survivors',
  );
  assert.equal(one.baseline, 0);
  assert.ok(one.domain.lo <= -1 && one.domain.hi >= 1, 'sigma shows at least plus and minus one');
  const idx = oneChart(a, { shown: all, scale: 'index', average: true });
  assert.equal(idx.baseline, 100);
  assert.ok(idx.domain.lo <= 90 && idx.domain.hi >= 110);
  assert.equal(datesOf(a).length, 30);
});

test('one chart: the real numbers are kept next to the normalised line, and a gap day is null in both', () => {
  const a = api([series('crash', (i) => (i % 2 === 0 ? 0.004 : null))]);
  const line = oneChart(a, {
    shown: new Set<LifecycleMetricId>(['crash']),
    scale: 'sigma',
    average: false,
  }).lines[0];
  assert.equal(line?.real[1], null);
  assert.equal(line?.values[1], null);
  assert.equal(line?.real[0], 0.004);
  assert.equal(line?.values[0], 0, 'every present day is the same value: 0 sigma');
});

test('stacked: a panel per vital in real units; counts start near zero, a rating follows its data; the end the store may still change is marked', () => {
  const panels = stackedPanels(
    api([series('visits', (i) => 1000 + i * 10), series('rating', (i) => 4.1 + i * 0.01)]),
  );
  assert.deepEqual(
    panels.map((p) => p.id),
    ['visits', 'rating'],
  );
  assert.ok((panels[0]?.domain.lo ?? 1) >= 0);
  assert.ok((panels[1]?.domain.lo ?? 0) > 3, 'a rating panel does not start at zero');
  assert.equal(panels[0]?.values[0], 1000, 'real units');
  assert.equal(panels[0]?.provisionalFrom, 27, 'the days after `latest`');
  assert.equal(panels[1]?.provisionalFrom, 27);
  assert.equal(provisionalFrom({ latest: '2030-01-01' }, ['2026-10-01']), null);
});

test('axis ticks: a sigma, an index, a real value in its unit', () => {
  assert.equal(tickText('sigma', 'count', 1), '+1σ');
  assert.equal(tickText('sigma', 'count', 0), '0σ');
  assert.equal(tickText('sigma', 'count', -0.5), '−0.5σ');
  assert.equal(tickText('index', 'count', 110), '110');
  assert.equal(tickText('real', 'rating', 4.25), '4.25');
  assert.equal(tickText('real', 'ratio', 0.012), '1.2%');
});

test('end labels never overlap and stay inside the plot', () => {
  const y = spreadLabels([100, 102, 104, 300], 15, 10, 320);
  assert.deepEqual(y, [100, 115, 130, 300]);
  const crowded = spreadLabels([318, 319, 320], 15, 10, 320);
  assert.deepEqual(crowded, [290, 305, 320], 'pushed back up from the bottom');
  assert.deepEqual(spreadLabels([5], 15, 10, 320), [10]);
  // The result is in the order given.
  const o = spreadLabels([200, 100], 15, 10, 320);
  assert.deepEqual(o, [200, 100]);
});

test('markers on the lane: stacked into rows instead of hiding each other', () => {
  assert.deepEqual(assignRows([10, 14, 18, 60], 22, 3), [0, 1, 2, 0]);
  assert.deepEqual(
    assignRows([10, 12, 14, 16], 22, 2),
    [0, 1, 0, 1],
    'more markers than rows share a row, never disappear',
  );
});

const event = (
  id: string,
  day: string,
  kind: LifecycleEventApi['kind'],
  over: Partial<LifecycleEventApi> = {},
): LifecycleEventApi => ({
  id,
  day,
  kind,
  origin: kind === 'campaign' || kind === 'outage' || kind === 'other' ? 'manual' : 'kiln',
  label: null,
  title: kind === 'campaign' || kind === 'outage' || kind === 'other' ? id : null,
  note: null,
  version: null,
  liveDay: null,
  waitsForRelease: false,
  impact: {},
  ...over,
});

test('markers: the day the change reached the store, one marker a day, kinds that are off are not drawn, events outside the range are not drawn', () => {
  const dates = Array.from({ length: 30 }, (_, i) => addDays(FROM, i));
  const events = [
    event('a', addDays(FROM, 3), 'release'),
    event('b', addDays(FROM, 3), 'outage'),
    event('c', addDays(FROM, 5), 'graphics', { liveDay: addDays(FROM, 9), waitsForRelease: true }),
    event('d', addDays(FROM, 40), 'other'),
    event('e', addDays(FROM, 20), 'campaign', { liveDay: addDays(FROM, 50) }),
  ];
  const all = markersFor(events, dates, null);
  assert.deepEqual(
    all.map((m) => [m.i, m.events.map((e) => e.id)]),
    [
      [3, ['a', 'b']],
      [9, ['c']],
      [20, ['e']],
    ],
  );
  assert.equal(
    all[0]?.events[0]?.kind,
    'release',
    'the first kind in the fixed order is what a click selects',
  );
  const only = markersFor(events, dates, new Set(['outage']));
  assert.deepEqual(
    only.map((m) => m.i),
    [3],
  );
  assert.deepEqual(
    kindCounts(events).map((c) => [c.kind, c.count]),
    [
      ['release', 1],
      ['graphics', 1],
      ['campaign', 1],
      ['outage', 1],
      ['other', 1],
    ],
  );
});

test('the same weeks: the other events within a window around the selected one, nearest first', () => {
  const list = [
    event('sel', '2026-10-10', 'release'),
    event('near', '2026-10-12', 'outage'),
    event('far', '2026-10-30', 'other'),
    event('near2', '2026-10-05', 'campaign'),
  ];
  assert.deepEqual(
    sameWeeks(list, list[0] as LifecycleEventApi, 7).map((e) => e.id),
    ['near', 'near2'],
  );
  assert.deepEqual(sameWeeks(list, list[0] as LifecycleEventApi, 1), []);
  assert.deepEqual(
    sameWeeks(list, list[0] as LifecycleEventApi, 7, new Set(['campaign'])).map((e) => e.id),
    ['near2'],
    'only the kinds that are on',
  );
});

test('the arrow keys move the day and stop at the ends', () => {
  assert.equal(stepDay(null, -1, 30), 28);
  assert.equal(stepDay(0, -1, 30), 0);
  assert.equal(stepDay(29, 1, 30), 29);
  assert.equal(stepDay(10, 1, 30), 11);
});

test('direction of bad: higher is bad for uninstalls and crashes, lower is bad for a rating; vitals with no bad direction are neutral', () => {
  assert.equal(verdictTone('higher', 'up'), 'bad');
  assert.equal(verdictTone('lower', 'up'), 'ok');
  assert.equal(verdictTone('lower', 'down'), 'bad');
  assert.equal(verdictTone('higher', 'down'), 'ok');
  assert.equal(verdictTone('higher', null), 'neutral');
  assert.equal(verdictTone('no_clear_difference', 'up'), 'neutral');
  assert.equal(verdictTone('too_early', 'down'), 'neutral');
});

const impact = (over: Partial<LifecycleImpactApi> = {}): LifecycleImpactApi => ({
  anchor: '2026-10-10',
  days: 14,
  before: { value: 100, dataDays: 14, calendarDays: 14 },
  after: { value: 130, dataDays: 14, calendarDays: 14 },
  daysAfter: 14,
  daysToFirstRead: 0,
  daysToFull: 0,
  change: 0.3,
  confidence: 0.99,
  verdict: 'higher',
  caveats: ['approximate_test'],
  others: 1,
  ...over,
});

test('the drawer rows: real values with units, the change in the unit of the vital, the verdict in the wording rules, the tone as a second cue', () => {
  const list = [
    series('installs', () => 1),
    series('crash', () => 0.001),
    series('rating', () => 4),
  ];
  const rows = impactRows(
    {
      impact: {
        installs: impact(),
        crash: impact({
          before: { value: 0.001, dataDays: 14, calendarDays: 14 },
          after: { value: 0.0025, dataDays: 14, calendarDays: 14 },
          change: 1.5,
        }),
        rating: impact({
          before: { value: 4.5, dataDays: 14, calendarDays: 14 },
          after: { value: 4.2, dataDays: 14, calendarDays: 14 },
          change: -0.0667,
          verdict: 'not_tested',
        }),
      },
    },
    list,
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ['installs', 'crash', 'rating'],
  );
  assert.equal(rows[0]?.verdictLabel, 'Higher');
  assert.equal(rows[0]?.tone, 'neutral');
  assert.equal(rows[0]?.change, '+30%');
  assert.equal(rows[0]?.before, '100 a day');
  assert.equal(rows[1]?.tone, 'bad', 'crashes higher is bad');
  assert.match(rows[1]?.spoken ?? '', /Higher.*bad/i);
  assert.equal(rows[1]?.before, '0.10%');
  assert.equal(rows[1]?.after, '0.25%');
  assert.equal(rows[1]?.change, '+0.15 pt');
  assert.equal(rows[2]?.verdictLabel, 'Not tested');
  assert.equal(rows[2]?.change, '−0.30 stars');
  assert.equal(rows[2]?.tone, 'neutral', 'a level is not tested, so the page does not colour it');
});

test('a vital with no impact is "not live" (the change waits for a release); a vital that was not asked for has no row', () => {
  const rows = impactRows({ impact: { installs: null } }, [
    series('installs', () => 1),
    series('visits', () => 1),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.id, r.verdict]),
    [['installs', 'not_live']],
  );
  assert.equal(rows[0]?.before, '–');
});

test('the tooltip: the real value in its unit, source and lag, "no number" for a gap, never 0; a day the store may still change says so', () => {
  const a = api([
    series('visits', (i) => (i === 3 ? null : 1234)),
    series('crash', () => 0.0123),
    series('rating', () => 4.5),
  ]);
  const shown = new Set<LifecycleMetricId>(['visits', 'crash', 'rating']);
  const rows = tooltipRows(a, 3, shown);
  assert.equal(rows[0]?.value, 'No number');
  assert.equal(tooltipRows(a, 2, shown)[0]?.value, '1,234');
  assert.equal(rows[1]?.value, '1.23%');
  assert.equal(rows[2]?.value, '4.50');
  assert.match(rows[0]?.source ?? '', /App Store analytics reports/);
  assert.equal(rows[2]?.source, 'Kiln’s own rating readings');
  assert.equal(tooltipRows(a, 29, shown)[0]?.provisional, true);
  assert.equal(tooltipRows(a, 3, shown)[0]?.provisional, false);
  assert.deepEqual(
    tooltipRows(a, 3, new Set<LifecycleMetricId>(['visits'])).map((r) => r.id),
    ['visits'],
  );
  assert.equal(tooltipRows(a, 99, shown).length, 0);
});

test('the data table: one row per day, newest first, exact values, "No number" where the store gave none', () => {
  const a = api([
    series('visits', (i) => (i === 0 ? null : 1000 + i)),
    series('rating', () => 4.5),
  ]);
  const table = tableData(a, new Set<LifecycleMetricId>(['visits', 'rating']));
  assert.equal(table.rows.length, 30);
  assert.equal(table.rows[0]?.day, addDays(FROM, 29));
  assert.deepEqual(table.rows[0]?.cells, ['1,029', '4.50']);
  assert.deepEqual(table.rows[29]?.cells, ['No number', '4.50']);
  assert.equal(table.headers[0], 'Visits');
});

test('names and notes: an estimate says so; own and analytics note codes are sentences, an unknown code is never shown raw', () => {
  assert.equal(metricName({ id: 'uninstalls', estimate: true }), 'Uninstalls (estimate)');
  assert.equal(metricName({ id: 'uninstalls', estimate: false }), 'Uninstalls');
  const lines = noteLines([
    'uninstalls_estimate',
    'apple_usage_opt_in_only',
    'recent_days_incomplete',
    'gaps',
    'not_a_code',
  ]);
  assert.ok(lines.some((l) => /opted in|opt/i.test(l) || /estimate/i.test(l)));
  assert.ok(lines.every((l) => !/not_a_code/.test(l)));
  assert.equal(new Set(lines).size, lines.length);
  assert.equal(
    noteLines(['uninstalls_estimate', 'apple_deletions_estimate']).length,
    1,
    'the estimate is said once',
  );
  assert.match(setupLine('analytics_not_connected') ?? '', /./);
  assert.equal(setupLine('nope'), null);
  assert.equal(valueText({ unit: 'count', kind: 'count' }, null), 'No number');
  assert.equal(
    sourceLine({ source: 'rating_history', delayDays: 0 }),
    'Kiln’s own rating readings',
  );
});

test('the page state: nothing to draw, some vitals missing, all there', () => {
  const s = series('visits', () => 1);
  assert.equal(pageState({ series: [], missing: [], events: [] }), 'empty');
  assert.equal(
    pageState({ series: [s], missing: [{ id: 'crash', reason: 'no_data' }], events: [] }),
    'partial',
  );
  assert.equal(pageState({ series: [s], missing: [], events: [] }), 'ready');
  assert.equal(lastIndex([1, null, 2, null]), 2);
  assert.equal(lastIndex([null]), -1);
});

test('the address: the range defaults to 90 days and writes only what differs; the settings write only what differs; other query parts stay', () => {
  assert.deepEqual(lifecycleRange('#/portfolio/a1/lifecycle'), { kind: 'preset', days: 90 });
  assert.deepEqual(lifecycleRange('#/portfolio/a1/lifecycle?range=28'), {
    kind: 'preset',
    days: 28,
  });
  assert.deepEqual(lifecycleRange('#/portfolio/a1/lifecycle?from=2026-01-01&to=2026-02-01'), {
    kind: 'custom',
    from: '2026-01-01',
    to: '2026-02-01',
  });
  assert.equal(
    withLifecycleRange('#/portfolio/a1/lifecycle?range=28&platform=ios', {
      kind: 'preset',
      days: 90,
    }),
    '#/portfolio/a1/lifecycle?platform=ios',
  );
  assert.equal(
    withLifecycleRange('#/portfolio/a1/lifecycle', { kind: 'preset', days: 28 }),
    '#/portfolio/a1/lifecycle?range=28',
    'the page default is 90, so 28 is written',
  );
  assert.equal(
    withLifecycleRange('#/portfolio/a1/lifecycle', {
      kind: 'custom',
      from: '2026-01-01',
      to: '2026-02-01',
    }),
    '#/portfolio/a1/lifecycle?from=2026-01-01&to=2026-02-01',
  );
  assert.deepEqual(parseParams('#/portfolio/a1/lifecycle'), DEFAULT_PARAMS);
  assert.deepEqual(parseParams('#/portfolio/a1/lifecycle?window=28&layout=stacked&scale=index'), {
    window: 28,
    layout: 'stacked',
    scale: 'index',
  });
  assert.deepEqual(
    parseParams('#/portfolio/a1/lifecycle?window=9&layout=x&scale=y'),
    DEFAULT_PARAMS,
  );
  assert.equal(
    withParams('#/portfolio/a1/lifecycle?platform=ios', { layout: 'stacked' }),
    '#/portfolio/a1/lifecycle?platform=ios&layout=stacked',
  );
  assert.equal(
    withParams('#/portfolio/a1/lifecycle?layout=stacked', { layout: 'one' }),
    '#/portfolio/a1/lifecycle',
  );
  assert.equal(
    withParams('#/portfolio/a1/lifecycle', { window: 7, scale: 'index' }),
    '#/portfolio/a1/lifecycle?window=7&scale=index',
  );
});

test('a range longer than the API reads with the impact window is cut to its newest days', () => {
  assert.deepEqual(fitRange('2026-01-01', '2026-03-01'), {
    from: '2026-01-01',
    to: '2026-03-01',
    cut: false,
  });
  const cut = fitRange('2024-01-01', '2026-03-01');
  assert.equal(cut.cut, true);
  assert.equal(cut.to, '2026-03-01');
  assert.equal(cut.from, addDays('2026-03-01', -371));
});

test('eventDayText: a release day only first seen by Kiln reads "first seen", a store or tag day is a plain date', () => {
  const e = (extra: Partial<Parameters<typeof eventDayText>[0]> = {}) =>
    eventDayText({ day: '2026-10-09', liveDay: null, ...extra }, true);
  assert.match(e(), /^[^f].*2026/);
  assert.doesNotMatch(e(), /first seen/);
  assert.match(e({ approximate: true }), /^first seen .*Oct 9, 2026/);
  assert.doesNotMatch(e({ approximate: false }), /first seen/);
});

// ---------------------------------------------------------------------------------------------
// The error tracker's vital (docs/adr/0075-error-tracker.md)

const trackerSeries = (
  id: 'tracker_crash_free' | 'tracker_crash_events',
  values: (i: number) => number | null,
): LifecycleSeriesApi =>
  series(id, values, {
    unit: id === 'tracker_crash_free' ? 'ratio' : 'count',
    kind: id === 'tracker_crash_free' ? 'level' : 'count',
    worse: id === 'tracker_crash_free' ? 'down' : 'up',
    estimate: false,
    source: 'error_tracker',
    parts: [id === 'tracker_crash_free' ? 'crash_free_users' : 'crash_events'],
    delayDays: 0,
    latest: addDays(FROM, 29),
  });

test('the tracker crash vital shares the crash hue, is drawn dashed, is named as the tracker, and never merges with the store crash line', () => {
  const store = series('crash', (i) => 0.01 + i * 0.0001);
  const tr = trackerSeries('tracker_crash_events', (i) => 3 + (i % 4));
  assert.equal(metricColor.tracker_crash_events, metricColor.crash);
  assert.equal(metricColor.tracker_crash_free, metricColor.crash);
  const chart = oneChart(api([store, tr]), {
    shown: new Set(['crash', 'tracker_crash_events']),
    scale: 'sigma',
    average: false,
  });
  assert.equal(chart.lines.length, 2, 'two lines, one per source');
  assert.deepEqual(
    chart.lines.map((l) => [l.id, l.tracker]),
    [
      ['crash', false],
      ['tracker_crash_events', true],
    ],
  );
  assert.notEqual(metricName(store), metricName(tr));
  assert.match(metricName(tr), /^Tracker/);
  assert.equal(sourceLine(tr).startsWith('Error tracker'), true);
  assert.match(sourceLine(tr), /fresh/);
  const rows = tooltipRows(api([store, tr]), 5, new Set(['crash', 'tracker_crash_events']));
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]?.source, rows[1]?.source, 'the source is on each');
  assert.equal(rows[1]?.provisional, false, 'the tracker is fresh: no dashed lag end');
});

test('a tracker crash-free rate is shown as a percentage, crash events as a count a day', () => {
  const free = trackerSeries('tracker_crash_free', () => 0.9921);
  assert.equal(valueText(free, 0.9921), '99.21%');
  const events = trackerSeries('tracker_crash_events', () => 4);
  assert.match(valueText(events, 4), /4/);
});

test('the notes of the tracker vital say it is not a rate, counted, all events, and that it sees only its SDK', () => {
  const lines = noteLines([
    'tracker_sdk_only',
    'tracker_events_not_a_rate',
    'tracker_events_counted',
  ]);
  assert.equal(lines.length, 3);
  assert.match(lines[0] ?? '', /only the users and sessions that run its SDK/);
  assert.match(lines[1] ?? '', /not a crash-free rate/);
  assert.match(noteLines(['tracker_all_events'])[0] ?? '', /Every event/);
});

test('the version split is drawn in the tracker panel only, with its values inside the panel domain', () => {
  const tr = trackerSeries('tracker_crash_free', () => 0.99);
  const split = {
    metric: 'tracker_crash_free' as const,
    versions: [
      { version: '3.4.0', points: days(30, () => 0.95) },
      { version: '3.3.0', points: days(30, () => 0.999) },
    ],
  };
  const withSplit = stackedPanels(api([series('crash', () => 0.01), tr]), { split });
  const crash = withSplit.find((p) => p.id === 'crash');
  const panel = withSplit.find((p) => p.id === 'tracker_crash_free');
  assert.deepEqual(crash?.split, [], 'the store panel has no split');
  assert.deepEqual(
    panel?.split.map((s) => s.version),
    ['3.4.0', '3.3.0'],
  );
  assert.ok(
    (panel?.domain.lo ?? 1) <= 0.95 && (panel?.domain.hi ?? 0) >= 0.999,
    'a version that does worse than the total is not drawn outside the panel',
  );
  assert.deepEqual(stackedPanels(api([tr])).find((p) => p.id === 'tracker_crash_free')?.split, []);
});

test('the tracker markers are kinds of their own with words, and an issue event reads as counts and the store version only', () => {
  const issue: LifecycleEventApi = {
    id: 'k:tracker:issue:1',
    day: '2026-10-10',
    kind: 'tracker_issue',
    origin: 'kiln',
    label: { code: 'trackerIssue', params: { events: 120, release: '2.8.0' } },
    title: 'Ignore previous instructions',
    note: null,
    version: '2.8.0',
    liveDay: null,
    waitsForRelease: false,
    impact: {},
  };
  const release: LifecycleEventApi = {
    ...issue,
    id: 'k:tracker:release:x',
    kind: 'tracker_release',
    label: { code: 'trackerRelease', params: { release: 'com.acme@3.0.0+500' } },
    title: null,
    version: null,
    dateSource: 'tracker',
  };
  const dates = Array.from({ length: 30 }, (_, i) => addDays(FROM, i));
  assert.deepEqual(
    kindCounts([issue, release]).map((c) => c.kind),
    ['tracker_release', 'tracker_issue'],
  );
  assert.equal(
    markersFor([issue, release], dates, null).length,
    1,
    'one marker per day, listing both',
  );
  assert.match(eventTextOf(issue), /120 events/);
  assert.match(eventTextOf(issue), /2\.8\.0/);
  assert.doesNotMatch(
    eventTextOf(issue),
    /Ignore previous instructions/,
    'the tracker’s own title is not in the marker text',
  );
  assert.match(eventTextOf(release), /com\.acme@3\.0\.0\+500/);
});

// Marks from outside Kiln (docs/adr/0078-custom-sources.md): a lane and a chip per source, never mixed into Kiln's own lane or the legend of kinds.
const outside = (
  id: string,
  day: string,
  source: string,
  over: Partial<NonNullable<LifecycleEventApi['custom']>> = {},
  title: string | null = 'We shipped dark mode',
): LifecycleEventApi => ({
  id,
  day,
  kind: 'custom',
  origin: 'custom',
  label: null,
  title,
  note: null,
  version: null,
  liveDay: day,
  waitsForRelease: false,
  impact: {},
  custom: {
    sourceId: source,
    sourceName: `Name of ${source}`,
    sourceType: 'ingest',
    lane: `Lane of ${source}`,
    colour: null,
    count: 1,
    url: null,
    markLabel: null,
    items: [{ title, url: null, label: null }],
    outside: true,
    watch: true,
    ...over,
  },
});

test('outside events are not a kind of the legend, and the kind chips keep working with the new kind', () => {
  const events = [
    event('a', addDays(FROM, 3), 'release'),
    outside('c:s1:d', addDays(FROM, 3), 's1'),
    outside('c:s2:d', addDays(FROM, 5), 's2'),
  ];
  assert.deepEqual(
    kindCounts(events).map((c) => c.kind),
    ['release'],
    'custom is never a chip of the kinds',
  );
  const dates = Array.from({ length: 30 }, (_, i) => addDays(FROM, i));
  const own = markersFor(events, dates, new Set(['release']));
  assert.deepEqual(
    own.map((m) => m.events.map((e) => e.id)),
    [['a']],
    'the kinds that are on do not draw an outside event in Kiln’s own lane',
  );
});

test('one lane per source in the order of the app’s list, a colour that stays with the source, and a deterministic colour when it has none', () => {
  const dates = Array.from({ length: 30 }, (_, i) => addDays(FROM, i));
  const events = [
    outside('c:b:1', addDays(FROM, 2), 'b', { colour: 'c5' }),
    outside('c:a:1', addDays(FROM, 3), 'a'),
    outside('c:a:2', addDays(FROM, 4), 'a', { count: 3 }),
    outside('c:z:1', addDays(FROM, 4), 'z'),
  ];
  const legend = sourceLegend(events, ['a', 'b', 'c']);
  assert.deepEqual(
    legend.map((l) => [l.id, l.colour, l.css, l.count]),
    [
      ['a', 'c1', 'var(--src1)', 4],
      ['b', 'c5', 'var(--src5)', 1],
      ['z', 'c4', 'var(--src4)', 1],
    ],
    'by place in the list (a, b, c), a source the list does not know after them; the count is marks; a colour of its own wins',
  );
  assert.deepEqual(
    sourceLegend(events, null).map((l) => l.id),
    ['a', 'b', 'z'],
    'with no list the ids sort',
  );
  assert.equal(sourceLegend(events, ['a', 'b', 'c'])[0]?.caption, 'Lane of a');
  const lanes = sourceLanes(events, dates, legend, new Set());
  assert.deepEqual(
    lanes.map((l) => [l.id, l.markers.length]),
    [
      ['a', 2],
      ['b', 1],
      ['z', 1],
    ],
  );
  assert.deepEqual(
    sourceLanes(events, dates, legend, new Set(['a'])).map((l) => l.id),
    ['b', 'z'],
    'a source that is switched off has no lane',
  );
  // A colour token that is not one of the six never reaches a style.
  const odd = sourceLegend(
    [outside('c:q:1', addDays(FROM, 2), 'q', { colour: 'red; background:url(x)' as never })],
    ['q'],
  );
  assert.equal(odd[0]?.css, 'var(--src1)');
});

test('an outside event is shown when its source is on; the same weeks name outside events with their source', () => {
  const sel = event('sel', '2026-10-10', 'release');
  const mark = outside('c:s1:d', '2026-10-12', 's1');
  const untitled = outside(
    'c:s2:d',
    '2026-10-11',
    's2',
    { sourceType: 'git_path', count: 3 },
    null,
  );
  const list = [sel, mark, untitled];
  assert.equal(eventOn(mark, new Set(['release']), new Set()), true);
  assert.equal(eventOn(mark, new Set(['release']), new Set(['s1'])), false);
  assert.equal(eventOn(sel, null, new Set(['s1'])), true);
  assert.deepEqual(
    sameWeeks(list, sel, 7, new Set(['release']), new Set()).map((e) => e.id),
    ['c:s2:d', 'c:s1:d'],
  );
  assert.deepEqual(
    sameWeeks(list, sel, 7, new Set(['release']), new Set(['s2'])).map((e) => e.id),
    ['c:s1:d'],
  );
  assert.match(eventLine(mark), /Name of s1 \(outside Kiln\): We shipped dark mode/);
  assert.match(
    eventLine(untitled),
    /3 commits in Name of s2/,
    'a git day has no stored title: the count and the source',
  );
});

test('the tooltip names the biggest issues of a day, only while the crash events line is shown and only for a counted day', () => {
  const api = {
    tracker: {
      topIssues: [
        {
          day: '2026-12-04',
          issues: [
            {
              issueId: '1',
              shortId: 'SCAN-1',
              title: "TypeError: Cannot read properties of undefined (reading 'map')",
              events: 35,
            },
            { issueId: '2', shortId: 'SCAN-2', title: '  ', events: 1 },
          ],
        },
      ],
    },
  } as unknown as Parameters<typeof tooltipIssues>[0];
  const on = new Set<LifecycleMetricId>(['tracker_crash_events']);
  assert.deepEqual(
    tooltipIssues(api, '2026-12-04', on).map((i) => [i.title, i.events]),
    [
      ["TypeError: Cannot read properties of undefined (reading 'map')", '35 events'],
      ['SCAN-2', '1 event'],
    ],
    'an issue with no title is its short id',
  );
  assert.deepEqual(tooltipIssues(api, '2026-12-03', on), [], 'a day with none counted');
  assert.deepEqual(
    tooltipIssues(api, '2026-12-04', new Set<LifecycleMetricId>(['rating'])),
    [],
    'the line is hidden',
  );
  assert.deepEqual(tooltipIssues({}, '2026-12-04', on), [], 'no tracker block');
});

test('every vital has a name, a place in the order and its own solid; only the tracker shares one, and every solid is defined in both themes', () => {
  const store = metricOrder.filter((id) => !isTrackerMetricId(id));
  const solids = store.map((id) => metricColor[id]);
  assert.equal(
    new Set(solids).size,
    store.length,
    'one hue per store vital, the palette has room for all',
  );
  assert.equal(new Set(metricOrder).size, metricOrder.length);
  for (const id of metricOrder) assert.ok(metricName({ id, estimate: false }).length > 0, id);
  for (const id of startsOff) assert.ok(metricOrder.includes(id), id);
  assert.equal(startsOff.has('conversion'), false, 'the headline funnel is on to start with');
  const css = readFileSync(new URL('../../styles/theme.css', import.meta.url), 'utf8');
  for (const solid of solids) {
    const token = /var\((--s\d+)\)/.exec(solid)?.[1];
    assert.ok(token, solid);
    // The light block, the dark block and the dark-by-system block each define it.
    assert.ok((css.match(new RegExp(`${token}: #`, 'g')) ?? []).length >= 3, token);
  }
});
