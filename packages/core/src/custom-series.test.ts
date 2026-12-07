import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  alignPoints,
  CUSTOM_LIMITS,
  checkConfig,
  checkIngestRoom,
  cleanPoint,
  cleanUnit,
  csvPointColumns,
  csvRowToPointInput,
  customSeriesApi,
  defaultShapeFor,
  defaultWatchFor,
  hasTrailingWindow,
  isPolled,
  type JsonPathSegment,
  parseJsonPath,
  parseSeriesValue,
  planSync,
  readJsonNumber,
  shapeFits,
} from './index.ts';

const path = (p: string): JsonPathSegment[] => {
  const parsed = parseJsonPath(p);
  assert.ok(parsed, p);
  return parsed;
};

test('a dot path is keys and array indexes and nothing else', () => {
  assert.deepEqual(parseJsonPath('a'), ['a']);
  assert.deepEqual(parseJsonPath('a.b.0.c'), ['a', 'b', 0, 'c']);
  assert.deepEqual(parseJsonPath('data.items.12.follower-count_2'), [
    'data',
    'items',
    12,
    'follower-count_2',
  ]);
  for (const hostile of [
    '',
    '.',
    'a.',
    '.a',
    'a..b',
    'a[0]',
    'a.*',
    '*',
    'a.b[?(@.x>1)]',
    '$.a',
    '$..a',
    'a b',
    'a.b\n',
    'a/b',
    "a.'b'",
    'a.$(x)',
    '__proto__.x',
    'a.__proto__',
    'a.constructor.name',
    'a.prototype',
    'a.CONSTRUCTOR',
    'a.01',
    'a.1234567',
    'a.é',
    `a.${'b'.repeat(51)}`,
    Array.from({ length: 11 }, () => 'a').join('.'),
    'a'.repeat(201),
  ])
    assert.equal(parseJsonPath(hostile), null, JSON.stringify(hostile));
  assert.ok(parseJsonPath(Array.from({ length: 10 }, () => 'a').join('.')));
});

test('a value is a finite number or a numeric string within 1e15', () => {
  for (const [raw, value] of [
    [12, 12],
    [-3.5, -3.5],
    [0, 0],
    [-0, 0],
    ['1234', 1234],
    [' 12.5 ', 12.5],
    ['-7', -7],
    ['.5', 0.5],
    ['1e3', 1000],
    [1e15, 1e15],
  ] as const)
    assert.equal(parseSeriesValue(raw), value, String(raw));
  assert.ok(Object.is(parseSeriesValue(-0), 0), '-0 is stored as 0');
  for (const raw of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1e15 + 1,
    -1e16,
    '',
    '  ',
    'NaN',
    'Infinity',
    '0x10',
    '1,000',
    '1_000',
    '12 followers',
    '+5',
    '1e999',
    '9'.repeat(41),
    null,
    undefined,
    true,
    {},
    [],
    [1],
  ])
    assert.equal(parseSeriesValue(raw), null, String(raw));
});

test('the reader takes one number by its path and says why it cannot', () => {
  const doc = {
    followers: { count: 1204, text: '1,204', exact: '1204', nothing: null, yes: true },
    data: [{ total: 7 }, { total: '8.5' }, []],
    list: [1, 2, 3],
    huge: 1e20,
  };
  assert.deepEqual(readJsonNumber(doc, path('followers.count')), { ok: true, value: 1204 });
  assert.deepEqual(readJsonNumber(doc, path('followers.exact')), { ok: true, value: 1204 });
  assert.deepEqual(readJsonNumber(doc, path('data.1.total')), { ok: true, value: 8.5 });
  assert.deepEqual(readJsonNumber(doc, path('list.2')), { ok: true, value: 3 });
  assert.deepEqual(readJsonNumber([5], path('0')), { ok: true, value: 5 });
  for (const missing of [
    'nope',
    'followers.nope',
    'followers.count.deeper',
    'data.3',
    'data.0.nope',
    'list.x',
    'list.length',
    'followers.toString',
    'followers.hasOwnProperty',
  ])
    assert.deepEqual(
      readJsonNumber(doc, path(missing)),
      { ok: false, code: 'json_path_missing' },
      missing,
    );
  for (const notNumber of [
    'followers',
    'followers.text',
    'followers.nothing',
    'followers.yes',
    'data.2',
    'huge',
  ])
    assert.deepEqual(
      readJsonNumber(doc, path(notNumber)),
      { ok: false, code: 'json_not_a_number' },
      notNumber,
    );
  // The root may be anything JSON allows: a bare number needs no path, but a path needs something to walk.
  assert.deepEqual(readJsonNumber(3, path('a')), { ok: false, code: 'json_path_missing' });
  assert.deepEqual(readJsonNumber(null, path('a')), { ok: false, code: 'json_path_missing' });
});

test('the reader never follows the prototype chain', () => {
  const parsed = JSON.parse('{"__proto__": {"x": 5}, "a": {"constructor": 4}}') as unknown;
  // `__proto__` is refused as a path, and a key the object does not own is not found.
  assert.equal(parseJsonPath('__proto__.x'), null);
  assert.deepEqual(readJsonNumber(parsed, path('x')), { ok: false, code: 'json_path_missing' });
  assert.deepEqual(readJsonNumber({}, path('valueOf')), { ok: false, code: 'json_path_missing' });
});

test('a point needs a real day up to today and a value', () => {
  const today = '2026-12-07';
  assert.deepEqual(cleanPoint({ day: '2026-12-07', value: 5 }, today), {
    ok: true,
    point: { day: '2026-12-07', value: 5 },
  });
  assert.deepEqual(cleanPoint({ day: '2000-01-01', value: '7.5' }, today), {
    ok: true,
    point: { day: '2000-01-01', value: 7.5 },
  });
  const issue = (input: object) => {
    const done = cleanPoint(input, today);
    return done.ok ? 'ok' : done.issue;
  };
  assert.equal(issue({ value: 1 }), 'day_required');
  assert.equal(issue({ day: '', value: 1 }), 'day_required');
  assert.equal(issue({ day: '2026-12-08', value: 1 }), 'invalid_day', 'no future day');
  assert.equal(issue({ day: '1999-12-31', value: 1 }), 'invalid_day');
  assert.equal(issue({ day: '2026-02-30', value: 1 }), 'invalid_day');
  assert.equal(issue({ day: 20261207, value: 1 }), 'invalid_day');
  assert.equal(issue({ day: today }), 'value_required');
  assert.equal(issue({ day: today, value: null }), 'value_required');
  assert.equal(issue({ day: today, value: 'many' }), 'invalid_value');
  assert.equal(issue({ day: today, value: 1e16 }), 'invalid_value');
  assert.equal(issue({ day: today, value: Number.NaN }), 'invalid_value');
});

test('a unit is cut to 16 characters of cleaned text', () => {
  assert.equal(cleanUnit('  followers\u0000 '), 'followers');
  assert.equal(cleanUnit('x'.repeat(40))?.length, CUSTOM_LIMITS.unit);
  assert.equal(cleanUnit('   '), null);
  assert.equal(cleanUnit(5), null);
});

test('a CSV of points names its columns by header and ignores the others', () => {
  const columns = csvPointColumns(['Date', 'Value', 'Notes']);
  assert.ok(columns);
  assert.deepEqual(csvRowToPointInput(['2026-12-01', ' 1,5 ', 'x'], columns), {
    day: '2026-12-01',
    value: '1,5',
  });
  assert.deepEqual(csvRowToPointInput(['2026-12-01', '', 'x'], columns), { day: '2026-12-01' });
  assert.ok(csvPointColumns(['day', 'count']));
  assert.ok(csvPointColumns(['Day', 'followers_count', 'number']));
  assert.equal(csvPointColumns(['day']), null);
  assert.equal(csvPointColumns(['value', 'notes']), null);
  assert.equal(csvPointColumns(['day', 'date', 'x']), null, 'a column named twice fills once');
});

test('the line is on the day axis of the range and a missing day is null, never zero', () => {
  const aligned = alignPoints({ from: '2026-11-29', to: '2026-12-03' }, [
    { day: '2026-11-28', value: 9 },
    { day: '2026-11-30', value: 100 },
    { day: '2026-12-03', value: 0 },
    { day: '2026-12-04', value: 1 },
  ]);
  assert.deepEqual(aligned, [
    { day: '2026-11-29', value: null },
    { day: '2026-11-30', value: 100 },
    { day: '2026-12-01', value: null },
    { day: '2026-12-02', value: null },
    { day: '2026-12-03', value: 0 },
  ]);
  assert.deepEqual(alignPoints({ from: '2026-12-03', to: '2026-12-01' }, []), []);
  assert.equal(alignPoints({ from: '2026-12-03', to: '2026-12-03' }, []).length, 1);
});

test('the Lifecycle view of a series: its own id, the lane or the name, the latest even outside the range', () => {
  const view = customSeriesApi(
    { id: 's1', name: 'Mastodon', lane: null, colour: 'c2', unit: 'followers', type: 'ingest' },
    [{ day: '2026-12-02', value: 40 }],
    { day: '2026-12-06', value: 55 },
    { from: '2026-12-01', to: '2026-12-03' },
  );
  assert.equal(view.id, 'cs:s1');
  assert.equal(view.sourceId, 's1');
  assert.equal(view.name, 'Mastodon');
  assert.equal(view.outside, true);
  assert.equal(view.days, 1);
  assert.deepEqual(view.latest, { day: '2026-12-06', value: 55 });
  assert.deepEqual(
    view.points.map((p) => p.value),
    [null, 40, null],
  );
  const laned = customSeriesApi(
    { id: 's2', name: 'Raw', lane: 'Followers', colour: null, unit: null, type: 'json_url' },
    [],
    null,
    { from: '2026-12-01', to: '2026-12-02' },
  );
  assert.equal(laned.name, 'Followers');
  assert.equal(laned.latest, null);
  assert.equal(laned.days, 0);
  assert.deepEqual(
    laned.points.map((p) => p.value),
    [null, null],
  );
});

test('which shape a type can have, and what a json_url source needs', () => {
  assert.equal(shapeFits('git_path', 'marks'), true);
  assert.equal(shapeFits('git_path', 'series'), false);
  assert.equal(shapeFits('feed', 'series'), false);
  assert.equal(shapeFits('ingest', 'marks'), true);
  assert.equal(shapeFits('ingest', 'series'), true);
  assert.equal(shapeFits('json_url', 'series'), true);
  assert.equal(shapeFits('json_url', 'marks'), false);
  assert.equal(defaultShapeFor('json_url'), 'series');
  assert.equal(defaultShapeFor('ingest'), 'marks');
  assert.equal(isPolled('json_url'), true);
  assert.equal(hasTrailingWindow('json_url'), false);
  assert.equal(defaultWatchFor('ingest'), true);
  assert.equal(defaultWatchFor('ingest', 'series'), false, 'a series has no watch');
  assert.equal(defaultWatchFor('json_url', 'series'), false);
  assert.deepEqual(planSync({ type: 'json_url', windowDays: 0, lastDay: null, force: false }), {
    mode: 'full',
    from: null,
  });
  assert.deepEqual(
    planSync({ type: 'json_url', windowDays: 0, lastDay: '2026-12-01', force: false }),
    { mode: 'window', from: '2026-12-01' },
  );

  const ok = checkConfig('json_url', { url: ' https://api.example/me ', path: ' a.b.0 ' });
  assert.deepEqual(ok, { ok: true, config: { url: 'https://api.example/me', path: 'a.b.0' } });
  const bad = (raw: unknown) => {
    const done = checkConfig('json_url', raw);
    return done.ok ? [] : done.issues.map((i) => `${i.path}:${i.code}`);
  };
  assert.deepEqual(bad({ url: 'http://api.example/me', path: 'a' }), ['url:invalid_url']);
  assert.deepEqual(bad({ url: 'https://u:p@api.example/me', path: 'a' }), [
    'url:url_has_credentials',
  ]);
  assert.deepEqual(bad({ url: 'https://api.example/me', path: 'a[0]' }), [
    'path:invalid_json_path',
  ]);
  assert.deepEqual(bad({ url: 'https://api.example/me', path: '*' }), ['path:invalid_json_path']);
  assert.deepEqual(bad({}), ['url:invalid_url', 'path:invalid_json_path']);
  assert.deepEqual(
    bad({ url: 'https://api.example/me', path: 'a', unit: 'x' }),
    [],
    'unknown keys are dropped',
  );
  assert.deepEqual(checkConfig('ingest', { path: 'a' }), { ok: true, config: {} });
});

test('the room of a source: the hour first, then the ceiling', () => {
  const limits = { perHour: 600, total: 3660 };
  assert.equal(checkIngestRoom({ stored: 0, recent: 0, fresh: 100 }, limits), 'ok');
  assert.equal(checkIngestRoom({ stored: 10, recent: 599, fresh: 1 }, limits), 'ok');
  assert.equal(checkIngestRoom({ stored: 10, recent: 599, fresh: 2 }, limits), 'rate_limited');
  assert.equal(checkIngestRoom({ stored: 3660, recent: 0, fresh: 0 }, limits), 'ok');
  assert.equal(checkIngestRoom({ stored: 3660, recent: 0, fresh: 1 }, limits), 'source_full');
  assert.equal(
    checkIngestRoom({ stored: 3660, recent: 600, fresh: 1 }, limits),
    'rate_limited',
    'the rate is checked first',
  );
});
