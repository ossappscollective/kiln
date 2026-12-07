import {
  type CommitRange,
  type DatedTagList,
  datedTagsFromApi,
  type HistoryApi,
  type PathHistory,
  type RangeFiles,
  rangeFilesFromApi,
  rangeFromApi,
} from '@kiln/connectors';
import type { ActorType } from '@kiln/core';
import { isCloneBacked } from '../../services/clone-reads.ts';
import {
  type Failure,
  githubFailure,
  type Outcome,
  openConnectorForRepository,
  type RepoContext,
  type Repository,
  withTimeout,
} from '../../services/repositories.ts';
import { timedCache } from '../../services/timed-cache.ts';

/**
 * Where the tags and the commits of a release are read from (docs/adr/0073-release-identity.md): the local clone first (a managed clone of the
 * GitHub repository, or the folder a person attached), the GitHub API only when there is no clone or it cannot be used. One read of the
 * repository per purpose `release.history` (audited as `credential.use`). Read only: nothing is checked out, pushed or stored. The tags are
 * kept in memory for a minute and a range of two commits for ten (a range between two fixed commits does not change).
 */

type Actor = { type: ActorType; id: string };

/** `clone`: read from a local clone. `github`: asked from the GitHub API (no clone, or the clone could not be used for this request). */
export type HistorySource = 'clone' | 'github';

export const TAGS_TTL_MS = 60_000;
export const RANGE_TTL_MS = 10 * 60_000;

const hostRead = (name: string, why: string) => ({
  name: `release_links.${name}`,
  owner: 'modules/release-links/history.ts',
  invalidatedBy: [] as const,
  why,
  keys: 'all' as const,
});
const tagsCache = timedCache<{ source: HistorySource; list: DatedTagList }>(
  TAGS_TTL_MS,
  100,
  hostRead(
    'tags',
    'The tags of a repository keyed by repository: no app event changes them; they expire by their short TTL.',
  ),
);
const rangeCache = timedCache<{ source: HistorySource; range: CommitRange }>(
  RANGE_TTL_MS,
  200,
  hostRead(
    'range',
    'The commits between two tags keyed by repository, tag names and the commits they pointed to: the content does not change.',
  ),
);

const filesCache = timedCache<{ source: HistorySource; range: RangeFiles }>(
  RANGE_TTL_MS,
  100,
  hostRead(
    'range_files',
    'The files and per commit paths between two tags keyed by repository, tag names and the commits they pointed to: the content does not change. In memory only, never stored (docs/adr/0076-suspects.md).',
  ),
);

export function clearHistoryCaches(): void {
  tagsCache.clear();
  rangeCache.clear();
  filesCache.clear();
}

/** The reads, whichever way the repository is opened (a clone-backed client, an API connector or a test fake). */
export type HistoryClient = {
  listDatedTags?: (options: { limit?: number; signal?: AbortSignal }) => Promise<DatedTagList>;
  readCommitRange?: (
    from: string,
    to: string,
    options: { limit?: number; signal?: AbortSignal },
  ) => Promise<CommitRange>;
  readRangeFiles?: (
    from: string,
    to: string,
    options: { limit?: number; signal?: AbortSignal },
  ) => Promise<RangeFiles>;
  /** Custom sources (docs/adr/0078-custom-sources.md): the commits of folders and the subject of a commit. */
  readPathHistory?: (options: {
    paths: readonly string[];
    branch?: string;
    since?: string | null;
    limit?: number;
    signal?: AbortSignal;
  }) => Promise<PathHistory>;
  readCommitSubjects?: (
    shas: readonly string[],
    options?: { signal?: AbortSignal },
  ) => Promise<Map<string, string>>;
};

export async function open(
  ctx: RepoContext,
  workspaceId: string,
  repository: Repository,
  actor: Actor,
  purpose = 'release.history',
): Promise<
  Outcome<{ client: HistoryClient & Partial<HistoryApi>; secret: string; viaClone: () => boolean }>
> {
  const opened = await openConnectorForRepository(ctx, workspaceId, repository, actor, purpose);
  if (!opened.ok) return opened;
  const client = opened.connector as unknown as HistoryClient & Partial<HistoryApi>;
  return {
    ok: true,
    client,
    secret: opened.secret,
    // Known after the call: a clone-backed client lists the reads that fell back to the API.
    viaClone: () =>
      isCloneBacked(opened.connector) && opened.connector.reads.fallbacks.length === 0,
  };
}

export async function guarded<T>(
  ctx: RepoContext,
  secret: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<{ ok: true; value: T } | Failure> {
  const controller = new AbortController();
  try {
    return {
      ok: true,
      value: await withTimeout(work(controller.signal), ctx.timeoutMs, () => controller.abort()),
    };
  } catch (error) {
    return githubFailure(error, secret);
  }
}

export async function readTags(
  ctx: RepoContext,
  workspaceId: string,
  repository: Repository,
  actor: Actor,
): Promise<Outcome<{ source: HistorySource; list: DatedTagList }>> {
  const key = `${workspaceId}|${repository.id}`;
  const hit = tagsCache.get(key, ctx.now());
  if (hit) return { ok: true, ...hit };
  const opened = await open(ctx, workspaceId, repository, actor);
  if (!opened.ok) return opened;
  const { client } = opened;
  const read = await guarded(ctx, opened.secret, (signal) =>
    client.listDatedTags
      ? client.listDatedTags({ signal })
      : datedTagsFromApi(client as HistoryApi, { signal }),
  );
  if (!read.ok) return read;
  const value = {
    source: opened.viaClone() ? ('clone' as const) : ('github' as const),
    list: read.value,
  };
  tagsCache.set(key, value, ctx.now());
  return { ok: true, ...value };
}

export async function readRange(
  ctx: RepoContext,
  workspaceId: string,
  repository: Repository,
  actor: Actor,
  input: { from: { name: string; sha: string }; to: { name: string; sha: string }; limit: number },
): Promise<Outcome<{ source: HistorySource; range: CommitRange }>> {
  const key = [
    workspaceId,
    repository.id,
    input.from.name,
    input.from.sha,
    input.to.name,
    input.to.sha,
    input.limit,
  ].join('|');
  const hit = rangeCache.get(key, ctx.now());
  if (hit) return { ok: true, ...hit };
  const opened = await open(ctx, workspaceId, repository, actor);
  if (!opened.ok) return opened;
  const { client } = opened;
  const read = await guarded(ctx, opened.secret, (signal) =>
    client.readCommitRange
      ? client.readCommitRange(input.from.name, input.to.name, { limit: input.limit, signal })
      : rangeFromApi(client as HistoryApi, input.from.name, input.to.name, {
          limit: input.limit,
          signal,
        }),
  );
  if (!read.ok) return read;
  const value = {
    source: opened.viaClone() ? ('clone' as const) : ('github' as const),
    range: read.value,
  };
  rangeCache.set(key, value, ctx.now());
  return { ok: true, ...value };
}

/**
 * The files a release changed and the commit that changed each (docs/adr/0076-suspects.md): the clone's `git diff --name-only` and `git log --name-only`, else
 * GitHub's compare (at most 300 files, the newest 100 commits, no word on which commit changed which file: `commitPaths: 'none'`). Read when asked, kept in memory
 * for ten minutes (two fixed commits do not change), never stored.
 */
export async function readRangeFiles(
  ctx: RepoContext,
  workspaceId: string,
  repository: Repository,
  actor: Actor,
  input: { from: { name: string; sha: string }; to: { name: string; sha: string }; limit: number },
): Promise<Outcome<{ source: HistorySource; range: RangeFiles }>> {
  const key = [
    workspaceId,
    repository.id,
    input.from.name,
    input.from.sha,
    input.to.name,
    input.to.sha,
    input.limit,
  ].join('|');
  const hit = filesCache.get(key, ctx.now());
  if (hit) return { ok: true, ...hit };
  const opened = await open(ctx, workspaceId, repository, actor);
  if (!opened.ok) return opened;
  const { client } = opened;
  const read = await guarded(ctx, opened.secret, (signal) =>
    client.readRangeFiles
      ? client.readRangeFiles(input.from.name, input.to.name, { limit: input.limit, signal })
      : rangeFilesFromApi(client as HistoryApi, input.from.name, input.to.name, {
          limit: input.limit,
          signal,
        }),
  );
  if (!read.ok) return read;
  const value = {
    source: opened.viaClone() ? ('clone' as const) : ('github' as const),
    range: read.value,
  };
  filesCache.set(key, value, ctx.now());
  return { ok: true, ...value };
}
