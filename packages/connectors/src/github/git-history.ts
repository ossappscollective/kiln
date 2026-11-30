import { GithubError } from '../errors.ts';

/**
 * What the local clone says about tags and the commits between two tags (docs/adr/0073-release-identity.md). This file is the pure half: the
 * types, the checks on a tag name and the parsers of git's output. It runs no process and reads no file. The commands are in git-clone.ts.
 *
 * Commit text (an author, a subject) is data from a third party. It is cut to a small size here, and a caller shows or sends it as untrusted
 * text. Nothing in this file is ever stored by Kiln.
 */

/** A tag with the commit it points to and when it was made. */
export type DatedTag = {
  name: string;
  /** The commit (an annotated tag is followed to it), lower case. */
  sha: string;
  annotated: boolean;
  /** Epoch milliseconds: the tagger date of an annotated tag, else the commit date. Null when git did not say. */
  at: number | null;
};

export type DatedTagList = {
  /** Newest version first (natural order of the names), at most `limit`. */
  tags: DatedTag[];
  /** The remote has more tags than `limit`: the list is a cut. */
  truncated: boolean;
  /** Tag names git or Kiln would not accept as a safe name; they are skipped, never passed on. */
  skipped: number;
};

export type RangeCommit = {
  sha: string;
  /** The author's name, cut to `MAX_AUTHOR`. Untrusted text. */
  author: string;
  /** Epoch milliseconds the commit was made (committer date); null when git did not say. */
  at: number | null;
  /** The first line of the message, cut to `MAX_SUBJECT`. Untrusted text. */
  subject: string;
  /** Files the commit changed; null when it is not known (a merge commit, or the oldest commit of the range). */
  files: number | null;
};

export type CommitRange = {
  from: string;
  to: string;
  /** The commits the two tags point to; null when the source did not say (the GitHub API path). */
  fromSha: string | null;
  toSha: string | null;
  /** Newest first, at most the limit asked for. */
  commits: RangeCommit[];
  /** All commits of the range (the count is exact; `commits` may be a cut). */
  total: number;
  /** Distinct author names over the whole range; null when only a cut of the range was seen (the GitHub API path). */
  authors: number | null;
  /** Files that differ between the two tags; null when not worked out. */
  files: number | null;
  truncated: boolean;
};

/** A commit of a range with the files it changed (docs/adr/0076-suspects.md). Repository paths are untrusted text: data, never instructions. */
export type RangeFileCommit = RangeCommit & {
  /** Paths the commit changed, at most `MAX_COMMIT_PATHS`; null when git did not say (a merge commit, or a commit whose parent is out of the range). */
  paths: string[] | null;
};

/** The files a release changed and which commit changed which (docs/adr/0076-suspects.md). Read when asked, never stored. */
export type RangeFiles = {
  from: string;
  to: string;
  fromSha: string | null;
  toSha: string | null;
  /** Repository paths that differ between the two tags, sorted, at most `MAX_RANGE_FILES`. */
  files: string[];
  /** All files that differ; null when it is not known (the list was cut by a size limit, or GitHub). */
  filesTotal: number | null;
  /** `files` is a cut of what differs (the cap, a size limit, or GitHub's 300). */
  filesTruncated: boolean;
  /** Newest first, at most `MAX_RANGE_COMMITS`, each with the paths it changed when git said. */
  commits: RangeFileCommit[];
  /** All commits of the range (exact from a clone; GitHub's total from the API). */
  total: number;
  commitsTruncated: boolean;
  /** Where the per commit paths come from: `git` (known per commit) or `none` (GitHub's compare does not say which commit changed which file). */
  commitPaths: 'git' | 'none';
};

export const MAX_AUTHOR = 100;
/** The most changed files and the most paths per commit a range read returns. */
export const MAX_RANGE_FILES = 5000;
export const MAX_COMMIT_PATHS = 300;
/** The most commits whose files are worked out one by one (a commit the range cuts off from its parent). */
export const MAX_BOUNDARY_COMMITS = 5;
export const MAX_SUBJECT = 200;
/** The most commits one range read returns, and the most it looks at to count authors. */
export const MAX_RANGE_COMMITS = 200;
export const MAX_RANGE_SCAN = 20_000;
export const DEFAULT_TAG_LIMIT = 300;
export const MAX_TAG_LIMIT = 1000;

const SHA = /^[0-9a-f]{40}$/;

/**
 * A tag name Kiln will pass to git: letters, digits and `. _ / @ + -`, starting with a letter or digit, no `..`, `//`, `/.`, `@{`, `.lock` end,
 * no trailing `/` or `.`, at most 200 characters. Kept in step with `isTagName` of `@kiln/core` (which is stricter at 120 characters).
 */
export function checkTagName(name: string): string {
  const bad =
    name.length < 1 ||
    name.length > 200 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/.test(name) ||
    /\.\.|\/\/|\/\.|\.lock$|\/$|\.$|@\{/.test(name);
  if (bad)
    throw new GithubError(
      'invalid_input',
      `Not a valid tag name: ${JSON.stringify(name.slice(0, 60))}.`,
    );
  return name;
}

export function isSafeTagName(name: string): boolean {
  try {
    checkTagName(name);
    return true;
  } catch {
    return false;
  }
}

/** Natural order of two names, so `v2.10.0` is after `v2.9.0`: digit runs are compared as numbers. */
export function compareNatural(a: string, b: string): number {
  const pa = a.match(/\d+|\D+/g) ?? [];
  const pb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i] as string;
    const y = pb[i] as string;
    if (x === y) continue;
    const nx = /^\d/.test(x);
    const ny = /^\d/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return pa.length - pb.length || (a < b ? -1 : a > b ? 1 : 0);
}

export type RemoteTag = { name: string; object: string; commit: string; annotated: boolean };

/**
 * `git ls-remote --tags` lines: `<sha>\trefs/tags/<name>` and, for an annotated tag, `<sha>\trefs/tags/<name>^{}` with the commit it points to.
 * A name that is not a safe tag name is counted in `skipped`.
 */
export function parseRemoteTags(text: string): { tags: RemoteTag[]; skipped: number } {
  const objects = new Map<string, string>();
  const peeled = new Map<string, string>();
  let skipped = 0;
  for (const line of text.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab !== 40) continue;
    const sha = line.slice(0, 40);
    const ref = line.slice(41);
    if (!SHA.test(sha) || !ref.startsWith('refs/tags/')) continue;
    const named = ref.slice('refs/tags/'.length);
    const isPeeled = named.endsWith('^{}');
    const name = isPeeled ? named.slice(0, -3) : named;
    if (!isSafeTagName(name)) {
      if (!isPeeled) skipped++;
      continue;
    }
    (isPeeled ? peeled : objects).set(name, sha);
  }
  const tags: RemoteTag[] = [];
  for (const [name, object] of objects) {
    const commit = peeled.get(name);
    tags.push({ name, object, commit: commit ?? object, annotated: commit !== undefined });
  }
  return { tags, skipped };
}

/** The tags with the newest version first, cut to `limit`. */
export function newestTags<T extends { name: string }>(
  tags: readonly T[],
  limit: number,
): { tags: T[]; truncated: boolean } {
  const sorted = [...tags].sort((a, b) => compareNatural(b.name, a.name));
  return { tags: sorted.slice(0, limit), truncated: sorted.length > limit };
}

export const TAG_REF_FORMAT =
  '%(refname)%1f%(objectname)%1f%(*objectname)%1f%(taggerdate:unix)%1f%(committerdate:unix)%1f%(*committerdate:unix)%1e';

const seconds = (value: string): number | null =>
  /^\d{1,12}$/.test(value) ? Number(value) * 1000 : null;

/** `git for-each-ref --format=TAG_REF_FORMAT refs/kiln/tags` records, keyed by tag name. */
export function parseTagRefs(
  text: string,
  prefix: string,
): Map<string, { object: string; commit: string; annotated: boolean; at: number | null }> {
  const out = new Map<
    string,
    { object: string; commit: string; annotated: boolean; at: number | null }
  >();
  for (const record of text.split('\x1e')) {
    const fields = record.replace(/^\n/, '').split('\x1f');
    if (fields.length !== 6) continue;
    const [ref, object, peeled, taggerAt, commitAt, peeledCommitAt] = fields as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    if (!ref.startsWith(prefix) || !SHA.test(object)) continue;
    const name = ref.slice(prefix.length);
    const annotated = SHA.test(peeled);
    out.set(name, {
      object,
      commit: annotated ? peeled : object,
      annotated,
      at: annotated ? (seconds(taggerAt) ?? seconds(peeledCommitAt)) : seconds(commitAt),
    });
  }
  return out;
}

/** The pretty format of `git log` for a range read: parents, sha, author, commit time, subject. */
export const LOG_FORMAT = '%x1e%H%x1f%P%x1f%an%x1f%ct%x1f%s';

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

type ParsedRecord = { commit: RangeCommit; parents: number; paths: string[] };

function parseRecords(text: string, cut: boolean): ParsedRecord[] {
  const records = text.split('\x1e').slice(1);
  if (cut) records.pop();
  const out: ParsedRecord[] = [];
  for (const record of records) {
    const newline = record.indexOf('\n');
    const header = newline === -1 ? record : record.slice(0, newline);
    const rest = newline === -1 ? '' : record.slice(newline + 1);
    const fields = header.split('\x1f');
    if (fields.length < 5) continue;
    const [sha, parents, author, time, ...subject] = fields as [
      string,
      string,
      string,
      string,
      ...string[],
    ];
    if (!SHA.test(sha)) continue;
    const parentCount = parents.trim() === '' ? 0 : parents.trim().split(' ').length;
    const paths = rest.split('\n').filter((l) => l.trim() !== '');
    out.push({
      parents: parentCount,
      paths,
      commit: {
        sha,
        author: clip(author.replace(/[\x00-\x1f\x7f]/g, ' ').trim(), MAX_AUTHOR),
        at: seconds(time),
        subject: clip(
          subject
            .join('\x1f')
            .replace(/[\x00-\x1f\x7f]/g, ' ')
            .trim(),
          MAX_SUBJECT,
        ),
        files: parentCount === 1 ? paths.length : null,
      },
    });
  }
  return out;
}

/**
 * Parses `git log --format=LOG_FORMAT --name-only` output. `files` is the number of path lines after the header; a merge commit (several parents,
 * which `--name-only` does not list) and a commit with no parent read (the oldest of a shallow range) have `files: null`. The last record is dropped
 * when `cut` (the output was cut by a size limit): it may be half a record.
 */
export function parseLog(text: string, cut = false): RangeCommit[] {
  return parseRecords(text, cut).map((r) => r.commit);
}

/** A path git printed that Kiln keeps: not quoted (git quotes a name with a control character, a quote or a backslash), not empty, at most 1000 characters. */
const keepPath = (p: string): boolean => p.length > 0 && p.length <= 1000 && !p.startsWith('"');

/**
 * `parseLog` with the paths each commit changed (up to `MAX_COMMIT_PATHS`). `paths` is null where `files` is null. Run with `-c core.quotePath=false`, so a name
 * with letters outside ASCII is printed as it is.
 */
export function parseLogWithPaths(text: string, cut = false): RangeFileCommit[] {
  return parseRecords(text, cut).map((r) => ({
    ...r.commit,
    paths: r.commit.files === null ? null : r.paths.filter(keepPath).slice(0, MAX_COMMIT_PATHS),
  }));
}

/** The paths of `git diff --name-only -z` output: sorted, safe ones only, cut at `MAX_RANGE_FILES`. `cut` says git's output itself was cut. */
export function parseNameList(
  text: string,
  cut: boolean,
): { files: string[]; total: number | null; truncated: boolean } {
  const all = text.split('\0').filter(keepPath);
  const files = all.slice(0, MAX_RANGE_FILES).sort();
  const truncated = cut || all.length > MAX_RANGE_FILES;
  return { files, total: cut ? null : all.length, truncated };
}

/** A commit of a path history (docs/adr/0078-custom-sources.md): the sha, the committer time and the subject, read to filter and then dropped. */
export type PathCommit = {
  sha: string;
  /** Epoch milliseconds (committer date); null when the source did not say. */
  at: number | null;
  /** Untrusted text, cut to `MAX_SUBJECT`. Kiln tests a filter on it and never stores it. */
  subject: string;
};

export type PathHistory = {
  branch: string;
  /** The paths asked for (folder prefixes), as passed to git or GitHub; empty: every commit of the branch. */
  paths: string[];
  /** Newest first, merge commits left out, at most `limit`. */
  commits: PathCommit[];
  /** There were more commits than `limit` (or than the source lists): the history read is a cut, newest first. */
  truncated: boolean;
  limit: number;
  /** Commits Kiln could not say anything about (the shallow boundary whose parent could not be fetched): left out, never guessed. */
  unknown: number;
  /** `shallow-since`: the read started at a date; `depth`: the whole history up to `limit` commits; `api`: GitHub's list. */
  mode: 'since' | 'depth' | 'api';
};

export const MAX_PATH_COMMITS = 5000;
export const MAX_SUBJECT_SHAS = 40;

/** A path prefix as git and GitHub take it: no trailing slash. Callers pass normalised folder prefixes (`docs-site/`). */
export const pathspecOf = (prefix: string): string => prefix.replace(/\/$/, '');

/** `git log --format=LOG_FORMAT --name-only` read as commits with the number of parents and the paths listed; keeps what the path history needs. */
export function parsePathLog(
  text: string,
  cut = false,
): { commit: PathCommit; parents: number; paths: string[] }[] {
  return parseRecords(text, cut).map((r) => ({
    commit: { sha: r.commit.sha, at: r.commit.at, subject: r.commit.subject },
    parents: r.parents,
    paths: r.paths.filter(keepPath),
  }));
}

/** The `parent` lines of a raw commit object (`git cat-file commit`): the parents git hides in a shallow range are still named in the object. */
export function parentsOfRawCommit(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line === '') break; // the header ends at the first empty line
    const m = /^parent ([0-9a-f]{40})$/.exec(line);
    if (m) out.push(m[1] as string);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The same two reads through the GitHub API (the fall back when there is no clone). Less exact: GitHub's compare gives at most 100 commits, no
// file counts and no date for a tag without one more request per tag.

/** What the API connector offers (`GithubRepoConnector`); a test fake implements the same methods. */
export type HistoryApi = {
  listTags(options?: {
    maxPages?: number;
    signal?: AbortSignal;
  }): Promise<{ tags: { name: string; sha: string }[]; truncated: boolean }>;
  getCommit?(
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ committedAt?: number; date?: number } | undefined>;
  compareCommits(
    base: string,
    head: string,
    options?: { limit?: number; signal?: AbortSignal },
  ): Promise<{
    totalCommits: number;
    truncated: boolean;
    commits: { sha: string; message: string; author?: string; date?: number }[];
  }>;
  /** The files that differ between two refs (GitHub lists at most 300), when the API connector can say. */
  compareFiles?(
    base: string,
    head: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ files: string[]; truncated: boolean }>;
};

/** How many tags get their date from one `getCommit` each (newest first); the others have a null date. */
export const API_DATE_LOOKUPS = 40;
/** The most commits GitHub's compare gives. */
export const API_RANGE_LIMIT = 100;

export async function datedTagsFromApi(
  api: HistoryApi,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<DatedTagList> {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? DEFAULT_TAG_LIMIT), 1),
    MAX_TAG_LIMIT,
  );
  const listed = await api.listTags({ ...(options.signal ? { signal: options.signal } : {}) });
  const safe = listed.tags.filter((t) => isSafeTagName(t.name) && SHA.test(t.sha));
  const { tags: chosen, truncated } = newestTags(safe, limit);
  const dated: DatedTag[] = chosen.map((t) => ({
    name: t.name,
    sha: t.sha,
    annotated: false,
    at: null,
  }));
  const lookup = api.getCommit;
  if (lookup) {
    const head = dated.slice(0, API_DATE_LOOKUPS);
    for (let i = 0; i < head.length; i += 4) {
      await Promise.all(
        head.slice(i, i + 4).map(async (tag) => {
          const commit = await lookup.call(api, tag.sha, options.signal).catch(() => undefined);
          const at = commit?.committedAt ?? commit?.date;
          tag.at = typeof at === 'number' ? at : null;
        }),
      );
    }
  }
  return {
    tags: dated,
    truncated: truncated || listed.truncated,
    skipped: listed.tags.length - safe.length,
  };
}

export async function rangeFromApi(
  api: HistoryApi,
  from: string,
  to: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<CommitRange> {
  checkTagName(from);
  checkTagName(to);
  if (from === to) throw new GithubError('invalid_input', 'A range needs two different tags.');
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? MAX_RANGE_COMMITS), 1),
    API_RANGE_LIMIT,
  );
  const compared = await api.compareCommits(from, to, {
    limit,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const commits: RangeCommit[] = [...compared.commits]
    .reverse()
    .slice(0, limit)
    .map((c) => ({
      sha: c.sha,
      author: clip((c.author ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim(), MAX_AUTHOR),
      at: typeof c.date === 'number' ? c.date : null,
      subject: clip(
        (c.message.split('\n')[0] ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim(),
        MAX_SUBJECT,
      ),
      files: null,
    }));
  const truncated = compared.truncated || compared.totalCommits > commits.length;
  return {
    from,
    to,
    fromSha: null,
    toSha: null,
    commits,
    total: compared.totalCommits,
    authors: truncated ? null : new Set(commits.map((c) => c.author)).size,
    files: null,
    truncated,
  };
}

/**
 * The files a release changed from GitHub's compare (the fall back when there is no clone): at most 300 files, the newest 100 commits, and no word on which
 * commit changed which file (`commitPaths: 'none'`, every commit's `paths` is null). The source says so; Kiln never guesses a commit for a file.
 */
export async function rangeFilesFromApi(
  api: HistoryApi,
  from: string,
  to: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<RangeFiles> {
  const range = await rangeFromApi(api, from, to, options);
  let files: string[] = [];
  let filesTruncated = true;
  let filesTotal: number | null = null;
  if (api.compareFiles) {
    const listed = await api.compareFiles(from, to, {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    files = listed.files.filter(keepPath).slice(0, MAX_RANGE_FILES).sort();
    filesTruncated = listed.truncated;
    filesTotal = listed.truncated ? null : files.length;
  }
  return {
    from,
    to,
    fromSha: range.fromSha,
    toSha: range.toSha,
    files,
    filesTotal,
    filesTruncated,
    commits: range.commits.map((c) => ({ ...c, paths: null })),
    total: range.total,
    commitsTruncated: range.truncated,
    commitPaths: 'none',
  };
}

/** What the API connector offers for a path history (`GithubRepoConnector.listCommits`); a test fake implements the same method. */
export type PathHistoryApi = {
  listCommits(options: {
    branch?: string;
    path?: string;
    since?: number;
    maxPages?: number;
    signal?: AbortSignal;
  }): Promise<{
    commits: {
      sha: string;
      message: string;
      committedAt?: number;
      date?: number;
      parents: number;
    }[];
    truncated: boolean;
  }>;
};

/**
 * The same read through the GitHub API (the fall back when there is no clone), one list per path prefix (GitHub takes one `path` at a time) merged by sha, or
 * one list of the branch when there is no path. Merge commits are left out. Less exact than a clone and says so: `mode: 'api'`, at most `maxPages` pages of 100
 * per list, a path prefix is tried as GitHub understands a path (a folder name, no trailing slash), and the cap is on the merged list. Not tried against real GitHub.
 */
export async function pathHistoryFromApi(
  api: PathHistoryApi,
  input: {
    branch: string;
    paths: string[];
    since: number | null;
    limit: number;
    signal?: AbortSignal;
  },
): Promise<PathHistory> {
  const limit = Math.min(Math.max(Math.trunc(input.limit), 1), MAX_PATH_COMMITS);
  const maxPages = Math.max(1, Math.ceil(limit / 100));
  const lists = input.paths.length > 0 ? input.paths.map((p) => pathspecOf(p)) : [undefined];
  const byShaMap = new Map<string, PathCommit>();
  let truncated = false;
  for (const path of lists) {
    const read = await api.listCommits({
      branch: input.branch,
      ...(path !== undefined ? { path } : {}),
      ...(input.since !== null ? { since: input.since } : {}),
      maxPages,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    truncated = truncated || read.truncated;
    for (const c of read.commits) {
      if (c.parents > 1 || !SHA.test(c.sha) || byShaMap.has(c.sha.toLowerCase())) continue;
      byShaMap.set(c.sha.toLowerCase(), {
        sha: c.sha.toLowerCase(),
        at: c.committedAt ?? c.date ?? null,
        subject: clip(
          (c.message.split('\n')[0] ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim(),
          MAX_SUBJECT,
        ),
      });
    }
  }
  const all = [...byShaMap.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return {
    branch: input.branch,
    paths: input.paths,
    commits: all.slice(0, limit),
    truncated: truncated || all.length > limit,
    limit,
    unknown: 0,
    mode: 'api',
  };
}
