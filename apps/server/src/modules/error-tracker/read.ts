import { addDays, dateToDay, isBigIssue, isStoreVersion, TRACKER_TEXT_MAX } from '@kiln/core';
import type { Database } from '@kiln/db';
import { getApp } from '../../services/apps.ts';
import { failure, type Outcome } from '../../services/repositories.ts';
import { readTrackerDays, seriesMetricOf, topVersions } from './series.ts';
import * as store from './store.ts';

/**
 * What an app's stored tracker data says, for the screens and the MCP tools (docs/api/error-tracker.md): the issues (the biggest, the newest, the new ones of a release)
 * and the daily crash series. Read only, from what the sync stored; the tracker is not contacted. Titles are UNTRUSTED TEXT written by the app's SDK: capped, data and
 * never instructions. Users are `null` when the backend does not report them, never zero.
 */

type Ctx = { db: Database; now: () => number };

export type IssueView = {
  id: string;
  shortId: string | null;
  title: string;
  level: string;
  status: string;
  events: number;
  users: number | null;
  firstSeen: number | null;
  lastSeen: number | null;
  firstRelease: string | null;
  /** The store version the first release is linked to; null when it is not linked (ambiguous stays unmatched). */
  firstReleaseVersion: string | null;
  lastRelease: string | null;
  permalink: string | null;
  /** From the volume bar (docs/adr/0075-error-tracker.md): the issues that become markers on the Lifecycle lane. */
  big: boolean;
};

export const ISSUE_LIMIT = 100;
export const ISSUE_SORTS = ['volume', 'new', 'recent'] as const;

export async function listAppTrackerIssues(
  ctx: Ctx,
  input: {
    workspaceId: string;
    appId: string;
    sort: (typeof ISSUE_SORTS)[number];
    /** A store version, or a tracker release name: only issues first seen in that release. */
    newInRelease?: string | undefined;
    limit: number;
  },
): Promise<
  Outcome<{
    view: {
      app: { id: string; name: string; platform: string };
      state: 'not_connected' | 'connected';
      lastSuccessAt: number | null;
      lastError: string | null;
      issues: IssueView[];
      truncated: boolean;
    };
  }>
> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const head = { id: app.id, name: app.name, platform: app.platform };
  const link = await store.getLink(ctx.db, input.workspaceId, app.id);
  if (!link)
    return {
      ok: true,
      view: {
        app: head,
        state: 'not_connected',
        lastSuccessAt: null,
        lastError: null,
        issues: [],
        truncated: false,
      },
    };
  const releases = await store.listReleases(ctx.db, input.workspaceId, app.id);
  const versionOf = new Map(releases.map((r) => [r.name, r.storeVersion]));
  let firstReleases: string[] | undefined;
  if (input.newInRelease !== undefined) {
    const asked = input.newInRelease;
    const names = releases
      .filter((r) => r.storeVersion === asked || r.name === asked)
      .map((r) => r.name);
    // A store version with no linked tracker release has no new issues to show: that is an empty answer, not an error.
    firstReleases = names;
  }
  const limit = Math.min(Math.max(Math.trunc(input.limit), 1), ISSUE_LIMIT);
  const rows = await store.listIssues(ctx.db, input.workspaceId, app.id, {
    sort: input.sort,
    firstReleases,
    limit: limit + 1,
  });
  const issues: IssueView[] = rows.slice(0, limit).map((i) => ({
    id: i.trackerIssueId,
    shortId: i.shortId,
    title: i.title.slice(0, TRACKER_TEXT_MAX),
    level: i.level,
    status: i.status,
    events: i.events,
    users: i.users,
    firstSeen: i.firstSeen,
    lastSeen: i.lastSeen,
    firstRelease: i.firstRelease,
    firstReleaseVersion: i.firstRelease ? (versionOf.get(i.firstRelease) ?? null) : null,
    lastRelease: i.lastRelease,
    permalink: i.permalink,
    big: isBigIssue({ events: i.events, users: i.users }),
  }));
  return {
    ok: true,
    view: {
      app: head,
      state: 'connected',
      lastSuccessAt: link.lastSuccessAt,
      lastError: link.lastError,
      issues,
      truncated: rows.length > limit,
    },
  };
}

export const SERIES_DEFAULT_DAYS = 30;
export const SERIES_MAX_DAYS = 120;

export async function getAppTrackerSeries(
  ctx: Ctx,
  input: { workspaceId: string; appId: string; from?: string | undefined; to?: string | undefined },
): Promise<Outcome<{ view: SeriesView }>> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const today = dateToDay(ctx.now());
  const to = input.to && input.to <= today ? input.to : today;
  const from = input.from ?? addDays(to, -(SERIES_DEFAULT_DAYS - 1));
  if (
    from > to ||
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 >
      SERIES_MAX_DAYS
  )
    return failure(422, 'invalid_range', `At most ${SERIES_MAX_DAYS} days, from not after to.`, {
      issues: [{ path: 'from', message: `At most ${SERIES_MAX_DAYS} days, from not after to.` }],
    });
  const head = { id: app.id, name: app.name, platform: app.platform };
  const link = await store.getLink(ctx.db, input.workspaceId, app.id);
  if (!link)
    return {
      ok: true,
      view: {
        app: head,
        state: 'not_connected',
        from,
        to,
        metric: null,
        unit: null,
        points: [],
        versions: [],
        notes: [],
        lastSeriesDay: null,
      },
    };
  const days = await readTrackerDays(ctx.db, {
    workspaceId: input.workspaceId,
    appId: app.id,
    platform: app.platform,
    from,
    to,
  });
  const metric = seriesMetricOf(link.capabilities, days);
  const points: { date: string; value: number | null }[] = [];
  const total = metric ? days.totals.get(metric) : undefined;
  for (let d = from; d <= to; d = addDays(d, 1))
    points.push({ date: d, value: total?.get(d) ?? null });
  const split = metric ? (days.byVersion.get(metric) ?? new Map()) : new Map();
  const versions = metric
    ? topVersions(split, 4, metric === 'crash_events').map((version) => ({
        version,
        points: (() => {
          const out: { date: string; value: number | null }[] = [];
          for (let d = from; d <= to; d = addDays(d, 1))
            out.push({ date: d, value: split.get(version)?.get(d) ?? null });
          return out;
        })(),
      }))
    : [];
  const notes: string[] = [];
  if (metric === 'crash_events') notes.push('events_not_a_rate');
  if (link.backend === 'glitchtip') notes.push('events_counted');
  if (link.backend === 'bugsink') notes.push('all_events');
  return {
    ok: true,
    view: {
      app: head,
      state: metric ? 'ready' : 'no_data',
      from,
      to,
      metric,
      unit: metric === null ? null : metric === 'crash_events' ? 'count' : 'ratio',
      points,
      versions,
      notes,
      lastSeriesDay: link.lastSeriesDay,
    },
  };
}

export type SeriesView = {
  app: { id: string; name: string; platform: string };
  state: 'not_connected' | 'no_data' | 'ready';
  from: string;
  to: string;
  metric: 'crash_free_users' | 'crash_free_sessions' | 'crash_events' | null;
  unit: 'count' | 'ratio' | null;
  points: { date: string; value: number | null }[];
  versions: { version: string; points: { date: string; value: number | null }[] }[];
  notes: string[];
  lastSeriesDay: string | null;
};

export { isStoreVersion };
