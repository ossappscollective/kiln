import {
  byFamily,
  compareVersions,
  LOCKED_RELEASE_STATES,
  type Platform,
  platformLabel,
  type ReleaseState,
  sortPlatforms,
  supports,
} from '@kiln/core';
import { parseViewPath } from './app-scope.ts';
import { formatList } from './i18n/format.ts';
import { k, t } from './i18n/t.ts';
import { compareReleases, latestRelease, leftBehindOf, urgencyOf } from './portfolio.ts';
import type { ReleaseSummary } from './types.ts';

/**
 * The header of a versioned app page, as pure functions: the version and locale pickers (the platform
 * control is lib/app-scope.ts), what the address keeps of them, the state of each version as a word
 * and a dot, and which versions a store no longer lets anyone edit. Versions come from the store
 * releases the app screen has already loaded; nothing here reads a store or the network.
 *
 * Address: `#/portfolio/<id>/<section>?platform=ios&version=2.4.0&locale=en-US`. Every tab of the
 * app reads the same three, so a choice made on one page is still there on the next.
 */

// ---------------------------------------------------------------------------------------------
// The address

export type HeaderParams = { version: string | null; locale: string | null };

/** The version and locale the address asks for. Empty values read as nothing. */
export function headerParams(hash: string): HeaderParams {
  const { query } = parseViewPath(hash);
  const clean = (value: string | null): string | null =>
    value === null || value.trim() === '' ? null : value.trim();
  return { version: clean(query.get('version')), locale: clean(query.get('locale')) };
}

/** The same address with another version and/or locale (null removes it); the rest of the query stays. */
export function withHeaderParams(hash: string, patch: Partial<HeaderParams>): string {
  const at = hash.indexOf('?');
  const path = at < 0 ? hash : hash.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : hash.slice(at + 1));
  for (const name of ['version', 'locale'] as const) {
    if (!(name in patch)) continue;
    const value = patch[name];
    if (value === null || value === undefined || value === '') params.delete(name);
    else params.set(name, value);
  }
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

/**
 * The locale whose side panel the address asks to open (`?panel=fr-FR`). It is NOT a header choice: only a click that opens the
 * panel, or a deliberate deep link, writes it, and `carryHeaderParams` never copies it, so moving to another section drops it.
 */
export function panelOf(hash: string): string | null {
  const value = parseViewPath(hash).query.get('panel');
  return value === null || value.trim() === '' ? null : value.trim();
}

/** The same address with the panel opened on a locale (null closes it); the rest of the query stays. */
export function withPanel(hash: string, panel: string | null): string {
  const at = hash.indexOf('?');
  const path = at < 0 ? hash : hash.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : hash.slice(at + 1));
  if (panel === null || panel === '') params.delete('panel');
  else params.set('panel', panel);
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

/** Copies the version and locale of the current address onto a link, so a tab link keeps them. */
export function carryHeaderParams(href: string, hash: string): string {
  const { version, locale } = headerParams(hash);
  if (version === null && locale === null) return href;
  const at = href.indexOf('?');
  const path = at < 0 ? href : href.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : href.slice(at + 1));
  if (version !== null && !params.has('version')) params.set('version', version);
  if (locale !== null && !params.has('locale')) params.set('locale', locale);
  return `${path}?${params.toString()}`;
}

// ---------------------------------------------------------------------------------------------
// The state of a version

export type VersionTone = 'ok' | 'info' | 'accent' | 'warn' | 'bad' | 'neutral';
export type VersionState = { label: string; tone: VersionTone };

/** The word a version carries in the picker. Apple's editable state is called what the App Store calls it. */
export function versionState(status: ReleaseState | null, platform: Platform): VersionState {
  switch (status) {
    case 'draft':
    case 'build_chosen':
      return {
        label: t(
          byFamily(platform, {
            apple: k('app:version.prepare'),
            google: k('portfolio:status.draft.label'),
          }),
        ),
        tone: 'neutral',
      };
    case 'ready':
      return { label: t('app:version.readyToSubmit'), tone: 'info' };
    case 'in_review':
      return { label: t('portfolio:status.inReview.label'), tone: 'info' };
    case 'rejected':
      return { label: t('portfolio:status.rejected.label'), tone: 'bad' };
    case 'approved':
      return { label: t('portfolio:status.approved.label'), tone: 'accent' };
    case 'propagating':
      return { label: t('portfolio:status.propagating.label'), tone: 'info' };
    case 'rolling_out':
      return { label: t('portfolio:status.rollingOut.label'), tone: 'info' };
    case 'live':
      return { label: t('portfolio:status.live.label'), tone: 'ok' };
    case 'halted':
      return { label: t('portfolio:status.halted.label'), tone: 'warn' };
    default:
      return { label: t('app:version.unknown'), tone: 'neutral' };
  }
}

/** What the one dot of a version shows when its platforms differ: the most urgent state (the one order of `RELEASE_URGENCY`). */
const urgency = urgencyOf;

// ---------------------------------------------------------------------------------------------
// The versions of an app

export type VersionOption = {
  version: string;
  /** The state of the version; when the platforms differ, that of the most urgent one. */
  state: VersionState;
  /** "iOS Live · Android Draft" when the platforms in scope differ, else ''. */
  detail: string;
  /** The platforms in scope that have this version. */
  platforms: Platform[];
  /** One release per platform: the most public track on Play. */
  releases: ReleaseSummary[];
};

/** The release that stands for a platform's version: the most public track, then the highest build. */
function pick(
  list: readonly ReleaseSummary[],
  platform: Platform,
  version: string,
): ReleaseSummary | null {
  return (
    list.filter((r) => r.platform === platform && r.version === version).sort(compareReleases)[0] ??
    null
  );
}

/**
 * The versions of the platforms in scope, newest first, each with its state. A version that only one
 * platform has is listed once with that platform's state.
 */
export function buildVersionOptions(
  releases: readonly ReleaseSummary[],
  platforms: readonly Platform[],
  limit = 40,
): VersionOption[] {
  const scoped = releases.filter((r) => platforms.includes(r.platform));
  // A version that is old history (the store made it before the live release: a stale 115.1 beside the live 2.0.1) comes after the others: the page
  // opens on the newest version that is not (`resolveVersion` takes the first), and the old one is still in the list.
  const behind = leftBehindOf(scoped);
  const history = (version: string): boolean =>
    scoped.filter((r) => r.version === version).every((r) => behind.has(r));
  const versions = [...new Set(scoped.map((r) => r.version))]
    .sort((a, b) => Number(history(a)) - Number(history(b)) || compareVersions(b, a))
    .slice(0, limit);
  return versions.map((version) => {
    const mine = sortPlatforms(
      platforms.filter((p) => scoped.some((r) => r.platform === p && r.version === version)),
    );
    const chosen = mine
      .map((p) => pick(scoped, p, version))
      .filter((r): r is ReleaseSummary => r !== null);
    const lead = [...chosen].sort(
      (a, b) => urgency(a.status) - urgency(b.status),
    )[0] as ReleaseSummary;
    const states = chosen.map((r) => versionState(r.status, r.platform));
    // The same status on two stores is one state even when the stores name it differently.
    const differ = chosen.some((r) => r.status !== chosen[0]?.status);
    return {
      version,
      state: versionState(lead.status, lead.platform),
      detail: differ
        ? chosen
            .map((r, i) =>
              t('app:version.onPlatform', {
                platform: platformLabel(r.platform),
                state: (states[i] as VersionState).label,
              }),
            )
            .join(' · ')
        : '',
      platforms: mine,
      releases: chosen,
    };
  });
}

/** The version to show: the one asked for when it exists, else the newest; null when there is none. */
export function resolveVersion(
  requested: string | null,
  options: readonly VersionOption[],
): string | null {
  if (requested !== null && options.some((o) => o.version === requested)) return requested;
  return options[0]?.version ?? null;
}

/** One line for the picker button and an option: "2.4.0 · Prepare for submission". */
export const optionText = (option: Pick<VersionOption, 'version' | 'state' | 'detail'>): string =>
  `${option.version} · ${option.detail !== '' ? option.detail : option.state.label}`;

// ---------------------------------------------------------------------------------------------
// Locked versions

/**
 * Apple freezes a version once it is released, waiting for review or approved (the same list the server enforces, `@kiln/core`
 * metadata-lock). Play listings are not tied to a release and never lock.
 */
export const isLockedState = (status: ReleaseState | null, platform: Platform): boolean =>
  status !== null &&
  !supports(platform, 'transactionalEdits') &&
  (LOCKED_RELEASE_STATES as readonly string[]).includes(status);

type LockWords = { is: string; version: string };
const LOCK_LIVE: LockWords = { is: k('app:lock.is.live'), version: k('app:lock.version.live') };
const LOCK_IN_REVIEW: LockWords = {
  is: k('app:lock.is.inReview'),
  version: k('app:lock.version.inReview'),
};
const LOCK_APPROVED: LockWords = {
  is: k('app:lock.is.approved'),
  version: k('app:lock.version.approved'),
};
const LOCK_HALTED: LockWords = {
  is: k('app:lock.is.halted'),
  version: k('app:lock.version.halted'),
};
const LOCK_ROLLING_OUT: LockWords = {
  is: k('app:lock.is.rollingOut'),
  version: k('app:lock.version.rollingOut'),
};

/** The messages that say a locked state ("is live", "This version is live"): one object per state, so equal states compare equal. */
const lockWord = (status: ReleaseState): LockWords =>
  status === 'live'
    ? LOCK_LIVE
    : status === 'in_review'
      ? LOCK_IN_REVIEW
      : status === 'approved'
        ? LOCK_APPROVED
        : status === 'halted'
          ? LOCK_HALTED
          : LOCK_ROLLING_OUT;

export type LockInfo = {
  /** Platforms whose release of the version is locked. */
  locked: Platform[];
  /** Platforms in scope that can still be edited (including those without this version yet). */
  editable: Platform[];
  /** Every platform in scope is locked. */
  all: boolean;
  /** The banner sentence, '' when nothing is locked. */
  text: string;
};

export const noLock: LockInfo = { locked: [], editable: [], all: false, text: '' };

/**
 * Whether the selected version can be edited on each platform in scope, and the sentence that says so.
 * A platform without this version is open for editing, unless `fallbackToNewest` is set (the version was not
 * chosen by the person, only defaulted): then its own newest release stands in, so a default never opens
 * a platform whose newest version is live just because its numbering differs.
 */
export function lockInfo(
  releases: readonly ReleaseSummary[],
  version: string | null,
  platforms: readonly Platform[],
  options: { fallbackToNewest?: boolean } = {},
): LockInfo {
  const scope = sortPlatforms(platforms);
  if (version === null) return { ...noLock, editable: scope };
  const rows = scope.map((platform) => {
    const release =
      pick(releases, platform, version) ??
      (options.fallbackToNewest ? latestRelease(releases, platform) : null);
    const status = release?.status ?? null;
    return { platform, status, locked: isLockedState(status, platform) };
  });
  const locked = rows.filter((r) => r.locked);
  const editable = rows.filter((r) => !r.locked).map((r) => r.platform);
  if (locked.length === 0) return { locked: [], editable, all: false, text: '' };
  const words = [...new Set(locked.map((r) => lockWord(r.status as ReleaseState)))];
  const names = (list: readonly Platform[]) => formatList(list.map(platformLabel));
  // "iOS and macOS are live, Android is rolling out": platforms in the same state are named together.
  const said = formatList(
    words.map((word) => {
      const group = locked
        .filter((r) => lockWord(r.status as ReleaseState) === word)
        .map((r) => r.platform);
      return t(word.is, { count: group.length, names: names(group) });
    }),
    { type: 'unit' },
  );
  let text: string;
  if (editable.length === 0 && words.length === 1) {
    const versionKey = (words[0] as LockWords).version;
    text = t(versionKey);
  } else if (editable.length === 0) {
    text = t('app:lock.allLocked', { said });
  } else {
    text = t('app:lock.someLocked', { said, names: names(locked.map((r) => r.platform)) });
  }
  return { locked: locked.map((r) => r.platform), editable, all: editable.length === 0, text };
}

// ---------------------------------------------------------------------------------------------
// Locales

/** The union of the locale lists the screens have loaded, sorted, each once. Empty entries are dropped. */
export function mergeLocales(lists: readonly (readonly string[])[]): string[] {
  const all = new Set<string>();
  for (const list of lists) for (const locale of list) if (locale.trim() !== '') all.add(locale);
  return [...all].sort((a, b) => a.localeCompare(b));
}

/** The locale to use: the one asked for when it is known, else null (every locale). */
export const resolveLocale = (
  requested: string | null,
  locales: readonly string[],
): string | null => (requested !== null && locales.includes(requested) ? requested : null);

// ---------------------------------------------------------------------------------------------
// Which pages carry the header

export type PickerSet = { version: boolean; locale: boolean };

/**
 * The pickers a page shows, or null for a page without them (the dashboard, reviews, workflows, builds,
 * settings, and one open release). Store listing and assets: version and locale. Releases: version only (a
 * release has no locale). ASO: only its fit view, which is read per locale of the live listing.
 */
export function pickersFor(
  section: string,
  options: { asoView?: string; releaseOpen?: boolean } = {},
): PickerSet | null {
  if (options.releaseOpen) return null;
  if (section === 'listing' || section === 'assets') return { version: true, locale: true };
  if (section === 'releases') return { version: true, locale: false };
  if ((section === 'aso' || section === 'insights') && options.asoView === 'fit')
    return { version: true, locale: true };
  return null;
}

/** The sections whose metadata a locked version makes read-only. */
export const lockableSections: readonly string[] = ['listing', 'assets'];
