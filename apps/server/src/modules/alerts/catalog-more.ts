import { ALERT_MIN_CHANGE, watchAlertOf, watchVerdicts } from '@kiln/core';
import { DAY, def, everyone, HOUR, isoDay, noEmail, num, str } from './catalog-core.ts';

/**
 * The data of a watch alert (docs/adr/0077-watches.md): ids, days, a verdict and a relative change; never a title, a text or a cause. The event holds the vitals that reached a
 * clear verdict at a checkpoint; `watchAlertOf` (core) says which way it went and what moved most. `better` is the good-news type, off by default.
 */
const watchData = (
  e: Parameters<NonNullable<ReturnType<typeof def>['fromEvent']>>[0],
  params: Record<string, number>,
  tone: 'worse' | 'better',
) => {
  const raw = Array.isArray(e.payload.metrics) ? (e.payload.metrics as unknown[]) : [];
  const metrics = raw.flatMap((m) => {
    const r = (m ?? {}) as Record<string, unknown>;
    const metric = str(r.metric);
    const tone = str(r.tone);
    const verdict = str(r.verdict);
    if (
      !metric ||
      (tone !== 'good' && tone !== 'bad') ||
      !(watchVerdicts as readonly string[]).includes(verdict ?? '')
    )
      return [];
    return [
      { metric, tone: tone as 'good' | 'bad', verdict: verdict as string, change: num(r.change) },
    ];
  });
  const found = watchAlertOf({ metrics }, (params.minChange ?? ALERT_MIN_CHANGE * 100) / 100);
  if (!found || found.tone !== tone) return null;
  const lead = metrics.find((m) => m.metric === found.lead);
  return {
    appId: e.subject.appId ?? null,
    platform: str(e.payload.platform),
    watchId: str(e.payload.watchId),
    days: num(e.payload.days),
    early: e.payload.early === true,
    liveDay: str(e.payload.liveDay),
    subjectKind: str(e.payload.subjectKind),
    version: str(e.payload.version),
    overlapCount: num(e.payload.overlapCount) ?? 0,
    lead: found.lead,
    leadVerdict: lead?.verdict ?? null,
    change: found.change,
    count: found.metrics.length,
    metrics: found.metrics.join(','),
  };
};

/** The data of a TestFlight alert: ids, build and platform, or a count for a grouped event; never a comment, a tester or a log. */
const testflightData = (e: Parameters<NonNullable<ReturnType<typeof def>['fromEvent']>>[0]) => {
  const grouped = e.payload.grouped === true;
  return {
    appId: e.subject.appId ?? null,
    platform: str(e.payload.platform),
    ...(grouped
      ? { grouped: true, count: num(e.payload.count) }
      : {
          submissionId: str(e.payload.submissionId),
          buildNumber: str(e.payload.buildNumber),
          version: str(e.payload.version),
        }),
    // One batch per read: the time of the event keeps two grouped events from collapsing into one alert.
    batch: e.createdAt,
  };
};

/** The data of an EAS failure alert: ids, platform and version only (never Expo's message). `idKey` is `buildId` or `submissionId`. */
const easData = (
  e: Parameters<NonNullable<ReturnType<typeof def>['fromEvent']>>[0],
  idKey: 'buildId' | 'submissionId',
) => ({
  appId: e.subject.appId ?? null,
  platform: str(e.payload.platform),
  [idKey]: str(e.payload[idKey]),
  buildNumber: str(e.payload.buildNumber),
  version: str(e.payload.version),
  code: str(e.payload.code),
});

/** The alert catalog, part 2: reviews, store, builds, analytics, ASO, AI, security and system (see alert-catalog.ts). */
export const moreDefs = [
  // ----- reviews and ratings ---------------------------------------------------------------------
  def({
    id: 'review.low_rating',
    group: 'reviews',
    label: 'A new low-star review',
    description:
      'A review at or below the workspace low-rating threshold (default 1 and 2 stars) arrived.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'desktop'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['review.new_low_rating'] },
    dedupe: 'review.low_rating:{reviewId}',
    dedupeKey: (d) => `review.low_rating:${d.reviewId}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      reviewId: str(e.payload.reviewId),
      rating: num(e.payload.rating),
      store: str(e.payload.store),
    }),
  }),
  def({
    id: 'review.new',
    group: 'reviews',
    label: 'A new customer review',
    description:
      'A customer review was stored for an app, whatever its rating. The first read of an app, or more than 10 new reviews in one read, raise one grouped alert ("N new reviews") instead of one each.',
    severity: 'info',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['review.new'] },
    dedupe: 'review.new:{reviewId|appId:batch:time}',
    dedupeKey: (d) => `review.new:${d.reviewId ?? `${d.appId}:batch:${d.batch}`}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => {
      const grouped = e.payload.grouped === true;
      return {
        appId: e.subject.appId ?? null,
        store: str(e.payload.store),
        platform: str(e.payload.platform),
        ...(grouped
          ? { grouped: true, count: num(e.payload.count), baseline: e.payload.baseline === true }
          : { reviewId: str(e.payload.reviewId), rating: num(e.payload.rating) }),
        // One batch per read: the time of the event keeps two reads from collapsing into one alert.
        batch: e.createdAt,
      };
    },
  }),
  // ----- TestFlight (docs/adr/0049-testflight-feedback.md) ---------------------------------------
  def({
    id: 'testflight.feedback',
    group: 'reviews',
    label: 'New TestFlight feedback',
    description:
      'A beta tester sent feedback (a screenshot with a comment) through TestFlight, and it was stored by a read of an app. The first read of an app raises none; more than 10 new ones in one read raise one grouped alert. Low severity: made for the email digest. The comment is never in the alert.',
    severity: 'info',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['testflight.feedback'] },
    dedupe: 'testflight.feedback:{submissionId|appId:batch:time}',
    dedupeKey: (d) => `testflight.feedback:${d.submissionId ?? `${d.appId}:batch:${d.batch}`}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => testflightData(e),
  }),
  def({
    id: 'testflight.crash',
    group: 'reviews',
    label: 'New TestFlight crash',
    description:
      'A beta tester sent a crash report through TestFlight, and it was stored by a read of an app. The first read of an app raises none; more than 10 new ones in one read raise one grouped alert. The crash log is never in the alert.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['testflight.crash'] },
    dedupe: 'testflight.crash:{submissionId|appId:batch:time}',
    dedupeKey: (d) => `testflight.crash:${d.submissionId ?? `${d.appId}:batch:${d.batch}`}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => testflightData(e),
  }),
  def({
    id: 'health.crash_regression',
    group: 'reviews',
    label: 'A version crashes more',
    description:
      'The newest version with enough sessions or users crashes at least 1.5 times as often as the version before it (and clearly more in absolute terms, or past Google\u2019s line on Google Play). Raised once per version, from the numbers stored when the reviews are read. Only versions and rates are in the alert.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'email'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['health.crash_regression'] },
    dedupe: 'health.crash_regression:{appId}:{version}',
    dedupeKey: (d) => `health.crash_regression:${d.appId}:${d.version}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 10,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      platform: str(e.payload.platform),
      version: str(e.payload.version),
      versionName: str(e.payload.versionName),
      previous: str(e.payload.previous),
      before: num(e.payload.before),
      after: num(e.payload.after),
    }),
  }),
  // ----- Expo (EAS) builds and submissions (docs/api/eas-builds.md) --------------------------------
  def({
    id: 'eas.build_failed',
    group: 'builds',
    label: 'An EAS build failed',
    description:
      'The status read of the linked Expo project stored a build as failed (errored). Raised once per build id, when the failure is first stored; the first read of an app raises none. Expo\u2019s message is never in the alert.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'desktop'],
    allowedChannels: everyone,
    audience: 'builds.read',
    source: { kind: 'event', events: ['eas.build_failed'] },
    dedupe: 'eas.build_failed:{buildId}',
    dedupeKey: (d) => `eas.build_failed:${d.buildId}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => easData(e, 'buildId'),
  }),
  def({
    id: 'eas.submission_failed',
    group: 'builds',
    label: 'An EAS submission failed',
    description:
      'The status read of the linked Expo project stored a store submission as failed (errored). Raised once per submission id, when the failure is first stored; the first read of an app raises none. Expo\u2019s message is never in the alert.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'desktop'],
    allowedChannels: everyone,
    audience: 'builds.read',
    source: { kind: 'event', events: ['eas.submission_failed'] },
    dedupe: 'eas.submission_failed:{submissionId}',
    dedupeKey: (d) => `eas.submission_failed:${d.submissionId}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => easData(e, 'submissionId'),
  }),
  def({
    id: 'eas.update_rollout_stuck',
    group: 'builds',
    label: 'An EAS Update rollout is stuck',
    description:
      'A per-update rollout at Expo has stayed below 100% at the same percentage for longer than the limit (48 hours by default). Raised once per update group. The alert holds ids, the platform, the channel and the percentage: never the update message.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'desktop'],
    allowedChannels: everyone,
    audience: 'builds.read',
    source: { kind: 'event', events: ['eas.update_rollout_stuck'] },
    dedupe: 'eas.update_rollout_stuck:{appId}:{group}',
    dedupeKey: (d) => `eas.update_rollout_stuck:${d.appId}:${d.group}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 30,
    params: { hours: { default: 48, min: 1, max: 720, unit: 'hours', label: 'Unchanged for' } },
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      updateId: str(e.payload.updateId),
      group: str(e.payload.group),
      platform: str(e.payload.platform),
      channel: str(e.payload.channel),
      percentage: num(e.payload.percentage),
      hours: num(e.payload.hours),
    }),
  }),
  def({
    id: 'review.sync_failed',
    group: 'reviews',
    label: 'Reading reviews keeps failing',
    description: 'The scheduled read of customer reviews failed for an app.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['review.sync_failed'] },
    dedupe: 'review.sync_failed:{appId}',
    // A failing read of competitor reviews (docs/adr/0065) is its own alert of the app, so it does not hide the failing read of the app's own reviews.
    dedupeKey: (d) =>
      d.competitor === true
        ? `review.sync_failed:${d.appId}:competitor`
        : `review.sync_failed:${d.appId}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      code: str(e.payload.code),
      failures: num(e.payload.failures),
      transient: e.payload.transient === true,
      competitor: e.payload.source === 'competitor',
    }),
  }),
  def({
    id: 'review.unanswered',
    group: 'reviews',
    label: 'Reviews are waiting for an answer',
    description:
      'Reviews have had no reply for longer than the workspace reminder time (a digest of the whole workspace).',
    severity: 'info',
    scope: 'workspace',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'event', events: ['review.unanswered'] },
    dedupe: 'review.unanswered:{day}',
    dedupeKey: (d) => `review.unanswered:${d.day}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {},
    fromEvent: (e) => ({
      count: num(e.payload.count),
      appsTotal: num(e.payload.appsTotal),
      waitingHours: num(e.payload.waitingHours),
      day: isoDay(e.createdAt),
    }),
  }),
  def({
    id: 'rating.dropped',
    group: 'reviews',
    label: 'The average rating dropped',
    description:
      'The average rating of an app is lower than it was some days ago, by more than the limit.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'email'],
    allowedChannels: everyone,
    audience: 'reviews.read',
    source: { kind: 'state', check: 'rating_drop' },
    dedupe: 'rating.dropped:{appId}:{store}:{territory}:{day}',
    dedupeKey: (d) => `rating.dropped:${d.appId}:${d.store}:${d.territory}:${d.day}`,
    dedupeWindowMs: 7 * DAY,
    maxPerHour: 10,
    params: {
      dropHundredths: {
        default: 20,
        min: 5,
        max: 200,
        unit: 'hundredths of a star',
        label: 'Drop that counts',
      },
      windowDays: { default: 7, min: 1, max: 60, unit: 'days', label: 'Compared with' },
    },
  }),

  // ----- store connection and listing -------------------------------------------------------------
  def({
    id: 'store.sync_failed',
    group: 'store',
    label: 'A store sync failed',
    description: 'The last sync of an app with its store failed and has not succeeded since.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'email'],
    allowedChannels: everyone,
    audience: 'apps.read',
    source: { kind: 'state', check: 'store_sync_failed' },
    dedupe: 'store.sync_failed:{appId}',
    dedupeKey: (d) => `store.sync_failed:${d.appId}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {},
  }),
  def({
    id: 'credential.invalid',
    group: 'store',
    label: 'A credential does not work',
    description: 'A credential test failed, or its last test is still failing.',
    severity: 'critical',
    scope: 'workspace',
    defaultChannels: ['in_app', 'email', 'desktop', 'webhook'],
    allowedChannels: everyone,
    audience: 'credentials.read',
    source: { kind: 'event', events: ['credential.test_failed'] },
    dedupe: 'credential.invalid:{credentialId}',
    dedupeKey: (d) => `credential.invalid:${d.credentialId ?? d.kind ?? 'unsaved'}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {},
    fromEvent: (e) => {
      // A test of a form that was never saved has no id; it is the person's own typing, not an alert.
      if (e.payload.saved !== true) return null;
      return { credentialId: str(e.payload.credentialId), kind: str(e.payload.kind) };
    },
  }),
  def({
    id: 'listing.drift',
    group: 'store',
    label: 'The store listing changed outside this tool',
    description:
      'A text of the live store listing differs from the last time it was read, and this tool did not push it.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'listing.read',
    source: { kind: 'state', check: 'listing_drift' },
    dedupe: 'listing.drift:{appId}:{observedAt}',
    dedupeKey: (d) => `listing.drift:${d.appId}:${d.observedAt}`,
    dedupeWindowMs: 7 * DAY,
    maxPerHour: 10,
    params: {},
  }),
  def({
    id: 'listing.read_failing',
    group: 'store',
    label: 'Reading the store listing keeps failing',
    description: 'Several scheduled listing reads in a row failed for an app.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'listing.read',
    source: { kind: 'state', check: 'listing_read_failing' },
    dedupe: 'listing.read_failing:{appId}',
    dedupeKey: (d) => `listing.read_failing:${d.appId}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {
      failures: { default: 3, min: 1, max: 50, unit: 'reads in a row', label: 'Failed reads' },
    },
  }),

  // ----- builds and changes ----------------------------------------------------------------------
  def({
    id: 'ci.run_failed',
    group: 'builds',
    label: 'A build run failed',
    description: 'A CI run for an app finished with a failure or a timeout.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app', 'desktop'],
    allowedChannels: everyone,
    audience: 'repositories.read',
    source: { kind: 'event', events: ['ci.run_finished'] },
    dedupe: 'ci.run_failed:{runId}:{appId}',
    dedupeKey: (d) => `ci.run_failed:${d.runId}:${d.appId ?? ''}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => {
      const c = str(e.payload.conclusion);
      if (c !== 'failure' && c !== 'timed_out') return null;
      return {
        appId: e.subject.appId ?? null,
        runId: str(e.payload.runId),
        repositoryId: e.subject.repositoryId ?? null,
        conclusion: c,
      };
    },
  }),
  def({
    id: 'changeset.failed',
    group: 'builds',
    label: 'A change set could not be applied',
    description: 'Applying a change set to a repository failed or timed out.',
    severity: 'warning',
    scope: 'workspace',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'repositories.read',
    source: { kind: 'event', events: ['changeset.failed'] },
    dedupe: 'changeset.failed:{changeSetId}',
    dedupeKey: (d) => `changeset.failed:${d.changeSetId}`,
    dedupeWindowMs: 7 * DAY,
    maxPerHour: 20,
    params: {},
    fromEvent: (e) => ({
      changeSetId: str(e.payload.changeSetId),
      reason: str(e.payload.reason),
      repositoryId: e.subject.repositoryId ?? null,
    }),
  }),
  def({
    id: 'pending.stale',
    group: 'builds',
    label: 'Pending changes are waiting too long',
    description: 'Staged store changes have not been pushed for more days than the limit.',
    severity: 'info',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'apps.read',
    source: { kind: 'state', check: 'pending_stale' },
    dedupe: 'pending.stale:{appId}',
    dedupeKey: (d) => `pending.stale:${d.appId}`,
    dedupeWindowMs: 7 * DAY,
    maxPerHour: 10,
    params: { days: { default: 7, min: 1, max: 90, unit: 'days', label: 'Older than' } },
  }),

  // ----- analytics and ASO -----------------------------------------------------------------------
  def({
    id: 'analytics.sync_failing',
    group: 'analytics',
    label: 'Analytics sync keeps failing',
    description: 'Several analytics syncs in a row failed for an app.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'analytics.read',
    source: { kind: 'state', check: 'analytics_sync_failing' },
    dedupe: 'analytics.sync_failing:{appId}',
    dedupeKey: (d) => `analytics.sync_failing:${d.appId}`,
    dedupeWindowMs: DAY,
    maxPerHour: 10,
    params: {
      failures: { default: 3, min: 2, max: 50, unit: 'syncs in a row', label: 'Failed syncs' },
    },
  }),
  def({
    id: 'aso.rank_dropped',
    group: 'aso',
    label: 'A tracked keyword dropped in the ranking',
    description: 'A tracked keyword lost at least the limit in places, or left the results.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'aso.read',
    source: { kind: 'event', events: ['aso.rank_changed'] },
    dedupe: 'aso.rank_dropped:{keywordId}:{day}',
    dedupeKey: (d) => `aso.rank_dropped:${d.keywordId}:${d.day}`,
    dedupeWindowMs: DAY,
    maxPerHour: 20,
    params: { minDrop: { default: 10, min: 1, max: 200, unit: 'places', label: 'Places lost' } },
    fromEvent: (e, params) => {
      const kind = str(e.payload.change);
      const delta = num(e.payload.delta);
      const dropped =
        kind === 'dropped' ||
        (kind === 'down' && delta !== null && Math.abs(delta) >= (params.minDrop ?? 10));
      if (!dropped) return null;
      return {
        appId: e.subject.appId ?? null,
        keywordId: str(e.payload.keywordId),
        country: str(e.payload.country),
        from: num(e.payload.from),
        to: num(e.payload.to),
        day: isoDay(e.createdAt),
      };
    },
  }),
  def({
    id: 'aso.competitor_changed',
    group: 'aso',
    label: 'A competitor changed its listing',
    description: 'A tracked competitor listing changed.',
    severity: 'info',
    scope: 'app',
    defaultChannels: [],
    allowedChannels: everyone,
    audience: 'aso.read',
    source: { kind: 'event', events: ['aso.competitor_changed'] },
    dedupe: 'aso.competitor_changed:{competitorId}:{day}',
    dedupeKey: (d) => `aso.competitor_changed:${d.competitorId}:${d.day}`,
    dedupeWindowMs: DAY,
    maxPerHour: 20,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      competitorId: str(e.payload.competitorId),
      day: isoDay(e.createdAt),
    }),
  }),
  def({
    id: 'competitor.listing_changed',
    group: 'aso',
    label: 'A competitor changed its App Store listing',
    description:
      'A followed App Store competitor changed its screenshots, icon, name, description, release notes, category, price or version. At most one alert per competitor per day, with what changed. Rating drift never raises it; Google Play pages are not read.',
    severity: 'info',
    scope: 'app',
    defaultChannels: [],
    allowedChannels: everyone,
    audience: 'aso.read',
    source: { kind: 'event', events: ['aso.competitor_listing_changed'] },
    dedupe: 'competitor.listing_changed:{competitorId}:{day}',
    dedupeKey: (d) => `competitor.listing_changed:${d.competitorId}:${d.day}`,
    dedupeWindowMs: DAY,
    maxPerHour: 20,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      competitorId: str(e.payload.competitorId),
      kinds: Array.isArray(e.payload.kinds)
        ? e.payload.kinds.filter((k): k is string => typeof k === 'string').join(',')
        : '',
      day: isoDay(e.createdAt),
    }),
  }),

  // ----- AI ----------------------------------------------------------------------------------------
  def({
    id: 'ai.suggestion_ready',
    group: 'ai',
    label: 'An AI suggestion is ready',
    description:
      'An AI task finished and its suggestion waits for a person to accept or reject it.',
    severity: 'info',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'ai.use',
    source: { kind: 'event', events: ['ai.suggestion_created'] },
    dedupe: 'ai.suggestion_ready:{suggestionId}',
    dedupeKey: (d) => `ai.suggestion_ready:${d.suggestionId}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 30,
    params: {},
    fromEvent: (e) => ({
      appId: e.subject.appId ?? null,
      suggestionId: str(e.payload.suggestionId),
      task: str(e.payload.task),
    }),
  }),

  // ----- security and access (admins) --------------------------------------------------------------
  def({
    id: 'security.stepup_failed',
    group: 'security',
    label: 'Repeated failed confirmations',
    description: 'A person failed the confirmation of a hard action several times in a row.',
    severity: 'warning',
    scope: 'workspace',
    defaultChannels: ['in_app', 'email'],
    allowedChannels: everyone,
    audience: 'settings.write',
    source: { kind: 'event', events: ['stepup.failed'] },
    dedupe: 'security.stepup_failed:{userId}',
    dedupeKey: (d) => `security.stepup_failed:${d.userId}`,
    dedupeWindowMs: HOUR,
    maxPerHour: 10,
    params: {
      failures: { default: 3, min: 1, max: 20, unit: 'failures', label: 'Failures in a row' },
    },
    fromEvent: (e, params) => {
      const failed = num(e.payload.failedCount);
      if (failed === null || failed < (params.failures ?? 3)) return null;
      return {
        userId: str(e.payload.userId),
        action: str(e.payload.action),
        reason: str(e.payload.reason),
        failedCount: failed,
      };
    },
  }),
  def({
    id: 'security.recovery_used',
    group: 'security',
    label: 'A recovery code was used',
    description: 'Somebody confirmed a hard action with a one-time recovery code.',
    severity: 'warning',
    scope: 'workspace',
    defaultChannels: ['in_app', 'email'],
    allowedChannels: everyone,
    audience: 'settings.write',
    source: { kind: 'event', events: ['stepup.recovery_used'] },
    dedupe: 'security.recovery_used:{userId}:{hour}',
    dedupeKey: (d) => `security.recovery_used:${d.userId}:${d.hour}`,
    dedupeWindowMs: HOUR,
    maxPerHour: 10,
    params: {},
    fromEvent: (e) => ({
      userId: str(e.payload.userId),
      remaining: num(e.payload.remaining),
      hour: new Date(e.createdAt).toISOString().slice(0, 13),
    }),
  }),
  def({
    id: 'security.token_created',
    group: 'security',
    label: 'An API token was created',
    description: 'A person created an API token.',
    severity: 'info',
    scope: 'workspace',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'settings.write',
    source: { kind: 'event', events: ['token.created'] },
    dedupe: 'security.token_created:{tokenId}',
    dedupeKey: (d) => `security.token_created:${d.tokenId}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 20,
    params: {},
    fromEvent: (e) => ({
      tokenId: str(e.payload.tokenId),
      name: str(e.payload.name),
      role: str(e.payload.role),
      createdBy: str(e.payload.createdBy),
    }),
  }),
  def({
    id: 'security.member_added',
    group: 'security',
    label: 'A member joined',
    description: 'Somebody accepted an invitation and joined the workspace.',
    severity: 'info',
    scope: 'workspace',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'members.manage',
    source: { kind: 'event', events: ['member.added'] },
    dedupe: 'security.member_added:{userId}',
    dedupeKey: (d) => `security.member_added:${d.userId}`,
    dedupeWindowMs: 30 * DAY,
    maxPerHour: 20,
    params: {},
    fromEvent: (e) => ({ userId: str(e.payload.userId), role: str(e.payload.role) }),
  }),

  // ----- system ----------------------------------------------------------------------------------------
  def({
    id: 'system.smtp_failing',
    group: 'system',
    label: 'Alert email is failing',
    description:
      'Several alert emails in a row could not be sent. This alert never travels by email.',
    severity: 'critical',
    scope: 'workspace',
    defaultChannels: ['in_app', 'desktop', 'webhook'],
    allowedChannels: noEmail,
    audience: 'settings.write',
    source: { kind: 'state', check: 'smtp_failing' },
    dedupe: 'system.smtp_failing',
    dedupeKey: () => 'system.smtp_failing',
    dedupeWindowMs: DAY,
    maxPerHour: 4,
    params: {
      failures: { default: 3, min: 2, max: 50, unit: 'emails in a row', label: 'Failed emails' },
    },
  }),
  // The test alert is not in the matrix: it is what "Send a test" raises.
  // ----- Watches (docs/adr/0077-watches.md, docs/api/watches.md) -----------------------------------
  def({
    id: 'watch.verdict_worse',
    group: 'analytics',
    label: 'A vital moved the wrong way after a change',
    description:
      'A checkpoint of a watch (7, 14 or 28 days after a change reached the store) read a vital that matters (visits, installs, uninstalls, crashes, rating) clearly higher or lower the wrong way, by at least the limit. A reading of the numbers, never a cause; another change in the same days is said. Raised once per watch and checkpoint; checkpoints that became readable more than 3 days ago raise none.',
    severity: 'warning',
    scope: 'app',
    defaultChannels: ['in_app'],
    allowedChannels: everyone,
    audience: 'analytics.read',
    source: { kind: 'event', events: ['watch.verdict'] },
    dedupe: 'watch.verdict_worse:{watchId}:{days}',
    dedupeKey: (d) => `watch.verdict_worse:${d.watchId}:${d.days}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 20,
    params: {
      minChange: {
        default: ALERT_MIN_CHANGE * 100,
        min: 2,
        max: 100,
        unit: 'percent',
        label: 'Smallest move that counts',
      },
    },
    fromEvent: (e, params) => watchData(e, params, 'worse'),
  }),
  def({
    id: 'watch.verdict_better',
    group: 'analytics',
    label: 'A vital moved the right way after a change',
    description:
      'A checkpoint of a watch read a vital that matters clearly higher or lower the right way, by at least the limit, and none the wrong way. Good news, off by default. A reading of the numbers, never a cause. Raised once per watch and checkpoint.',
    severity: 'info',
    scope: 'app',
    defaultChannels: [],
    allowedChannels: everyone,
    audience: 'analytics.read',
    source: { kind: 'event', events: ['watch.verdict'] },
    dedupe: 'watch.verdict_better:{watchId}:{days}',
    dedupeKey: (d) => `watch.verdict_better:${d.watchId}:${d.days}`,
    dedupeWindowMs: 90 * DAY,
    maxPerHour: 20,
    params: {
      minChange: {
        default: ALERT_MIN_CHANGE * 100,
        min: 2,
        max: 100,
        unit: 'percent',
        label: 'Smallest move that counts',
      },
    },
    fromEvent: (e, params) => watchData(e, params, 'better'),
  }),
  def({
    id: 'test.alert',
    group: 'system',
    label: 'Test alert',
    description: 'Sent when somebody presses "Send a test".',
    severity: 'info',
    scope: 'workspace',
    defaultChannels: [],
    allowedChannels: everyone,
    audience: 'alerts.read',
    source: { kind: 'internal' },
    dedupe: 'test.alert:{nonce}',
    dedupeKey: (d) => `test.alert:${d.nonce}`,
    dedupeWindowMs: 0,
    maxPerHour: 1000,
    params: {},
  }),
] as const;
