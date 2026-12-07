import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { site } from '../lib/config.mjs';
import { builtSite, read, tags } from './helpers.mjs';

const { outDir } = builtSite();
const html = read(outDir, 'index.html');
const repo = new URL('../../', import.meta.url).pathname;
const cssOf = (f) => readFileSync(new URL(`../static/css/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The chapters of the feature stage, each with its heading, illustration and links. */
function chapters() {
  const section = /<section[^>]*id="features"[\s\S]*?<\/section>/.exec(html)[0];
  return section.split('<article class="chapter"').slice(1).map((c) => `<article class="chapter"${c}`.split('</article>')[0]);
}

test('the feature stage: eight chapters, each with a heading, one honest illustration and a way to read more', () => {
  const list = chapters();
  assert.equal(list.length, 8);
  const names = new Set();
  for (const c of list) {
    const t = tags(c);
    const article = t[0];
    assert.ok('data-chapter' in article.attrs && article.attrs['data-name'] && article.attrs['data-icon'], 'chapter data attributes');
    assert.ok(!names.has(article.attrs['data-name']), 'chapter names are unique');
    names.add(article.attrs['data-name']);
    assert.equal(t.filter((x) => x.name === 'h3').length, 1, 'one heading');
    assert.ok(article.attrs['aria-labelledby'] && c.includes(`id="${article.attrs['aria-labelledby']}"`), 'chapter is labelled by its heading');
    const fig = t.find((x) => x.name === 'figure');
    assert.ok(fig && 'data-viz' in fig.attrs, 'figure with data-viz');
    assert.ok(Number(fig.attrs['data-steps']) >= 4, 'a step count');
    const card = t.find((x) => x.name === 'div' && /viz-card/.test(x.attrs.class ?? ''));
    assert.equal(card.attrs.role, 'img');
    assert.ok(card.attrs['aria-label'].length > 60, 'the illustration is described');
    assert.ok(/class="viz-body"[^>]*aria-hidden="true"/.test(c), 'the drawn parts are hidden from assistive technology');
    assert.ok(c.includes('made-up data'), 'the illustration says it is made up');
    assert.ok(t.some((x) => x.name === 'a' && x.attrs.class === 'more'), 'a Read more link');
  }
});

test('every design record the chapters and tiles link to exists in the repository', () => {
  const links = [...html.matchAll(/href="[^"]*\/blob\/main\/(docs\/[^"#]+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 8, `${links.length} links to files of the repository`);
  for (const rel of links) assert.ok(existsSync(path.join(repo, rel)), `${rel} does not exist`);
});

test('the page keeps the ids the navigation and the footer use', () => {
  for (const id of ['features', 'screenshots', 'more', 'how-it-works', 'security', 'download', 'self-host', 'docs']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.includes('data-stage') && html.includes('data-stage-slides'));
});

test('motion is opt-in: hidden and start states exist only under html.anim, and anim is never set for reduced motion', () => {
  const boot = /<script>(\(function\(\)\{var d=[\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  assert.ok(boot.includes("add('anim')") && boot.includes('prefers-reduced-motion: reduce') && /static/.test(boot), 'the head script decides');
  assert.ok(boot.includes("contains('ready')") && boot.includes("remove('anim')"), 'a failsafe takes anim away when the page script never starts');
  for (const f of ['home.css', 'stage.css']) {
    const css = cssOf(f);
    for (const m of css.matchAll(/([^{}]+)\{/g)) {
      const sel = m[1].trim();
      if (/:not\(\.in\)/.test(sel)) assert.ok(/^html\.anim\b/.test(sel), `${f}: a hidden start state outside html.anim: ${sel}`);
    }
    // a looping animation runs only with motion on (html.anim) or while the script marks the tour (has-tour)
    for (const m of css.matchAll(/([^{}]+)\{[^{}]*\banimation:[^{}]*\}/g)) {
      const sel = m[1].trim();
      assert.ok(/^html\.anim\b|\.has-tour\b|^\.is-touring\b/.test(sel), `${f}: animation outside html.anim: ${sel}`);
    }
  }
  const home = cssOf('home.css');
  assert.match(home, /\.viz\s*\{\s*--step:\s*99;?\s*\}/, 'without motion an illustration shows its finished state');
  assert.match(home, /html\.anim \.viz\s*\{\s*--step:\s*0;?\s*\}/);
});

test('illustrations animate only transform, opacity, stroke offsets and clip paths (no layout properties)', () => {
  const css = cssOf('home.css');
  const vz = /\.vz\s*\{[\s\S]*?transition:([^;]+);/.exec(css)[1];
  for (const prop of vz.split(/,(?![^(]*\))/).map((p) => p.trim().split(/\s+/)[0])) {
    assert.ok(['opacity', 'transform', 'stroke-dashoffset', 'clip-path', 'background-color', 'border-color', 'color'].includes(prop), `.vz transitions ${prop}`);
  }
});

test('every control the script builds is a real button with a name, and the pause control names its action', () => {
  const stage = readFileSync(new URL('../static/js/stage.js', import.meta.url), 'utf8');
  assert.ok(stage.includes("'Pause the animation'") && stage.includes("replace('Pause', 'Play')"));
  assert.ok(stage.includes("b.type = 'button'") && stage.includes("setAttribute('aria-label'") && stage.includes("'aria-current'"));
  const show = readFileSync(new URL('../static/js/showcase.js', import.meta.url), 'utf8');
  assert.ok(show.includes("'tablist'") === false && show.includes("'tab'") && show.includes("'tabpanel'") && show.includes('ArrowRight'));
});

test('honest wording: store writes off by default, never a cause, early release', () => {
  assert.ok(html.includes('Early release: tested on fixtures and simulated stores'));
  assert.ok(html.includes('never a cause'));
  assert.ok(html.includes('A reading of the numbers, never a cause.'));
  assert.ok(html.includes('Store writes are off until you enable them'));
  assert.ok(/Lifecycle/.test(site.description));
  // nothing promises a cause
  assert.ok(!/caused by|because of your release|root cause/i.test(html));
});

test('every "Try the demo" call to action opens the hosted demo, and the page says it is a recording', () => {
  const links = tags(html).filter((t) => t.name === 'a' && t.attrs.href === './demo/');
  assert.ok(links.length >= 3, `hero, demo tile and closing band link to ./demo/ (found ${links.length})`);
  for (const m of html.matchAll(/<a[^>]*>\s*Try the demo\s*<\/a>/g)) assert.match(m[0], /href="\.\/demo\/"/, 'a "Try the demo" button must open the hosted demo');
  assert.ok(!/href="\.\/docs\/demo\/"[^>]*>\s*Try the demo/.test(html), 'no "Try the demo" button points at the guide');
  assert.match(html, /recorded/i);
  assert.match(html, /read-only/i);
  assert.match(html, /pnpm demo/, 'the real local demo is still named');
});

test('the docs say where the hosted demo is, and stay on the same origin', () => {
  const doc = read(outDir, 'docs/getting-started/index.html');
  assert.ok(doc.includes('href="../../demo/"'), 'getting started links to the hosted demo with a relative address');
  assert.ok(!doc.includes('ossappscollective.github.io/kiln/demo/'), 'the published address is rewritten to a relative one');
  const demoDoc = read(outDir, 'docs/demo/index.html');
  assert.ok(demoDoc.includes('href="../../demo/"'), 'the demo guide links to the hosted demo');
  assert.match(demoDoc, /recorded/i);
});
