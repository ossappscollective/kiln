import {
  type AnalyticsSource,
  addDays,
  type CoverageNoteCode,
  DEFAULT_IMPACT_DAYS,
  dateToDay,
  daysBetween,
  type Impact,
  type ImpactVerdict,
  isIsoDate,
  isLifecycleMetricId,
  isTrackerMetricId,
  type LifecycleMetric,
  type LifecycleMetricId,
  type LifecycleSetupCode,
  lifecycleMetricDefs,
  lifecycleMetricsFrom,
  lifecycleValue,
  liveDayOf,
  mergeEvents,
  type SeriesLike,
  type TimelineEvent,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import { getApp, type ManagedApp } from '../../services/apps.ts';
import { type Failure, failure } from '../../services/repositories.ts';
import { MAX_OVERVIEW_DAYS, type Overview } from '../analytics/query.ts';
import { readTrackerForLifecycle } from '../error-tracker/lifecycle.ts';
import { ratingBuckets } from '../ratings/history.ts';
import { readRatingDays } from '../ratings/store.ts';
import { tagDatedReleaseEvents } from '../release-links/service.ts';
import { kilnEvents, manualEvents } from '../timeline/events.ts';
import { addOverviewRange, impactFor, latestFinal } from '../timeline/service.ts';
import { derivedEvents } from './events.ts';

/**
 * The Lifecycle read (docs/api/lifecycle.md, docs/adr/0072-lifecycle.md): the store vitals of an app as daily series, the events of the app,
 * and what happened around each event for the vitals asked for. Read only, from what is stored: no store is contacted. The maths of an
 * event's before and after is `impactOf` (core, shared with the timeline); the events are the timeline's own plus two derived from written
 * reviews. The server sends codes (notes, setup needs, event labels), never sentences.
 */

export type LifecycleContext = { db: Database; now: () => number };

export const IMPACT_DAYS = [7, 14, 28] as const;

export type LifecycleQuery = {
  from?: string | undefined;
  to?: string | undefined;
  days?: number | undefined;
  /** The vitals to impact-test around each event (default: every vital with data). */
  impact?: readonly LifecycleMetricId[] | undefined;
};

type ImpactView = Impact & { verdict: ImpactVerdict; others: number };

const badRange = (message: string, path: string): Failure =>
  failure(422, 'invalid_range', message, {
    issues: [{ path, message }],
    ...coded('timeline.invalidRange'),
  });

/** The days of a series that have a value in a range, as the page needs to say how complete it is. */
function coverageOf(values: ReadonlyMap<string, number>, from: string, to: string) {
  let first: string | null = null;
  let last: string | null = null;
  let days = 0;
  values.forEach((_v, day) => {
    if (day < from || day > to) return;
    days += 1;
    if (first === null || day < first) first = day;
    if (last === null || day > last) last = day;
  });
  const span = first !== null && last !== null ? daysBetween(first, last) + 1 : 0;
  return {
    firstDay: first as string | null,
    lastDay: last as string | null,
    days,
    gapDays: span - days,
  };
}

const sourceOf = (series: ReadonlyArray<Overview['series'][number]>, ids: string[]) =>
  series.find((s) => s.id === ids[0])?.source ?? null;

export async function buildLifecycle(
  ctx: LifecycleContext,
  input: { workspaceId: string; appId: string; query: LifecycleQuery },
) {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const now = ctx.now();
  const today = dateToDay(now);
  const days = input.query.days ?? DEFAULT_IMPACT_DAYS;
  const to =
    input.query.to && isIsoDate(input.query.to)
      ? input.query.to > today
        ? today
        : input.query.to
      : addDays(today, -1);
  const from =
    input.query.from && isIsoDate(input.query.from) ? input.query.from : addDays(to, -89);
  if (from > to) return badRange('from must not be after to.', 'from');
  if (daysBetween(from, to) + 1 + days > MAX_OVERVIEW_DAYS)
    return badRange(`At most ${MAX_OVERVIEW_DAYS - days} days at a time.`, 'from');

  // The window before the first event of the range is read too: the before side of an event on the first day.
  const readFrom = addDays(from, -days);
  const read = await addOverviewRange(ctx, app, input.workspaceId, readFrom, to);
  const family = app.platform === 'android' ? 'google' : 'apple';
  const rating =
    family === 'apple'
      ? await appleRatingDays(ctx, input.workspaceId, app, readFrom, to)
      : undefined;
  // The error tracker's crash vital is its own measure from its own source: read from its stored days, never merged with the store's crash rate.
  const tracker = await readTrackerForLifecycle(ctx.db, {
    workspaceId: input.workspaceId,
    appId: app.id,
    platform: app.platform,
    from: readFrom,
    to,
  });
  const metrics = lifecycleMetricsFrom({
    family,
    series: read.series as SeriesLike[],
    ...(rating ? { rating: rating.values } : {}),
    ...(tracker.input ? { tracker: tracker.input } : {}),
  });

  const delayOf = (m: LifecycleMetric): number =>
    m.parts.reduce(
      (acc, id) => Math.max(acc, read.series.find((s) => s.id === id)?.delayDays ?? 0),
      0,
    );
  const latestOf = (m: LifecycleMetric): string => latestFinal(m, delayOf(m), now, to);

  const series = metrics.map((m) => {
    const noteCodes = new Set<string>(m.notes);
    for (const id of m.parts)
      for (const n of read.series.find((s) => s.id === id)?.coverage.notes ?? [])
        if (n.code !== 'derived') noteCodes.add(n.code satisfies CoverageNoteCode);
    const points: { date: string; value: number | null }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1))
      points.push({ date: d, value: lifecycleValue(m, d) });
    return {
      id: m.id,
      unit: m.unit,
      kind: m.kind,
      worse: m.worse,
      estimate: m.estimate,
      source: (isTrackerMetricId(m.id)
        ? 'error_tracker'
        : m.parts.length > 0
          ? sourceOf(read.series, m.parts)
          : 'rating_history') as AnalyticsSource | 'rating_history' | null,
      parts: m.parts,
      delayDays: m.parts.length > 0 ? delayOf(m) : 0,
      latest: latestOf(m),
      ...coverageOf(m.values, from, to),
      notes: [...noteCodes],
      points,
    };
  });

  const have = new Set(metrics.map((m) => m.id));
  const missing = lifecycleMetricDefs
    // The tracker's vitals are not a gap of the store data: whether a tracker is connected is `tracker.state`.
    .filter((d) => !have.has(d.id) && !isTrackerMetricId(d.id))
    .map((d) => {
      const part = d.parts[family];
      const ids = part ? [part.num, ...(part.den ? [part.den] : [])] : [];
      const notConnected =
        ids.length > 0 &&
        ids.every((id) =>
          read.series
            .find((s) => s.id === id)
            ?.coverage.notes.some((n) => n.code === 'source_not_connected'),
        );
      return {
        id: d.id,
        reason: notConnected ? ('source_not_connected' as const) : ('no_data' as const),
      };
    });

  const setup: LifecycleSetupCode[] = [];
  const analyticsHas = metrics.some((m) => m.parts.length > 0);
  if (!analyticsHas) {
    const connected = read.series.some(
      (s) => !s.coverage.notes.some((n) => n.code === 'source_not_connected'),
    );
    setup.push(connected ? 'analytics_no_data_yet' : 'analytics_not_connected');
  }
  if (family === 'apple' && !have.has('rating')) setup.push('ratings_not_read_yet');

  const through = to < addDays(today, -1) ? to : addDays(today, -1);
  const all = mergeEvents([
    await kilnEvents(ctx.db, input.workspaceId, app),
    await manualEvents(ctx.db, input.workspaceId, app.id),
    await derivedEvents(ctx.db, input.workspaceId, app.id, { from, through }),
    tracker.events,
    // A release the store has no date for but a stored link dates through its git tag (the store's date always wins).
    await tagDatedReleaseEvents(ctx.db, input.workspaceId, app),
  ]);
  const releaseDays = all.filter((e) => e.kind === 'release').map((e) => e.day);
  const chosen = (input.query.impact ?? lifecycleMetricDefs.map((d) => d.id)).filter((id) =>
    have.has(id),
  );
  const events = all
    .filter((e) => e.day >= from && e.day <= to)
    .map((e: TimelineEvent) => {
      const liveDay = liveDayOf(e, releaseDays);
      const impact: Record<string, ImpactView | null> = {};
      for (const m of metrics)
        if (chosen.includes(m.id)) impact[m.id] = impactFor(m, e, liveDay, all, latestOf(m), days);
      return {
        ...e,
        liveDay,
        dateSource: e.kind === 'tracker_release' ? ('tracker' as const) : releaseDateSource(e),
        impact,
        // The detail of a tracker issue marker (ids, counts, dates, the tracker's own release name): the drawer shows it.
        tracker: tracker.details.get(e.id) ?? null,
      };
    });

  return {
    ok: true as const,
    view: {
      app: {
        id: app.id,
        name: app.name,
        platform: app.platform,
        store: family === 'google' ? 'google_play' : 'app_store',
      },
      from,
      to,
      days,
      series,
      missing,
      setup,
      events,
      tracker: tracker.view,
    },
  };
}

/** Apple's rating history: the average of all ratings on each day Kiln read one, over every country it read (each country's newest reading up to the day). */
async function appleRatingDays(
  ctx: LifecycleContext,
  workspaceId: string,
  app: ManagedApp,
  from: string,
  to: string,
) {
  const readings = await readRatingDays(ctx.db, workspaceId, app.id, 'appstoreconnect');
  if (readings.length === 0) return undefined;
  const readDays = new Set(readings.map((r) => r.day));
  const buckets = ratingBuckets(readings, { country: 'all', granularity: 'day', from, to });
  const values = new Map<string, number>();
  for (const b of buckets)
    if (readDays.has(b.start) && b.average !== null && b.average > 0)
      values.set(b.start, b.average);
  return { values };
}

/** Where the day of a release event came from: the store, or the git tag of a release the store has no date for. Other events have no such source. */
const releaseDateSource = (e: TimelineEvent): 'store' | 'git_tag' | null =>
  e.kind !== 'release' ? null : e.id.startsWith('k:tag:') ? 'git_tag' : 'store';

export { isLifecycleMetricId };
