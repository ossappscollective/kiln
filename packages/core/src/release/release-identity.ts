// Release identity (docs/adr/0073-release-identity.md): one release has several spellings, the store version (2.8.0), the git tag (v2.8.0), the
// build (412) and later an error-tracker release (com.acme.notes@2.8.0+412). This file proposes which of them are one release, from naming rules,
// and dates a release. Pure: no I/O, no git, no store. Written for the ES2017 web build: no flatMap or fromEntries.
//
// The rules, in one place:
// - A WRONG LINK IS WORSE THAN A MISSING ONE. A candidate is proposed only when exactly one tag fits a release and that tag fits no other release.
//   Ambiguous or conflicting candidates are NOT linked and are reported as unmatched with the reason; nothing is guessed.
// - The version is compared as written (after stripping a leading `v` and a naming prefix): `2.8` is not `2.8.0` and `2.8.0-rc.1` is not `2.8.0`.
// - A tag that names another app (`other@2.8.0`) or another platform (`android/2.8.0` for an iOS app) is not a candidate.
// - A person's link always wins and is never overwritten: its version is not proposed again and its tag is not offered to another version.
// - A build number that a tag carries and the store contradicts is a conflict, not a link.
// - A release is dated by, in order: the store's real release date, the date of its git tag, the day Kiln first saw it live (`releaseDate`).
import { dateToDay } from '../analytics.ts';
import type { Platform } from '../platform.ts';
import { type CompiledPattern, matchName } from './build-patterns.ts';

export const RELEASE_LINK_RULES = [
  'tag_version', // the tag is the version, with an optional v: v2.8.0
  'tag_prefixed', // the same behind a naming prefix that names this app or platform: release-2.8.0, notes@2.8.0, ios/2.8.0
  'tag_version_build', // the tag carries the version and a build number that the store agrees with: v2.8.0+412
  'tag_build', // the tag carries only a build number that is the one of exactly one store release: build-412
  'build_sha', // the tag points to the commit CI recorded for the build of the release
] as const;
export type ReleaseLinkRule = (typeof RELEASE_LINK_RULES)[number];

export type LinkConfidence = 'high' | 'medium' | 'low';
/** `auto`: a rule proposed it and a person confirmed it. `person`: a person typed or fixed it (auto never touches it). */
export type LinkSource = 'auto' | 'person';
export type StoredConfidence = LinkConfidence | 'person';

/** Why a release has no proposal. */
export const UNMATCHED_REASONS = [
  'no_tag', // no tag fits the version
  'ambiguous_tags', // several tags fit and they do not point to the same commit
  'tag_claimed', // the only tag that fits is also the best fit of another release, or belongs to a link a person made
  'build_mismatch', // a tag fits the version but carries a build number the store contradicts
] as const;
export type UnmatchedReason = (typeof UNMATCHED_REASONS)[number];

export type IdentityRelease = {
  /** The store version, as the store writes it. */
  version: string;
  /** The build number (Apple) or the version codes joined by a comma (Google Play); null when the store has none. */
  build: string | null;
};
export type IdentityTag = { name: string; sha: string; at: number | null };
/** What the build module recorded for a build: the commit CI built it from (a full sha), or null. */
export type IdentityBuild = { buildNumber: string; sha: string | null };
export type IdentityPersonLink = { version: string; gitTag: string | null };

export type IdentityInput = {
  platform: Platform;
  /** The bundle id or package name of the app. */
  bundleId: string;
  appName: string;
  releases: readonly IdentityRelease[];
  tags: readonly IdentityTag[];
  builds: readonly IdentityBuild[];
  /** The repository's build-number tag patterns, compiled (`compilePatterns`); empty to use the naming rules only. */
  patterns?: readonly CompiledPattern[];
  /** Links a person made: their versions are left alone and their tags are not offered to another version. */
  person: readonly IdentityPersonLink[];
};

export type Proposal = {
  version: string;
  buildNumber: string | null;
  gitTag: string;
  commitSha: string;
  /** When the tag was made (epoch milliseconds), or null when git did not say. */
  tagAt: number | null;
  rule: ReleaseLinkRule;
  confidence: LinkConfidence;
  /** Other tags that fit and point to the same commit (the choice between them is only a name). */
  alsoTags: string[];
};
export type Unmatched = { version: string; reason: UnmatchedReason; tags: string[] };
export type Resolution = { proposals: Proposal[]; unmatched: Unmatched[] };

export const MAX_TAG_NAME = 120;
export const MAX_VERSION = 40;
const SHA = /^[0-9a-f]{40}$/;
/** A store version or a version in a tag: up to four numbers and an optional suffix, as `build-patterns` reads one. */
const VERSION = '(\\d{1,5}(?:\\.\\d{1,5}){0,3}(?:-[0-9A-Za-z][0-9A-Za-z.]{0,19})?)';
const TAG_BODY = new RegExp(`^${VERSION}(?:\\+(\\d{1,10}))?$`);
const PLATFORM_WORD = /^(ios|iphone|ipados|macos|mac|osx|android)[/_-]/i;
const NAMING_PREFIX = /^(release|rel|version)[/_-]/i;
const SCOPE = /^([^@/\s]{1,80})@/;

const stripZeros = (n: string) => n.replace(/^0+(?=\d)/, '');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A tag name git accepts and Kiln will pass to git or GitHub: no leading dash or dot, no `..`, no control or special characters. */
export function isTagName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length >= 1 &&
    name.length <= MAX_TAG_NAME &&
    /^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/.test(name) &&
    !/\.\.|\/\/|\/\.|\.lock$|\/$|\.$|@\{/.test(name)
  );
}

/** A store version as Kiln will accept it in a path or a body: letters, digits and `. _ + -`, up to 40 characters. */
export function isStoreVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_VERSION &&
    /^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(value)
  );
}

/** A full commit sha, lower case. */
export const isCommitSha = (value: unknown): value is string =>
  typeof value === 'string' && SHA.test(value);

/** What a tag name says about a release: its version and build as written, and how it is spelled. Null when it is not a release tag of this app. */
export type ParsedTag =
  | {
      kind: 'version';
      version: string;
      build: string | null;
      rule: 'tag_version' | 'tag_prefixed' | 'tag_version_build';
    }
  | { kind: 'build'; build: string };

const platformOfWord = (word: string): Platform | 'other' => {
  const w = word.toLowerCase();
  if (w === 'ios' || w === 'iphone' || w === 'ipados') return 'ios';
  if (w === 'macos' || w === 'mac' || w === 'osx') return 'macos';
  return 'android';
};

/**
 * Reads a tag name for one app: `v2.8.0`, `2.8.0`, `release-2.8.0`, `notes@2.8.0`, `com.acme.notes@2.8.0+412`, `ios/v2.8.0`, or a name one of the
 * repository's build patterns reads. Null when the name is not a release of this app: another app's scope (`other@2.8.0`), another platform, a
 * pre-release the store version cannot equal is returned with its suffix (so it never equals `2.8.0`).
 */
export function parseTag(
  name: string,
  app: { platform: Platform; bundleId: string; appName: string },
  patterns: readonly CompiledPattern[] = [],
): ParsedTag | null {
  if (!isTagName(name)) return null;
  const hit = patterns.length > 0 ? matchName(name, patterns) : undefined;
  if (hit) {
    const { fields } = hit;
    if (fields.platform !== undefined && fields.platform !== app.platform) return null;
    if (fields.version !== undefined)
      return {
        kind: 'version',
        version: fields.version,
        build: stripZeros(fields.buildNumber),
        rule: 'tag_version_build',
      };
    return { kind: 'build', build: stripZeros(fields.buildNumber) };
  }
  let rest = name;
  let prefixed = false;
  const scope = SCOPE.exec(rest);
  if (scope) {
    const owner = slug(scope[1] as string);
    const last = slug(app.bundleId.split('.').pop() ?? '');
    if (owner !== slug(app.bundleId) && owner !== last && owner !== slug(app.appName)) return null;
    rest = rest.slice(scope[0].length);
    prefixed = true;
  }
  const word = PLATFORM_WORD.exec(rest);
  if (word) {
    if (platformOfWord(word[1] as string) !== app.platform) return null;
    rest = rest.slice(word[0].length);
    prefixed = true;
  }
  const naming = NAMING_PREFIX.exec(rest);
  if (naming) {
    rest = rest.slice(naming[0].length);
    prefixed = true;
  }
  if (/^v\d/i.test(rest)) rest = rest.slice(1);
  const body = TAG_BODY.exec(rest);
  if (!body) return null;
  const build = body[2] !== undefined ? stripZeros(body[2]) : null;
  return {
    kind: 'version',
    version: body[1] as string,
    build,
    rule: build !== null ? 'tag_version_build' : prefixed ? 'tag_prefixed' : 'tag_version',
  };
}

/** The build numbers of a store release: one number on Apple, the version codes joined by a comma on Google Play. */
export const buildsOf = (build: string | null): string[] =>
  build === null || build === ''
    ? []
    : build
        .split(',')
        .map((b) => stripZeros(b.trim()))
        .filter((b) => b !== '');

const RANK: Record<ReleaseLinkRule, number> = {
  build_sha: 0,
  tag_version_build: 1,
  tag_version: 2,
  tag_prefixed: 3,
  tag_build: 4,
};

type Candidate = {
  tag: IdentityTag;
  rule: ReleaseLinkRule;
  build: string | null;
  confidence: LinkConfidence;
};

/**
 * Proposes links for the store releases of one app record. Deterministic: the same input gives the same proposals in the order of `releases`.
 * Releases a person already linked are skipped (their link wins); a release with no sure candidate is in `unmatched` with the reason.
 */
export function resolveReleases(input: IdentityInput): Resolution {
  const app = { platform: input.platform, bundleId: input.bundleId, appName: input.appName };
  const patterns = input.patterns ?? [];
  const personVersions = new Set(input.person.map((p) => p.version));
  const personTags = new Set<string>();
  for (const p of input.person) if (p.gitTag) personTags.add(p.gitTag);
  const buildSha = new Map<string, string>();
  for (const b of input.builds)
    if (b.sha !== null && SHA.test(b.sha)) buildSha.set(stripZeros(b.buildNumber), b.sha);

  const parsed = input.tags
    .filter((t) => SHA.test(t.sha))
    .map((tag) => ({ tag, p: parseTag(tag.name, app, patterns) }))
    .filter((x): x is { tag: IdentityTag; p: ParsedTag } => x.p !== null);

  // Pass 1: for each release, the tags that fit and the conflicts. A person's tag is never a candidate.
  const releases = input.releases.filter((r) => !personVersions.has(r.version));
  const buildOwners = new Map<string, number>();
  for (const r of releases)
    for (const b of buildsOf(r.build)) buildOwners.set(b, (buildOwners.get(b) ?? 0) + 1);

  type Row = {
    release: IdentityRelease;
    candidates: Candidate[];
    mismatch: string[];
    claimed: string[];
  };
  const rows: Row[] = releases.map((release) => {
    const mine = buildsOf(release.build);
    const candidates: Candidate[] = [];
    const mismatch: string[] = [];
    const claimed: string[] = [];
    for (const { tag, p } of parsed) {
      let fit: Candidate | null = null;
      if (p.kind === 'version' && p.version === release.version) {
        if (p.build !== null && mine.length > 0 && mine.indexOf(p.build) === -1) {
          mismatch.push(tag.name);
          continue;
        }
        const known = p.build !== null && mine.indexOf(p.build) !== -1;
        const sha = mine.map((b) => buildSha.get(b)).find((s) => s === tag.sha);
        fit = {
          tag,
          rule: sha !== undefined ? 'build_sha' : p.rule,
          build: p.build ?? (mine.length === 1 ? (mine[0] as string) : null),
          confidence:
            sha !== undefined || known || (p.rule === 'tag_prefixed' && scopedName(tag.name))
              ? 'high'
              : 'medium',
        };
      } else if (
        p.kind === 'build' &&
        mine.length > 0 &&
        mine.indexOf(p.build) !== -1 &&
        (buildOwners.get(p.build) ?? 0) === 1
      ) {
        fit = { tag, rule: 'tag_build', build: p.build, confidence: 'medium' };
      }
      if (!fit) continue;
      if (personTags.has(tag.name)) {
        claimed.push(tag.name);
        continue;
      }
      candidates.push(fit);
    }
    return { release, candidates, mismatch, claimed };
  });

  // A tag that is a candidate of two releases is a conflict for both.
  const uses = new Map<string, number>();
  for (const row of rows)
    for (const c of row.candidates) uses.set(c.tag.name, (uses.get(c.tag.name) ?? 0) + 1);

  const proposals: Proposal[] = [];
  const unmatched: Unmatched[] = [];
  for (const { release, candidates, mismatch, claimed } of rows) {
    const free = candidates.filter((c) => uses.get(c.tag.name) === 1);
    if (candidates.length === 0) {
      if (claimed.length > 0)
        unmatched.push({ version: release.version, reason: 'tag_claimed', tags: claimed });
      else if (mismatch.length > 0)
        unmatched.push({ version: release.version, reason: 'build_mismatch', tags: mismatch });
      else unmatched.push({ version: release.version, reason: 'no_tag', tags: [] });
      continue;
    }
    if (free.length === 0) {
      unmatched.push({
        version: release.version,
        reason: 'tag_claimed',
        tags: candidates.map((c) => c.tag.name).sort(),
      });
      continue;
    }
    // One commit or none: several tags that point to different commits are ambiguous.
    const shas = new Set(free.map((c) => c.tag.sha));
    if (shas.size > 1 || free.length !== candidates.length) {
      unmatched.push({
        version: release.version,
        reason: shas.size > 1 ? 'ambiguous_tags' : 'tag_claimed',
        tags: candidates.map((c) => c.tag.name).sort(),
      });
      continue;
    }
    const best = [...free].sort(
      (a, b) =>
        RANK[a.rule] - RANK[b.rule] ||
        a.tag.name.length - b.tag.name.length ||
        (a.tag.name < b.tag.name ? -1 : 1),
    )[0] as Candidate;
    proposals.push({
      version: release.version,
      buildNumber: best.build,
      gitTag: best.tag.name,
      commitSha: best.tag.sha,
      tagAt: best.tag.at,
      rule: best.rule,
      confidence: best.confidence,
      alsoTags: free
        .filter((c) => c !== best)
        .map((c) => c.tag.name)
        .sort(),
    });
  }
  return { proposals, unmatched };
}

/** True for a tag name whose prefix names this app or platform (`notes@2.8.0`, `ios/2.8.0`): the name itself says whose release it is. */
const scopedName = (name: string) => SCOPE.test(name) || PLATFORM_WORD.test(name);

/** Where the date of a release came from: the store's own release date, the date of its git tag, or the day Kiln first saw the version live. */
export const DATE_SOURCES = ['store', 'tag', 'first_seen'] as const;
export type DateSource = (typeof DATE_SOURCES)[number];

type DateInput = {
  /** A real release date the store API gave (epoch milliseconds), or null. NOT the day Kiln first saw the version. */
  storeAt: number | null;
  /** The date of the linked git tag, or null. */
  tagAt: number | null;
  /** The day Kiln first saw the version live (`status_since`): when a sync noticed it, never when it went out. */
  firstSeenAt?: number | null;
};

/**
 * The date of a release (epoch milliseconds) and where it came from, in this order: 1) a real release date from the store API, 2) the date of
 * the linked git tag, 3) the day Kiln first saw the version live (`first_seen`: a lower bound, so callers show it as approximate). Null when none
 * has one (a gap is a gap, never "today").
 */
export function releaseDate(input: DateInput): { at: number; source: DateSource } | null {
  if (input.storeAt != null) return { at: input.storeAt, source: 'store' };
  if (input.tagAt != null) return { at: input.tagAt, source: 'tag' };
  if (input.firstSeenAt != null) return { at: input.firstSeenAt, source: 'first_seen' };
  return null;
}

/** The same as a UTC calendar day (YYYY-MM-DD). */
export function releaseDay(input: DateInput): { day: string; source: DateSource } | null {
  const dated = releaseDate(input);
  return dated ? { day: dateToDay(dated.at), source: dated.source } : null;
}
