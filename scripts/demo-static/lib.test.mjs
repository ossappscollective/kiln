import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEMO_DIR_NAME,
  FixtureBuilder,
  findLeaks,
  isReadOnlyWrite,
  isRecordable,
  planRoutes,
  REDACTED,
  requestKey,
  routeKey,
  sanitiseBody,
  sanitiseValue,
  scrubPaths,
  skipRoute,
  summarise,
} from './lib.mjs';
import { parseArgs, serverEnv } from './record.mjs';

test('requestKey sorts the query and ignores the origin', () => {
  assert.equal(requestKey('get', 'http://127.0.0.1:1234/api/x?b=2&a=1'), 'GET /api/x?a=1&b=2');
});

test('only the API and the demo status are recorded', () => {
  assert.equal(isRecordable('http://h/api/me'), true);
  assert.equal(isRecordable('http://h/demo/status'), true);
  assert.equal(isRecordable('http://h/demo/login'), false);
  assert.equal(isRecordable('http://h/assets/index.js'), false);
});

test('only the writes that merely read are allowed through', () => {
  assert.equal(
    isReadOnlyWrite('POST', 'http://h/api/workspaces/w/apps/a/builds/artifacts/887011/inspect'),
    true,
  );
  assert.equal(
    isReadOnlyWrite('GET', 'http://h/api/workspaces/w/apps/a/builds/artifacts/887011/inspect'),
    false,
  );
  assert.equal(isReadOnlyWrite('POST', 'http://h/api/workspaces/w/apps/a/sync'), false);
  assert.equal(
    isReadOnlyWrite('PATCH', 'http://h/api/workspaces/w/apps/a/builds/artifacts/1/inspect'),
    false,
  );
  const f = new FixtureBuilder({ workspaceId: 'w', recordedAt: 1 });
  assert.equal(
    f.add('POST', '/api/workspaces/w/apps/a/builds/artifacts/1/inspect', 200, 'application/json', {
      kind: 'json',
      value: { n: 1 },
    }),
    true,
  );
  assert.equal(
    f.add('POST', '/api/workspaces/w/apps/a/sync', 200, 'application/json', {
      kind: 'json',
      value: {},
    }),
    false,
  );
  assert.deepEqual(Object.keys(f.toJSON().entries), [
    'POST /api/workspaces/w/apps/a/builds/artifacts/1/inspect',
  ]);
});

test('absolute folders of the run are replaced, longest first', () => {
  const dirs = ['/tmp/kiln-demo-record-x/data', '/tmp/kiln-demo-record-x', '/Users/me'];
  assert.equal(
    scrubPaths('/tmp/kiln-demo-record-x/data/blobs/a and /Users/me/dev', { dirs }),
    '/demo/blobs/a and /demo/dev',
  );
});

test('secret-named members and secret-looking strings are removed, ordinary data stays', () => {
  const out = sanitiseValue(
    {
      csrf: 'abc',
      nested: {
        sessionToken: 'zzz',
        session_token: 'zzz',
        password: 'x',
        note: 'hello',
        challenge: 'c',
      },
      list: ['ghp_' + 'a'.repeat(30), 'fine', 'Bearer ' + 'x'.repeat(30)],
      empty: { secret: '' },
      hash: 'a'.repeat(64),
      count: 3,
    },
    {},
  );
  assert.equal(out.csrf, REDACTED);
  assert.equal(out.nested.session_token, REDACTED);
  assert.equal(out.nested.password, REDACTED);
  assert.equal(out.nested.challenge, REDACTED);
  assert.equal(out.nested.note, 'hello');
  assert.deepEqual(out.list, [REDACTED, 'fine', REDACTED]);
  assert.equal(out.empty.secret, '');
  assert.equal(out.hash, 'a'.repeat(64), 'a plain hash is data, not a secret');
  assert.equal(out.count, 3);
});

test('a JSON body is walked, a picture is kept as bytes, text is scrubbed', () => {
  const ctx = { dirs: ['/tmp/run'] };
  const json = sanitiseBody(
    Buffer.from(JSON.stringify({ path: '/tmp/run/x', csrf: 'a' })),
    'application/json; charset=utf-8',
    ctx,
  );
  assert.equal(json.kind, 'json');
  assert.deepEqual(json.value, { path: '/demo/x', csrf: REDACTED });
  const img = sanitiseBody(Buffer.from([1, 2, 3]), 'image/png', ctx);
  assert.deepEqual(img, { kind: 'bytes', value: { b64: 'AQID', type: 'image/png' } });
  const text = sanitiseBody(Buffer.from('see /tmp/run/log'), 'text/plain', ctx);
  assert.deepEqual(text, { kind: 'text', value: 'see /demo/log' });
  assert.equal(sanitiseBody(Buffer.from('{not json'), 'application/json', ctx).kind, 'text');
});

test('the fixture keeps the first answer to a key, shares identical bodies and refuses writes', () => {
  const f = new FixtureBuilder({ workspaceId: 'w', recordedAt: 5 });
  assert.equal(
    f.add('GET', '/api/a?y=1&x=2', 200, 'application/json', { kind: 'json', value: { n: 1 } }),
    true,
  );
  assert.equal(
    f.add('GET', '/api/a?x=2&y=1', 200, 'application/json', { kind: 'json', value: { n: 2 } }),
    false,
  );
  f.add('GET', '/api/b', 200, 'application/json; charset=utf-8', { kind: 'json', value: { n: 1 } });
  f.add('GET', '/api/c', 204, 'application/json', undefined);
  assert.equal(
    f.add('POST', '/api/d', 200, 'application/json', { kind: 'json', value: {} }),
    false,
  );
  const data = f.toJSON();
  assert.equal(data.bodies.length, 1);
  assert.deepEqual(Object.keys(data.entries), ['GET /api/a?x=2&y=1', 'GET /api/b', 'GET /api/c']);
  assert.deepEqual(data.entries['GET /api/b'], { s: 200, t: 'application/json', b: 0 });
  assert.equal(data.entries['GET /api/c'].b, -1);
  assert.deepEqual(summarise(data).entries, 3);
});

test('a recording that holds the demo folder name or a secret is caught', () => {
  const clean = {
    version: 1,
    recordedAt: 1,
    bodies: [{ a: 'fine' }],
    entries: { 'GET /api/x': { s: 200, t: 'application/json', b: 0 } },
  };
  assert.deepEqual(findLeaks(clean), []);
  const dirty = {
    ...clean,
    bodies: [
      { path: `/x/${DEMO_DIR_NAME}/data` },
      { token: 'ghp_' + 'b'.repeat(30) },
      { b64: Buffer.from(`<svg>${DEMO_DIR_NAME}</svg>`).toString('base64'), type: 'image/svg+xml' },
    ],
  };
  const leaks = findLeaks(dirty);
  assert.equal(leaks.length, 3);
  assert.match(leaks[0].where, /bodies\[0\]/);
});

test('the server gets a small environment of its own, never the parent one', () => {
  const env = serverEnv({
    dir: '/tmp/d',
    port: 4321,
    parent: {
      PATH: '/bin',
      HOME: '/h',
      DATABASE_URL: 'postgres://x',
      KILN_MASTER_KEY: 'k',
      GLITCHTIP_TOKEN: 't',
      LANG: 'C',
    },
  });
  assert.deepEqual(env, {
    KILN_DEMO: 'true',
    KILN_DEMO_DIR: '/tmp/d',
    KILN_DEMO_PORT: '4321',
    PATH: '/bin',
    LANG: 'C',
  });
});

test('the plan covers every page, view and range of every app, once', () => {
  const apps = [
    { id: 'a1', name: 'Notes', platform: 'ios' },
    { id: 'a2', name: 'Notes', platform: 'android' },
  ];
  const plan = planRoutes(apps);
  assert.equal(new Set(plan.map(routeKey)).size, plan.length, 'no duplicates');
  for (const must of [
    '#/portfolio',
    '#/audit',
    '#/settings?section=mail',
    '#/portfolio/a1?platform=ios',
    '#/portfolio/a1/releases?platform=ios&step=assets',
    '#/portfolio/a2/listing?platform=android&view=graphics',
    '#/portfolio/a1/lifecycle?platform=ios&range=365&window=28',
    '#/portfolio/a1/lifecycle?layout=stacked&platform=ios',
    '#/portfolio/a1/insights?platform=ios&view=keywords',
    '#/portfolio/a1/builds?platform=ios&view=tests',
    '#/portfolio/a1/settings?platform=ios&section=danger',
    '#/portfolio/a1/pending',
    '#/reviews?apps=a2',
  ]) {
    assert.ok(plan.map(routeKey).includes(routeKey(must)), `missing ${must}`);
  }
});

test('route keys do not depend on the order of the query; some links are never followed', () => {
  assert.equal(routeKey('#/a?b=2&a=1'), routeKey('#/a?a=1&b=2'));
  assert.equal(skipRoute('#/invite/abc'), true);
  assert.equal(skipRoute('#/portfolio'), false);
  assert.equal(skipRoute('https://example.com'), true);
});

test('options', () => {
  const o = parseArgs(['--only', 'x', '--concurrency', '2', '--keep']);
  assert.equal(o.only, 'x');
  assert.equal(o.concurrency, 2);
  assert.equal(o.keep, true);
  assert.throws(() => parseArgs(['--nope']), /Unknown option/);
  assert.throws(() => parseArgs(['--out']), /needs a value/);
});
