import { compareNatural, type DatedTag, type RangeCommit } from '@kiln/connectors';
import {
  type ActorType,
  compilePatterns,
  type DateSource,
  type IdentityRelease,
  isCommitSha,
  isTagName,
  type LinkConfidence,
  type LinkSource,
  type Proposal,
  type ReleaseLinkRule,
  releaseDay,
  resolveReleases,
  type StoredConfidence,
  type TimelineEvent,
  type Unmatched,
} from '@kiln/core';
import type { Database, Sql } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import { getApp, listAppReleases, type ManagedApp } from '../../services/apps.ts';
import { recordAudit } from '../../services/audit.ts';
import {
  type Failure,
  failure,
  getRepository,
  type RepoContext,
  type Repository,
} from '../../services/repositories.ts';
import { effectiveConventions, listConventions } from '../ci/conventions.ts';
import { type HistorySource, readRange, readTags } from './history.ts';
import {
  countLinks,
  datedLinks,
  deleteLink,
  getLink,
  getLinkByTag,
  listLinks,
  MAX_LINKS_PER_APP,
  type StoredLink,
  saveLink,
} from './store.ts';

/**
 * Release links of an app (docs/api/release-links.md, docs/adr/0073-release-identity.md): which store version, build, git tag and commit are one
 * release. The naming rules (`resolveReleases` in `@kiln/core`) PROPOSE; a person confirms, fixes or removes. Nothing here writes to a store, to
 * git or to a repository, and no commit text is stored: the commits of a release are read from the clone (GitHub as the fall back) when asked for.
 * The server sends codes, never sentences.
 */

export type ReleaseLinksContext = { db: Database; now: () => number; repo: RepoContext };
type Actor = { type: ActorType; id: string };

/** The most release rows one answer lists (newest version first). */
export const MAX_ROWS = 400;
/** The most commits one commit read returns. */
export const MAX_COMMITS = 200;

const SOURCE_VERSIONS = new Set(['live', 'rolling_out', 'halted']);

// ---------------------------------------------------------------------------------------------
// What the store says

export type StoreRelease = {
  version: string;
  /** The build number (Apple) or version codes joined by a comma (Google Play). */
  build: string | null;
  /** A real release date the store API gave (epoch milliseconds), the earliest over the rows of the version. Null when the store gave none. */
  storeAt: number | null;
  /** When Kiln first saw the release live (epoch milliseconds): a lower bound, not a release date. Null when it was never seen live. */
  firstSeenAt: number | null;
};

/** The released versions of an app record (live, rolling out or halted), one per version, with the store's release date and the day it was first seen live. */
export async function storeReleases(
  db: Database,
  workspaceId: string,
  appId: string,
): Promise<StoreRelease[]> {
  const rows = await listAppReleases(db, workspaceId, appId);
  const byVersion = new Map<
    string,
    { builds: string[]; storeAt: number | null; firstSeenAt: number | null }
  >();
  for (const r of rows) {
    if (r.status === null || !SOURCE_VERSIONS.has(r.status)) continue;
    const entry = byVersion.get(r.version) ?? { builds: [], storeAt: null, firstSeenAt: null };
    for (const b of r.versionCodes ?? (r.build ? [r.build] : []))
      if (b !== '' && entry.builds.indexOf(b) === -1) entry.builds.push(b);
    if (r.status === 'live' || r.status === 'rolling_out') {
      const seen = r.statusSince ?? r.syncedAt;
      entry.firstSeenAt = entry.firstSeenAt === null ? seen : Math.min(entry.firstSeenAt, seen);
      if (r.releasedAt !== null)
        entry.storeAt =
          entry.storeAt === null ? r.releasedAt : Math.min(entry.storeAt, r.releasedAt);
    }
    byVersion.set(r.version, entry);
  }
  return [...byVersion.entries()]
    .map(([version, e]) => ({
      version,
      build: e.builds.length > 0 ? e.builds.join(',') : null,
      storeAt: e.storeAt,
      firstSeenAt: e.firstSeenAt,
    }))
    .sort((a, b) => compareNatural(b.version, a.version));
}

/** The commit CI recorded for each build of the app (`build_links.head_sha`): ids only. */
async function buildShas(db: Database, workspaceId: string, app: ManagedApp) {
  const rows = await db.query(
    'SELECT build_number, head_sha FROM build_links WHERE workspace_id = ? AND app_id = ? AND platform = ?',
    [workspaceId, app.id, app.platform],
  );
  return rows.map((r) => ({
    buildNumber: String(r.build_number),
    sha: r.head_sha ? String(r.head_sha).toLowerCase() : null,
  }));
}

// ---------------------------------------------------------------------------------------------
// Reading the repository and resolving

type Tags = { source: HistorySource; tags: DatedTag[]; truncated: boolean; skipped: number };

type RepositoryState =
  | { state: 'not_connected' }
  | { state: 'unreadable'; repository: Repository; error: string }
  | { state: 'connected'; repository: Repository; read: Tags };

async function openRepository(
  ctx: ReleaseLinksContext,
  workspaceId: string,
  app: ManagedApp,
  actor: Actor,
): Promise<RepositoryState> {
  if (!app.repositoryId) return { state: 'not_connected' };
  const repository = await getRepository(ctx.db, workspaceId, app.repositoryId);
  if (!repository) return { state: 'not_connected' };
  const read = await readTags(ctx.repo, workspaceId, repository, actor);
  if (!read.ok)
    return { state: 'unreadable', repository, error: String(read.body.error ?? 'unreadable') };
  return {
    state: 'connected',
    repository,
    read: {
      source: read.source,
      tags: read.list.tags,
      truncated: read.list.truncated,
      skipped: read.list.skipped,
    },
  };
}

type Resolved = {
  releases: StoreRelease[];
  stored: StoredLink[];
  repo: RepositoryState;
  proposals: Map<string, Proposal>;
  unmatched: Map<string, Unmatched>;
};

async function resolve(
  ctx: ReleaseLinksContext,
  workspaceId: string,
  app: ManagedApp,
  actor: Actor,
): Promise<Resolved> {
  const [releases, stored, repo] = await Promise.all([
    storeReleases(ctx.db, workspaceId, app.id),
    listLinks(ctx.db, workspaceId, app.id, app.platform),
    openRepository(ctx, workspaceId, app, actor),
  ]);
  const proposals = new Map<string, Proposal>();
  const unmatched = new Map<string, Unmatched>();
  if (repo.state === 'connected') {
    const conventions = effectiveConventions(
      await listConventions(ctx.db, workspaceId, repo.repository.id),
      app.id,
    );
    const resolution = resolveReleases({
      platform: app.platform,
      bundleId: app.identifier,
      appName: app.name,
      releases: releases.map((r): IdentityRelease => ({ version: r.version, build: r.build })),
      tags: repo.read.tags.map((t) => ({ name: t.name, sha: t.sha, at: t.at })),
      builds: await buildShas(ctx.db, workspaceId, app),
      patterns: compilePatterns(conventions.tagPatterns, {
        kind: 'tag',
        prefix: conventions.prefix,
      }),
      person: stored
        .filter((l) => l.source === 'person')
        .map((l) => ({ version: l.version, gitTag: l.gitTag })),
    });
    for (const p of resolution.proposals) proposals.set(p.version, p);
    for (const u of resolution.unmatched) unmatched.set(u.version, u);
  }
  return { releases, stored, repo, proposals, unmatched };
}

// ---------------------------------------------------------------------------------------------
// The list

export type LinkView = {
  id: string;
  buildNumber: string | null;
  gitTag: string | null;
  commitSha: string | null;
  tagAt: number | null;
  source: LinkSource;
  rule: ReleaseLinkRule | null;
  confidence: StoredConfidence;
  updatedAt: number;
  /** The tag points to another commit now than when the link was made. */
  tagMoved: boolean;
  /** The tag is not in the repository's tags any more (only said when the whole tag list was read). */
  tagMissing: boolean;
};

export type ProposalView = {
  buildNumber: string | null;
  gitTag: string;
  commitSha: string;
  tagAt: number | null;
  rule: ReleaseLinkRule;
  confidence: LinkConfidence;
  alsoTags: string[];
};

export type ReleaseRow = {
  version: string;
  /** False for a link a person made for a version the store does not list (an older release). */
  inStore: boolean;
  build: string | null;
  /** `linked`: a stored link. `proposed`: a rule proposes one. `unmatched`: nothing fits (or no repository to look in). */
  state: 'linked' | 'proposed' | 'unmatched';
  link: LinkView | null;
  proposal: ProposalView | null;
  unmatched: {
    reason: Unmatched['reason'] | 'no_repository' | 'unreadable';
    tags: string[];
  } | null;
  /**
   * The day of the release and where it came from, in this order: the store's own release date, the git tag, the day Kiln first saw the version live
   * (`first_seen`, `approximate`: a lower bound, never shown as a real date). Null when nothing dates it.
   */
  date: { day: string; source: DateSource; approximate: boolean } | null;
};

/** A release day with the flag that says it is approximate: only the day Kiln first saw a version is. */
const dated = (day: { day: string; source: DateSource } | null): ReleaseRow['date'] =>
  day ? { ...day, approximate: day.source === 'first_seen' } : null;

export async function listReleaseLinks(
  ctx: ReleaseLinksContext,
  input: { workspaceId: string; appId: string; actor: Actor },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const r = await resolve(ctx, input.workspaceId, app, input.actor);
  const live =
    r.repo.state === 'connected' ? new Map(r.repo.read.tags.map((t) => [t.name, t])) : null;
  const complete = r.repo.state === 'connected' && !r.repo.read.truncated;
  const storedBy = new Map(r.stored.map((l) => [l.version, l]));
  const inStore = new Set(r.releases.map((x) => x.version));
  const versions = [
    ...r.releases.map((x) => ({
      version: x.version,
      build: x.build,
      storeAt: x.storeAt,
      firstSeenAt: x.firstSeenAt,
      inStore: true,
    })),
    ...r.stored
      .filter((l) => !inStore.has(l.version))
      .map((l) => ({
        version: l.version,
        build: l.buildNumber,
        storeAt: null,
        firstSeenAt: null,
        inStore: false,
      })),
  ].sort((a, b) => compareNatural(b.version, a.version));

  const rows: ReleaseRow[] = versions.slice(0, MAX_ROWS).map((v) => {
    const stored = storedBy.get(v.version);
    const proposal = r.proposals.get(v.version);
    const unmatched = r.unmatched.get(v.version);
    const link: LinkView | null = stored
      ? {
          id: stored.id,
          buildNumber: stored.buildNumber,
          gitTag: stored.gitTag,
          commitSha: stored.commitSha,
          tagAt: stored.tagAt,
          source: stored.source,
          rule: (stored.rule as ReleaseLinkRule | null) ?? null,
          confidence: stored.confidence,
          updatedAt: stored.updatedAt,
          tagMoved:
            stored.gitTag !== null &&
            stored.commitSha !== null &&
            (live?.get(stored.gitTag)?.sha ?? stored.commitSha) !== stored.commitSha,
          tagMissing: stored.gitTag !== null && complete && !live?.has(stored.gitTag),
        }
      : null;
    const shown = proposal && !stored ? proposal : null;
    return {
      version: v.version,
      inStore: v.inStore,
      build: v.build,
      state: stored ? 'linked' : shown ? 'proposed' : 'unmatched',
      link,
      proposal: shown
        ? {
            buildNumber: shown.buildNumber,
            gitTag: shown.gitTag,
            commitSha: shown.commitSha,
            tagAt: shown.tagAt,
            rule: shown.rule,
            confidence: shown.confidence,
            alsoTags: shown.alsoTags,
          }
        : null,
      unmatched:
        stored || shown
          ? null
          : {
              reason:
                r.repo.state === 'not_connected'
                  ? 'no_repository'
                  : r.repo.state === 'unreadable'
                    ? 'unreadable'
                    : (unmatched?.reason ?? 'no_tag'),
              tags: unmatched?.tags ?? [],
            },
      date: dated(
        releaseDay({
          storeAt: v.storeAt,
          tagAt: stored?.tagAt ?? shown?.tagAt ?? null,
          firstSeenAt: v.firstSeenAt,
        }),
      ),
    };
  });

  return {
    ok: true as const,
    view: {
      app: { id: app.id, name: app.name, platform: app.platform, identifier: app.identifier },
      repository:
        r.repo.state === 'not_connected'
          ? { state: 'not_connected' as const, name: null, source: null, error: null }
          : r.repo.state === 'unreadable'
            ? {
                state: 'unreadable' as const,
                name: r.repo.repository.name,
                source: null,
                error: r.repo.error,
              }
            : {
                state: 'connected' as const,
                name: r.repo.repository.name,
                source: r.repo.read.source,
                error: null,
              },
      tags:
        r.repo.state === 'connected'
          ? {
              count: r.repo.read.tags.length,
              truncated: r.repo.read.truncated,
              skipped: r.repo.read.skipped,
              // The names to pick from when fixing a link (newest version first, at most the 300 that were read).
              names: r.repo.read.tags.map((t) => t.name),
            }
          : null,
      releases: rows,
      truncated: versions.length > MAX_ROWS,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Confirm, fix, remove

const confirmFailure = (status: Failure['status'], error: string, code: string): Failure =>
  failure(status, error, undefined, coded(code));

const BUILD = /^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$/;

async function audited(
  sql: Sql,
  ctx: ReleaseLinksContext,
  input: {
    workspaceId: string;
    actor: Actor;
    app: ManagedApp;
    action: string;
    detail: Record<string, unknown>;
  },
) {
  await recordAudit(sql, {
    workspaceId: input.workspaceId,
    actor: input.actor,
    action: input.action,
    target: { type: 'app', id: input.app.id },
    // Ids, booleans and counts: never a tag name, a commit or any text of the repository.
    detail: { appId: input.app.id, ...input.detail },
    at: ctx.now(),
  });
}

/** Stores the link the naming rules propose for a version, as confirmed by this person. */
export async function confirmReleaseLink(
  ctx: ReleaseLinksContext,
  input: { workspaceId: string; appId: string; version: string; actor: Actor },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const existing = await getLink(ctx.db, input.workspaceId, app.id, app.platform, input.version);
  if (existing?.source === 'person')
    return confirmFailure(409, 'person_link_exists', 'releaseLinks.personLinkExists');
  const r = await resolve(ctx, input.workspaceId, app, input.actor);
  if (r.repo.state === 'not_connected')
    return confirmFailure(409, 'no_repository', 'releaseLinks.noRepository');
  const proposal = r.proposals.get(input.version);
  if (!proposal) return confirmFailure(409, 'no_proposal', 'releaseLinks.noProposal');
  const taken = await getLinkByTag(
    ctx.db,
    input.workspaceId,
    app.id,
    app.platform,
    proposal.gitTag,
  );
  if (taken && taken.version !== input.version)
    return confirmFailure(409, 'tag_in_use', 'releaseLinks.tagInUse');
  const link = await ctx.db.transaction(async (tx) => {
    if (!existing && (await countLinks(tx, input.workspaceId, app.id)) >= MAX_LINKS_PER_APP)
      return undefined;
    const saved = await saveLink(tx, input.workspaceId, {
      appId: app.id,
      platform: app.platform,
      version: input.version,
      buildNumber: proposal.buildNumber,
      gitTag: proposal.gitTag,
      commitSha: proposal.commitSha,
      tagAt: proposal.tagAt,
      source: 'auto',
      rule: proposal.rule,
      confidence: proposal.confidence,
      actorId: input.actor.id,
      at: ctx.now(),
    });
    await audited(tx, ctx, {
      workspaceId: input.workspaceId,
      actor: input.actor,
      app,
      action: 'release_link.confirmed',
      detail: {
        version: input.version,
        rule: proposal.rule,
        confidence: proposal.confidence,
        hasTag: true,
        hasBuild: proposal.buildNumber !== null,
      },
    });
    return saved;
  });
  if (!link) return confirmFailure(409, 'too_many_links', 'releaseLinks.tooMany');
  return { ok: true as const, link: linkOf(link) };
}

export type SetLinkBody = {
  gitTag?: string | null | undefined;
  buildNumber?: string | null | undefined;
};

/**
 * A person's link for a version: a tag (which must be one of the repository's), a build number, or both. It replaces whatever the version had, and
 * from then on no rule changes it. The commit and the date of the tag are taken from the repository, never typed.
 */
export async function setReleaseLink(
  ctx: ReleaseLinksContext,
  input: { workspaceId: string; appId: string; version: string; body: SetLinkBody; actor: Actor },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const gitTag = input.body.gitTag ?? null;
  const buildNumber = input.body.buildNumber ?? null;
  if (gitTag === null && buildNumber === null)
    return confirmFailure(422, 'empty_link', 'releaseLinks.emptyLink');
  if (gitTag !== null && !isTagName(gitTag))
    return confirmFailure(422, 'invalid_tag', 'releaseLinks.invalidTag');
  if (buildNumber !== null && !BUILD.test(buildNumber))
    return confirmFailure(422, 'invalid_build', 'releaseLinks.invalidBuild');
  let commitSha: string | null = null;
  let tagAt: number | null = null;
  if (gitTag !== null) {
    const repo = await openRepository(ctx, input.workspaceId, app, input.actor);
    if (repo.state === 'not_connected')
      return confirmFailure(409, 'no_repository', 'releaseLinks.noRepository');
    if (repo.state === 'unreadable')
      return confirmFailure(502, 'repository_unreadable', 'releaseLinks.unreadable');
    const tag = repo.read.tags.find((t) => t.name === gitTag);
    if (!tag) return confirmFailure(422, 'tag_not_found', 'releaseLinks.tagNotFound');
    commitSha = isCommitSha(tag.sha) ? tag.sha : null;
    tagAt = tag.at;
    const taken = await getLinkByTag(ctx.db, input.workspaceId, app.id, app.platform, gitTag);
    if (taken && taken.version !== input.version)
      return confirmFailure(409, 'tag_in_use', 'releaseLinks.tagInUse');
  }
  const existing = await getLink(ctx.db, input.workspaceId, app.id, app.platform, input.version);
  const link = await ctx.db.transaction(async (tx) => {
    if (!existing && (await countLinks(tx, input.workspaceId, app.id)) >= MAX_LINKS_PER_APP)
      return undefined;
    const saved = await saveLink(tx, input.workspaceId, {
      appId: app.id,
      platform: app.platform,
      version: input.version,
      buildNumber,
      gitTag,
      commitSha,
      tagAt,
      source: 'person',
      rule: null,
      confidence: 'person',
      actorId: input.actor.id,
      at: ctx.now(),
    });
    await audited(tx, ctx, {
      workspaceId: input.workspaceId,
      actor: input.actor,
      app,
      action: 'release_link.set',
      detail: {
        version: input.version,
        source: 'person',
        hasTag: gitTag !== null,
        hasBuild: buildNumber !== null,
        replaced: existing !== undefined,
      },
    });
    return saved;
  });
  if (!link) return confirmFailure(409, 'too_many_links', 'releaseLinks.tooMany');
  return { ok: true as const, link: linkOf(link) };
}

export async function removeReleaseLink(
  ctx: ReleaseLinksContext,
  input: { workspaceId: string; appId: string; version: string; actor: Actor },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const existing = await getLink(ctx.db, input.workspaceId, app.id, app.platform, input.version);
  if (!existing) return confirmFailure(404, 'link_not_found', 'releaseLinks.linkNotFound');
  await ctx.db.transaction(async (tx) => {
    await deleteLink(tx, input.workspaceId, existing.id);
    await audited(tx, ctx, {
      workspaceId: input.workspaceId,
      actor: input.actor,
      app,
      action: 'release_link.removed',
      detail: { version: input.version, source: existing.source },
    });
  });
  return { ok: true as const };
}

const linkOf = (l: StoredLink) => ({
  version: l.version,
  buildNumber: l.buildNumber,
  gitTag: l.gitTag,
  commitSha: l.commitSha,
  tagAt: l.tagAt,
  source: l.source,
  rule: l.rule,
  confidence: l.confidence,
  updatedAt: l.updatedAt,
});

// ---------------------------------------------------------------------------------------------
// The commits of a release

export type CommitsState =
  | 'ok'
  | 'no_repository'
  | 'release_not_linked'
  | 'no_previous_release'
  | 'tag_missing';

/** The release before this one among the tagged releases: by the date of the tags when both have one, else by the version. */
function previousOf(
  current: { version: string; tagAt: number | null },
  others: ReadonlyArray<{ version: string; gitTag: string; tagAt: number | null }>,
) {
  const order = (
    a: { version: string; tagAt: number | null },
    b: { version: string; tagAt: number | null },
  ) =>
    a.tagAt !== null && b.tagAt !== null && a.tagAt !== b.tagAt
      ? a.tagAt - b.tagAt
      : compareNatural(a.version, b.version);
  let best: (typeof others)[number] | undefined;
  for (const o of others) {
    if (o.version === current.version || order(o, current) >= 0) continue;
    if (!best || order(o, best) > 0) best = o;
  }
  return best;
}

type End = { version: string; tag: string; sha: string };

/** Why a release has no range to read, or the two tags that bound it. */
export type ReleaseEnds =
  | {
      kind: 'state';
      state: Exclude<CommitsState, 'ok'>;
      repository: { connected: boolean; name: string | null };
    }
  | { kind: 'failure'; failure: Failure }
  | {
      kind: 'ok';
      repository: Repository;
      repoInfo: { connected: boolean; name: string | null };
      confirmed: boolean;
      from: { version: string; tag: string; sha: string };
      to: { version: string; tag: string; sha: string };
    };

/**
 * The two tags that bound the commits of a release (the tag of the version and the tag of the release before it) or the reason there are none. Shared by the
 * commits of a release and the suspects (docs/adr/0076-suspects.md): one rule for "the range of a release".
 */
export async function releaseEnds(
  ctx: ReleaseLinksContext,
  workspaceId: string,
  app: ManagedApp,
  version: string,
  actor: Actor,
): Promise<ReleaseEnds> {
  const r = await resolve(ctx, workspaceId, app, actor);
  if (r.repo.state === 'not_connected')
    return { kind: 'state', state: 'no_repository', repository: { connected: false, name: null } };
  if (r.repo.state === 'unreadable')
    return {
      kind: 'failure',
      failure: failure(502, 'repository_unreadable', undefined, coded('releaseLinks.unreadable')),
    };
  const { repository, read } = r.repo;
  const repoInfo = { connected: true, name: repository.name };
  const state = (s: Exclude<CommitsState, 'ok'>): ReleaseEnds => ({
    kind: 'state',
    state: s,
    repository: repoInfo,
  });
  const tagOf = (name: string) => read.tags.find((t) => t.name === name);

  // The tagged releases: stored links first, a rule's proposal for the versions that have none.
  type Tagged = { version: string; gitTag: string; tagAt: number | null; confirmed: boolean };
  const tagged: Tagged[] = [];
  for (const l of r.stored)
    if (l.gitTag)
      tagged.push({
        version: l.version,
        gitTag: l.gitTag,
        tagAt: tagOf(l.gitTag)?.at ?? l.tagAt,
        confirmed: true,
      });
  const have = new Set(tagged.map((t) => t.version));
  for (const p of r.proposals.values())
    if (!have.has(p.version))
      tagged.push({ version: p.version, gitTag: p.gitTag, tagAt: p.tagAt, confirmed: false });

  const current = tagged.find((t) => t.version === version);
  if (!current) return state('release_not_linked');
  const toTag = tagOf(current.gitTag);
  if (!toTag) return state('tag_missing');
  const previous = previousOf({ version: current.version, tagAt: toTag.at }, tagged);
  if (!previous) return state('no_previous_release');
  const fromTag = tagOf(previous.gitTag);
  if (!fromTag) return state('tag_missing');
  if (fromTag.sha === toTag.sha) return state('no_previous_release');
  return {
    kind: 'ok',
    repository,
    repoInfo,
    confirmed: current.confirmed,
    from: { version: previous.version, tag: fromTag.name, sha: fromTag.sha },
    to: { version: current.version, tag: toTag.name, sha: toTag.sha },
  };
}

export async function readReleaseCommits(
  ctx: ReleaseLinksContext,
  input: { workspaceId: string; appId: string; version: string; limit: number; actor: Actor },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const head = {
    app: { id: app.id, name: app.name, platform: app.platform },
    version: input.version,
    limit: input.limit,
  };
  const none = (state: CommitsState, repository: { connected: boolean; name: string | null }) => ({
    ok: true as const,
    view: {
      ...head,
      state,
      repository,
      source: null,
      link: null as 'confirmed' | 'proposal' | null,
      from: null as End | null,
      to: null as End | null,
      total: null as number | null,
      authors: null as number | null,
      files: null as number | null,
      truncated: false,
      commits: [] as RangeCommit[],
    },
  });
  const ends = await releaseEnds(ctx, input.workspaceId, app, input.version, input.actor);
  if (ends.kind === 'failure') return ends.failure;
  if (ends.kind === 'state') return none(ends.state, ends.repository);

  const read2 = await readRange(ctx.repo, input.workspaceId, ends.repository, input.actor, {
    from: { name: ends.from.tag, sha: ends.from.sha },
    to: { name: ends.to.tag, sha: ends.to.sha },
    limit: input.limit,
  });
  if (!read2.ok) return read2;
  const range = read2.range;
  return {
    ok: true as const,
    view: {
      ...head,
      state: 'ok' as CommitsState,
      repository: ends.repoInfo,
      source: read2.source as HistorySource | null,
      link: (ends.confirmed ? 'confirmed' : 'proposal') as 'confirmed' | 'proposal' | null,
      from: ends.from as End | null,
      to: ends.to as End | null,
      total: range.total as number | null,
      authors: range.authors,
      files: range.files,
      truncated: range.truncated,
      commits: range.commits.slice(0, input.limit),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The dating rule for the Lifecycle page

/**
 * Release events for the versions Kiln never saw live (an old release, a version from before Kiln was connected) that a stored link dates through
 * its git tag: the date of a tag is the best date there is for them. The versions Kiln did see live have their event from the timeline
 * (`kilnEvents`), which already applies the whole rule (store date, tag, first seen). Read from the database only: no git is run. The id is
 * `k:tag:<link id>`, `dateSource` is `tag`.
 */
export async function tagDatedReleaseEvents(
  db: Database,
  workspaceId: string,
  app: Pick<ManagedApp, 'id' | 'platform'>,
): Promise<TimelineEvent[]> {
  const [links, releases] = await Promise.all([
    datedLinks(db, workspaceId, app.id, app.platform),
    storeReleases(db, workspaceId, app.id),
  ]);
  const seen = new Set(releases.filter((r) => r.firstSeenAt !== null).map((r) => r.version));
  const storeAt = new Map(releases.map((r) => [r.version, r.storeAt]));
  const out: TimelineEvent[] = [];
  for (const link of links) {
    if (seen.has(link.version)) continue;
    const dated = releaseDay({ storeAt: storeAt.get(link.version) ?? null, tagAt: link.tagAt });
    if (!dated) continue;
    out.push({
      id: `k:tag:${link.id}`,
      day: dated.day,
      kind: 'release',
      origin: 'kiln',
      label: { code: 'release', params: { version: link.version.slice(0, 40) } },
      title: null,
      note: null,
      version: link.version.slice(0, 40),
      liveDay: null,
      waitsForRelease: false,
      dateSource: dated.source,
    });
  }
  return out;
}
