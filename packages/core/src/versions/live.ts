import { type Platform, supports } from '../platform.ts';
import type { ReleaseState } from '../release/lifecycle.ts';
import {
  compareBuildNumbers,
  compareVersions,
  tryCompareReleases,
  tryCompareVersions,
} from './compare.ts';
import { isProductionTrack } from './tracks.ts';

/**
 * WHAT IS LIVE, and what is left behind by it: the one definition (docs/state-model.md, "Single owners (core)"). Before this file the
 * "live version" was computed ten times: only `live` (portfolio `liveRelease`, releases-table `newestLive`, the Overview "On store" tile),
 * live + rolling_out + halted (the candidates model, `SERVED` of the Play rollout offer), live + rolling_out (`SERVING` of play-promote),
 * the newest NON-editable version (the server's `liveVersionOf`), ordered by `status_since` instead of version (the pipeline). A phased
 * 1.19.0 was "On store: 1.18.0" on one screen and live on the next.
 *
 * THE SERVING SET. A release is SERVING when users can get it from the store now. Each status, and why:
 *  - `live`        serving. It is the store's current version.
 *  - `rolling_out` serving. A phased release (Apple) or a staged rollout (Google Play `inProgress`): some users have it, and it is the
 *                  version the store lists as current. A new version has to be higher than it, an older draft is behind it.
 *  - `halted`      serving. A paused rollout still is the current version for the users who got it, and its version number is taken.
 *                  Treating it as "not live" would make the build it was cut from look like a new candidate.
 *  - `propagating` NOT serving. Google Play only: the edit is committed but not visible yet (minutes to hours). It becomes
 *                  `rolling_out` or `live` on its own; until then it must not move the live version.
 *  - `approved`    NOT serving. Accepted by review, waiting for a release.
 *  - `in_review`, `rejected`  NOT serving. Past "Prepare", before the store shows it.
 *  - `draft`, `build_chosen`, `ready`  NOT serving; these are PREPARING (still editable and submittable).
 *  - `null`        (the store state has no mapping) NOT serving: never guessed.
 *
 * GOOGLE PLAY. Only the PRODUCTION track serves users at large; internal, closed and open testing releases reach testers only. An
 * internal release that is `live`/`completed` is therefore NOT what is live (the pipeline used to count it).
 *
 * ORDER. Apple: newest first by the STORE'S TIME (when the release went out, else when its build was uploaded: `releasedAt`, `storeUpdatedAt`),
 * then by VERSION, then build; `statusSince` only breaks a tie. Google Play: the highest version code, then version. The store's time comes
 * first because a version NUMBER says nothing about which release is the newest one: an app whose old builds were numbered 115.1 and whose
 * releases are now 2.0.x has a higher version string on the older release (docs/adr/0080-stale-builds.md). Only when both releases carry a
 * time, and the times differ; releases with no time (a store that gives none, older rows) keep the order by version. The old `status_since`
 * order let an old draft or a re-synced old release outrank a newer one, so it stays a tie-break only.
 *
 * WHAT IS OLDER THAN THE LATEST RELEASE (`builtBeforeLive`, `isOlderThanRelease`): a build is older when the store uploaded it BEFORE the
 * build of the live release (Apple), or its version code is not above production's (Google Play); never by the version string alone.
 *
 * Pure. ES2017.
 */

/** The facts of one store release that these rules read. `ReleaseSummary` of the web app fits. */
export type ReleaseFact = {
  id?: string | undefined;
  appId?: string | undefined;
  version: string;
  /** The Play track; null on Apple. */
  track: string | null;
  build: string | null;
  status: ReleaseState | null;
  versionCodes: readonly string[] | null;
  /** When the server first saw the release in its current state. Only a tie-break. */
  statusSince?: number | null | undefined;
  /** When the store uploaded the build this release uses (Apple; null when the store does not say, Google Play never does). */
  storeUpdatedAt?: number | null | undefined;
  /** A real release date the store gave (an App Store phased release's start, the public lookup's date), or null. */
  releasedAt?: number | null | undefined;
};

export const SERVING_STATUSES: readonly ReleaseState[] = ['live', 'rolling_out', 'halted'];
/** Still editable and submittable. */
export const PREPARING_STATUSES: readonly ReleaseState[] = ['draft', 'build_chosen', 'ready'];
/** Past "Prepare": submitted, decided or on its way out (the release pipeline's business, not the candidate's). */
export const PAST_PREPARE_STATUSES: readonly ReleaseState[] = [
  'in_review',
  'rejected',
  'approved',
  'propagating',
  ...SERVING_STATUSES,
];

export const isServingStatus = (status: ReleaseState | null): boolean =>
  status !== null && SERVING_STATUSES.indexOf(status) >= 0;
export const isPreparingStatus = (status: ReleaseState | null): boolean =>
  status !== null && PREPARING_STATUSES.indexOf(status) >= 0;
export const isPastPrepareStatus = (status: ReleaseState | null): boolean =>
  status !== null && PAST_PREPARE_STATUSES.indexOf(status) >= 0;

/** The version codes of a release as numbers (non-numeric codes are dropped). */
export const codesOfRelease = (r: Pick<ReleaseFact, 'versionCodes'>): number[] =>
  (r.versionCodes ?? []).map((c) => Number(c)).filter((n) => Number.isFinite(n));

/** The highest version code of a release, or null. */
export const topCodeOf = (r: Pick<ReleaseFact, 'versionCodes'>): number | null => {
  const codes = codesOfRelease(r);
  return codes.length === 0 ? null : Math.max(...codes);
};

/** The highest of these version codes (strings), or -1 when none is a number. */
export const topOfCodes = (codes: readonly string[]): number =>
  Math.max(-1, ...codes.map((c) => Number(c)).filter((n) => Number.isFinite(n)));

export type LiveRef = {
  version: string;
  build: string | null;
  codes: string[];
  /** When the store uploaded the live release's build, when it says: the line a build must be after to be newer than this release. */
  builtAt?: number | null | undefined;
};

export type LiveFacts<R extends ReleaseFact = ReleaseFact> = {
  platform: Platform;
  /** Every serving release (see the file comment), newest first. Google Play: production only. */
  serving: R[];
  /** The serving releases that are `live`, `rolling_out` and `halted`, each newest first. */
  live: R[];
  rollingOut: R[];
  halted: R[];
  /** The release that defines "what is live": the first of `serving`; null when nothing serves. */
  newestLive: R | null;
  /** `newestLive` as version, build and codes; null when nothing serves. */
  ref: LiveRef | null;
};

const since = (r: Pick<ReleaseFact, 'statusSince'>): number => r.statusSince ?? 0;

/** The store's own time for a release (it went out, else its build was uploaded), or null. Only comparable between two releases that have one. */
export const storeTimeOf = (r: Pick<ReleaseFact, 'releasedAt' | 'storeUpdatedAt'>): number | null =>
  r.releasedAt ?? r.storeUpdatedAt ?? null;

type MadeFact = Pick<
  ReleaseFact,
  'version' | 'build' | 'statusSince' | 'releasedAt' | 'storeUpdatedAt'
>;

/**
 * Apple: which of two releases the store made LAST, as a sort order (negative: `a` first). The store's time first, only when both releases
 * carry one and the times differ; else the version, then the build, then `statusSince` as a tie-break. The one order of "newest" for
 * releases of an App Store record: `liveOf`, the create-version bar (`versionBarOf`) and the metadata lock read it.
 */
export function newestMadeFirst(a: MadeFact, b: MadeFact): number {
  const ta = storeTimeOf(a);
  const tb = storeTimeOf(b);
  if (ta !== null && tb !== null && ta !== tb) return tb - ta;
  return (
    compareVersions(b.version, a.version) ||
    compareBuildNumbers(b.build, a.build) ||
    since(b) - since(a)
  );
}

/**
 * The serving releases of one record and which one is live. `platform` decides the rule (tracks: Google Play, production only).
 * Never mutates `releases`.
 */
export function liveOf<R extends ReleaseFact>(
  releases: readonly R[],
  options: { platform: Platform },
): LiveFacts<R> {
  const play = supports(options.platform, 'releaseTracks');
  const serving = releases
    .filter((r) => isServingStatus(r.status) && (!play || isProductionTrack(r.track)))
    .sort((a, b) => {
      if (play) {
        const byCode = (topCodeOf(b) ?? -1) - (topCodeOf(a) ?? -1);
        if (byCode !== 0) return byCode;
        // Google Play gives no time: the version, then the build.
        return (
          compareVersions(b.version, a.version) ||
          compareBuildNumbers(b.build, a.build) ||
          since(b) - since(a)
        );
      }
      return newestMadeFirst(a, b);
    });
  const withStatus = (s: ReleaseState) => serving.filter((r) => r.status === s);
  const newest = serving[0] ?? null;
  return {
    platform: options.platform,
    serving,
    live: withStatus('live'),
    rollingOut: withStatus('rolling_out'),
    halted: withStatus('halted'),
    newestLive: newest,
    ref:
      newest === null
        ? null
        : {
            version: newest.version,
            build: newest.build,
            codes: (newest.versionCodes ?? []).slice(),
            ...(newest.storeUpdatedAt === null || newest.storeUpdatedAt === undefined
              ? {}
              : { builtAt: newest.storeUpdatedAt }),
          },
  };
}

export type ObsoleteReason = 'older_than_live' | 'same_as_live';

/**
 * Why this release is LEFT BEHIND by what is live, or null. Only a release still in preparation (draft, build chosen, ready) can be
 * obsolete: it can never be submitted. Apple: its version is lower than (or the same as) the live version. Google Play: its version
 * codes are all lower than the live production codes (a draft with a lower top code can never roll out).
 */
export function obsoleteReasonOf(
  release: Pick<ReleaseFact, 'version' | 'status' | 'versionCodes'>,
  live: Pick<LiveFacts, 'platform' | 'ref'>,
): ObsoleteReason | null {
  if (live.ref === null || !isPreparingStatus(release.status)) return null;
  if (supports(live.platform, 'releaseTracks')) {
    const top = topCodeOf(release);
    const liveTop = topOfCodes(live.ref.codes);
    return top !== null && liveTop >= 0 && top < liveTop ? 'older_than_live' : null;
  }
  const cmp = tryCompareVersions(release.version, live.ref.version);
  return cmp === -1 ? 'older_than_live' : cmp === 0 ? 'same_as_live' : null;
}

/** Whether this release is left behind by what is live (see `obsoleteReasonOf`). */
export const isObsolete = (
  release: Pick<ReleaseFact, 'version' | 'status' | 'versionCodes'>,
  live: Pick<LiveFacts, 'platform' | 'ref'>,
): boolean => obsoleteReasonOf(release, live) !== null;

/**
 * Whether a bare VERSION number is not newer than what is live (Apple rule; no status, no codes): true when it is lower than or the same as
 * the live version. False when it cannot be read or nothing is live (never judged).
 */
export function isObsoleteVersion(version: string, live: Pick<LiveFacts, 'ref'>): boolean {
  if (live.ref === null) return false;
  const cmp = tryCompareVersions(version, live.ref.version);
  return cmp === -1 || cmp === 0;
}

/**
 * Whether the store uploaded a build BEFORE the build of the live release: such a build is older than the latest release whatever its
 * version string says (115.1 is a higher number than 2.0.2, and an older build). False when either time is not known (never judged).
 */
export function builtBeforeLive(
  uploadedAt: number | null | undefined,
  live: Pick<LiveFacts, 'ref'>,
): boolean {
  const at = live.ref?.builtAt;
  return uploadedAt !== null && uploadedAt !== undefined && at !== null && at !== undefined
    ? uploadedAt < at
    : false;
}

/**
 * Whether a build (version and number) is newer than what is live: true, false, or null when it cannot be told. A build the store
 * uploaded before the live release's build is never newer (`builtBeforeLive`), whatever its version string.
 */
export function isNewerThanLive(
  build: {
    version: string | null;
    buildNumber: string | null;
    uploadedAt?: number | null | undefined;
  },
  live: Pick<LiveFacts, 'ref'>,
): boolean | null {
  if (live.ref === null) return true;
  if (builtBeforeLive(build.uploadedAt, live)) return false;
  const cmp = tryCompareReleases(
    { version: build.version, build: build.buildNumber },
    { version: live.ref.version, build: live.ref.build },
  );
  return cmp === null ? null : cmp === 1;
}

/** What a list needs to judge one build or file against the latest release. */
export type DatedBuild = {
  version?: string | null | undefined;
  /** The build number, or the Play version code. */
  buildNumber?: string | null | undefined;
  /** The store's upload time, or the time CI made the file; null when not known. */
  at: number | null;
};

/**
 * Whether a build or a file is OLDER THAN THE LATEST RELEASE (the one rule of the Overview, the Test builds page and the pipeline: a list
 * shows builds newer than what is live, the rest is one click away). Apple: made no later than the build of the live release; when a
 * time is missing, version then build number as a fallback (a version that cannot be read is never judged). Google Play: its version code
 * is not above production's. Never the version string alone: 115.1 is a higher number than 2.0.2. Nothing live: nothing is older.
 */
export function isOlderThanRelease(
  item: DatedBuild,
  live: Pick<LiveFacts, 'platform' | 'ref'>,
): boolean {
  const ref = live.ref;
  if (ref === null) return false;
  if (supports(live.platform, 'releaseTracks')) {
    const top = topOfCodes(ref.codes);
    const code = Number(item.buildNumber);
    return (
      top >= 0 &&
      item.buildNumber !== null &&
      item.buildNumber !== undefined &&
      Number.isFinite(code) &&
      code <= top
    );
  }
  const at = ref.builtAt;
  if (at !== null && at !== undefined && item.at !== null) return item.at <= at;
  const order = tryCompareReleases(
    { version: item.version ?? null, build: item.buildNumber ?? null },
    { version: ref.version, build: ref.build },
  );
  return order === -1 || order === 0;
}
