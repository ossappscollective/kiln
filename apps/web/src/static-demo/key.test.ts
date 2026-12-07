import assert from 'node:assert/strict';
import test from 'node:test';
import { pathOfKey, requestKey, splitUrl, templateOfPath } from './key.ts';

test('the key is the method, the path and the query sorted by name then value', () => {
  assert.equal(requestKey('get', '/api/x?b=2&a=1'), 'GET /api/x?a=1&b=2');
  assert.equal(requestKey('GET', '/api/x?a=2&a=1'), 'GET /api/x?a=1&a=2');
  assert.equal(requestKey('GET', '/api/x'), 'GET /api/x');
  assert.equal(requestKey('GET', '/api/x?'), 'GET /api/x');
});

test('an absolute address and a fragment give the same key as the path', () => {
  assert.equal(requestKey('GET', 'http://localhost:8788/api/x?a=1#top'), 'GET /api/x?a=1');
  assert.equal(requestKey('GET', 'https://example.com/kiln/demo/../api'), 'GET /kiln/demo/../api');
});

test('encoded characters survive, and spaces are written one way', () => {
  assert.equal(requestKey('GET', '/api/x?q=a%20b'), requestKey('GET', '/api/x?q=a+b'));
  assert.equal(requestKey('GET', '/api/x?q=a%26b'), 'GET /api/x?q=a%26b');
});

test('splitUrl and pathOfKey', () => {
  assert.deepEqual(splitUrl('/api/x?b=2&a=1'), {
    path: '/api/x',
    params: [
      ['a', '1'],
      ['b', '2'],
    ],
  });
  assert.equal(pathOfKey('GET /api/x?a=1'), 'GET /api/x');
});

test('the template of a path hides ids', () => {
  assert.equal(
    templateOfPath('/api/workspaces/79fe0515-6466-48eb-a66e-11918dfa4b98/apps/12/reviews'),
    '/api/workspaces/:id/apps/:id/reviews',
  );
  assert.equal(templateOfPath('/api/me'), '/api/me');
});
