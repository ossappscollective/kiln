import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compilePatterns, DEFAULT_TAG_PATTERNS } from './build-patterns.ts';
import {
  buildsOf,
  type IdentityInput,
  isCommitSha,
  isStoreVersion,
  isTagName,
  parseTag,
  releaseDate,
  releaseDay,
  resolveReleases,
} from './release-identity.ts';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const app = { platform: 'ios' as const, bundleId: 'com.acme.notes', appName: 'Acme Notes' };
const tag = (name: string, n: number, at: number | null = null) => ({ name, sha: sha(n), at });
const input = (over: Partial<IdentityInput>): IdentityInput => ({
  ...app,
  releases: [],
  tags: [],
  builds: [],
  person: [],
  ...over,
});

test('names: v, release-, scope@, platform words and +build are read; other apps, other platforms and pre-releases are not this release', () => {
  const read = (name: string) => parseTag(name, app);
  assert.deepEqual(read('v2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_version',
  });
  assert.deepEqual(read('2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_version',
  });
  assert.deepEqual(read('release-2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_prefixed',
  });
  assert.deepEqual(read('notes@2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_prefixed',
  });
  assert.deepEqual(read('com.acme.notes@v2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_prefixed',
  });
  assert.deepEqual(read('ios/v2.8.0'), {
    kind: 'version',
    version: '2.8.0',
    build: null,
    rule: 'tag_prefixed',
  });
  assert.deepEqual(read('com.acme.notes@2.8.0+412'), {
    kind: 'version',
    version: '2.8.0',
    build: '412',
    rule: 'tag_version_build',
  });
  assert.equal(read('other@2.8.0'), null, 'another app of a monorepo');
  assert.equal(read('android/v2.8.0'), null, 'another platform');
  assert.equal(read('nightly'), null);
  assert.equal(read('-rf'), null);
  assert.equal((read('v2.8.0-rc.1') as { version: string }).version, '2.8.0-rc.1');
});

test('the build patterns of a repository read a tag with a build number (and its platform)', () => {
  const patterns = compilePatterns(DEFAULT_TAG_PATTERNS, { kind: 'tag', prefix: '' });
  assert.deepEqual(parseTag('v2.8.0+412', app, patterns), {
    kind: 'version',
    version: '2.8.0',
    build: '412',
    rule: 'tag_version_build',
  });
  assert.deepEqual(parseTag('build-412', app, patterns), { kind: 'build', build: '412' });
  assert.equal(parseTag('android/play/2.8.0/412', app, patterns), null, 'the pattern says android');
  assert.deepEqual(parseTag('ios/appstore/2.8.0/0412', app, patterns), {
    kind: 'version',
    version: '2.8.0',
    build: '412',
    rule: 'tag_version_build',
  });
});

test('validators: tag names, store versions and shas are strict', () => {
  for (const ok of ['v2.8.0', 'release/2.8.0', 'notes@2.8.0+412', 'ios_1.0'])
    assert.equal(isTagName(ok), true, ok);
  for (const bad of [
    '',
    '-x',
    '.x',
    'a..b',
    'a b',
    'a;b',
    'a$(b)',
    'a\nb',
    'a//b',
    'x.lock',
    'x/',
    'a~1',
    'a^',
    'a:b',
    'a@{u}',
    'x'.repeat(121),
    7,
    null,
  ])
    assert.equal(isTagName(bad), false, String(bad));
  assert.equal(isStoreVersion('2.8.0'), true);
  assert.equal(isStoreVersion('2.8.0-beta.1+3'), true);
  assert.equal(isStoreVersion('../x'), false);
  assert.equal(isStoreVersion(''), false);
  assert.equal(isCommitSha(sha(1)), true);
  assert.equal(isCommitSha('ABC'), false);
  assert.deepEqual(buildsOf('412'), ['412']);
  assert.deepEqual(buildsOf('0412, 413'), ['412', '413']);
  assert.deepEqual(buildsOf(null), []);
});

test('a tag that is the version is proposed with the commit and the date of the tag', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: '412' },
        { version: '2.7.1', build: '400' },
      ],
      tags: [tag('v2.8.0', 1, 1000), tag('v2.7.1', 2, 500), tag('v1.0.0', 3)],
    }),
  );
  assert.deepEqual(
    r.proposals.map((p) => [
      p.version,
      p.gitTag,
      p.commitSha,
      p.tagAt,
      p.rule,
      p.confidence,
      p.buildNumber,
    ]),
    [
      ['2.8.0', 'v2.8.0', sha(1), 1000, 'tag_version', 'medium', '412'],
      ['2.7.1', 'v2.7.1', sha(2), 500, 'tag_version', 'medium', '400'],
    ],
  );
  assert.deepEqual(r.unmatched, []);
});

test('a tag that carries the build the store agrees with, or the sha CI recorded, is high confidence', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: '412' },
        { version: '2.7.1', build: '400' },
      ],
      tags: [tag('v2.8.0+412', 1), tag('v2.7.1', 2)],
      builds: [{ buildNumber: '400', sha: sha(2) }],
    }),
  );
  assert.deepEqual(
    r.proposals.map((p) => [p.version, p.rule, p.confidence]),
    [
      ['2.8.0', 'tag_version_build', 'high'],
      ['2.7.1', 'build_sha', 'high'],
    ],
  );
});

test('a tag with a build number the store contradicts is a conflict, not a link', () => {
  const r = resolveReleases(
    input({ releases: [{ version: '2.8.0', build: '412' }], tags: [tag('v2.8.0+999', 1)] }),
  );
  assert.deepEqual(r.proposals, []);
  assert.deepEqual(r.unmatched, [
    { version: '2.8.0', reason: 'build_mismatch', tags: ['v2.8.0+999'] },
  ]);
  // Rebuilds of the same version are tags too: the one that fits is linked, the others are noise.
  const ok = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: '412' }],
      tags: [tag('v2.8.0+410', 4), tag('v2.8.0+412', 1)],
    }),
  );
  assert.deepEqual(
    ok.proposals.map((p) => p.gitTag),
    ['v2.8.0+412'],
  );
});

test('ambiguous: two tags for one version that point to different commits stay unmatched; to the same commit they are one choice', () => {
  const two = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: null }],
      tags: [tag('v2.8.0', 1), tag('release-2.8.0', 2)],
    }),
  );
  assert.deepEqual(two.proposals, []);
  assert.deepEqual(two.unmatched, [
    { version: '2.8.0', reason: 'ambiguous_tags', tags: ['release-2.8.0', 'v2.8.0'] },
  ]);
  const same = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: null }],
      tags: [tag('v2.8.0', 1), tag('release-2.8.0', 1)],
    }),
  );
  assert.equal(same.proposals[0]?.gitTag, 'v2.8.0', 'the plainer name wins, deterministically');
  assert.deepEqual(same.proposals[0]?.alsoTags, ['release-2.8.0']);
});

test('conflict: a tag that fits two releases links neither', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: null },
        { version: '2.8.0-rc.1', build: null },
      ],
      tags: [tag('v2.8.0', 1), tag('v2.8.0-rc.1', 2)],
    }),
  );
  // Distinct versions, distinct tags: both fine.
  assert.equal(r.proposals.length, 2);
  // The same build-only tag cannot be told apart when two releases share a build.
  const shared = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: '412' },
        { version: '2.9.0', build: '412' },
      ],
      tags: [tag('build-412', 1)],
      patterns: compilePatterns(DEFAULT_TAG_PATTERNS, { kind: 'tag', prefix: '' }),
    }),
  );
  assert.deepEqual(shared.proposals, []);
  assert.deepEqual(
    shared.unmatched.map((u) => u.reason),
    ['no_tag', 'no_tag'],
  );
});

test('unmatched stays unmatched: a version nothing names, 2.8 is not 2.8.0, and a pre-release tag is not the release', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8', build: null },
        { version: '2.8.0', build: null },
        { version: '3.0.0', build: null },
      ],
      tags: [tag('v2.8.0', 1), tag('v3.0.0-rc.1', 2)],
    }),
  );
  assert.deepEqual(
    r.proposals.map((p) => [p.version, p.gitTag]),
    [['2.8.0', 'v2.8.0']],
  );
  assert.deepEqual(
    r.unmatched.map((u) => [u.version, u.reason]),
    [
      ['2.8', 'no_tag'],
      ['3.0.0', 'no_tag'],
    ],
  );
});

test('another app of a monorepo and another platform are not offered', () => {
  const r = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: null }],
      tags: [tag('other@2.8.0', 1), tag('android/2.8.0', 2)],
    }),
  );
  assert.deepEqual(r.proposals, []);
  assert.deepEqual(r.unmatched, [{ version: '2.8.0', reason: 'no_tag', tags: [] }]);
  const own = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: null }],
      tags: [tag('notes@2.8.0', 1), tag('other@2.8.0', 2)],
    }),
  );
  assert.deepEqual(
    own.proposals.map((p) => [p.gitTag, p.confidence]),
    [['notes@2.8.0', 'high']],
  );
});

test('a build-only tag links the one release that has that build', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: '412' },
        { version: '2.7.1', build: '400,401' },
      ],
      tags: [tag('build-401', 1)],
      patterns: compilePatterns(DEFAULT_TAG_PATTERNS, { kind: 'tag', prefix: '' }),
    }),
  );
  assert.deepEqual(
    r.proposals.map((p) => [p.version, p.gitTag, p.rule, p.buildNumber]),
    [['2.7.1', 'build-401', 'tag_build', '401']],
  );
});

test('a person link wins: its version is not proposed again and its tag is not offered to another version', () => {
  const r = resolveReleases(
    input({
      releases: [
        { version: '2.8.0', build: null },
        { version: '2.8.1', build: null },
      ],
      tags: [tag('v2.8.0', 1), tag('v2.8.1', 2)],
      person: [{ version: '2.8.0', gitTag: 'v2.8.1' }],
    }),
  );
  assert.deepEqual(r.proposals, []);
  assert.deepEqual(r.unmatched, [{ version: '2.8.1', reason: 'tag_claimed', tags: ['v2.8.1'] }]);
});

test('the proposal is the same however the tags are ordered', () => {
  const tags = [tag('v2.8.0', 1), tag('release-2.8.0', 1), tag('v2.7.1', 2)];
  const releases = [
    { version: '2.8.0', build: null },
    { version: '2.7.1', build: null },
  ];
  assert.deepEqual(
    resolveReleases(input({ releases, tags })),
    resolveReleases(input({ releases, tags: [...tags].reverse() })),
  );
});

test('tags with a bad sha are ignored', () => {
  const r = resolveReleases(
    input({
      releases: [{ version: '2.8.0', build: null }],
      tags: [{ name: 'v2.8.0', sha: 'abc', at: null }],
    }),
  );
  assert.deepEqual(r.proposals, []);
});

test('dating: store date, then the git tag, then the day Kiln first saw it; no date is no date', () => {
  const day = Date.UTC(2026, 9, 9, 15);
  const tag = day - 86_400_000 * 3;
  const seen = day + 86_400_000 * 20;
  assert.deepEqual(releaseDate({ storeAt: day, tagAt: tag, firstSeenAt: seen }), {
    at: day,
    source: 'store',
  });
  assert.deepEqual(
    releaseDate({ storeAt: null, tagAt: tag, firstSeenAt: seen }),
    { at: tag, source: 'tag' },
    'a tag from last month beats a version first seen today',
  );
  assert.deepEqual(releaseDate({ storeAt: null, tagAt: null, firstSeenAt: seen }), {
    at: seen,
    source: 'first_seen',
  });
  assert.deepEqual(releaseDate({ storeAt: null, tagAt: tag }), { at: tag, source: 'tag' });
  assert.equal(releaseDate({ storeAt: null, tagAt: null }), null);
  assert.equal(releaseDate({ storeAt: null, tagAt: null, firstSeenAt: null }), null);
  assert.deepEqual(releaseDay({ storeAt: null, tagAt: day }), {
    day: '2026-10-09',
    source: 'tag',
  });
  assert.deepEqual(releaseDay({ storeAt: null, tagAt: null, firstSeenAt: day }), {
    day: '2026-10-09',
    source: 'first_seen',
  });
  assert.deepEqual(
    releaseDay({ storeAt: 0, tagAt: day }),
    { day: '1970-01-01', source: 'store' },
    'zero is a date, not a missing one',
  );
});
