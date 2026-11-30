import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dbTest } from '@kiln/db/testing';
import {
  glitchtipFixture,
  handFixture,
} from '../../../../../packages/connectors/src/error-tracker/test-helpers.ts';
import { clearHistoryCaches } from '../release-links/history.ts';
import { countRange, syncTracker } from './sync.ts';
import {
  bootTracker,
  dump,
  event,
  glitchtipRoutes,
  NOW,
  RELEASE_92,
  TRACKER_TOKEN,
  type TrackerBoot,
} from './test-helpers.ts';

type Any = any;

/** The events per day of an issue (docs/adr/0079-tracker-daily-counts.md): the first read, the trailing window, settled days, the forced refresh, a failure of the step. */

const DAY = 86_400_000;
const actor = { type: 'user' as const, id: 'u1' };
const ctx = (t: TrackerBoot, now = NOW) => ({
  db: t.db,
  masterKey: t.masterKey,
  now: () => now,
  net: t.net,
});

const issue = (id: string, firstSeen: string) => ({
  ...(glitchtipFixture<object[]>('issues')[5] as object),
  id,
  count: '40',
  title: `Crash ${id}`,
  firstSeen,
  lastSeen: `${firstSeen.slice(0, 10)}T20:00:00.000Z`,
  firstRelease: { version: RELEASE_92 },
  lastRelease: { version: RELEASE_92 },
});
/** An event of an issue: `groupID` is on every event of a real GlitchTip 7.0.0. */
const ev = (iso: string, group: string) => ({ ...event(iso, RELEASE_92, null), groupID: group });
const many = (n: number, iso: string, group: string) =>
  Array.from({ length: n }, (_v, i) => ev(`${iso.slice(0, 10)}T${10 + (i % 10)}:00:00Z`, group));

type Feed = { events: object[]; failOn?: number[] };

async function boot(db: Parameters<typeof bootTracker>[0], feed: Feed, issues?: object[]) {
  clearHistoryCaches();
  let call = 0;
  const t = await bootTracker(
    db,
    glitchtipRoutes({
      issues: issues ?? [
        issue('9001', '2026-11-20T10:00:00.000Z'),
        issue('9002', '2026-11-21T10:00:00.000Z'),
        issue('9003', '2026-01-05T10:00:00.000Z'),
      ],
      extra: {
        '/api/0/projects/acme/scanner/events/': () => {
          call += 1;
          return feed.failOn?.includes(call)
            ? { status: 500, body: { detail: 'boom' } }
            : { body: feed.events };
        },
      },
    }),
  );
  const appId = await t.seed();
  await t.link(appId);
  const sync = (now = NOW, extra: { refreshDailyCounts?: boolean } = {}) =>
    syncTracker(ctx(t, now), {
      workspaceId: t.workspaceId,
      appId,
      actor,
      trigger: 'job',
      ...extra,
    });
  const eventCalls = () =>
    t.tracker.calls.filter((c) => c.url.startsWith('/api/0/projects/acme/scanner/events/'));
  const days = async (issueId: string) =>
    new Map(
      (
        await t.db.query(
          'SELECT day, events, fetched_at FROM tracker_issue_days WHERE tracker_issue_id = ? ORDER BY day',
          [issueId],
        )
      ).map((r) => [String(r.day), { events: Number(r.events), fetchedAt: Number(r.fetched_at) }]),
    );
  return { t, appId, sync, eventCalls, days, feed };
}

const firstEvents = () => [
  ...many(3, '2026-11-20T10:00:00Z', '9001'),
  ...many(2, '2026-11-27T10:00:00Z', '9001'),
  ...many(1, '2026-11-28T10:00:00Z', '9001'),
  ...many(4, '2026-11-28T11:00:00Z', '9002'),
  // An issue of the project that Kiln does not keep (first seen in January): not asked for.
  ...many(2, '2026-11-28T09:00:00Z', '9003'),
];

dbTest(
  'the first sync reads the whole available range once; each stored day has its count and its fetch date; a quiet day is a written zero',
  async (db) => {
    const { t, sync, eventCalls, days } = await boot(db, { events: firstEvents() });
    const done = await sync();
    assert.equal(done.ok, true, JSON.stringify(done));
    if (!done.ok) return;
    assert.equal(done.result.dailyCounts.state, 'ok');
    assert.equal(done.result.dailyCounts.issues, 2, 'the issue first seen in January is not asked');
    assert.equal(done.result.dailyCounts.days, 60);
    assert.equal(eventCalls().length, 1, 'one read for the series and for every issue');

    const a = await days('9001');
    assert.equal(a.size, 30, '30 days back, today included');
    assert.equal(a.get('2026-10-30')?.events, 0);
    assert.equal(a.get('2026-11-20')?.events, 3);
    assert.equal(a.get('2026-11-21')?.events, 0, 'a quiet day is a zero');
    assert.equal(a.get('2026-11-27')?.events, 2);
    assert.equal(a.get('2026-11-28')?.events, 1);
    assert.ok([...a.values()].every((d) => d.fetchedAt === NOW));
    assert.equal((await days('9002')).get('2026-11-28')?.events, 4);
    assert.equal((await days('9003')).size, 0);

    const [link] = await t.db.query(
      'SELECT daily_counts_state, daily_counts_at, daily_counts_error FROM app_tracker_links',
    );
    assert.equal(link?.daily_counts_state, 'ok');
    assert.equal(Number(link?.daily_counts_at), NOW);
    assert.equal(link?.daily_counts_error, null);
    const status = await t.call(
      t.owner,
      'GET',
      `/apps/${(await t.db.query('SELECT app_id FROM app_tracker_links'))[0]?.app_id}/error-tracker`,
    );
    assert.equal(status.body.link.sync.dailyCounts.state, 'ok');
    assert.deepEqual(status.body.stored.dailyCounts, {
      issues: 2,
      days: 60,
      firstDay: '2026-10-30',
      lastDay: '2026-11-28',
    });
    assert.ok(!(await dump(t)).includes(TRACKER_TOKEN));
  },
);

dbTest(
  'the next sync reads only the trailing window: a restated day is updated, a settled day keeps its count and its fetch date even if the tracker now says otherwise',
  async (db) => {
    const feed: Feed = { events: firstEvents() };
    const { sync, eventCalls, days } = await boot(db, feed);
    await sync();
    // A day later: the tracker restates the 28th (late events) and adds the 29th, and now also claims more events on the 20th.
    feed.events = [
      ...many(9, '2026-11-20T10:00:00Z', '9001'),
      ...many(2, '2026-11-27T10:00:00Z', '9001'),
      ...many(2, '2026-11-28T10:00:00Z', '9001'),
      ...many(5, '2026-11-29T10:00:00Z', '9001'),
      ...many(4, '2026-11-28T11:00:00Z', '9002'),
    ];
    const next = NOW + DAY;
    const before = eventCalls().length;
    const done = await sync(next);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(eventCalls().length - before, 1, 'one read, shared by the series and the counts');
    const url = new URL(`https://x${eventCalls().at(-1)?.url}`);
    assert.equal(url.searchParams.get('start'), '2026-11-26T00:00:00Z', 'a window, not the range');

    const a = await days('9001');
    assert.equal(a.get('2026-11-20')?.events, 3, 'a settled day is not read again');
    assert.equal(a.get('2026-11-20')?.fetchedAt, NOW);
    assert.equal(a.get('2026-11-27')?.events, 2);
    assert.equal(a.get('2026-11-27')?.fetchedAt, next, 'the window days are read again');
    assert.equal(a.get('2026-11-28')?.events, 2, 'a restated day takes the new count');
    assert.equal(a.get('2026-11-28')?.fetchedAt, next);
    assert.equal(a.get('2026-11-29')?.events, 5);
    assert.equal(a.get('2026-10-30')?.fetchedAt, NOW, 'the oldest rows keep their fetch date');
    if (done.ok) assert.equal(done.result.dailyCounts.days, 6, 'three days for each of two issues');
  },
);

dbTest(
  'a forced refresh is the only way past: it reads the whole range again and replaces settled days',
  async (db) => {
    const feed: Feed = { events: firstEvents() };
    const { sync, eventCalls, days } = await boot(db, feed);
    await sync();
    feed.events = [
      ...many(9, '2026-11-20T10:00:00Z', '9001'),
      ...many(1, '2026-11-28T10:00:00Z', '9001'),
    ];
    const next = NOW + DAY;
    await sync(next, { refreshDailyCounts: true });
    const url = new URL(`https://x${eventCalls().at(-1)?.url}`);
    assert.equal(
      url.searchParams.get('start'),
      '2026-10-31T00:00:00Z',
      'from the start of the range',
    );
    const a = await days('9001');
    assert.equal(a.get('2026-11-20')?.events, 9);
    assert.equal(a.get('2026-11-20')?.fetchedAt, next);
  },
);

dbTest(
  'a sync that was missed fills the hole behind the window and does not touch what is older',
  async (db) => {
    const feed: Feed = { events: firstEvents() };
    const { sync, eventCalls, days } = await boot(db, feed);
    await sync();
    feed.events = [
      ...many(7, '2026-11-30T10:00:00Z', '9001'),
      ...many(9, '2026-11-20T10:00:00Z', '9001'),
    ];
    const later = NOW + 4 * DAY;
    await sync(later);
    const a = await days('9001');
    const url = new URL(`https://x${eventCalls().at(-1)?.url}`);
    assert.equal(
      url.searchParams.get('start'),
      '2026-11-26T00:00:00Z',
      'one read: the series window already covers the hole',
    );
    assert.equal(a.get('2026-11-29')?.events, 0, 'the day after the newest stored day is read');
    assert.equal(a.get('2026-11-30')?.events, 7);
    assert.equal(a.get('2026-11-20')?.events, 3, 'older than the newest stored day: final');
    assert.equal(
      a.get('2026-11-28')?.events,
      1,
      'the newest stored day itself is behind the hole start',
    );
  },
);

dbTest(
  'a new issue is read over the whole range once, the others only over the window',
  async (db) => {
    const feed: Feed = { events: firstEvents() };
    const { t, sync, days } = await boot(db, feed);
    await sync();
    const issues = [
      issue('9001', '2026-11-20T10:00:00.000Z'),
      issue('9002', '2026-11-21T10:00:00.000Z'),
      issue('9004', '2026-11-28T10:00:00.000Z'),
    ];
    t.tracker.calls.length = 0;
    // The fake serves the issue list of the first boot; store the new issue as the issue sync would have.
    await t.db.execute(
      `INSERT INTO tracker_issues (id, workspace_id, app_id, platform, tracker_issue_id, title, first_seen, events, level, status, updated_at)
       SELECT 'i4', workspace_id, app_id, platform, '9004', 'Crash 9004', ?, 9, 'error', 'unresolved', 1 FROM tracker_issues LIMIT 1`,
      [Date.parse(String(issues[2] && (issues[2] as Any).firstSeen))],
    );
    feed.events = [...firstEvents(), ...many(2, '2026-11-25T10:00:00Z', '9004')];
    await sync(NOW + DAY);
    const fresh = await days('9004');
    assert.equal(fresh.size, 30, 'the whole range for the new issue');
    assert.equal(fresh.get('2026-11-25')?.events, 2);
    assert.equal((await days('9001')).get('2026-11-20')?.fetchedAt, NOW);
  },
);

dbTest(
  'a failure of the counts step is its own recorded code: the sync still succeeds and what was stored stays; the next sync recovers',
  async (db) => {
    // The first read is the series and the counts (one request); the second sync asks a wider range for the new issue: that request fails.
    const feed: Feed = { events: firstEvents(), failOn: [3] };
    const { t, appId, sync, days } = await boot(db, feed);
    const first = await sync();
    assert.equal(first.ok, true);
    await t.db.execute(
      `INSERT INTO tracker_issues (id, workspace_id, app_id, platform, tracker_issue_id, title, first_seen, events, level, status, updated_at)
       SELECT 'i4', workspace_id, app_id, platform, '9004', 'Crash 9004', ?, 9, 'error', 'unresolved', 1 FROM tracker_issues LIMIT 1`,
      [Date.parse('2026-11-28T10:00:00Z')],
    );
    const next = NOW + DAY;
    const done = await sync(next);
    assert.equal(done.ok, true, 'the rest of the sync is not failed by it');
    if (!done.ok) return;
    assert.equal(done.result.dailyCounts.state, 'failed');
    assert.equal(done.result.dailyCounts.code, 'tracker_unavailable');
    const [link] = await t.db.query(
      'SELECT last_error, consecutive_failures, last_success_at, daily_counts_state, daily_counts_at, daily_counts_error FROM app_tracker_links',
    );
    assert.equal(link?.last_error, null, 'the sync itself did not fail');
    assert.equal(Number(link?.consecutive_failures), 0);
    assert.equal(Number(link?.last_success_at), next);
    assert.equal(link?.daily_counts_state, 'failed');
    assert.equal(link?.daily_counts_error, 'tracker_unavailable');
    assert.equal(Number(link?.daily_counts_at), NOW, 'the moment of the last good read is kept');
    assert.equal((await days('9001')).get('2026-11-20')?.events, 3, 'stored days stay');
    assert.ok(!JSON.stringify(link).includes('boom'), "the tracker's text is never recorded");
    const status = await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker`);
    assert.equal(status.body.link.sync.dailyCounts.lastError, 'tracker_unavailable');
    assert.equal(status.body.link.sync.lastError, null);

    const again = await sync(NOW + 2 * DAY);
    assert.equal(again.ok && again.result.dailyCounts.state, 'ok');
    assert.equal((await days('9004')).size, 30);
    const [healed] = await t.db.query(
      'SELECT daily_counts_state, daily_counts_error FROM app_tracker_links',
    );
    assert.equal(healed?.daily_counts_state, 'ok');
    assert.equal(healed?.daily_counts_error, null);
  },
);

dbTest(
  'events that name no issue: the step says not available and writes nothing (no invented zero)',
  async (db) => {
    const { t, sync } = await boot(db, {
      events: [event('2026-11-28T10:00:00Z', RELEASE_92, false)],
    });
    const done = await sync();
    assert.equal(done.ok && done.result.dailyCounts.state, 'not_available');
    assert.equal((await t.db.query('SELECT 1 FROM tracker_issue_days')).length, 0);
    const [link] = await t.db.query('SELECT daily_counts_state FROM app_tracker_links');
    assert.equal(link?.daily_counts_state, 'not_available');
  },
);

dbTest('removing the link, or the app, deletes the counts', async (db) => {
  const { t, appId, sync } = await boot(db, { events: firstEvents() });
  await sync();
  assert.ok((await t.db.query('SELECT 1 FROM tracker_issue_days')).length > 0);
  assert.equal((await t.call(t.owner, 'DELETE', `/apps/${appId}/error-tracker`)).status, 204);
  assert.equal((await t.db.query('SELECT 1 FROM tracker_issue_days')).length, 0);
});

dbTest('deleting the app deletes the counts', async (db) => {
  const { t, appId, sync } = await boot(db, { events: firstEvents() });
  await sync();
  assert.ok((await t.db.query('SELECT 1 FROM tracker_issue_days')).length > 0);
  const { deleteApp } = await import('../../services/apps.ts');
  assert.equal(
    await deleteApp(
      { db: t.db, now: () => NOW } as Any,
      { workspaceId: t.workspaceId, id: appId },
      actor,
    ),
    true,
  );
  assert.equal((await t.db.query('SELECT 1 FROM tracker_issue_days')).length, 0);
});

dbTest(
  'the sync route takes an optional body: refreshDailyCounts goes to the job, anything else is refused',
  async (db) => {
    const { t, appId } = await boot(db, { events: firstEvents() });
    await t.db.execute('DELETE FROM jobs');
    assert.equal((await t.call(t.owner, 'POST', `/apps/${appId}/error-tracker/sync`)).status, 202);
    assert.equal(
      (
        await t.call(t.owner, 'POST', `/apps/${appId}/error-tracker/sync`, {
          refreshDailyCounts: true,
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await t.call(t.owner, 'POST', `/apps/${appId}/error-tracker/sync`, {
          refreshDailyCounts: 'yes',
        })
      ).status,
      422,
    );
    const payloads = (
      await t.db.query(
        "SELECT payload FROM jobs WHERE queue = 'error_tracker.sync' ORDER BY created_at, id",
      )
    ).map((r) => JSON.parse(String(r.payload)));
    assert.equal(payloads.length, 2);
    assert.ok(payloads.some((p: Any) => p.refreshDailyCounts === true));
    assert.ok(payloads.some((p: Any) => p.refreshDailyCounts === undefined));
  },
);

// ---------------------------------------------------------------------------------------------
// Sentry: one call per issue, "not available", and a rate limit that is its own code (UNVERIFIED shapes)

const sentryRoutes = (stats: Any) => ({
  '/api/0/organizations/': { body: handFixture('sentry', 'organizations') },
  '/api/0/organizations/acme/projects/': { body: handFixture('sentry', 'projects') },
  '/api/0/organizations/acme/releases/': { body: handFixture('sentry', 'releases') },
  '/api/0/organizations/acme/sessions/': (url: URL) => ({
    body: handFixture(
      'sentry',
      url.searchParams.get('groupBy') === 'release' ? 'sessions-by-release' : 'sessions-total',
    ),
  }),
  '/api/0/organizations/acme/issues/': { body: handFixture('sentry', 'issues') },
  '/api/0/organizations/acme/issues/1001/': { body: handFixture('sentry', 'issue-detail') },
  '/api/0/organizations/acme/events-stats/': stats,
});

async function bootSentry(db: Parameters<typeof bootTracker>[0], stats: Any) {
  clearHistoryCaches();
  const t = await bootTracker(db, sentryRoutes(stats), { backend: 'sentry' });
  const appId = await t.seedApp(
    'ios',
    [
      { version: '2.8.0', build: '412' },
      { version: '2.7.1', build: '405' },
    ],
    { identifier: 'com.acme.notes' },
  );
  const linked = await t.call(t.owner, 'PUT', `/apps/${appId}/error-tracker`, {
    credentialId: t.trackerCredentialId,
    organization: 'acme',
    projectId: '3',
  });
  assert.equal(linked.status, 200, linked.text);
  const sync = (now = NOW) =>
    syncTracker(ctx(t, now), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
  return { t, appId, sync };
}

dbTest(
  'Sentry: one events-stats call per issue, the whole range first, then the window',
  async (db) => {
    // A dense answer: one bucket per UTC day from the start to the end asked, as Sentry zero fills.
    const stats = (url: URL) => {
      const from = Date.parse(`${url.searchParams.get('start')?.slice(0, 10)}T00:00:00Z`);
      const to = Date.parse(`${url.searchParams.get('end')?.slice(0, 10)}T00:00:00Z`);
      const data: unknown[] = [];
      for (let t = from; t <= to; t += DAY) data.push([t / 1000, [{ count: 7 }]]);
      return { body: { data } };
    };
    const { t, sync } = await bootSentry(db, stats);
    const first = await sync();
    assert.equal(first.ok, true, JSON.stringify(first));
    const calls = () =>
      t.tracker.calls.filter((c) => c.url.startsWith('/api/0/organizations/acme/events-stats/'));
    assert.equal(calls().length, 2, 'two issues, one call each');
    const starts = calls().map((c) => new URL(`https://x${c.url}`).searchParams.get('start'));
    assert.deepEqual(
      starts,
      ['2026-08-31T00:00:00', '2026-08-31T00:00:00'],
      '90 days back on Sentry',
    );
    assert.equal(first.ok && first.result.dailyCounts.state, 'ok');

    t.tracker.calls.length = 0;
    await sync(NOW + DAY);
    const second = calls().map((c) => new URL(`https://x${c.url}`).searchParams.get('start'));
    assert.deepEqual(
      second,
      ['2026-11-27T00:00:00', '2026-11-27T00:00:00'],
      'then three days: today and two behind',
    );
    assert.equal(calls().length, 2, 'still one call per issue');
  },
);

dbTest(
  'Sentry: an events-stats that is not served is "not available"; the sync is unaffected',
  async (db) => {
    const { t, sync } = await bootSentry(db, { status: 404, body: { detail: 'no' } });
    const done = await sync();
    assert.equal(done.ok, true);
    assert.equal(done.ok && done.result.dailyCounts.state, 'not_available');
    assert.equal((await t.db.query('SELECT 1 FROM tracker_issue_days')).length, 0);
  },
);

dbTest('Sentry: a rate limit on the counts is its own code, never a failed sync', async (db) => {
  const { t, sync } = await bootSentry(db, {
    status: 429,
    headers: { 'retry-after': '3600' },
    body: {},
  });
  const done = await sync();
  assert.equal(done.ok, true);
  assert.equal(done.ok && done.result.dailyCounts.code, 'tracker_rate_limited');
  const [link] = await t.db.query('SELECT last_error, daily_counts_error FROM app_tracker_links');
  assert.equal(link?.last_error, null);
  assert.equal(link?.daily_counts_error, 'tracker_rate_limited');
});

// ---------------------------------------------------------------------------------------------
// The window rule, pure

test('countRange: the whole range first or when forced, then the trailing window, a hole widens it, the floor bounds it', () => {
  const base = { today: '2026-11-28', backfillDays: 30 };
  assert.deepEqual(countRange({ ...base, newestStored: null, refresh: false }), {
    from: '2026-10-30',
    to: '2026-11-28',
  });
  assert.deepEqual(countRange({ ...base, newestStored: '2026-11-27', refresh: true }), {
    from: '2026-10-30',
    to: '2026-11-28',
  });
  assert.deepEqual(countRange({ ...base, newestStored: '2026-11-27', refresh: false }), {
    from: '2026-11-26',
    to: '2026-11-28',
  });
  assert.deepEqual(countRange({ ...base, newestStored: '2026-11-28', refresh: false }), {
    from: '2026-11-26',
    to: '2026-11-28',
  });
  assert.deepEqual(countRange({ ...base, newestStored: '2026-11-20', refresh: false }), {
    from: '2026-11-21',
    to: '2026-11-28',
  });
  assert.deepEqual(countRange({ ...base, newestStored: '2026-08-01', refresh: false }), {
    from: '2026-10-30',
    to: '2026-11-28',
  });
  assert.deepEqual(
    countRange({ today: '2026-11-28', backfillDays: 90, newestStored: null, refresh: false }),
    { from: '2026-08-31', to: '2026-11-28' },
  );
});
