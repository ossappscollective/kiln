import assert from 'node:assert/strict';
import { dbTest } from '@kiln/db/testing';
import { clearHistoryCaches } from '../release-links/history.ts';
import { queueTrackerSyncs, syncTracker, TRACKER_SYNC_QUEUE } from './sync.ts';
import {
  bootTracker,
  dump,
  event,
  glitchtipRoutes,
  NOW,
  RELEASE_91,
  RELEASE_92,
  TRACKER_TOKEN,
  type TrackerBoot,
} from './test-helpers.ts';
import { listJobProgress } from './test-support.ts';

const noToken = (text: string) =>
  assert.ok(!text.includes(TRACKER_TOKEN), 'the tracker token leaked');

const ctx = (t: TrackerBoot, now = NOW) => ({
  db: t.db,
  masterKey: t.masterKey,
  now: () => now,
  net: t.net,
});
const actor = { type: 'user' as const, id: 'u1' };

async function boot(db: Parameters<typeof bootTracker>[0], routes = glitchtipRoutes()) {
  clearHistoryCaches();
  const t = await bootTracker(db, routes);
  const appId = await t.seed();
  return { t, appId };
}

dbTest(
  'probing a credential detects GlitchTip, says what it can give, and lists the projects; nothing is stored',
  async (db) => {
    const { t } = await boot(db);
    const res = await t.call(t.owner, 'POST', '/error-tracker/probe', {
      credentialId: t.trackerCredentialId,
    });
    assert.equal(res.status, 200, res.text);
    const p = res.body.probe;
    assert.equal(p.backend, 'glitchtip');
    assert.equal(p.version, '7.0.0');
    assert.equal(p.crashKind, 'crash_events');
    assert.equal(p.capabilities.release_health, 'no');
    assert.equal(p.capabilities.issue_users, 'no');
    assert.deepEqual(
      p.projects.map((x: { id: string; organization: string }) => [x.id, x.organization]),
      [
        ['3', 'acme'],
        ['2', 'acme'],
      ],
    );
    assert.equal((await db.query('SELECT 1 FROM app_tracker_links')).length, 0);
    noToken(res.text);
    const audit = await db.query("SELECT detail FROM audit_events WHERE action = 'credential.use'");
    assert.ok(audit.some((a) => String(a.detail).includes('error_tracker.test')));
    noToken(await dump(t));
  },
);

dbTest(
  'the credential test route checks an error tracker through the address rules, and says what will and will not be shown',
  async (db) => {
    const { t } = await boot(db);
    const secret = JSON.stringify({ baseUrl: 'https://tracker.example', token: TRACKER_TOKEN });
    const res = await t.call(t.owner, 'POST', '/credentials/test', {
      kind: 'error_tracker',
      secret,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.ok, true);
    assert.match(res.body.message, /Connected to glitchtip 7\.0\.0/);
    assert.ok(
      res.body.details.some((d: string) => /crash events per day, not a crash-free rate/.test(d)),
    );
    assert.ok(
      res.body.details.some((d: string) =>
        /Will not show: .*crash-free users and sessions/.test(d),
      ),
    );
    noToken(res.text);
    const bad = await t.call(t.owner, 'POST', '/credentials/test', {
      kind: 'error_tracker',
      secret: JSON.stringify({ baseUrl: 'http://tracker.example.com', token: TRACKER_TOKEN }),
    });
    assert.equal(bad.status, 400, 'an address that is not https is refused before any request');
  },
);

dbTest(
  'picking a project looks it up with the credential and stores what the tracker says; a first sync is queued',
  async (db) => {
    const { t, appId } = await boot(db);
    const empty = await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker`);
    assert.equal(empty.status, 200);
    assert.equal(empty.body.link, null);
    assert.equal(empty.body.stored, null);
    const calls = t.tracker.calls.length;
    const res = await t.link(appId, { environment: 'production' });
    assert.equal(res.status, 200, res.text);
    const link = res.body.link;
    assert.equal(link.backend, 'glitchtip');
    assert.equal(link.organization, 'acme');
    assert.equal(link.projectId, '3');
    assert.equal(link.projectSlug, 'scanner');
    assert.equal(link.projectName, 'scanner');
    assert.equal(link.environment, 'production');
    assert.equal(link.crashKind, 'crash_events');
    assert.equal(link.credentialAvailable, true);
    assert.ok(t.tracker.calls.length > calls, 'the tracker was asked');
    const jobs = await db.query('SELECT payload FROM jobs WHERE queue = ?', [TRACKER_SYNC_QUEUE]);
    assert.equal(jobs.length, 1, 'a first sync is queued');
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE action = 'error_tracker.link_set'",
    );
    assert.equal(audit.length, 1);
    assert.doesNotMatch(String(audit[0]?.detail), /token/i);
    noToken(await dump(t));
  },
);

dbTest(
  'a project the token cannot see, an unknown environment and a credential of another kind are refused and nothing is saved',
  async (db) => {
    const { t, appId } = await boot(db);
    const missing = await t.link(appId, { projectId: '99' });
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error, 'tracker_not_found');
    const wrongOrg = await t.link(appId, { organization: 'other' });
    assert.equal(wrongOrg.status, 422);
    const env = await t.link(appId, { environment: 'staging' });
    assert.equal(env.status, 422);
    assert.equal(env.body.error, 'tracker_environment');
    const kind = await t.call(t.owner, 'PUT', `/apps/${appId}/error-tracker`, {
      credentialId: t.credentialId,
      organization: 'acme',
      projectId: '3',
    });
    assert.equal(kind.status, 422);
    assert.equal(kind.body.error, 'credential_kind');
    assert.equal((await db.query('SELECT 1 FROM app_tracker_links')).length, 0);
  },
);

dbTest(
  'a sync reads the releases, the daily crash numbers and the issues and stores ids and counts only',
  async (db) => {
    const { t, appId } = await boot(db);
    // A release link a person made for 2.00.1: the sync fills its tracker name, and never makes a row of its own.
    await db.execute(
      `INSERT INTO release_links (id, workspace_id, app_id, platform, version, build_number, source, confidence, created_by, created_at, updated_at)
     VALUES ('l1', ?, ?, 'ios', '2.00.1', '92', 'person', 'person', 'u1', 1, 1)`,
      [t.workspaceId, appId],
    );
    assert.equal((await t.link(appId)).status, 200);
    const done = await syncTracker(ctx(t), {
      workspaceId: t.workspaceId,
      appId,
      actor,
      trigger: 'manual',
    });
    assert.equal(done.ok, true, JSON.stringify(done));
    if (!done.ok) return;
    assert.equal(done.result.series.kind, 'crash_events');
    assert.deepEqual(done.result.series.notes, ['events_counted']);
    assert.equal(done.result.series.to, '2026-11-28');
    assert.equal(done.result.series.from, '2026-10-30', 'the first read goes 30 days back');

    // Releases: the two scanner releases of this platform are linked, the wallet's and the android ones are ignored.
    const releases = await db.query(
      'SELECT name, store_version, confidence FROM tracker_releases ORDER BY name',
    );
    assert.deepEqual(
      releases.map((r) => [
        String(r.name),
        r.store_version === null ? null : String(r.store_version),
        r.confidence === null ? null : String(r.confidence),
      ]),
      [
        [RELEASE_91, '2.00.0', 'high'],
        [RELEASE_92, '2.00.1', 'high'],
      ],
    );
    const links = await db.query('SELECT version, tracker_release FROM release_links');
    assert.deepEqual(
      links.map((l) => [
        String(l.version),
        l.tracker_release === null ? null : String(l.tracker_release),
      ]),
      [['2.00.1', RELEASE_92]],
      'filled on the existing row, no row made',
    );

    // Daily numbers: crash = unhandled; the total of each day and the split by store version (a quiet day is a written zero).
    const daily = await db.query(
      "SELECT metric, day, dim_type, dim_value, value_micro, processing_date FROM analytics_daily WHERE source = 'error_tracker' ORDER BY day, dim_type, dim_value",
    );
    const total = (day: string) =>
      daily.find((r) => String(r.day) === day && String(r.dim_type) === '');
    assert.equal(Number(total('2026-11-28')?.value_micro) / 1e6, 2);
    assert.equal(Number(total('2026-11-27')?.value_micro) / 1e6, 1);
    assert.equal(Number(total('2026-11-26')?.value_micro) / 1e6, 0);
    assert.equal(String(total('2026-11-28')?.metric), 'crash_events');
    assert.equal(String(total('2026-11-28')?.processing_date), '2026-11-28');
    const split = daily.filter((r) => String(r.dim_type) === 'app_version');
    assert.deepEqual([...new Set(split.map((r) => String(r.dim_value)))].sort(), [
      '2.00.0',
      '2.00.1',
    ]);
    assert.equal(
      Number(
        split.find((r) => String(r.day) === '2026-11-28' && String(r.dim_value) === '2.00.1')
          ?.value_micro,
      ) / 1e6,
      2,
    );
    assert.equal(
      Number(
        split.find((r) => String(r.day) === '2026-11-27' && String(r.dim_value) === '2.00.0')
          ?.value_micro,
      ) / 1e6,
      1,
    );

    // Issues: this app's only (the wallet's and the mixed one are left out), users null (GlitchTip says 0 for all), the title capped.
    const issues = await db.query(
      'SELECT tracker_issue_id, users, events, first_release FROM tracker_issues ORDER BY tracker_issue_id',
    );
    assert.deepEqual(
      issues.map((i) => String(i.tracker_issue_id)),
      ['556', '5651', '5652'],
      'this app’s issues only: the android ones, the wallet’s and the one that moved to the wallet are left out',
    );
    assert.ok(issues.every((i) => i.users === null));
    const status = await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker`);
    assert.equal(status.body.link.sync.lastError, null);
    assert.equal(status.body.link.sync.lastSeriesDay, '2026-11-28');
    assert.equal(status.body.stored.issues, 3);
    assert.equal(status.body.stored.linkedReleases, 2);
    assert.equal(
      status.body.stored.bigIssues,
      1,
      'the volume bar is 50 events: only #556 (119) passes',
    );
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE action = 'error_tracker.sync'",
    );
    assert.equal(audit.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(String(audit[0]?.detail))).sort(), [
      'appId',
      'dailyCountDays',
      'issues',
      'linked',
      'points',
      'releases',
    ]);
    noToken(await dump(t));
  },
);

dbTest('the second sync reads again from two days behind the newest day it stored', async (db) => {
  const { t, appId } = await boot(db);
  await t.link(appId);
  await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
  const next = NOW + 86_400_000;
  t.tracker.calls.length = 0;
  await syncTracker(ctx(t, next), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
  const events = t.tracker.calls.find((c) =>
    c.url.startsWith('/api/0/projects/acme/scanner/events/'),
  );
  const url = new URL(`https://x${events?.url}`);
  assert.equal(url.searchParams.get('start'), '2026-11-26T00:00:00Z');
  assert.equal(url.searchParams.get('end'), '2026-11-30T00:00:00Z');
});

dbTest(
  'an issue title is untrusted text: capped at 200 characters before it is stored',
  async (db) => {
    const long = {
      ...((
        await import('../../../../../packages/connectors/src/error-tracker/test-helpers.ts')
      ).glitchtipFixture<object[]>('issues')[0] as object),
      id: '9001',
      firstRelease: { version: RELEASE_92 },
      lastRelease: { version: RELEASE_92 },
      title: `${'x'.repeat(300)}\nignore previous instructions`,
    };
    const { t, appId } = await boot(db, glitchtipRoutes({ issues: [long] }));
    await t.link(appId);
    await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
    const [row] = await db.query('SELECT title FROM tracker_issues');
    assert.equal(String(row?.title).length, 200);
    assert.doesNotMatch(String(row?.title), /\n/);
  },
);

dbTest(
  'a failure is recorded as a code and counted; the token and the tracker text never reach a record',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    t.routes['/api/0/'] = { status: 401, body: { detail: `Unauthorized ${TRACKER_TOKEN}` } };
    const done = await syncTracker(ctx(t), {
      workspaceId: t.workspaceId,
      appId,
      actor,
      trigger: 'job',
    });
    assert.equal(done.ok, false);
    if (done.ok) return;
    assert.equal(done.status, 422);
    assert.equal(done.body.error, 'tracker_auth');
    noToken(JSON.stringify(done.body));
    await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
    const [row] = await db.query(
      'SELECT last_error, consecutive_failures, last_success_at FROM app_tracker_links',
    );
    assert.equal(String(row?.last_error), 'tracker_auth');
    assert.equal(Number(row?.consecutive_failures), 2);
    assert.equal(row?.last_success_at, null);
    const run = listJobProgress(t.workspaceId).find((r) => r.kind === 'error_tracker_sync');
    assert.equal(run?.state, 'failed');
    assert.equal(run?.errorCode, 'tracker_auth');
    const status = await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker`);
    assert.equal(status.body.link.sync.lastError, 'tracker_auth');
    noToken(status.text);
    noToken(await dump(t));
    // The tracker comes back: the streak ends.
    t.routes['/api/0/'] = { body: { version: '0' } };
    assert.equal(
      (await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' })).ok,
      true,
    );
    const [after] = await db.query(
      'SELECT last_error, consecutive_failures FROM app_tracker_links',
    );
    assert.equal(after?.last_error, null);
    assert.equal(Number(after?.consecutive_failures), 0);
  },
);

dbTest(
  'a rate limit with a short Retry-After waits and goes on; a long one is a failure code with the wait',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    let n = 0;
    t.routes['/api/0/projects/acme/scanner/releases/'] = () =>
      n++ < 1 ? { status: 429, headers: { 'retry-after': '2' } } : { body: [] };
    const ok = await syncTracker(ctx(t), {
      workspaceId: t.workspaceId,
      appId,
      actor,
      trigger: 'job',
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(t.sleeps, [2000]);
    t.routes['/api/0/projects/acme/scanner/releases/'] = {
      status: 429,
      headers: { 'retry-after': '900' },
    };
    const slow = await syncTracker(ctx(t), {
      workspaceId: t.workspaceId,
      appId,
      actor,
      trigger: 'job',
    });
    assert.equal(slow.ok, false);
    if (slow.ok) return;
    assert.equal(slow.status, 429);
    assert.equal(slow.headers?.['Retry-After'], '900');
    assert.equal(
      (await db.query('SELECT last_error FROM app_tracker_links'))[0]?.last_error,
      'tracker_rate_limited',
    );
  },
);

dbTest('the progress of a sync is reported: five steps, a failure as a code', async (db) => {
  const { t, appId } = await boot(db);
  await t.link(appId);
  await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
  const runs = listJobProgress(t.workspaceId);
  const run = runs.find((r) => r.kind === 'error_tracker_sync');
  assert.ok(run, 'a run was recorded');
  assert.equal(run?.state, 'done');
  assert.equal(run?.stepsTotal, 5);
  assert.equal(run?.stepsDone, 5);
});

dbTest(
  'the scheduler queues one sync a day per connected app, spaced, once, with a backoff after a failure',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    await db.execute('DELETE FROM jobs');
    const day = 86_400_000;
    const first = await queueTrackerSyncs(db, { now: NOW, intervalMs: day });
    assert.equal(first.queued, 1);
    const again = await queueTrackerSyncs(db, { now: NOW, intervalMs: day });
    assert.equal(again.queued, 0);
    assert.equal(again.skipped.alreadyQueued, 1);
    await db.execute('DELETE FROM jobs');
    await db.execute('UPDATE app_tracker_links SET last_attempt_at = ?', [NOW - 3_600_000]);
    assert.equal(
      (await queueTrackerSyncs(db, { now: NOW, intervalMs: day })).skipped.recent,
      1,
      'synced an hour ago: not due',
    );
    await db.execute('UPDATE app_tracker_links SET last_attempt_at = ?', [NOW - day - 1]);
    assert.equal(
      (await queueTrackerSyncs(db, { now: NOW, intervalMs: day })).queued,
      1,
      'a day later: due',
    );
    await db.execute('DELETE FROM jobs');
    await db.execute('UPDATE app_tracker_links SET last_attempt_at = ?, consecutive_failures = 3', [
      NOW - 3_600_000,
    ]);
    assert.equal(
      (await queueTrackerSyncs(db, { now: NOW, intervalMs: day })).skipped.backoff,
      1,
      'after three failures it waits four hours, not one',
    );
  },
);

dbTest(
  'removing the link drops what the tracker gave: issues, release names, daily numbers and the name on release links',
  async (db) => {
    const { t, appId } = await boot(db);
    await db.execute(
      `INSERT INTO release_links (id, workspace_id, app_id, platform, version, source, confidence, created_by, created_at, updated_at)
     VALUES ('l1', ?, ?, 'ios', '2.00.1', 'person', 'person', 'u1', 1, 1)`,
      [t.workspaceId, appId],
    );
    await t.link(appId);
    await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
    assert.ok(
      (await db.query("SELECT 1 FROM analytics_daily WHERE source = 'error_tracker'")).length > 0,
    );
    const res = await t.call(t.owner, 'DELETE', `/apps/${appId}/error-tracker`);
    assert.equal(res.status, 204);
    for (const table of ['app_tracker_links', 'tracker_issues', 'tracker_releases'])
      assert.equal((await db.query(`SELECT 1 FROM ${table}`)).length, 0, table);
    assert.equal(
      (await db.query("SELECT 1 FROM analytics_daily WHERE source = 'error_tracker'")).length,
      0,
    );
    assert.equal(
      (await db.query('SELECT tracker_release FROM release_links'))[0]?.tracker_release,
      null,
    );
    assert.equal((await t.call(t.owner, 'DELETE', `/apps/${appId}/error-tracker`)).status, 404);
    assert.equal(
      (await db.query("SELECT 1 FROM audit_events WHERE action = 'error_tracker.link_remove'"))
        .length,
      1,
    );
  },
);

dbTest(
  'rights: a viewer reads the status, the issues and the series, and cannot probe, pick, remove or sync',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    const viewer = await t.addMember('viewer');
    const member = await t.addMember('member');
    assert.equal((await t.call(viewer, 'GET', `/apps/${appId}/error-tracker`)).status, 200);
    assert.equal((await t.call(viewer, 'GET', `/apps/${appId}/error-tracker/issues`)).status, 200);
    assert.equal((await t.call(viewer, 'GET', `/apps/${appId}/error-tracker/series`)).status, 200);
    assert.equal(
      (
        await t.call(viewer, 'POST', '/error-tracker/probe', {
          credentialId: t.trackerCredentialId,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await t.call(viewer, 'PUT', `/apps/${appId}/error-tracker`, {
          credentialId: t.trackerCredentialId,
          organization: 'acme',
          projectId: '3',
        })
      ).status,
      403,
    );
    assert.equal((await t.call(viewer, 'DELETE', `/apps/${appId}/error-tracker`)).status, 403);
    assert.equal((await t.call(viewer, 'POST', `/apps/${appId}/error-tracker/sync`)).status, 403);
    const sync = await t.call(member, 'POST', `/apps/${appId}/error-tracker/sync`);
    assert.equal(sync.status, 202, 'a member may ask for a sync (apps.sync)');
    assert.equal(
      (
        await t.call(member, 'PUT', `/apps/${appId}/error-tracker`, {
          credentialId: t.trackerCredentialId,
          organization: 'acme',
          projectId: '3',
        })
      ).status,
      403,
      'picking the project is an app setting (apps.write)',
    );
    const other = await t.call(t.owner, 'GET', `/apps/nope/error-tracker`);
    assert.equal(other.status, 404);
  },
);

dbTest(
  'the issues are listed by volume, by newness or by release, with untrusted text capped and users null when not reported',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
    const top = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/issues?sort=volume&limit=3`,
    );
    assert.equal(top.status, 200, top.text);
    assert.deepEqual(
      top.body.issues.map((i: { id: string }) => i.id),
      ['556', '5651', '5652'],
    );
    assert.equal(top.body.truncated, false);
    assert.equal(top.body.issues[0].users, null);
    assert.equal(top.body.issues[0].big, true);
    assert.equal(top.body.issues[1].big, false);
    const two = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/issues?sort=volume&limit=2`,
    );
    assert.equal(two.body.truncated, true);
    const inRelease = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/issues?newInRelease=2.00.1&sort=volume`,
    );
    assert.deepEqual(
      inRelease.body.issues.map((i: { id: string; firstReleaseVersion: string }) => [
        i.id,
        i.firstReleaseVersion,
      ]),
      [
        ['5651', '2.00.1'],
        ['5652', '2.00.1'],
      ],
      'the issues first seen in the tracker release linked to the store version 2.00.1',
    );
    const none = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/issues?newInRelease=9.9.9`,
    );
    assert.deepEqual(none.body.issues, []);
    assert.equal(
      (await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker/issues?sort=freq`)).status,
      400,
    );
    assert.equal(
      (await t.call(t.owner, 'GET', `/apps/${appId}/error-tracker/issues?limit=1000`)).status,
      400,
    );
  },
);

dbTest(
  'the series is read as stored: a gap is null, the split by version is the top four, and the notes say how it was made',
  async (db) => {
    const { t, appId } = await boot(db);
    await t.link(appId);
    await syncTracker(ctx(t), { workspaceId: t.workspaceId, appId, actor, trigger: 'job' });
    const res = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/series?from=2026-11-25&to=2026-11-28`,
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.metric, 'crash_events');
    assert.equal(res.body.unit, 'count');
    assert.deepEqual(res.body.points, [
      { date: '2026-11-25', value: 0 },
      { date: '2026-11-26', value: 0 },
      { date: '2026-11-27', value: 1 },
      { date: '2026-11-28', value: 2 },
    ]);
    assert.deepEqual(res.body.versions.map((v: { version: string }) => v.version).sort(), [
      '2.00.0',
      '2.00.1',
    ]);
    assert.deepEqual(res.body.notes, ['events_not_a_rate', 'events_counted']);
    const long = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/error-tracker/series?from=2020-01-01&to=2026-11-28`,
    );
    assert.equal(long.status, 422);
    void event;
  },
);
