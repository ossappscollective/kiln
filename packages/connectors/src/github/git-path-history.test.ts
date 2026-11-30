import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { GitCloneReader } from './git-clone.ts';
import { pathHistoryFromApi } from './git-history.ts';

// No network: a throwaway repository built with the git CLI in a temp folder, read through the same code a managed clone uses (docs/adr/0078-custom-sources.md).

const roots: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-path-'));
  roots.push(dir);
  return dir;
};
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const env = (when?: string) => ({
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
  execFileSync('git', args, { cwd, encoding: 'utf8', env: env(when) }).trim();

type Step = { day: string; files: Record<string, string>; message: string };

/** A repository whose commits are made at given days (noon UTC). Returns the dir and the sha of each message. */
function build(steps: Step[]) {
  const dir = join(scratch(), 'source');
  mkdirSync(dir);
  git(dir, undefined, 'init', '-q', '-b', 'main');
  git(dir, undefined, 'config', 'uploadpack.allowFilter', 'true');
  git(dir, undefined, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const shas = new Map<string, string>();
  for (const step of steps) {
    for (const [path, content] of Object.entries(step.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const when = `${step.day}T12:00:00Z`;
    git(dir, when, 'add', '-A');
    git(dir, when, 'commit', '-q', '--allow-empty', '-m', step.message);
    shas.set(step.message, git(dir, undefined, 'rev-parse', 'HEAD'));
  }
  return { dir, shas };
}

const reader = (source: string) =>
  new GitCloneReader({
    baseDir: join(scratch(), 'clones'),
    workspaceId: 'ws1',
    repositoryId: 'repo1',
    source: { type: 'local', path: source },
    filter: 'blob:none',
    defaultBranch: 'main',
  });

const REPO: Step[] = [
  {
    day: '2026-10-01',
    files: { 'src/app.ts': '1', 'docs-site/index.md': '1' },
    message: 'first: app and site',
  },
  { day: '2026-10-10', files: { 'src/app.ts': '2' }, message: 'fix(app): crash on launch' },
  {
    day: '2026-10-20',
    files: { 'docs-site/pricing.md': '1' },
    message: 'feat(website): pricing page',
  },
  {
    day: '2026-11-02',
    files: { 'docs-site-old/a.md': '1' },
    message: 'chore: an older site folder',
  },
  { day: '2026-11-10', files: { 'src/app.ts': '3' }, message: 'feat(app): dark mode' },
  {
    day: '2026-11-12',
    files: { 'docs-site/index.md': '2', 'src/app.ts': '4' },
    message: 'docs: site and app together',
  },
  { day: '2026-11-12', files: { 'docs-site/blog.md': '1' }, message: 'feat(website): a post' },
  { day: '2026-11-25', files: { 'src/app.ts': '5' }, message: 'fix(app): settings' },
];

const days = (h: { commits: { at: number | null }[] }) =>
  h.commits.map((c) => new Date(c.at as number).toISOString().slice(0, 10));

test('the whole history of a folder: only the commits that changed it, newest first, a folder prefix is not a name prefix', async () => {
  const { dir, shas } = build(REPO);
  const h = await reader(dir).readPathHistory({ paths: ['docs-site/'], limit: 100 });
  assert.equal(h.mode, 'depth');
  assert.equal(h.truncated, false);
  assert.deepEqual(
    h.commits.map((c) => c.sha),
    [
      shas.get('feat(website): a post'),
      shas.get('docs: site and app together'),
      shas.get('feat(website): pricing page'),
      shas.get('first: app and site'),
    ],
  );
  assert.deepEqual(days(h), ['2026-11-12', '2026-11-12', '2026-10-20', '2026-10-01']);
  assert.equal(h.unknown, 0);
  assert.equal(
    h.commits[0]?.subject,
    'feat(website): a post',
    'the subject is there to be filtered, not kept',
  );
});

test('several folders, and no folder at all (a subject filter alone reads every commit)', async () => {
  const { dir } = build(REPO);
  const both = await reader(dir).readPathHistory({
    paths: ['docs-site/', 'docs-site-old/'],
    limit: 100,
  });
  assert.equal(both.commits.length, 5);
  const all = await reader(dir).readPathHistory({ paths: [], limit: 100 });
  assert.equal(all.commits.length, REPO.length);
  assert.deepEqual(
    all.commits.map((c) => c.subject).filter((s) => /^\w+\(website\)/.test(s)),
    ['feat(website): a post', 'feat(website): pricing page'],
  );
});

test('an incremental read starts at a day: commits on or after it, and the oldest one is not shown with its whole tree', async () => {
  const { dir, shas } = build(REPO);
  // From 2026-11-10: the oldest commit it brings is `feat(app): dark mode`, which touched src only. Read as a parentless commit it would
  // list docs-site/ as if it had added it; the real parent says it did not.
  const h = await reader(dir).readPathHistory({
    paths: ['docs-site/'],
    since: '2026-11-10',
    limit: 100,
  });
  assert.equal(h.mode, 'since');
  assert.deepEqual(
    h.commits.map((c) => c.sha),
    [shas.get('feat(website): a post'), shas.get('docs: site and app together')],
  );
  assert.equal(h.unknown, 0);
  // From 2026-11-12: the boundary commit changed the folder itself, and is kept.
  const edge = await reader(dir).readPathHistory({
    paths: ['docs-site/'],
    since: '2026-11-12',
    limit: 100,
  });
  assert.equal(edge.commits.length, 2);
  // Nothing since that day: an empty answer, not an error.
  const none = await reader(dir).readPathHistory({
    paths: ['docs-site/'],
    since: '2026-12-30',
    limit: 100,
  });
  assert.deepEqual(none.commits, []);
  assert.equal(none.truncated, false);
});

test('a cap is reported: the newest commits are kept and the read says it was cut', async () => {
  const { dir, shas } = build(REPO);
  const h = await reader(dir).readPathHistory({ paths: [], limit: 3 });
  assert.equal(h.truncated, true);
  assert.equal(h.limit, 3);
  assert.deepEqual(
    h.commits.map((c) => c.sha),
    [
      shas.get('fix(app): settings'),
      shas.get('feat(website): a post'),
      shas.get('docs: site and app together'),
    ],
  );
});

test('merge commits are not marks', async () => {
  const { dir } = build([{ day: '2026-10-01', files: { 'docs-site/a.md': '1' }, message: 'base' }]);
  const when = '2026-10-05T12:00:00Z';
  git(dir, when, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(dir, 'docs-site', 'b.md'), '1');
  git(dir, when, 'add', '-A');
  git(dir, when, 'commit', '-q', '-m', 'on feature');
  git(dir, when, 'checkout', '-q', 'main');
  writeFileSync(join(dir, 'docs-site', 'c.md'), '1');
  git(dir, when, 'add', '-A');
  git(dir, when, 'commit', '-q', '-m', 'on main');
  git(dir, when, 'merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature');
  const h = await reader(dir).readPathHistory({ paths: ['docs-site/'], limit: 100 });
  assert.deepEqual(h.commits.map((c) => c.subject).sort(), ['base', 'on feature', 'on main']);
});

test('another branch, and a path or a branch that is not safe', async () => {
  const { dir } = build(REPO);
  git(dir, undefined, 'checkout', '-q', '-b', 'site');
  writeFileSync(join(dir, 'docs-site', 'only-on-site.md'), '1');
  git(dir, '2026-11-26T12:00:00Z', 'add', '-A');
  git(dir, '2026-11-26T12:00:00Z', 'commit', '-q', '-m', 'site branch change');
  git(dir, undefined, 'checkout', '-q', 'main');
  const onSite = await reader(dir).readPathHistory({
    paths: ['docs-site/'],
    branch: 'site',
    limit: 100,
  });
  assert.equal(onSite.commits[0]?.subject, 'site branch change');
  const onMain = await reader(dir).readPathHistory({ paths: ['docs-site/'], limit: 100 });
  assert.ok(!onMain.commits.some((c) => c.subject === 'site branch change'));
  await assert.rejects(
    () => reader(dir).readPathHistory({ paths: ['../etc'], limit: 5 }),
    /valid repository path/,
  );
  await assert.rejects(
    () => reader(dir).readPathHistory({ paths: ['a'], since: 'yesterday' }),
    /YYYY-MM-DD/,
  );
  await assert.rejects(
    () => reader(dir).readPathHistory({ paths: ['a'], branch: '--upload-pack=x' }),
    /branch/,
  );
});

test('the subject of a commit is read on demand, and a commit that is not there is absent', async () => {
  const { dir, shas } = build(REPO);
  const sha = shas.get('feat(website): pricing page') as string;
  const subjects = await reader(dir).readCommitSubjects([sha, 'f'.repeat(40)]);
  assert.equal(subjects.get(sha), 'feat(website): pricing page');
  assert.equal(subjects.has('f'.repeat(40)), false);
  await assert.rejects(() => reader(dir).readCommitSubjects(['not-a-sha']), /commit id/);
});

test('through the GitHub API: one list per folder merged by sha, merges out, newest first, a cut says so', async () => {
  const calls: {
    path?: string | undefined;
    since?: number | undefined;
    branch?: string | undefined;
  }[] = [];
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  const api = {
    async listCommits(o: { path?: string; since?: number; branch?: string; maxPages?: number }) {
      calls.push({ path: o.path, since: o.since, branch: o.branch });
      if (o.path === 'docs-site')
        return {
          commits: [
            { sha: sha(3), message: 'feat(website): c\n\nbody', committedAt: 3000, parents: 1 },
            { sha: sha(1), message: 'a', committedAt: 1000, parents: 1 },
          ],
          truncated: false,
        };
      return {
        commits: [
          { sha: sha(3), message: 'feat(website): c', committedAt: 3000, parents: 1 },
          { sha: sha(2), message: 'Merge pull request', committedAt: 2000, parents: 2 },
          { sha: sha(4), message: 'b', committedAt: 4000, parents: 1 },
        ],
        truncated: true,
      };
    },
  };
  const h = await pathHistoryFromApi(api, {
    branch: 'main',
    paths: ['docs-site/', 'site/'],
    since: Date.UTC(2026, 10, 1),
    limit: 100,
  });
  assert.deepEqual(
    calls.map((c) => c.path),
    ['docs-site', 'site'],
    'no trailing slash for GitHub',
  );
  assert.ok(calls.every((c) => c.since === Date.UTC(2026, 10, 1) && c.branch === 'main'));
  assert.deepEqual(
    h.commits.map((c) => c.sha),
    [sha(4), sha(3), sha(1)],
  );
  assert.equal(h.commits[1]?.subject, 'feat(website): c');
  assert.equal(h.truncated, true);
  assert.equal(h.mode, 'api');
  const capped = await pathHistoryFromApi(api, {
    branch: 'main',
    paths: [],
    since: null,
    limit: 1,
  });
  assert.equal(capped.commits.length, 1);
  assert.equal(capped.truncated, true);
});
