import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { loadConfig } from './config.ts';
import { trackerIntervalMs } from './modules/error-tracker/index.ts';

const key = randomBytes(32).toString('base64');
const load = (env: Record<string, string>) => loadConfig({ KILN_MASTER_KEY: key, ...env });

test('the error tracker sync runs once a day by default; a blank value is the default; private addresses are off', () => {
  assert.equal(load({}).trackerIntervalMinutes, 1440);
  assert.equal(load({ KILN_TRACKER_INTERVAL_MINUTES: '' }).trackerIntervalMinutes, 1440);
  assert.equal(load({}).trackerAllowPrivateUrls, false);
  assert.equal(load({ KILN_TRACKER_ALLOW_PRIVATE_URLS: 'true' }).trackerAllowPrivateUrls, true);
  assert.throws(
    () => load({ KILN_TRACKER_ALLOW_PRIVATE_URLS: 'yes' }),
    /KILN_TRACKER_ALLOW_PRIVATE_URLS/,
  );
});

test('KILN_TRACKER_INTERVAL_MINUTES is 0 (off) or 60 to 10080', () => {
  assert.equal(load({ KILN_TRACKER_INTERVAL_MINUTES: '0' }).trackerIntervalMinutes, 0);
  assert.equal(load({ KILN_TRACKER_INTERVAL_MINUTES: '60' }).trackerIntervalMinutes, 60);
  for (const bad of ['1', '59', '10081', '2.5', 'daily'])
    assert.throws(
      () => load({ KILN_TRACKER_INTERVAL_MINUTES: bad }),
      /KILN_TRACKER_INTERVAL_MINUTES/,
      bad,
    );
  assert.equal(trackerIntervalMs(0), 0);
  assert.equal(trackerIntervalMs(1440), 86_400_000);
  assert.throws(() => trackerIntervalMs(5));
});
