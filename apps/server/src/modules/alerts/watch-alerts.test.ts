import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alertDef, alertsFromEvent, resolveParams } from './catalog.ts';
import { alertGuide } from './email.ts';
import { alertText } from './text.ts';

/** The alert family of watches (docs/adr/0077-watches.md): `watch.verdict_worse` and the good-news `watch.verdict_better`, both from the event `watch.verdict`. */

const event = (metrics: unknown[], over: Record<string, unknown> = {}) => ({
  type: 'watch.verdict',
  workspaceId: 'w1',
  subject: { appId: 'a1' },
  createdAt: Date.parse('2026-11-20T10:00:00Z'),
  payload: {
    appId: 'a1',
    platform: 'ios',
    watchId: 'wt1',
    days: 14,
    early: false,
    liveDay: '2026-11-06',
    overall: 'lower',
    mixed: false,
    overlapCount: 0,
    subjects: 1,
    subjectKind: 'release',
    version: '3.4.0',
    metrics,
    ...over,
  },
});
const ids = (e: ReturnType<typeof event>, params?: Record<string, number>) =>
  alertsFromEvent(e, params ? () => params : undefined).map((a) => a.def.id);

test('a vital that moved the wrong way raises the worse alert, good news the better one, never both', () => {
  const worse = event([
    { metric: 'installs', verdict: 'lower', tone: 'bad', change: -0.22 },
    { metric: 'rating', verdict: 'higher', tone: 'good', change: 0.3 },
  ]);
  assert.deepEqual(ids(worse), ['watch.verdict_worse']);
  const better = event([{ metric: 'installs', verdict: 'higher', tone: 'good', change: 0.3 }]);
  assert.deepEqual(ids(better), ['watch.verdict_better']);
  assert.deepEqual(ids(event([])), []);
  assert.deepEqual(
    ids(event([{ metric: 'installs', verdict: 'no_clear_change', tone: null, change: 0 }])),
    [],
  );
});

test('the data is ids, days, a verdict and a change: no title, no text, no cause', () => {
  const [a] = alertsFromEvent(
    event([
      { metric: 'installs', verdict: 'lower', tone: 'bad', change: -0.12 },
      { metric: 'tracker_crash_events', verdict: 'higher', tone: 'bad', change: null },
    ]),
  );
  assert.deepEqual(a?.data, {
    appId: 'a1',
    platform: 'ios',
    watchId: 'wt1',
    days: 14,
    early: false,
    liveDay: '2026-11-06',
    subjectKind: 'release',
    version: '3.4.0',
    overlapCount: 0,
    lead: 'tracker_crash_events',
    leadVerdict: 'higher',
    change: null,
    count: 2,
    metrics: 'installs,tracker_crash_events',
  });
});

test('the smallest move that counts is a parameter of each type; a move under it raises nothing', () => {
  const small = event([{ metric: 'installs', verdict: 'lower', tone: 'bad', change: -0.05 }]);
  assert.deepEqual(ids(small), [], 'the default is 10%');
  assert.deepEqual(ids(small, { minChange: 4 }), ['watch.verdict_worse']);
  const def = alertDef('watch.verdict_worse');
  assert.deepEqual(
    def && resolveParams(def, { minChange: 1 }),
    { minChange: 2 },
    'kept inside 2 to 100',
  );
});

test('dedupe is one alert per watch and checkpoint; the better type is off by default and the worse one is in the app', () => {
  const worse = alertDef('watch.verdict_worse');
  const better = alertDef('watch.verdict_better');
  assert.equal(worse?.dedupeKey({ watchId: 'wt1', days: 14 }), 'watch.verdict_worse:wt1:14');
  assert.notEqual(
    worse?.dedupeKey({ watchId: 'wt1', days: 14 }),
    worse?.dedupeKey({ watchId: 'wt1', days: 28 }),
  );
  assert.deepEqual(worse?.defaultChannels, ['in_app']);
  assert.deepEqual(better?.defaultChannels, []);
  assert.equal(worse?.severity, 'warning');
  assert.equal(better?.severity, 'info');
  assert.equal(worse?.audience, 'analytics.read');
});

test('the sentences are a reading, never a cause, in every language, and say when another change overlaps', () => {
  const data = {
    appId: 'a1',
    lead: 'installs',
    leadVerdict: 'lower',
    change: -0.22,
    liveDay: '2026-11-06',
    days: 14,
    count: 1,
    overlapCount: 0,
  };
  for (const locale of ['en', 'de', 'es', 'fr']) {
    for (const type of ['watch.verdict_worse', 'watch.verdict_better']) {
      const plain = alertText(type, data, locale);
      const overlapped = alertText(type, { ...data, overlapCount: 2 }, locale);
      assert.ok(plain && overlapped, `${type} ${locale}`);
      assert.notEqual(plain.body, overlapped.body, `${type} ${locale}: the overlap is said`);
      for (const s of [plain.title, plain.body, overlapped.body]) {
        assert.doesNotMatch(s, /\{\{|undefined|\bnull\b|NaN/, `${type} ${locale}`);
        assert.doesNotMatch(s, /\b(caused|because of|worked|proves?)\b/i, `${type} ${locale}`);
      }
    }
  }
  const en = alertText('watch.verdict_worse', data, 'en');
  assert.match(en?.body ?? '', /moved lower/);
  assert.match(en?.body ?? '', /22/);
  assert.match(en?.body ?? '', /not a cause/);
  // A zero before has no relative change: the sentence says so instead of a number.
  const zero = alertText(
    'watch.verdict_worse',
    { ...data, lead: 'tracker_crash_events', leadVerdict: 'higher', change: null },
    'en',
  );
  assert.match(zero?.body ?? '', /from none/);
  assert.match(zero?.title ?? '', /error tracker/);
});

test('the email and the inbox open the Lifecycle page of the app', () => {
  const guide = alertGuide('watch.verdict_worse', { appId: 'a1', appName: 'Notes' }, 'en');
  assert.equal(guide.primary?.path, '#/portfolio/a1/lifecycle');
  assert.match(guide.primary?.label ?? '', /lifecycle/i);
});
