// Tracker release names (docs/adr/0075-error-tracker.md): an error tracker calls a release by its own name, and the name is one more spelling of the release a
// store lists. This file reads the usual spellings and links a tracker release to a store version, with the rules of release-identity.ts. Pure: no I/O.
// Written for the ES2017 web build: no flatMap or fromEntries.
//
// The spellings, from real data (docs/spikes/error-tracker-glitchtip.md) and from what the SDKs write by default:
//   com.acme.notes@ios@2.8.0+412       bundle id, a variant that names the platform, version and build   (GlitchTip project of a React Native app)
//   com.acme.notes@android.playstore@2.8.0+412
//   com.acme.notes@2.8.0+412           the default of the Sentry SDKs: package@version+build
//   2.8.0 (412)                        version and build, as a Cordova or JS plugin writes it
//   2.8.0+412, 2.8.0                   version only
//
// The rules, the same as for git tags:
// - A WRONG LINK IS WORSE THAN A MISSING ONE: a name that fits two store releases' builds, or that several names of different builds fit equally, stays unmatched.
// - The version is compared as written (`2.8` is not `2.8.0`, `2.00.1` is not `2.0.1`).
// - A name that names another app (its bundle id is not this app's) or another platform (variant `android` for an iOS app) is IGNORED, not unmatched: it is
//   someone else's release (one tracker project can hold several apps).
// - A person's link wins: its version is not linked again and its name is not offered to another version.
// - A build the name carries and the store contradicts is a conflict, not a link.
import type { Platform } from '../platform.ts';
import { buildsOf, type IdentityRelease } from './release-identity.ts';

export const TRACKER_RELEASE_SPELLINGS = [
  'bundle_variant_version_build', // com.acme.notes@ios@2.8.0+412
  'bundle_version_build', //        com.acme.notes@2.8.0+412
  'bundle_variant_version', //      com.acme.notes@ios@2.8.0
  'bundle_version', //              com.acme.notes@2.8.0
  'version_paren_build', //         2.8.0 (412)
  'version_build', //               2.8.0+412
  'version', //                     2.8.0
] as const;
export type TrackerReleaseSpelling = (typeof TRACKER_RELEASE_SPELLINGS)[number];

export type ParsedTrackerRelease = {
  bundleId: string | null;
  /** The word between the bundle id and the version (`ios`, `android.playstore`), or null. */
  variant: string | null;
  version: string;
  build: string | null;
  spelling: TrackerReleaseSpelling;
};

export const MAX_TRACKER_RELEASE = 200;
const VERSION = /^(\d{1,5}(?:\.\d{1,5}){0,3}(?:-[0-9A-Za-z][0-9A-Za-z.]{0,19})?)(?:\+(\d{1,10}))?$/;
const PAREN = /^(.*\S) \((\d{1,10})\)$/;
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const VARIANT = /^[A-Za-z][A-Za-z0-9._-]{0,40}$/;

const stripZeros = (n: string) => n.replace(/^0+(?=\d)/, '');

/** Reads one tracker release name. Null when it is not a version of an app (a commit sha, `latest`, a date). */
export function parseTrackerRelease(name: string): ParsedTrackerRelease | null {
  const text = name.trim();
  if (text.length === 0 || text.length > MAX_TRACKER_RELEASE) return null;
  let body = text;
  let parenBuild: string | null = null;
  const paren = PAREN.exec(text);
  if (paren) {
    body = paren[1] as string;
    parenBuild = paren[2] as string;
  } else if (/\s/.test(text)) return null;
  const parts = body.split('@');
  if (parts.length > 3) return null;
  const last = parts[parts.length - 1] as string;
  const v = VERSION.exec(last);
  if (!v) return null;
  const version = v[1] as string;
  const inline = v[2] !== undefined ? stripZeros(v[2]) : null;
  if (inline !== null && parenBuild !== null) return null;
  const build = inline ?? (parenBuild !== null ? stripZeros(parenBuild) : null);
  let bundleId: string | null = null;
  let variant: string | null = null;
  if (parts.length >= 2) {
    bundleId = parts[0] as string;
    if (!BUNDLE.test(bundleId)) return null;
  }
  if (parts.length === 3) {
    variant = parts[1] as string;
    if (!VARIANT.test(variant)) return null;
  }
  let spelling: TrackerReleaseSpelling;
  if (bundleId !== null) {
    if (variant !== null)
      spelling = build !== null ? 'bundle_variant_version_build' : 'bundle_variant_version';
    else spelling = build !== null ? 'bundle_version_build' : 'bundle_version';
  } else if (parenBuild !== null) spelling = 'version_paren_build';
  else spelling = build !== null ? 'version_build' : 'version';
  return { bundleId, variant, version, build, spelling };
}

/** The platform a variant word names, `'unknown'` for a word that names none (`beta`, `playstore`), so only a known word can contradict. */
export function variantPlatform(variant: string): Platform | 'unknown' {
  const w = variant.toLowerCase();
  if (/^(ios|iphone|ipados)([._-]|$)/.test(w)) return 'ios';
  if (/^(macos|mac|osx)([._-]|$)/.test(w)) return 'macos';
  if (/^android([._-]|$)/.test(w)) return 'android';
  return 'unknown';
}

export const TRACKER_UNMATCHED_REASONS = [
  'no_release', // no store release has this version
  'ambiguous', // several names of the same store version carry different builds and the store has none to choose
  'build_mismatch', // the version fits but the build in the name is not one of the store's
  'unreadable', // the name is not a version of an app
  'claimed', // the name or the version belongs to a link a person made
] as const;
export type TrackerUnmatchedReason = (typeof TRACKER_UNMATCHED_REASONS)[number];

export type TrackerIgnoredReason = 'other_app' | 'other_platform';

export type TrackerMatch = {
  /** The store version. */
  version: string;
  /** The tracker release name, as the tracker writes it. */
  name: string;
  /** The build the name carries, or the store's single build when the name has none. */
  build: string | null;
  spelling: TrackerReleaseSpelling;
  /** `high`: the bundle id and the platform agree (and the build, when both have one). `medium`: no bundle id, or a variant that names no platform. `low`: a bare version. */
  confidence: 'high' | 'medium' | 'low';
  /** Other names that are spellings of the same release (`bundleId@2.8.0+412` next to `bundleId@ios@2.8.0+412`). */
  alsoNames: string[];
};

export type TrackerResolution = {
  matches: TrackerMatch[];
  unmatched: { name: string; reason: TrackerUnmatchedReason }[];
  ignored: { name: string; reason: TrackerIgnoredReason }[];
};

export type TrackerResolveInput = {
  platform: Platform;
  /** The bundle id or package name of the app. */
  bundleId: string;
  releases: readonly IdentityRelease[];
  /** The release names the tracker lists for the project. */
  names: readonly string[];
  /** Links a person made for the tracker release: their versions and names are left alone. */
  person?: readonly { version: string; trackerRelease: string | null }[];
};

const RANK: Record<TrackerReleaseSpelling, number> = {
  bundle_variant_version_build: 0,
  bundle_version_build: 1,
  bundle_variant_version: 2,
  bundle_version: 3,
  version_paren_build: 4,
  version_build: 5,
  version: 6,
};

type Cand = { name: string; p: ParsedTrackerRelease; confidence: 'high' | 'medium' | 'low' };

/**
 * Links the tracker releases of one project to the store releases of one app record. Deterministic: the same input gives the same matches, in the order of
 * `releases`. A name with no sure fit is in `unmatched` with the reason; a name that belongs to another app or platform is in `ignored`.
 */
export function resolveTrackerReleases(input: TrackerResolveInput): TrackerResolution {
  const appId = input.bundleId.toLowerCase();
  const person = input.person ?? [];
  const personVersions = new Set(person.map((p) => p.version));
  const personNames = new Set<string>();
  for (const p of person) if (p.trackerRelease) personNames.add(p.trackerRelease);

  const out: TrackerResolution = { matches: [], unmatched: [], ignored: [] };
  const byVersion = new Map<string, Cand[]>();
  const storeVersions = new Set(input.releases.map((r) => r.version));

  for (const name of input.names) {
    const p = parseTrackerRelease(name);
    if (!p) {
      out.unmatched.push({ name, reason: 'unreadable' });
      continue;
    }
    if (p.bundleId !== null && p.bundleId.toLowerCase() !== appId) {
      out.ignored.push({ name, reason: 'other_app' });
      continue;
    }
    let confidence: Cand['confidence'] =
      p.bundleId !== null ? 'high' : p.build !== null ? 'medium' : 'low';
    if (p.variant !== null) {
      const vp = variantPlatform(p.variant);
      if (vp === 'unknown') confidence = confidence === 'high' ? 'medium' : confidence;
      else if (vp !== input.platform) {
        out.ignored.push({ name, reason: 'other_platform' });
        continue;
      }
    }
    if (personNames.has(name) || personVersions.has(p.version)) {
      out.unmatched.push({ name, reason: 'claimed' });
      continue;
    }
    if (!storeVersions.has(p.version)) {
      out.unmatched.push({ name, reason: 'no_release' });
      continue;
    }
    const list = byVersion.get(p.version);
    if (list) list.push({ name, p, confidence });
    else byVersion.set(p.version, [{ name, p, confidence }]);
  }

  for (const release of input.releases) {
    const cands = byVersion.get(release.version);
    if (!cands) continue;
    const mine = buildsOf(release.build);
    const fit: Cand[] = [];
    for (const c of cands) {
      if (c.p.build !== null && mine.length > 0 && mine.indexOf(c.p.build) === -1) {
        out.unmatched.push({ name: c.name, reason: 'build_mismatch' });
        continue;
      }
      fit.push(c);
    }
    if (fit.length === 0) continue;
    // Names that carry different builds, and a store that has none to choose from: nothing says which one is this release.
    const builds = new Set<string>();
    for (const c of fit) if (c.p.build !== null) builds.add(c.p.build);
    if (builds.size > 1 && mine.length !== 1) {
      for (const c of fit) out.unmatched.push({ name: c.name, reason: 'ambiguous' });
      continue;
    }
    // With one store build, a name for another build was filtered above; several store builds (Google Play) and one named build are fine.
    const best = [...fit].sort(
      (a, b) =>
        RANK[a.p.spelling] - RANK[b.p.spelling] ||
        a.name.length - b.name.length ||
        (a.name < b.name ? -1 : 1),
    )[0] as Cand;
    out.matches.push({
      version: release.version,
      name: best.name,
      build: best.p.build ?? (mine.length === 1 ? (mine[0] as string) : null),
      spelling: best.p.spelling,
      confidence: best.confidence,
      alsoNames: fit
        .filter((c) => c !== best)
        .map((c) => c.name)
        .sort(),
    });
  }
  return out;
}

/**
 * Whose release a tracker release name is, for an app: `no` when the name names another app (its bundle id) or another platform (its variant), `yes` when the bundle
 * id agrees, `unknown` when the name says nothing about whose it is (a bare version, or no bundle id). Used to leave out the issues and releases of other apps that
 * share one tracker project.
 */
export function trackerReleaseOwner(
  name: string | null,
  app: { platform: Platform; bundleId: string },
): 'yes' | 'no' | 'unknown' {
  if (name === null) return 'unknown';
  const p = parseTrackerRelease(name);
  if (!p) return 'unknown';
  if (p.bundleId !== null && p.bundleId.toLowerCase() !== app.bundleId.toLowerCase()) return 'no';
  if (p.variant !== null) {
    const vp = variantPlatform(p.variant);
    if (vp !== 'unknown' && vp !== app.platform) return 'no';
  }
  return p.bundleId !== null ? 'yes' : 'unknown';
}

/** The store version of each tracker release name that was linked (the name and its other spellings), for splitting a series by version. */
export function versionByTrackerName(resolution: TrackerResolution): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of resolution.matches) {
    map.set(m.name, m.version);
    for (const n of m.alsoNames) map.set(n, m.version);
  }
  return map;
}
