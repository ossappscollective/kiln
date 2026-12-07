import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from '../build.mjs';
import { loadShots, showcaseSection } from '../lib/screenshots.mjs';
import { builtSite, read, resolveInternal, tags, walk } from './helpers.mjs';

// The build copies the bytes without looking at them, so any bytes will do for a .webp name.
const IMG = Buffer.from('RIFF....WEBPVP8 ');
const tmp = (p) => mkdtempSync(path.join(tmpdir(), `kiln-${p}-`));

function fixture(manifest, files) {
  const dir = tmp('shots');
  for (const f of files) writeFileSync(path.join(dir, f), IMG);
  if (manifest) writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}
const entry = (name, theme, extra = {}) => ({ name, title: name, theme, file: `${name}-${theme}.webp`, width: 1600, height: 1000, alt: `Alt for ${name}`, ...extra });

test('without a manifest the home page has no showcase and nothing dangling', () => {
  const outDir = tmp('out');
  build({ outDir, shotsDir: fixture(null, []) });
  const html = read(outDir, 'index.html');
  assert.ok(!html.includes('id="screenshots"'));
  assert.ok(!html.includes('data-showcase'));
  assert.ok(!html.includes('assets/shots/'));
  assert.ok(!html.includes('{{'));
  assert.ok(!existsSync(path.join(outDir, 'assets/shots')), 'the committed shots are not copied without their manifest');
  assert.ok(existsSync(path.join(outDir, 'js/showcase.js')), 'showcase.js is static and harmless without the section');
});

test('with a manifest the showcase is built, only the named files are copied and every reference resolves', () => {
  const dir = fixture(
    {
      version: 2,
      shots: [
        entry('02-app-overview', 'dark'),
        entry('02-app-overview', 'light'),
        entry('04-store-listing', 'dark', { title: 'Store <b>listing</b>', alt: 'A "quoted" <alt>', caption: 'Caption & more' }),
        entry('05-gone', 'dark', { file: 'missing.webp' }),
        entry('06-evil', 'dark', { file: '../evil.webp' }),
        entry('07-png', 'dark', { file: 'big.png' }),
        entry('08-wide', 'dark', { width: 2880 }),
        entry('09-bad', 'dark', { width: 0 }),
      ],
    },
    ['02-app-overview-dark.webp', '02-app-overview-light.webp', '04-store-listing-dark.webp', 'unlisted.webp'],
  );
  const warnings = [];
  const data = loadShots(dir, { warn: (m) => warnings.push(m) });
  assert.deepEqual(
    data.shots.map((s) => s.name),
    ['02-app-overview', '04-store-listing'],
    'the order of the manifest is kept, bad entries are dropped',
  );
  assert.equal(warnings.length, 5);

  const outDir = tmp('out');
  build({ outDir, shotsDir: dir });
  const files = walk(path.join(outDir, 'assets/shots')).sort();
  assert.deepEqual(files, ['02-app-overview-dark.webp', '02-app-overview-light.webp', '04-store-listing-dark.webp']);

  const html = read(outDir, 'index.html');
  const section = /<section[^>]*id="screenshots"[\s\S]*?<\/section>/.exec(html)?.[0];
  assert.ok(section, 'section present');
  const t = tags(section);
  const imgs = t.filter((x) => x.name === 'img');
  assert.equal(imgs.length, 2);
  for (const img of imgs) {
    assert.equal(img.attrs.loading, 'lazy');
    assert.equal(img.attrs.decoding, 'async');
    assert.equal(img.attrs.width, '1600');
    assert.equal(img.attrs.height, '1000');
    assert.ok(img.attrs.alt.length > 3);
  }
  assert.ok(t.some((x) => x.name === 'source' && x.attrs.media === '(prefers-color-scheme: dark)'));
  assert.equal(t.filter((x) => x.name === 'picture').length, 2);
  assert.ok(t.some((x) => x.name === 'dialog'), 'enlarge dialog');
  assert.equal(t.filter((x) => x.name === 'a' && 'data-shot' in x.attrs).length, 2);
  assert.equal(t.filter((x) => 'data-shot-slide' in x.attrs).length, 2);
  // Text from the manifest is escaped.
  assert.ok(!section.includes('<b>listing'));
  assert.ok(section.includes('data-title="Store &lt;b&gt;listing&lt;/b&gt;"'));
  assert.ok(section.includes('Caption &amp; more'));
  // Every link, image and srcset of the section points at a built file.
  const refs = [];
  for (const x of t) {
    if (x.name === 'a' && x.attrs.href) refs.push(x.attrs.href);
    if (x.name === 'img') refs.push(x.attrs.src, x.attrs['data-light'], x.attrs['data-dark']);
    if (x.name === 'source') refs.push(x.attrs.srcset);
  }
  assert.ok(refs.length >= 8);
  for (const ref of refs) {
    const res = resolveInternal(outDir, 'index.html', ref);
    assert.ok(res?.target?.startsWith('assets/shots/'), `${ref} does not resolve`);
  }
});

test('an invalid manifest fails the build loudly, an empty one leaves the section out', () => {
  assert.throws(() => loadShots((() => { const d = tmp('bad'); writeFileSync(path.join(d, 'manifest.json'), '{nope'); return d; })()), /not valid JSON/);
  const dir = fixture({ version: 2, shots: [] }, []);
  assert.equal(loadShots(dir), null);
  assert.equal(showcaseSection(null, './'), '');
  const out = tmp('out');
  mkdirSync(out, { recursive: true });
  build({ outDir: out, shotsDir: dir });
  assert.ok(!read(out, 'index.html').includes('id="screenshots"'));
});

// The committed set (written by site/tools/optimize-screenshots.py) is what the live page ships.
test('the committed screenshots are small, right-sized WebP files with both themes', () => {
  const dir = new URL('../static/assets/shots/', import.meta.url).pathname;
  const data = loadShots(dir, { warn: (m) => assert.fail(m) });
  assert.ok(data, 'site/static/assets/shots/manifest.json exists');
  assert.ok(data.shots.length >= 6 && data.shots.length <= 10, `${data.shots.length} shots`);
  let total = 0;
  for (const g of data.shots) {
    assert.ok(g.themes.light && g.themes.dark, `${g.name}: both themes`);
    assert.ok(g.title && g.caption && g.alt, `${g.name}: title, caption and alt`);
    for (const v of Object.values(g.themes)) {
      const size = statSync(path.join(dir, v.file)).size;
      total += size;
      assert.ok(v.width <= 1600, `${v.file} is ${v.width} px wide`);
      assert.ok(size < 150 * 1024, `${v.file} is ${Math.round(size / 1024)} KiB`);
    }
  }
  assert.ok(total < 2 * 1024 * 1024, `${Math.round(total / 1024)} KiB in all`);
  const unlisted = walk(dir).filter((f) => f !== 'manifest.json' && !data.shots.some((g) => Object.values(g.themes).some((v) => v.file === f)));
  assert.deepEqual(unlisted, [], 'every file in the folder is named by the manifest');
});

test('the built home page loads no image eagerly: every screenshot is lazy', () => {
  const { outDir } = builtSite();
  const imgs = tags(read(outDir, 'index.html')).filter((x) => x.name === 'img' && /assets\/shots\//.test(x.attrs.src ?? ''));
  assert.ok(imgs.length >= 6);
  for (const img of imgs) assert.equal(img.attrs.loading, 'lazy');
});
