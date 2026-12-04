import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import { dbTest } from '@kiln/db/testing';
import { enqueue } from '../../jobs.ts';
import {
  jobProgress,
  reportFailure,
  reportStep,
  reportTotal,
} from '../../services/job-progress.ts';
import { bootExperiments } from '../experiments/test-helpers.ts';
import { reviewThenTestflight } from '../testflight/index.ts';
import { ACTIVITY_KINDS, trackedHandlers } from './kinds.ts';
import { RECENT_LIMIT } from './service.ts';

afterEach(() => jobProgress.reset());

const hold = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const get = (t: Awaited<ReturnType<typeof bootExperiments>>, cookie = t.owner) =>
  t.call(cookie, 'GET', '/activity');

dbTest('activity: nothing runs, nothing is listed', async (db) => {
  const t = await bootExperiments(db);
  const res = await get(t);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, { activities: [], running: 0, queued: 0 });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

dbTest(
  'activity: a running run shows with its platform and steps, then moves to the recent list',
  async (db) => {
    const t = await bootExperiments(db);
    const ios = await t.addApp('ios');
    const android = await t.addApp('android');
    const gate = hold();
    const work = jobProgress.track(
      { workspaceId: t.workspaceId, kind: 'analytics_sync', appId: android, source: 'scheduled' },
      async () => {
        reportTotal(4);
        reportStep('play_vitals');
        await gate.promise;
      },
    );
    const idle = await jobProgress.track(
      { workspaceId: t.workspaceId, kind: 'app_sync', appId: ios },
      async () => {
        reportFailure('credential_not_found');
      },
    );
    void idle;
    const res = await get(t);
    assert.equal(res.body.running, 1);
    const [first, second] = res.body.activities;
    assert.deepEqual(
      [
        first.kind,
        first.appId,
        first.platform,
        first.state,
        first.source,
        first.stepsDone,
        first.stepsTotal,
        first.step,
      ],
      ['analytics_sync', android, 'android', 'running', 'scheduled', 0, 4, 'play_vitals'],
    );
    assert.equal(first.finishedAt, null);
    assert.deepEqual(
      [second.kind, second.platform, second.state, second.errorCode, second.stepsTotal],
      ['app_sync', 'ios', 'failed', 'credential_not_found', null],
    );
    gate.release();
    await work;
    const after = await get(t);
    assert.equal(after.body.running, 0);
    assert.deepEqual(
      after.body.activities.map((a: { state: string }) => a.state),
      ['done', 'failed'],
    );
  },
);

dbTest(
  'activity: what waits in the queue is listed once it is due, and a job of another process runs without steps',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const other = await t.addApp('android');
    const now = Date.now();
    const payload = (id: string, requestedBy = 'scheduler') => ({
      workspaceId: t.workspaceId,
      appId: id,
      requestedBy,
    });
    const due = await enqueue(db, 'review.sync', payload(appId), { now: now - 5_000 });
    await enqueue(db, 'review.sync', payload(other), { now, runAt: now + 3_600_000 });
    const remote = await enqueue(db, 'analytics.sync', payload(other, 'user-1'), {
      now: now - 9_000,
    });
    await db.execute("UPDATE jobs SET status = 'running', locked_at = ? WHERE id = ?", [
      now - 2_000,
      remote,
    ]);
    await enqueue(db, 'webhook.deliver', payload(appId), { now: now - 1_000 });
    await enqueue(
      db,
      'review.sync',
      { workspaceId: 'another-workspace', appId, requestedBy: 'scheduler' },
      { now },
    );
    const res = await get(t);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual([res.body.running, res.body.queued], [1, 1]);
    const [running, queued] = res.body.activities;
    assert.deepEqual(
      [
        running.id,
        running.kind,
        running.state,
        running.source,
        running.stepsDone,
        running.stepsTotal,
        running.startedAt,
      ],
      [remote, 'analytics_sync', 'running', 'manual', null, null, now - 2_000],
    );
    assert.deepEqual(
      [queued.id, queued.kind, queued.state, queued.source, queued.startedAt],
      [due, 'review_sync', 'queued', 'scheduled', null],
    );
    assert.equal(res.body.activities.length, 2);
  },
);

dbTest('activity: a job a worker of this process runs is listed once, from memory', async (db) => {
  const t = await bootExperiments(db);
  const appId = await t.addApp('ios');
  const id = await enqueue(db, 'analytics.sync', {
    workspaceId: t.workspaceId,
    appId,
    requestedBy: 'scheduler',
  });
  await db.execute("UPDATE jobs SET status = 'running', locked_at = ? WHERE id = ?", [
    Date.now(),
    id,
  ]);
  const gate = hold();
  const work = jobProgress.track(
    { workspaceId: t.workspaceId, kind: 'analytics_sync', appId, jobId: id },
    async () => {
      reportTotal(2);
      await gate.promise;
    },
  );
  const res = await get(t);
  assert.equal(res.body.activities.length, 1);
  assert.deepEqual([res.body.activities[0].stepsTotal, res.body.running], [2, 1]);
  gate.release();
  await work;
});

dbTest('activity: only the last runs that ended are listed, newest first', async (db) => {
  const t = await bootExperiments(db);
  const appId = await t.addApp('ios');
  for (let i = 0; i < RECENT_LIMIT + 6; i++) {
    await jobProgress.track(
      { workspaceId: t.workspaceId, kind: `kind_${i}`, appId },
      async () => undefined,
    );
  }
  const res = await get(t);
  assert.equal(res.body.activities.length, RECENT_LIMIT);
  assert.equal(res.body.activities[0].kind, `kind_${RECENT_LIMIT + 5}`);
});

dbTest('activity: a deleted app and another workspace are not listed', async (db) => {
  const t = await bootExperiments(db);
  const appId = await t.addApp('ios');
  await jobProgress.track(
    { workspaceId: t.workspaceId, kind: 'app_sync', appId },
    async () => undefined,
  );
  await jobProgress.track(
    { workspaceId: 'someone-else', kind: 'app_sync', appId },
    async () => undefined,
  );
  assert.equal((await get(t)).body.activities.length, 1);
  await db.execute('DELETE FROM apps WHERE id = ?', [appId]);
  assert.deepEqual((await get(t)).body.activities, []);
});

dbTest(
  'activity: every role may read it, a stranger and no session may not, and a token sees only its apps',
  async (db) => {
    const t = await bootExperiments(db);
    const mine = await t.addApp('ios');
    const theirs = await t.addApp('android');
    for (const appId of [mine, theirs]) {
      await jobProgress.track(
        { workspaceId: t.workspaceId, kind: 'app_sync', appId },
        async () => undefined,
      );
    }
    await jobProgress.track({ workspaceId: t.workspaceId, kind: 'ci_poll' }, async () => undefined);
    assert.equal((await get(t, await t.addMember('viewer'))).status, 200);
    assert.equal(
      (await t.call(t.owner, 'GET', '/activity', undefined, 'no-such-workspace')).status,
      404,
    );
    const anonymous = await t.app.request(`/api/workspaces/${t.workspaceId}/activity`);
    assert.equal(anonymous.status, 401);

    const asToken = async (appIds?: string[]) => {
      const minted = await t.call(t.owner, 'POST', '/tokens', {
        name: 'ci',
        role: 'viewer',
        ...(appIds ? { appIds } : {}),
      });
      const res = await t.app.request(`/api/workspaces/${t.workspaceId}/activity`, {
        headers: { authorization: `Bearer ${minted.body.token}` },
      });
      return {
        status: res.status,
        body: (await res.json()) as { activities: { appId: string | null }[] },
      };
    };
    const all = await asToken();
    assert.equal(all.body.activities.length, 3);
    const some = await asToken([mine]);
    assert.equal(some.status, 200);
    assert.deepEqual(
      some.body.activities.map((a) => a.appId),
      [mine],
    );
  },
);

dbTest('activity: no secret, payload or error text reaches the answer', async (db) => {
  const t = await bootExperiments(db);
  const appId = await t.addApp('ios');
  await enqueue(
    db,
    'analytics.sync',
    { workspaceId: t.workspaceId, appId, requestedBy: 'scheduler', note: 'hunter2' },
    { now: Date.now() - 10_000 },
  );
  await jobProgress
    .track({ workspaceId: t.workspaceId, kind: 'app_sync', appId }, async () => {
      throw new Error('token hunter2 leaked in this message');
    })
    .catch(() => undefined);
  const res = await get(t);
  assert.equal(res.body.activities.length, 2);
  assert.doesNotMatch(res.text, /hunter2|leaked/);
});

dbTest(
  'trackedHandlers: each job of an activity queue is one run, with the source and the failure it reports',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const seen: unknown[] = [];
    const handlers = trackedHandlers({
      'review.sync': async (payload) => {
        seen.push(payload);
        reportTotal(2);
        reportFailure('rate_limited');
      },
      'webhook.deliver': async () => {
        assert.equal(jobProgress.current(), undefined);
      },
      'ci.poll': async () => undefined,
    });
    const job = { id: 'job-1', queue: 'review.sync', attempts: 1 };
    await handlers['review.sync']?.(
      { workspaceId: t.workspaceId, appId, requestedBy: 'scheduler' },
      { ...job, payload: null },
    );
    await handlers['webhook.deliver']?.(
      { workspaceId: t.workspaceId },
      { ...job, queue: 'webhook.deliver', payload: null },
    );
    await handlers['ci.poll']?.(
      { workspaceId: t.workspaceId, repositoryId: 'r1', requestedBy: 'u' },
      { ...job, queue: 'ci.poll', payload: null },
    );
    await handlers['review.sync']?.(null, { ...job, payload: null });
    assert.equal(seen.length, 2, 'a payload with no workspace still runs the handler');
    const runs = jobProgress.list(t.workspaceId);
    assert.deepEqual(
      runs.map((r) => [r.kind, r.appId, r.source, r.state, r.errorCode, r.jobId, r.stepsTotal]),
      [['review_sync', appId, 'scheduled', 'failed', 'rate_limited', 'job-1', 2]],
      'a poll that ended well is not kept, a delivery is not an activity',
    );
  },
);

dbTest('every activity queue has a unique queue and kind code', async () => {
  assert.equal(new Set(ACTIVITY_KINDS.map((k) => k.queue)).size, ACTIVITY_KINDS.length);
  assert.equal(new Set(ACTIVITY_KINDS.map((k) => k.kind)).size, ACTIVITY_KINDS.length);
  for (const { kind } of ACTIVITY_KINDS) assert.match(kind, /^[a-z][a-z0-9_]*$/);
});

dbTest(
  'the review job reports two steps: the reviews, then the TestFlight feedback',
  async (db) => {
    const t = await bootExperiments(db);
    const appId = await t.addApp('ios');
    const seen: (string | null | undefined)[] = [];
    const handler = reviewThenTestflight(
      async () => void seen.push(jobProgress.current()?.step),
      async () => void seen.push(jobProgress.current()?.step),
    );
    const job = { id: 'j', queue: 'review.sync', attempts: 1, payload: null };
    await trackedHandlers({ 'review.sync': handler })['review.sync']?.(
      { workspaceId: t.workspaceId, appId, requestedBy: 'u' },
      job,
    );
    assert.deepEqual(seen, ['reviews', 'testflight']);
    const [run] = jobProgress.list(t.workspaceId);
    assert.deepEqual([run?.stepsDone, run?.stepsTotal, run?.state], [2, 2, 'done']);
  },
);
