import { dateToDay, dayToMs, isBigIssue, type TimelineEvent } from '@kiln/core';
import type { Sql } from '@kiln/db';
import * as store from './store.ts';

/**
 * The tracker's markers on the Lifecycle lane (docs/adr/0075-error-tracker.md). A marker means "this happened", never "this caused":
 * - `tracker_issue`: a NEW issue above the volume bar (`isBigIssue`: 50 events or 50 users) whose first-seen day is in the range. The issue is one of the app's (the sync
 *   keeps only issues of its bundle id and platform). Its title is untrusted text, capped; users are null when the backend does not report them.
 * - `tracker_release`: a release only the tracker knows (it is linked to no store version: ambiguous or unnamed stays unlinked), on the day the tracker dates it. A release
 *   that IS linked has its marker already: the store's release event, dated by the dating rule (the store's day, else the git tag's); no second marker is made for it.
 * Everything is read from what the sync stored; the tracker is not contacted.
 */

export type TrackerEventDetail = {
  issueId: string;
  shortId: string | null;
  level: string;
  status: string;
  events: number;
  users: number | null;
  firstSeen: number | null;
  lastSeen: number | null;
  /** The tracker's release name (untrusted text). */
  firstRelease: string | null;
  /** The store version that release is linked to, or null. */
  firstReleaseVersion: string | null;
  permalink: string | null;
};

export async function trackerEvents(
  sql: Sql,
  workspaceId: string,
  appId: string,
  range: { from: string; through: string },
): Promise<{ events: TimelineEvent[]; details: Map<string, TrackerEventDetail> }> {
  const events: TimelineEvent[] = [];
  const details = new Map<string, TrackerEventDetail>();
  if (range.through < range.from) return { events, details };
  const link = await store.getLink(sql, workspaceId, appId);
  if (!link) return { events, details };
  const releases = await store.listReleases(sql, workspaceId, appId);
  const versionOf = new Map(releases.map((r) => [r.name, r.storeVersion]));
  const issues = await store.listIssues(sql, workspaceId, appId, {
    sort: 'new',
    firstSeenFrom: dayToMs(range.from),
    firstSeenTo: dayToMs(range.through) + 86_400_000,
    limit: 200,
  });
  for (const i of issues) {
    if (i.firstSeen === null || !isBigIssue({ events: i.events, users: i.users })) continue;
    const id = `k:tracker:issue:${i.trackerIssueId}`.slice(0, 120);
    const version = i.firstRelease ? (versionOf.get(i.firstRelease) ?? null) : null;
    events.push({
      id,
      day: dateToDay(i.firstSeen),
      kind: 'tracker_issue',
      origin: 'kiln',
      label: {
        code: 'trackerIssue',
        params: {
          events: i.events,
          ...(i.users !== null ? { users: i.users } : {}),
          ...(version ? { release: version } : {}),
        },
      },
      // UNTRUSTED TEXT, capped when it was stored. The screen shows it as plain text.
      title: i.title,
      note: null,
      version,
      liveDay: null,
      waitsForRelease: false,
    });
    details.set(id, {
      issueId: i.trackerIssueId,
      shortId: i.shortId,
      level: i.level,
      status: i.status,
      events: i.events,
      users: i.users,
      firstSeen: i.firstSeen,
      lastSeen: i.lastSeen,
      firstRelease: i.firstRelease,
      firstReleaseVersion: version,
      permalink: i.permalink,
    });
  }
  for (const r of releases) {
    if (r.storeVersion !== null) continue;
    const at = r.releasedAt ?? r.createdAt;
    if (at === null) continue;
    const day = dateToDay(at);
    if (day < range.from || day > range.through) continue;
    events.push({
      id: `k:tracker:release:${r.name}`.slice(0, 120),
      day,
      kind: 'tracker_release',
      origin: 'kiln',
      label: { code: 'trackerRelease', params: { release: r.name.slice(0, 80) } },
      title: null,
      note: null,
      version: null,
      liveDay: null,
      waitsForRelease: false,
    });
  }
  return { events, details };
}
