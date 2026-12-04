import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ActivityItem,
  type ActivityList,
  badgeText,
  emptyActivity,
  errorLabel,
  FAST_POLL_MS,
  groupsOf,
  kindLabel,
  pollDelay,
  progressOf,
  retryOf,
  SLOW_POLL_MS,
  stepLabel,
} from './activity.ts';

const item = (over: Partial<ActivityItem> = {}): ActivityItem => ({
  id: 'r1',
  kind: 'analytics_sync',
  appId: 'a1',
  platform: 'ios',
  source: 'manual',
  state: 'running',
  startedAt: 1_000,
  finishedAt: null,
  stepsDone: null,
  stepsTotal: null,
  step: null,
  errorCode: null,
  lastFinishedAt: null,
  ...over,
});

const list = (activities: ActivityItem[], running = 0, queued = 0): ActivityList => ({
  activities,
  running,
  queued,
});

test('a run that cannot count its steps is an indeterminate bar, never a percentage', () => {
  assert.deepEqual(progressOf(item()), { mode: 'unknown' });
  assert.deepEqual(progressOf(item({ stepsDone: 3, stepsTotal: null })), { mode: 'unknown' });
  assert.deepEqual(
    progressOf(item({ stepsDone: 0, stepsTotal: 0 })),
    { mode: 'unknown' },
    'no steps at all is not 100%',
  );
});

test('known steps give their share, kept inside 0 to 100', () => {
  assert.deepEqual(progressOf(item({ stepsDone: 1, stepsTotal: 4 })), {
    mode: 'steps',
    done: 1,
    total: 4,
    percent: 25,
  });
  assert.deepEqual(progressOf(item({ stepsDone: null, stepsTotal: 4 })), {
    mode: 'steps',
    done: 0,
    total: 4,
    percent: 0,
  });
  assert.deepEqual(progressOf(item({ stepsDone: 9, stepsTotal: 4 })), {
    mode: 'steps',
    done: 4,
    total: 4,
    percent: 100,
  });
  assert.deepEqual(progressOf(item({ stepsDone: -2, stepsTotal: 4 })), {
    mode: 'steps',
    done: 0,
    total: 4,
    percent: 0,
  });
});

test('the groups keep the server order: running, waiting, then what ended', () => {
  const all = list([
    item({ id: 'a', state: 'running' }),
    item({ id: 'b', state: 'queued' }),
    item({ id: 'c', state: 'failed' }),
    item({ id: 'd', state: 'done' }),
  ]);
  const g = groupsOf(all);
  assert.deepEqual(
    g.running.map((x) => x.id),
    ['a'],
  );
  assert.deepEqual(
    g.queued.map((x) => x.id),
    ['b'],
  );
  assert.deepEqual(
    g.recent.map((x) => x.id),
    ['c', 'd'],
  );
  assert.deepEqual(groupsOf(emptyActivity), { running: [], queued: [], recent: [] });
});

test('words come from codes: a known kind and step are named, an unknown one is generic or left out, never shown as a code', () => {
  assert.equal(kindLabel('analytics_sync'), 'Analytics sync');
  assert.equal(kindLabel('lifecycle_watch'), 'Background job');
  assert.equal(stepLabel('apple_sales'), 'Sales and Trends');
  assert.equal(stepLabel('reviews'), 'Reviews');
  assert.equal(stepLabel('some_new_step'), null);
  assert.equal(stepLabel(null), null);
});

test('a custom source read has its own words: the steps read and store, and the failure codes of a source', () => {
  assert.equal(kindLabel('custom_sync'), 'Custom sources');
  assert.equal(stepLabel('read', 'custom_sync'), 'Reading the source');
  assert.equal(stepLabel('store', 'custom_sync'), 'Storing the marks');
  assert.equal(
    stepLabel('read', 'watch_evaluate'),
    'Reading checkpoints',
    'the same step of another job keeps its own words',
  );
  assert.equal(stepLabel('read'), 'Reading checkpoints');
  assert.match(errorLabel('feed_blocked'), /not allowed/);
  assert.match(errorLabel('no_repository'), /no repository/);
});

test('a failure is told with a sentence of ours: the code is never shown', () => {
  assert.equal(errorLabel('store_auth'), 'The store refused the credential.');
  assert.equal(errorLabel('timeout'), 'The store did not answer.');
  assert.equal(
    errorLabel('credential_unreadable'),
    'The credential of the app is missing or unreadable.',
  );
  assert.match(errorLabel('analytics_role_required'), /./);
  assert.notEqual(errorLabel('analytics_role_required'), 'analytics_role_required');
  assert.equal(errorLabel('job_failed'), 'It failed. The sync status of the app has the reason.');
  assert.equal(errorLabel(null), 'It failed. The sync status of the app has the reason.');
});

test('a retry is offered only where the product already has one: a failed run of an app with a sync plan kind', () => {
  assert.deepEqual(retryOf(item({ state: 'failed', kind: 'analytics_sync' })), {
    appId: 'a1',
    kind: 'analytics',
  });
  assert.deepEqual(retryOf(item({ state: 'failed', kind: 'review_sync' })), {
    appId: 'a1',
    kind: 'reviews',
  });
  assert.deepEqual(retryOf(item({ state: 'failed', kind: 'app_sync' })), {
    appId: 'a1',
    kind: 'app',
  });
  assert.equal(retryOf(item({ state: 'done' })), null);
  assert.equal(retryOf(item({ state: 'running' })), null);
  assert.equal(
    retryOf(item({ state: 'failed', kind: 'aso_refresh' })),
    null,
    'no sync plan kind for it',
  );
  assert.equal(retryOf(item({ state: 'failed', kind: 'ci_poll', appId: null })), null);
  assert.equal(retryOf(item({ state: 'failed', appId: null })), null);
});

test('the badge never outgrows the button', () => {
  assert.deepEqual([1, 9, 10, 120].map(badgeText), ['1', '9', '9+', '9+']);
});

test('the poll is quick while something runs or waits or the panel is open, slow otherwise', () => {
  assert.equal(pollDelay(emptyActivity, false), SLOW_POLL_MS);
  assert.equal(pollDelay(emptyActivity, true), FAST_POLL_MS);
  assert.equal(pollDelay(list([], 1, 0), false), FAST_POLL_MS);
  assert.equal(pollDelay(list([], 0, 2), false), FAST_POLL_MS);
});
