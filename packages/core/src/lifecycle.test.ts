import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from './analytics.ts';
import {
  isLifecycleMetricId,
  lifecycleDefsFor,
  lifecycleMetricIds,
  lifecycleMetricsFrom,
  lifecycleValue,
  MIN_RATING_SAMPLE,
  type ReviewDay,
  ratingShiftEvents,
  reviewSpikeEvents,
  SHIFT_DAYS,
  SPIKE_BASELINE_DAYS,
  shiftBlockOf,
} from './lifecycle.ts';
import { isManualEventKind, timelineEventKinds } from './timeline-events.ts';

const series = (id: string, from: string, values: (number | null)[]) => ({
  id,
  points: values.map((value, i) => ({ date: addDays(from, i), value })),
});

test('the new manual kinds are open and the derived ones are Kiln kinds', () => {
  for (const kind of ['campaign', 'feature', 'outage', 'ad_campaign', 'other'])
    assert.equal(isManualEventKind(kind), true, kind);
  for (const kind of ['review_spike', 'rating_shift', 'release'])
    assert.equal(isManualEventKind(kind), false, kind);
  assert.ok((timelineEventKinds as readonly string[]).includes('review_spike'));
  assert.equal(isLifecycleMetricId('crash'), true);
  assert.equal(isLifecycleMetricId('sessions'), true);
  assert.equal(isLifecycleMetricId('sales_units'), false);
});

test('apple vitals: visits, installs, deletions as an estimate, crashes over sessions; a vital without a day is left out', () => {
  const metrics = lifecycleMetricsFrom({
    family: 'apple',
    series: [
      series('product_page_views', '2026-11-01', [100, null, 120]),
      series('downloads_first_time', '2026-11-01', [10, 11, 12]),
      series('deletions', '2026-11-01', [3, null, null]),
      series('crashes', '2026-11-01', [null, 4, null]),
      series('sessions', '2026-11-01', [1000, 800, 900]),
    ],
    rating: new Map([['2026-11-02', 4.4]]),
  });
  assert.deepEqual(
    metrics.map((m) => m.id),
    ['visits', 'installs', 'conversion', 'sessions', 'uninstalls', 'crash', 'rating'],
  );
  const by = (id: string) => metrics.find((m) => m.id === id);
  assert.equal(by('uninstalls')?.estimate, true);
  assert.deepEqual(by('uninstalls')?.notes, ['uninstalls_estimate']);
  assert.equal(by('crash')?.kind, 'ratio');
  // A day with sessions and no crash numbers is a gap, not a zero rate.
  const crash = by('crash');
  assert.ok(crash);
  assert.equal(lifecycleValue(crash, '2026-11-01'), null);
  assert.equal(lifecycleValue(crash, '2026-11-02'), 4 / 800);
  assert.equal(lifecycleValue(crash, '2026-11-03'), null);
  // A day with no visits is not in the map at all.
  const visits = by('visits');
  assert.equal(visits?.values.has('2026-11-02'), false);
  assert.equal(visits ? lifecycleValue(visits, '2026-11-02') : 0, null);
  assert.equal(by('rating')?.parts.length, 0);
  assert.equal(by('rating')?.kind, 'level');
});

test('google vitals: listing visitors, user installs, device uninstalls, the user-perceived crash rate (the plain one as fallback), the running average rating', () => {
  const base = [
    series('store_listing_visitors', '2026-11-01', [50, 60]),
    series('installs_user', '2026-11-01', [5, 6]),
    series('uninstalls_device', '2026-11-01', [2, 1]),
    series('rating_average_total', '2026-11-01', [4.1, 4.2]),
  ];
  const withPerceived = lifecycleMetricsFrom({
    family: 'google',
    series: [
      ...base,
      series('crash_rate', '2026-11-01', [0.01, 0.02]),
      series('crash_rate_perceived', '2026-11-01', [0.005, 0.006]),
    ],
  });
  const crash = withPerceived.find((m) => m.id === 'crash');
  assert.deepEqual(crash?.parts, ['crash_rate_perceived']);
  assert.equal(crash?.kind, 'level');
  assert.equal(withPerceived.find((m) => m.id === 'uninstalls')?.estimate, false);
  const fallback = lifecycleMetricsFrom({
    family: 'google',
    series: [...base, series('crash_rate', '2026-11-01', [0.01, 0.02])],
  });
  assert.deepEqual(fallback.find((m) => m.id === 'crash')?.parts, ['crash_rate']);
  assert.deepEqual(lifecycleMetricsFrom({ family: 'google', series: [] }), []);
});

const reviewsOn = (day: string, n: number, rating = 5): ReviewDay[] =>
  Array.from({ length: n }, () => ({ day, rating }));

test('review spike: needs a baseline, enough reviews and three times the usual day; days in a row are one event', () => {
  // One review a day for 40 days, then 8 and 9 reviews on two days in a row, 4 on a later day.
  const calm: ReviewDay[] = [];
  for (let i = 0; i < 40; i += 1) calm.push(...reviewsOn(addDays('2026-09-01', i), 1));
  const spike = addDays('2026-09-01', 40); // 2026-10-11
  const reviews = [
    ...calm,
    ...reviewsOn(spike, 8, 1),
    ...reviewsOn(addDays(spike, 1), 9, 2),
    ...reviewsOn(addDays(spike, 5), 4, 1), // under the minimum of 5
  ];
  const events = reviewSpikeEvents(reviews, { from: '2026-09-01', through: '2026-11-01' });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.day, spike);
  assert.equal(events[0]?.kind, 'review_spike');
  assert.equal(events[0]?.id, `k:reviews:spike:${spike}`);
  assert.deepEqual(events[0]?.label, {
    code: 'reviewSpike',
    params: { count: 17, days: 2, low: 17, usual: 1 },
  });
  // The same reviews seen from a shorter range still give the same event id.
  const later = reviewSpikeEvents(reviews, { from: '2026-10-01', through: '2026-11-15' });
  assert.equal(later[0]?.id, events[0]?.id);
});

test('review spike: a history shorter than the baseline claims nothing, and the day still running is never a spike', () => {
  const young = reviewsOn('2026-10-20', 20);
  assert.deepEqual(
    reviewSpikeEvents(young, { from: '2026-10-20', through: '2026-10-25' }),
    [],
    'the oldest review is the spike itself: no baseline',
  );
  const old: ReviewDay[] = [...reviewsOn('2026-09-01', 1)];
  const day = addDays('2026-09-01', SPIKE_BASELINE_DAYS + 2);
  const burst = [...old, ...reviewsOn(day, 10)];
  assert.equal(reviewSpikeEvents(burst, { from: '2026-09-01', through: day }).length, 1);
  assert.equal(
    reviewSpikeEvents(burst, { from: '2026-09-01', through: addDays(day, -1) }).length,
    0,
    'through is the newest complete day',
  );
  assert.deepEqual(reviewSpikeEvents([], { from: '2026-09-01', through: '2026-09-30' }), []);
});

/** Reviews of one fixed block, `n` of them with a given star rating. */
const block = (b: number, n: number, rating: number): ReviewDay[] => {
  const first = addDays('1970-01-01', b * SHIFT_DAYS);
  return Array.from({ length: n }, (_, i) => ({ day: addDays(first, i % SHIFT_DAYS), rating }));
};

test('rating shift: two blocks with 30 reviews each and a move of 0.3 stars; fewer reviews or a smaller move is no event', () => {
  const b = shiftBlockOf('2026-10-01');
  const first = addDays('1970-01-01', (b + 1) * SHIFT_DAYS);
  const through = addDays(first, SHIFT_DAYS + 3);
  const range = { from: addDays(first, -3), through };
  const events = ratingShiftEvents([...block(b, 30, 5), ...block(b + 1, 30, 4)], range);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.day, first);
  assert.equal(events[0]?.id, `k:rating:shift:${first}`);
  assert.deepEqual(events[0]?.label, {
    code: 'ratingShift',
    params: { before: 5, after: 4, count: 30 },
  });
  const low = ratingShiftEvents(
    [...block(b, MIN_RATING_SAMPLE - 1, 5), ...block(b + 1, 30, 4)],
    range,
  );
  assert.deepEqual(low, [], 'a low sample is no event');
  const small = ratingShiftEvents([...block(b, 30, 5), ...block(b + 1, 30, 5)], range);
  assert.deepEqual(small, []);
  // A block that has not ended by `through` is not compared.
  const open = ratingShiftEvents([...block(b, 30, 5), ...block(b + 1, 30, 4)], {
    from: range.from,
    through: addDays(first, SHIFT_DAYS - 2),
  });
  assert.deepEqual(open, []);
});

test('the tracker vitals are supplied by the server, are their own vitals and are never merged with the store crash rate', () => {
  const day = '2026-11-01';
  const store = [series('crashes', day, [1, 2]), series('sessions', day, [100, 100])];
  const values = (v: number[]) =>
    new Map(v.map((x, i) => [addDays(day, i), x] as [string, number]));
  const out = lifecycleMetricsFrom({
    family: 'apple',
    series: store,
    tracker: {
      crashFree: { metric: 'crash_free_users', values: values([0.99, 0.98]) },
      crashEvents: { values: values([3, 4]), notes: ['tracker_events_counted'] },
    },
  });
  const ids = out.map((m) => m.id);
  assert.deepEqual(ids, ['sessions', 'crash', 'tracker_crash_free', 'tracker_crash_events']);
  const crash = out.find((m) => m.id === 'crash');
  const free = out.find((m) => m.id === 'tracker_crash_free');
  assert.deepEqual(crash?.parts, ['crashes', 'sessions']);
  assert.deepEqual(free?.parts, ['crash_free_users']);
  assert.equal(free?.worse, 'down');
  assert.equal(out.find((m) => m.id === 'tracker_crash_events')?.worse, 'up');
  assert.deepEqual(out.find((m) => m.id === 'tracker_crash_events')?.notes, [
    'tracker_events_counted',
  ]);
  assert.ok(lifecycleValue(free as never, day) === 0.99);
});

test('without tracker input there is no tracker vital, and an empty tracker series is no vital', () => {
  assert.deepEqual(lifecycleMetricsFrom({ family: 'google', series: [] }), []);
  assert.deepEqual(
    lifecycleMetricsFrom({
      family: 'google',
      series: [],
      tracker: { crashEvents: { values: new Map(), notes: [] } },
    }),
    [],
  );
  assert.equal(isLifecycleMetricId('tracker_crash_free'), true);
  assert.equal(timelineEventKinds.indexOf('tracker_issue' as never) !== -1, true);
});

test('apple funnel: impressions, page views, tap rate, installs, conversion and redownloads, each from the series Insights reads', () => {
  const day = '2026-11-01';
  const metrics = lifecycleMetricsFrom({
    family: 'apple',
    series: [
      series('impressions', day, [1000, 2000, null]),
      series('product_page_views', day, [100, 200, 150]),
      series('downloads_first_time', day, [30, 40, 15]),
      series('downloads_redownload', day, [5, 6, 7]),
    ],
  });
  assert.deepEqual(
    metrics.map((m) => m.id),
    ['impressions', 'visits', 'tap_rate', 'installs', 'conversion', 'redownloads'],
  );
  const by = (id: string) => metrics.find((m) => m.id === id);
  const tap = by('tap_rate');
  assert.ok(tap);
  assert.deepEqual(tap.parts, ['product_page_views', 'impressions']);
  assert.equal(tap.kind, 'ratio');
  assert.equal(lifecycleValue(tap, day), 0.1);
  assert.equal(lifecycleValue(tap, addDays(day, 1)), 0.1);
  // A day with page views and no impressions is a gap in the rate, never a zero or an infinity.
  assert.equal(lifecycleValue(tap, addDays(day, 2)), null);
  const conversion = by('conversion');
  assert.ok(conversion);
  assert.deepEqual(conversion.parts, ['downloads_first_time', 'product_page_views']);
  assert.equal(lifecycleValue(conversion, day), 0.3);
  assert.equal(lifecycleValue(conversion, addDays(day, 2)), 0.1);
  assert.deepEqual(conversion.notes, ['conversion_first_time_downloads']);
  assert.equal(by('redownloads')?.kind, 'count');
});

test('a rate with no denominator series at all is left out, not drawn as a flat line', () => {
  const metrics = lifecycleMetricsFrom({
    family: 'apple',
    series: [series('product_page_views', '2026-11-01', [100, 200])],
  });
  assert.deepEqual(
    metrics.map((m) => m.id),
    ['visits'],
  );
});

test('google conversion is acquisitions over listing visitors; the apple-only vitals are never asked of Google', () => {
  const metrics = lifecycleMetricsFrom({
    family: 'google',
    series: [
      series('store_listing_visitors', '2026-11-01', [200, 100]),
      series('store_listing_acquisitions', '2026-11-01', [50, 10]),
      // Series of the Apple family that a Google record must never turn into a vital.
      series('impressions', '2026-11-01', [9, 9]),
      series('sessions', '2026-11-01', [9, 9]),
      series('downloads_redownload', '2026-11-01', [9, 9]),
    ],
  });
  assert.deepEqual(
    metrics.map((m) => m.id),
    ['visits', 'conversion'],
  );
  const conversion = metrics.find((m) => m.id === 'conversion');
  assert.ok(conversion);
  assert.deepEqual(conversion.notes, ['conversion_acquisitions']);
  assert.equal(lifecycleValue(conversion, '2026-11-02'), 0.1);
});

test('each family lists only the vitals it has: Google Play has no impressions, tap rate, redownloads or sessions', () => {
  const google = lifecycleDefsFor('google').map((d) => d.id);
  const apple = lifecycleDefsFor('apple').map((d) => d.id);
  for (const id of ['impressions', 'tap_rate', 'redownloads', 'sessions']) {
    assert.equal(google.includes(id as never), false, id);
    assert.equal(apple.includes(id as never), true, id);
  }
  assert.ok(google.includes('conversion'));
  // Every id of the vocabulary has a definition, in the order of the vocabulary.
  assert.deepEqual(
    lifecycleDefsFor('apple').map((d) => d.id),
    [...lifecycleMetricIds],
  );
});
