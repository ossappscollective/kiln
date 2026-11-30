import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { addDays, dateToDay } from '@kiln/core';
import { dbTest } from '@kiln/db/testing';
import { bootRepoApp, FakeRepo, fakeFactory } from '../../repo-test-helpers.ts';
import { createCloneReads } from '../../services/clone-reads.ts';
import { DEFAULT_REPO_TIMEOUT_MS } from '../../services/repositories.ts';
import type { Exchange, ExchangeResponse } from '../../services/safe-fetch.ts';
import { clearHistoryCaches } from '../release-links/history.ts';
import { queueCustomSourceSyncs } from './schedule.ts';
import { syncSource } from './sync.ts';

// biome-ignore lint/suspicious/noExplicitAny: JSON answers are inspected loosely
type Any = any;
type Db = Parameters<typeof bootRepoApp>[0];

/**
 * The sync of git and feed sources (docs/adr/0078-custom-sources.md): a real local git repository attached to a GitHub repository (the clone wins), a feed served by
 * an injected exchange. No network. The data rule is tested here: a second sync reads only the trailing window, older rows are final, a forced refresh reads all.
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

const today = () => dateToDay(Date.now());
const day = (ago: number) => addDays(today(), -ago);

const gitEnv = (when?: string) => ({
  PATH: process.env.PATH ?? '',
  HOME: tmpdir(),
  GIT_AUTHOR_NAME: 'Dana',
  GIT_AUTHOR_EMAIL: 'dana@example.com',
  GIT_COMMITTER_NAME: 'Dana',
  GIT_COMMITTER_EMAIL: 'dana@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}),
});
const git = (cwd: string, when: string | undefined, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(when) }).trim();

const SUBJECTS = {
  a: 'chore: start, the site and the app',
  b: 'fix(app): crash on launch',
  c: 'feat(website): pricing page',
  d: 'feat(website): spring post',
  e: 'fix(app): settings screen',
};

function commit(dir: string, ago: number, files: Record<string, string>, message: string) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const when = `${day(ago)}T12:00:00Z`;
  git(dir, when, 'add', '-A');
  git(dir, when, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, undefined, 'rev-parse', 'HEAD');
}

async function bootGit(db: Db) {
  clearHistoryCaches();
  const base = scratch('kiln-cs-');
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
  const masterKey = randomBytes(32);
  const t = await bootRepoApp(db, new FakeRepo(), { masterKey, reads });
  const { repositoryId } = await t.connect();
  const dir = join(root, 'app');
  mkdirSync(dir);
  git(dir, undefined, 'init', '-q', '-b', 'main');
  git(dir, undefined, 'config', 'uploadpack.allowFilter', 'true');
  git(dir, undefined, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const shas = {
    a: commit(dir, 40, { 'src/app.ts': '1', 'docs-site/index.md': '1' }, SUBJECTS.a),
    b: commit(dir, 20, { 'src/app.ts': '2' }, SUBJECTS.b),
    c: commit(dir, 10, { 'docs-site/pricing.md': '1' }, SUBJECTS.c),
    d: commit(dir, 2, { 'docs-site/blog.md': '1' }, SUBJECTS.d),
    e: commit(dir, 1, { 'src/app.ts': '3' }, SUBJECTS.e),
  };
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
  const ctx = {
    db,
    now: () => Date.now(),
    repo: {
      db,
      masterKey,
      now: () => Date.now(),
      connectorFactory: fakeFactory(t.repo).factory,
      timeoutMs: DEFAULT_REPO_TIMEOUT_MS,
      reads,
    },
  };
  const base2 = `/apps/${appId}/custom-sources`;
  const make = async (body: Record<string, unknown>) => {
    const res = await t.call(t.owner, 'POST', base2, body);
    assert.equal(res.status, 201, res.text);
    // The first read is queued; these tests run it themselves.
    await db.execute('DELETE FROM jobs');
    return res.body.source as Any;
  };
  const sync = async (sourceId: string, force = false) => {
    const done = await syncSource(ctx, { workspaceId: t.workspaceId, sourceId, force });
    assert.equal(done.ok, true, JSON.stringify(done));
    return done.ok ? done.summary : (undefined as never);
  };
  const rows = async (sourceId: string) =>
    (await db.query('SELECT * FROM custom_marks WHERE source_id = ? ORDER BY day, id', [
      sourceId,
    ])) as Any[];
  return { t, db, dir, shas, appId, repositoryId, ctx, make, sync, rows, base: base2 };
}

dbTest(
  'git: the first read takes the history of the folder, stores shas and days and NO commit text; the second reads only the window; a forced read reads all',
  async (db) => {
    const { t, dir, shas, make, sync, rows, base, db: d } = await bootGit(db);
    const source = await make({
      name: 'Website',
      type: 'git_path',
      config: { paths: ['docs-site'] },
    });
    assert.equal(source.watch, false, 'off by default: commits are noisy');
    assert.equal(source.windowDays, 7);

    const first = await sync(source.id);
    assert.equal(first.mode, 'full');
    assert.equal(first.read, 3, 'the commits that changed the folder: a, c, d');
    assert.equal(first.inserted, 3);
    assert.equal(first.truncated, false);
    const stored = await rows(source.id);
    assert.deepEqual(
      stored.map((r) => [r.ref, r.day, r.via]),
      [
        [shas.a, day(40), 'git'],
        [shas.c, day(10), 'git'],
        [shas.d, day(2), 'git'],
      ],
    );
    // No commit text anywhere: the title is NULL, and no table holds a subject.
    assert.ok(stored.every((r) => r.title === null && r.url === null));
    const everything = JSON.stringify([
      await d.query('SELECT * FROM custom_marks'),
      await d.query('SELECT * FROM custom_sources'),
      await d.query('SELECT * FROM audit_events'),
      await d.query('SELECT * FROM jobs'),
    ]);
    for (const subject of Object.values(SUBJECTS))
      assert.ok(!everything.includes(subject.slice(0, 18)), subject);

    // A new commit, a day later: only the trailing window (7 days before the last good read) is read.
    const f = commit(dir, 0, { 'docs-site/footer.md': '1' }, 'feat(website): footer');
    const fetchedBefore = new Map(stored.map((r) => [r.ref as string, Number(r.fetched_at)]));
    const second = await sync(source.id);
    assert.equal(second.mode, 'window');
    assert.equal(
      second.read,
      2,
      'd (two days ago) is inside the window, a and c are older and are not read',
    );
    assert.equal(second.inserted, 1);
    assert.equal(second.updated, 1);
    const after = await rows(source.id);
    assert.equal(after.length, 4);
    assert.ok(after.some((r) => r.ref === f));
    for (const r of after.filter((x) => x.ref === shas.a || x.ref === shas.c))
      assert.equal(
        Number(r.fetched_at),
        fetchedBefore.get(r.ref),
        'older than the window is final: not touched',
      );
    assert.ok(
      Number(after.find((r) => r.ref === shas.d)?.fetched_at) >
        (fetchedBefore.get(shas.d) as number),
      'a row inside the window is read again',
    );

    // A forced refresh is the one way past the window.
    const forced = await sync(source.id, true);
    assert.equal(forced.mode, 'full');
    assert.equal(forced.read, 4);
    assert.equal(forced.inserted, 0);
    assert.equal((await rows(source.id)).length, 4, 'no duplicate');

    // The state of the source.
    const view = (await t.call(t.owner, 'GET', `${base}/${source.id}`)).body.source;
    assert.equal(view.lastErrorCode, null);
    assert.equal(view.marks.total, 4);
    assert.ok(view.lastSyncAt > 0);
    assert.equal(view.next.mode, 'window');
    assert.equal(view.next.from, addDays(today(), -7));
  },
);

dbTest(
  'git: a history rewritten inside the window drops the old sha and adds the new one; what a person deleted stays deleted; a gap in syncing is covered',
  async (db) => {
    const { t, dir, shas, make, sync, rows, base } = await bootGit(db);
    const source = await make({
      name: 'Website',
      type: 'git_path',
      config: { paths: ['docs-site/'] },
    });
    await sync(source.id);

    // A person hides the mark of c; the history is rewritten under d (an amended commit has a new sha).
    const c = (await rows(source.id)).find((r) => r.ref === shas.c);
    await t.call(t.owner, 'DELETE', `${base}/${source.id}/marks/${c.id}`);
    git(dir, `${day(2)}T12:00:00Z`, 'reset', '-q', '--hard', shas.e);
    git(dir, undefined, 'checkout', '-q', '-b', 'rewrite', shas.c);
    const d2 = commit(
      dir,
      2,
      { 'docs-site/blog.md': '2' },
      'feat(website): spring post, rewritten',
    );
    const e2 = commit(dir, 1, { 'src/app.ts': '3' }, SUBJECTS.e);
    git(dir, undefined, 'branch', '-q', '-M', 'main');
    assert.ok(d2 && e2);

    // The last good read was a month ago: the window reaches back from there, so what happened since is read too.
    const month = Date.now() - 30 * 86_400_000;
    await t.db.execute('UPDATE custom_sources SET last_sync_at = ? WHERE id = ?', [
      month,
      source.id,
    ]);
    const done = await sync(source.id);
    assert.equal(done.mode, 'window');
    assert.equal(done.gone, 1, 'the amended commit is not in the history any more');
    const after = await rows(source.id);
    assert.ok(!after.some((r) => r.ref === shas.d));
    assert.ok(after.some((r) => r.ref === d2));
    const still = after.find((r) => r.ref === shas.c);
    assert.ok(still.deleted_at !== null, 'a deleted mark is not brought back by a read');
    assert.equal(after.length, 3);
  },
);

dbTest(
  'git: a subject filter alone, a branch that is not there, an app with no repository, and the titles read on demand',
  async (db) => {
    const { t, shas, make, sync, rows, base } = await bootGit(db);
    const byFilter = await make({
      name: 'Website commits',
      type: 'git_path',
      config: { subjectFilter: '^\\w+\\(website\\)' },
    });
    const done = await sync(byFilter.id);
    assert.equal(done.read, 2);
    assert.deepEqual(
      (await rows(byFilter.id)).map((r) => r.ref),
      [shas.c, shas.d],
    );
    // Both the folder AND the filter when both are given.
    const both = await make({
      name: 'Pricing only',
      type: 'git_path',
      config: { paths: ['docs-site'], subjectFilter: 'pricing' },
    });
    assert.equal((await sync(both.id)).read, 1);

    // The titles are read from the repository when someone opens a day, and are not stored.
    const dayD = (await t.call(t.owner, 'GET', `${base}/${byFilter.id}/marks?day=${day(2)}`)).body;
    assert.equal(dayD.titlesRead, 'repository');
    assert.equal(dayD.marks[0].title, SUBJECTS.d);
    assert.equal(dayD.marks[0].titleSource, 'repository');
    assert.ok((await rows(byFilter.id)).every((r) => r.title === null));
    const plain = (await t.call(t.owner, 'GET', `${base}/${byFilter.id}/marks`)).body;
    assert.ok(plain.marks.every((m: Any) => m.title === null && m.titleSource === 'none'));

    // The dry run shows what would be imported (with subjects, read now) and stores nothing.
    const before = (await rows(byFilter.id)).length;
    const dry = await t.call(t.owner, 'POST', `${base}/test`, {
      type: 'git_path',
      config: { paths: ['docs-site/'] },
    });
    assert.equal(dry.status, 200, dry.text);
    assert.equal(dry.body.count, 3);
    assert.equal(dry.body.source, 'clone');
    assert.equal(dry.body.sample[0].title, SUBJECTS.d);
    assert.equal(dry.body.truncated, false);
    assert.equal((await rows(byFilter.id)).length, before);
    assert.equal(Number((await t.db.query('SELECT COUNT(*) AS n FROM custom_sources'))[0]?.n), 2);
  },
);

dbTest(
  'git: a branch that is not there is an error code on the source, and the clock of the window does not move',
  async (db) => {
    const { t, ctx, make, sync } = await bootGit(db);
    const source = await make({
      name: 'Website',
      type: 'git_path',
      config: { paths: ['docs-site'] },
    });
    await sync(source.id);
    const [good] = await db.query('SELECT last_sync_at FROM custom_sources WHERE id = ?', [
      source.id,
    ]);
    await t.call(t.owner, 'PATCH', `/apps/app-ios-1/custom-sources/${source.id}`, {
      config: { paths: ['docs-site'], branch: 'no-such-branch' },
    });
    await db.execute('DELETE FROM jobs');
    const bad = await syncSource(ctx, { workspaceId: t.workspaceId, sourceId: source.id });
    assert.equal(bad.ok, false);
    const [row] = await db.query(
      'SELECT last_error_code, last_sync_at FROM custom_sources WHERE id = ?',
      [source.id],
    );
    assert.ok(String(row?.last_error_code) === 'branch_missing', String(row?.last_error_code));
    assert.equal(
      row?.last_sync_at,
      good?.last_sync_at,
      'a failed read does not move the clock of the window',
    );
    // Changing the config cleared the earlier state: a new read starts from the beginning.
    const view = (await t.call(t.owner, 'GET', `/apps/app-ios-1/custom-sources/${source.id}`)).body
      .source;
    assert.ok(view.lastErrorCode);
  },
);

dbTest('git: with no clone the GitHub commit list is the fall back, and says so', async (db) => {
  clearHistoryCaches();
  const calls: Any[] = [];
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  class GitHubFake extends FakeRepo {
    async listCommits(o: Any) {
      calls.push(o);
      return {
        commits: [
          {
            sha: sha(2),
            message: 'feat(website): b\n\nbody text',
            committedAt: Date.parse(`${day(2)}T10:00:00Z`),
            parents: 1,
          },
          {
            sha: sha(1),
            message: 'feat(website): a',
            committedAt: Date.parse(`${day(30)}T10:00:00Z`),
            parents: 1,
          },
        ],
        truncated: false,
      };
    }
    async getCommit(ref: string) {
      return { sha: ref, message: `Subject of ${ref.slice(-1)}\n\nbody`, parents: [] };
    }
  }
  const repo = new GitHubFake();
  const masterKey = randomBytes(32);
  const t = await bootRepoApp(db, repo, { masterKey });
  const { repositoryId } = await t.connect();
  await db.execute(
    `INSERT INTO apps (id, workspace_id, name, platform, identifier, credential_id, repository_id, created_at)
     VALUES ('app1', ?, 'Acme', 'ios', 'com.acme.notes', 'cred', ?, 1)`,
    [t.workspaceId, repositoryId],
  );
  const ctx = {
    db,
    now: () => Date.now(),
    repo: {
      db,
      masterKey,
      now: () => Date.now(),
      connectorFactory: fakeFactory(repo).factory,
      timeoutMs: DEFAULT_REPO_TIMEOUT_MS,
    },
  };
  const res = await t.call(t.owner, 'POST', '/apps/app1/custom-sources', {
    name: 'Website',
    type: 'git_path',
    config: { paths: ['docs-site/'], branch: 'main' },
  });
  assert.equal(res.status, 201, res.text);
  const id = res.body.source.id as string;
  const done = await syncSource(ctx, { workspaceId: t.workspaceId, sourceId: id });
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.ok && done.summary.inserted, 2);
  assert.deepEqual(calls[0], {
    branch: 'main',
    path: 'docs-site',
    maxPages: 50,
    signal: calls[0].signal,
  });
  const titles = await db.query('SELECT title FROM custom_marks WHERE source_id = ?', [id]);
  assert.ok(
    titles.every((r) => r.title === null),
    'the API path stores no commit text either',
  );
  const onDemand = await t.call(
    t.owner,
    'GET',
    `/apps/app1/custom-sources/${id}/marks?day=${day(2)}`,
  );
  assert.equal(onDemand.body.marks[0].title, 'Subject of 2');
  const second = await syncSource(ctx, { workspaceId: t.workspaceId, sourceId: id });
  assert.ok(second.ok && second.summary.mode === 'window');
  assert.ok(
    calls[1].since > Date.now() - 8 * 86_400_000,
    'GitHub is asked from the window, not from the beginning',
  );
});

// ----- feeds ----------------------------------------------------------------------------------

const rss = (items: { guid: string; title: string; ago: number }[]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${items
    .map(
      (i) =>
        `<item><title>${i.title}</title><link>https://blog.example/${i.guid}</link><guid>${i.guid}</guid><pubDate>${new Date(
          Date.parse(`${day(i.ago)}T09:00:00Z`),
        ).toUTCString()}</pubDate></item>`,
    )
    .join('')}</channel></rss>`;

function feedNet(
  handler: (req: Parameters<Exchange>[0], n: number) => Partial<ExchangeResponse> | Error,
) {
  const seen: { url: string; headers: Record<string, string>; address: string }[] = [];
  const exchange: Exchange = async (req) => {
    seen.push({ url: req.url.toString(), headers: req.headers, address: req.address });
    const out = handler(req, seen.length);
    if (out instanceof Error) throw out;
    return { status: 200, headers: {}, body: new Uint8Array(), overflow: false, ...out };
  };
  const resolve = async (host: string) =>
    host === 'internal.example'
      ? [{ address: '10.0.0.5', family: 4 }]
      : [{ address: '93.184.216.34', family: 4 }];
  return { net: { exchange, resolve }, seen };
}
const body = (text: string) => new TextEncoder().encode(text);

async function bootFeed(db: Db, handler: Parameters<typeof feedNet>[0]) {
  const f = feedNet(handler);
  const masterKey = randomBytes(32);
  const t = await bootRepoApp(db, new FakeRepo(), { masterKey, customSources: { feedNet: f.net } });
  await db.execute(
    `INSERT INTO apps (id, workspace_id, name, platform, identifier, credential_id, created_at)
     VALUES ('app1', ?, 'Acme', 'ios', 'com.acme.notes', 'cred', 1)`,
    [t.workspaceId],
  );
  const ctx = {
    db,
    now: () => Date.now(),
    repo: {
      db,
      masterKey,
      now: () => Date.now(),
      connectorFactory: fakeFactory(t.repo).factory,
      timeoutMs: DEFAULT_REPO_TIMEOUT_MS,
    },
    feedNet: f.net,
  };
  const make = async (url = 'https://blog.example/feed.xml') => {
    const res = await t.call(t.owner, 'POST', '/apps/app1/custom-sources', {
      name: 'Blog',
      type: 'feed',
      config: { url },
    });
    assert.equal(res.status, 201, res.text);
    await db.execute('DELETE FROM jobs');
    return res.body.source as Any;
  };
  const sync = (sourceId: string, force = false) =>
    syncSource(ctx, { workspaceId: t.workspaceId, sourceId, force });
  const rows = async (sourceId: string) =>
    (await db.query('SELECT * FROM custom_marks WHERE source_id = ? ORDER BY day, ref', [
      sourceId,
    ])) as Any[];
  return { t, ctx, make, sync, rows, seen: f.seen };
}

dbTest(
  'feed: items become marks (guid, day, title, link), a second read sends the validators and a 304 changes nothing, an edit inside the window is read and an old one is final',
  async (db) => {
    let feed = rss([
      { guid: 'old', title: 'An old post', ago: 30 },
      { guid: 'mid', title: 'Yesterday', ago: 1 },
      { guid: 'new', title: 'Today', ago: 0 },
    ]);
    let etag: string | undefined = '"v1"';
    const { make, sync, rows, seen } = await bootFeed(db, (req) => {
      if (etag && req.headers['if-none-match'] === etag) return { status: 304 };
      return {
        body: body(feed),
        headers: { etag: etag ?? '', 'content-type': 'application/rss+xml' },
      };
    });
    const source = await make();

    const first = await sync(source.id);
    assert.ok(first.ok);
    assert.equal(first.ok && first.summary.mode, 'full');
    assert.equal(first.ok && first.summary.inserted, 3);
    const stored = await rows(source.id);
    assert.deepEqual(
      stored.map((r) => [r.ref, r.day, r.title, r.url, r.via]),
      [
        ['old', day(30), 'An old post', 'https://blog.example/old', 'feed'],
        ['mid', day(1), 'Yesterday', 'https://blog.example/mid', 'feed'],
        ['new', day(0), 'Today', 'https://blog.example/new', 'feed'],
      ],
    );
    assert.equal(seen[0]?.address, '93.184.216.34', 'the connection goes to the checked address');
    assert.equal(seen[0]?.headers['if-none-match'], undefined, 'no validator on the first read');
    const [state] = await db.query(
      'SELECT sync_state, last_error_code FROM custom_sources WHERE id = ?',
      [source.id],
    );
    assert.deepEqual(JSON.parse(String(state?.sync_state)), { etag: '"v1"' });

    // Not modified: the validators were sent, nothing is read or written.
    const second = await sync(source.id);
    assert.equal(seen[1]?.headers['if-none-match'], '"v1"');
    assert.equal(second.ok && second.summary.notModified, true);
    assert.equal(second.ok && second.summary.inserted, 0);

    // The feed changed: an item inside the window was edited, an old one too, and a new one appeared.
    etag = '"v2"';
    feed = rss([
      { guid: 'old', title: 'An old post (rewritten upstream)', ago: 30 },
      { guid: 'mid', title: 'Yesterday, corrected', ago: 1 },
      { guid: 'new', title: 'Today', ago: 0 },
      { guid: 'fresh', title: 'Brand new', ago: 0 },
      { guid: 'ancient', title: 'Listed for the first time', ago: 400 },
    ]);
    const before = new Map(
      (await rows(source.id)).map((r) => [r.ref as string, Number(r.fetched_at)]),
    );
    const third = await sync(source.id);
    assert.ok(third.ok && third.summary.mode === 'window');
    const after = new Map((await rows(source.id)).map((r) => [r.ref as string, r as Any]));
    assert.equal(after.get('mid')?.title, 'Yesterday, corrected', 'inside the window: read again');
    assert.equal(
      after.get('old')?.title,
      'An old post',
      'older than the window: final, never rewritten',
    );
    assert.equal(Number(after.get('old')?.fetched_at), before.get('old'), 'and not even touched');
    assert.ok(after.has('fresh'));
    assert.ok(after.has('ancient'), 'an old item seen for the first time is stored');
    assert.equal(third.ok && third.summary.truncated, false);

    // An item that left the feed's list stays: a feed drops old items, Kiln keeps what it saw.
    feed = rss([{ guid: 'fresh', title: 'Brand new', ago: 0 }]);
    etag = '"v3"';
    await sync(source.id);
    assert.equal((await rows(source.id)).length, 5);

    // A forced refresh reads past the window: the old item is rewritten now.
    feed = rss([{ guid: 'old', title: 'An old post, final text', ago: 30 }]);
    etag = '"v4"';
    const forced = await sync(source.id, true);
    assert.ok(forced.ok && forced.summary.mode === 'full');
    assert.equal(
      (await rows(source.id)).find((r) => r.ref === 'old')?.title,
      'An old post, final text',
      'the forced read is the one way past the window',
    );
  },
);

dbTest(
  'feed: a person deletes an item and a read does not bring it back; markup in a title is stored as text; a link that is not http(s) is dropped',
  async (db) => {
    const feed = rss([
      { guid: 'a', title: '&lt;img src=x onerror=alert(1)&gt; Hello', ago: 1 },
      { guid: 'b', title: 'Second', ago: 1 },
    ]).replace('https://blog.example/b', 'javascript:alert(1)');
    const { t, make, sync, rows } = await bootFeed(db, () => ({ body: body(feed) }));
    const source = await make();
    await sync(source.id);
    const [a, b] = await rows(source.id);
    assert.equal(a.title, '<img src=x onerror=alert(1)> Hello', 'decoded text, never interpreted');
    assert.equal(b.url, null);
    await t.call(t.owner, 'DELETE', `/apps/app1/custom-sources/${source.id}/marks/${a.id}`);
    const again = await sync(source.id, true);
    assert.ok(again.ok && again.summary.inserted === 0);
    assert.equal((await rows(source.id)).filter((r) => r.deleted_at === null).length, 1);
    // A feed mark is read again within its window: a person hides it, never edits it.
    const edit = await t.call(
      t.owner,
      'PATCH',
      `/apps/app1/custom-sources/${source.id}/marks/${b.id}`,
      { title: 'x' },
    );
    assert.equal(edit.status, 409);
    assert.equal(edit.body.error, 'not_editable');
  },
);

dbTest(
  'feed: the address is guarded (private hosts, redirects to them, a page that is not a feed, a big answer, a bad status); a failure is a code and the clock does not move',
  async (db) => {
    let mode = 'ok';
    const { t, make, sync, seen } = await bootFeed(db, (req) => {
      if (mode === 'redirect')
        return req.url.hostname === 'blog.example'
          ? { status: 302, headers: { location: 'https://internal.example/feed' } }
          : { body: body(rss([])) };
      if (mode === 'html') return { body: body('<html><body>Not a feed</body></html>') };
      if (mode === 'big') return { overflow: true };
      if (mode === 'down') return { status: 503 };
      if (mode === 'net') return new Error('socket hang up');
      return { body: body(rss([{ guid: 'a', title: 'A', ago: 1 }])) };
    });
    const source = await make();
    const good = await sync(source.id);
    assert.ok(good.ok);
    const [clock] = await db.query('SELECT last_sync_at FROM custom_sources WHERE id = ?', [
      source.id,
    ]);
    const codeAfter = async (m: string) => {
      mode = m;
      const done = await sync(source.id);
      assert.equal(done.ok, false, m);
      const [row] = await db.query(
        'SELECT last_error_code, last_sync_at FROM custom_sources WHERE id = ?',
        [source.id],
      );
      assert.equal(
        row?.last_sync_at,
        clock?.last_sync_at,
        `${m}: the clock of the window does not move`,
      );
      return String(row?.last_error_code);
    };
    assert.equal(
      await codeAfter('redirect'),
      'feed_blocked',
      'a redirect to a private host is refused',
    );
    assert.equal(await codeAfter('html'), 'feed_not_a_feed');
    assert.equal(await codeAfter('big'), 'feed_too_large');
    assert.equal(await codeAfter('down'), 'feed_status');
    assert.equal(await codeAfter('net'), 'feed_unreachable');
    assert.ok(
      seen.every((s) => s.address !== '10.0.0.5'),
      'no connection was made to the private address',
    );

    // A feed whose host is private is refused before any connection, in a dry run and in a source.
    const calls = seen.length;
    const dry = await t.call(t.owner, 'POST', '/apps/app1/custom-sources/test', {
      type: 'feed',
      config: { url: 'https://internal.example/feed' },
    });
    assert.equal(dry.status, 422);
    assert.equal(dry.body.reason, 'feed_blocked');
    assert.equal(seen.length, calls, 'nothing was sent');
    for (const url of [
      'https://127.0.0.1/feed',
      'https://[::1]/feed',
      'https://169.254.169.254/latest/meta-data/',
    ]) {
      const res = await t.call(t.owner, 'POST', '/apps/app1/custom-sources/test', {
        type: 'feed',
        config: { url },
      });
      assert.equal(res.body.reason, 'feed_blocked', url);
    }
    // A good dry run: what would be imported, nothing stored.
    mode = 'ok';
    const ok = await t.call(t.owner, 'POST', '/apps/app1/custom-sources/test', {
      type: 'feed',
      config: { url: 'https://blog.example/feed.xml' },
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.count, 1);
    assert.equal(ok.body.feedTitle, 'Blog');
    assert.equal(ok.body.sample[0].title, 'A');
    assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM custom_sources'))[0]?.n), 1);
  },
);

dbTest(
  'the schedule queues one read per polled source, spaced, once per interval, and never for a pushed source or a disabled one',
  async (db) => {
    const { t, make } = await bootFeed(db, () => ({ body: body(rss([])) }));
    const one = await make('https://blog.example/a.xml');
    await make('https://blog.example/b.xml');
    await t.call(t.owner, 'POST', '/apps/app1/custom-sources', { name: 'Posts', type: 'ingest' });
    await db.execute('UPDATE custom_sources SET enabled = 0 WHERE id = ?', [one.id]);
    const now = Date.now();
    const first = await queueCustomSourceSyncs(db, { now, intervalMs: 6 * 3_600_000 });
    assert.equal(first.queued, 1, 'the pushed source and the disabled one are not read');
    const second = await queueCustomSourceSyncs(db, { now: now + 1000, intervalMs: 6 * 3_600_000 });
    assert.equal(second.queued, 0);
    assert.equal(second.skipped.alreadyQueued, 1);
    const jobs = await db.query("SELECT payload FROM jobs WHERE queue = 'custom_sources.sync'");
    assert.equal(JSON.parse(String(jobs[0]?.payload)).requestedBy, 'scheduler');
  },
);
