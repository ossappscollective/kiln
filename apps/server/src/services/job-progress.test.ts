import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  errorCodeOf,
  jobProgress,
  KEEP_FINISHED_MS,
  KEEP_FINISHED_PER_WORKSPACE,
  reportAdvance,
  reportFailure,
  reportStep,
  reportTotal,
  sourceOf,
} from './job-progress.ts';

afterEach(() => jobProgress.reset());

const clock = (start = 1_000) => {
  let at = start;
  return { now: () => at, tick: (ms: number) => void (at += ms) };
};

test('a run is running while the work lasts and done after, with its steps counted', async () => {
  const c = clock();
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = jobProgress.track(
    { workspaceId: 'w', kind: 'analytics_sync', appId: 'a1', source: 'scheduled', now: c.now },
    async () => {
      reportTotal(3);
      reportStep('apple_sales');
      reportAdvance('play_vitals');
      await hold;
    },
  );
  const [open] = jobProgress.list('w');
  assert.equal(open?.state, 'running');
  assert.equal(open?.startedAt, 1_000);
  assert.deepEqual([open?.stepsDone, open?.stepsTotal, open?.step], [1, 3, 'play_vitals']);
  assert.equal(open?.source, 'scheduled');
  c.tick(500);
  release();
  await work;
  const [over] = jobProgress.list('w', 50, c.now());
  assert.deepEqual(
    [over?.state, over?.finishedAt, over?.stepsDone, over?.errorCode],
    ['done', 1_500, 3, null],
  );
});

test('a run that cannot count has no total, and no percentage can be made of it', async () => {
  await jobProgress.track({ workspaceId: 'w', kind: 'app_sync', appId: 'a1' }, async () => {
    reportStep('releases');
    reportAdvance();
    assert.deepEqual(
      [jobProgress.current()?.stepsTotal, jobProgress.current()?.stepsDone],
      [null, 1],
    );
  });
  assert.equal(jobProgress.list('w')[0]?.stepsTotal, null);
});

test('steps never pass the total, and a bad code or a total is ignored', async () => {
  await jobProgress.track({ workspaceId: 'w', kind: 'k', appId: null }, async () => {
    reportTotal(2);
    reportTotal(-1);
    reportTotal(1.5);
    reportAdvance();
    reportAdvance();
    reportAdvance();
    reportStep('Not a code: with a sentence');
    assert.deepEqual([jobProgress.current()?.stepsDone, jobProgress.current()?.stepsTotal], [2, 2]);
    assert.equal(jobProgress.current()?.step, null);
  });
});

test('reporting outside a run does nothing', () => {
  reportTotal(3);
  reportStep('x');
  reportAdvance();
  reportFailure('boom');
  assert.equal(jobProgress.current(), undefined);
  assert.deepEqual(jobProgress.list('w'), []);
});

test('a failure the work reports without throwing makes the run failed, and the first code stays', async () => {
  const result = await jobProgress.track(
    { workspaceId: 'w', kind: 'review_sync', appId: 'a1' },
    async () => {
      reportFailure('rate_limited');
      reportFailure('credential_not_found');
      return 'returned';
    },
  );
  assert.equal(result, 'returned');
  const [run] = jobProgress.list('w');
  assert.deepEqual([run?.state, run?.errorCode], ['failed', 'rate_limited']);
});

test('a throw ends the run as failed with a code and goes on; the message is never kept', async () => {
  class Coded extends Error {
    code = 'store_unreachable';
  }
  await assert.rejects(
    jobProgress.track({ workspaceId: 'w', kind: 'k', appId: 'a1' }, async () => {
      throw new Coded('secret-token-abc at https://x.example');
    }),
    /secret-token/,
  );
  await assert.rejects(
    jobProgress.track({ workspaceId: 'w', kind: 'k', appId: 'a2' }, async () => {
      throw new Error('plain');
    }),
    /plain/,
  );
  const runs = jobProgress.list('w');
  assert.deepEqual(runs.map((r) => r.errorCode).sort(), ['job_failed', 'store_unreachable']);
  assert.doesNotMatch(JSON.stringify(runs), /secret-token|plain/);
});

test('work inside a run of the same app is a part of it, not a second run', async () => {
  await jobProgress.track(
    { workspaceId: 'w', kind: 'review_sync', appId: 'a1', jobId: 'j1' },
    async () => {
      await jobProgress.track(
        { workspaceId: 'w', kind: 'testflight_sync', appId: 'a1' },
        async () => {
          reportStep('testflight');
          reportFailure('forbidden');
        },
      );
      assert.equal(jobProgress.list('w').length, 1);
      await jobProgress.track(
        { workspaceId: 'w', kind: 'review_sync', appId: 'a2' },
        async () => undefined,
      );
    },
  );
  const runs = jobProgress.list('w');
  assert.deepEqual(
    runs.map((r) => [r.kind, r.appId, r.state, r.step, r.errorCode]),
    [
      ['review_sync', 'a1', 'failed', 'testflight', 'forbidden'],
      ['review_sync', 'a2', 'done', null, null],
    ],
  );
  assert.equal(runs[0]?.jobId, 'j1');
});

test('a run is only listed for its own workspace', async () => {
  await jobProgress.track({ workspaceId: 'w1', kind: 'k', appId: 'a' }, async () => undefined);
  assert.equal(jobProgress.list('w1').length, 1);
  assert.deepEqual(jobProgress.list('w2'), []);
});

test('the run before remembers when the last one of its kind and app ended', async () => {
  const c = clock();
  const meta = { workspaceId: 'w', kind: 'analytics_sync', appId: 'a1', now: c.now };
  await jobProgress.track(meta, async () => c.tick(10));
  assert.equal(jobProgress.lastFinishedAt('w', 'analytics_sync', 'a1'), 1_010);
  assert.equal(jobProgress.lastFinishedAt('w', 'analytics_sync', 'a2'), null);
  c.tick(90);
  await jobProgress.track(meta, async () => undefined);
  assert.equal(jobProgress.list('w', 50, c.now())[0]?.lastFinishedAt, 1_010);
});

test('a poll that ended well is not kept, one that failed is', async () => {
  await jobProgress.track(
    { workspaceId: 'w', kind: 'ci_poll', history: false },
    async () => undefined,
  );
  assert.deepEqual(jobProgress.list('w'), []);
  await assert.rejects(
    jobProgress.track({ workspaceId: 'w', kind: 'ci_poll', history: false }, async () => {
      throw new Error('x');
    }),
  );
  assert.equal(jobProgress.list('w').length, 1);
});

test('the list is bounded: running first, then the newest runs that ended, a day at most', async () => {
  const c = clock(1_000);
  for (let i = 0; i < KEEP_FINISHED_PER_WORKSPACE + 5; i++) {
    await jobProgress.track({ workspaceId: 'w', kind: 'k', appId: `a${i}`, now: c.now }, async () =>
      c.tick(1),
    );
  }
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const open = jobProgress.track(
    { workspaceId: 'w', kind: 'k', appId: 'running', now: c.now },
    () => hold,
  );
  const listed = jobProgress.list('w', 20, c.now());
  assert.equal(listed.length, 21);
  assert.equal(listed[0]?.appId, 'running');
  assert.equal(listed[1]?.appId, `a${KEEP_FINISHED_PER_WORKSPACE + 4}`);
  assert.equal(jobProgress.list('w', 1000, c.now()).length, KEEP_FINISHED_PER_WORKSPACE + 1);
  assert.equal(jobProgress.list('w', 1000, c.now() + KEEP_FINISHED_MS + 10_000).length, 1);
  release();
  await open;
});

test('a listed run is a copy: changing it changes nothing', async () => {
  await jobProgress.track({ workspaceId: 'w', kind: 'k', appId: 'a' }, async () => undefined);
  const [run] = jobProgress.list('w');
  if (run) run.state = 'running';
  assert.equal(jobProgress.list('w')[0]?.state, 'done');
});

test('sourceOf and errorCodeOf', () => {
  assert.equal(sourceOf('scheduler'), 'scheduled');
  assert.equal(sourceOf('user-1'), 'manual');
  assert.equal(sourceOf(undefined), 'manual');
  assert.equal(errorCodeOf({ code: 'sync_failed' }), 'sync_failed');
  assert.equal(errorCodeOf({ code: 'ECONNRESET with spaces' }), 'job_failed');
  assert.equal(errorCodeOf('text'), 'job_failed');
  assert.equal(errorCodeOf(null), 'job_failed');
});
