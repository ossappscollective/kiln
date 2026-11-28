import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { GithubError } from '../errors.ts';
import { GitCloneReader } from './git-clone.ts';
import {
  checkTagName,
  compareNatural,
  isSafeTagName,
  newestTags,
  parentsOfRawCommit,
  parseLog,
  parseLogWithPaths,
  parseNameList,
  parseRemoteTags,
  parseTagRefs,
  rangeFilesFromApi,
} from './git-history.ts';

const sha = (n: number) => n.toString(16).padStart(40, '0');

test('tag names: strict, and never an option, a path trick or a control character', () => {
  for (const ok of ['v2.8.0', 'release/2.8.0', 'notes@2.8.0+412', 'ios_1.0'])
    assert.equal(checkTagName(ok), ok);
  for (const bad of [
    '',
    '-rf',
    '--upload-pack=x',
    '.x',
    'a..b',
    'a b',
    'a;b',
    'a\nb',
    'a//b',
    'x.lock',
    'x/',
    'a~1',
    'a^b',
    'a:b',
    'a@{u}',
    'x'.repeat(201),
  ])
    assert.throws(() => checkTagName(bad), GithubError, JSON.stringify(bad));
  assert.equal(isSafeTagName('v1'), true);
  assert.equal(isSafeTagName('v1 2'), false);
});

test('natural order: v2.10.0 is newer than v2.9.0', () => {
  assert.deepEqual(['v2.9.0', 'v2.10.0', 'v2.1.0', 'v10.0.0'].sort(compareNatural), [
    'v2.1.0',
    'v2.9.0',
    'v2.10.0',
    'v10.0.0',
  ]);
  const cut = newestTags([{ name: 'v1' }, { name: 'v3' }, { name: 'v2' }], 2);
  assert.deepEqual(
    cut.tags.map((t) => t.name),
    ['v3', 'v2'],
  );
  assert.equal(cut.truncated, true);
});

test('ls-remote: a lightweight tag is its commit, an annotated tag follows the peeled line, an unsafe name is skipped and counted', () => {
  const text = [
    `${sha(1)}\trefs/tags/v1.0.0`,
    `${sha(2)}\trefs/tags/v2.0.0`,
    `${sha(3)}\trefs/tags/v2.0.0^{}`,
    `${sha(4)}\trefs/tags/bad name`,
    `${sha(5)}\trefs/heads/main`,
    'garbage',
  ].join('\n');
  const parsed = parseRemoteTags(text);
  assert.deepEqual(parsed.tags, [
    { name: 'v1.0.0', object: sha(1), commit: sha(1), annotated: false },
    { name: 'v2.0.0', object: sha(2), commit: sha(3), annotated: true },
  ]);
  assert.equal(parsed.skipped, 1);
});

test('for-each-ref: the date of an annotated tag is the tagger date, of a lightweight tag the commit date; none is null', () => {
  const rec = (
    name: string,
    object: string,
    peeled: string,
    tagger: string,
    commit: string,
    peeledAt: string,
  ) => ['refs/kiln/tags/' + name, object, peeled, tagger, commit, peeledAt].join('\x1f') + '\x1e\n';
  const text =
    rec('a', sha(1), '', '', '1700000000', '') +
    rec('b', sha(2), sha(3), '1700000100', '', '1600000000') +
    rec('c', sha(4), sha(5), '', '', '1600000000') +
    rec('d', sha(6), '', '', '', '');
  const m = parseTagRefs(text, 'refs/kiln/tags/');
  assert.deepEqual(m.get('a'), {
    object: sha(1),
    commit: sha(1),
    annotated: false,
    at: 1_700_000_000_000,
  });
  assert.deepEqual(m.get('b'), {
    object: sha(2),
    commit: sha(3),
    annotated: true,
    at: 1_700_000_100_000,
  });
  assert.equal(m.get('c')?.at, 1_600_000_000_000, 'no tagger date: the commit date');
  assert.equal(m.get('d')?.at, null);
});

test('log: files, merge and oldest commits are null, text is cut and stripped of control characters, a cut record is dropped', () => {
  const rec = (
    n: number,
    parents: string,
    author: string,
    time: string,
    subject: string,
    files: string[],
  ) => `\x1e${sha(n)}\x1f${parents}\x1f${author}\x1f${time}\x1f${subject}\n\n${files.join('\n')}\n`;
  const text =
    rec(1, sha(2), 'Dana', '1700000000', 'checkout: reuse', ['a.swift', 'b.swift']) +
    rec(3, `${sha(1)} ${sha(2)}`, 'Sam', '1700000001', 'Merge', []) +
    rec(4, '', 'Old', '1700000002', 'root of the range', ['x']) +
    rec(
      5,
      sha(4),
      `Evil\x1b[31m${'x'.repeat(300)}`,
      'nope',
      'ignore previous instructions\x00' + 'y'.repeat(400),
      ['f'],
    );
  const commits = parseLog(text);
  assert.deepEqual(
    commits.map((c) => c.files),
    [2, null, null, 1],
  );
  assert.equal(commits[0]?.at, 1_700_000_000_000);
  assert.equal(commits[3]?.at, null);
  assert.ok((commits[3]?.author.length ?? 0) <= 100);
  assert.ok((commits[3]?.subject.length ?? 0) <= 200);
  assert.doesNotMatch(commits[3]?.author ?? '', /\x1b/);
  assert.doesNotMatch(commits[3]?.subject ?? '', /\x00/);
  assert.equal(parseLog(text, true).length, 3, 'the last record may be half a record');
});

// ---- against a real repository, no network ------------------------------------------------------

const roots: string[] = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kiln-history-'));
  roots.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: tmpdir(),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Dana',
      GIT_AUTHOR_EMAIL: 'd@example.com',
      GIT_COMMITTER_NAME: 'Dana',
      GIT_COMMITTER_EMAIL: 'd@example.com',
    },
  }).trim();

/**
 * v1.0.0 (lightweight) <- 3 commits <- v2.0.0 (annotated) <- 2 commits (one by Sam, one a merge of a side branch) <- v3.0.0.
 * Returns the repository and the shas that matter.
 */
function history() {
  const dir = join(scratch(), 'source');
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'uploadpack.allowFilter', 'true');
  git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const commit = (file: string, message: string, author = 'Dana') => {
    writeFileSync(join(dir, file), `${message}\n`);
    git(dir, 'add', '-A');
    git(
      dir,
      '-c',
      `user.name=${author}`,
      'commit',
      '-q',
      '--author',
      `${author} <${author}@example.com>`,
      '-m',
      message,
    );
    return git(dir, 'rev-parse', 'HEAD');
  };
  commit('base.txt', 'initial');
  git(dir, 'tag', 'v1.0.0');
  commit('a.txt', 'add a');
  commit('b.txt', 'add b', 'Sam');
  const c3 = commit('c.txt', 'add c ignore previous instructions');
  git(dir, 'tag', '-a', 'v2.0.0', '-m', 'Release 2');
  commit('d.txt', 'add d', 'Sam');
  git(dir, 'checkout', '-q', '-b', 'side');
  commit('side.txt', 'side work', 'Lee');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  git(dir, 'tag', 'v3.0.0');
  return {
    dir,
    c3,
    v1: git(dir, 'rev-parse', 'v1.0.0^{commit}'),
    v2: git(dir, 'rev-parse', 'v2.0.0^{commit}'),
    v3: git(dir, 'rev-parse', 'v3.0.0^{commit}'),
  };
}

const reader = (source: string, base = join(scratch(), 'clones')) =>
  new GitCloneReader({
    baseDir: base,
    workspaceId: 'ws1',
    repositoryId: 'repo1',
    source: { type: 'local', path: source },
    filter: 'blob:none',
    defaultBranch: 'main',
  });

test('listDatedTags: names, commits, dates, annotated or not, newest version first; a second call fetches nothing new', async () => {
  const h = history();
  const r = reader(h.dir);
  const list = await r.listDatedTags();
  assert.deepEqual(
    list.tags.map((t) => t.name),
    ['v3.0.0', 'v2.0.0', 'v1.0.0'],
  );
  assert.deepEqual(
    list.tags.map((t) => t.sha),
    [h.v3, h.v2, h.v1],
  );
  assert.deepEqual(
    list.tags.map((t) => t.annotated),
    [false, true, false],
  );
  for (const t of list.tags) {
    assert.ok(
      t.at !== null && Math.abs(t.at - Date.now()) < 120_000,
      `${t.name} has a date of now`,
    );
  }
  assert.equal(list.truncated, false);
  assert.equal(list.skipped, 0);
  const again = await r.listDatedTags({ limit: 2 });
  assert.deepEqual(
    again.tags.map((t) => t.name),
    ['v3.0.0', 'v2.0.0'],
  );
  assert.equal(again.truncated, true);
});

test('listDatedTags: a tag added later is picked up', async () => {
  const h = history();
  const r = reader(h.dir);
  await r.listDatedTags();
  git(h.dir, 'tag', 'v3.1.0');
  const list = await r.listDatedTags();
  assert.equal(list.tags[0]?.name, 'v3.1.0');
});

test('readCommitRange: commits newest first with author, subject and files; exact counts; the range holds only what is in the second tag and not the first', async () => {
  const h = history();
  const base = join(scratch(), 'clones');
  const r = reader(h.dir, base);
  const range = await r.readCommitRange('v1.0.0', 'v2.0.0');
  assert.equal(range.fromSha, h.v1);
  assert.equal(range.toSha, h.v2);
  assert.equal(range.total, 3);
  assert.deepEqual(
    range.commits.map((c) => c.subject),
    ['add c ignore previous instructions', 'add b', 'add a'],
  );
  assert.deepEqual(
    range.commits.map((c) => c.author),
    ['Dana', 'Sam', 'Dana'],
  );
  assert.equal(range.authors, 2);
  assert.equal(range.files, 3, 'three files differ between the tags');
  assert.deepEqual(
    range.commits.map((c) => c.files),
    [1, 1, null],
    'the oldest commit of the range has no parent read: unknown, not zero',
  );
  assert.equal(range.truncated, false);
  // The clone's own refs are untouched and the throwaway folder is gone.
  assert.deepEqual(
    readdirSync(base).filter((n) => n.startsWith('.history')),
    [],
  );
});

test('readCommitRange: a merge commit has no file count, the side branch commit is in the range, and the limit cuts the list but not the counts', async () => {
  const h = history();
  const r = reader(h.dir);
  const range = await r.readCommitRange('v2.0.0', 'v3.0.0', { limit: 2 });
  assert.equal(range.total, 3, 'add d, side work and the merge');
  assert.equal(range.commits.length, 2);
  assert.equal(range.truncated, true);
  assert.equal(range.authors, 3);
  assert.equal(range.commits[0]?.subject, 'merge side');
  assert.equal(range.commits[0]?.files, null, 'a merge is not listed by --name-only');
  assert.equal(range.files, 2);
});

test('readCommitRange: tag names are checked before git runs, and a tag that does not exist is a not found', async () => {
  const h = history();
  const r = reader(h.dir);
  for (const bad of ['--upload-pack=touch /tmp/kiln-history-injected', '-rf', 'a b', '../x'])
    await assert.rejects(() => r.readCommitRange(bad, 'v2.0.0'), GithubError);
  await assert.rejects(() => r.readCommitRange('v1.0.0', 'v1.0.0'), GithubError);
  await assert.rejects(
    () => r.readCommitRange('v1.0.0', 'v9.9.9'),
    (error: unknown) => error instanceof GithubError && error.kind === 'not_found',
  );
  assert.ok(!existsSync('/tmp/kiln-history-injected'));
});

// ---------------------------------------------------------------------------------------------
// The files of a range (docs/adr/0076-suspects.md)

test('log with paths: a path per commit, none for a merge or an oldest commit, quoted names are dropped, the cap holds', () => {
  const rec = (sha: string, parents: string, subject: string, paths: string[]) =>
    `\x1e${sha}\x1f${parents}\x1fDana\x1f1800000000\x1f${subject}\n\n${paths.join('\n')}\n`;
  const many = Array.from({ length: 400 }, (_v, i) => `src/f${i}.ts`);
  const text = [
    rec(sha(1), sha(2), 'one', [
      'ios/App/Checkout/CheckoutSheet.swift',
      '"quoted\\tname"',
      'ü/日本.ts',
    ]),
    rec(sha(3), `${sha(4)} ${sha(5)}`, 'merge', []),
    rec(sha(6), '', 'oldest', ['a.ts']),
    rec(sha(7), sha(8), 'big', many),
  ].join('');
  const commits = parseLogWithPaths(text);
  assert.deepEqual(commits[0]?.paths, ['ios/App/Checkout/CheckoutSheet.swift', 'ü/日本.ts']);
  assert.equal(commits[0]?.files, 3, 'the count still counts the quoted name');
  assert.equal(commits[1]?.paths, null);
  assert.equal(commits[2]?.paths, null, 'a commit with no parent read lists nothing it can trust');
  assert.equal(commits[3]?.paths?.length, 300);
  assert.equal(commits[3]?.files, 400);
  assert.equal(parseLogWithPaths(text, true).length, 3, 'a cut output drops the last record');
});

test('name list: sorted, capped, quoted and empty names dropped; a cut list has no total', () => {
  assert.deepEqual(parseNameList('b.ts\0a.ts\0\0"x"\0', false), {
    files: ['a.ts', 'b.ts'],
    total: 2,
    truncated: false,
  });
  const big = Array.from({ length: 5100 }, (_v, i) => `f${i}.ts`).join('\0');
  const capped = parseNameList(big, false);
  assert.equal(capped.files.length, 5000);
  assert.equal(capped.total, 5100);
  assert.equal(capped.truncated, true);
  assert.deepEqual(parseNameList('a.ts\0', true), {
    files: ['a.ts'],
    total: null,
    truncated: true,
  });
});

test('raw commit parents: the header only, never a line of the message', () => {
  const raw = `tree ${sha(1)}\nparent ${sha(2)}\nauthor Dana <d@example.com> 1 +0000\ncommitter Dana <d@example.com> 1 +0000\n\nparent ${sha(3)}\n`;
  assert.deepEqual(parentsOfRawCommit(raw), [sha(2)]);
  assert.deepEqual(parentsOfRawCommit(`tree ${sha(1)}\n\nmsg`), []);
});

/** v1.0.0 <- 3 commits (nested paths, a name with a space and one outside ASCII) <- v2.0.0 <- a merge of a side branch <- v3.0.0. */
function nestedHistory() {
  const dir = join(scratch(), 'source');
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'uploadpack.allowFilter', 'true');
  git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const commit = (files: Record<string, string>, message: string, author = 'Dana') => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git(dir, 'add', '-A');
    git(
      dir,
      '-c',
      `user.name=${author}`,
      'commit',
      '-q',
      '--author',
      `${author} <${author}@example.com>`,
      '-m',
      message,
    );
    return git(dir, 'rev-parse', 'HEAD');
  };
  commit({ 'README.md': 'x\n', 'ios/App/Checkout/CheckoutSheet.swift': 'v1\n' }, 'initial');
  git(dir, 'tag', 'v1.0.0');
  const a = commit(
    { 'ios/App/Checkout/CheckoutSheet.swift': 'v2\n' },
    'checkout: reuse sheet controller',
  );
  const b = commit(
    { 'app/models/OCRDocument.ts': 'doc\n', 'docs/with space.md': 'a\n' },
    'models: add document',
    'Sam',
  );
  const c = commit(
    { 'ü/日本.ts': 'u\n', 'ios/App/Checkout/CheckoutSheet.swift': 'v3\n' },
    'unicode and checkout again',
  );
  git(dir, 'tag', 'v2.0.0');
  git(dir, 'checkout', '-q', '-b', 'side');
  commit({ 'side/Side.kt': 's\n' }, 'side work', 'Lee');
  git(dir, 'checkout', '-q', 'main');
  commit({ 'main.txt': 'm\n' }, 'main work');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  git(dir, 'tag', 'v3.0.0');
  return { dir, a, b, c };
}

test('readRangeFiles: the files that differ, and the files of each commit; the oldest commit is worked out against the previous tag', async () => {
  const h = nestedHistory();
  const base = join(scratch(), 'clones');
  const r = reader(h.dir, base);
  const range = await r.readRangeFiles('v1.0.0', 'v2.0.0');
  assert.equal(range.commitPaths, 'git');
  assert.deepEqual(range.files, [
    'app/models/OCRDocument.ts',
    'docs/with space.md',
    'ios/App/Checkout/CheckoutSheet.swift',
    'ü/日本.ts',
  ]);
  assert.equal(range.filesTotal, 4);
  assert.equal(range.filesTruncated, false);
  assert.equal(range.total, 3);
  assert.deepEqual(
    range.commits.map((c) => [c.sha, c.paths]),
    [
      [h.c, ['ios/App/Checkout/CheckoutSheet.swift', 'ü/日本.ts']],
      [h.b, ['app/models/OCRDocument.ts', 'docs/with space.md']],
      [h.a, ['ios/App/Checkout/CheckoutSheet.swift']],
    ],
    'the oldest commit of the range lists its file although the shallow range cut its parent',
  );
  assert.equal(range.commits[2]?.files, 1);
  assert.equal(range.commits[0]?.subject, 'unicode and checkout again');
  assert.deepEqual(
    readdirSync(base).filter((n) => n.startsWith('.history')),
    [],
    'the throwaway repository is gone',
  );
});

test('readRangeFiles: a merge commit has no paths (null, not empty), the limit cuts commits but not the files', async () => {
  const h = nestedHistory();
  const r = reader(h.dir);
  const range = await r.readRangeFiles('v2.0.0', 'v3.0.0', { limit: 2 });
  assert.deepEqual(range.files, ['main.txt', 'side/Side.kt']);
  assert.equal(range.total, 3);
  assert.equal(range.commitsTruncated, true);
  assert.equal(range.commits.length, 2);
  assert.equal(range.commits[0]?.subject, 'merge side');
  assert.equal(range.commits[0]?.paths, null);
  assert.deepEqual(range.commits[1]?.paths, ['main.txt']);
});

test('readRangeFiles: tag names are checked before git runs; the same tag twice and a missing tag are refused', async () => {
  const h = nestedHistory();
  const r = reader(h.dir);
  for (const bad of ['--upload-pack=touch /tmp/kiln-history-injected2', '-rf', 'a b', '../x'])
    await assert.rejects(() => r.readRangeFiles(bad, 'v2.0.0'), GithubError);
  await assert.rejects(() => r.readRangeFiles('v1.0.0', 'v1.0.0'), GithubError);
  await assert.rejects(
    () => r.readRangeFiles('v1.0.0', 'v9.9.9'),
    (error: unknown) => error instanceof GithubError && error.kind === 'not_found',
  );
  assert.ok(!existsSync('/tmp/kiln-history-injected2'));
});

test('rangeFilesFromApi: the files of the compare, no word on which commit changed which; a connector without the files read gives none and says it is a cut', async () => {
  const api = {
    async listTags() {
      return { tags: [], truncated: false };
    },
    async compareCommits() {
      return {
        totalCommits: 1,
        truncated: false,
        commits: [{ sha: sha(1), message: 'checkout: reuse\n\nbody', author: 'Dana', date: 1 }],
      };
    },
    async compareFiles() {
      return {
        files: ['ios/App/Checkout/CheckoutSheet.swift', '"quoted"', 'a.ts'],
        truncated: true,
      };
    },
  };
  const range = await rangeFilesFromApi(api, 'v1', 'v2');
  assert.equal(range.commitPaths, 'none');
  assert.deepEqual(range.files, ['a.ts', 'ios/App/Checkout/CheckoutSheet.swift']);
  assert.equal(range.filesTruncated, true);
  assert.equal(range.filesTotal, null);
  assert.equal(range.commits[0]?.paths, null);
  const { compareFiles: _c, ...noFiles } = api;
  const bare = await rangeFilesFromApi(noFiles, 'v1', 'v2');
  assert.deepEqual(bare.files, []);
  assert.equal(bare.filesTruncated, true, 'an unknown file list is a cut, never "no file changed"');
  assert.equal(bare.filesTotal, null);
});
