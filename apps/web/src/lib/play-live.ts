import { isProductionTrack, type ReleaseState, supports } from '@kiln/core';
import { t } from './i18n/t.ts';
import { type StatusInfo, statusInfo, trackLabel } from './portfolio.ts';
import type { ReleaseSummary } from './types.ts';

/**
 * Google Play cannot tell "live" from "approved, waiting for you to publish" (managed publishing), so a production release that
 * Play reports as `completed` or `inProgress` is shown as "not confirmed" instead of "Live" (docs/api/releases-write.md, "What Google
 * Play does not tell"). A release this server sent for review in the last days already reads "In review" and is not affected.
 * Internal, closed and open testing tracks are not reviewed the same way and keep their word. Pure.
 */
const SERVING: ReleaseState[] = ['live', 'rolling_out'];

export function playLiveUnconfirmed(
  release: Pick<ReleaseSummary, 'platform' | 'track' | 'status'>,
): boolean {
  return (
    supports(release.platform, 'releaseTracks') &&
    isProductionTrack(release.track) &&
    release.status !== null &&
    SERVING.indexOf(release.status) >= 0
  );
}

/** The status as a person reads it: "In review", "Live", or "Live, not confirmed" for a Google Play production release. */
export function releaseStatusText(
  release: Pick<ReleaseSummary, 'platform' | 'track' | 'status' | 'rawState'> & {
    sentForReviewAt?: number | null;
  },
): string {
  const label = releaseStatusInfo(release).label;
  return playLiveUnconfirmed(release) && !release.sentForReviewAt
    ? t('portfolio:status.unconfirmed.label', { status: label })
    : label;
}

/**
 * The testing track a release is serving in, or null. A Google Play release in internal, closed or open testing can read `live` (its
 * testers have it) without being what is live: production is (docs/state-model.md, `SERVING_STATUSES` of @kiln/core). A screen that
 * shows the newest release of an app and says "Live" for it would tell the person a testing release is in production.
 */
export function testingTrackOf(
  release: Pick<ReleaseSummary, 'platform' | 'track' | 'status'>,
): string | null {
  const track = release.track;
  if (
    !supports(release.platform, 'releaseTracks') ||
    track === null ||
    track === '' ||
    isProductionTrack(track) ||
    release.status === null ||
    ([...SERVING, 'halted'] as ReleaseState[]).indexOf(release.status) < 0
  )
    return null;
  return track;
}

/** What a badge says for a release: its status, or the testing track it is only serving in ("Internal testing"). */
export function releaseStatusInfo(
  release: Pick<ReleaseSummary, 'platform' | 'track' | 'status' | 'rawState'>,
): StatusInfo {
  const track = testingTrackOf(release);
  return track === null
    ? statusInfo(release.status, release.rawState)
    : {
        label: trackLabel(track),
        tone: 'neutral',
        description: t('portfolio:status.inTrack.description'),
      };
}
