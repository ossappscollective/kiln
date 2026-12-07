import {
  isCreatableVersion,
  type Platform,
  type ReleaseFact,
  sameVersion,
  storeVersionsOf,
  suggestedVersionOf,
} from '@kiln/core';
import { ApiError } from './api.ts';
import { k, t } from './i18n/t.ts';
import type { ReviewInformationView } from './review-information.ts';
import { stepUpMessage } from './step-up.ts';

/**
 * Creating the next App Store version from the build step (docs/api/store-version.md, docs/adr/0031-create-app-store-version.md):
 * a reversible draft write behind the draft-write switch. The types of the API, the version that is suggested, and the words for
 * each answer. The server decides every rule; nothing here sends anything. Written for the ES2017 web build: no flatMap, no
 * fromEntries.
 */

export const VERSION_ENV = 'KILN_STORE_DRAFT_WRITE_ENABLED';
/** The three sentences below are message keys: show them with `t(...)`. */
export const VERSION_ROLE_REASON = k('release-store:version.roleReason');
export const VERSION_NOTE = k('release-store:version.note');
/** What the build step said before there was a way to create it here: still the text when this app cannot. */
export const NO_VERSION_SENTENCE = k('release-store:version.noneSentence');

export type VersionCheck = { code: string; message: string };
export type VersionPreview = {
  /** The bar a new version has to be higher than (`versionBarOf` of core). */
  live: string | null;
  suggested: string;
  /** The versions left out of the bar: the store made them before the live one. Absent from an older server. */
  ignored?: string[];
  checks: { blocking: VersionCheck[]; warnings: VersionCheck[]; canCreate: boolean };
  confirmHash: string | null;
  request: { versionString: string; releaseType: string | null };
  /** What the new version would get from the previous version's App Review Information (masked). Null: not looked at (an older server). */
  reviewInformation?: ReviewInformationView | null;
};
export type VersionResult = {
  version: { id: string | null; versionString: string; state: string };
  confirmedByReread: boolean;
  warnings: VersionCheck[];
  /** What was done with the previous version's App Review Information. Null or absent: nothing was tried (an older server). */
  reviewInformation?: ReviewInformationView | null;
  note: string;
};

/** Renaming the editable version (docs/api/store-version.md, "Rename"): the same preview-then-confirm shape as the create. */
export type RenamePreview = {
  request: { versionString: string };
  version: { versionString: string | null; state: string } | null;
  checks: { blocking: VersionCheck[]; warnings: VersionCheck[]; canRename: boolean };
  confirmHash: string | null;
};
export type RenameResult = {
  version: { id: string | null; versionString: string; state: string; was: string | null };
  confirmedByReread: boolean;
  note: string;
};

/**
 * The version to offer: the next patch of the bar this platform's stored releases show ('' when none is a number). The bar is the one the
 * server refuses with (`versionBarOf` of @kiln/core): the live release and what is on its way, never an old version the store made before
 * the live one (115.1 beside 2.0.1: the offer is 2.0.2).
 */
export function suggestedVersion(
  releases: readonly ({ platform: Platform; version: string } & Partial<
    Pick<ReleaseFact, 'status' | 'storeUpdatedAt' | 'releasedAt'>
  >)[],
  platform: Platform,
): string {
  return suggestedVersionOf(
    storeVersionsOf(
      releases
        .filter((r) => r.platform === platform)
        .map((r) => ({
          version: r.version,
          status: r.status ?? null,
          storeUpdatedAt: r.storeUpdatedAt ?? null,
          releasedAt: r.releasedAt ?? null,
        })),
    ),
  );
}

/**
 * The name to offer the editable version, when it is not the version of the build the release is about: the build's version, as long as it is
 * one App Store Connect takes (one to three numbers). Null: nothing to offer. The server judges the rest (a name another version has, one that
 * is not higher than what is live).
 */
export function renameOffer(
  current: string | null | undefined,
  build: string | null | undefined,
): string | null {
  const wanted = (build ?? '').trim();
  if (current === null || current === undefined || wanted === '' || !isCreatableVersion(wanted))
    return null;
  return sameVersion(current, wanted) ? null : wanted;
}

/** One sentence per blocking check, for the line under the field. */
export const blockingText = (checks: readonly VersionCheck[]): string =>
  checks.map((c) => c.message).join(' ');

export type VersionFailure =
  | { kind: 'disabled'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'state_changed'; message: string }
  | { kind: 'outcome_unknown'; message: string }
  | { kind: 'other'; message: string };

const bodyMessage = (error: ApiError): string =>
  typeof error.body.message === 'string' && error.body.message !== ''
    ? error.body.message
    : error.message;

const isCheck = (c: unknown): c is VersionCheck =>
  typeof c === 'object' && c !== null && typeof (c as VersionCheck).message === 'string';

/** The reasons Apple gave, as one sentence each (never more than three). */
function reasonsOf(error: ApiError): string {
  const details = Array.isArray(error.body.details) ? (error.body.details as unknown[]) : [];
  const out: string[] = [];
  for (const d of details) {
    if (typeof d !== 'object' || d === null) continue;
    const x = d as { title?: unknown; detail?: unknown };
    const text =
      typeof x.detail === 'string' ? x.detail : typeof x.title === 'string' ? x.title : '';
    if (text !== '' && out.indexOf(text) < 0) out.push(text);
    if (out.length === 3) break;
  }
  return out.join(' ');
}

export function classifyVersionFailure(error: unknown): VersionFailure {
  if (!(error instanceof ApiError))
    return {
      kind: 'other',
      message: t('release-store:version.failRequest'),
    };
  const message = bodyMessage(error);
  const step = stepUpMessage(error.code, error.retryAfter);
  if (step !== undefined) return { kind: 'other', message: step };
  switch (error.code) {
    case 'store_draft_disabled':
      return {
        kind: 'disabled',
        message: t('release-store:version.failDisabled', { env: VERSION_ENV }),
      };
    case 'forbidden':
      return { kind: 'forbidden', message: t(VERSION_ROLE_REASON) };
    case 'blocked': {
      const checks = error.body.checks as { blocking?: unknown } | undefined;
      const list = checks && Array.isArray(checks.blocking) ? checks.blocking.filter(isCheck) : [];
      return {
        kind: 'blocked',
        message: t('release-store:version.nothingCreated', {
          message: list.length > 0 ? blockingText(list) : message,
        }),
      };
    }
    case 'state_changed':
      return {
        kind: 'state_changed',
        message: t('release-store:version.stateChanged'),
      };
    case 'outcome_unknown':
      return {
        kind: 'outcome_unknown',
        message: t('release-store:version.outcomeUnknown', { message }),
      };
    case 'store_rejected': {
      const why = reasonsOf(error);
      return {
        kind: 'other',
        message: t('release-store:version.nothingCreated', {
          message: `${message}${why !== '' && message.indexOf(why) < 0 ? ` ${why}` : ''}`,
        }),
      };
    }
    case 'rate_limited':
      return { kind: 'other', message: t('release-store:version.nothingCreated', { message }) };
    default:
      return { kind: 'other', message };
  }
}

/** The words for each answer of a RENAME (the server words its own refusals; the store's reasons ride in `details`). */
export function classifyRenameFailure(error: unknown): VersionFailure {
  if (!(error instanceof ApiError))
    return { kind: 'other', message: t('release-store:rename.failRequest') };
  const message = bodyMessage(error);
  const step = stepUpMessage(error.code, error.retryAfter);
  if (step !== undefined) return { kind: 'other', message: step };
  switch (error.code) {
    case 'store_draft_disabled':
      return {
        kind: 'disabled',
        message: t('release-store:rename.failDisabled', { env: VERSION_ENV }),
      };
    case 'forbidden':
      return { kind: 'forbidden', message: t(VERSION_ROLE_REASON) };
    case 'blocked': {
      const checks = error.body.checks as { blocking?: unknown } | undefined;
      const list = checks && Array.isArray(checks.blocking) ? checks.blocking.filter(isCheck) : [];
      return {
        kind: 'blocked',
        message: t('release-store:rename.nothingChanged', {
          message: list.length > 0 ? blockingText(list) : message,
        }),
      };
    }
    case 'state_changed':
      return { kind: 'state_changed', message: t('release-store:rename.stateChanged') };
    case 'outcome_unknown':
      return {
        kind: 'outcome_unknown',
        message: t('release-store:rename.outcomeUnknown', { message }),
      };
    case 'store_rejected': {
      const why = reasonsOf(error);
      return {
        kind: 'other',
        message: t('release-store:rename.nothingChanged', {
          message: `${message}${why !== '' && message.indexOf(why) < 0 ? ` ${why}` : ''}`,
        }),
      };
    }
    default:
      return { kind: 'other', message };
  }
}
