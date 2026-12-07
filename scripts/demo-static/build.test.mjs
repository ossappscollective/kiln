// Builds the web app both ways into temporary folders and checks them: the normal build holds none of the replay code, the demo build is
// complete. It runs vite (about ten seconds each), so it is skipped when the web app's dependencies are not installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDemoBuild, checkNormalBuild } from './assemble.mjs';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/web');
const vite = join(web, 'node_modules/.bin/vite');
const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixture/demo-fixture.json');
const skip = !existsSync(vite) ? 'the web app is not installed' : false;

const build = (args) => {
  const out = mkdtempSync(join(tmpdir(), 'kiln-web-build-'));
  const run = spawnSync(vite, ['build', '--outDir', out, '--emptyOutDir', ...args], {
    cwd: web,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  return out;
};

test('the normal build holds no replay code and no recording', { skip, timeout: 180_000 }, () => {
  const out = build([]);
  try {
    assert.deepEqual(checkNormalBuild(out), []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the demo build is complete, relative and has the replay code', {
  skip: skip || (!existsSync(fixture) && 'no recording is committed yet'),
  timeout: 180_000,
}, () => {
  const out = build(['--mode', 'static-demo']);
  try {
    assert.deepEqual(checkDemoBuild(out), []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
