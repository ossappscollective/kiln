import assert from 'node:assert/strict';
import {
  type AnalyticsMetric,
  type AnalyticsSource,
  addDays,
  dateToDay,
  dayToMs,
} from '@kiln/core';
import { dbTest } from '@kiln/db/testing';
import { upsertPoints } from '../analytics/store.ts';
import { bootExperiments } from '../experiments/test-helpers.ts';
import { queueWatchPasses, WATCH_QUEUE } from './schedule.ts';
import { runWatches } from './service.ts';

type Boot = Awaited<ReturnType<typeof bootExperiments>>;
type Db = Parameters<typeof upsertPoints>[0];

const today = () => dateToDay(Date.now());

/** One value per day per metric from `from` to yesterday, as a function of the day. */
async function seed(
  t: Boot,
  db: Db,
  appId: string,
  platform: 'ios' | 'android',
  source: AnalyticsSource,
  metrics: Partial<Record<AnalyticsMetric, (day: string) => number | null>>,
  from: string,
) {
  const points = [];
  for (let date = from; date <= addDays(today(), -1); date = addDays(date, 1))
    for (const [metric, f] of Object.entries(metrics)) {
      const value = f?.(date);
      if (value !== null && value !== undefined)
        points.push({ date, metric: metric as AnalyticsMetric, value });
    }
  await upsertPoints(
    db,
    {
      appId,
      platform,
      source,
      workspaceId: t.workspaceId,
      processingDate: '',
      origin: 'sync',
      now: Date.now(),
    },
    points,
  );
}

const release = (db: Db, t: Boot, appId: string, id: string, version: string, day: string) =>
  db.execute(
    `INSERT INTO app_releases (id, app_id, workspace_id, platform, version, track, status, raw_state, status_since, synced_at)
     VALUES (?, ?, ?, 'ios', ?, '', 'live', 'READY_FOR_SALE', ?, ?)`,
    [id, appId, t.workspaceId, version, dayToMs(day) + 3600_000, dayToMs(day)],
  );

const ctxOf = (db: Db) => ({ db: db as never, now: () => Date.now() });
const pass = async (t: Boot, db: Db, appId: string) => {
  const done = await runWatches(ctxOf(db), { workspaceId: t.workspaceId, appId });
  assert.ok(done.ok, 'the pass runs');
  return done.summary;
};
const watches = async (t: Boot, query = '') => {
  const res = await t.call(t.owner, 'GET', `/watches${query}`);
  assert.equal(res.status, 200, res.text);
  return res.body;
};

/** Installs 100 a day before the release and `after` a day from the day after it; visits steady. */
const apple = (t: Boot, db: Db, appId: string, live: string, after: number) =>
  seed(
    t,
    db,
    appId,
    'ios',
    'apple_analytics',
    {
      product_page_views: () => 1000,
      downloads_first_time: (d) => (d < live ? 100 : d === live ? 70 : after),
    },
    addDays(live, -40),
  );

dbTest(
  'watches: a release becomes one watch with its subject; the first checkpoint waits for the store lag, then reads a drop as "lower"',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -14);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);

    const first = await pass(t, db, appId);
    assert.deepEqual([first.recorded, first.joined], [1, 0]);
    const { watches: list, enabled } = await watches(t);
    assert.equal(enabled, true, 'on by default');
    assert.equal(list.length, 1);
    const w = list[0];
    assert.equal(w.appId, appId);
    assert.equal(w.liveDay, live);
    assert.deepEqual(
      w.subjects.map((s: { kind: string; key: string; version: string }) => [
        s.kind,
        s.key,
        s.version,
      ]),
      [['release', 'k:release:r1', '2.0']],
    );
    // +7 is readable (the store lag has passed); +14 waits for the lag: it is named, not guessed.
    assert.deepEqual(
      w.checkpoints.map((c: { days: number }) => c.days),
      [7],
    );
    assert.equal(w.status, 'following');
    assert.equal(w.next.days, 14);
    const lag = w.checkpoints[0].lagDays as number;
    assert.ok(lag >= 2, 'the store lag is kept with the checkpoint');
    assert.equal(w.next.waitingUntil, addDays(live, 14 + 1 + lag));
    const early = w.checkpoints[0];
    assert.equal(early.early, true);
    assert.equal(early.windowDays, 14);
    const installs = early.metrics.find((m: { metric: string }) => m.metric === 'installs');
    assert.equal(installs.verdict, 'lower');
    assert.equal(installs.tone, 'bad');
    assert.ok(installs.change < -0.5);
    assert.equal(installs.source, 'apple_analytics');
    assert.ok(installs.delayDays >= 1 && installs.delayDays <= lag, 'each vital keeps its own lag');
    // A week of days after cannot say "no clear change" (only a full window can): an early read of a flat vital is "not enough data".
    const visits = early.metrics.find((m: { metric: string }) => m.metric === 'visits');
    assert.equal(visits.verdict, 'not_enough_data');
    assert.equal(early.overall, 'lower');
    assert.equal(w.overall, 'lower');
    // A vital with no data is not drawn as zero, nor made up.
    assert.equal(
      early.metrics.find((m: { metric: string }) => m.metric === 'uninstalls'),
      undefined,
    );

    // A second pass records nothing and reads nothing again.
    const again = await pass(t, db, appId);
    assert.deepEqual([again.recorded, again.joined, again.read], [0, 0, 0]);
    assert.equal((await watches(t)).watches[0].checkpoints.length, 1);
    // A verdict about a drop is an event for the alerts, with ids, days, verdicts and changes only.
    const events = await db.query("SELECT payload FROM events WHERE type = 'watch.verdict'");
    assert.equal(events.length, 1);
    const payload = JSON.parse(String(events[0]?.payload));
    assert.equal(payload.days, 7);
    // ...and from it an alert of the worse family, once, that says what moved and not why.
    const alerts = await db.query(
      "SELECT type, app_id, severity, title, body FROM alerts WHERE type LIKE 'watch.verdict%'",
    );
    assert.deepEqual(
      alerts.map((a) => [a.type, a.app_id, a.severity]),
      [['watch.verdict_worse', appId, 'warning']],
    );
    assert.match(String(alerts[0]?.body), /moved lower/);
    assert.doesNotMatch(String(alerts[0]?.body), /caused/);
    assert.equal(payload.overall, 'lower');
    assert.deepEqual(Object.keys(payload).sort(), [
      'appId',
      'days',
      'early',
      'liveDay',
      'metrics',
      'mixed',
      'overall',
      'overlapCount',
      'platform',
      'subjectKind',
      'subjects',
      'version',
      'watchId',
    ]);
  },
);

dbTest(
  'watches: a checkpoint before the data is final is waited for and never read early',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -5);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    await pass(t, db, appId);
    const [w] = (await watches(t)).watches;
    assert.deepEqual(w.checkpoints, []);
    assert.equal(w.status, 'following');
    assert.equal(w.next.days, 7);
    assert.ok(w.next.waitingUntil > today(), 'waiting for data until a later day');
    assert.equal((await db.query("SELECT 1 FROM events WHERE type = 'watch.verdict'")).length, 0);
  },
);

dbTest(
  'watches: a checkpoint that became readable long ago is shown but raises no alert (nothing to say about a backfill)',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -24);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    const summary = await pass(t, db, appId);
    assert.equal(summary.read, 2, 'the +7 and the +14 are read');
    assert.equal(summary.alerts, 0);
    assert.equal((await db.query("SELECT 1 FROM events WHERE type = 'watch.verdict'")).length, 0);
    const [w] = (await watches(t)).watches;
    assert.deepEqual(
      w.checkpoints.map((c: { days: number }) => c.days),
      [7, 14],
    );
    assert.equal(w.checkpoints[1].early, false);
  },
);

dbTest(
  'watches: changes on the same day are one watch; another change inside the window is named as an overlap, never dropped',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -20);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    // The same day: a person's own note of a campaign is a second subject of the same watch.
    const campaign = await t.call(t.owner, 'POST', `/apps/${appId}/timeline/events`, {
      kind: 'campaign',
      day: live,
      title: 'Spring campaign',
    });
    assert.equal(campaign.status, 201, campaign.text);
    // Five days later another change lands inside the windows: a feature the person wrote down.
    const other = await t.call(t.owner, 'POST', `/apps/${appId}/timeline/events`, {
      kind: 'feature',
      day: addDays(live, 5),
      title: 'Dark mode',
    });
    assert.equal(other.status, 201, other.text);
    // And a note that is context, not a change: an outage is an overlap too.
    await t.call(t.owner, 'POST', `/apps/${appId}/timeline/events`, {
      kind: 'outage',
      day: addDays(live, -3),
      title: 'Backend down',
    });
    await pass(t, db, appId);
    const { watches: list } = await watches(t);
    assert.equal(list.length, 2, 'the live day, and the feature five days later');
    const first = list.find((w: { liveDay: string }) => w.liveDay === live);
    assert.deepEqual(first.subjects.map((s: { kind: string }) => s.kind).sort(), [
      'campaign',
      'release',
    ]);
    const cp = first.checkpoints[0];
    assert.equal(cp.overlapped, true);
    assert.equal(cp.overlapCount, 2);
    assert.deepEqual(
      cp.overlaps.map((o: { kind: string; title: string }) => [o.kind, o.title]),
      [
        ['outage', 'Backend down'],
        ['feature', 'Dark mode'],
      ],
    );
    // The verdict stays a reading; it carries the overlap instead of being dropped.
    assert.equal(
      cp.metrics.find((m: { metric: string }) => m.metric === 'installs').verdict,
      'lower',
    );
    // The feature's own watch is overlapped by the release and the campaign (a different live day, inside its window).
    const feature = list.find((w: { liveDay: string }) => w.liveDay === addDays(live, 5));
    assert.equal(feature.checkpoints[0].overlapped, true);
  },
);

dbTest(
  'watches: the workspace switch stops recording and reading; what was read stays',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -14);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    await t.call(t.owner, 'PUT', '/settings', { 'watches.enabled': false });
    const off = await pass(t, db, appId);
    assert.equal(off.skipped, 'disabled');
    const none = await watches(t);
    assert.deepEqual([none.enabled, none.watches], [false, []]);
    await t.call(t.owner, 'PUT', '/settings', { 'watches.enabled': true });
    assert.equal((await pass(t, db, appId)).recorded, 1);
    await t.call(t.owner, 'PUT', '/settings', { 'watches.enabled': false });
    assert.equal((await watches(t)).watches.length, 1, 'what exists stays readable');
  },
);

dbTest(
  'watches: dismiss stops the following, keeps what was read and never records the change again',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -14);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    await pass(t, db, appId);
    const [w] = (await watches(t)).watches;
    const viewer = await t.addMember('viewer');
    assert.equal((await t.call(viewer, 'GET', '/watches')).status, 200, 'a viewer may read');
    assert.equal(
      (await t.call(viewer, 'PATCH', `/watches/${w.id}`, { dismissed: true })).status,
      403,
    );
    assert.equal((await t.call(viewer, 'POST', `/watches/${w.id}/revert`)).status, 403);
    const done = await t.call(t.owner, 'PATCH', `/watches/${w.id}`, { dismissed: true });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.changed, true);
    assert.equal(done.body.watch.status, 'dismissed');
    assert.equal(done.body.watch.checkpoints.length, 1);
    const same = await t.call(t.owner, 'PATCH', `/watches/${w.id}`, { dismissed: true });
    assert.equal(same.body.changed, false);
    const summary = await pass(t, db, appId);
    assert.deepEqual([summary.recorded, summary.read], [0, 0]);
    assert.equal((await watches(t, '?status=open')).watches.length, 0);
    assert.equal((await watches(t, '?status=all')).watches.length, 1);
    const back = await t.call(t.owner, 'PATCH', `/watches/${w.id}`, { dismissed: false });
    assert.equal(back.body.watch.status, 'following');
    const audit = await db.query(
      "SELECT action, detail FROM audit_events WHERE action LIKE 'watch.%' ORDER BY created_at",
    );
    assert.deepEqual(
      audit.map((a) => String(a.action)),
      ['watch.dismissed', 'watch.restored'],
    );
    assert.equal(String(audit[0]?.detail), JSON.stringify({ watchId: w.id }));
    assert.equal(
      (await t.call(t.owner, 'PATCH', '/watches/nope', { dismissed: true })).status,
      404,
    );
    assert.equal(
      (await t.call(t.owner, 'PATCH', `/watches/${w.id}`, { dismissed: 'yes' })).status,
      400,
    );
  },
);

dbTest(
  'watches: reads are filtered by app, status and limit, and a bad query is refused',
  async (db) => {
    const t = await bootExperiments(db);
    const a = await t.addApp('ios');
    const b = await t.addApp('ios');
    const live = addDays(today(), -14);
    for (const [app, id] of [
      [a, 'ra'],
      [b, 'rb'],
    ] as const) {
      await release(db, t, app, id, '2.0', live);
      await apple(t, db, app, live, 40);
      await pass(t, db, app);
    }
    assert.equal((await watches(t)).watches.length, 2);
    const mine = await watches(t, `?appId=${a}`);
    assert.deepEqual(
      mine.watches.map((w: { appId: string }) => w.appId),
      [a],
    );
    assert.equal((await watches(t, '?limit=1')).total, 2);
    assert.equal((await watches(t, '?limit=1')).watches.length, 1);
    assert.equal((await watches(t, '?status=finished')).watches.length, 0);
    for (const q of ['?status=old', '?limit=0', '?limit=101', '?limit=x'])
      assert.equal((await t.call(t.owner, 'GET', `/watches${q}`)).status, 400, q);
    const one = await t.call(t.owner, 'GET', `/watches/${mine.watches[0].id}`);
    assert.equal(one.status, 200, one.text);
    assert.equal(one.body.watch.id, mine.watches[0].id);
    assert.deepEqual(
      one.body.revert,
      { available: false, items: [] },
      'a release has no earlier state to restore',
    );
    assert.equal((await t.call(t.owner, 'GET', '/watches/nope')).status, 404);
  },
);

dbTest(
  'watches: a revert is prepared as a DRAFT of the earlier listing text, only for a text change that moved the wrong way',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('android');
    // Google Play's reports are a week behind: the +7 checkpoint of a change is readable 15 days after it.
    const live = addDays(today(), -22);
    const platformSource: AnalyticsSource = 'play_reports';
    await seed(
      t,
      db,
      appId,
      'android',
      platformSource,
      {
        store_listing_visitors: () => 1000,
        installs_user: (d) => (d < live ? 100 : d === live ? 70 : 40),
      },
      addDays(live, -40),
    );
    // A text pushed on the live day (the audit row has counts only) and the live listing the store then showed.
    await db.execute(
      `INSERT INTO audit_events (id, workspace_id, actor_type, actor_id, action, target_type, target_id, detail, created_at)
       VALUES ('au1', ?, 'user', 'u1', 'listing.draft_pushed', 'app', ?, ?, ?)`,
      [t.workspaceId, appId, JSON.stringify({ texts: 2, assetSets: 0 }), dayToMs(live) + 1000],
    );
    const snap = (id: string, locale: string, field: string, value: string, at: number) =>
      db.execute(
        `INSERT INTO listing_snapshots (id, workspace_id, app_id, platform, locale, field, channel, value, value_hash, source, observed_at)
         VALUES (?, ?, ?, 'android', ?, ?, 'live', ?, ?, 'store', ?)`,
        [id, t.workspaceId, appId, locale, field, value, `h-${id}`, at],
      );
    await snap(
      's0',
      'en-US',
      'full_description',
      'The earlier description',
      dayToMs(live) - 20 * 86_400_000,
    );
    await snap('s1', 'en-US', 'full_description', 'The new description', dayToMs(live) + 3_600_000);
    await snap('s2', 'fr-FR', 'short_description', 'Ancien court', dayToMs(live) - 20 * 86_400_000);
    await snap('s3', 'fr-FR', 'short_description', 'Nouveau court', dayToMs(live) + 7_200_000);
    // A text that changed long before the live day is not part of this change.
    await snap('s4', 'de-DE', 'title', 'Alt', dayToMs(live) - 30 * 86_400_000);
    await snap('s5', 'de-DE', 'title', 'Neu', dayToMs(live) - 10 * 86_400_000);
    await pass(t, db, appId);
    const [w] = (await watches(t)).watches;
    assert.deepEqual(
      w.subjects.map((s: { kind: string }) => s.kind),
      ['listing_text'],
    );
    assert.equal(w.overall, 'lower');

    const one = await t.call(t.owner, 'GET', `/watches/${w.id}`);
    assert.equal(one.body.revert.available, true);
    assert.deepEqual(
      one.body.revert.items.sort((x: { locale: string }, y: { locale: string }) =>
        x.locale < y.locale ? -1 : 1,
      ),
      [
        { locale: 'en-US', field: 'full_description' },
        { locale: 'fr-FR', field: 'short_description' },
      ],
    );
    assert.equal(
      JSON.stringify(one.body).includes('The earlier description'),
      false,
      'the preview never carries the text',
    );

    const done = await t.call(t.owner, 'POST', `/watches/${w.id}/revert`);
    assert.equal(done.status, 200, done.text);
    assert.deepEqual(done.body, { staged: 2, failed: [] });
    const staged = await db.query(
      'SELECT locale, target, value_text, source, pushed_at FROM staged_changes WHERE app_id = ? ORDER BY locale',
      [appId],
    );
    assert.deepEqual(
      staged.map((r) => [r.locale, r.target, r.value_text, r.source, r.pushed_at]),
      [
        ['en-US', 'full_description', 'The earlier description', 'local', null],
        ['fr-FR', 'short_description', 'Ancien court', 'local', null],
      ],
    );
    // Nothing was published and the audit holds counts, never the text.
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE action = 'watch.revert_prepared'",
    );
    assert.equal(audit.length, 1);
    assert.equal(String(audit[0]?.detail).includes('description'), false);
    const cart = await t.call(t.owner, 'GET', `/apps/${appId}/pending/cart`);
    assert.equal(cart.status, 200, cart.text);

    assert.equal((await t.call(t.owner, 'POST', '/watches/nope/revert')).status, 404);
  },
);

dbTest(
  'watches: no button for a change Kiln holds no earlier state of, and none when the vitals did not move the wrong way',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('android');
    const live = addDays(today(), -22);
    await seed(
      t,
      db,
      appId,
      'android',
      'play_reports',
      {
        store_listing_visitors: () => 1000,
        installs_user: (d) => (d < live ? 100 : 160),
      },
      addDays(live, -40),
    );
    await db.execute(
      `INSERT INTO audit_events (id, workspace_id, actor_type, actor_id, action, target_type, target_id, detail, created_at)
     VALUES ('au1', ?, 'user', 'u1', 'listing.draft_pushed', 'app', ?, ?, ?), ('au2', ?, 'user', 'u1', 'listing.draft_pushed', 'app', ?, ?, ?)`,
      [
        t.workspaceId,
        appId,
        JSON.stringify({ texts: 1, assetSets: 0 }),
        dayToMs(live) + 1000,
        t.workspaceId,
        appId,
        JSON.stringify({ texts: 0, assetSets: 1 }),
        dayToMs(addDays(live, -30)) + 1000,
      ],
    );
    await pass(t, db, appId);
    const { watches: list } = await watches(t);
    const text = list.find(
      (w: { subjects: { kind: string }[] }) => w.subjects[0]?.kind === 'listing_text',
    );
    assert.equal(text.overall, 'higher');
    const one = await t.call(t.owner, 'GET', `/watches/${text.id}`);
    assert.equal(one.body.revert.available, false, 'it moved the right way');
    const refused = await t.call(t.owner, 'POST', `/watches/${text.id}/revert`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'no_revert');
    assert.equal((await db.query('SELECT 1 FROM staged_changes')).length, 0);
  },
);

dbTest(
  'watches: the scheduled pass queues one job per app, spaced, skips a switched-off workspace and does not queue twice',
  async (db) => {
    const t = await bootExperiments(db);
    const a = await t.addApp('ios');
    const b = await t.addApp('android');
    const now = Date.now();
    const first = await queueWatchPasses(db as never, { now, intervalMs: 6 * 3_600_000 });
    assert.equal(first.queued, 2);
    const jobs = await db.query('SELECT payload FROM jobs WHERE queue = ? ORDER BY run_at', [
      WATCH_QUEUE,
    ]);
    assert.deepEqual(jobs.map((j) => JSON.parse(String(j.payload)).appId).sort(), [a, b].sort());
    assert.equal(JSON.parse(String(jobs[0]?.payload)).requestedBy, 'scheduler');
    const second = await queueWatchPasses(db as never, {
      now: now + 1000,
      intervalMs: 6 * 3_600_000,
    });
    assert.deepEqual([second.queued, second.skipped.alreadyQueued], [0, 2]);
    await db.execute("UPDATE jobs SET status = 'done' WHERE queue = ?", [WATCH_QUEUE]);
    const third = await queueWatchPasses(db as never, {
      now: now + 2000,
      intervalMs: 6 * 3_600_000,
    });
    assert.deepEqual([third.queued, third.skipped.recent], [0, 2]);
    const later = await queueWatchPasses(db as never, {
      now: now + 7 * 3_600_000,
      intervalMs: 6 * 3_600_000,
    });
    assert.equal(later.queued, 2);
    await db.execute('DELETE FROM jobs');
    await t.call(t.owner, 'PUT', '/settings', { 'watches.enabled': false });
    const off = await queueWatchPasses(db as never, { now, intervalMs: 6 * 3_600_000 });
    assert.deepEqual([off.queued, off.skipped.disabled], [0, 2]);
  },
);

dbTest('watches: deleting an app deletes its watches, checkpoints and verdicts', async (db) => {
  const t = await bootExperiments(db);
  const appId = await t.addApp('ios');
  const live = addDays(today(), -14);
  await release(db, t, appId, 'r1', '2.0', live);
  await apple(t, db, appId, live, 40);
  await pass(t, db, appId);
  for (const table of [
    'watches',
    'watch_subjects',
    'watch_checkpoints',
    'watch_checkpoint_metrics',
  ])
    assert.ok((await db.query(`SELECT 1 FROM ${table}`)).length > 0, table);
  const gone = await t.call(t.owner, 'DELETE', `/apps/${appId}`);
  assert.ok(gone.status === 200 || gone.status === 204, gone.text);
  for (const table of [
    'watches',
    'watch_subjects',
    'watch_checkpoints',
    'watch_checkpoint_metrics',
  ])
    assert.equal((await db.query(`SELECT 1 FROM ${table}`)).length, 0, table);
});

dbTest('watches: a token limited to one app reads and dismisses only its watches', async (db) => {
  const t = await bootExperiments(db);
  const a = await t.addApp('ios');
  const b = await t.addApp('ios');
  const live = addDays(today(), -14);
  for (const [app, id] of [
    [a, 'ra'],
    [b, 'rb'],
  ] as const) {
    await release(db, t, app, id, '2.0', live);
    await apple(t, db, app, live, 40);
    await pass(t, db, app);
  }
  const all = (await watches(t)).watches as { id: string; appId: string }[];
  const minted = await t.call(t.owner, 'POST', '/tokens', {
    name: 'T',
    role: 'admin',
    actions: ['analytics.read', 'aso.write', 'changesets.write'],
    appIds: [a],
  });
  assert.equal(minted.status, 201, minted.text);
  const bearer = async (method: string, path: string, body?: unknown) => {
    const res = await t.app.request(`/api/workspaces/${t.workspaceId}${path}`, {
      method,
      headers: { authorization: `Bearer ${minted.body.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as { watches: { appId: string }[] } };
  };
  const list = await bearer('GET', '/watches');
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.watches.map((w: { appId: string }) => w.appId),
    [a],
  );
  const mine = all.find((w) => w.appId === a) as { id: string };
  const other = all.find((w) => w.appId === b) as { id: string };
  assert.equal((await bearer('GET', `/watches/${mine.id}`)).status, 200);
  assert.equal((await bearer('GET', `/watches/${other.id}`)).status, 404);
  assert.equal((await bearer('PATCH', `/watches/${other.id}`, { dismissed: true })).status, 404);
  assert.equal((await bearer('POST', `/watches/${other.id}/revert`)).status, 404);
  assert.equal((await bearer('PATCH', `/watches/${mine.id}`, { dismissed: true })).status, 200);
});

dbTest(
  'watches: the report lists the checkpoints that were read in its period, with what changed, and nothing from other weeks',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const live = addDays(today(), -14);
    await release(db, t, appId, 'r1', '2.0', live);
    await apple(t, db, appId, live, 40);
    await pass(t, db, appId);
    const day = addDays(today(), -10);
    await db.execute('UPDATE watch_checkpoints SET read_day = ?', [day]);
    const week = await t.call(t.owner, 'GET', `/apps/${appId}/reports?kind=week&day=${day}`);
    assert.equal(week.status, 200, week.text);
    assert.equal(week.body.watches.length, 1);
    const entry = week.body.watches[0];
    assert.equal(entry.liveDay, live);
    assert.deepEqual(
      entry.subjects.map((s: { kind: string; version: string }) => [s.kind, s.version]),
      [['release', '2.0']],
    );
    assert.equal(entry.checkpoint.days, 7);
    assert.equal(entry.checkpoint.overall, 'lower');
    assert.equal(entry.checkpoint.readDay, day);
    assert.ok(entry.checkpoint.metrics.length > 0);
    const other = await t.call(
      t.owner,
      'GET',
      `/apps/${appId}/reports?kind=week&day=${addDays(day, -14)}`,
    );
    assert.deepEqual(other.body.watches, []);
    // The month holding the day lists it too.
    const month = await t.call(t.owner, 'GET', `/apps/${appId}/reports?kind=month&day=${day}`);
    assert.equal(month.body.watches.length, 1);
  },
);
