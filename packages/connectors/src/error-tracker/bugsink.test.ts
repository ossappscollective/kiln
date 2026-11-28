import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crashKindOf } from '@kiln/core';
import { BUGSINK_CAPABILITIES } from './bugsink.ts';
import { createTrackerAdapter } from './index.ts';
import { fakeTracker, handFixture } from './test-helpers.ts';

// UNVERIFIED: every body is hand written from www.bugsink.com/docs/api/ (docs/spikes/error-tracker-fixtures/bugsink/README.md). No live Bugsink was read.

const REF = { organization: null, projectId: '3', projectSlug: 'notes' };
const make = (routes: Parameters<typeof fakeTracker>[0]) => {
  const fake = fakeTracker(routes);
  return {
    fake,
    adapter: createTrackerAdapter({
      baseUrl: 'https://tracker.example',
      token: 'tok_secret_value_123456',
      backend: 'bugsink',
      fetch: fake.fetch,
      sleep: async () => {},
      now: () => Date.parse('2026-11-29T08:00:00Z'),
    }),
  };
};
const API = '/api/canonical/0';

test('Bugsink has no release health: the vital is events per day, all events, not split by release', () => {
  assert.equal(BUGSINK_CAPABILITIES.release_health, 'no');
  assert.equal(BUGSINK_CAPABILITIES.daily_by_release, 'no');
  assert.equal(BUGSINK_CAPABILITIES.issue_releases, 'no');
  assert.equal(crashKindOf(BUGSINK_CAPABILITIES), 'crash_events');
});

test('projects follow the cursor in the body, on our own host; a project has no organisation', async () => {
  const { adapter, fake } = make({
    [`${API}/projects/`]: { body: handFixture('bugsink', 'projects') },
    [`${API}/projects/?cursor=CURSOR2`]: { body: handFixture('bugsink', 'projects-page2') },
  });
  const projects = await (await adapter).listProjects();
  assert.deepEqual(
    projects.map((p) => [p.id, p.slug, p.organization]),
    [
      ['3', 'notes', null],
      ['4', 'web', null],
    ],
  );
  assert.deepEqual(
    fake.calls.map((c) => c.url),
    [`${API}/projects/`, `${API}/projects/?cursor=CURSOR2`],
  );
});

test('releases come with the project id', async () => {
  const { adapter, fake } = make({
    [`${API}/releases/?project=3`]: { body: handFixture('bugsink', 'releases') },
  });
  const releases = await (await adapter).listReleases(REF);
  assert.equal(fake.calls[0]?.url, `${API}/releases/?project=3`);
  assert.deepEqual(
    releases.map((r) => r.name),
    ['com.acme.notes@2.8.0+412', '2.7.1'],
  );
});

test('issues: its own sort and state words; no release, no users, no level, no link', async () => {
  const { adapter, fake } = make({
    [`${API}/issues/`]: { body: handFixture('bugsink', 'issues') },
  });
  const page = await (await adapter).listIssues(REF, { sort: 'volume', maxPages: 1 });
  const url = new URL(`https://x${fake.calls[0]?.url}`);
  assert.equal(url.searchParams.get('sort'), 'digested_event_count');
  assert.equal(url.searchParams.get('order'), 'desc');
  assert.equal(url.searchParams.get('state'), 'unresolved');
  const first = page.issues[0];
  assert.equal(first?.title, 'EXC_BAD_ACCESS: CheckoutSheet.present()');
  assert.equal(first?.shortId, 'NOTES-1');
  assert.equal(first?.events, 5210);
  assert.equal(first?.users, null);
  assert.equal(first?.firstRelease, null);
  assert.equal(first?.permalink, null);
  assert.equal(first?.firstSeen, Date.parse('2026-10-09T10:15:00Z'));
});

test('the latest event: the list, then the detail; frames only if the payload has them', async () => {
  const { adapter } = make({
    [`${API}/events/`]: { body: handFixture('bugsink', 'events') },
    [`${API}/events/e0000000-0000-4000-8000-0000000000aa/`]: {
      body: handFixture('bugsink', 'event-detail'),
    },
  });
  const e = await (await adapter).latestEvent(REF, 'a1c0d1e2-0000-4000-8000-000000000001');
  assert.deepEqual(e?.topFrame, {
    file: 'Checkout/CheckoutSheet.swift',
    function: 'present()',
    line: 88,
  });
  assert.equal(e?.handled, false);
  assert.equal(e?.release, 'com.acme.notes@2.8.0+412');
});

test('the daily series sums the hourly buckets per day; a day with no bucket is zero; the note says every event is counted', async () => {
  const { adapter, fake } = make({
    [`${API}/projects/3/event-counts/`]: { body: handFixture('bugsink', 'event-counts') },
  });
  const series = await (await adapter).dailyCrashSeries(REF, {
    from: '2026-11-26',
    to: '2026-11-28',
  });
  const url = new URL(`https://x${fake.calls[0]?.url}`);
  assert.equal(url.searchParams.get('start'), '2026-11-26T00:00:00.000Z');
  assert.equal(url.searchParams.get('end'), '2026-11-29T00:00:00.000Z');
  assert.equal(series.kind, 'crash_events');
  assert.deepEqual(series.notes, ['all_events']);
  assert.ok(series.points.every((p) => p.release === null));
  assert.deepEqual(
    series.points.map((p) => [p.day, p.value]),
    [
      ['2026-11-26', 0],
      ['2026-11-27', 10],
      ['2026-11-28', 20],
    ],
  );
  assert.deepEqual(series.covered, { from: '2026-11-26', to: '2026-11-28' });
});

test('a read older than the 90 days Bugsink allows is cut, and the partial first day is left out', async () => {
  const { adapter, fake } = make({
    [`${API}/projects/3/event-counts/`]: { body: { buckets: [] } },
  });
  const series = await (await adapter).dailyCrashSeries(REF, {
    from: '2026-01-01',
    to: '2026-11-28',
  });
  const url = new URL(`https://x${fake.calls[0]?.url}`);
  assert.equal(url.searchParams.get('start'), '2026-09-01T08:00:00.000Z');
  assert.equal(series.covered?.from, '2026-09-02');
});
