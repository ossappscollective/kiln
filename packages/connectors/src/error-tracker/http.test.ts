import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TrackerError } from './errors.ts';
import { createTrackerHttp, nextFromLinkHeader, rebase } from './http.ts';
import { fakeTracker, glitchtipLinkHeader } from './test-helpers.ts';

const TOKEN = 'tok_secret_value_123456';
const make = (routes: Parameters<typeof fakeTracker>[0], extra: Record<string, unknown> = {}) => {
  const fake = fakeTracker(routes);
  const sleeps: number[] = [];
  const http = createTrackerHttp({
    baseUrl: 'https://tracker.example',
    token: TOKEN,
    fetch: fake.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 1_000_000,
    ...extra,
  });
  return { http, fake, sleeps };
};
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof TrackerError, String(e));
    assert.ok(!e.message.includes(TOKEN), 'the token is never in a message');
    return e.code;
  }
  return 'no error';
};

test('sends a GET with the bearer token and never follows a redirect', async () => {
  const { http, fake } = make({ '/a/': { body: { ok: 1 } } });
  assert.deepEqual((await http.get('/a/')).body, { ok: 1 });
  assert.equal(fake.calls[0]?.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(fake.calls[0]?.init.method, 'GET');
  assert.equal(fake.calls[0]?.init.redirect, 'manual');
});

test('statuses become codes', async () => {
  const { http } = make({
    '/r/': { status: 302, headers: { location: 'https://evil.example/' } },
    '/401/': { status: 401, body: { detail: 'Unauthorized' } },
    '/403/': { status: 403, body: {} },
    '/500/': { status: 500, raw: 'oops' },
    '/422/': { status: 422, body: { detail: [] } },
    '/html/': { raw: '<html>login</html>' },
  });
  assert.equal(await code(http.get('/r/')), 'tracker_redirect');
  assert.equal(await code(http.get('/401/')), 'tracker_auth');
  assert.equal(await code(http.get('/403/')), 'tracker_forbidden');
  assert.equal(await code(http.get('/missing/')), 'tracker_not_found');
  assert.equal(await code(http.get('/500/')), 'tracker_unavailable');
  assert.equal(await code(http.get('/422/')), 'tracker_unavailable');
  assert.equal(await code(http.get('/html/')), 'tracker_unavailable');
  assert.equal((await http.get('/missing/', { allow: [404] })).status, 404);
});

test('refuses a path that could leave the API and a token that is not one', async () => {
  const { http } = make({});
  for (const bad of ['a/', '//evil.example/x', '/a/../b', '/a b', '/a\n'])
    assert.equal(await code(http.get(bad)), 'tracker_url_invalid', bad);
  assert.throws(
    () => createTrackerHttp({ baseUrl: 'https://tracker.example', token: 'a b' }),
    TrackerError,
  );
  assert.throws(
    () => createTrackerHttp({ baseUrl: 'http://tracker.example', token: TOKEN }),
    TrackerError,
  );
});

test('an answer over the size cap is refused, whether declared or counted', async () => {
  const { http } = make({ '/big/': { raw: 'x'.repeat(2000) } }, { maxResponseBytes: 1000 });
  assert.equal(await code(http.get('/big/')), 'tracker_too_large');
});

test('the errors of the guarded fetch of the server map to codes; a timeout is unreachable', async () => {
  const thrower =
    (message: string, name = 'Error') =>
    async () => {
      throw Object.assign(new Error(message), { name });
    };
  const mk = (f: typeof fetch) =>
    createTrackerHttp({ baseUrl: 'https://tracker.example', token: TOKEN, fetch: f });
  assert.equal(await code(mk(thrower('blocked') as never).get('/x/')), 'tracker_url_blocked');
  assert.equal(await code(mk(thrower('too large') as never).get('/x/')), 'tracker_too_large');
  assert.equal(await code(mk(thrower('network') as never).get('/x/')), 'tracker_unreachable');
  assert.equal(
    await code(mk(thrower('t', 'TimeoutError') as never).get('/x/')),
    'tracker_unreachable',
  );
});

test('a 429 with a short Retry-After waits and retries; a long one is an error with the seconds', async () => {
  let n = 0;
  const { http, sleeps } = make({
    '/slow/': () =>
      n++ < 1 ? { status: 429, headers: { 'retry-after': '3' } } : { body: { ok: true } },
    '/long/': { status: 429, headers: { 'retry-after': '600' } },
  });
  assert.deepEqual((await http.get('/slow/')).body, { ok: true });
  assert.deepEqual(sleeps, [3000]);
  try {
    await http.get('/long/');
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof TrackerError);
    assert.equal(e.code, 'tracker_rate_limited');
    assert.equal(e.retryAfterSeconds, 600);
  }
});

test('retries are bounded', async () => {
  const { http, sleeps } = make({ '/never/': { status: 429, headers: { 'retry-after': '1' } } });
  assert.equal(await code(http.get('/never/')), 'tracker_rate_limited');
  assert.equal(sleeps.length, 2, 'two retries, then the error');
});

test("Sentry's rate-limit headers pause the next request until the reset", async () => {
  const { http, sleeps } = make({
    '/one/': {
      body: [],
      headers: { 'x-sentry-rate-limit-remaining': '0', 'x-sentry-rate-limit-reset': '1010' },
    },
    '/two/': { body: [] },
  });
  await http.get('/one/');
  await http.get('/two/');
  assert.deepEqual(sleeps, [10_000]);
});

test('a reset far away is an error, not a long sleep', async () => {
  const { http } = make({
    '/one/': {
      body: [],
      headers: { 'x-sentry-rate-limit-remaining': '0', 'x-sentry-rate-limit-reset': '9999' },
    },
    '/two/': { body: [] },
  });
  await http.get('/one/');
  assert.equal(await code(http.get('/two/')), 'tracker_rate_limited');
});

test('parses the Link header of Sentry, and the one GlitchTip 7 wraps as a Python set', () => {
  assert.equal(
    nextFromLinkHeader(
      '<https://x/api/0/a/?cursor=1:0:1>; rel="previous"; results="false"; cursor="1:0:1", <https://x/api/0/a/?cursor=1:100:0>; rel="next"; results="true"; cursor="1:100:0"',
    ),
    'https://x/api/0/a/?cursor=1:100:0',
  );
  assert.equal(
    nextFromLinkHeader(
      '<https://x/a/?cursor=9>; rel="previous"; results="true", <https://x/a/?cursor=10>; rel="next"; results="false"',
    ),
    null,
  );
  const wrapped = glitchtipLinkHeader();
  assert.match(wrapped, /^\{'</);
  assert.match(
    nextFromLinkHeader(wrapped) ?? '',
    /^https:\/\/tracker\.example\/api\/0\/organizations\/acme\/issues\/\?cursor=CURSOR&limit=25&project=3$/,
  );
  assert.equal(nextFromLinkHeader(null), null);
  assert.equal(nextFromLinkHeader('garbage'), null);
});

test('a next link is re-based on our own address: its host is never used, a path prefix is kept once', () => {
  assert.equal(
    rebase('https://mine.example', 'https://evil.example/api/0/x/?cursor=1'),
    '/api/0/x/?cursor=1',
  );
  assert.equal(
    rebase('https://mine.example/sentry', 'https://mine.example/sentry/api/0/x/?c=1'),
    '/api/0/x/?c=1',
  );
  assert.equal(rebase('https://mine.example', '//evil.example/..%2f'), null);
  assert.equal(rebase('https://mine.example', 'javascript:alert(1)'), null);
});

test('pagination follows next links on our host only, and stops at the page cap saying so', async () => {
  const seen: string[] = [];
  const { http, fake } = make({
    '/list/': {
      body: [1, 2],
      headers: { link: '<https://evil.example/list/?page=2>; rel="next"; results="true"' },
    },
    '/list/?page=2': {
      body: [3],
      headers: { link: '<https://evil.example/list/?page=3>; rel="next"; results="true"' },
    },
    '/list/?page=3': { body: [4] },
  });
  const all = await http.pages(
    '/list/',
    (b) => b as number[],
    (r) => nextFromLinkHeader(r.headers.get('link')),
    { maxPages: 5 },
  );
  assert.deepEqual(all.items, [1, 2, 3, 4]);
  assert.equal(all.truncated, false);
  for (const c of fake.calls) seen.push(c.url);
  assert.deepEqual(seen, ['/list/', '/list/?page=2', '/list/?page=3']);
  const cut = await http.pages(
    '/list/',
    (b) => b as number[],
    (r) => nextFromLinkHeader(r.headers.get('link')),
    { maxPages: 2 },
  );
  assert.deepEqual(cut.items, [1, 2, 3]);
  assert.equal(cut.truncated, true);
});
