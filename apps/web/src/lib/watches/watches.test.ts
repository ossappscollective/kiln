import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useLocale } from '../i18n/test-setup.ts';
import {
  caveatLines,
  checkpointsLine,
  eventForWatch,
  latestCheckpoint,
  metricChangeText,
  metricSourceText,
  metricTone,
  metricValueText,
  overallText,
  overallTone,
  overlapText,
  type ReportedWatchApi,
  reportRow,
  spokenVerdict,
  statusText,
  stripOrder,
  stripSplit,
  subjectText,
  verdictText,
  waitingText,
  type WatchApi,
  type WatchCheckpointApi,
  type WatchMetricApi,
  watchForEvent,
  watchHref,
  watchMetricName,
  watchParam,
  watchTitle,
} from './watches.ts';

const metric = (over: Partial<WatchMetricApi> = {}): WatchMetricApi => ({
  metric: 'installs',
  kind: 'count',
  verdict: 'lower',
  tone: 'bad',
  before: 100,
  after: 76,
  change: -0.24,
  confidence: 0.99,
  beforeDays: 14,
  afterDays: 14,
  source: 'apple_analytics',
  delayDays: 3,
  caveats: [],
  ...over,
});
const checkpoint = (over: Partial<WatchCheckpointApi> = {}): WatchCheckpointApi => ({
  days: 14,
  windowDays: 14,
  early: false,
  overall: 'lower',
  mixed: false,
  overlapped: false,
  overlapCount: 0,
  overlaps: [],
  metrics: [metric()],
  readDay: '2026-11-20',
  lagDays: 3,
  ...over,
});
const watch = (over: Partial<WatchApi> = {}): WatchApi => ({
  id: 'w1',
  appId: 'a1',
  platform: 'ios',
  status: 'following',
  liveDay: '2026-11-06',
  next: { days: 28, waitingUntil: '2026-12-04' },
  overall: 'lower',
  subjects: [
    {
      kind: 'release',
      key: 'k:release:r1',
      day: '2026-11-06',
      title: null,
      label: { code: 'release', params: { version: '3.4.0' } },
      version: '3.4.0',
      sourceId: null,
      waitsForRelease: false,
    },
  ],
  checkpoints: [checkpoint()],
  dismissed: null,
  createdAt: 1,
  ...over,
});

test('the chips: the overall reading says better or worse, the vitals say higher or lower, both with a tone and never colour alone', () => {
  assert.deepEqual(
    (['higher', 'lower', 'no_clear_change', 'not_enough_data'] as const).map(overallText),
    ['Better', 'Worse', 'No clear change', 'Not enough data'],
  );
  assert.deepEqual(
    (['higher', 'lower', 'no_clear_change', 'not_enough_data'] as const).map(verdictText),
    ['Higher', 'Lower', 'No clear change', 'Not enough data'],
  );
  assert.equal(overallTone('lower'), 'bad');
  assert.equal(overallTone('lower', true), 'warn', 'something better too: a warning, not an alarm');
  assert.equal(overallTone('higher'), 'ok');
  assert.equal(overallTone('no_clear_change'), 'neutral');
  assert.equal(overallTone('not_enough_data'), 'info');
  assert.deepEqual(
    [metricTone('bad'), metricTone('good'), metricTone(null)],
    ['bad', 'ok', 'neutral'],
  );
  assert.match(spokenVerdict('lower', 'bad'), /Lower: .*bad/i);
  assert.equal(spokenVerdict('no_clear_change', null), 'No clear change');
});

test("a subject is a person's title as written, a Kiln change from its label, or a generic change with its kind", () => {
  assert.equal(
    subjectText({
      kind: 'release',
      title: null,
      label: { code: 'release', params: { version: '3.4.0' } },
    }),
    'Version 3.4.0 released',
  );
  assert.equal(
    subjectText({ kind: 'campaign', title: 'Spring campaign', label: null }),
    'Spring campaign',
  );
  assert.equal(subjectText({ kind: 'campaign', title: null, label: null }), 'Campaign');
  // A mark from outside Kiln (docs/adr/0078-custom-sources.md): named by its source, never the fallback "A change (custom)"; the source's name is text from outside.
  assert.equal(
    subjectText({
      kind: 'custom',
      title: 'We shipped dark mode',
      label: { code: 'customMark', params: { source: 'Website', count: 2 } },
    }),
    'Outside Kiln: Website',
  );
  assert.equal(subjectText({ kind: 'custom', title: null, label: null }), 'Outside Kiln');
  assert.equal(
    overlapText(
      checkpoint({
        overlapped: true,
        overlapCount: 1,
        overlaps: [
          {
            kind: 'custom',
            key: 'c:s1:2026-11-09',
            day: '2026-11-09',
            title: null,
            label: { code: 'customMark', params: { source: 'Blog', count: 1 } },
          },
        ],
      }),
    ),
    'Overlapped by Outside Kiln: Blog: the numbers cannot tell the changes apart.',
  );
  // A kind of change a later source brings has no words yet: it is named as a change with its kind, never left blank.
  assert.equal(
    subjectText({ kind: 'website_commit', title: null, label: null }),
    'A change (website_commit)',
  );
  assert.equal(
    subjectText({ kind: 'website_commit', title: 'Landing page', label: null }),
    'Landing page',
  );
  const w = watch({
    subjects: [...watch().subjects, { ...watch().subjects[0]!, key: 'k:step:s1' }],
  });
  assert.match(watchTitle(w), /and 1 more change$/);
  assert.equal(watchTitle(watch({ subjects: [] })), 'A change');
  // A mark from outside Kiln never takes the title of a watch that also holds a change of Kiln's own.
  const post = {
    ...watch().subjects[0]!,
    kind: 'custom',
    key: 'c:s1:2026-11-10',
    title: null,
    label: { code: 'customMark', params: { source: 'Social posts', count: 1 } },
  };
  const mixed = watchTitle(watch({ subjects: [post, watch().subjects[0]!] }));
  assert.doesNotMatch(mixed, /Social posts/);
  assert.match(mixed, /and 1 more change$/);
});

test('where a watch stands: waiting for the release, waiting for data until a day, reading soon, finished, dismissed', () => {
  assert.equal(
    statusText(watch({ status: 'waiting_release', liveDay: null, next: null })),
    'Waits for the release that carries it',
  );
  assert.match(statusText(watch()), /Day 28: waiting for data until/);
  assert.equal(statusText(watch({ next: { days: 14, waitingUntil: null } })), 'Day 14: read soon');
  assert.equal(statusText(watch({ next: null })), 'Being followed');
  assert.equal(statusText(watch({ status: 'finished', next: null })), 'All three readings are in');
  assert.equal(statusText(watch({ status: 'dismissed', next: null })), 'Dismissed');
});

test('numbers: a missing number is a dash, a count is a daily average, a zero before has no percentage, rates move in points and ratings in stars', () => {
  assert.equal(metricValueText('installs', null), '–');
  assert.match(metricValueText('installs', 1234), /1,234 a day/);
  assert.equal(metricValueText('rating', 4.3), '4.30');
  assert.match(metricChangeText(metric()), /^−24(\.0)?%$/);
  assert.equal(metricChangeText(metric({ before: 0, after: 12, change: null })), 'from none');
  assert.equal(metricChangeText(metric({ before: null, after: 12, change: null })), '–');
  assert.equal(
    metricChangeText(metric({ metric: 'crash', before: 0.01, after: 0.02, change: 1 })),
    '+1.00 pt',
  );
  assert.match(
    metricChangeText(metric({ metric: 'rating', before: 4.6, after: 4.3, change: -0.065 })),
    /−0\.30/,
  );
  assert.equal(watchMetricName('installs'), 'Installs');
  assert.equal(watchMetricName('followers'), 'followers');
});

test('every vital says where its numbers come from and how late they can be; store and tracker are never merged', () => {
  assert.match(metricSourceText(metric()), /3 days/);
  assert.notEqual(
    metricSourceText(metric({ source: 'apple_analytics' })),
    metricSourceText(metric({ source: 'error_tracker', delayDays: 0 })),
  );
  assert.equal(metricSourceText(metric({ source: null })), '');
});

test('another change in the same days is named and the sentence says the numbers cannot tell them apart', () => {
  const c = checkpoint({
    overlapped: true,
    overlapCount: 3,
    overlaps: [
      { kind: 'campaign', key: 'm:1', day: '2026-11-08', title: 'Spring campaign', label: null },
      { kind: 'feature', key: 'm:2', day: '2026-11-09', title: 'Dark mode', label: null },
      { kind: 'outage', key: 'm:3', day: '2026-11-10', title: 'Backend down', label: null },
    ],
  });
  assert.match(overlapText(c), /Overlapped by Spring campaign, Dark mode and 1 more/);
  assert.match(overlapText(c), /cannot tell the changes apart/);
  assert.equal(overlapText(checkpoint()), '');
  assert.match(
    overlapText({ ...c, overlapCount: 1, overlaps: c.overlaps.slice(0, 1) }),
    /^Overlapped by Spring campaign: /,
  );
});

test('caveats: each sentence once, unknown codes left out', () => {
  const lines = caveatLines([
    metric({ caveats: ['short_window', 'zero_baseline', 'who_knows'] }),
    metric({ caveats: ['short_window', 'level_by_step'] }),
  ]);
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => l.length > 10));
});

test('the strip: followed changes first (the one read soonest first), then finished ones newest first, dismissed ones never', () => {
  const list = [
    watch({ id: 'done-old', status: 'finished', liveDay: '2026-09-01', next: null }),
    watch({ id: 'later', next: { days: 14, waitingUntil: '2026-12-10' } }),
    watch({ id: 'dismissed', status: 'dismissed' }),
    watch({ id: 'done-new', status: 'finished', liveDay: '2026-10-01', next: null }),
    watch({ id: 'soon', next: { days: 7, waitingUntil: '2026-12-02' } }),
    watch({ id: 'waits', status: 'waiting_release', liveDay: null, next: null }),
  ];
  assert.deepEqual(
    stripOrder(list).map((w) => w.id),
    ['soon', 'later', 'waits', 'done-new', 'done-old'],
  );
});

test('the strip folds the watches that only wait into one line: those with a reading or finished stay rows', () => {
  const read = watch({ id: 'read', next: { days: 14, waitingUntil: '2026-12-10' } });
  const list = [
    watch({ id: 'w2', checkpoints: [], next: { days: 7, waitingUntil: '2026-12-11' } }),
    read,
    watch({ id: 'w1', checkpoints: [], next: { days: 7, waitingUntil: '2026-12-10' } }),
    watch({ id: 'done', status: 'finished', checkpoints: [], liveDay: '2026-10-01', next: null }),
  ];
  const split = stripSplit(list);
  assert.deepEqual(
    split.read.map((w) => w.id),
    ['read', 'done'],
  );
  assert.deepEqual(
    split.waiting.map((w) => w.id),
    ['w1', 'w2'],
  );
  assert.match(
    waitingText(split.waiting),
    /^2 changes are waiting for the store's data, first reading .*10/,
  );
  assert.equal(
    waitingText([watch({ checkpoints: [], next: null })]),
    "1 change is waiting for the store's data",
  );
  assert.deepEqual(stripSplit([]), { read: [], waiting: [] });
});

test('opening a watch: the change to select, the address, and the parameter of the link', () => {
  const w = watch();
  assert.equal(watchForEvent([w], 'k:release:r1')?.id, 'w1');
  assert.equal(watchForEvent([w], 'k:release:zz'), null);
  assert.equal(eventForWatch(w, new Set(['x', 'k:release:r1'])), 'k:release:r1');
  assert.equal(eventForWatch(w, new Set(['x'])), null, 'outside the range shown');
  assert.equal(watchHref('a 1', 'w1'), '#/portfolio/a%201/lifecycle?watch=w1');
  assert.equal(watchParam('#/portfolio/a1/lifecycle?range=90&watch=w1'), 'w1');
  assert.equal(watchParam('#/portfolio/a1/lifecycle'), null);
  assert.equal(
    watchParam('#/portfolio/a1/lifecycle?watch=<script>'),
    null,
    'a parameter that is not an id is ignored',
  );
  assert.equal(latestCheckpoint(watch({ checkpoints: [] })), null);
  assert.equal(
    latestCheckpoint(watch({ checkpoints: [checkpoint({ days: 7 }), checkpoint({ days: 14 })] }))
      ?.days,
    14,
  );
  assert.equal(
    checkpointsLine(
      watch({ checkpoints: [checkpoint({ days: 7, overall: 'higher' }), checkpoint()] }),
    ),
    '7 days after: Better · 14 days after: Worse',
  );
});

test('a report row: what changed, when, the reading, what moved and the overlap', () => {
  const r: ReportedWatchApi = {
    watchId: 'w1',
    liveDay: '2026-11-06',
    subjects: watch().subjects,
    checkpoint: checkpoint({
      overlapped: true,
      overlapCount: 1,
      overlaps: [
        { kind: 'feature', key: 'm:2', day: '2026-11-09', title: 'Dark mode', label: null },
      ],
      metrics: [
        metric(),
        metric({ metric: 'visits', verdict: 'no_clear_change', tone: null, change: 0 }),
      ],
    }),
  };
  const row = reportRow(r);
  assert.equal(row.title, 'Version 3.4.0 released');
  assert.equal(row.days, '14 days after');
  assert.equal(row.overall, 'lower');
  assert.equal(row.tone, 'bad');
  assert.deepEqual(row.moved.length, 1, 'only the vitals that moved');
  assert.match(row.moved[0] ?? '', /^Installs: Lower /);
  assert.match(row.overlap, /Dark mode/);
});

test('no sentence of the catalogs claims a cause, in any language: a watch is a reading', () => {
  const dir = fileURLToPath(new URL('../../../locales/watches/', import.meta.url));
  const bad =
    /\b(caused|because of|worked|proves?|due to|dank|verursacht|causó|causado|a causé|causé|gracias a|grâce à)\b/i;
  for (const lang of ['en', 'de', 'es', 'fr']) {
    const messages = JSON.parse(readFileSync(`${dir}${lang}.json`, 'utf8')) as Record<
      string,
      string
    >;
    assert.ok(Object.keys(messages).length > 50, lang);
    for (const [key, text] of Object.entries(messages))
      assert.doesNotMatch(text, bad, `${lang} ${key}`);
  }
});

test('the words exist in every language', () => {
  for (const lang of ['de', 'es', 'fr']) {
    useLocale(lang);
    assert.notEqual(overallText('lower'), 'Worse', lang);
    assert.notEqual(verdictText('higher'), 'Higher', lang);
    assert.doesNotMatch(statusText(watch()), /watches:|\{\{/, lang);
    assert.doesNotMatch(
      overlapText(
        checkpoint({
          overlapped: true,
          overlapCount: 1,
          overlaps: [{ kind: 'x', key: 'k', day: '2026-11-08', title: 'T', label: null }],
        }),
      ),
      /watches:|\{\{/,
      lang,
    );
  }
  useLocale('en');
});
