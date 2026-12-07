import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playLiveUnconfirmed, releaseStatusInfo, testingTrackOf } from './play-live.ts';

test('a Google Play production release read as live or rolling out is not confirmed', () => {
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'production', status: 'live' }),
    true,
  );
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'Production', status: 'rolling_out' }),
    true,
  );
});

test('nothing else is: other tracks, other states (in review, draft, halted), iOS and macOS', () => {
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'internal', status: 'live' }),
    false,
  );
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'production', status: 'in_review' }),
    false,
  );
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'production', status: 'draft' }),
    false,
  );
  assert.equal(
    playLiveUnconfirmed({ platform: 'android', track: 'production', status: 'halted' }),
    false,
  );
  assert.equal(playLiveUnconfirmed({ platform: 'ios', track: null, status: 'live' }), false);
  assert.equal(playLiveUnconfirmed({ platform: 'macos', track: null, status: 'live' }), false);
});

test('testingTrackOf: only a Google Play release serving in a testing track; production, iOS, and unserved states are not', () => {
  const r = (
    platform: 'android' | 'ios',
    track: string | null,
    status: 'live' | 'draft' | 'rolling_out' | 'halted',
  ) => ({ platform, track, status });
  assert.equal(testingTrackOf(r('android', 'internal', 'live')), 'internal');
  assert.equal(testingTrackOf(r('android', 'beta', 'rolling_out')), 'beta');
  assert.equal(testingTrackOf(r('android', 'alpha', 'halted')), 'alpha');
  assert.equal(testingTrackOf(r('android', 'internal', 'draft')), null);
  assert.equal(testingTrackOf(r('android', 'production', 'live')), null);
  assert.equal(testingTrackOf(r('ios', null, 'live')), null);
  assert.equal(testingTrackOf(r('ios', '', 'live')), null);
  assert.equal(
    releaseStatusInfo({ ...r('android', 'internal', 'live'), rawState: 'completed' }).label,
    'Internal testing',
  );
  assert.equal(
    releaseStatusInfo({ ...r('android', 'production', 'live'), rawState: 'completed' }).label,
    'Live',
  );
});
