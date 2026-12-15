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
  lifecycleDefsFor,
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
import { customLifecycleEvents, customLifecycleSeries } from '../custom-sources/service.ts';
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

/** What the Lifecycle read and the suspects read share: the vitals of an app over a range, the events of the app and the tracker's part, read from what is stored. */
export type Gathered = {
  app: ManagedApp;
  family: 'apple' | 'google';
  now: number;
  today: string;
  from: string;
  to: string;
  days: number;
  read: Overview;
  metrics: LifecycleMetric[];
  tracker: Awaited<ReturnType<typeof readTrackerForLifecycle>>;
  delayOf: (m: LifecycleMetric) => number;
  latestOf: (m: LifecycleMetric) => string;
  /** The events of the app over the range (before the filter on the range of the page), merged. */
  all: TimelineEvent[];
  releaseDays: string[];
};

/**
 * Reads the vitals and the events for a range. `from` and `to` are already checked (a valid range inside the limit). The window before the first day
 * (`days` days) is read too: the before side of an event on the first day.
 */
export async function gatherLifecycle(
  ctx: LifecycleContext,
  input: { workspaceId: string; app: ManagedApp; from: string; to: string; days: number },
): Promise<Gathered> {
  const { app, from, to, days } = input;
  const now = ctx.now();
  const today = dateToDay(now);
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
  const through = to < addDays(today, -1) ? to : addDays(today, -1);
  const all = mergeEvents([
    await kilnEvents(ctx.db, input.workspaceId, app),
    await manualEvents(ctx.db, input.workspaceId, app.id),
    await derivedEvents(ctx.db, input.workspaceId, app.id, { from, through }),
    tracker.events,
    // Marks from outside Kiln (docs/adr/0078-custom-sources.md): one event per source and day, from the marks stored. The days up to today count (a post made today is a mark).
    await customLifecycleEvents(ctx.db, input.workspaceId, app.id, { from, through: to }),
    // A release Kiln never saw live but a stored link dates through its git tag (the others are dated in `kilnEvents`).
    await tagDatedReleaseEvents(ctx.db, input.workspaceId, app),
  ]);
  const releaseDays = all.filter((e) => e.kind === 'release').map((e) => e.day);
  return {
    app,
    family,
    now,
    today,
    from,
    to,
    days,
    read,
    metrics,
    tracker,
    delayOf,
    latestOf,
    all,
    releaseDays,
  };
}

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

  const { family, read, metrics, tracker, delayOf, latestOf, all, releaseDays } =
    await gatherLifecycle(ctx, { workspaceId: input.workspaceId, app, from, to, days });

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

  // The numeric lines of outside sources (docs/adr/0083-custom-series.md): their own array, on the same day axis, never inside `series` (the closed list of vitals)
  // and never merged with one. Context, not events: no impact, no watch, no suspect.
  const customSeries = await customLifecycleSeries(ctx.db, input.workspaceId, app.id, { from, to });

  const have = new Set(metrics.map((m) => m.id));
  const missing = lifecycleDefsFor(family)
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

  const chosen = (input.query.impact ?? lifecycleDefsFor(family).map((d) => d.id)).filter((id) =>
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
        dateSource:
          e.kind === 'tracker_release'
            ? ('tracker' as const)
            : e.kind === 'release'
              ? (e.dateSource ?? null)
              : null,
        approximate: e.dateSource === 'first_seen',
        impact,
        // The detail of a tracker issue marker (ids, counts, dates, the tracker's own release name): the drawer shows it.
        tracker: tracker.details.get(e.id) ?? null,
        // The source, count and first marks of a `custom` event (marks from outside Kiln).
        custom: e.custom ?? null,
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
      customSeries,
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

export { isLifecycleMetricId };
