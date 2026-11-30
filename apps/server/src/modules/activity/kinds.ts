import type { JobHandler } from '../../jobs.ts';
import { APP_SYNC_QUEUE } from '../../services/apps.ts';
import { jobProgress, sourceOf } from '../../services/job-progress.ts';
import { ADS_SYNC_QUEUE } from '../ads/sync.ts';
import { ANALYTICS_SYNC_QUEUE } from '../analytics/sync.ts';
import { COMPETITOR_REVIEWS_QUEUE } from '../aso/competitor-review-schedule.ts';
import { ASO_REFRESH_QUEUE } from '../aso/service.ts';
import { CI_POLL_QUEUE } from '../ci/service.ts';
import { CUSTOM_SYNC_QUEUE } from '../custom-sources/sync.ts';
import { EAS_STATUS_QUEUE } from '../eas/status-sync.ts';
import { EAS_POLL_QUEUE } from '../eas/workflows.ts';
import { TRACKER_SYNC_QUEUE } from '../error-tracker/sync.ts';
import { LISTING_READ_QUEUE } from '../listing/schedule.ts';
import { REVIEW_SYNC_QUEUE } from '../reviews/sync.ts';
import { WATCH_QUEUE } from '../watches/schedule.ts';

/**
 * The queues whose jobs the activity panel shows (docs/adr/0070-job-progress.md), and the kind each one is. A queue that is not here (webhook,
 * alert and chat deliveries) is plumbing a person never waits for. A module that adds a queue adds its line; the web app names the kind with
 * `shell:activity.kind.<kind>` and shows an unknown one generically, so a kind can ship before its words.
 *
 * `history: false`: a poll that repeats every few seconds is shown while it runs and forgotten when it ends well; its failure is kept.
 */
export type ActivityKind = { queue: string; kind: string; history: boolean };

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
  { queue: APP_SYNC_QUEUE, kind: 'app_sync', history: true },
  { queue: LISTING_READ_QUEUE, kind: 'listing_read', history: true },
  { queue: REVIEW_SYNC_QUEUE, kind: 'review_sync', history: true },
  { queue: ANALYTICS_SYNC_QUEUE, kind: 'analytics_sync', history: true },
  { queue: ASO_REFRESH_QUEUE, kind: 'aso_refresh', history: true },
  { queue: COMPETITOR_REVIEWS_QUEUE, kind: 'competitor_reviews', history: true },
  { queue: ADS_SYNC_QUEUE, kind: 'ads_sync', history: true },
  { queue: EAS_STATUS_QUEUE, kind: 'eas_status', history: true },
  { queue: TRACKER_SYNC_QUEUE, kind: 'error_tracker_sync', history: true },
  { queue: WATCH_QUEUE, kind: 'watch_evaluate', history: true },
  { queue: CUSTOM_SYNC_QUEUE, kind: 'custom_sync', history: true },
  { queue: EAS_POLL_QUEUE, kind: 'eas_poll', history: false },
  { queue: CI_POLL_QUEUE, kind: 'ci_poll', history: false },
];

export const activityQueues: readonly string[] = ACTIVITY_KINDS.map((k) => k.queue);

const ids = (payload: unknown) => {
  const p = (payload ?? {}) as Record<string, unknown>;
  return {
    workspaceId: typeof p.workspaceId === 'string' ? p.workspaceId : undefined,
    appId: typeof p.appId === 'string' ? p.appId : null,
    requestedBy: typeof p.requestedBy === 'string' ? p.requestedBy : undefined,
  };
};

/**
 * The handlers with one run of the progress record around each job of an activity queue (workspace, app and who asked come from the payload).
 * What a handler reports from inside (steps, a failure it records instead of throwing) lands in that run; a job whose payload has no workspace
 * is run as it was.
 */
export function trackedHandlers(
  handlers: Record<string, JobHandler>,
  now: () => number = Date.now,
): Record<string, JobHandler> {
  const tracked: Record<string, JobHandler> = { ...handlers };
  for (const { queue, kind, history } of ACTIVITY_KINDS) {
    const handler = handlers[queue];
    if (!handler) continue;
    tracked[queue] = (payload, job) => {
      const { workspaceId, appId, requestedBy } = ids(payload);
      if (workspaceId === undefined) return handler(payload, job);
      return jobProgress.track(
        { workspaceId, kind, appId, source: sourceOf(requestedBy), jobId: job.id, history, now },
        () => handler(payload, job),
      );
    };
  }
  return tracked;
}
