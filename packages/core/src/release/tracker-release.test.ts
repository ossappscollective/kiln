import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseTrackerRelease,
  resolveTrackerReleases,
  trackerReleaseOwner,
  variantPlatform,
  versionByTrackerName,
} from './tracker-release.ts';

test('parses the spellings of a tracker release name', () => {
  assert.deepEqual(parseTrackerRelease('com.acme.notes@ios@2.8.0+412'), {
    bundleId: 'com.acme.notes',
    variant: 'ios',
    version: '2.8.0',
    build: '412',
    spelling: 'bundle_variant_version_build',
  });
  assert.equal(
    parseTrackerRelease('com.acme.notes@android.playstore@2.00.1+167')?.variant,
    'android.playstore',
  );
  assert.equal(parseTrackerRelease('com.acme.notes@2.8.0+412')?.spelling, 'bundle_version_build');
  assert.equal(parseTrackerRelease('com.acme.notes@2.8.0')?.spelling, 'bundle_version');
  assert.deepEqual(parseTrackerRelease('2.8.0 (412)'), {
    bundleId: null,
    variant: null,
    version: '2.8.0',
    build: '412',
    spelling: 'version_paren_build',
  });
  assert.equal(parseTrackerRelease('2.8.0+412')?.spelling, 'version_build');
  assert.equal(parseTrackerRelease('2.8.0')?.spelling, 'version');
  assert.equal(parseTrackerRelease('com.acme.notes@2.8.0 (412)')?.build, '412');
  assert.equal(
    parseTrackerRelease('2.8.0+0412')?.build,
    '412',
    'leading zeros of a build are not part of it',
  );
});

test('names that are not a version of an app are not parsed', () => {
  for (const bad of [
    '',
    'latest',
    'a1b2c3d4e5f6',
    '2024-11-28',
    'com.acme@@2.8.0',
    'a@b@c@2.8.0',
    '2.8.0 beta',
    '2.8.0+1 (2)',
    'x'.repeat(300),
  ])
    assert.equal(parseTrackerRelease(bad), null, bad);
});

test('a variant names a platform only when its first word does', () => {
  assert.equal(variantPlatform('ios'), 'ios');
  assert.equal(variantPlatform('android.playstore'), 'android');
  assert.equal(variantPlatform('macos-appstore'), 'macos');
  assert.equal(variantPlatform('playstore'), 'unknown');
  assert.equal(variantPlatform('beta'), 'unknown');
});

const releases = [
  { version: '2.00.1', build: '92' },
  { version: '2.00.0', build: '91' },
  { version: '1.20.0', build: '90' },
];

test('links a tracker release to the store release of the same version and build', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases,
    names: [
      'com.acme.scanner@ios@2.00.1+92',
      'com.acme.scanner@android.playstore@2.00.1+167',
      'com.acme.wallet@ios@2.00.1+71',
      'com.acme.scanner@ios@2.00.0+91',
    ],
  });
  assert.deepEqual(
    r.matches.map((m) => [m.version, m.name, m.build, m.confidence]),
    [
      ['2.00.1', 'com.acme.scanner@ios@2.00.1+92', '92', 'high'],
      ['2.00.0', 'com.acme.scanner@ios@2.00.0+91', '91', 'high'],
    ],
  );
  assert.deepEqual(r.ignored, [
    { name: 'com.acme.scanner@android.playstore@2.00.1+167', reason: 'other_platform' },
    { name: 'com.acme.wallet@ios@2.00.1+71', reason: 'other_app' },
  ]);
  assert.deepEqual(r.unmatched, []);
});

test('the same release in two spellings is one match with the other name noted', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases,
    names: ['com.acme.scanner@2.00.1+92', 'com.acme.scanner@ios@2.00.1+92'],
  });
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0]?.name, 'com.acme.scanner@ios@2.00.1+92');
  assert.deepEqual(r.matches[0]?.alsoNames, ['com.acme.scanner@2.00.1+92']);
  assert.equal(versionByTrackerName(r).get('com.acme.scanner@2.00.1+92'), '2.00.1');
});

test('a build the store contradicts is a conflict, not a link', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases,
    names: ['com.acme.scanner@ios@2.00.1+93'],
  });
  assert.deepEqual(r.matches, []);
  assert.deepEqual(r.unmatched, [
    { name: 'com.acme.scanner@ios@2.00.1+93', reason: 'build_mismatch' },
  ]);
});

test('ambiguous stays unmatched: two builds for one version and a store that names none', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases: [{ version: '2.8.0', build: null }],
    names: ['com.acme.scanner@ios@2.8.0+411', 'com.acme.scanner@ios@2.8.0+412'],
  });
  assert.deepEqual(r.matches, []);
  assert.deepEqual(
    r.unmatched.map((u) => u.reason),
    ['ambiguous', 'ambiguous'],
  );
});

test('a Google Play release has several version codes: the named build must be one of them', () => {
  const r = resolveTrackerReleases({
    platform: 'android',
    bundleId: 'com.acme.scanner',
    releases: [{ version: '2.00.1', build: '166,167' }],
    names: ['com.acme.scanner@android.playstore@2.00.1+167'],
  });
  assert.equal(r.matches[0]?.build, '167');
  assert.equal(
    r.matches[0]?.confidence,
    'high',
    'the bundle id and the variant agree with the platform',
  );
});

test('a variant that names no platform lowers the confidence to medium', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases,
    names: ['com.acme.scanner@beta@2.00.1+92'],
  });
  assert.equal(r.matches[0]?.confidence, 'medium');
});

test('a bare version has low confidence, a version with a build medium; both link when nothing contradicts', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases: [
      { version: '1.0.0', build: '5' },
      { version: '1.1.0', build: '6' },
    ],
    names: ['1.0.0', '1.1.0 (6)'],
  });
  assert.deepEqual(
    r.matches.map((m) => [m.version, m.confidence]),
    [
      ['1.0.0', 'low'],
      ['1.1.0', 'medium'],
    ],
  );
});

test('a version as written: 2.8 is not 2.8.0', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases: [{ version: '2.8.0', build: null }],
    names: ['com.acme.scanner@ios@2.8+1'],
  });
  assert.deepEqual(r.unmatched, [{ name: 'com.acme.scanner@ios@2.8+1', reason: 'no_release' }]);
});

test("a person's link wins: its version is not linked again and its name is not offered to another version", () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'com.acme.scanner',
    releases,
    names: ['com.acme.scanner@ios@2.00.1+92', 'com.acme.scanner@ios@2.00.0+91'],
    person: [{ version: '2.00.1', trackerRelease: 'something-else@2.00.1' }],
  });
  assert.deepEqual(
    r.matches.map((m) => m.version),
    ['2.00.0'],
  );
  assert.deepEqual(r.unmatched, [{ name: 'com.acme.scanner@ios@2.00.1+92', reason: 'claimed' }]);
});

test('unreadable names are reported, never guessed', () => {
  const r = resolveTrackerReleases({
    platform: 'ios',
    bundleId: 'x.y',
    releases,
    names: ['latest', 'abc123'],
  });
  assert.deepEqual(r.unmatched, [
    { name: 'latest', reason: 'unreadable' },
    { name: 'abc123', reason: 'unreadable' },
  ]);
});

test('whose release a name is: another app or platform is no, the same bundle id is yes, a bare version is unknown', () => {
  const app = { platform: 'ios' as const, bundleId: 'com.acme.scanner' };
  assert.equal(trackerReleaseOwner('com.acme.scanner@ios@2.00.1+92', app), 'yes');
  assert.equal(trackerReleaseOwner('com.acme.wallet@ios@2.00.1+71', app), 'no');
  assert.equal(trackerReleaseOwner('com.acme.scanner@android.playstore@2.00.1+167', app), 'no');
  assert.equal(trackerReleaseOwner('2.00.1', app), 'unknown');
  assert.equal(trackerReleaseOwner(null, app), 'unknown');
  assert.equal(trackerReleaseOwner('latest', app), 'unknown');
});
