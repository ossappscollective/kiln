import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeMetadataLock, OPEN_METADATA } from './metadata-lock.ts';

const APRIL = Date.UTC(2026, 3, 28);
const NOV = Date.UTC(2026, 10, 5);

test('Apple: locked by the newest locked version, which is the one the store made last (not the highest number)', () => {
  const rows = [
    { version: '115.1', status: 'live', storeUpdatedAt: APRIL },
    { version: '2.0.1', status: 'live', storeUpdatedAt: NOV },
  ];
  const lock = computeMetadataLock('ios', rows);
  assert.equal(lock.locked, true);
  assert.equal(lock.liveVersion, '2.0.1');
  // without a time on both, the highest number as before
  assert.equal(
    computeMetadataLock('ios', [
      { version: '115.1', status: 'live' },
      { version: '2.0.1', status: 'live', storeUpdatedAt: NOV },
    ]).liveVersion,
    '115.1',
  );
});

test('an editable version, an unknown state, Google Play and nothing synced leave the listing open', () => {
  assert.deepEqual(
    computeMetadataLock('ios', [
      { version: '2.0.1', status: 'live' },
      { version: '2.0.2', status: 'draft' },
    ]),
    OPEN_METADATA,
  );
  assert.deepEqual(computeMetadataLock('ios', [{ version: '1.0', status: null }]), OPEN_METADATA);
  assert.deepEqual(
    computeMetadataLock('android', [{ version: '1.0', status: 'live' }]),
    OPEN_METADATA,
  );
  assert.deepEqual(computeMetadataLock('ios', []), OPEN_METADATA);
});
