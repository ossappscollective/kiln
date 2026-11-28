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

export const MAX_AUTHOR = 100;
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

/**
 * Parses `git log --format=LOG_FORMAT --name-only` output. `files` is the number of path lines after the header; a merge commit (several parents,
 * which `--name-only` does not list) and a commit with no parent read (the oldest of a shallow range) have `files: null`. The last record is dropped
 * when `cut` (the output was cut by a size limit): it may be half a record.
 */
export function parseLog(text: string, cut = false): RangeCommit[] {
  const records = text.split('\x1e').slice(1);
  if (cut) records.pop();
  const out: RangeCommit[] = [];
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
    const files = rest.split('\n').filter((l) => l.trim() !== '').length;
    out.push({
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
      files: parentCount === 1 ? files : null,
    });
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
