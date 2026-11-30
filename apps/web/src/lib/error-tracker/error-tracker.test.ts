import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRACKER_CAPABILITIES, type TrackerCapabilities } from '@kiln/core';
import {
  backendName,
  checklist,
  connectionState,
  crashText,
  errorText,
  limitText,
  projectOfValue,
  projectOptions,
  safeLink,
  trackerCredentials,
  willNotShow,
  willShow,
} from './error-tracker.ts';

const caps = (
  over: Partial<Record<(typeof TRACKER_CAPABILITIES)[number], 'yes' | 'partial' | 'no'>>,
): TrackerCapabilities => {
  const all = {} as Record<(typeof TRACKER_CAPABILITIES)[number], 'yes' | 'partial' | 'no'>;
  for (const c of TRACKER_CAPABILITIES) all[c] = 'no';
  return { ...all, ...over } as TrackerCapabilities;
};

const GLITCHTIP = caps({
  projects: 'yes',
  releases: 'yes',
  issues: 'yes',
  issue_releases: 'yes',
  latest_event_frames: 'partial',
  daily_crash_events: 'partial',
  daily_by_release: 'partial',
  issue_daily_counts: 'partial',
});

test('the checklist says what will and will not be shown, in the order that matters', () => {
  const rows = checklist(GLITCHTIP);
  assert.deepEqual(
    rows.map((r) => r.capability),
    [
      'release_health',
      'daily_crash_events',
      'daily_by_release',
      'issue_daily_counts',
      'issues',
      'issue_releases',
      'issue_users',
      'latest_event_frames',
      'releases',
    ],
  );
  assert.deepEqual(
    willNotShow(rows).map((r) => r.capability),
    ['release_health', 'issue_users'],
    'GlitchTip has no release health and reports no users',
  );
  assert.ok(willShow(rows).some((r) => r.capability === 'daily_crash_events'));
  assert.ok(
    rows.every((r) => r.text !== ''),
    'every row has words',
  );
});

test('a partial capability states its limit; a plain yes or no states none', () => {
  const rows = checklist(GLITCHTIP);
  const of = (c: string) => rows.find((r) => r.capability === c) as (typeof rows)[number];
  assert.match(limitText(of('latest_event_frames')) ?? '', /debug files/);
  assert.match(limitText(of('daily_crash_events')) ?? '', /cap/);
  assert.match(limitText(of('issue_daily_counts')) ?? '', /cap/);
  assert.equal(limitText(of('issues')), null);
  assert.equal(limitText(of('release_health')), null);
});

test('the crash vital is told in words: a rate only with release health, else a count that says it is not a rate', () => {
  assert.match(crashText('crash_free'), /crash-free rate/);
  assert.match(crashText('crash_events'), /not a crash-free rate/);
  assert.match(crashText('none'), /No crash vital/);
});

test('brand names are not translated and an unknown backend stays as written', () => {
  assert.equal(backendName('glitchtip'), 'GlitchTip');
  assert.equal(backendName('sentry'), 'Sentry');
  assert.equal(backendName('bugsink'), 'Bugsink');
  assert.equal(backendName('rollbar'), 'rollbar');
});

test('projects are options grouped by organisation and sorted; the value finds the project again', () => {
  const projects = [
    { id: '3', slug: 'scanner', name: 'Scanner', organization: 'acme', platform: null },
    { id: '1', slug: 'a', name: 'Alpha', organization: null, platform: null },
    { id: '2', slug: 'b', name: 'Beta', organization: 'acme', platform: null },
  ];
  const options = projectOptions(projects);
  assert.deepEqual(
    options.map((o) => o.label),
    ['acme / Beta', 'acme / Scanner', 'Alpha'],
  );
  assert.equal(projectOfValue(options, options[1]?.value ?? '')?.id, '3');
  assert.equal(projectOfValue(options, 'nope'), null);
});

test('only error tracker credentials are offered', () => {
  const list = [{ kind: 'github_token' }, { kind: 'error_tracker' }, { kind: 'expo' }];
  assert.deepEqual(trackerCredentials(list), [{ kind: 'error_tracker' }]);
  assert.deepEqual(trackerCredentials(undefined), []);
});

test('the connection of an app: none, waiting for the first sync, ok, failed, or its credential is gone', () => {
  const sync = (
    over: Partial<{ lastSuccessAt: number | null; lastError: string | null }> = {},
  ) => ({
    lastAttemptAt: 1,
    lastSuccessAt: 1,
    lastError: null,
    consecutiveFailures: 0,
    lastSeriesDay: '2026-11-28',
    ...over,
  });
  assert.equal(connectionState(null), 'none');
  assert.equal(
    connectionState({ credentialAvailable: true, sync: sync({ lastSuccessAt: null }) }),
    'syncing',
  );
  assert.equal(connectionState({ credentialAvailable: true, sync: sync() }), 'ok');
  assert.equal(
    connectionState({ credentialAvailable: true, sync: sync({ lastError: 'tracker_auth' }) }),
    'error',
  );
  assert.equal(connectionState({ credentialAvailable: false, sync: sync() }), 'credential_missing');
});

test('an error code reads as a sentence; a code nobody knows reads as a plain failure, never raw', () => {
  assert.match(errorText('tracker_auth'), /did not accept the token/);
  assert.match(errorText('tracker_rate_limited'), /slow down/);
  const unknown = errorText('tracker_made_up');
  assert.doesNotMatch(unknown, /tracker_made_up/);
  assert.match(unknown, /could not be read/);
});

test('a link out is https, or http to a loopback address; anything else is text, not a link', () => {
  assert.equal(safeLink('https://sentry.example/issues/1/'), 'https://sentry.example/issues/1/');
  assert.equal(safeLink('http://localhost:8000/issues/1'), 'http://localhost:8000/issues/1');
  for (const bad of [
    'javascript:alert(1)',
    'http://tracker.example.com/x',
    'data:text/html,hi',
    'ftp://x/y',
    '//evil.example',
    '',
    null,
    undefined,
    'not a url',
  ])
    assert.equal(safeLink(bad), null, String(bad));
});
