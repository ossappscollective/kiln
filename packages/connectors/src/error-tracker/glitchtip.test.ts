import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crashKindOf } from '@kiln/core';
import { TrackerError } from './errors.ts';
import {
  GLITCHTIP_CAPABILITIES,
  GLITCHTIP_EVENT_PAGE,
  GLITCHTIP_EVENT_PAGES,
} from './glitchtip.ts';
import { createTrackerAdapter } from './index.ts';
import { fakeTracker, glitchtipFixture, glitchtipLinkHeader } from './test-helpers.ts';

// Every body here is a sanitised answer of a real GlitchTip 7.0.0 (docs/spikes/error-tracker-fixtures/glitchtip).

const REF = { organization: 'acme', projectId: '3', projectSlug: 'scanner' };
const BASE = {
  baseUrl: 'https://tracker.example',
  token: 'tok_secret_value_123456',
  backend: 'glitchtip' as const,
};

const adapterFor = (routes: Parameters<typeof fakeTracker>[0]) => {
  const fake = fakeTracker(routes);
  return {
    fake,
    adapter: createTrackerAdapter({ ...BASE, fetch: fake.fetch, sleep: async () => {} }),
  };
};

test('the capabilities say what GlitchTip 7 has: no release health, no users, events counted', () => {
  assert.equal(GLITCHTIP_CAPABILITIES.release_health, 'no');
  assert.equal(GLITCHTIP_CAPABILITIES.issue_users, 'no');
  assert.equal(GLITCHTIP_CAPABILITIES.issue_releases, 'yes');
  assert.equal(GLITCHTIP_CAPABILITIES.daily_crash_events, 'partial');
  assert.equal(crashKindOf(GLITCHTIP_CAPABILITIES), 'crash_events');
});

test('probe: the token works, and the version is read from the settings', async () => {
  const { adapter } = adapterFor({
    '/api/0/': { body: { version: '0', user: { id: '1' } } },
    '/api/settings/': { body: { version: '7.0.0', iPaidForGlitchTip: false } },
  });
  const probe = await (await adapter).probe();
  assert.equal(probe.backend, 'glitchtip');
  assert.equal(probe.version, '7.0.0');
  assert.equal(probe.capabilities.release_health, 'no');
});

test('projects come from /api/0/projects/ with the organisation nested in each', async () => {
  const { adapter } = adapterFor({ '/api/0/projects/': { body: glitchtipFixture('projects') } });
  const projects = await (await adapter).listProjects();
  assert.deepEqual(
    projects.map((p) => [p.id, p.slug, p.organization, p.platform]),
    [
      ['3', 'scanner', 'acme', 'react-native'],
      ['2', 'ossweather', 'acme', 'react-native'],
    ],
  );
});

test('releases are read from the project path (the organisation route ignores the project filter) and carry their dates', async () => {
  const { adapter, fake } = adapterFor({
    '/api/0/projects/acme/scanner/releases/?limit=100': {
      body: glitchtipFixture('project-releases'),
    },
  });
  const releases = await (await adapter).listReleases(REF);
  assert.equal(fake.calls[0]?.url, '/api/0/projects/acme/scanner/releases/?limit=100');
  assert.equal(releases.length, 10);
  assert.equal(releases[0]?.name, 'com.acme.wallet@ios@2.00.1+71');
  assert.equal(releases[0]?.releasedAt, Date.parse('2026-11-24T22:21:54.405Z'));
  assert.equal(releases[0]?.createdAt, Date.parse('2026-11-24T22:21:54.422Z'));
});

test('environments come from the project, hidden ones left out', async () => {
  const { adapter } = adapterFor({
    '/api/0/projects/acme/scanner/environments/': {
      body: [
        ...(glitchtipFixture('environments') as object[]),
        { name: 'old', id: 1, isHidden: true },
      ],
    },
  });
  assert.deepEqual(await (await adapter).listEnvironments(REF), ['development', 'production']);
});

test('issues: GlitchTip sort words, the release query, the environment, first and last release from the list, users unreported', async () => {
  const { adapter, fake } = adapterFor({
    '/api/0/organizations/acme/issues/': () => ({ body: glitchtipFixture('issues') }),
  });
  const a = await adapter;
  const page = await a.listIssues(REF, {
    sort: 'volume',
    release: 'com.acme.scanner@ios@2.00.1+92',
    pageSize: 25,
    maxPages: 1,
  });
  const url = new URL(`https://x${fake.calls[0]?.url}`);
  assert.equal(url.searchParams.get('project'), '3');
  assert.equal(url.searchParams.get('sort'), '-count', 'Sentry freq would be a 422 here');
  assert.equal(url.searchParams.get('query'), 'release:com.acme.scanner@ios@2.00.1+92');
  assert.equal(url.searchParams.get('limit'), '25');
  const first = page.issues[0];
  assert.equal(first?.id, '4172');
  assert.equal(first?.events, 316, 'count is a string in the answer');
  assert.equal(first?.users, 0);
  assert.equal(first?.level, 'error');
  assert.equal(first?.firstRelease, 'com.acme.scanner@android.playstore@1.26.1+164');
  assert.equal(first?.lastRelease, 'com.acme.scanner@android.playstore@2.00.1+167');
  assert.equal(first?.firstSeen, Date.parse('2026-10-20T14:44:52.795Z'));
  assert.match(first?.permalink ?? '', /^https:\/\/tracker\.example\/scanner\/issues\/4172$/);
  assert.equal(page.issues[1]?.level, 'fatal');
  await a.listIssues({ ...REF, environment: 'production' }, { sort: 'new', maxPages: 1 });
  const second = new URL(`https://x${fake.calls[1]?.url}`);
  assert.equal(second.searchParams.get('sort'), '-first_seen');
  assert.equal(second.searchParams.get('environment'), 'production');
});

test('issues are paged through the wrapped Link header, on our own host', async () => {
  const link = glitchtipLinkHeader();
  const { adapter, fake } = adapterFor({
    '/api/0/organizations/acme/issues/?project=3&limit=25&sort=-count': {
      body: glitchtipFixture<object[]>('issues').slice(0, 2),
      headers: { link },
    },
    '/api/0/organizations/acme/issues/?cursor=CURSOR&limit=25&project=3': {
      body: glitchtipFixture<object[]>('issues').slice(2, 3),
    },
  });
  const page = await (await adapter).listIssues(REF, { sort: 'volume', pageSize: 25, maxPages: 3 });
  assert.equal(page.issues.length, 3);
  assert.equal(page.truncated, false);
  assert.equal(fake.calls.length, 2);
});

test('an incremental read by last seen stops at the first page whose issues are older than `since`', async () => {
  const all = glitchtipFixture<{ lastSeen: string }[]>('issues');
  const { adapter, fake } = adapterFor({
    '/api/0/organizations/acme/issues/?project=3&limit=100&sort=-last_seen': {
      body: all,
      headers: { link: glitchtipLinkHeader() },
    },
  });
  const since = Math.max(...all.map((i) => Date.parse(i.lastSeen)));
  const page = await (await adapter).listIssues(REF, { sort: 'recent', since, maxPages: 5 });
  assert.ok(page.issues.every((i) => (i.lastSeen ?? 0) >= since));
  assert.equal(fake.calls.length, 1, 'the next page is not asked for');
});

test('the latest event: the top in-app frame with a file, whether it was handled', async () => {
  const { adapter } = adapterFor({
    '/api/0/organizations/acme/issues/4172/events/latest/': {
      body: glitchtipFixture('event-latest-js'),
    },
    '/api/0/organizations/acme/issues/4327/events/latest/': {
      body: glitchtipFixture('event-latest-native'),
    },
    '/api/0/organizations/acme/issues/5691/events/latest/': {
      body: glitchtipFixture('event-latest-hang'),
    },
    '/api/0/organizations/acme/issues/1/events/latest/': {
      status: 404,
      body: { detail: 'Not found' },
    },
  });
  const a = await adapter;
  const js = await a.latestEvent(REF, '4172');
  assert.deepEqual(js?.topFrame, {
    file: '/./app/models/OCRDocument.ts',
    function: 'OCRDocument.save',
    line: 570,
  });
  assert.equal(js?.handled, true);
  assert.equal(js?.release, 'com.acme.scanner@android.playstore@2.00.1+167');
  assert.equal(js?.frameCount, 2);
  // A native crash and an app hang had frames with no file name (no debug files): no file, said as such, never a guess.
  const native = await a.latestEvent(REF, '4327');
  assert.equal(native?.topFrame, null);
  assert.equal(native?.handled, false);
  assert.ok((native?.frameCount ?? 0) > 0);
  assert.equal((await a.latestEvent(REF, '5691'))?.topFrame, null);
  assert.equal(await a.latestEvent(REF, '1'), null);
});

test('an issue is read from the organisation route', async () => {
  const { adapter } = adapterFor({
    '/api/0/organizations/acme/issues/4327/': { body: glitchtipFixture('issue-detail') },
  });
  const issue = await (await adapter).getIssue(REF, '4327');
  assert.equal(issue.shortId, 'SCANNER-2L0');
  assert.equal(issue.level, 'fatal');
  assert.equal(issue.events, 36);
});

type Ev = { dateCreated: string; tags: unknown[]; entries: unknown[] };
const event = (
  iso: string,
  release: string,
  handled: boolean | null,
  environment = 'production',
): Ev => ({
  dateCreated: iso,
  tags: [
    { key: 'release', value: release },
    { key: 'environment', value: environment },
  ],
  entries:
    handled === null
      ? [{ type: 'message', data: {} }]
      : [
          {
            type: 'exception',
            data: { values: [{ type: 'X', value: 'y', mechanism: { type: 'm', handled } }] },
          },
        ],
});

test('the daily series is COUNTED from the events: crash = unhandled; a quiet day is a zero; the total and the split by release', async () => {
  const fixtureEvents = glitchtipFixture<Ev[]>('project-events-page');
  assert.ok(fixtureEvents.length > 0, 'the real shape has dateCreated, tags and entries');
  const events = [
    event('2026-11-28T10:00:00Z', 'r@2', false),
    event('2026-11-28T09:00:00Z', 'r@2', false),
    event('2026-11-28T08:00:00Z', 'r@1', true),
    event('2026-11-26T08:00:00Z', 'r@1', false),
    event('2026-11-26T07:00:00Z', 'r@1', null),
    event('2026-11-26T06:00:00Z', 'r@1', false, 'development'),
  ];
  const { adapter, fake } = adapterFor({
    '/api/0/projects/acme/scanner/events/': (url) => {
      assert.equal(url.searchParams.get('limit'), String(GLITCHTIP_EVENT_PAGE));
      assert.equal(url.searchParams.get('start'), '2026-11-25T00:00:00Z');
      assert.equal(url.searchParams.get('end'), '2026-11-29T00:00:00Z');
      return { body: events };
    },
  });
  const series = await (await adapter).dailyCrashSeries(
    { ...REF, environment: 'production' },
    { from: '2026-11-25', to: '2026-11-28' },
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(series.kind, 'crash_events');
  assert.deepEqual(series.notes, ['events_counted']);
  assert.deepEqual(series.covered, { from: '2026-11-25', to: '2026-11-28' });
  const totals = series.points.filter((p) => p.release === null).map((p) => [p.day, p.value]);
  assert.deepEqual(totals, [
    ['2026-11-25', 0],
    ['2026-11-26', 1],
    ['2026-11-27', 0],
    ['2026-11-28', 2],
  ]);
  const split = series.points
    .filter((p) => p.release !== null)
    .map((p) => [p.day, p.release, p.value]);
  assert.deepEqual(split, [
    ['2026-11-26', 'r@1', 1],
    ['2026-11-28', 'r@2', 2],
  ]);
});

test('a read that hits the page cap leaves out the oldest day it saw (a partial day is never a number)', async () => {
  const pages = GLITCHTIP_EVENT_PAGES;
  let page = 0;
  const { adapter } = adapterFor({
    '/api/0/projects/acme/scanner/events/': (url) => {
      const n = page++;
      const day = n < 2 ? '2026-11-28' : '2026-11-27';
      const evs = Array.from({ length: GLITCHTIP_EVENT_PAGE }, (_v, i) =>
        event(`${day}T${String(10 + (i % 10)).padStart(2, '0')}:00:00Z`, 'r@2', false),
      );
      const next = new URL(url.toString());
      next.searchParams.set('cursor', String(n + 1));
      return { body: evs, headers: { link: `<${next.toString()}>; rel="next"; results="true"` } };
    },
    '/api/0/projects/acme/scanner/events/?cursor=1&limit=50&start=2026-11-27T00%3A00%3A00Z&end=2026-11-29T00%3A00%3A00Z':
      () => ({ body: [] }),
  });
  const series = await (await adapter).dailyCrashSeries(REF, {
    from: '2026-11-27',
    to: '2026-11-28',
  });
  assert.ok(series.notes.includes('cut'));
  assert.deepEqual(series.covered, { from: '2026-11-28', to: '2026-11-28' });
  assert.ok(series.points.every((p) => p.day === '2026-11-28'));
  assert.ok(pages >= 2);
});

test('errors become codes: 401, 404 and the 422 of a wrong query', async () => {
  const { adapter } = adapterFor({
    '/api/0/projects/': glitchtipFixture('error-401')
      ? { status: 401, body: glitchtipFixture('error-401') }
      : {},
    '/api/0/organizations/gone/issues/4/': { status: 404, body: glitchtipFixture('error-404-org') },
    '/api/0/organizations/acme/issues/': { status: 422, body: glitchtipFixture('error-422-sort') },
  });
  const a = await adapter;
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      assert.ok(e instanceof TrackerError);
      assert.ok(!e.message.includes('tok_secret_value_123456'));
      return e.code;
    }
    return 'none';
  };
  assert.equal(await code(a.listProjects()), 'tracker_auth');
  assert.equal(await code(a.getIssue({ ...REF, organization: 'gone' }, '4')), 'tracker_not_found');
  assert.equal(
    await code(a.listIssues(REF, { sort: 'volume', maxPages: 1 })),
    'tracker_unavailable',
  );
});

test('an organisation or an id that could change the path is refused before any request', async () => {
  const { adapter, fake } = adapterFor({});
  const a = await adapter;
  await assert.rejects(
    a.getIssue({ ...REF, organization: '../x' }, '1'),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_url_invalid',
  );
  await assert.rejects(
    a.getIssue(REF, '1/../../x'),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_url_invalid',
  );
  assert.equal(fake.calls.length, 0);
});

// ---------------------------------------------------------------------------------------------
// The events of an issue per day (docs/adr/0079-tracker-daily-counts.md)

test('the events list names the issue of each event (`groupID`, on the real 7.0.0 fixture): that is what the per-issue counts rest on', () => {
  const events =
    glitchtipFixture<Array<{ groupID: string; dateCreated: string }>>('project-events-page');
  assert.deepEqual(
    events.map((e) => e.groupID),
    ['4172', '4172', '4327'],
  );
  assert.equal(GLITCHTIP_CAPABILITIES.issue_daily_counts, 'partial');
});

test('per-issue counts are COUNTED from the events list in one read for every issue: a quiet day is a written zero', async () => {
  const events = glitchtipFixture<Ev[]>('project-events-page');
  const { adapter, fake } = adapterFor({
    '/api/0/projects/acme/scanner/events/': (url) => {
      assert.equal(url.searchParams.get('start'), '2026-11-26T00:00:00Z');
      assert.equal(url.searchParams.get('end'), '2026-11-29T00:00:00Z');
      return { body: events };
    },
  });
  const res = await (await adapter).issueDailyCounts(REF, [
    { issueId: '4172', from: '2026-11-26', to: '2026-11-28' },
    { issueId: '4327', from: '2026-11-27', to: '2026-11-28' },
    { issueId: '9999', from: '2026-11-28', to: '2026-11-28' },
  ]);
  assert.equal(fake.calls.length, 1, 'one read for three issues');
  assert.equal(res.state, 'ok');
  assert.deepEqual(res.notes, ['events_counted']);
  const by = new Map(res.issues.map((i) => [i.issueId, i.counts]));
  assert.deepEqual(by.get('4172'), [
    { day: '2026-11-26', count: 0 },
    { day: '2026-11-27', count: 0 },
    { day: '2026-11-28', count: 2 },
  ]);
  assert.deepEqual(by.get('4327'), [
    { day: '2026-11-27', count: 0 },
    { day: '2026-11-28', count: 1 },
  ]);
  assert.deepEqual(by.get('9999'), [{ day: '2026-11-28', count: 0 }]);
});

test('the crash series and the issue counts of one sync share the events read when it covers the same days', async () => {
  const events = glitchtipFixture<Ev[]>('project-events-page');
  const { adapter, fake } = adapterFor({
    '/api/0/projects/acme/scanner/events/': () => ({ body: events }),
  });
  const a = await adapter;
  await a.dailyCrashSeries(REF, { from: '2026-11-25', to: '2026-11-28' });
  const res = await a.issueDailyCounts(REF, [
    { issueId: '4172', from: '2026-11-26', to: '2026-11-28' },
  ]);
  assert.equal(fake.calls.length, 1, 'the second ask is inside the first read');
  assert.equal(res.issues[0]?.counts.at(-1)?.count, 2);
  // A wider ask is a new read.
  await a.issueDailyCounts(REF, [{ issueId: '4172', from: '2026-11-01', to: '2026-11-28' }]);
  assert.equal(fake.calls.length, 2);
});

test('a read cut at the page cap leaves out the oldest day it saw, for the counts as for the series', async () => {
  let page = 0;
  const { adapter } = adapterFor({
    '/api/0/projects/acme/scanner/events/': (url) => {
      const n = page++;
      const day = n < 2 ? '2026-11-28' : '2026-11-27';
      const evs = Array.from({ length: GLITCHTIP_EVENT_PAGE }, (_v, i) => ({
        ...event(`${day}T${String(10 + (i % 10)).padStart(2, '0')}:00:00Z`, 'r@2', null),
        groupID: '4172',
      }));
      const next = new URL(url.toString());
      next.searchParams.set('cursor', String(n + 1));
      return { body: evs, headers: { link: `<${next.toString()}>; rel="next"; results="true"` } };
    },
  });
  const res = await (await adapter).issueDailyCounts(REF, [
    { issueId: '4172', from: '2026-11-27', to: '2026-11-28' },
  ]);
  assert.ok(res.notes.includes('cut'));
  assert.deepEqual(res.issues[0]?.counts, [{ day: '2026-11-28', count: GLITCHTIP_EVENT_PAGE * 2 }]);
});

test('no requests, or a range that is not a range, read nothing and invent nothing', async () => {
  const { adapter, fake } = adapterFor({});
  const a = await adapter;
  assert.deepEqual(await a.issueDailyCounts(REF, []), {
    state: 'ok',
    issues: [],
    notes: ['events_counted'],
  });
  const res = await a.issueDailyCounts(REF, [
    { issueId: '4172', from: '2026-11-28', to: '2026-11-27' },
  ]);
  assert.deepEqual(res.issues, []);
  assert.equal(fake.calls.length, 0);
});

test('events that name no issue cannot be attributed: not available, never a zero per issue', async () => {
  const { adapter } = adapterFor({
    '/api/0/projects/acme/scanner/events/': {
      body: [
        event('2026-11-28T10:00:00Z', 'r@2', false),
        event('2026-11-28T09:00:00Z', 'r@2', null),
      ],
    },
  });
  const res = await (await adapter).issueDailyCounts(REF, [
    { issueId: '4172', from: '2026-11-27', to: '2026-11-28' },
  ]);
  assert.deepEqual(res, { state: 'not_available', issues: [], notes: [] });
});
