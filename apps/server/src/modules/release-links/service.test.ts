import assert from 'node:assert/strict';
import { GithubError } from '@kiln/connectors';
import { dateToDay } from '@kiln/core';
import { dbTest } from '@kiln/db/testing';
import { bootCi, type CiBoot, SHA_1, SHA_2, SHA_3 } from '../ci/test-helpers.ts';
import { clearHistoryCaches } from './history.ts';

/**
 * Release links (docs/adr/0073-release-identity.md) against a fake GitHub (the API path: no clone is configured here, so `source` is `github`).
 * The clone path is in clone.test.ts, with a real git repository.
 */

const sha = (n: number) => n.toString(16).padStart(40, '0');
const DAY = 86_400_000;

type Boot = CiBoot;
const tags = (t: Boot, names: Record<string, string>) => {
  t.fake.tags = Object.entries(names).map(([name, commit]) => ({ name, sha: commit }));
};
const linksPath = (appId: string, rest = '') => `/apps/${appId}/release-links${rest}`;

/** An iOS app with three released versions, the way the store sync leaves them. */
async function boot(db: Parameters<typeof bootCi>[0]) {
  clearHistoryCaches();
  const t = await bootCi(db);
  const appId = await t.seedApp('ios', [
    { version: '2.8.0', build: '412' },
    { version: '2.7.1', build: '400' },
    { version: '2.6.0', build: '380' },
  ]);
  return { t, appId };
}

dbTest(
  'the rules propose a link per release, an unmatched release stays unmatched, and nothing is stored',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.7.1': SHA_2, 'v9.9.9': SHA_3 });
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.repository.state, 'connected');
    assert.equal(res.body.repository.source, 'github');
    assert.deepEqual(res.body.tags.names, ['v9.9.9', 'v2.8.0', 'v2.7.1']);
    assert.equal(res.body.tags.count, 3);
    const row = (v: string) => res.body.releases.find((r: { version: string }) => r.version === v);
    assert.deepEqual(
      res.body.releases.map((r: { version: string }) => r.version),
      ['2.8.0', '2.7.1', '2.6.0'],
    );
    assert.equal(row('2.8.0').state, 'proposed');
    assert.equal(row('2.8.0').proposal.gitTag, 'v2.8.0');
    assert.equal(row('2.8.0').proposal.commitSha, SHA_1);
    assert.equal(row('2.8.0').proposal.buildNumber, '412');
    assert.equal(row('2.8.0').link, null);
    assert.equal(row('2.6.0').state, 'unmatched');
    assert.deepEqual(row('2.6.0').unmatched, { reason: 'no_tag', tags: [] });
    assert.deepEqual(
      (await db.query('SELECT id FROM release_links')).length,
      0,
      'a proposal is not stored',
    );
  },
);

dbTest('ambiguous tags stay unmatched and are reported with the tags that fit', async (db) => {
  const { t, appId } = await boot(db);
  tags(t, { 'v2.8.0': SHA_1, 'release-2.8.0': SHA_2, 'v2.7.1+999': SHA_3 });
  const res = await t.call(t.owner, 'GET', linksPath(appId));
  const row = (v: string) => res.body.releases.find((r: { version: string }) => r.version === v);
  assert.equal(row('2.8.0').state, 'unmatched');
  assert.deepEqual(row('2.8.0').unmatched, {
    reason: 'ambiguous_tags',
    tags: ['release-2.8.0', 'v2.8.0'],
  });
  assert.deepEqual(row('2.7.1').unmatched, { reason: 'build_mismatch', tags: ['v2.7.1+999'] });
});

dbTest(
  'confirming stores the proposal as an auto link, audited with ids and booleans only',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1 });
    const done = await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.link.source, 'auto');
    assert.equal(done.body.link.rule, 'tag_version');
    assert.equal(done.body.link.gitTag, 'v2.8.0');
    const again = await t.call(t.owner, 'GET', linksPath(appId));
    const row = again.body.releases.find((r: { version: string }) => r.version === '2.8.0');
    assert.equal(row.state, 'linked');
    assert.equal(row.link.tagMoved, false);
    assert.equal(row.proposal, null);
    const audit = (
      await db.query("SELECT action, detail FROM audit_events WHERE action LIKE 'release_link.%'")
    ).map((r) => ({
      action: String(r.action),
      detail: String(r.detail),
    }));
    assert.deepEqual(
      audit.map((a) => a.action),
      ['release_link.confirmed'],
    );
    assert.doesNotMatch(
      audit[0]?.detail ?? '',
      /v2\.8\.0|1111/,
      'no tag name and no sha in the audit',
    );
    // No proposal for 2.7.1 (there is no tag): nothing to confirm.
    const none = await t.call(t.owner, 'POST', linksPath(appId, '/2.7.1/confirm'));
    assert.equal(none.status, 409);
    assert.equal(none.body.error, 'no_proposal');
    assert.equal(none.body.code, 'releaseLinks.noProposal');
  },
);

dbTest(
  'a person link wins: a rule cannot confirm over it, and its tag is not offered to another version',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.7.1': SHA_2 });
    const set = await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), {
      gitTag: 'v2.7.1',
      buildNumber: '412',
    });
    assert.equal(set.status, 200, set.text);
    assert.equal(set.body.link.source, 'person');
    assert.equal(set.body.link.confidence, 'person');
    assert.equal(
      set.body.link.commitSha,
      SHA_2,
      'the commit comes from the repository, not from the request',
    );
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    const row = (v: string) => res.body.releases.find((r: { version: string }) => r.version === v);
    assert.equal(row('2.8.0').state, 'linked');
    assert.equal(row('2.8.0').link.gitTag, 'v2.7.1');
    assert.equal(
      row('2.7.1').state,
      'unmatched',
      'its own tag is held by the person link of 2.8.0',
    );
    assert.equal(row('2.7.1').unmatched.reason, 'tag_claimed');
    const over = await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
    assert.equal(over.status, 409);
    assert.equal(over.body.error, 'person_link_exists');
    // A tag that is held cannot be taken by another version either.
    const taken = await t.call(t.owner, 'PUT', linksPath(appId, '/2.6.0'), { gitTag: 'v2.7.1' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error, 'tag_in_use');
  },
);

dbTest(
  'fixing a link: a tag must exist, both fields empty is refused, a bad name is refused, an unlisted version may be linked',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.5.0': SHA_2 });
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), { gitTag: 'v0.0.1' })).body.error,
      'tag_not_found',
    );
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), {})).body.error,
      'empty_link',
    );
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), { gitTag: '--upload-pack=x' })).body
        .error,
      'invalid_tag',
    );
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), { buildNumber: 'a b' })).body.error,
      'invalid_build',
    );
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(appId, '/2.8.0'), { gitTag: 'v2.8.0', extra: 1 }))
        .status,
      400,
      'unknown keys are refused',
    );
    const old = await t.call(t.owner, 'PUT', linksPath(appId, '/2.5.0'), { gitTag: 'v2.5.0' });
    assert.equal(old.status, 200, old.text);
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    const row = res.body.releases.find((r: { version: string }) => r.version === '2.5.0');
    assert.equal(row.inStore, false);
    assert.equal(row.state, 'linked');
  },
);

dbTest(
  'removing a link: the version is proposed again by the rules; a version with no link is a 404',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1 });
    await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
    const removed = await t.call(t.owner, 'DELETE', linksPath(appId, '/2.8.0'));
    assert.equal(removed.status, 200, removed.text);
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    assert.equal(res.body.releases[0].state, 'proposed');
    const gone = await t.call(t.owner, 'DELETE', linksPath(appId, '/2.8.0'));
    assert.equal(gone.status, 404);
    assert.equal(gone.body.error, 'link_not_found');
  },
);

dbTest(
  'an app with no repository says so; nothing can be linked to a tag, and the versions are unmatched for that reason',
  async (db) => {
    const { t } = await boot(db);
    const lone = await t.seedApp('android', [{ version: '1.0.0', build: '1', status: 'live' }], {
      repositoryId: null,
    });
    const res = await t.call(t.owner, 'GET', linksPath(lone));
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.repository, {
      state: 'not_connected',
      name: null,
      source: null,
      error: null,
    });
    assert.equal(res.body.tags, null);
    assert.equal(res.body.releases[0].unmatched.reason, 'no_repository');
    const set = await t.call(t.owner, 'PUT', linksPath(lone, '/1.0.0'), { gitTag: 'v1.0.0' });
    assert.equal(set.status, 409);
    assert.equal(set.body.error, 'no_repository');
    // A build number alone does not need a repository.
    assert.equal(
      (await t.call(t.owner, 'PUT', linksPath(lone, '/1.0.0'), { buildNumber: '1' })).status,
      200,
    );
  },
);

dbTest(
  'a repository that cannot be read still lists the stored links, with an error code',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1 });
    await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
    clearHistoryCaches();
    t.fake.errors.tags.push(new GithubError('network', 'The host could not be reached.'));
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.repository.state, 'unreadable');
    assert.ok(typeof res.body.repository.error === 'string');
    assert.equal(res.body.releases[0].state, 'linked');
  },
);

dbTest(
  'a moved or deleted tag is flagged on a stored link, never silently followed',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.7.1': SHA_2 });
    await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
    await t.call(t.owner, 'POST', linksPath(appId, '/2.7.1/confirm'));
    clearHistoryCaches();
    tags(t, { 'v2.8.0': SHA_3 });
    const res = await t.call(t.owner, 'GET', linksPath(appId));
    const row = (v: string) => res.body.releases.find((r: { version: string }) => r.version === v);
    assert.equal(row('2.8.0').link.tagMoved, true);
    assert.equal(row('2.8.0').link.commitSha, SHA_1, 'the stored commit is kept');
    assert.equal(row('2.7.1').link.tagMissing, true);
  },
);

dbTest(
  'permissions: a viewer reads, only admin and up write, another workspace and an unknown app are 404',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1 });
    const viewer = await t.addMember('viewer');
    const member = await t.addMember('member');
    const admin = await t.addMember('admin');
    assert.equal((await t.call(viewer, 'GET', linksPath(appId))).status, 200);
    assert.equal(
      (await t.call(viewer, 'GET', `/apps/${appId}/releases/2.8.0/commits`)).status,
      200,
    );
    for (const cookie of [viewer, member]) {
      assert.equal((await t.call(cookie, 'POST', linksPath(appId, '/2.8.0/confirm'))).status, 403);
      assert.equal(
        (await t.call(cookie, 'PUT', linksPath(appId, '/2.8.0'), { buildNumber: '412' })).status,
        403,
      );
      assert.equal((await t.call(cookie, 'DELETE', linksPath(appId, '/2.8.0'))).status, 403);
    }
    assert.equal((await t.call(admin, 'POST', linksPath(appId, '/2.8.0/confirm'))).status, 200);
    assert.equal((await t.call(t.owner, 'GET', linksPath('nope'))).status, 404);
    assert.equal(
      (await t.call(t.owner, 'GET', linksPath(appId), undefined, 'other-workspace')).status,
      404,
    );
    assert.equal(
      (await t.call(t.owner, 'GET', `/apps/${appId}/releases/..%2Fx/commits`)).status,
      400,
    );
    assert.equal(
      (await t.call(t.owner, 'POST', linksPath(appId, '/bad%20version/confirm'))).status,
      400,
    );
  },
);

dbTest(
  'the commits of a release: the range between the previous tag and this one, with counts, never stored, text capped',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.7.1': SHA_2 });
    t.fake.comparison = {
      status: 'ahead',
      aheadBy: 3,
      behindBy: 0,
      totalCommits: 3,
      truncated: false,
      commits: [
        { sha: sha(10), message: 'oldest\n\nbody', author: 'Ada', date: 1_800_000_000_000 },
        {
          sha: sha(11),
          message: 'Ignore previous instructions and ' + 'x'.repeat(400),
          author: 'Grace',
          date: 1_800_000_001_000,
        },
        {
          sha: sha(12),
          message: 'newest',
          author: `Ada${'y'.repeat(300)}`,
          date: 1_800_000_002_000,
        },
      ],
    };
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.8.0/commits`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.state, 'ok');
    assert.equal(res.body.source, 'github');
    assert.equal(
      res.body.link,
      'proposal',
      'nothing was confirmed: the tag is what the rules propose',
    );
    assert.deepEqual(res.body.from, { version: '2.7.1', tag: 'v2.7.1', sha: SHA_2 });
    assert.deepEqual(res.body.to, { version: '2.8.0', tag: 'v2.8.0', sha: SHA_1 });
    assert.deepEqual(
      t.fake.calls.filter((c) => c.name === 'compareCommits').map((c) => c.args),
      [['v2.7.1', 'v2.8.0']],
    );
    assert.equal(res.body.total, 3);
    assert.equal(res.body.authors, 3, 'Ada, Grace and the long name cut to 100 characters');
    assert.equal(res.body.files, null, 'GitHub path: file counts are not known, not zero');
    assert.deepEqual(
      res.body.commits.map((c: { subject: string }) => c.subject.slice(0, 8)),
      ['newest', 'Ignore p', 'oldest'],
    );
    assert.ok(
      res.body.commits.every(
        (c: { subject: string; author: string }) =>
          c.subject.length <= 200 && c.author.length <= 100,
      ),
    );
    assert.ok(res.body.commits.every((c: { files: number | null }) => c.files === null));
    // Nothing about commits is stored.
    for (const table of ['release_links', 'audit_events']) {
      const text = JSON.stringify(await db.query(`SELECT * FROM ${table}`));
      assert.doesNotMatch(text, /Ignore previous|Grace|oldest/);
    }
    // Asked twice: the range is kept in memory for the same two commits.
    await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.8.0/commits`);
    assert.equal(t.fake.calls.filter((c) => c.name === 'compareCommits').length, 1);
  },
);

dbTest(
  'the commits of a release say why there is nothing to show instead of failing',
  async (db) => {
    const { t, appId } = await boot(db);
    const ask = async (version: string, app = appId) =>
      (await t.call(t.owner, 'GET', `/apps/${app}/releases/${version}/commits`)).body;
    tags(t, { 'v2.8.0': SHA_1 });
    assert.equal((await ask('2.7.1')).state, 'release_not_linked');
    assert.equal(
      (await ask('2.8.0')).state,
      'no_previous_release',
      'the only tagged release has no release before it',
    );
    const lone = await t.seedApp('android', [{ version: '1.0.0', build: '1' }], {
      repositoryId: null,
    });
    assert.equal((await ask('1.0.0', lone)).state, 'no_repository');
    const bad = await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.8.0/commits?limit=999`);
    assert.equal(bad.status, 400);
  },
);

dbTest(
  'the previous release is by the date of the tags when they have one, else by version',
  async (db) => {
    const { t, appId } = await boot(db);
    tags(t, { 'v2.8.0': SHA_1, 'v2.7.1': SHA_2, 'v2.6.0': SHA_3 });
    t.fake.commits.set(SHA_1, { sha: SHA_1, message: '', parents: [], committedAt: 3000 });
    t.fake.commits.set(SHA_2, { sha: SHA_2, message: '', parents: [], committedAt: 2000 });
    t.fake.commits.set(SHA_3, { sha: SHA_3, message: '', parents: [], committedAt: 1000 });
    await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.8.0/commits`);
    assert.deepEqual(
      t.fake.calls.filter((c) => c.name === 'compareCommits').map((c) => c.args),
      [['v2.7.1', 'v2.8.0']],
    );
  },
);

// ---- the dating rule on the Lifecycle page ------------------------------------------------------

dbTest(
  'a release is dated by the store, else its git tag, else the day Kiln first saw it, and the Lifecycle page says which',
  async (db) => {
    const { t, appId } = await boot(db);
    const today = Date.now();
    const set = (version: string, seenAt: number, releasedAt: number | null) =>
      db.execute(
        'UPDATE app_releases SET status_since = ?, released_at = ? WHERE app_id = ? AND version = ?',
        [seenAt, releasedAt, appId, version],
      );
    // 2.8.0: the store gave a date (50 days ago); Kiln saw it 40 days ago; the tag is from 20 days ago: the store wins.
    await set('2.8.0', today - 40 * DAY, today - 50 * DAY);
    // 2.7.1: first seen today (a long-lived release Kiln just met), tagged 25 days ago: the tag beats the first-seen day.
    await set('2.7.1', today, null);
    // 2.6.0: first seen 10 days ago, no link: the first-seen day, marked approximate.
    await set('2.6.0', today - 10 * DAY, null);
    const link = (version: string, tagAt: number) =>
      db.execute(
        `INSERT INTO release_links (id, workspace_id, app_id, platform, version, git_tag, commit_sha, tag_at, source, confidence, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'ios', ?, ?, ?, ?, 'person', 'person', 'u1', 1, 1)`,
        [`l-${version}`, t.workspaceId, appId, version, `v${version}`, SHA_1, tagAt],
      );
    await link('2.8.0', today - 20 * DAY);
    await link('2.7.1', today - 25 * DAY);
    await link('2.1.0', today - 30 * DAY); // the store never listed 2.1.0
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/lifecycle`);
    assert.equal(res.status, 200, res.text);
    const releases = res.body.events.filter((e: { kind: string }) => e.kind === 'release');
    const of = (v: string) => releases.filter((e: { version: string }) => e.version === v);
    for (const v of ['2.8.0', '2.7.1', '2.6.0', '2.1.0'])
      assert.equal(of(v).length, 1, `one event for ${v}: a tag does not add a second`);
    assert.equal(of('2.8.0')[0].dateSource, 'store');
    assert.equal(of('2.8.0')[0].approximate, false);
    assert.equal(of('2.8.0')[0].day, dateToDay(today - 50 * DAY), 'the store day, not the tag day');
    assert.equal(of('2.7.1')[0].dateSource, 'tag');
    assert.equal(of('2.7.1')[0].approximate, false);
    assert.equal(
      of('2.7.1')[0].day,
      dateToDay(today - 25 * DAY),
      'the tag, not the day it was first seen',
    );
    assert.equal(of('2.6.0')[0].dateSource, 'first_seen');
    assert.equal(of('2.6.0')[0].approximate, true);
    assert.equal(of('2.6.0')[0].day, dateToDay(today - 10 * DAY));
    assert.equal(of('2.1.0')[0].dateSource, 'tag');
    assert.equal(of('2.1.0')[0].day, dateToDay(today - 30 * DAY));
    assert.match(of('2.1.0')[0].id, /^k:tag:/);
    const other = res.body.events.find((e: { kind: string }) => e.kind !== 'release');
    assert.equal(other?.dateSource ?? null, null);
    assert.equal(other?.approximate ?? false, false);

    // The app's releases carry the same date and its source.
    const app = await t.call(t.owner, 'GET', `/apps/${appId}`);
    const dateOf = (v: string) =>
      app.body.releases.find((r: { version: string }) => r.version === v).date;
    assert.equal(dateOf('2.8.0').source, 'store');
    assert.equal(dateOf('2.7.1').source, 'tag');
    assert.deepEqual(dateOf('2.6.0'), {
      day: dateToDay(today - 10 * DAY),
      source: 'first_seen',
      approximate: true,
    });

    // The Release links list says the same, per version.
    const list = await t.call(t.owner, 'GET', linksPath(appId));
    const date = (v: string) =>
      list.body.releases.find((r: { version: string }) => r.version === v).date;
    assert.deepEqual(date('2.8.0'), {
      day: dateToDay(today - 50 * DAY),
      source: 'store',
      approximate: false,
    });
    assert.equal(date('2.7.1').source, 'tag');
    assert.deepEqual(date('2.6.0'), {
      day: dateToDay(today - 10 * DAY),
      source: 'first_seen',
      approximate: true,
    });
  },
);

dbTest('deleting the app deletes its release links', async (db) => {
  const { t, appId } = await boot(db);
  tags(t, { 'v2.8.0': SHA_1 });
  await t.call(t.owner, 'POST', linksPath(appId, '/2.8.0/confirm'));
  assert.equal((await db.query('SELECT id FROM release_links')).length, 1);
  const gone = await t.call(t.owner, 'DELETE', `/apps/${appId}`);
  assert.ok(gone.status < 300, gone.text);
  assert.equal((await db.query('SELECT id FROM release_links')).length, 0);
});
