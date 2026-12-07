import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTwin, type Fixture, Replay } from './fixture.ts';

const WS = '79fe0515-6466-48eb-a66e-11918dfa4b98';
const A = '1661c99f-1a52-4172-97aa-58ac9566655d';
const B = '5883feaf-ec90-43dd-a215-3cdae5422e62';

const fixture: Fixture = {
  version: 1,
  recordedAt: 1_700_000_000_000,
  bodies: [
    { reviews: [{ id: 1 }], total: 4, nested: { items: [1, 2] }, name: 'x' },
    { version: '1.0' },
    { b64: 'AAEC', type: 'image/png' },
    { reviews: [{ id: 9 }], total: 1 },
    { error: 'nope' },
  ],
  entries: {
    [`GET /api/workspaces/${WS}/apps/${A}/reviews?limit=50&sort=new`]: {
      s: 200,
      t: 'application/json',
      b: 0,
    },
    [`GET /api/workspaces/${WS}/apps/${A}/reviews?limit=10`]: {
      s: 200,
      t: 'application/json',
      b: 3,
    },
    [`GET /api/workspaces/${WS}/apps/${A}/version`]: { s: 200, t: 'application/json', b: 1 },
    [`GET /api/workspaces/${WS}/apps/${A}/icon`]: { s: 200, t: 'image/png', b: 2 },
    [`GET /api/workspaces/${WS}/apps/${A}/gone`]: { s: 404, t: 'application/json', b: 4 },
    'POST /api/x': { s: 200, t: 'application/json', b: 1 },
  },
};
const replay = new Replay(fixture);

test('the exact key wins, in whatever order the query is written', () => {
  const found = replay.find('GET', `/api/workspaces/${WS}/apps/${A}/reviews?sort=new&limit=50`);
  assert.equal(found?.how, 'exact');
  assert.equal((found?.body as { total: number }).total, 4);
});

test('the same path with another query finds the recorded query that shares the most parameters', () => {
  const found = replay.find('GET', `/api/workspaces/${WS}/apps/${A}/reviews?limit=10&sort=old`);
  assert.equal(found?.how, 'path');
  assert.equal((found?.body as { total: number }).total, 1);
  const other = replay.find('GET', `/api/workspaces/${WS}/apps/${A}/reviews?sort=new`);
  assert.equal((other?.body as { total: number }).total, 4);
});

test('an endpoint nobody recorded for this app is an empty answer of the shape its sibling has', () => {
  const found = replay.find('GET', `/api/workspaces/${WS}/apps/${B}/reviews?limit=50`);
  assert.equal(found?.how, 'empty');
  assert.deepEqual(found?.body, { reviews: [], total: 0, nested: { items: [] }, name: 'x' });
});

test('an endpoint with no list in its sibling is not made up', () => {
  assert.equal(replay.find('GET', `/api/workspaces/${WS}/apps/${B}/version`), null);
});

test('an address with no sibling is not found, and a POST is never answered from a GET', () => {
  assert.equal(replay.find('GET', '/api/nothing/here'), null);
  assert.equal(replay.find('POST', '/api/x'), null);
});

test('a recorded error answer is replayed as it was', () => {
  const found = replay.find('GET', `/api/workspaces/${WS}/apps/${A}/gone`);
  assert.equal(found?.status, 404);
});

test('a recorded picture is an image address, never an empty twin', () => {
  assert.equal(
    replay.imageUrl(`/api/workspaces/${WS}/apps/${A}/icon`),
    'data:image/png;base64,AAEC',
  );
  assert.equal(replay.imageUrl(`/api/workspaces/${WS}/apps/${B}/icon`), null);
  assert.equal(replay.imageUrl(`/api/workspaces/${WS}/apps/${A}/version`), null);
});

test('emptyTwin keeps the shape: lists emptied, numbers zero, text kept', () => {
  assert.deepEqual(emptyTwin({ a: [1], b: 5, c: 'x', d: { e: [] } })?.value, {
    a: [],
    b: 0,
    c: 'x',
    d: { e: [] },
  });
  assert.equal(emptyTwin({ a: 1 }), null);
  assert.deepEqual(emptyTwin([1, 2])?.value, []);
});
