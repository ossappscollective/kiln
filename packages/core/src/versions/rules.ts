import type { ReleaseState } from '../release/lifecycle.ts';
import { nextVersion } from '../release/store-version.ts';
import { isCreatableVersion, tryCompareVersions } from './compare.ts';
import { liveOf, type ReleaseFact, storeTimeOf } from './live.ts';

/**
 * "May this version be created?": the SERVER's refusals, as one pure function the client asks BEFORE it offers a button
 * (docs/state-model.md, "Single owners (core)"). The server (`evaluateChecks` of publish/store-version.ts) refuses to create an
 * App Store version when
 *  - the string is not one to three whole numbers (`invalid_version`: `2.0.1.90`, `v2.0`, `2.0-beta`),
 *  - an EDITABLE version already exists (`editable_version_exists`: attach the build to it instead; no connector can delete a version),
 *  - the version already exists in any state (`version_exists`),
 *  - it is not higher than the BAR (`not_higher`: the newest non-editable version that is not older history, see `versionBarOf`: in
 *    review, approved, processing and live all count).
 * The client used to plan "Create release 2.0.1" without asking any of it, so the button led to a refusal.
 *
 * `not_higher` is judged against the bar, which can be HIGHER than what is live (a version in review): it is not the same bar as "newer
 * than live" of the candidate model, and the candidate model now asks this function as well. The bar is the ONE definition of "what a new
 * version has to be higher than" for the server's refusal, the web's offer, the suggested next version and the rename.
 *
 * Pure. ES2017.
 */

export type CreateRefusal =
  | 'invalid_version'
  | 'editable_version_exists'
  | 'version_exists'
  | 'not_higher';

/**
 * One version the store lists, as the rule reads it. `editable`: it can still be edited, so it is the one to use. `status` and `at` are what
 * tells a version that is OLDER HISTORY from one that is live or on its way; both are optional, and without them the rule reads the version
 * alone (as it always did).
 */
export type StoreVersionFact = {
  version: string | null;
  editable: boolean;
  /** The normalized lifecycle of the version; null (or absent): the store state has no mapping (replaced, removed, unknown). */
  status?: ReleaseState | null | undefined;
  /**
   * The store's own time for the version (`storeTimeOf`: when it went out, else when its build was uploaded). Null (or absent): the store
   * gave none. NOT the day the version record was created: a draft is made long before its release.
   */
  at?: number | null | undefined;
};

export type CreateReleaseCheck =
  | { ok: true }
  | {
      ok: false;
      /** The first refusal, in the order of the list above. */
      reason: CreateRefusal;
      /** Every refusal that applies. */
      reasons: CreateRefusal[];
      /** The editable version that is in the way (`editable_version_exists`). */
      editableVersion?: string | null;
      /** The bar the new version has to be higher than (`not_higher`, `versionBarOf`). */
      newestFixed?: string | null;
    };

/** The statuses of a version that is on its way to the store: it counts for the bar whatever its time says. */
const ON_ITS_WAY: readonly ReleaseState[] = ['in_review', 'approved', 'propagating'];

export type VersionBar = {
  /** The version a new one has to be higher than: the newest readable non-editable version that is not older history. Null: none. */
  version: string | null;
  /** The release the history is judged against: the live one (the serving release the store made last). Null: nothing serves. */
  live: string | null;
  /** The non-editable versions the bar did NOT count, because the store made them before the live release (115.1 beside 2.0.1). */
  history: string[];
  /** `time`: at least one version was left out by the store's time; `version`: every non-editable version counted, the newest by number. */
  basis: 'time' | 'version';
};

/**
 * THE BAR a new App Store version has to clear, and the one owner of "the newest version" for a create (docs/state-model.md, "Single
 * owners (core)"). Before: the newest non-editable version BY VERSION STRING, any state and any age, so one old `115.1` kept in the store's
 * list (an app whose builds were once numbered 115.x and whose releases are now 2.0.x) refused `2.0.2` while the store's live version was
 * `2.0.1` (docs/adr/0081-version-bar.md).
 *
 * Counts, from the non-editable versions with a readable number:
 *  - the live release (`liveOf`: the serving release the store made last, by its time, else by number) and every version that is not older
 *    history than it;
 *  - a version ON ITS WAY (in review, approved, propagating) always counts, whatever its time (Apple refuses a new version that is not higher
 *    than one in review, approved, processing or live: unverified by us, kept as the earlier author found it on a real account).
 * Left out: a non-editable version that is neither on its way nor the live release and that the store made BEFORE the live release (its time
 * is below the live release's). That is a superseded or removed version, or a stale row, such as `115.1`.
 *
 * No time on the live release, or on the version: it is not judged and counts (the newest by number, as before). `basis` says which case it
 * was. Apple only (an App Store record, macOS too): Google Play has no such rule (version codes, no version to create).
 */
export function versionBarOf(versions: readonly StoreVersionFact[]): VersionBar {
  type Tagged = ReleaseFact & { fact: StoreVersionFact };
  const fixed = versions.filter(
    (v) => !v.editable && v.version !== null && isCreatableVersion(v.version),
  );
  const liveFacts = liveOf<Tagged>(
    fixed.map((fact) => ({
      fact,
      version: fact.version as string,
      track: null,
      build: null,
      status: fact.status ?? null,
      versionCodes: null,
      storeUpdatedAt: fact.at ?? null,
    })),
    { platform: 'ios' },
  );
  const live = liveFacts.newestLive;
  const liveAt = live === null ? null : storeTimeOf(live);
  const kept: StoreVersionFact[] = [];
  const history: string[] = [];
  for (const fact of fixed) {
    const at = fact.at ?? null;
    const older =
      live !== null &&
      live.fact !== fact &&
      liveAt !== null &&
      at !== null &&
      at < liveAt &&
      (fact.status === null || fact.status === undefined || ON_ITS_WAY.indexOf(fact.status) < 0);
    if (older) history.push(fact.version as string);
    else kept.push(fact);
  }
  let best: string | null = null;
  for (const v of kept) {
    const version = v.version as string;
    if (best === null || (tryCompareVersions(version, best) ?? 0) > 0) best = version;
  }
  return {
    version: best,
    live: live === null ? null : live.version,
    history,
    basis: history.length > 0 ? 'time' : 'version',
  };
}

/** The bar a new version has to be higher than (`versionBarOf`): kept under its first name, which the server and the web import. */
export const newestNonEditableVersion = (versions: readonly StoreVersionFact[]): string | null =>
  versionBarOf(versions).version;

/**
 * The version to offer when the person creates the next one: the next patch of the bar (2.0.1 gives 2.0.2), moved up while the store
 * already has that number in any state. '' when no version is known at all (the person types one) or none can be read. Same bar as the
 * refusal, so what is offered is never refused for being lower than a stale version.
 */
export function suggestedVersionOf(versions: readonly StoreVersionFact[]): string {
  const known = versions.filter((v) => v.version !== null && isCreatableVersion(v.version));
  if (known.length === 0) return '';
  let suggestion = nextVersion(versionBarOf(versions).version);
  for (let i = 0; i < 100 && suggestion !== ''; i++) {
    const taken = known.some((v) => tryCompareVersions(v.version as string, suggestion) === 0);
    if (!taken) break;
    suggestion = nextVersion(suggestion);
  }
  return suggestion;
}

/**
 * The store's versions from the releases a client holds. A release is EDITABLE while it is in preparation (draft, build chosen, ready)
 * or rejected (Apple lets a rejected version be edited and resubmitted). APPROXIMATION: Apple also lists a version waiting for review
 * as editable; the normalized status cannot tell, so the server's own read stays the authority and this is only used to decide whether
 * to OFFER the action.
 */
export function storeVersionsOf(
  releases: readonly Pick<ReleaseFact, 'version' | 'status' | 'releasedAt' | 'storeUpdatedAt'>[],
): StoreVersionFact[] {
  return releases.map((r) => ({
    version: r.version,
    editable:
      r.status === 'draft' ||
      r.status === 'build_chosen' ||
      r.status === 'ready' ||
      r.status === 'rejected',
    status: r.status,
    at: storeTimeOf(r),
  }));
}

/**
 * The server's checks for creating `version` next to these store versions. `{ ok: true }` or the reasons it is refused. The same
 * `version_in_progress` warning of the server (another version is in review) is not a refusal and is not returned here.
 */
export function createReleaseRules(
  version: string,
  versions: readonly StoreVersionFact[],
): CreateReleaseCheck {
  const reasons: CreateRefusal[] = [];
  const creatable = isCreatableVersion(version);
  if (!creatable) reasons.push('invalid_version');
  const editable = versions.filter((v) => v.editable)[0] ?? null;
  if (editable !== null) reasons.push('editable_version_exists');
  let newestFixed: string | null = null;
  if (creatable) {
    const exists = versions.some(
      (v) =>
        v.version !== null &&
        isCreatableVersion(v.version) &&
        tryCompareVersions(v.version, version) === 0,
    );
    if (exists) reasons.push('version_exists');
    else {
      newestFixed = versionBarOf(versions).version;
      if (newestFixed !== null && (tryCompareVersions(version, newestFixed) ?? 1) <= 0)
        reasons.push('not_higher');
    }
  }
  if (reasons.length === 0) return { ok: true };
  return {
    ok: false,
    reason: reasons[0] as CreateRefusal,
    reasons,
    ...(editable !== null ? { editableVersion: editable.version } : {}),
    ...(reasons.indexOf('not_higher') >= 0 ? { newestFixed } : {}),
  };
}
