import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { dbTest } from '@kiln/db/testing';
import { bootRepoApp, FakeRepo } from '../../repo-test-helpers.ts';
import { createCloneReads } from '../../services/clone-reads.ts';
import { clearHistoryCaches } from './history.ts';

/**
 * Release links read from a local clone (docs/adr/0073-release-identity.md): a real git repository in a temp folder is attached to a GitHub
 * repository, so the repository has BOTH a clone and GitHub, and the clone wins. No network; the GitHub fake has no tags or compare, so a read
 * that went to GitHub would fail.
 */

const dirs: string[] = [];
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const env = {
  PATH: process.env.PATH ?? '',
  HOME: tmpdir(),
  GIT_AUTHOR_NAME: 'Dana',
  GIT_AUTHOR_EMAIL: 'dana@example.com',
  GIT_COMMITTER_NAME: 'Dana',
  GIT_COMMITTER_EMAIL: 'dana@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();

/** v2.7.1 <- 2 commits <- v2.8.0, plus an older v2.6.0 and a tag no release matches. */
function history(root: string) {
  const dir = join(root, 'app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  const commit = (file: string, message: string) => {
    writeFileSync(join(dir, file), `${message}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', message);
  };
  commit('a', 'start');
  git(dir, 'tag', 'v2.6.0');
  commit('b', 'work on 2.7');
  git(dir, 'tag', '-a', 'v2.7.1', '-m', 'Release 2.7.1');
  commit('c', 'checkout: reuse sheet controller');
  commit('d', 'settings: dark icons');
  git(dir, 'tag', 'v2.8.0');
  git(dir, 'tag', 'nightly');
  return dir;
}

async function boot(db: Parameters<typeof bootRepoApp>[0]) {
  clearHistoryCaches();
  const base = scratch('kiln-rl-');
  const root = join(base, 'dev');
  const dataDir = join(base, 'data');
  const cloneDir = join(dataDir, 'clones');
  mkdirSync(root);
  mkdirSync(dataDir);
  const reads = createCloneReads({
    mode: 'clone',
    cloneDir,
    log: () => undefined,
    local: { roots: [root], excluded: [dataDir, cloneDir] },
  });
  const t = await bootRepoApp(db, new FakeRepo(), { reads });
  const { repositoryId } = await t.connect();
  const dir = history(root);
  const attached = await t.call(t.owner, 'PUT', `/repositories/${repositoryId}/local`, {
    path: dir,
  });
  assert.equal(attached.status, 200, attached.text);
  const appId = 'app-ios-1';
  await db.execute(
    `INSERT INTO apps (id, workspace_id, name, platform, identifier, credential_id, repository_id, created_at)
     VALUES (?, ?, 'Acme', 'ios', 'com.acme.notes', 'cred', ?, 1)`,
    [appId, t.workspaceId, repositoryId],
  );
  const versions: [string, string][] = [
    ['2.8.0', '412'],
    ['2.7.1', '400'],
    ['2.6.0', '380'],
    ['2.5.0', '350'],
  ];
  for (const [i, [version, build]] of versions.entries())
    await db.execute(
      `INSERT INTO app_releases (id, app_id, workspace_id, platform, version, track, build, status, raw_state, details_json, store_updated_at, synced_at)
       VALUES (?, ?, ?, 'ios', ?, '', ?, 'live', 'RAW', '{}', NULL, 5)`,
      [`rel-${i}`, appId, t.workspaceId, version, build],
    );
  return { t, appId, dir, reads };
}

dbTest(
  'the tags come from the clone, with dates; the rules propose from them; the GitHub fake is never asked',
  async (db) => {
    const { t, appId } = await boot(db);
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/release-links`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.repository.state, 'connected');
    assert.equal(res.body.repository.source, 'clone');
    assert.equal(res.body.tags.count, 4);
    const row = (v: string) => res.body.releases.find((r: { version: string }) => r.version === v);
    assert.deepEqual(
      ['2.8.0', '2.7.1', '2.6.0'].map((v) => row(v).proposal.gitTag),
      ['v2.8.0', 'v2.7.1', 'v2.6.0'],
    );
    assert.equal(row('2.5.0').state, 'unmatched');
    assert.ok(
      Math.abs(row('2.8.0').proposal.tagAt - Date.now()) < 120_000,
      'the tag date comes from git',
    );
    // The annotated tag was followed to its commit.
    assert.match(row('2.7.1').proposal.commitSha, /^[0-9a-f]{40}$/);
  },
);

dbTest(
  'the commits of a release come from the clone: exact counts, files per commit, no GitHub call, nothing stored',
  async (db) => {
    const { t, appId } = await boot(db);
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.8.0/commits`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.state, 'ok');
    assert.equal(res.body.source, 'clone');
    assert.equal(res.body.from.tag, 'v2.7.1');
    assert.equal(res.body.to.tag, 'v2.8.0');
    assert.equal(res.body.total, 2);
    assert.equal(res.body.authors, 1);
    assert.equal(res.body.files, 2);
    assert.deepEqual(
      res.body.commits.map((c: { subject: string }) => c.subject),
      ['settings: dark icons', 'checkout: reuse sheet controller'],
    );
    // The oldest commit of the range has no parent read (the range stops at the previous tag): its file count is unknown, not zero.
    assert.deepEqual(
      res.body.commits.map((c: { files: number | null }) => c.files),
      [1, null],
    );
    assert.equal(res.body.commits[0].author, 'Dana');
    assert.equal(
      JSON.stringify(await db.query('SELECT * FROM release_links')).includes('dark icons'),
      false,
    );
    // The oldest release has nothing before it.
    const first = await t.call(t.owner, 'GET', `/apps/${appId}/releases/2.6.0/commits`);
    assert.equal(first.body.state, 'no_previous_release');
  },
);

dbTest(
  'a confirmed link keeps its commit and date; a person tag on a moved branch is flagged, and a tag that is not in the clone is refused',
  async (db) => {
    const { t, appId, dir } = await boot(db);
    const done = await t.call(t.owner, 'PUT', `/apps/${appId}/release-links/2.8.0`, {
      gitTag: 'v2.8.0',
    });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.link.confidence, 'person');
    assert.ok(done.body.link.tagAt > 0);
    assert.equal(
      (await t.call(t.owner, 'PUT', `/apps/${appId}/release-links/2.7.1`, { gitTag: 'v0.0.1' }))
        .body.error,
      'tag_not_found',
    );
    // Move the tag in the repository: the link keeps the old commit and says the tag moved.
    writeFileSync(join(dir, 'e'), 'e\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'later');
    git(dir, 'tag', '-f', 'v2.8.0');
    clearHistoryCaches();
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/release-links`);
    const row = res.body.releases.find((r: { version: string }) => r.version === '2.8.0');
    assert.equal(row.link.tagMoved, true);
    assert.equal(row.link.commitSha, done.body.link.commitSha);
  },
);
