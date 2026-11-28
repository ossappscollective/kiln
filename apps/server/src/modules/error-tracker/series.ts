import { crashKindOf, type TrackerCapabilities } from '@kiln/core';
import type { Sql } from '@kiln/db';

/**
 * The tracker's daily numbers as the Lifecycle page and the tracker series read them: `analytics_daily` rows of source `error_tracker`, totals and the split by
 * store version (`app_version`). A day with no row is a gap, never a zero (the zeros of a counted series were written as zeros by the sync).
 */

export type TrackerDays = {
  /** metric to day to value. */
  totals: Map<string, Map<string, number>>;
  /** metric to store version to day to value. */
  byVersion: Map<string, Map<string, Map<string, number>>>;
};

export async function readTrackerDays(
  sql: Sql,
  input: { workspaceId: string; appId: string; platform: string; from: string; to: string },
): Promise<TrackerDays> {
  const rows = await sql.query(
    `SELECT metric, day, dim_type, dim_value, value_micro FROM analytics_daily
      WHERE workspace_id = ? AND app_id = ? AND platform = ? AND source = 'error_tracker' AND day >= ? AND day <= ? AND dim_type IN ('', 'app_version')
      ORDER BY day`,
    [input.workspaceId, input.appId, input.platform, input.from, input.to],
  );
  const out: TrackerDays = { totals: new Map(), byVersion: new Map() };
  for (const r of rows) {
    const metric = String(r.metric);
    const value = Number(r.value_micro) / 1_000_000;
    const day = String(r.day);
    if (String(r.dim_type) === '') {
      const m = out.totals.get(metric) ?? new Map<string, number>();
      out.totals.set(metric, m);
      m.set(day, value);
    } else {
      const versions = out.byVersion.get(metric) ?? new Map<string, Map<string, number>>();
      out.byVersion.set(metric, versions);
      const version = String(r.dim_value);
      const days = versions.get(version) ?? new Map<string, number>();
      versions.set(version, days);
      days.set(day, value);
    }
  }
  return out;
}

/** The metric the page draws for a link: crash-free users, else crash-free sessions (when the backend has release health), else crash events. */
export function seriesMetricOf(
  caps: TrackerCapabilities,
  days: TrackerDays,
): 'crash_free_users' | 'crash_free_sessions' | 'crash_events' | null {
  const kind = crashKindOf(caps);
  if (kind === 'crash_free') {
    if ((days.totals.get('crash_free_users')?.size ?? 0) > 0) return 'crash_free_users';
    if ((days.totals.get('crash_free_sessions')?.size ?? 0) > 0) return 'crash_free_sessions';
    return null;
  }
  if (kind === 'crash_events' && (days.totals.get('crash_events')?.size ?? 0) > 0)
    return 'crash_events';
  return null;
}

/** The top versions of a split, by the sum of their values (a count) or by their days (a rate), at most `n`. */
export function topVersions(
  byVersion: ReadonlyMap<string, ReadonlyMap<string, number>>,
  n: number,
  sum: boolean,
): string[] {
  return [...byVersion.entries()]
    .map(([version, days]) => ({
      version,
      score: sum ? [...days.values()].reduce((a, b) => a + b, 0) : days.size,
    }))
    .sort((a, b) => b.score - a.score || (a.version < b.version ? -1 : 1))
    .slice(0, n)
    .map((v) => v.version);
}
