import assert from 'node:assert/strict';
import test from 'node:test';
import { type Fixture, Replay } from './fixture.ts';
import { createDemoFetch, isServerPath, READ_ONLY_MESSAGE } from './intercept.ts';

const fixture: Fixture = {
  version: 1,
  recordedAt: 1,
  bodies: [{ user: { id: 'u' } }, { b64: 'AAEC', type: 'image/png' }, { demo: true }],
  entries: {
    'GET /api/me': { s: 200, t: 'application/json', b: 0 },
    'GET /api/icon': { s: 200, t: 'image/png', b: 1 },
    'GET /demo/status': { s: 200, t: 'application/json', b: 2 },
    'GET /api/empty': { s: 204, t: 'application/json', b: -1 },
    'POST /api/files/1/inspect': { s: 200, t: 'application/json', b: 0 },
  },
};
(globalThis as { location?: unknown }).location ??= { origin: 'http://localhost' };

const passed: string[] = [];
const demoFetch = createDemoFetch(new Replay(fixture), async (input) => {
  passed.push(String(input));
  return new Response('real', { status: 200 });
});

test('a GET of the API is answered from the recording', async () => {
  const res = await demoFetch('/api/me');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { user: { id: 'u' } });
});

test('the demo status route is answered, so the shell shows its bars', async () => {
  assert.deepEqual(await (await demoFetch('/demo/status')).json(), { demo: true });
});

test('a recorded picture comes back as bytes with its type', async () => {
  const res = await demoFetch('/api/icon');
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0, 1, 2]);
});

test('a 204 has no body', async () => {
  const res = await demoFetch('/api/empty');
  assert.equal(res.status, 204);
});

test('an address nobody recorded is a clear 404', async () => {
  const res = await demoFetch('/api/never');
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as { error: string }).error, 'not_in_static_demo');
});

test('every write is refused with a code the app has a sentence for', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await demoFetch('/api/me', { method, body: '{}' });
    assert.equal(res.status, 403, method);
    const body = (await res.json()) as { error: string; code: string; message: string };
    assert.equal(body.error, 'static_demo');
    assert.equal(body.code, 'demo.readOnly');
    assert.equal(body.message, READ_ONLY_MESSAGE);
  }
  assert.equal(
    (await demoFetch(new Request('http://localhost/api/me', { method: 'POST', body: 'x' }))).status,
    403,
  );
});

test('a write the recorder kept because it only reads is answered from the recording; others are still refused', async () => {
  const ok = await demoFetch('/api/files/1/inspect', { method: 'POST', body: '{}' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { user: { id: 'u' } });
  assert.equal((await demoFetch('/api/files/2/inspect', { method: 'POST' })).status, 403);
  assert.equal((await demoFetch('/api/files/1/inspect', { method: 'DELETE' })).status, 403);
});

test('files of the page itself and other hosts go to the real fetch', async () => {
  passed.length = 0;
  await demoFetch('./assets/de-abc.js');
  await demoFetch('https://example.com/api/me');
  assert.deepEqual(passed, ['./assets/de-abc.js', 'https://example.com/api/me']);
});

test('every request reports what happened to it', async () => {
  const seen: string[] = [];
  const f = createDemoFetch(
    new Replay(fixture),
    async () => new Response('real'),
    (o, m, u) => seen.push(`${o} ${m} ${u}`),
  );
  await f('/api/me');
  await f('/api/never');
  await f('/api/me', { method: 'DELETE' });
  assert.deepEqual(seen, ['exact GET /api/me', 'miss GET /api/never', 'refused DELETE /api/me']);
});

test('which addresses belong to the server', () => {
  assert.equal(isServerPath('/api/me'), true);
  assert.equal(isServerPath('/demo/status'), true);
  assert.equal(isServerPath('/assets/x.js'), false);
});
