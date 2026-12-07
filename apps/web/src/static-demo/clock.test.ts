import assert from 'node:assert/strict';
import test from 'node:test';
import { installClock, shiftedNow } from './clock.ts';

test('the shifted clock starts at the recording and runs on', () => {
  assert.equal(shiftedNow(1000, 50, 50), 1000);
  assert.equal(shiftedNow(1000, 50, 80), 1030);
});

test('Date.now and new Date() start at the recording, written dates are untouched', () => {
  const target = { Date } as { Date: DateConstructor };
  const recordedAt = Date.UTC(2020, 0, 15, 12, 0, 0);
  installClock(recordedAt, target);
  const D = target.Date;
  assert.ok(Math.abs(D.now() - recordedAt) < 2000);
  assert.ok(Math.abs(new D().getTime() - recordedAt) < 2000);
  assert.equal(new D('2024-05-01T00:00:00Z').toISOString(), '2024-05-01T00:00:00.000Z');
  assert.equal(new D(5).getTime(), 5);
  assert.equal(D.UTC(2000, 0, 1), Date.UTC(2000, 0, 1));
  assert.ok(new D() instanceof Date);
  assert.ok(new Date() instanceof D);
});

test('a missing recording time leaves the clock alone', () => {
  const target = { Date } as { Date: DateConstructor };
  installClock(0, target);
  assert.equal(target.Date, Date);
});
