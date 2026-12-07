/**
 * Background activity in the web (docs/adr/0070-job-progress.md, docs/api/activity.md): the shape of the API and the pure logic of the top bar
 * panel. The server sends codes (`kind`, `step`, `errorCode`), never sentences: every word shown is chosen here. Written for the ES2017 web
 * build. A run that cannot count its steps has no percentage, and nothing here makes one up.
 */

import { isAnalyticsErrorCode, type Platform } from '@kiln/core';
import { storedErrorText } from '../analytics/analytics.ts';
import { k, t } from '../i18n/t.ts';
import type { SyncKind } from '../sync-sources.ts';

export type ActivityState = 'queued' | 'running' | 'done' | 'failed';

export type ActivityItem = {
  id: string;
  kind: string;
  appId: string | null;
  platform: Platform | null;
  source: 'scheduled' | 'manual';
  state: ActivityState;
  startedAt: number | null;
  finishedAt: number | null;
  stepsDone: number | null;
  stepsTotal: number | null;
  step: string | null;
  errorCode: string | null;
  lastFinishedAt: number | null;
};

export type ActivityList = { activities: ActivityItem[]; running: number; queued: number };

export const emptyActivity: ActivityList = { activities: [], running: 0, queued: 0 };

/** Message keys of the kinds the server runs today; a kind it adds later is named generically until its words ship. */
const kindKeys: Record<string, string> = {
  app_sync: k('shell:activity.kind.appSync'),
  listing_read: k('shell:activity.kind.listingRead'),
  review_sync: k('shell:activity.kind.reviewSync'),
  testflight_sync: k('shell:activity.kind.testflightSync'),
  analytics_sync: k('shell:activity.kind.analyticsSync'),
  aso_refresh: k('shell:activity.kind.asoRefresh'),
  competitor_reviews: k('shell:activity.kind.competitorReviews'),
  ads_sync: k('shell:activity.kind.adsSync'),
  eas_status: k('shell:activity.kind.easStatus'),
  eas_poll: k('shell:activity.kind.easPoll'),
  ci_poll: k('shell:activity.kind.ciPoll'),
  error_tracker_sync: k('shell:activity.kind.errorTrackerSync'),
  // Watches (docs/adr/0077-watches.md): two steps.
  watch_evaluate: k('shell:activity.kind.watchEvaluate'),
  // Custom sources (docs/adr/0078-custom-sources.md): read a git history or a feed, store the marks.
  custom_sync: k('shell:activity.kind.customSync'),
};

export const kindLabel = (kind: string): string =>
  t(kindKeys[kind] ?? k('shell:activity.kind.other'));

const stepKeys: Record<string, string> = {
  reviews: k('shell:activity.step.reviews'),
  testflight: k('shell:activity.step.testflight'),
  apple_analytics: k('shell:activity.step.appleAnalytics'),
  apple_sales: k('shell:activity.step.appleSales'),
  apple_subscriptions: k('shell:activity.step.appleSubscriptions'),
  play_vitals: k('shell:activity.step.playVitals'),
  play_sales: k('shell:activity.step.playSales'),
  play_earnings: k('shell:activity.step.playEarnings'),
  play_subscriptions: k('shell:activity.step.playSubscriptions'),
  play_reports: k('shell:activity.step.playReports'),
  // The error tracker sync (docs/adr/0075-error-tracker.md): four steps.
  projects: k('shell:activity.step.trackerProjects'),
  releases: k('shell:activity.step.trackerReleases'),
  series: k('shell:activity.step.trackerSeries'),
  issues: k('shell:activity.step.trackerIssues'),
  // Watches (docs/adr/0077-watches.md): record the changes, read the checkpoints.
  record: k('shell:activity.step.watchRecord'),
  read: k('shell:activity.step.watchRead'),
};

/** Steps whose id means something else in one kind of job: a custom source's `read` is reading the source, not the checkpoints of a watch. */
const kindStepKeys: Record<string, Record<string, string>> = {
  custom_sync: {
    read: k('shell:activity.step.customRead'),
    store: k('shell:activity.step.customStore'),
  },
};

/** The step that runs now in words, or null for a step this version has no words for (it is then left out, never shown as a code). */
export const stepLabel = (step: string | null, kind?: string): string | null => {
  const key =
    step === null ? undefined : ((kind ? kindStepKeys[kind]?.[step] : undefined) ?? stepKeys[step]);
  return key === undefined ? null : t(key);
};

const errorKeys: Record<string, string> = {
  credential_not_found: k('shell:activity.error.credential'),
  credential_kind: k('shell:activity.error.credential'),
  credential_unreadable: k('shell:activity.error.credential'),
  store_auth: k('shell:activity.error.storeAuth'),
  store_forbidden: k('shell:activity.error.storeForbidden'),
  store_not_found: k('shell:activity.error.storeNotFound'),
  store_unavailable: k('shell:activity.error.storeUnavailable'),
  timeout: k('shell:activity.error.storeUnavailable'),
  rate_limited: k('shell:activity.error.rateLimited'),
  tracker_auth: k('shell:activity.error.trackerAuth'),
  tracker_forbidden: k('shell:activity.error.trackerAuth'),
  tracker_rate_limited: k('shell:activity.error.rateLimited'),
  tracker_unreachable: k('shell:activity.error.trackerUnreachable'),
  tracker_unavailable: k('shell:activity.error.trackerUnreachable'),
  tracker_not_found: k('shell:activity.error.trackerNotFound'),
  // A custom source that could not be read (docs/adr/0078-custom-sources.md): the sentences of the Sources section.
  no_repository: k('sources:error.noRepository'),
  repository_missing: k('sources:error.repositoryMissing'),
  repository_unreadable: k('sources:error.repositoryUnreadable'),
  branch_missing: k('sources:error.branchMissing'),
  git_failed: k('sources:error.gitFailed'),
  feed_blocked: k('sources:error.feedBlocked'),
  feed_unreachable: k('sources:error.feedUnreachable'),
  feed_status: k('sources:error.feedStatus'),
  feed_too_large: k('sources:error.feedTooLarge'),
  feed_not_a_feed: k('sources:error.feedNotAFeed'),
  feed_redirect: k('sources:error.feedRedirect'),
  json_blocked: k('sources:error.jsonBlocked'),
  json_unreachable: k('sources:error.jsonUnreachable'),
  json_status: k('sources:error.jsonStatus'),
  json_too_large: k('sources:error.jsonTooLarge'),
  json_not_json: k('sources:error.jsonNotJson'),
  json_redirect: k('sources:error.jsonRedirect'),
  json_path_missing: k('sources:error.jsonPathMissing'),
  json_not_a_number: k('sources:error.jsonNotANumber'),
};

/** Why a run failed, in words: a code the panel knows, else the analytics vocabulary, else a plain "failed". */
export const errorLabel = (code: string | null): string => {
  const key = code === null ? undefined : errorKeys[code];
  if (key !== undefined) return t(key);
  if (code !== null && isAnalyticsErrorCode(code)) return storedErrorText(code);
  return t('shell:activity.error.other');
};

export type Progress =
  | { mode: 'steps'; done: number; total: number; percent: number }
  | { mode: 'unknown' };

/** Known steps give a bar of their share; anything else is an indeterminate bar. A total of zero is unknown, not 100%. */
export function progressOf(item: Pick<ActivityItem, 'stepsDone' | 'stepsTotal'>): Progress {
  const { stepsDone, stepsTotal } = item;
  if (stepsTotal === null || stepsTotal <= 0) return { mode: 'unknown' };
  const done = Math.max(0, Math.min(stepsDone ?? 0, stepsTotal));
  return { mode: 'steps', done, total: stepsTotal, percent: Math.round((done / stepsTotal) * 100) };
}

export type Groups = { running: ActivityItem[]; queued: ActivityItem[]; recent: ActivityItem[] };

export function groupsOf(list: ActivityList): Groups {
  const by = (state: (s: ActivityState) => boolean) =>
    list.activities.filter((a) => state(a.state));
  return {
    running: by((s) => s === 'running'),
    queued: by((s) => s === 'queued'),
    recent: by((s) => s === 'done' || s === 'failed'),
  };
}

/** The sync kind of the product that runs this kind again, for a retry; null where the product has no retry for it. */
const retryKinds: Record<string, SyncKind> = {
  app_sync: 'app',
  review_sync: 'reviews',
  analytics_sync: 'analytics',
  eas_status: 'eas',
  ads_sync: 'ads',
};

/** A failed run of an app can be run again with the sync plan the header Sync already uses (`POST /apps/:id/sync-all?kinds=`). */
export function retryOf(item: ActivityItem): { appId: string; kind: SyncKind } | null {
  const kind = retryKinds[item.kind];
  if (item.state !== 'failed' || item.appId === null || kind === undefined) return null;
  return { appId: item.appId, kind };
}

/** The badge: the number of runs, "9+" past nine so it never outgrows the button. */
export const badgeText = (count: number): string => (count > 9 ? '9+' : String(count));

export const FAST_POLL_MS = 3_000;
export const SLOW_POLL_MS = 20_000;

/** How long to wait before the next read: soon while something runs or waits (or the panel is open), slowly otherwise. */
export const pollDelay = (list: ActivityList, panelOpen: boolean): number =>
  list.running > 0 || list.queued > 0 || panelOpen ? FAST_POLL_MS : SLOW_POLL_MS;
