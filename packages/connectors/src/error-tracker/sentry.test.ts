import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crashKindOf } from '@kiln/core';
import { createTrackerAdapter } from './index.ts';
import { SENTRY_CAPABILITIES } from './sentry.ts';
import { fakeTracker, handFixture } from './test-helpers.ts';

// UNVERIFIED: every body is hand written from docs.sentry.io/api (docs/spikes/error-tracker-fixtures/sentry/README.md). No live Sentry was read.

const REF = { organization: 'acme', projectId: '3', projectSlug: 'notes' };
const make = (routes: Parameters<typeof fakeTracker>[0]) => {
  const fake = fakeTracker(routes);
  return {
    fake,
    adapter: createTrackerAdapter({
      baseUrl: 'https://tracker.example',
      token: 'tok_secret_value_123456',
      backend: 'sentry',
      fetch: fake.fetch,
      sleep: async () => {},
    }),
  };
};

test('Sentry has release health, so the vital is a crash-free rate', () => {
  assert.equal(SENTRY_CAPABILITIES.release_health, 'yes');
  assert.equal(SENTRY_CAPABILITIES.issue_users, 'yes');
  assert.equal(crashKindOf(SENTRY_CAPABILITIES), 'crash_free');
});

test('projects are listed per organisation', async () => {
  const { adapter } = make({
    '/api/0/organizations/': { body: handFixture('sentry', 'organizations') },
    '/api/0/organizations/acme/projects/': { body: handFixture('sentry', 'projects') },
  });
  const projects = await (await adapter).listProjects();
  assert.deepEqual(
    projects.map((p) => [p.id, p.slug, p.organization]),
    [
      ['3', 'notes', 'acme'],
      ['4', 'web', 'acme'],
    ],
  );
});

test('releases are read from the organisation with the project filter', async () => {
  const { adapter, fake } = make({
    '/api/0/organizations/acme/releases/': { body: handFixture('sentry', 'releases') },
  });
  const releases = await (await adapter).listReleases(REF);
  assert.equal(new URL(`https://x${fake.calls[0]?.url}`).searchParams.get('project'), '3');
  assert.deepEqual(
    releases.map((r) => [r.name, r.releasedAt !== null]),
    [
      ['com.acme.notes@2.8.0+412', true],
      ['com.acme.notes@2.7.1+405', false],
    ],
  );
});

test('issues: Sentry sort words, unresolved, the release query, string counts, users', async () => {
  const { adapter, fake } = make({
    '/api/0/organizations/acme/issues/': { body: handFixture('sentry', 'issues') },
  });
  const page = await (await adapter).listIssues(
    { ...REF, environment: 'production' },
    { sort: 'volume', release: 'com.acme.notes@2.8.0+412', pageSize: 25, maxPages: 1 },
  );
  const url = new URL(`https://x${fake.calls[0]?.url}`);
  assert.equal(url.searchParams.get('sort'), 'freq');
  assert.equal(url.searchParams.get('query'), 'is:unresolved release:"com.acme.notes@2.8.0+412"');
  assert.equal(url.searchParams.get('environment'), 'production');
  assert.equal(url.searchParams.get('limit'), '25');
  assert.equal(page.issues[0]?.events, 5210);
  assert.equal(page.issues[0]?.users, 1940);
  assert.equal(page.issues[0]?.firstRelease, null, 'the list does not say; the single read does');
});

test('an issue read has its first release', async () => {
  const { adapter } = make({
    '/api/0/organizations/acme/issues/1001/': { body: handFixture('sentry', 'issue-detail') },
  });
  const issue = await (await adapter).getIssue(REF, '1001');
  assert.equal(issue.firstRelease, 'com.acme.notes@2.8.0+412');
});

test('the latest event gives the top in-app frame with its file', async () => {
  const { adapter } = make({
    '/api/0/organizations/acme/issues/1001/events/latest/': {
      body: handFixture('sentry', 'event-latest'),
    },
  });
  const e = await (await adapter).latestEvent(REF, '1001');
  assert.deepEqual(e?.topFrame, {
    file: 'Checkout/Router.swift',
    function: 'Router.route(_:)',
    line: 41,
  });
  assert.equal(e?.handled, false);
  assert.equal(e?.release, 'com.acme.notes@2.8.0+412');
});

test('the daily series is release health: crash-free users and sessions, a day with no sessions is a gap, split by release', async () => {
  const { adapter, fake } = make({
    '/api/0/organizations/acme/sessions/': (url) => ({
      body: handFixture(
        'sentry',
        url.searchParams.get('groupBy') === 'release' ? 'sessions-by-release' : 'sessions-total',
      ),
    }),
  });
  const series = await (await adapter).dailyCrashSeries(REF, {
    from: '2026-11-25',
    to: '2026-11-28',
  });
  const first = new URL(`https://x${fake.calls[0]?.url}`);
  assert.deepEqual(first.searchParams.getAll('field'), [
    'crash_free_rate(user)',
    'crash_free_rate(session)',
  ]);
  assert.equal(first.searchParams.get('interval'), '1d');
  assert.equal(first.searchParams.get('project'), '3');
  assert.equal(series.kind, 'crash_free');
  const users = series.points
    .filter((p) => p.release === null && p.metric === 'crash_free_users')
    .map((p) => [p.day, p.value]);
  assert.deepEqual(users, [
    ['2026-11-25', 0.995],
    ['2026-11-26', 0.99],
    ['2026-11-28', 0.985],
  ]);
  const byRelease = series.points
    .filter((p) => p.release === 'com.acme.notes@2.7.1+405' && p.metric === 'crash_free_sessions')
    .map((p) => p.day);
  assert.deepEqual(byRelease, ['2026-11-25', '2026-11-26', '2026-11-28']);
  assert.deepEqual(series.covered, { from: '2026-11-25', to: '2026-11-28' });
});
