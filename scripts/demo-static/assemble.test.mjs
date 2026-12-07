import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assemble, checkDemoBuild, checkNormalBuild, findMarkers } from './assemble.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'kiln-assemble-test-'));
const put = (dir, file, text) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const fixture = JSON.stringify({
  version: 1,
  recordedAt: 1,
  bodies: [{}],
  entries: {
    'GET /api/me': { s: 200, t: 'application/json', b: 0 },
    'GET /demo/status': { s: 200, t: 'application/json', b: 0 },
  },
});
const goodDemo = (dir) => {
  put(
    dir,
    'index.html',
    '<script type="module" src="./assets/index-1.js"></script><link rel="icon" href="./favicon.svg">',
  );
  put(dir, 'assets/index-1.js', 'x({error:"not_in_static_demo"})');
  put(dir, 'demo-fixture.json', fixture);
};

test('a normal build with no replay code is fine; one with the code or the recording is not', () => {
  const dir = temp();
  try {
    put(dir, 'index.html', '<div id="app"></div>');
    put(dir, 'assets/index.js', 'console.log("demo.readOnly demo.recorded")'); // the catalog strings are in every build
    assert.deepEqual(checkNormalBuild(dir), []);
    put(dir, 'assets/more.js', 'a="not_in_static_demo"');
    assert.match(checkNormalBuild(dir)[0], /replay code in the normal build/);
    rmSync(join(dir, 'assets/more.js'));
    put(dir, 'demo-fixture.json', '{}');
    assert.ok(checkNormalBuild(dir).some((p) => /is in the normal build/.test(p)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing build is reported, not a crash', () => {
  assert.match(checkNormalBuild('/nonexistent-kiln')[0], /no index.html/);
  assert.match(checkDemoBuild('/nonexistent-kiln')[0], /no index.html/);
});

test('a complete demo build passes', () => {
  const dir = temp();
  try {
    goodDemo(dir);
    assert.deepEqual(checkDemoBuild(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('absolute addresses, a foreign origin, a missing or wrong recording, and missing replay code are caught', () => {
  const dir = temp();
  try {
    goodDemo(dir);
    put(
      dir,
      'index.html',
      '<script src="/assets/a.js"></script><link href="https://fonts.example/x.css">',
    );
    const problems = checkDemoBuild(dir);
    assert.ok(problems.some((p) => /absolute address/.test(p)));
    assert.ok(problems.some((p) => /another origin/.test(p)));
    goodDemo(dir);
    put(dir, 'assets/a.css', 'a{background:url(/img/x.png)}');
    assert.ok(checkDemoBuild(dir).some((p) => /absolute url/.test(p)));
    rmSync(join(dir, 'assets/a.css'));
    put(dir, 'demo-fixture.json', '{"version":1,"entries":{},"bodies":[]}');
    assert.ok(checkDemoBuild(dir).some((p) => /lacks the answers/.test(p)));
    rmSync(join(dir, 'demo-fixture.json'));
    assert.ok(checkDemoBuild(dir).some((p) => /missing/.test(p)));
    goodDemo(dir);
    put(dir, 'assets/index-1.js', 'nothing');
    assert.ok(checkDemoBuild(dir).some((p) => /replay code/.test(p)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('assemble copies the demo under demo/ of the site and refuses an unfinished one', () => {
  const site = temp();
  const demo = temp();
  try {
    put(site, 'index.html', '<h1>site</h1>');
    goodDemo(demo);
    const target = assemble(site, demo);
    assert.equal(target, join(site, 'demo'));
    assert.ok(existsSync(join(site, 'demo/index.html')));
    assert.equal(readFileSync(join(site, 'demo/demo-fixture.json'), 'utf8'), fixture);
    assert.ok(existsSync(join(site, 'index.html')), 'the site stays');
    rmSync(join(demo, 'demo-fixture.json'));
    assert.throws(() => assemble(site, demo), /not ready/);
    assert.throws(() => assemble('/nonexistent-kiln', demo), /site:build/);
  } finally {
    rmSync(site, { recursive: true, force: true });
    rmSync(demo, { recursive: true, force: true });
  }
});

test('findMarkers reads text files only', () => {
  const dir = temp();
  try {
    put(dir, 'a.js', 'not_in_static_demo');
    put(dir, 'b.png', 'not_in_static_demo');
    assert.deepEqual(findMarkers(dir), [{ file: 'a.js', marker: 'not_in_static_demo' }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
