import assert from 'node:assert/strict';
import {
  type CiArtifact,
  type CiArtifactDownload,
  type CiArtifactList,
  GithubError,
  StoreError,
  StoreRateLimitError,
  type TestFlightGroup,
} from '@kiln/connectors';
import { dbTest } from '@kiln/db/testing';
import { Hono } from 'hono';
import { createTestLimiter } from '../../services/credential-tests.ts';
import { bootCi, FakeCi, run } from '../ci/test-helpers.ts';
import { ASC_SECRET } from '../reviews/test-helpers.ts';
import { publicBuildsRoutes } from './routes.ts';
import {
  artifactOwner,
  clearBuildCaches,
  createBuildsContext,
  guessArtifact,
  readDownloadLink,
  safeFilename,
  signDownloadLink,
  TESTFLIGHT_LIFETIME_MS,
} from './service.ts';

// Everything runs against a fake GitHub and a fake artifact storage: no live call is ever made.

class FakeBuildsCi extends FakeCi {
  artifacts: CiArtifact[] = [];
  /** What the storage sends for an artifact id; a missing entry is `missing`. */
  storage = new Map<string, CiArtifactDownload>();
  artifactEtags = false;
  listError: unknown[] = [];
  async listArtifacts(options: { etag?: string | undefined } = {}): Promise<CiArtifactList> {
    this.calls.push({ name: 'listArtifacts', args: [options.etag] });
    const error = this.listError.shift();
    if (error) throw error;
    const etag = `W/"${this.artifacts.length}"`;
    if (this.artifactEtags && options.etag === etag)
      return { artifacts: [], truncated: false, notModified: true, etag };
    return {
      artifacts: this.artifacts,
      truncated: false,
      notModified: false,
      ...(this.artifactEtags ? { etag } : {}),
    };
  }
  async openArtifactDownload(id: string): Promise<CiArtifactDownload> {
    this.calls.push({ name: 'openArtifactDownload', args: [id] });
    return this.storage.get(id) ?? { status: 'missing' };
  }
}

const T0 = 1_900_000_000_000;
const DAY = 24 * 60 * 60_000;
const art = (id: string, name: string, extra: Partial<CiArtifact> = {}): CiArtifact => ({
  id,
  name,
  sizeInBytes: 1000,
  expired: false,
  createdAt: T0 - Number(id),
  expiresAt: T0 + 30 * DAY,
  runId: '101',
  headBranch: 'main',
  headSha: '1'.repeat(40),
  digest: null,
  ...extra,
});
const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
      c.close();
    },
  });

async function boot(db: Parameters<typeof bootCi>[0], settings: Record<string, unknown> = {}) {
  clearBuildCaches();
  const fake = new FakeBuildsCi();
  const t = await bootCi(
    db,
    {},
    {
      connectorFactory: () => fake,
      builds: { downloadEnabled: true, allowHttpRedirects: true, ...settings },
    },
  );
  fake.runs = [run('101', { name: 'iOS release' }), run('102', { name: 'Android release' })];
  await t.call(t.owner, 'GET', `${t.base}/workflows/runs?refresh=true`);
  const appId = await t.seedApp('ios', [{ version: '2.4.0', build: '240' }]);
  return {
    ...t,
    fake,
    appId,
    list: (cookie = t.owner, id = appId) => t.call(cookie, 'GET', `/apps/${id}/builds/artifacts`),
  };
}

dbTest(
  'guessArtifact: extension first, then words in the name, then the platform of the app; reports are not builds',
  async () => {
    const g = (n: string, p: 'ios' | 'android' | 'macos' = 'ios') => guessArtifact(n, p);
    assert.deepEqual(g('App.ipa'), { kind: 'ipa', platform: 'ios' });
    assert.deepEqual(g('app-release.apk'), { kind: 'apk', platform: 'android' });
    assert.deepEqual(g('app-release.aab'), { kind: 'aab', platform: 'android' });
    assert.deepEqual(g('MyApp.app.zip'), { kind: 'app', platform: 'macos' });
    assert.deepEqual(g('MyApp.dmg'), { kind: 'dmg', platform: 'macos' });
    assert.deepEqual(g('installer.pkg'), { kind: 'pkg', platform: 'macos' });
    assert.deepEqual(g('ios-build'), { kind: 'zip', platform: 'ios' });
    assert.deepEqual(g('android-release', 'ios'), { kind: 'zip', platform: 'android' });
    assert.deepEqual(g('release-bundle', 'android'), { kind: 'zip', platform: 'android' });
    assert.deepEqual(g('ios-ipa'), { kind: 'ipa', platform: 'ios' });
    assert.deepEqual(g('test-report'), { kind: 'other', platform: null });
    assert.deepEqual(g('coverage'), { kind: 'other', platform: null });
    assert.deepEqual(g('dSYMs'), { kind: 'other', platform: null });
  },
);

dbTest('safeFilename: no path, no quotes, no control characters, always .zip', async () => {
  assert.equal(safeFilename('ios build #12 (main)'), 'ios_build_12_main.zip');
  assert.equal(safeFilename('../../etc/passwd'), 'etc_passwd.zip');
  assert.equal(safeFilename('a"b\r\nSet-Cookie: x=1'), 'a_b_Set-Cookie_x_1.zip');
  assert.equal(safeFilename('...'), 'build.zip');
  assert.equal(safeFilename('x'.repeat(300)).length, 104);
  assert.equal(safeFilename('Ünïcode-App.zip'), 'Unicode-App.zip');
});

dbTest(
  "list: artifacts of this app's runs, newest first, with run, kind, size, expiry and the store builds",
  async (db) => {
    const t = await boot(db);
    t.fake.artifacts = [
      art('1', 'ios-build'),
      art('2', 'test-report'),
      art('3', 'old.ipa', { expired: true, expiresAt: T0 - DAY }),
      art('4', 'other-run.ipa', { runId: '999' }),
      art('5', 'a.apk', { runId: '102', sizeInBytes: 5 * 1024 * 1024 }),
    ];
    await db.execute(
      `INSERT INTO app_builds (app_id, platform, build_number, workspace_id, store_id, version, processing_state, raw_state, expired, uploaded_at, first_seen_at, last_seen_at)
     VALUES (?, 'ios', '240', ?, 'b1', '2.4.0', 'processed', 'VALID', 0, ?, 1, 1), (?, 'ios', '239', ?, 'b0', '2.3.0', 'processed', 'VALID', 1, ?, 1, 1)`,
      [t.appId, t.workspaceId, T0, t.appId, t.workspaceId, T0 - 100 * DAY],
    );
    const res = await t.list();
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.artifacts.map((a: { id: string }) => a.id),
      ['1', '2', '3'],
    );
    assert.equal(
      res.body.hiddenArtifacts,
      2,
      'an artifact of a run that is not stored here, or of another platform, is not shown',
    );
    const [first] = res.body.artifacts;
    assert.equal(first.kind, 'zip');
    assert.equal(first.platform, 'ios');
    assert.equal(first.guessed, true);
    assert.equal(first.run.id, '101');
    assert.equal(first.run.shortSha, '1111111');
    assert.equal(first.run.branch, 'main');
    assert.equal(first.downloadable, true);
    const old = res.body.artifacts.find((a: { id: string }) => a.id === '3');
    assert.deepEqual([old.expired, old.downloadable], [true, false]);
    assert.equal(res.body.artifacts.find((a: { id: string }) => a.id === '2').kind, 'other');
    assert.equal(res.body.downloadEnabled, true);
    assert.equal(res.body.canDownload, true);
    assert.equal(JSON.stringify(res.body).includes('archive_download_url'), false);
    const [b240, b239] = res.body.store;
    assert.deepEqual(
      [b240.buildNumber, b240.channel, b240.state, b240.expiresAtEstimated, b240.expiresAt],
      ['240', 'testflight', 'processed', true, T0 + TESTFLIGHT_LIFETIME_MS],
    );
    assert.deepEqual(
      [b239.expired, b239.expiresAt],
      [true, null],
      'an expired build has no estimate',
    );
  },
);

dbTest(
  'artifactOwner: the one app whose name, package or prefix the artifact name contains; the longest match wins; otherwise unknown',
  async () => {
    const notes = { id: 'n', name: 'Demo Notes', identifier: 'com.demo.notes' };
    const weather = { id: 'w', name: 'Demo Weather', identifier: 'com.demo.weather' };
    assert.equal(artifactOwner('demo-weather-2.8.1-278.aab', [notes, weather]), 'w');
    assert.equal(artifactOwner('Demo-Notes-1.0.0.apk', [notes, weather]), 'n');
    assert.equal(artifactOwner('com.demo.weather-release', [notes, weather]), 'w');
    assert.equal(artifactOwner('android-release', [notes, weather]), null);
    const twins = [
      { id: 'a', name: 'Alpha', identifier: 'x.alpha' },
      { id: 'b', name: 'Bravo', identifier: 'x.bravo' },
    ];
    assert.equal(
      artifactOwner('alpha-bravo-1.0.aab', twins),
      null,
      'two matches of the same length are not guessed between',
    );
    const pro = { id: 'p', name: 'Notes Pro', identifier: 'com.demo.notespro' };
    assert.equal(
      artifactOwner('notespro-1.0.aab', [
        { ...notes, name: 'Notes', identifier: 'com.demo.n1' },
        pro,
      ]),
      'p',
    );
    assert.equal(
      artifactOwner('x-ray.aab', [{ id: 'x', name: 'X', identifier: 'a.b' }]),
      null,
      'keys under three characters are ignored',
    );
    assert.equal(
      artifactOwner('tag-two-build', [
        { id: 't', name: 'One', identifier: 'a.one', prefix: 'tag-two' },
      ]),
      't',
    );
  },
);

dbTest(
  'list: an artifact of a multi-app run shows for the app it belongs to; when the name does not say, under each app with the apps named',
  async (db) => {
    const t = await boot(db);
    await db.execute(
      "UPDATE apps SET name = 'Demo Notes', identifier = 'com.demo.notes' WHERE id = ?",
      [t.appId],
    );
    const other = await t.seedApp('ios', [], { identifier: 'com.demo.weather' });
    await db.execute("UPDATE apps SET name = 'Demo Weather' WHERE id = ?", [other]);
    const [wr] = await db.query("SELECT id FROM workflow_runs WHERE run_id = '101'");
    for (const id of [t.appId, other])
      await db.execute(
        'INSERT INTO ci_run_apps (run_ref, app_id, workspace_id, created_at) VALUES (?, ?, ?, ?)',
        [String(wr?.id), id, t.workspaceId, 1],
      );
    t.fake.artifacts = [
      art('1', 'demo-notes-ios-build'),
      art('2', 'demo-weather-ios-build'),
      art('3', 'ios-build'),
    ];
    const mine = await t.list();
    assert.deepEqual(
      mine.body.artifacts.map((a: { id: string }) => a.id),
      ['1', '3'],
    );
    assert.equal(mine.body.artifacts[0].sharedWith, null);
    assert.deepEqual(mine.body.artifacts[1].sharedWith, ['Demo Notes', 'Demo Weather']);
    assert.equal(mine.body.hiddenArtifacts, 1);
    const theirs = await t.list(t.owner, other);
    assert.deepEqual(
      theirs.body.artifacts.map((a: { id: string }) => a.id),
      ['2', '3'],
    );
  },
);

dbTest(
  'list: cached 30 seconds and shared; an ETag keeps the stored copy; a repeat call asks GitHub once',
  async (db) => {
    const t = await boot(db);
    t.fake.artifactEtags = true;
    t.fake.artifacts = [art('1', 'ios-build')];
    await Promise.all([t.list(), t.list(), t.list()]);
    const again = await t.list();
    assert.equal(again.body.cached, true);
    assert.equal(t.fake.count('listArtifacts'), 1);
  },
);

dbTest(
  'list: GitHub refusing is a quiet problem (200), with the permission to fix and no GitHub text, and is not retried at once',
  async (db) => {
    const t = await boot(db);
    t.fake.listError = [
      new GithubError(
        'forbidden',
        'GitHub refused GET /x: Resource not accessible (needs: actions=read) ghp_SECRETSECRETSECRET1234567890',
        403,
      ),
    ];
    const res = await t.list();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.problem, { reason: 'no_access', needs: 'actions: read' });
    assert.deepEqual(res.body.artifacts, []);
    assert.equal(res.text.includes('Resource not accessible'), false);
    await t.list();
    assert.equal(
      t.fake.count('listArtifacts'),
      1,
      'a refused repository is left alone for a minute',
    );
  },
);

dbTest(
  'list: an app without a repository says so; rights: viewers cannot list, members can; another workspace is 404',
  async (db) => {
    const t = await boot(db);
    const bare = await t.seedApp(
      'android',
      [{ version: '1.0', build: '5', track: 'internal', codes: ['5'] }],
      { repositoryId: null },
    );
    await db.execute(
      "INSERT INTO app_builds (app_id, platform, build_number, workspace_id, version, processing_state, first_seen_at, last_seen_at) VALUES (?, 'android', '5', ?, '1.0', 'processed', 1, 1)",
      [bare, t.workspaceId],
    );
    const res = await t.list(t.owner, bare);
    assert.equal(res.body.problem.reason, 'no_repository');
    assert.equal(res.body.store[0].channel, 'play');
    assert.deepEqual(res.body.store[0].tracks, ['internal']);
    assert.equal(
      res.body.store[0].optInUrl,
      null,
      'the Publisher API does not give the internal opt-in link',
    );
    assert.equal((await t.list(await t.addMember('viewer'))).status, 403);
    assert.equal((await t.list(await t.addMember('member'))).status, 200);
    assert.equal((await t.list(t.owner, 'nope')).status, 404);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('other', 'Other', 0)");
    const outsider = await t.addMember('owner', 'other');
    assert.equal((await t.list(outsider)).status, 404);
  },
);

dbTest(
  'list: Play version codes on a closed track carry the opt-in address of the package',
  async (db) => {
    const t = await boot(db);
    const id = await t.seedApp(
      'android',
      [
        { version: '1.0', build: '7', track: 'beta', codes: ['7'] },
        { version: '1.0', build: '7', track: 'internal', codes: ['7'] },
      ],
      { repositoryId: null },
    );
    await db.execute(
      "INSERT INTO app_builds (app_id, platform, build_number, workspace_id, version, processing_state, first_seen_at, last_seen_at) VALUES (?, 'android', '7', ?, '1.0', 'processed', 1, 1)",
      [id, t.workspaceId],
    );
    const res = await t.list(t.owner, id);
    assert.deepEqual(res.body.store[0].tracks, ['beta', 'internal']);
    assert.equal(
      res.body.store[0].optInUrl,
      'https://play.google.com/apps/testing/com.acme.android',
    );
  },
);

dbTest(
  'download: flag off answers 409 and never reaches GitHub; the list still works and says downloads are off',
  async (db) => {
    const t = await boot(db, { downloadEnabled: false });
    t.fake.artifacts = [art('1', 'ios-build')];
    t.fake.storage.set('1', { status: 'ok', body: stream(['x']), contentLength: 1 });
    const listed = await t.list();
    assert.equal(listed.body.downloadEnabled, false);
    const res = await t.app.request(
      `/api/workspaces/${t.workspaceId}/apps/${t.appId}/builds/artifacts/1/download`,
      { headers: { cookie: t.owner } },
    );
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error: string }).error, 'builds_download_disabled');
    assert.equal(t.fake.count('openArtifactDownload'), 0);
    const link = await t.call(t.owner, 'POST', `/apps/${t.appId}/builds/artifacts/1/link`, {});
    assert.equal(link.status, 409);
  },
);

const dl = (t: Awaited<ReturnType<typeof boot>>, id: string, cookie = t.owner) =>
  t.app.request(
    `/api/workspaces/${t.workspaceId}/apps/${t.appId}/builds/artifacts/${id}/download`,
    { headers: { cookie } },
  );

dbTest(
  'download: streams the zip with safe headers, an audit row of ids only, and roles (viewer 403)',
  async (db) => {
    const t = await boot(db);
    t.fake.artifacts = [art('1', 'ios "build" #12\r\nX: y', { sizeInBytes: 9 })];
    t.fake.storage.set('1', {
      status: 'ok',
      body: stream(['PK', '\u0003\u0004data']),
      contentLength: 9,
    });
    assert.equal((await dl(t, '1', await t.addMember('viewer'))).status, 403);
    const res = await dl(t, '1', await t.addMember('member'));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.equal(
      res.headers.get('content-disposition'),
      'attachment; filename="ios_build_12_X_y.zip"',
    );
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await res.text(), 'PK\u0003\u0004data');
    const audit = (await t.auditActions()).filter((a) => a.action === 'build.download');
    assert.equal(audit.length, 1);
    assert.match(audit[0]?.detail ?? '', /"artifactId":"1"/);
    assert.equal((audit[0]?.detail ?? '').includes('ios'), false, 'ids and a size, no name');
  },
);

dbTest(
  "download: expired (410), too large before and while streaming, unknown or another app's (404), bad id (400)",
  async (db) => {
    const t = await boot(db, { maxDownloadBytes: 10 });
    t.fake.artifacts = [
      art('1', 'a', { expired: true }),
      art('2', 'b', { sizeInBytes: 11 }),
      art('3', 'c', { sizeInBytes: 5 }),
      art('4', 'd', { runId: '999' }),
      art('5', 'e', { sizeInBytes: 5, expiresAt: T0 }),
    ];
    t.fake.storage.set('2', { status: 'ok', body: stream(['x']), contentLength: 1 });
    t.fake.storage.set('3', {
      status: 'ok',
      body: stream(['123456', '789012']),
      contentLength: null,
    });
    assert.equal((await dl(t, '1')).status, 410);
    const big = await dl(t, '2');
    assert.equal(big.status, 413);
    assert.equal(((await big.json()) as { error: string }).error, 'artifact_too_large');
    assert.equal(t.fake.count('openArtifactDownload'), 0, 'refused before asking the storage');
    await assert.rejects(async () => (await dl(t, '3')).text(), /larger than the download limit/);
    assert.equal((await dl(t, '4')).status, 404);
    assert.equal((await dl(t, '777')).status, 404);
    assert.equal((await dl(t, 'x1')).status, 400);
    t.fake.storage.set('3', { status: 'gone' });
    assert.equal((await dl(t, '3')).status, 410, 'the storage says it is gone');
  },
);

dbTest(
  'download: a declared length over the limit is refused; the storage address is never in an answer; limits per workspace',
  async (db) => {
    const t = await boot(db, {
      maxDownloadBytes: 10,
      downloadLimiter: createTestLimiter({ limit: 2, now: () => 1 }),
    });
    t.fake.artifacts = [art('1', 'a', { sizeInBytes: 5 })];
    t.fake.storage.set('1', { status: 'ok', body: stream(['x']), contentLength: 50 });
    assert.equal((await dl(t, '1')).status, 413);
    t.fake.storage.set('1', { status: 'ok', body: stream(['xy']), contentLength: 2 });
    assert.equal(await (await dl(t, '1')).text(), 'xy');
    const limited = await dl(t, '1');
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  },
);

dbTest(
  "link: a signed, single use link that works without a session, expires, and is checked against the person's right",
  async (db) => {
    const clock = { now: Date.now() };
    void clock;
    const t = await boot(db);
    t.fake.artifacts = [art('1', 'ios-build', { sizeInBytes: 4 })];
    t.fake.storage.set('1', { status: 'ok', body: stream(['ZIP!']), contentLength: 4 });
    assert.equal(
      (
        await t.call(
          await t.addMember('viewer'),
          'POST',
          `/apps/${t.appId}/builds/artifacts/1/link`,
          {},
        )
      ).status,
      403,
    );
    const made = await t.call(t.owner, 'POST', `/apps/${t.appId}/builds/artifacts/1/link`, {});
    assert.equal(made.status, 200);
    assert.match(made.body.path, /^\/api\/builds\/dl\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.equal(made.text.includes('github'), false, 'never a GitHub address');
    assert.equal(Math.round((made.body.expiresAt - Date.now()) / 60_000), 10);
    // The phone is not signed in: no cookie.
    const first = await t.app.request(made.body.path);
    assert.equal(first.status, 200);
    assert.equal(await first.text(), 'ZIP!');
    const second = await t.app.request(made.body.path);
    assert.equal(second.status, 410);
    assert.equal(((await second.json()) as { error: string }).error, 'link_used');
    assert.equal(t.fake.count('openArtifactDownload'), 1);
    const audit = (await t.auditActions()).filter((a) => a.action.startsWith('build.'));
    assert.deepEqual(
      audit.map((a) => a.action),
      ['build.link_created', 'build.download'],
    );
    assert.match(audit[1]?.detail ?? '', /"via":"link"/);
  },
);

dbTest(
  'link: a tampered or foreign token is 404, a failed open does not burn the link, a removed member loses it',
  async (db) => {
    const t = await boot(db);
    t.fake.artifacts = [art('1', 'ios-build', { sizeInBytes: 4 })];
    const made = await t.call(t.owner, 'POST', `/apps/${t.appId}/builds/artifacts/1/link`, {});
    const [body, mac] = made.body.path.split('/').pop().split('.');
    assert.ok(made.body.path.length < 80, 'short enough for a small QR code');
    const flipped = `${body.slice(0, 5)}${body[5] === 'A' ? 'B' : 'A'}${body.slice(6)}`;
    for (const bad of [
      `${flipped}.${mac}`,
      `${body}.AAAA`,
      'nonsense',
      `${body}.${mac}.extra`,
      `.${mac}`,
    ]) {
      assert.equal((await t.app.request(`/api/builds/dl/${bad}`)).status, 404, bad);
    }
    // The storage has nothing yet: the link is not spent, and works once the artifact can be opened.
    assert.equal((await t.app.request(made.body.path)).status, 404);
    t.fake.storage.set('1', { status: 'ok', body: stream(['ZIP!']), contentLength: 4 });
    assert.equal((await t.app.request(made.body.path)).status, 200);

    const again = await t.call(t.owner, 'POST', `/apps/${t.appId}/builds/artifacts/1/link`, {});
    t.fake.storage.set('1', { status: 'ok', body: stream(['ZIP!']), contentLength: 4 });
    await db.execute('DELETE FROM workspace_members WHERE workspace_id = ?', [t.workspaceId]);
    assert.equal(
      (await t.app.request(again.body.path)).status,
      404,
      'the person who made it is no longer a member',
    );
  },
);

dbTest(
  'link: expires after the time to live, even with a valid signature; a context with the switch off refuses a link made while it was on',
  async (db) => {
    const t = await boot(db);
    const clock = { now: T0 };
    const on = createBuildsContext(t.context(clock), {
      downloadEnabled: true,
      linkTtlMs: 10 * 60_000,
    });
    const input = { workspaceId: t.workspaceId, appId: t.appId, artifactId: '1', userId: 'u' };
    const { token, expiresAt } = signDownloadLink(on, input);
    assert.equal(expiresAt, T0 + 10 * 60_000);
    assert.equal(readDownloadLink(on, token).ok, true);
    clock.now = T0 + 10 * 60_000 - 1;
    assert.equal(readDownloadLink(on, token).ok, true);
    clock.now = T0 + 10 * 60_000;
    assert.deepEqual(readDownloadLink(on, token), { ok: false, reason: 'expired' });
    // Another server key does not verify the token, nor does a server that never made it (a restart forgets links).
    const other = createBuildsContext(
      { ...t.context(clock), masterKey: Buffer.alloc(32, 7) },
      { downloadEnabled: true },
    );
    clock.now = T0;
    assert.deepEqual(readDownloadLink(other, token), { ok: false, reason: 'invalid' });
    assert.deepEqual(
      readDownloadLink(createBuildsContext(t.context(clock), { downloadEnabled: true }), token),
      { ok: false, reason: 'invalid' },
    );
    const off = new Hono().route(
      '/api/builds',
      publicBuildsRoutes(createBuildsContext(t.context(clock), { downloadEnabled: false })),
    );
    assert.equal((await off.request(`/api/builds/dl/${token}`)).status, 409);
  },
);

// ---------------------------------------------------------------------------------------------
// TestFlight public links: a READ of the external beta groups. The fake has no method that could write.

const grp = (id: string, extra: Partial<TestFlightGroup> = {}): TestFlightGroup => ({
  id,
  name: `Group ${id}`,
  publicLink: `https://testflight.apple.com/join/${id}`,
  publicLinkEnabled: true,
  publicLinkLimit: null,
  allBuilds: false,
  buildNumbers: [],
  ...extra,
});

async function bootFlight(
  db: Parameters<typeof bootCi>[0],
  read: () => Promise<TestFlightGroup[]>,
) {
  const calls: string[] = [];
  const factory = (input: { kind: string; secret: string }) => {
    calls.push(input.kind);
    return {
      listTestFlightGroups: async (id: string) => {
        calls.push(`groups:${id}`);
        return read();
      },
    };
  };
  const t = await boot(db, { storeConnectorFactory: factory as never });
  const credential = await t.addCredential('app_store_connect', ASC_SECRET);
  await db.execute('UPDATE apps SET credential_id = ?, store_app_id = ? WHERE id = ?', [
    credential,
    '6446998023',
    t.appId,
  ]);
  await db.execute(
    `INSERT INTO app_builds (app_id, platform, build_number, workspace_id, store_id, version, processing_state, raw_state, expired, uploaded_at, first_seen_at, last_seen_at)
     VALUES (?, 'ios', '240', ?, 'b1', '2.4.0', 'processed', 'VALID', 0, ?, 1, 1), (?, 'ios', '239', ?, 'b0', '2.3.0', 'processed', 'VALID', 0, ?, 1, 1)`,
    [t.appId, t.workspaceId, T0, t.appId, t.workspaceId, T0 - DAY],
  );
  return { ...t, calls };
}

dbTest(
  'testflight: an enabled public link with its limit, and which builds are in the group',
  async (db) => {
    const t = await bootFlight(db, async () => [
      grp('g1', { name: 'Beta', publicLinkLimit: 500, buildNumbers: ['240'] }),
      grp('g2', { name: 'Everyone', allBuilds: true }),
      grp('g3', { name: 'Invite only', publicLink: null, publicLinkEnabled: false }),
    ]);
    const res = await t.list();
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.testflight.groups,
      [
        {
          id: 'g2',
          name: 'Everyone',
          publicLink: 'https://testflight.apple.com/join/g2',
          enabled: true,
          limit: null,
        },
        {
          id: 'g1',
          name: 'Beta',
          publicLink: 'https://testflight.apple.com/join/g1',
          enabled: true,
          limit: 500,
        },
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
    assert.equal(res.body.testflight.withoutLink, 1);
    assert.equal(res.body.testflight.problem, null);
    const [b240, b239] = res.body.store;
    assert.deepEqual(b240.testflightGroupIds, ['g1', 'g2']);
    assert.deepEqual(b239.testflightGroupIds, ['g2']);
    assert.equal(res.body.testflight.cached, false);
    const again = await t.list();
    assert.equal(again.body.testflight.cached, true, 'kept 30 seconds in the read cache');
    assert.equal(t.calls.filter((c) => c.startsWith('groups:')).length, 1);
    assert.deepEqual(
      t.calls.filter((c) => c.startsWith('groups:')),
      ['groups:6446998023'],
    );
  },
);

dbTest('testflight: a disabled link is reported as disabled, never enabled by us', async (db) => {
  const t = await bootFlight(db, async () => [
    grp('g1', { publicLinkEnabled: false, buildNumbers: ['240'] }),
  ]);
  const res = await t.list();
  assert.deepEqual(
    res.body.testflight.groups.map((g: { enabled: boolean; publicLink: string }) => [
      g.enabled,
      g.publicLink,
    ]),
    [[false, 'https://testflight.apple.com/join/g1']],
  );
  assert.deepEqual(res.body.store[0].testflightGroupIds, ['g1']);
});

dbTest('testflight: no group with a public link is an empty list, not a problem', async (db) => {
  let groups = [grp('g1', { publicLink: null, publicLinkEnabled: false })];
  const t = await bootFlight(db, async () => groups);
  const res = await t.list();
  assert.deepEqual(
    [res.body.testflight.groups, res.body.testflight.withoutLink, res.body.testflight.problem],
    [[], 1, null],
  );
  assert.deepEqual(
    res.body.store.map((b: { testflightGroupIds: string[] }) => b.testflightGroupIds),
    [[], []],
  );
  groups = [];
  clearBuildCaches();
  const none = await t.list();
  assert.deepEqual([none.body.testflight.groups, none.body.testflight.withoutLink], [[], 0]);
});

dbTest(
  'testflight: errors are a fixed reason, never the store text, and the list still answers',
  async (db) => {
    const text = 'Apple said: SECRET-DETAIL token=abc';
    let error: unknown = new StoreError('appstoreconnect', 'server', text, 503);
    const t = await bootFlight(db, async () => {
      throw error;
    });
    let res = await t.list();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.testflight, {
      groups: [],
      withoutLink: 0,
      problem: { reason: 'unavailable', needs: null },
      readAt: null,
      cached: false,
    });
    assert.equal(JSON.stringify(res.body).includes('SECRET-DETAIL'), false);
    assert.equal(
      res.body.store[0].testflightGroupIds,
      null,
      'nothing is claimed about a build when the read failed',
    );
    assert.equal(res.body.store.length, 2);
    clearBuildCaches();
    error = new StoreRateLimitError('appstoreconnect', 30);
    res = await t.list();
    assert.equal(res.body.testflight.problem.reason, 'rate_limited');
    clearBuildCaches();
    error = new Error('boom with SECRET-DETAIL');
    res = await t.list();
    assert.equal(res.body.testflight.problem.reason, 'unavailable');
    assert.equal(JSON.stringify(res.body).includes('SECRET-DETAIL'), false);
  },
);

dbTest(
  'testflight: 403 (the key has no role for it) is no_access with what is needed, kept 60 seconds',
  async (db) => {
    const t = await bootFlight(db, async () => {
      throw new StoreError(
        'appstoreconnect',
        'forbidden',
        'Apple refused (403) SECRET-DETAIL',
        403,
      );
    });
    const res = await t.list();
    assert.equal(res.body.testflight.problem.reason, 'no_access');
    assert.match(res.body.testflight.problem.needs, /App Manager/);
    const again = await t.list();
    assert.equal(again.body.testflight.problem.reason, 'no_access');
    assert.equal(again.body.testflight.cached, true);
    assert.equal(
      t.calls.filter((c) => c.startsWith('groups:')).length,
      1,
      'a missing role is not asked again at once',
    );
  },
);

dbTest(
  'testflight: not for Android, and an app that was never synced has no store id',
  async (db) => {
    const t = await bootFlight(db, async () => [grp('g1')]);
    const play = await t.seedApp('android', [{ version: '1.0', build: '5', track: 'internal' }]);
    assert.equal((await t.list(t.owner, play)).body.testflight, null);
    await db.execute('UPDATE apps SET store_app_id = NULL WHERE id = ?', [t.appId]);
    clearBuildCaches();
    const res = await t.list();
    assert.equal(res.body.testflight.problem.reason, 'not_synced');
    assert.equal(t.calls.length, 0, 'no store call without an Apple id');
  },
);

// ---------------------------------------------------------------------------------------------
// The window and the page (docs/adr/0080-stale-builds.md): what is older than the latest release, and the rows by page.

const APR = T0 - 220 * DAY;
const NOV = T0 - 40 * DAY;
const DEC = T0 - 5 * 60 * 60_000;

/** The Lyynk app: 2.0.1 is live (its build uploaded in November), the store lists an April build 115.1, and 2.0.2 sits in TestFlight. */
async function bootWindow(db: Parameters<typeof bootCi>[0]) {
  const t = await boot(db);
  const appId = await t.seedApp(
    'ios',
    [
      { version: '115.1', build: '1015001', status: 'live', uploadedAt: APR },
      { version: '2.0.1', build: '1017001', status: 'live', uploadedAt: NOV },
    ],
    { identifier: 'com.lyynk.app' },
  );
  const build = (n: string, version: string, at: number, expired = 0) =>
    db.execute(
      `INSERT INTO app_builds (app_id, platform, build_number, workspace_id, store_id, version, processing_state, raw_state, expired, uploaded_at, first_seen_at, last_seen_at)
       VALUES (?, 'ios', ?, ?, ?, ?, 'processed', 'VALID', ?, ?, 1, 1)`,
      [appId, n, t.workspaceId, `b-${n}`, version, expired, at],
    );
  await build('1015001', '115.1', APR, 1);
  await build('1015002', '115.1', APR + DAY, 1);
  await build('1017001', '2.0.1', NOV);
  await build('1017018', '2.0.2', DEC);
  await build('1017019', '2.0.2', DEC + 60_000);
  return {
    ...t,
    appId,
    get: (query = '') => t.call(t.owner, 'GET', `/apps/${appId}/builds/artifacts${query}`),
  };
}

dbTest(
  'builds: without a query nothing changes: every row, no window, the counts say so',
  async (db) => {
    const t = await bootWindow(db);
    const res = await t.get();
    assert.equal(res.status, 200);
    assert.equal(res.body.store.length, 5);
    assert.deepEqual(res.body.page, {
      all: 5,
      olderHidden: 0,
      hiddenByFilters: 0,
      total: 5,
      offset: 0,
      limit: null,
      returned: 5,
      hasMore: false,
      latestRelease: { version: '2.0.1', builtAt: NOV },
    });
  },
);

dbTest(
  'builds: window=release leaves out the builds older than the latest release (April 115.1 is one, whatever its number says)',
  async (db) => {
    const t = await bootWindow(db);
    const res = await t.get('?window=release');
    assert.deepEqual(
      res.body.store.map((b: { buildNumber: string }) => b.buildNumber),
      ['1017019', '1017018'],
    );
    assert.equal(res.body.page.olderHidden, 3, 'the two April builds and the live build itself');
    assert.equal(res.body.page.all, 5);
    assert.equal(res.body.page.total, 2);
    assert.equal(res.body.page.latestRelease.version, '2.0.1');
  },
);

dbTest(
  'builds: a build held by a release on its way is never older, whatever its time',
  async (db) => {
    const t = await bootWindow(db);
    await db.execute(
      `INSERT INTO app_releases (id, app_id, workspace_id, platform, version, track, build, status, raw_state, details_json, store_updated_at, synced_at)
     VALUES ('rel-draft', ?, ?, 'ios', '2.0.3', '', '1015002', 'draft', 'PREPARE_FOR_SUBMISSION', '{}', ?, 5)`,
      [t.appId, t.workspaceId, APR + DAY],
    );
    const res = await t.get('?window=release');
    assert.ok(res.body.store.some((b: { buildNumber: string }) => b.buildNumber === '1015002'));
    assert.equal(res.body.page.olderHidden, 2);
  },
);

dbTest(
  'builds: pages follow one stable order, newest first, and add up to the whole list',
  async (db) => {
    const t = await bootWindow(db);
    const all = (await t.get()).body.store.map((b: { buildNumber: string }) => b.buildNumber);
    assert.deepEqual(all, ['1017019', '1017018', '1017001', '1015002', '1015001']);
    const first = await t.get('?limit=2');
    const second = await t.get('?limit=2&offset=2');
    const third = await t.get('?limit=2&offset=4');
    const numbers = (r: { body: { store: { buildNumber: string }[] } }) =>
      r.body.store.map((b) => b.buildNumber);
    assert.deepEqual([...numbers(first), ...numbers(second), ...numbers(third)], all);
    assert.equal(first.body.page.hasMore, true);
    assert.equal(first.body.page.total, 5);
    assert.equal(first.body.page.returned, 2);
    assert.equal(third.body.page.hasMore, false);
    assert.equal(third.body.page.returned, 1);
    assert.equal((await t.get('?offset=99')).body.page.returned, 0);
    const counts = await t.get('?limit=0&window=release');
    assert.equal(counts.body.store.length, 0);
    assert.equal(counts.body.page.total, 2);
    assert.equal(counts.body.page.olderHidden, 3);
  },
);

dbTest(
  'builds: the filters run on the server and the counts stay true ("N hidden by the filters")',
  async (db) => {
    const t = await bootWindow(db);
    const res = await t.get('?hideExpired=1');
    assert.equal(res.body.page.hiddenByFilters, 2);
    assert.equal(res.body.page.total, 3);
    assert.equal(res.body.page.all, 5);
    const both = await t.get('?window=release&hideExpired=1&limit=1');
    assert.equal(both.body.page.olderHidden, 3);
    assert.equal(
      both.body.page.hiddenByFilters,
      0,
      'the expired ones were already older: counted once',
    );
    assert.equal(both.body.page.total, 2);
  },
);

dbTest(
  'builds: CI files are windowed and paged with the store rows; reports are a filter',
  async (db) => {
    const t = await bootWindow(db);
    t.fake.artifacts = [
      art('1', 'ios-build', { createdAt: DEC - 1 }),
      art('2', 'ios-build', { createdAt: APR }),
      art('3', 'test-report', { createdAt: DEC - 2 }),
    ];
    const res = await t.get('?window=release&hideOther=1');
    assert.deepEqual(
      res.body.artifacts.map((a: { id: string }) => a.id),
      ['1'],
    );
    assert.equal(
      res.body.page.olderHidden,
      4,
      'two April builds, the live build and the April file',
    );
    assert.equal(res.body.page.hiddenByFilters, 1, 'the report');
    const paged = await t.get('?limit=3');
    assert.equal(paged.body.artifacts.length + paged.body.store.length, 3);
    assert.equal(paged.body.page.total, 8);
  },
);

dbTest('builds: sources=store reads neither GitHub nor App Store Connect', async (db) => {
  const t = await bootWindow(db);
  t.fake.artifacts = [art('1', 'ios-build')];
  const res = await t.get('?sources=store&window=release&limit=5');
  assert.equal(res.status, 200);
  assert.equal(res.body.artifacts.length, 0);
  assert.equal(res.body.problem, null);
  assert.equal(res.body.testflight, null);
  assert.equal(t.fake.count('listArtifacts'), 0, 'no GitHub call');
  assert.equal(res.body.store.length, 2);
});

dbTest('builds: a parameter that is not understood is a 400 that names it', async (db) => {
  const t = await bootWindow(db);
  for (const q of [
    '?limit=-1',
    '?limit=501',
    '?limit=x',
    '?offset=-3',
    '?window=old',
    '?sources=ci,nope',
    '?hideExpired=yes',
  ]) {
    const res = await t.get(q);
    assert.equal(res.status, 400, q);
    assert.equal(res.body.error, 'invalid_request');
  }
  assert.equal((await t.get('?sources=ci,store')).status, 200);
});

dbTest(
  'builds: Google Play: a version code not above production is older; a code on a testing track above it is not',
  async (db) => {
    const t = await boot(db);
    const appId = await t.seedApp(
      'android',
      [
        { version: '1.9.0', build: '190', track: 'production', codes: ['190'], status: 'live' },
        { version: '2.0.0', build: '200', track: 'internal', codes: ['200'], status: 'live' },
      ],
      { identifier: 'com.acme.play' },
    );
    for (const code of ['180', '190', '200']) {
      await db.execute(
        `INSERT INTO app_builds (app_id, platform, build_number, workspace_id, store_id, version, processing_state, raw_state, expired, uploaded_at, first_seen_at, last_seen_at)
       VALUES (?, 'android', ?, ?, NULL, NULL, 'processed', NULL, NULL, NULL, 1, 1)`,
        [appId, code, t.workspaceId],
      );
    }
    const res = await t.call(t.owner, 'GET', `/apps/${appId}/builds/artifacts?window=release`);
    assert.deepEqual(
      res.body.store.map((b: { buildNumber: string }) => b.buildNumber),
      ['200'],
    );
    assert.equal(res.body.page.olderHidden, 2);
  },
);
