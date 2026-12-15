/**
 * Release links and the commits of a release (docs/adr/0073-release-identity.md, docs/api/release-links.md): the pure view model of the Release
 * links table in the app settings, the commits under a release on the Releases page and in the Lifecycle drawer. The server answers with codes,
 * ids and numbers; this file turns them into the words and the rows the screens draw. Nothing here reads the network, the clock or the DOM.
 * Written for the ES2017 web build.
 *
 * The rules: a proposal is not a link (it is marked, and nothing counts until a person confirms it); a release no rule fits stays "unmatched" and
 * says why; a date says where it came from (the store's own date, else the git tag, else the day Kiln first saw it: approximate); `null` is not known, never zero; commit subjects and
 * author names are text a third party wrote: they are plain text here (the screens escape them) and already capped by the server.
 */
import type { Platform, ReleaseLinkRule } from '@kiln/core';
import { formatDay } from '../analytics/analytics.ts';
import { formatDate } from '../i18n/format.ts';
import { k, t } from '../i18n/t.ts';

// ---------------------------------------------------------------------------------------------
// What the API answers, as far as the screens read it

export type LinkConfidence = 'high' | 'medium' | 'low' | 'person';

export type ReleaseLinkView = {
  id: string;
  buildNumber: string | null;
  gitTag: string | null;
  commitSha: string | null;
  tagAt: number | null;
  source: 'auto' | 'person';
  rule: ReleaseLinkRule | null;
  confidence: LinkConfidence;
  updatedAt: number;
  tagMoved: boolean;
  tagMissing: boolean;
};

export type ReleaseProposalView = {
  buildNumber: string | null;
  gitTag: string;
  commitSha: string;
  tagAt: number | null;
  rule: ReleaseLinkRule;
  confidence: 'high' | 'medium' | 'low';
  alsoTags: string[];
};

export type UnmatchedReason =
  | 'no_tag'
  | 'ambiguous_tags'
  | 'tag_claimed'
  | 'build_mismatch'
  | 'no_repository'
  | 'unreadable';

/** Where the day of a release came from: the store's own release date, its git tag, or the day Kiln first saw it live (approximate). */
export type ReleaseDateSource = 'store' | 'tag' | 'first_seen';
export type ReleaseDated = { day: string; source: ReleaseDateSource; approximate: boolean };

export type ReleaseLinkRow = {
  version: string;
  inStore: boolean;
  build: string | null;
  state: 'linked' | 'proposed' | 'unmatched';
  link: ReleaseLinkView | null;
  proposal: ReleaseProposalView | null;
  unmatched: { reason: UnmatchedReason; tags: string[] } | null;
  date: ReleaseDated | null;
};

export type ReleaseLinksApi = {
  app: { id: string; name: string; platform: Platform; identifier: string };
  repository: {
    state: 'not_connected' | 'connected' | 'unreadable';
    name: string | null;
    source: 'clone' | 'github' | null;
    error: string | null;
  };
  tags: { count: number; truncated: boolean; skipped: number; names: string[] } | null;
  releases: ReleaseLinkRow[];
  truncated: boolean;
};

export type ReleaseCommit = {
  sha: string;
  author: string;
  at: number | null;
  subject: string;
  files: number | null;
};

export type CommitsState =
  | 'ok'
  | 'no_repository'
  | 'release_not_linked'
  | 'no_previous_release'
  | 'tag_missing';

export type ReleaseCommitsApi = {
  app: { id: string; name: string; platform: Platform };
  version: string;
  limit: number;
  state: CommitsState;
  repository: { connected: boolean; name: string | null };
  source: 'clone' | 'github' | null;
  link: 'confirmed' | 'proposal' | null;
  from: { version: string; tag: string; sha: string } | null;
  to: { version: string; tag: string; sha: string } | null;
  total: number | null;
  authors: number | null;
  files: number | null;
  truncated: boolean;
  commits: ReleaseCommit[];
};

// ---------------------------------------------------------------------------------------------
// The table of links

const ruleKeys: Record<ReleaseLinkRule, string> = {
  tag_version: k('release-links:rule.tagVersion'),
  tag_prefixed: k('release-links:rule.tagPrefixed'),
  tag_version_build: k('release-links:rule.tagVersionBuild'),
  tag_build: k('release-links:rule.tagBuild'),
  build_sha: k('release-links:rule.buildSha'),
};
export const ruleLabel = (rule: ReleaseLinkRule): string => t(ruleKeys[rule]);

const confidenceKeys: Record<LinkConfidence, string> = {
  high: k('release-links:confidence.high'),
  medium: k('release-links:confidence.medium'),
  low: k('release-links:confidence.low'),
  person: k('release-links:confidence.person'),
};
export const confidenceLabel = (c: LinkConfidence): string => t(confidenceKeys[c]);

const unmatchedKeys: Record<UnmatchedReason, string> = {
  no_tag: k('release-links:unmatched.noTag'),
  ambiguous_tags: k('release-links:unmatched.ambiguousTags'),
  tag_claimed: k('release-links:unmatched.tagClaimed'),
  build_mismatch: k('release-links:unmatched.buildMismatch'),
  no_repository: k('release-links:unmatched.noRepository'),
  unreadable: k('release-links:unmatched.unreadable'),
};
/** Why a release has no link or proposal, with the tags that were close when there are any. */
export function unmatchedText(u: NonNullable<ReleaseLinkRow['unmatched']>): string {
  return t(unmatchedKeys[u.reason], { tags: u.tags.join(', ') });
}

const dateSourceKeys: Record<ReleaseDateSource, string> = {
  store: k('release-links:dateSource.store'),
  tag: k('release-links:dateSource.tag'),
  first_seen: k('release-links:dateSource.firstSeen'),
};
export const dateSourceText = (source: ReleaseDateSource): string => t(dateSourceKeys[source]);

/** A UTC day (YYYY-MM-DD) as a date in the person's language. */
export const dayText = (day: string): string => formatDay(day, true);

/** The day of a release as shown: a real date as it is, the day Kiln first saw the version as "first seen <date>" (never as a release date). */
export const releaseDayText = (date: { day: string; source: ReleaseDateSource }): string =>
  date.source === 'first_seen'
    ? t('release-links:date.firstSeen', { date: dayText(date.day) })
    : dayText(date.day);

export type RowTone = 'ok' | 'info' | 'warn' | 'none';

export type RowView = {
  version: string;
  build: string;
  tag: string | null;
  tagTitle: string | null;
  state: ReleaseLinkRow['state'];
  stateText: string;
  tone: RowTone;
  source: string;
  confidence: string;
  date: string | null;
  dateSource: string | null;
  flags: string[];
  reason: string | null;
  /** A rule's proposal that Confirm would store. */
  confirmable: boolean;
  /** A stored link that can be fixed or removed. */
  removable: boolean;
};

const stateKeys: Record<ReleaseLinkRow['state'], string> = {
  linked: k('release-links:state.linked'),
  proposed: k('release-links:state.proposed'),
  unmatched: k('release-links:state.unmatched'),
};
const toneOf: Record<ReleaseLinkRow['state'], RowTone> = {
  linked: 'ok',
  proposed: 'info',
  unmatched: 'none',
};

const shortSha = (sha: string | null): string | null => (sha ? sha.slice(0, 7) : null);

export function rowView(row: ReleaseLinkRow): RowView {
  const link = row.link;
  const proposal = row.proposal;
  const tag = link?.gitTag ?? proposal?.gitTag ?? null;
  const sha = link ? link.commitSha : (proposal?.commitSha ?? null);
  const build = link?.buildNumber ?? proposal?.buildNumber ?? row.build;
  const flags: string[] = [];
  if (!row.inStore) flags.push(t('release-links:flag.notInStore'));
  if (link?.tagMoved) flags.push(t('release-links:flag.tagMoved'));
  if (link?.tagMissing) flags.push(t('release-links:flag.tagMissing'));
  return {
    version: row.version,
    build: build ?? '—',
    tag,
    tagTitle: shortSha(sha),
    state: row.state,
    stateText: t(stateKeys[row.state]),
    tone: link && (link.tagMoved || link.tagMissing) ? 'warn' : toneOf[row.state],
    source: link
      ? link.source === 'person'
        ? t('release-links:source.person')
        : t('release-links:source.auto', { rule: link.rule ? ruleLabel(link.rule) : '' })
      : proposal
        ? t('release-links:source.proposal', { rule: ruleLabel(proposal.rule) })
        : '—',
    confidence: link
      ? confidenceLabel(link.confidence)
      : proposal
        ? confidenceLabel(proposal.confidence)
        : '—',
    date: row.date ? releaseDayText(row.date) : null,
    dateSource: row.date ? dateSourceText(row.date.source) : null,
    flags,
    reason: row.unmatched ? unmatchedText(row.unmatched) : null,
    confirmable: row.state === 'proposed' && proposal !== null,
    removable: link !== null,
  };
}

/** The versions a "Confirm all" would store: every proposal a rule is at least medium sure of (a low one is confirmed one at a time). */
export const confirmableVersions = (rows: readonly ReleaseLinkRow[]): string[] =>
  rows
    .filter((r) => r.state === 'proposed' && r.proposal !== null && r.proposal.confidence !== 'low')
    .map((r) => r.version);

/** The numbers over the table: linked, proposed and unmatched releases. */
export function tallies(rows: readonly ReleaseLinkRow[]): {
  linked: number;
  proposed: number;
  unmatched: number;
} {
  let linked = 0;
  let proposed = 0;
  let unmatched = 0;
  for (const r of rows) {
    if (r.state === 'linked') linked += 1;
    else if (r.state === 'proposed') proposed += 1;
    else unmatched += 1;
  }
  return { linked, proposed, unmatched };
}

export function tallyText(rows: readonly ReleaseLinkRow[]): string {
  const n = tallies(rows);
  return t('release-links:tally', {
    linked: n.linked,
    proposed: n.proposed,
    unmatched: n.unmatched,
  });
}

export type RepositoryNotice =
  | { kind: 'not_connected' }
  | { kind: 'unreadable'; code: string }
  | { kind: 'connected'; sourceText: string; tagsText: string; cut: string | null };

/** What the section says about the repository above the table: nothing connected, unreadable, or where the tags were read from. */
export function repositoryNotice(
  api: Pick<ReleaseLinksApi, 'repository' | 'tags'>,
): RepositoryNotice {
  const { repository, tags } = api;
  if (repository.state === 'not_connected') return { kind: 'not_connected' };
  if (repository.state === 'unreadable')
    return { kind: 'unreadable', code: repository.error ?? 'unreadable' };
  return {
    kind: 'connected',
    sourceText:
      repository.source === 'clone'
        ? t('release-links:repo.sourceClone')
        : t('release-links:repo.sourceGithub'),
    tagsText: t('release-links:repo.tags', { count: tags?.count ?? 0 }),
    cut: tags?.truncated ? t('release-links:repo.tagsCut') : null,
  };
}

// ---------------------------------------------------------------------------------------------
// The commits of a release

/** How many commits are listed at first, and how many more a "Show more" adds. */
export const COMMITS_FIRST = 5;
export const COMMITS_STEP = 20;

export const visibleCommits = (
  c: Pick<ReleaseCommitsApi, 'commits'>,
  shown: number,
): ReleaseCommit[] => c.commits.slice(0, Math.max(0, shown));
export const moreCommits = (c: Pick<ReleaseCommitsApi, 'commits'>, shown: number): number =>
  Math.max(0, c.commits.length - shown);

/** "v2.7.1…v2.8.0". */
export const rangeText = (c: Pick<ReleaseCommitsApi, 'from' | 'to'>): string =>
  c.from && c.to ? `${c.from.tag}…${c.to.tag}` : '';

/**
 * "23 commits by 4 authors in v2.7.1…v2.8.0". When the list is a cut of a longer range and the authors were not counted over all of it, the authors
 * are left out rather than guessed. `null` when there is nothing to count.
 */
export function commitsSummary(c: ReleaseCommitsApi): string | null {
  if (c.state !== 'ok' || c.total === null) return null;
  const commits = t('release-links:commits.count', { count: c.total });
  const range = rangeText(c);
  if (c.authors === null) return t('release-links:commits.summaryNoAuthors', { commits, range });
  return t('release-links:commits.summary', {
    commits,
    authors: t('release-links:commits.authors', { count: c.authors }),
    range,
  });
}

/** "61 files differ between the two tags", or null when not worked out. */
export const filesText = (c: Pick<ReleaseCommitsApi, 'files'>): string | null =>
  c.files === null ? null : t('release-links:commits.filesTotal', { count: c.files });

/** "Showing the newest 200 of 412." when the list is a cut. */
export const cutText = (c: ReleaseCommitsApi): string | null =>
  c.truncated && c.total !== null
    ? t('release-links:commits.cut', { shown: c.commits.length, total: c.total })
    : null;

const stateKeysCommits: Record<Exclude<CommitsState, 'ok'>, string> = {
  no_repository: k('release-links:commits.state.noRepository'),
  release_not_linked: k('release-links:commits.state.releaseNotLinked'),
  no_previous_release: k('release-links:commits.state.noPreviousRelease'),
  tag_missing: k('release-links:commits.state.tagMissing'),
};
export const commitsStateText = (state: Exclude<CommitsState, 'ok'>): string =>
  t(stateKeysCommits[state]);

export const commitsSourceText = (source: 'clone' | 'github'): string =>
  source === 'clone'
    ? t('release-links:commits.sourceClone')
    : t('release-links:commits.sourceGithub');

export const commitFilesText = (files: number | null): string =>
  files === null
    ? t('release-links:commits.filesUnknown')
    : t('release-links:commits.files', { count: files });

/** The first line a person reads about a commit: its author and the day, plain text. */
export const commitByline = (c: ReleaseCommit): string =>
  c.at === null
    ? c.author
    : t('release-links:commits.by', { author: c.author, date: formatDate(c.at) });

export const shortCommit = (sha: string): string => sha.slice(0, 7);

/** A note when the tag of the release is only what the rules propose, not a link a person confirmed. */
export const proposalNote = (c: Pick<ReleaseCommitsApi, 'link' | 'to'>): string | null =>
  c.link === 'proposal' && c.to ? t('release-links:commits.proposal', { tag: c.to.tag }) : null;

/** What a release event of the Lifecycle drawer says about its day when the store did not date it: from the git tag, or only the day Kiln first saw it. */
export const dateNoteText = (
  dateSource: ReleaseDateSource | 'tracker' | null | undefined,
): string | null =>
  dateSource === 'tag'
    ? t('release-links:dateFromTag')
    : dateSource === 'first_seen'
      ? t('release-links:dateApproximate')
      : null;
