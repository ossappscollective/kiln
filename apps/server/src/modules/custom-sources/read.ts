import {
  FeedError,
  GithubError,
  type ParsedFeed,
  type PathHistory,
  type PathHistoryApi,
  parseFeed,
  pathHistoryFromApi,
} from '@kiln/connectors';
import {
  CUSTOM_LIMITS,
  type CustomErrorCode,
  commitQualifies,
  dateToDay,
  type FeedConfig,
  type GitPathConfig,
  type IncomingMark,
  type JsonUrlConfig,
  parseJsonPath,
  readJsonNumber,
  type SyncPlan,
} from '@kiln/core';
import { LocalReadError } from '../../services/clone-reads.ts';
import {
  getRepository,
  isTimeoutError,
  type RepoContext,
  type Repository,
  withTimeout,
} from '../../services/repositories.ts';
import { type Exchange, type SafeGetResult, safeGet } from '../../services/safe-fetch.ts';
import type { Resolver } from '../../services/webhook-transport.ts';
import { type HistorySource, open } from '../release-links/history.ts';
import type { SyncState } from './store.ts';

/**
 * Reading the outside (docs/adr/0078-custom-sources.md): the commits of a git source and the items of a feed, as marks the sync can store. Read only; nothing is
 * stored here and nothing is written to a repository. A commit's subject is used to run the subject filter and dropped: a mark keeps the sha and the time.
 */

type Actor = { type: 'system' | 'user' | 'token'; id: string };

/** Runs a read of the repository under the request's time limit; whatever it throws is left to `failureOf` (a code, never the text). */
async function limited<T>(ctx: RepoContext, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return withTimeout(work(controller.signal), ctx.timeoutMs, () => controller.abort());
}

export type ReadFailure = { ok: false; code: CustomErrorCode };

const failureOf = (error: unknown): ReadFailure => {
  if (isTimeoutError(error)) return { ok: false, code: 'timeout' };
  // A local checkout that cannot be read says why, with a code of its own.
  if (error instanceof LocalReadError)
    return {
      ok: false,
      code:
        error.code === 'local_branch_missing'
          ? 'branch_missing'
          : error.code === 'local_missing'
            ? 'repository_missing'
            : 'repository_unreadable',
    };
  if (error instanceof GithubError) {
    if (error.kind === 'rate_limited') return { ok: false, code: 'rate_limited' };
    if (error.kind === 'not_found') {
      const reason = (error as { reason?: string }).reason;
      return {
        ok: false,
        code: reason === 'ref_missing' ? 'branch_missing' : 'repository_missing',
      };
    }
    if (error.kind === 'auth' || error.kind === 'forbidden')
      return { ok: false, code: 'repository_unreadable' };
    return { ok: false, code: 'git_failed' };
  }
  return { ok: false, code: 'unexpected' };
};

// ---------------------------------------------------------------------------------------------
// Git

export type GitRead =
  | {
      ok: true;
      marks: IncomingMark[];
      /** `clone`: read from a local clone; `github`: from the API (less exact). */
      source: HistorySource;
      /** The history was cut by a cap (the newest commits are in; older ones are not). */
      truncated: boolean;
      cap: number;
      /** Commits git could not say anything about (left out, never guessed). */
      unknown: number;
      /** Commits read before the subject filter. */
      scanned: number;
      repository: { id: string; name: string };
      /** The oldest day read, when the read was cut: older stored marks are out of reach, not gone. */
      oldestDay: string | null;
      /** The newest commits with their subjects, only when asked (`sample`): for a dry run's answer, never stored. Untrusted text. */
      samples: { ref: string; day: string; subject: string }[];
    }
  | ReadFailure;

/** The repository a git source reads: the one named in its config, else the app's own linked one. */
export async function sourceRepository(
  ctx: RepoContext,
  workspaceId: string,
  appRepositoryId: string | null,
  config: GitPathConfig,
): Promise<Repository | undefined> {
  const id = config.repositoryId ?? appRepositoryId;
  return id ? getRepository(ctx.db, workspaceId, id) : undefined;
}

export async function readGit(
  ctx: RepoContext,
  input: {
    workspaceId: string;
    appRepositoryId: string | null;
    config: GitPathConfig;
    plan: SyncPlan;
    actor: Actor;
    /** A smaller cap than the plan's (a dry run). */
    limit?: number;
    /** Keep the subjects of this many newest commits that passed the filter (a dry run shows what would be imported). */
    sample?: number;
  },
): Promise<GitRead> {
  const { config, plan } = input;
  if (plan.mode === 'none') return { ok: false, code: 'unexpected' };
  if (!config.repositoryId && !input.appRepositoryId) return { ok: false, code: 'no_repository' };
  const repository = await sourceRepository(ctx, input.workspaceId, input.appRepositoryId, config);
  if (!repository) return { ok: false, code: 'repository_missing' };
  const opened = await open(ctx, input.workspaceId, repository, input.actor, 'custom_sources.read');
  if (!opened.ok) return { ok: false, code: 'repository_unreadable' };
  const { client } = opened;
  const cap = Math.min(
    input.limit ?? Number.POSITIVE_INFINITY,
    plan.mode === 'full' ? CUSTOM_LIMITS.gitFirstCommits : CUSTOM_LIMITS.gitCommits,
  );
  let history: PathHistory;
  try {
    history = await limited(ctx, (signal) =>
      client.readPathHistory
        ? client.readPathHistory({
            paths: config.paths,
            ...(config.branch ? { branch: config.branch } : {}),
            since: plan.mode === 'window' ? plan.from : null,
            limit: cap,
            signal,
          })
        : // No clone and no clone-backed client (KILN_READS=api): GitHub's commit list, one request per folder.
          pathHistoryFromApi(client as unknown as PathHistoryApi, {
            branch: config.branch ?? repository.defaultBranch,
            paths: config.paths,
            since: plan.mode === 'window' ? Date.parse(`${plan.from}T00:00:00Z`) : null,
            limit: cap,
            signal,
          }),
    );
  } catch (error) {
    return failureOf(error);
  }
  const source: HistorySource = opened.viaClone() ? 'clone' : 'github';
  const marks: IncomingMark[] = [];
  const samples: { ref: string; day: string; subject: string }[] = [];
  for (const c of history.commits) {
    if (c.at === null) continue;
    // The paths were applied by git or by GitHub (`files: null`); the subject is tested here and then forgotten.
    if (!commitQualifies({ files: null, subject: c.subject }, config)) continue;
    const day = dateToDay(c.at);
    marks.push({ ref: c.sha, day, at: c.at, title: null, url: null, label: null });
    if (samples.length < (input.sample ?? 0)) samples.push({ ref: c.sha, day, subject: c.subject });
  }
  const last = history.commits[history.commits.length - 1];
  return {
    ok: true,
    marks,
    source,
    truncated: history.truncated,
    cap,
    unknown: history.unknown,
    scanned: history.commits.length,
    repository: { id: repository.id, name: repository.name },
    oldestDay: history.truncated && last?.at != null ? dateToDay(last.at) : null,
    samples,
  };
}

/** The subjects of some commits of a git source's repository, read when someone opens a mark (never stored). Missing ones are absent. */
export async function readSubjects(
  ctx: RepoContext,
  input: {
    workspaceId: string;
    appRepositoryId: string | null;
    config: GitPathConfig;
    shas: readonly string[];
    actor: Actor;
  },
): Promise<{ ok: true; subjects: Map<string, string> } | ReadFailure> {
  const repository = await sourceRepository(
    ctx,
    input.workspaceId,
    input.appRepositoryId,
    input.config,
  );
  if (!repository) return { ok: false, code: 'repository_missing' };
  const opened = await open(ctx, input.workspaceId, repository, input.actor, 'custom_sources.read');
  if (!opened.ok) return { ok: false, code: 'repository_unreadable' };
  const { client } = opened;
  try {
    const subjects = await limited(ctx, async (signal) => {
      if (client.readCommitSubjects) return client.readCommitSubjects(input.shas, { signal });
      // No clone-backed client: one GitHub request per commit (at most 40).
      const out = new Map<string, string>();
      const api = client as unknown as {
        getCommit?: (ref: string, signal?: AbortSignal) => Promise<{ message: string } | undefined>;
      };
      for (const sha of [...new Set(input.shas)].slice(0, 40)) {
        const commit = await api.getCommit?.(sha, signal).catch(() => undefined);
        const line = (commit?.message ?? '').split('\n')[0]?.trim();
        if (line) out.set(sha, line.slice(0, 200));
      }
      return out;
    });
    return { ok: true, subjects };
  } catch (error) {
    return failureOf(error);
  }
}

// ---------------------------------------------------------------------------------------------
// Feed

/**
 * The network of the feed reader (and of the JSON reader, which goes through the same guard). A feed address is chosen by a person (or comes from a CSV or a token that can write sources), so it goes through the same
 * SSRF-safe GET as every other outbound address chosen from outside (services/safe-fetch.ts, docs/adr/0078-custom-sources.md): https only, the host is resolved
 * here and every address must be public, the connection goes to the checked address, at most `feedRedirects` redirects each fully re-checked, the answer is read
 * up to `feedBytes` and a longer one is a failure, the whole call has a time limit, no cookie and no credential is sent. A private address is never allowed.
 */
export type FeedNet = {
  resolve?: Resolver | undefined;
  exchange?: Exchange | undefined;
  timeoutMs?: number | undefined;
};

export const FEED_USER_AGENT = 'Kiln feed reader (+https://github.com/akylas/kiln)';

/** A failed outbound read as the code of the reader that made it (`feed_blocked`, `json_too_large`...): never the text of an error, never an address. */
function netFailure(
  reader: 'feed' | 'json',
  got: Extract<SafeGetResult, { ok: false }>,
): ReadFailure {
  const reason =
    got.kind === 'blocked' || got.kind === 'dns'
      ? got.transient
        ? ('unreachable' as const)
        : ('blocked' as const)
      : got.kind === 'too_large'
        ? ('too_large' as const)
        : got.kind === 'redirect'
          ? ('redirect' as const)
          : got.kind === 'status'
            ? ('status' as const)
            : ('unreachable' as const);
  return { ok: false, code: `${reader}_${reason}` };
}

export type FeedRead =
  | {
      ok: true;
      /** `null`: the feed has not changed since the validators sent (a 304): nothing to read. */
      feed: ParsedFeed | null;
      state: SyncState;
    }
  | ReadFailure;

export async function readFeed(
  net: FeedNet,
  config: FeedConfig,
  state: SyncState,
): Promise<FeedRead> {
  const conditional: Record<string, string> = {};
  if (state.etag) conditional['if-none-match'] = state.etag;
  else if (state.lastModified) conditional['if-modified-since'] = state.lastModified;
  const got = await safeGet(config.url, {
    allowHost: () => true,
    maxBytes: CUSTOM_LIMITS.feedBytes,
    maxRedirects: CUSTOM_LIMITS.feedRedirects,
    timeoutMs: net.timeoutMs ?? 15_000,
    accept: 'application/atom+xml, application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
    userAgent: FEED_USER_AGENT,
    headers: conditional,
    returnHeaders: true,
    acceptNotModified: true,
    ...(net.resolve ? { resolve: net.resolve } : {}),
    ...(net.exchange ? { exchange: net.exchange } : {}),
  });
  if (!got.ok) return netFailure('feed', got);
  if (got.status === 304) return { ok: true, feed: null, state };
  let feed: ParsedFeed;
  try {
    feed = parseFeed(new TextDecoder('utf-8', { fatal: false }).decode(got.body), {
      maxItems: CUSTOM_LIMITS.feedItems,
    });
  } catch (error) {
    if (error instanceof FeedError)
      return { ok: false, code: error.code === 'too_large' ? 'feed_too_large' : 'feed_not_a_feed' };
    throw error;
  }
  const next: SyncState = {};
  const etag = got.headers?.etag;
  const lastModified = got.headers?.['last-modified'];
  if (etag && etag.length <= 200) next.etag = etag;
  if (lastModified && lastModified.length <= 100) next.lastModified = lastModified;
  return { ok: true, feed, state: next };
}

/** A feed item as a mark: the guid is the reference, the title is outside text (cleaned by the caller). */
export function feedMarks(feed: ParsedFeed): IncomingMark[] {
  return feed.items.map((i) => ({
    ref: i.guid,
    day: i.day,
    at: i.at,
    title: i.title,
    url: i.link,
    label: null,
  }));
}

// ---------------------------------------------------------------------------------------------
// A JSON address (docs/adr/0083-custom-series.md)

export const JSON_USER_AGENT = 'Kiln JSON reader (+https://github.com/akylas/kiln)';

export type JsonRead = { ok: true; value: number } | ReadFailure;

/**
 * Reads ONE number from a public JSON address, through the same outbound guard as the feed reader (`FeedNet`: https only, every address public, the connection goes
 * to the checked address, at most `jsonRedirects` redirects each re-checked, no cookie or credential, `jsonBytes` at most and a longer answer is a failure, a time
 * limit). The path is the dot path of the config (keys and array indexes only, never code). Every failure is a code.
 */
export async function readJsonUrl(net: FeedNet, config: JsonUrlConfig): Promise<JsonRead> {
  // A stored config was checked on the way in; a path that is not one is read as a path that leads nowhere.
  const path = parseJsonPath(config.path);
  if (path === null) return { ok: false, code: 'json_path_missing' };
  const got = await safeGet(config.url, {
    allowHost: () => true,
    maxBytes: CUSTOM_LIMITS.jsonBytes,
    maxRedirects: CUSTOM_LIMITS.jsonRedirects,
    timeoutMs: net.timeoutMs ?? 15_000,
    accept: 'application/json',
    userAgent: JSON_USER_AGENT,
    ...(net.resolve ? { resolve: net.resolve } : {}),
    ...(net.exchange ? { exchange: net.exchange } : {}),
  });
  if (!got.ok) return netFailure('json', got);
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(got.body));
  } catch {
    return { ok: false, code: 'json_not_json' };
  }
  const read = readJsonNumber(document, path);
  return read.ok ? read : { ok: false, code: read.code };
}
