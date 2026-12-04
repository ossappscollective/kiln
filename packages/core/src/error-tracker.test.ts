import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSecret, checkSecret, credentialKindInfo, isCredentialKind } from './credentials.ts';
import {
  crashKindOf,
  ISSUE_MARKER_MIN_EVENTS,
  isBigIssue,
  normalizeTrackerBaseUrl,
  TRACKER_CAPABILITIES,
  type TrackerCapabilities,
  trackerText,
} from './error-tracker.ts';
import { supports } from './platform.ts';

const caps = (
  over: Partial<Record<(typeof TRACKER_CAPABILITIES)[number], 'yes' | 'partial' | 'no'>>,
) => {
  const all = {} as Record<(typeof TRACKER_CAPABILITIES)[number], 'yes' | 'partial' | 'no'>;
  for (const c of TRACKER_CAPABILITIES) all[c] = 'no';
  return { ...all, ...over } as TrackerCapabilities;
};

test('the base URL: https, or http to localhost; no user name, query or fragment; no trailing slash; a path prefix is kept', () => {
  assert.deepEqual(normalizeTrackerBaseUrl(' https://sentry.io/ '), {
    ok: true,
    url: 'https://sentry.io',
  });
  assert.deepEqual(normalizeTrackerBaseUrl('https://host.example/sentry//'), {
    ok: true,
    url: 'https://host.example/sentry',
  });
  assert.deepEqual(normalizeTrackerBaseUrl('http://localhost:9000'), {
    ok: true,
    url: 'http://localhost:9000',
  });
  assert.deepEqual(normalizeTrackerBaseUrl('http://127.0.0.1:8000/'), {
    ok: true,
    url: 'http://127.0.0.1:8000',
  });
  for (const bad of [
    '',
    'sentry.io',
    'http://tracker.example.com',
    'ftp://tracker.example.com',
    'https://user:pw@tracker.example.com',
    'https://tracker.example.com/?x=1',
    'https://tracker.example.com/#top',
    `https://${'a'.repeat(400)}.example.com`,
  ])
    assert.deepEqual(normalizeTrackerBaseUrl(bad), { ok: false, code: 'tracker_url_invalid' }, bad);
});

test('the crash vital: a rate only with release health, else events, else nothing', () => {
  assert.equal(
    crashKindOf(caps({ release_health: 'yes', daily_crash_events: 'yes' })),
    'crash_free',
  );
  assert.equal(crashKindOf(caps({ daily_crash_events: 'partial' })), 'crash_events');
  assert.equal(crashKindOf(caps({ issues: 'yes' })), 'none');
});

test('a new issue is a marker only from the volume bar (events or users)', () => {
  assert.equal(isBigIssue({ events: ISSUE_MARKER_MIN_EVENTS - 1, users: null }), false);
  assert.equal(isBigIssue({ events: ISSUE_MARKER_MIN_EVENTS, users: null }), true);
  assert.equal(isBigIssue({ events: 3, users: 80 }), true);
  assert.equal(isBigIssue({ events: 3, users: 0 }), false);
});

test('tracker text is one capped line, control characters dropped', () => {
  assert.equal(trackerText('a\nb\u0000c'), 'a b c');
  assert.equal(trackerText('x'.repeat(500)).length, 200);
  assert.equal(trackerText('x'.repeat(500)).endsWith('…'), true);
  assert.equal(trackerText(undefined), '');
});

test('the error_tracker credential: a JSON secret with the address, the token and an optional backend; the token is masked', () => {
  assert.equal(isCredentialKind('error_tracker'), true);
  const secret = buildSecret('error_tracker', {
    baseUrl: ' https://glitchtip.example.com ',
    token: ' tok_123 ',
    backend: ' GlitchTip ',
  });
  assert.deepEqual(JSON.parse(secret), {
    baseUrl: 'https://glitchtip.example.com',
    token: 'tok_123',
    backend: 'glitchtip',
  });
  assert.equal(checkSecret('error_tracker', secret), undefined);
  assert.deepEqual(
    JSON.parse(buildSecret('error_tracker', { baseUrl: 'https://a.example', token: 't' })),
    {
      baseUrl: 'https://a.example',
      token: 't',
    },
  );
  assert.match(
    checkSecret('error_tracker', buildSecret('error_tracker', { baseUrl: '', token: 't' })) ?? '',
    /address/,
  );
  assert.match(
    checkSecret(
      'error_tracker',
      buildSecret('error_tracker', { baseUrl: 'http://tracker.example.com', token: 't' }),
    ) ?? '',
    /https/,
  );
  assert.match(
    checkSecret(
      'error_tracker',
      buildSecret('error_tracker', { baseUrl: 'https://a.example', token: '' }),
    ) ?? '',
    /token/,
  );
  assert.match(
    checkSecret('error_tracker', JSON.stringify({ baseUrl: 'https://a.example', token: 'a b' })) ??
      '',
    /no spaces/,
  );
  assert.match(
    checkSecret(
      'error_tracker',
      buildSecret('error_tracker', {
        baseUrl: 'https://a.example',
        token: 't',
        backend: 'rollbar',
      }),
    ) ?? '',
    /sentry, glitchtip or bugsink/,
  );
  assert.equal(checkSecret('error_tracker', 'not json'), 'The secret could not be read.');
  const token = credentialKindInfo.error_tracker.fields.find((f) => f.name === 'token');
  assert.equal(token?.secret, true);
});

test('every platform can be tracked (errorTrackerApi)', () => {
  assert.equal(supports('ios', 'errorTrackerApi'), true);
  assert.equal(supports('macos', 'errorTrackerApi'), true);
  assert.equal(supports('android', 'errorTrackerApi'), true);
});
