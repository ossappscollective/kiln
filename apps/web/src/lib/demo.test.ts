import assert from 'node:assert/strict';
import test from 'node:test';
import { messageFor } from './api.ts';
import {
  DEMO_BANNER_KEY,
  isDemoStatus,
  RECORDED_BANNER_KEY,
  STATIC_DEMO,
  siteRootOf,
} from './demo.ts';
import { t } from './i18n/t.ts';

test('only an answer that says demo: true is the demo workspace', () => {
  assert.equal(isDemoStatus({ demo: true, seededAt: 1, workspace: null }), true);
  assert.equal(isDemoStatus({ demo: false }), false);
  assert.equal(isDemoStatus({ demo: 'true' }), false);
  assert.equal(isDemoStatus({}), false);
  assert.equal(isDemoStatus(null), false);
  assert.equal(isDemoStatus(undefined), false);
  assert.equal(isDemoStatus('<!doctype html>'), false);
});

test('the bar says what the demo is', () => {
  assert.match(t(DEMO_BANNER_KEY), /^Demo workspace/);
  assert.match(t(DEMO_BANNER_KEY), /nothing leaves your machine/);
});

test('the hosted demo bar is off in a normal build and says what the demo is', () => {
  assert.equal(STATIC_DEMO, false);
  assert.match(
    t(RECORDED_BANNER_KEY),
    /^Recorded demo: explore every screen, nothing you do is saved$/,
  );
});

test('the website is the folder above the demo, whatever the sub-path', () => {
  assert.equal(siteRootOf('https://x.github.io/kiln/demo/'), 'https://x.github.io/kiln/');
  assert.equal(
    siteRootOf('https://x.github.io/kiln/demo/#/portfolio?a=1'),
    'https://x.github.io/kiln/',
  );
  assert.equal(siteRootOf('https://x.github.io/kiln/demo/index.html'), 'https://x.github.io/kiln/');
  assert.equal(siteRootOf('https://x.github.io/kiln/demo'), 'https://x.github.io/kiln/');
  assert.equal(siteRootOf('https://demo.example.com/'), 'https://demo.example.com/');
  assert.equal(siteRootOf('https://example.com/demo/'), 'https://example.com/');
});

test('the refusal of a write is a sentence of the errors catalog, not a raw code', () => {
  const sentence = messageFor(403, {
    error: 'static_demo',
    code: 'demo.readOnly',
    message: 'English fallback',
  });
  assert.match(sentence, /recorded demo/i);
  assert.match(sentence, /nothing you do is saved/);
});
