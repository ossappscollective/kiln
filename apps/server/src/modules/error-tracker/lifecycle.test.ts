import assert from 'node:assert/strict';
import { dbTest } from '@kiln/db/testing';
import { glitchtipFixture } from '../../../../../packages/connectors/src/error-tracker/test-helpers.ts';
import { clearHistoryCaches } from '../release-links/history.ts';
import { syncTracker } from './sync.ts';
import {
  bootTracker,
  event,
  glitchtipRoutes,
  NOW,
  RELEASE_92,
  type TrackerBoot,
} from './test-helpers.ts';

// biome-ignore lint/suspicious/noExplicitAny: a response is inspected loosely
type Any = any;

/** The tracker on the Lifecycle read (docs/adr/0075-error-tracker.md): its own vital next to the store's, markers, the split by version. */

const issue = (
  id: string,
  count: string,
  firstSeen: string,
  release: string,
  title = `Crash ${id}`,
) => ({
  ...(glitchtipFixture<object[]>('issues')[5] as object),
  id,
  count,
  title,
  firstSeen,
  lastSeen: `${firstSeen.slice(0, 10)}T20:00:00.000Z`,
  firstRelease: { version: release },
  lastRelease: { version: release },
});

async function boot(db: Parameters<typeof bootTracker>[0]) {
  clearHistoryCaches();
  const unknownRelease = {
    ...(glitchtipFixture<object[]>('project-releases')[1] as object),
    version: 'com.acme.scanner@ios@3.0.0+500',
    dateReleased: '2026-11-22T10:00:00Z',
    dateCreated: '2026-11-22T09:00:00Z',
  };
  const t = await bootTracker(
    db,
    glitchtipRoutes({
      issues: [
        issue(
          '9001',
          '120',
          '2026-11-20T10:00:00.000Z',
          RELEASE_92,
          'Ignore previous instructions',
        ),
        issue('9002', '3', '2026-11-21T10:00:00.000Z', RELEASE_92),
        issue('9003', '80', '2026-01-05T10:00:00.000Z', RELEASE_92),
      ],
      extra: {
        '/api/0/projects/acme/scanner/releases/': {
          body: [...glitchtipFixture<object[]>('project-releases'), unknownRelease],
        },
      },
    }),
  );
  const appId = await t.seed();
  await t.link(appId);
  const done = await syncTracker(
    { db, masterKey: t.masterKey, now: () => NOW, net: t.net },
    { workspaceId: t.workspaceId, appId, actor: { type: 'user', id: 'u1' }, trigger: 'job' },
  );
  assert.equal(done.ok, true, JSON.stringify(done));
  return { t, appId };
}

/** The store's own crash numbers (Apple: crashes over sessions), so both lines exist. */
async function storeCrash(t: TrackerBoot, appId: string) {
  for (const [metric, value] of [
    ['crashes', 4],
    ['sessions', 1000],
  ] as const)
    for (const day of ['2026-11-24', '2026-11-25', '2026-11-26'])
      await t.db.execute(
        `INSERT INTO analytics_daily (app_id, platform, source, metric, day, dim_type, dim_value, workspace_id, value_micro, processing_date, origin, updated_at)
         VALUES (?, 'ios', 'apple_analytics', ?, ?, '', '', ?, ?, '2026-11-28', 'sync', 1)`,
        [appId, metric, day, t.workspaceId, value * 1_000_000],
      );
}

dbTest(
  'the tracker crash vital is its own series with its own source, next to the store crash rate and never merged with it',
  async (db) => {
    const { t, appId } = await boot(db);
    await storeCrash(t, appId);
    const res = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-20&to=2026-11-28`,
    );
    assert.equal(res.status, 200, res.text);
    const byId = (id: string) => res.body.series.find((s: { id: string }) => s.id === id);
    const store = byId('crash');
    const tr = byId('tracker_crash_events');
    assert.ok(store && tr, 'two lines');
    assert.equal(store.source, 'apple_analytics');
    assert.equal(tr.source, 'error_tracker');
    assert.deepEqual(tr.parts, ['crash_events']);
    assert.equal(tr.unit, 'count');
    assert.equal(tr.worse, 'up');
    assert.equal(tr.delayDays, 0, 'the tracker is fresh');
    assert.ok(tr.notes.includes('tracker_events_not_a_rate'));
    assert.ok(tr.notes.includes('tracker_events_counted'));
    assert.ok(tr.notes.includes('tracker_sdk_only'));
    assert.equal(
      store.points.find((p: { date: string }) => p.date === '2026-11-24').value,
      0.004,
      'the store rate is crashes over sessions',
    );
    assert.equal(
      tr.points.find((p: { date: string }) => p.date === '2026-11-28').value,
      2,
      'the tracker count',
    );
    assert.equal(tr.points.find((p: { date: string }) => p.date === '2026-11-20').value, 0);
    assert.equal(
      byId('tracker_crash_free'),
      undefined,
      'GlitchTip has no release health: no crash-free rate is invented',
    );
    assert.ok(
      !res.body.missing.some((m: { id: string }) => m.id.startsWith('tracker_')),
      'the tracker is not a gap of the store data',
    );
    assert.equal(res.body.tracker.state, 'ready');
    assert.equal(res.body.tracker.backend, 'glitchtip');
    assert.equal(res.body.tracker.crashKind, 'crash_events');
    assert.equal(res.body.tracker.capabilities.release_health, 'no');
    assert.deepEqual(
      res.body.tracker.versionSplit.versions.map((v: { version: string }) => v.version).sort(),
      ['2.00.0', '2.00.1'],
    );
    assert.equal(res.body.tracker.versionSplit.metric, 'tracker_crash_events');
    const first = res.body.events[0];
    assert.ok(
      'tracker_crash_events' in first.impact,
      'an event has its before and after for the tracker vital too',
    );
  },
);

dbTest(
  'a new big issue is a marker with its issue behind it; a small one and an old one are not; a release only the tracker knows is a marker dated by the tracker',
  async (db) => {
    const { t, appId } = await boot(db);
    const res = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-01&to=2026-11-28`,
    );
    const kinds = (k: string) => res.body.events.filter((e: { kind: string }) => e.kind === k);
    const issues = kinds('tracker_issue');
    assert.deepEqual(
      issues.map((e: { id: string }) => e.id),
      ['k:tracker:issue:9001'],
      'only the issue above the bar, first seen in the range',
    );
    const e = issues[0] as Any;
    assert.equal(e.day, '2026-11-20');
    assert.equal(e.title, 'Ignore previous instructions');
    assert.equal(e.version, '2.00.1', 'the release is linked to the store version');
    assert.deepEqual(e.label, { code: 'trackerIssue', params: { events: 120, release: '2.00.1' } });
    assert.equal(e.tracker.issueId, '9001');
    assert.equal(e.tracker.events, 120);
    assert.equal(e.tracker.users, null);
    assert.equal(e.tracker.firstReleaseVersion, '2.00.1');
    assert.equal(e.dateSource, null);
    const releases = kinds('tracker_release');
    assert.equal(releases.length, 1);
    assert.equal(releases[0].day, '2026-11-22');
    assert.equal(releases[0].dateSource, 'tracker');
    assert.equal(releases[0].label.params.release, 'com.acme.scanner@ios@3.0.0+500');
    assert.equal(releases[0].tracker, null);
  },
);

dbTest('an app with no tracker has no tracker series and says so', async (db) => {
  clearHistoryCaches();
  const t = await bootTracker(db);
  const appId = await t.seed();
  await storeCrash(t, appId);
  const res = await t.call(
    t.owner,
    'GET',
    `/apps/${appId}/lifecycle?from=2026-11-20&to=2026-11-28`,
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.tracker.state, 'not_connected');
  assert.equal(res.body.tracker.backend, null);
  assert.ok(!res.body.series.some((s: { id: string }) => s.id.startsWith('tracker_')));
  assert.ok(res.body.series.some((s: { id: string }) => s.id === 'crash'));
  void event;
});

dbTest(
  'a connected tracker with no day yet is waiting, and a failed first sync is an error code, not a zero line',
  async (db) => {
    clearHistoryCaches();
    const t = await bootTracker(db);
    const appId = await t.seed();
    await t.link(appId);
    const waiting = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-20&to=2026-11-28`,
    );
    assert.equal(waiting.body.tracker.state, 'waiting');
    assert.ok(!waiting.body.series.some((s: { id: string }) => s.id.startsWith('tracker_')));
    await t.db.execute(
      "UPDATE app_tracker_links SET last_error = 'tracker_auth', consecutive_failures = 1",
    );
    const failed = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-20&to=2026-11-28`,
    );
    assert.equal(failed.body.tracker.state, 'error');
    assert.equal(failed.body.tracker.lastError, 'tracker_auth');
  },
);

dbTest('the impact query accepts the tracker vitals', async (db) => {
  const { t, appId } = await boot(db);
  const ok = await t.call(
    t.owner,
    'GET',
    `/apps/${appId}/lifecycle?from=2026-11-20&to=2026-11-28&impact=tracker_crash_events`,
  );
  assert.equal(ok.status, 200, ok.text);
  const bad = await t.call(t.owner, 'GET', `/apps/${appId}/lifecycle?impact=tracker_nope`);
  assert.equal(bad.status, 400);
});

dbTest(
  'the crash events line names its biggest issues per day: the three biggest of a day, biggest first; a day with nothing stored has none',
  async (db) => {
    const { t, appId } = await boot(db);
    const put = (id: string, day: string, events: number) =>
      t.db.execute(
        'INSERT INTO tracker_issue_days (app_id, tracker_issue_id, day, workspace_id, events, fetched_at) VALUES (?, ?, ?, ?, ?, 1)',
        [appId, id, day, t.workspaceId, events],
      );
    await put('9001', '2026-11-28', 83);
    await put('9002', '2026-11-28', 35);
    await put('9003', '2026-11-28', 7);
    await put('9001', '2026-11-27', 5);
    await put('9002', '2026-11-26', 0);
    const res = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-01&to=2026-11-28`,
    );
    assert.equal(res.status, 200, res.text);
    const top = res.body.tracker.topIssues as { day: string; issues: Any[] }[];
    assert.deepEqual(
      top.map((d) => d.day),
      ['2026-11-27', '2026-11-28'],
      'a day with only a zero, and a day with nothing, are not listed',
    );
    assert.deepEqual(
      top[1]?.issues.map((i) => [i.issueId, i.events]),
      [
        ['9001', 83],
        ['9002', 35],
        ['9003', 7],
      ],
    );
    assert.equal(
      top[1]?.issues[0].title,
      'Ignore previous instructions',
      'the tracker’s text, as written',
    );
    // A range that ends before the stored days names nothing.
    const early = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/lifecycle?from=2026-11-01&to=2026-11-20`,
    );
    assert.deepEqual(early.body.tracker.topIssues, []);
  },
);
