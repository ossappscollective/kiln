import {
  addDays,
  dateToDay,
  dayToMs,
  ratingShiftEvents,
  reviewSpikeEvents,
  SHIFT_DAYS,
  SPIKE_BASELINE_DAYS,
  type TimelineEvent,
} from '@kiln/core';
import type { Sql } from '@kiln/db';

/**
 * The events the Lifecycle page derives from written reviews (docs/adr/0070-lifecycle.md): a review spike and a shift of the average of written
 * reviews. Only the day and the stars of a review are read, never its text. The rules are in `@kiln/core` (lifecycle.ts). Nothing here writes.
 */

/** The most reviews read for the range; a spike is a count, so a cut would understate it, which is why the cap is far above what an app writes. */
const MAX_REVIEWS = 50_000;

export async function derivedEvents(
  sql: Sql,
  workspaceId: string,
  appId: string,
  range: { from: string; through: string },
): Promise<TimelineEvent[]> {
  if (range.through < range.from) return [];
  // The baseline of a spike and the block before the first block of a shift come from before the range.
  const since = addDays(range.from, -(SPIKE_BASELINE_DAYS + SHIFT_DAYS));
  const rows = await sql.query(
    `SELECT rating, created_at FROM app_reviews
      WHERE workspace_id = ? AND app_id = ? AND created_at >= ? AND created_at < ? LIMIT ${MAX_REVIEWS}`,
    [workspaceId, appId, dayToMs(since), dayToMs(addDays(range.through, 1))],
  );
  const reviews = rows.map((r) => ({
    day: dateToDay(Number(r.created_at)),
    rating: Number(r.rating),
  }));
  return [...reviewSpikeEvents(reviews, range), ...ratingShiftEvents(reviews, range)];
}
