import assert from 'node:assert/strict';
import test from 'node:test';
import { fileFor } from './serve.mjs';

test('only files under the prefix are served, and never outside the folder', () => {
  assert.equal(fileFor('/srv/d', '/kiln/demo/', '/kiln/demo/'), '/srv/d/index.html');
  assert.equal(
    fileFor('/srv/d', '/kiln/demo/', '/kiln/demo/assets/a.js?x=1'),
    '/srv/d/assets/a.js',
  );
  assert.equal(fileFor('/srv/d', '/kiln/demo/', '/api/me'), null);
  assert.equal(fileFor('/srv/d', '/kiln/demo/', '/kiln/demo/../../etc/passwd'), null);
  assert.equal(fileFor('/srv/d', '/kiln/demo/', '/kiln/demo/%2e%2e/%2e%2e/x'), null);
});
