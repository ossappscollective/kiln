import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, type CustomSeriesApi, type LifecycleMetricId } from '@kiln/core';
import { formatDay } from '../analytics/analytics.ts';
import { useLocale } from '../i18n/test-setup.ts';
import {
  type LifecycleSeriesApi,
  normalise,
  oneChart,
  pageState,
  stackedPanels,
  tableData,
  tooltipRows,
} from './lifecycle.ts';
import {
  customSeriesOf,
  END_LABEL_NAME,
  isolatedDays,
  type OutsideApi,
  outsideAbout,
  outsideColour,
  outsideDates,
  outsideEndLabel,
  outsideIds,
  outsideLines,
  outsideName,
  outsideNotes,
  outsidePanels,
  outsideSummary,
  outsideTickText,
  outsideTooltipRows,
  pageStateWith,
  tableWithOutside,
} from './outside-series.ts';

const FROM = '2026-10-01';
const N = 30;
const store = (
  id: LifecycleMetricId,
  values: (i: number) => number | null,
  n = N,
): LifecycleSeriesApi => ({
  id,
  unit: 'count',
  kind: 'count',
  worse: null,
  estimate: false,
  source: 'apple_analytics',
  parts: ['product_page_views'],
  delayDays: 3,
  latest: addDays(FROM, n - 4),
  firstDay: FROM,
  lastDay: addDays(FROM, n - 1),
  days: n,
  gapDays: 0,
  notes: [],
  points: Array.from({ length: n }, (_, i) => ({ date: addDays(FROM, i), value: values(i) })),
});

const line = (
  sourceId: string,
  values: (i: number) => number | null,
  over: Partial<CustomSeriesApi> = {},
  n = N,
): CustomSeriesApi => {
  const points = Array.from({ length: n }, (_, i) => ({
    day: addDays(FROM, i),
    value: values(i),
  }));
  const last = [...points].reverse().find((p) => p.value !== null);
  return {
    id: `cs:${sourceId}`,
    sourceId,
    name: 'Followers',
    colour: null,
    unit: 'followers',
    type: 'ingest',
    points,
    latest: last ? { day: last.day, value: last.value as number } : null,
    days: points.filter((p) => p.value !== null).length,
    outside: true,
    ...over,
  };
};

const api = (series: LifecycleSeriesApi[], customSeries: CustomSeriesApi[]): OutsideApi => ({
  series,
  customSeries,
});
const all = new Set<LifecycleMetricId>(['visits', 'installs']);
const on = (...ids: string[]) => new Set(ids);

test('without an outside line, every function of the vitals gives exactly what it gave before', () => {
  const vitals = [store('visits', (i) => 100 + i), store('installs', (i) => 10 + (i % 3))];
  const bare = { series: vitals };
  const withNone = api(vitals, []);
  assert.deepEqual(customSeriesOf({}), []);
  assert.deepEqual(outsideIds(withNone), []);
  assert.deepEqual(
    oneChart(bare, { shown: all, scale: 'sigma', average: false }),
    oneChart(bare, { shown: all, scale: 'sigma', average: false, outside: [] }),
  );
  assert.deepEqual(tableWithOutside(withNone, all, on()), tableData(bare, all));
  assert.deepEqual(
    tableWithOutside(bare, all, on('cs:ghost')),
    tableData(bare, all),
    'a line that is not in the answer adds nothing',
  );
  assert.deepEqual(outsideTooltipRows(withNone, 3, { shown: on(), order: null }), []);
  assert.equal(
    pageStateWith({ ...bare, missing: [], events: [] }),
    pageState({ ...bare, missing: [], events: [] }),
  );
  assert.deepEqual(
    outsideDates(withNone),
    vitals[0]?.points.map((p) => p.date),
  );
});

test('an outside line is drawn on the same scale as the vitals: the same normalising function, sigma or index', () => {
  const followers = line('s1', (i) => 1000 + i * 5);
  const a = api([store('visits', (i) => 100 + i)], [followers]);
  const real = followers.points.map((p) => p.value);
  const sigma = outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'sigma' })[0];
  assert.deepEqual(sigma?.values, normalise(real, 'sigma'));
  assert.deepEqual(sigma?.real, real, 'the real numbers are kept for the tooltip and the table');
  const index = outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'index' })[0];
  assert.deepEqual(index?.values, normalise(real, 'index'));
  assert.ok(Math.abs((index?.values[0] ?? 0) - 100) < 5, 'an index of 100 for its first days');
  assert.equal(
    outsideLines(a, { shown: on(), order: null, scale: 'sigma' }).length,
    0,
    'a line switched off is not drawn',
  );
});

test('the outside line is never averaged, so a line with a number every few days is still drawn; one too sparse to set a scale says so instead of vanishing', () => {
  const sparse = line('s1', (i) => (i % 4 === 0 ? 500 + i : null));
  const a = api([store('visits', (i) => 100 + i)], [sparse]);
  const drawn = outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'sigma' })[0];
  assert.equal(drawn?.values.filter((v) => v !== null).length, sparse.days);
  assert.deepEqual(outsideNotes(a, { shown: on('cs:s1'), order: null, scale: 'sigma' }), []);
  // An index needs five numbers in the first fortnight (the rule of the vitals): four are too few, and the page says so.
  assert.equal(outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'index' }).length, 0);
  assert.deepEqual(outsideNotes(a, { shown: on('cs:s1'), order: null, scale: 'index' }), [
    'Followers: too few numbers in these days to put on this scale.',
  ]);
  assert.equal(
    outsidePanels(a, { shown: on('cs:s1'), order: null }).length,
    1,
    'its real numbers are always drawn in a panel',
  );
  const none = api([], [line('s2', () => null, { name: 'Stars' })]);
  assert.deepEqual(outsideNotes(none, { shown: on('cs:s2'), order: null, scale: 'sigma' }), [
    'Stars: no number in these days.',
  ]);
  assert.deepEqual(outsideNotes(none, { shown: on(), order: null, scale: 'sigma' }), []);
  assert.deepEqual(
    outsideNotes(a, { shown: on('cs:s1'), order: null, scale: null }),
    [],
    'the stacked layout has no scale to be too sparse for',
  );
});

test('a day with no number is a gap in the line, the real numbers, the table and the tooltip: never zero, never filled', () => {
  const gappy = line('s1', (i) => (i === 3 || i === 4 ? null : 100 + i));
  const a = api([store('visits', (i) => 50 + i)], [gappy]);
  const drawn = outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'sigma' })[0];
  assert.equal(drawn?.values[3], null);
  assert.equal(drawn?.values[4], null);
  assert.equal(drawn?.real[3], null);
  assert.ok(drawn?.values[2] !== null && drawn?.values[5] !== null);
  const panel = outsidePanels(a, { shown: on('cs:s1'), order: null })[0];
  assert.equal(panel?.values[3], null, 'a panel draws the real numbers, gaps included');
  assert.equal(
    outsideTooltipRows(a, 3, { shown: on('cs:s1'), order: null })[0]?.value,
    'No number',
  );
  const table = tableWithOutside(a, new Set<LifecycleMetricId>(['visits']), on('cs:s1'));
  const row = table.rows.find((r) => r.day === addDays(FROM, 3));
  assert.equal(row?.cells[1], 'No number');
  assert.notEqual(row?.cells[1], '0');
});

test('a line with no number in the range is not drawn (never a zero line); one day alone between gaps is a dot', () => {
  const empty = line('s1', () => null);
  const a = api([store('visits', (i) => 1 + i)], [empty]);
  assert.equal(outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'sigma' }).length, 0);
  assert.equal(outsidePanels(a, { shown: on('cs:s1'), order: null }).length, 0);
  assert.deepEqual(isolatedDays([1, null, 3, 4, null, 6, null, null, 9]), [0, 5, 8]);
  assert.deepEqual(isolatedDays([null, 5, null]), [1]);
  assert.deepEqual(isolatedDays([1, 2, 3]), []);
  assert.deepEqual(isolatedDays([7]), [0], 'a single day is a dot');
  assert.deepEqual(isolatedDays([]), []);
});

test('the chart domain holds the outside line too, so it is never drawn outside the plot', () => {
  const huge = line('s1', (i) => 100000 + i * 5000);
  const vitals = [store('visits', (i) => 100 + (i % 5))];
  const a = api(vitals, [huge]);
  const lines = outsideLines(a, { shown: on('cs:s1'), order: null, scale: 'sigma' });
  const without = oneChart({ series: vitals }, { shown: all, scale: 'sigma', average: false });
  const withLine = oneChart(a, {
    shown: all,
    scale: 'sigma',
    average: false,
    outside: lines.map((l) => l.values),
  });
  const top = Math.max(...(lines[0]?.values ?? []).filter((v): v is number => v !== null));
  assert.ok(withLine.domain.hi >= top, 'the top of the line is inside the domain');
  assert.ok(withLine.domain.hi >= without.domain.hi);
  assert.deepEqual(withLine.lines, without.lines, 'the vitals are the same lines');
  assert.equal(withLine.baseline, without.baseline);
});

test('stacked: a small panel per outside line, its real numbers on its own axis that follows its data (not forced to zero)', () => {
  const followers = line('s1', (i) => 12000 + i * 3);
  const a = api([store('visits', (i) => 100 + i)], [followers]);
  const panels = outsidePanels(a, { shown: on('cs:s1'), order: null });
  assert.equal(panels.length, 1);
  assert.deepEqual(
    panels[0]?.values,
    followers.points.map((p) => p.value),
  );
  assert.ok((panels[0]?.domain.lo ?? 0) > 11000, 'it follows its data: no zero base');
  assert.ok((panels[0]?.domain.hi ?? 0) >= 12000 + 29 * 3);
  // The vitals' panels are what they were.
  assert.deepEqual(
    stackedPanels(a, { shown: all }),
    stackedPanels({ series: a.series }, { shown: all }),
  );
});

test('the tooltip row is the real number with its unit, from outside Kiln; the unit and the name are only text', () => {
  const evil = line('s1', () => 1204, {
    name: '<img src=x onerror=alert(1)>',
    unit: '<b>fans</b>',
  });
  const a = api([store('visits', (i) => 100 + i)], [evil]);
  const row = outsideTooltipRows(a, 2, { shown: on('cs:s1'), order: null })[0];
  assert.equal(
    row?.value,
    '1,204 <b>fans</b>',
    'kept as the text it is; the screen draws it as text',
  );
  assert.equal(row?.name, '<img src=x onerror=alert(1)>');
  assert.equal(row?.source, 'Outside Kiln');
  assert.equal(row?.id, 'cs:s1');
  assert.equal(outsideName({ name: 'Followers' }), 'Followers (outside Kiln)');
  assert.equal(
    outsideTooltipRows(a, 99, { shown: on('cs:s1'), order: null }).length,
    0,
    'a day outside the range has no row',
  );
  // The row of a vital is untouched by the presence of a line.
  assert.deepEqual(tooltipRows(a, 2, all), tooltipRows({ series: a.series }, 2, all));
  const noUnit = line('s2', () => 7, { unit: null });
  assert.equal(
    outsideTooltipRows(api([], [noUnit]), 0, { shown: on('cs:s2'), order: null })[0]?.value,
    '7',
  );
});

test('the colour is the source token, else a stable pick by the place of its source in the app list (the same as the lanes)', () => {
  const own = line('s1', () => 1, { colour: 'c4' });
  const none = line('s2', () => 1, { colour: null });
  const a = api([], [own, none]);
  assert.equal(outsideColour(a, own, null), 'c4');
  assert.equal(outsideColour(a, none, ['s0', 's9', 's2']), 'c3', 'place 2 in the app list');
  assert.equal(outsideColour(a, none, ['s2']), 'c1');
  assert.equal(outsideColour(a, none, null), 'c2', 'with no list, by its place among the lines');
  const lines = outsideLines(a, {
    shown: on('cs:s1', 'cs:s2'),
    order: ['s1', 's2'],
    scale: 'sigma',
  });
  assert.deepEqual(
    lines.map((l) => l.color),
    ['var(--src4)', 'var(--src2)'],
  );
  // A token that is not one never reaches a style.
  const bad = line('s3', () => 1, { colour: 'red; background: url(x)' as never });
  assert.equal(outsideColour(api([], [bad]), bad, ['s3']), 'c1');
});

test('the table gains a column per shown outside line after the vitals, newest day first, in the unit of the line', () => {
  const followers = line('s1', (i) => 1000 + i);
  const a = api([store('visits', (i) => 100 + i)], [followers]);
  const table = tableWithOutside(a, new Set<LifecycleMetricId>(['visits']), on('cs:s1'));
  assert.equal(table.headers.length, 2);
  assert.equal(table.headers[1], 'Followers (outside Kiln)');
  assert.equal(table.rows[0]?.day, addDays(FROM, N - 1), 'newest first');
  assert.equal(table.rows[0]?.cells[1], '1,029 followers');
  assert.equal(table.rows[N - 1]?.cells[1], '1,000 followers');
  assert.equal(table.rows[0]?.cells.length, 2);
});

test('an app with no vital at all still has the days of its outside line, and the page is partial instead of empty', () => {
  const followers = line('s1', (i) => 10 + i);
  const a = api([], [followers]);
  assert.deepEqual(
    outsideDates(a),
    followers.points.map((p) => p.day),
  );
  assert.equal(pageStateWith({ ...a, missing: [], events: [] }), 'partial');
  assert.equal(
    pageStateWith({ series: [], customSeries: [line('s2', () => null)], missing: [], events: [] }),
    'empty',
  );
  assert.equal(pageStateWith({ series: [], missing: [], events: [] }), 'empty');
  const table = tableWithOutside(a, new Set(), on('cs:s1'));
  assert.equal(table.rows.length, N);
  assert.equal(table.rows[0]?.cells[0], '39 followers');
});

test('the about list says it is from outside Kiln, how many days have a number, and when the newest number is', () => {
  const ended = line('s1', (i) => (i < 20 ? 1000 + i : null), { type: 'json_url' });
  const a = api(
    [store('visits', (i) => 100 + i)],
    [ended, line('s2', () => null, { name: 'Stars', unit: null, type: 'ingest' })],
  );
  const about = outsideAbout(a, ['s1', 's2'], addDays(FROM, 25));
  assert.equal(about[0]?.origin, 'Outside Kiln · Number from a JSON address');
  assert.equal(about[0]?.days, '20 days with a number, 10 without.');
  assert.equal(
    about[0]?.latest,
    `Newest number: 1,019\u00a0followers on ${formatDay(addDays(FROM, 19), true)} (6 days ago).`,
  );
  assert.equal(about[0]?.color, 'var(--src1)');
  assert.equal(about[1]?.origin, 'Outside Kiln · Numbers pushed in or typed');
  assert.equal(about[1]?.latest, 'No number yet.');
  assert.equal(about[1]?.days, '0 days with a number, 30 without.');
  assert.match(
    about[0]?.summary ?? '',
    /Followers \(outside Kiln\): 20 days with a number, newest 1,019/,
  );
  assert.equal(
    outsideSummary(line('s3', () => null)),
    'Followers (outside Kiln): 0 days with a number, newest No number.',
  );
});

test('the label at the end of a line is cut so it fits, the full name stays everywhere else', () => {
  const long = 'A very long name for a follower count';
  const label = outsideEndLabel({ name: long });
  assert.ok(label.startsWith(`${long.slice(0, END_LABEL_NAME - 1)}…`));
  assert.ok(label.endsWith('(outside Kiln)'));
  assert.equal(outsideEndLabel({ name: 'Stars' }), 'Stars (outside Kiln)');
  assert.equal(outsideName({ name: long }), `${long} (outside Kiln)`);
  assert.equal(outsideTickText(12500), '12.5K');
});

test('every sentence about an outside line exists in every language', () => {
  const followers = line('s1', (i) => 1000 + i);
  const a = api([store('visits', (i) => 100 + i)], [followers]);
  for (const lang of ['de', 'es', 'fr']) {
    useLocale(lang);
    const texts = [
      outsideName({ name: 'X' }),
      outsideSummary(followers),
      outsideTooltipRows(a, 1, { shown: on('cs:s1'), order: null })[0]?.source ?? '',
      ...Object.values(outsideAbout(a, null, addDays(FROM, 40))[0] ?? {}).map(String),
      tableWithOutside(a, new Set<LifecycleMetricId>(['visits']), on('cs:s1')).headers.join(' '),
    ];
    for (const text of texts)
      assert.doesNotMatch(text, /lifecycle:|sources:|\{\{/, `${lang}: ${text}`);
    assert.notEqual(outsideName({ name: 'X' }), 'X (outside Kiln)', lang);
    assert.notEqual(
      outsideAbout(a, null, FROM)[0]?.days,
      '30 days with a number, 0 without.',
      lang,
    );
  }
  useLocale('en');
});
