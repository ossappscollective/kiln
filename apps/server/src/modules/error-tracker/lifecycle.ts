import {
  addDays,
  type LifecycleNoteCode,
  type LifecycleTrackerInput,
  type TimelineEvent,
  type TrackerCapabilities,
} from '@kiln/core';
import type { Sql } from '@kiln/db';
import { type TrackerEventDetail, trackerEvents } from './events.ts';
import { readTrackerDays, seriesMetricOf, topVersions } from './series.ts';
import * as store from './store.ts';

/**
 * What the Lifecycle read takes from the error tracker (docs/adr/0075-error-tracker.md): the crash vital as input for `lifecycleMetricsFrom` (its own measure from its own
 * source, never merged with the store's crash rate), the markers of the event lane, and the block `tracker` of the view (connected or not, what the backend can give, the
 * split by store version). Read from what the sync stored; the tracker is not contacted.
 */

export type TrackerVersionSplit = {
  metric: 'tracker_crash_free' | 'tracker_crash_events';
  versions: { version: string; points: { date: string; value: number | null }[] }[];
};

export type TrackerLifecycleView = {
  /** `not_connected`: no link. `waiting`: connected, no day in the range yet (a first sync is due or running). `ready`. `error`: the last sync failed and there is nothing to draw. */
  state: 'not_connected' | 'waiting' | 'ready' | 'error';
  backend: 'sentry' | 'glitchtip' | 'bugsink' | null;
  /** UNTRUSTED TEXT: the name the tracker gives the project. */
  projectName: string | null;
  environment: string | null;
  crashKind: 'crash_free' | 'crash_events' | 'none' | null;
  lastSuccessAt: number | null;
  /** A code (`tracker_auth`, ...), never the tracker's text. */
  lastError: string | null;
  lastSeriesDay: string | null;
  capabilities: TrackerCapabilities | null;
  versionSplit: TrackerVersionSplit | null;
  /**
   * The biggest issues of each day of the crash EVENTS vital, from the stored events per day of the biggest new issues: what the line's rise is made of. Empty for a rate
   * (crash free), a backend that cannot count per day and days nothing was stored for. The list is what is KNOWN of a day; issues can overlap (one crash, two groups).
   * `title` is UNTRUSTED TEXT.
   */
  topIssues: { day: string; issues: store.DayIssue[] }[];
};

export type TrackerLifecycle = {
  input: LifecycleTrackerInput | undefined;
  events: TimelineEvent[];
  details: Map<string, TrackerEventDetail>;
  view: TrackerLifecycleView;
};

const NOT_CONNECTED: TrackerLifecycleView = {
  state: 'not_connected',
  backend: null,
  projectName: null,
  environment: null,
  crashKind: null,
  lastSuccessAt: null,
  lastError: null,
  lastSeriesDay: null,
  capabilities: null,
  versionSplit: null,
  topIssues: [],
};

/** How many issues a day names in the tooltip of the crash events line. */
const TOP_ISSUES_PER_DAY = 3;

const notesFor = (backend: store.TrackerLink['backend']): LifecycleNoteCode[] =>
  backend === 'glitchtip'
    ? ['tracker_sdk_only', 'tracker_events_not_a_rate', 'tracker_events_counted']
    : backend === 'bugsink'
      ? ['tracker_sdk_only', 'tracker_events_not_a_rate', 'tracker_all_events']
      : ['tracker_sdk_only', 'tracker_events_not_a_rate'];

export async function readTrackerForLifecycle(
  sql: Sql,
  input: { workspaceId: string; appId: string; platform: string; from: string; to: string },
): Promise<TrackerLifecycle> {
  const link = await store.getLink(sql, input.workspaceId, input.appId);
  if (!link) return { input: undefined, events: [], details: new Map(), view: NOT_CONNECTED };
  const days = await readTrackerDays(sql, input);
  const metric = seriesMetricOf(link.capabilities, days);
  const total = metric ? days.totals.get(metric) : undefined;
  const drawn = metric !== null && total !== undefined && total.size > 0;
  let tracker: LifecycleTrackerInput | undefined;
  let versionSplit: TrackerVersionSplit | null = null;
  if (drawn && metric && total) {
    tracker =
      metric === 'crash_events'
        ? { crashEvents: { values: total, notes: notesFor(link.backend) } }
        : { crashFree: { metric, values: total } };
    const byVersion = days.byVersion.get(metric);
    if (byVersion && byVersion.size > 0) {
      versionSplit = {
        metric: metric === 'crash_events' ? 'tracker_crash_events' : 'tracker_crash_free',
        versions: topVersions(byVersion, 4, metric === 'crash_events').map((version) => {
          const points: { date: string; value: number | null }[] = [];
          for (let d = input.from; d <= input.to; d = addDays(d, 1))
            points.push({ date: d, value: byVersion.get(version)?.get(d) ?? null });
          return { version, points };
        }),
      };
    }
  }
  const topIssues =
    drawn && metric === 'crash_events'
      ? await store.readTopIssuesPerDay(
          sql,
          input.workspaceId,
          input.appId,
          input.from,
          input.to,
          TOP_ISSUES_PER_DAY,
        )
      : [];
  // The markers run to the last day of the range, today included: the tracker's data is fresh, unlike the store's.
  const { events, details } = await trackerEvents(sql, input.workspaceId, input.appId, {
    from: input.from,
    through: input.to,
  });
  return {
    input: tracker,
    events,
    details,
    view: {
      state: drawn ? 'ready' : link.lastError !== null ? 'error' : 'waiting',
      backend: link.backend,
      projectName: link.projectName,
      environment: link.environment,
      crashKind: link.seriesKind,
      lastSuccessAt: link.lastSuccessAt,
      lastError: link.lastError,
      lastSeriesDay: link.lastSeriesDay,
      capabilities: link.capabilities,
      versionSplit,
      topIssues,
    },
  };
}
