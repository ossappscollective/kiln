import { TRACKER_CAPABILITIES, type TrackerCapabilities } from '@kiln/core';
import { TrackerError } from './errors.ts';
import { nextFromLinkHeader, type TrackerHttp } from './http.ts';
import {
  arr,
  dayOf,
  exceptionOf,
  ms,
  rec,
  releaseTag,
  segment,
  sentryShapedIssue,
  str,
  topInAppFrame,
  unreadable,
} from './read.ts';
import type {
  DailyPoint,
  DailySeries,
  IssueCountRequest,
  IssueDailyCounts,
  IssueDailyResult,
  IssuePage,
  IssueQuery,
  ProbeResult,
  TrackerAdapter,
  TrackerIssue,
  TrackerLatestEvent,
  TrackerProject,
  TrackerProjectRef,
  TrackerRelease,
} from './types.ts';

/**
 * GlitchTip, written against a real GlitchTip 7.0.0 (docs/spikes/error-tracker-glitchtip.md, fixtures in docs/spikes/error-tracker-fixtures/glitchtip). It is Sentry shaped
 * where the spike saw it and its own where not:
 *
 * - projects: `GET /api/0/projects/` (the organisation is nested in each project). Releases: the PROJECT path; the organisation route ignores the `project` filter.
 * - issues: `GET /api/0/organizations/{org}/issues/` with `project`, GlitchTip's own sort words (`-count`, `-first_seen`, `-last_seen`; Sentry's `freq` is a `422`),
 *   the `release:` query, `environment`. The list carries `firstRelease` and `lastRelease`. `userCount` was `0` on every issue of the spike: users are not reported.
 * - the latest event: `.../issues/{id}/events/latest/`, Sentry shaped, with `inApp` frames; native frames without debug files have no file name.
 * - NO release health (`sessions` is a 404) and NO events-per-day statistics: the daily series is COUNTED from the events list of the project (about 46 KB per event),
 *   newest first, under a cap of pages. A read that hits the cap leaves out the oldest day it saw (a partial day is never a number).
 * - A crash event is one whose exception the SDK marked unhandled (`mechanism.handled === false`): a signal, an app hang, an uncaught error. It is a hint, not a proof:
 *   the JS SDK marks some "Unhandled promise rejection" events handled.
 */

const CAPS: Record<string, 'yes' | 'partial' | 'no'> = {
  projects: 'yes',
  releases: 'yes',
  issues: 'yes',
  issue_releases: 'yes',
  issue_users: 'no',
  latest_event_frames: 'partial',
  daily_crash_events: 'partial',
  daily_by_release: 'partial',
  release_health: 'no',
  // Counted from the events list of the project (`groupID` is on every event, verified in a fixture), newest first under a cap: exact for the days it reaches.
  issue_daily_counts: 'partial',
};
export const GLITCHTIP_CAPABILITIES = Object.fromEntries(
  TRACKER_CAPABILITIES.map((c) => [c, CAPS[c] ?? 'no']),
) as unknown as TrackerCapabilities;

/** The most pages and the page size of the events read behind the daily series. */
export const GLITCHTIP_EVENT_PAGE = 50;
export const GLITCHTIP_EVENT_PAGES = 12;
const EVENTS_MAX_BYTES = 12 * 1024 * 1024;

const SORT = { volume: '-count', new: '-first_seen', recent: '-last_seen' } as const;

const needOrg = (ref: TrackerProjectRef): string => {
  if (!ref.organization) throw new TrackerError('tracker_not_found');
  return segment(ref.organization);
};

export function createGlitchtipAdapter(http: TrackerHttp): TrackerAdapter {
  type Counted = {
    day: string;
    release: string | null;
    crash: boolean;
    /** The issue the event belongs to (`groupID`), null when the event does not say. */
    group: string | null;
  };
  type EventsRead = { items: Counted[]; truncated: boolean; from: string; to: string };
  /** The last read of the events list: the crash series and the issue counts of one sync share one pass over the (large) events (about 46 KB each). */
  let last: {
    key: string;
    at: number;
    read: EventsRead;
    asked: { from: string; to: string };
  } | null = null;

  /**
   * The events of the project from `from` to `to` (UTC days), newest first under the cap of pages. `from` of the answer is the first day the read is complete for: a
   * read that hits the cap leaves out the oldest day it saw. Null when the range is not usable. A read that covers a later ask (same project and environment, within a
   * minute) is reused.
   */
  async function readEvents(
    ref: TrackerProjectRef,
    fromDay: string,
    toDay: string,
  ): Promise<EventsRead | null> {
    const start = Date.parse(`${fromDay}T00:00:00Z`);
    const end = Date.parse(`${toDay}T00:00:00Z`) + 86_400_000;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const key = `${ref.projectId}\u0000${ref.organization ?? ''}\u0000${ref.environment ?? ''}`;
    if (
      last &&
      last.key === key &&
      http.now() - last.at < 60_000 &&
      last.asked.from <= fromDay &&
      last.asked.to >= toDay
    ) {
      const from = last.read.from > fromDay ? last.read.from : fromDay;
      return { ...last.read, from, to: toDay };
    }
    const params = [
      `limit=${GLITCHTIP_EVENT_PAGE}`,
      `start=${encodeURIComponent(new Date(start).toISOString().replace('.000Z', 'Z'))}`,
      `end=${encodeURIComponent(new Date(end).toISOString().replace('.000Z', 'Z'))}`,
    ];
    const path = `/api/0/projects/${needOrg(ref)}/${segment(ref.projectSlug)}/events/?${params.join('&')}`;
    const { items, truncated } = await http.pages<Counted>(
      path,
      (body) => {
        const out: Counted[] = [];
        for (const v of arr(body)) {
          const e = rec(v);
          const at = e && (ms(e.dateCreated) ?? ms(e.date_created));
          if (!e || at === null || at === undefined) continue;
          const env = arr(e.tags)
            .map(rec)
            .find((t) => t?.key === 'environment');
          if (ref.environment && str(env?.value) !== ref.environment) continue;
          const group = e.groupID ?? e.group_id;
          out.push({
            day: dayOf(at),
            release: releaseTag(e.tags),
            crash: exceptionOf(arr(e.entries)).handled === false,
            group:
              typeof group === 'string' && group
                ? group
                : typeof group === 'number'
                  ? String(group)
                  : null,
          });
        }
        return out;
      },
      (r) => nextFromLinkHeader(r.headers.get('link')),
      {
        maxPages: GLITCHTIP_EVENT_PAGES,
        maxItems: GLITCHTIP_EVENT_PAGE * GLITCHTIP_EVENT_PAGES,
        maxBytes: EVENTS_MAX_BYTES,
      },
    );
    let from = fromDay;
    if (truncated) {
      // Newest first: the oldest day read may have more events behind the cap, so it is left out.
      const oldest = items.reduce((m, e) => (e.day < m ? e.day : m), toDay);
      from = dayOf(Date.parse(`${oldest}T00:00:00Z`) + 86_400_000);
    }
    const read: EventsRead = { items, truncated, from, to: toDay };
    last = { key, at: http.now(), read, asked: { from: fromDay, to: toDay } };
    return read;
  }

  const adapter: TrackerAdapter = {
    backend: 'glitchtip',
    capabilities: GLITCHTIP_CAPABILITIES,

    async probe(): Promise<ProbeResult> {
      // `/api/0/` answers for any valid token; the version is on the settings route, which needs none.
      await http.get('/api/0/');
      let version: string | null = null;
      const settings = await http.get('/api/settings/', { allow: [404] }).catch(() => undefined);
      if (settings && settings.status === 200) version = str(rec(settings.body)?.version);
      return { backend: 'glitchtip', version, capabilities: GLITCHTIP_CAPABILITIES };
    },

    async listProjects(): Promise<TrackerProject[]> {
      const { items } = await http.pages(
        '/api/0/projects/',
        (body) => arr(body),
        (r) => nextFromLinkHeader(r.headers.get('link')),
        { maxPages: 10 },
      );
      const out: TrackerProject[] = [];
      for (const v of items) {
        const p = rec(v);
        const id = p && (str(p.id) ?? (typeof p.id === 'number' ? String(p.id) : null));
        const slug = p && str(p.slug);
        if (!p || !id || !slug) continue;
        out.push({
          id,
          slug,
          name: str(p.name) ?? slug,
          organization: str(rec(p.organization)?.slug),
          platform: str(p.platform),
        });
      }
      return out;
    },

    async listEnvironments(ref) {
      const r = await http.get(
        `/api/0/projects/${needOrg(ref)}/${segment(ref.projectSlug)}/environments/`,
      );
      const out: string[] = [];
      for (const v of arr(r.body)) {
        const e = rec(v);
        const name = e && str(e.name);
        if (name && e.isHidden !== true) out.push(name);
      }
      return out;
    },

    async listReleases(ref, options = {}): Promise<TrackerRelease[]> {
      const { items } = await http.pages(
        `/api/0/projects/${needOrg(ref)}/${segment(ref.projectSlug)}/releases/?limit=100`,
        (body) => arr(body),
        (r) => nextFromLinkHeader(r.headers.get('link')),
        { maxPages: options.maxPages ?? 5 },
      );
      const out: TrackerRelease[] = [];
      for (const v of items) {
        const r = rec(v);
        const name = r && str(r.version);
        if (!r || !name) continue;
        out.push({ name, createdAt: ms(r.dateCreated), releasedAt: ms(r.dateReleased) });
      }
      return out;
    },

    async listIssues(ref, query: IssueQuery): Promise<IssuePage> {
      const size = Math.min(Math.max(query.pageSize ?? 100, 1), 100);
      const params = [
        `project=${segment(ref.projectId)}`,
        `limit=${size}`,
        `sort=${SORT[query.sort]}`,
      ];
      const terms: string[] = [];
      if (query.release) terms.push(`release:${query.release}`);
      if (terms.length > 0) params.push(`query=${encodeURIComponent(terms.join(' '))}`);
      if (ref.environment) params.push(`environment=${encodeURIComponent(ref.environment)}`);
      const issues: TrackerIssue[] = [];
      let truncated = false;
      const first = `/api/0/organizations/${needOrg(ref)}/issues/?${params.join('&')}`;
      // Sorted by last seen, a page whose last issue is older than `since` is the end of what is wanted.
      let stop = false;
      const { items, truncated: cut } = await http.pages(
        first,
        (body) => {
          const page = arr(body);
          const read: TrackerIssue[] = [];
          for (const v of page) {
            const issue = sentryShapedIssue(v);
            if (!issue) continue;
            if (
              query.since !== undefined &&
              issue.lastSeen !== null &&
              issue.lastSeen < query.since
            ) {
              if (query.sort === 'recent') stop = true;
              continue;
            }
            read.push(issue);
          }
          return read;
        },
        (r) => (stop ? null : nextFromLinkHeader(r.headers.get('link'))),
        { maxPages: query.maxPages ?? 4, maxItems: size * (query.maxPages ?? 4) },
      );
      issues.push(...items);
      truncated = cut;
      return { issues, truncated };
    },

    async getIssue(ref, issueId) {
      const r = await http.get(`/api/0/organizations/${needOrg(ref)}/issues/${segment(issueId)}/`);
      const issue = sentryShapedIssue(r.body);
      if (!issue) throw unreadable();
      return issue;
    },

    async latestEvent(ref, issueId): Promise<TrackerLatestEvent | null> {
      const r = await http.get(
        `/api/0/organizations/${needOrg(ref)}/issues/${segment(issueId)}/events/latest/`,
        { allow: [404] },
      );
      if (r.status === 404) return null;
      const e = rec(r.body);
      if (!e) throw unreadable();
      const { frames, handled } = exceptionOf(arr(e.entries));
      return {
        eventId: str(e.eventID) ?? str(e.event_id),
        at: ms(e.dateCreated) ?? ms(e.date_created),
        release: releaseTag(e.tags),
        handled,
        topFrame: topInAppFrame(frames),
        frameCount: frames.length,
      };
    },

    async dailyCrashSeries(ref, query): Promise<DailySeries> {
      const read = await readEvents(ref, query.from, query.to);
      if (read === null)
        return { kind: 'crash_events', points: [], covered: null, notes: ['events_counted'] };
      const notes = ['events_counted'];
      const { items, from } = read;
      if (read.truncated) notes.push('cut');
      if (from > query.to) return { kind: 'crash_events', points: [], covered: null, notes };
      const totals = new Map<string, number>();
      const split = new Map<string, number>();
      for (
        let t = Date.parse(`${from}T00:00:00Z`);
        t <= Date.parse(`${query.to}T00:00:00Z`);
        t += 86_400_000
      )
        totals.set(dayOf(t), 0);
      for (const e of items) {
        if (!e.crash || e.day < from || e.day > query.to) continue;
        totals.set(e.day, (totals.get(e.day) ?? 0) + 1);
        if (e.release) {
          const key = `${e.day}\u0000${e.release}`;
          split.set(key, (split.get(key) ?? 0) + 1);
        }
      }
      const points: DailyPoint[] = [];
      for (const [day, value] of totals)
        points.push({ day, metric: 'crash_events', value, release: null });
      for (const [key, value] of [...split].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const [day, release] = key.split('\u0000') as [string, string];
        points.push({ day, metric: 'crash_events', value, release });
      }
      return { kind: 'crash_events', points, covered: { from, to: query.to }, notes };
    },

    async issueDailyCounts(ref, requests: readonly IssueCountRequest[]): Promise<IssueDailyResult> {
      const notes = ['events_counted'];
      if (requests.length === 0) return { state: 'ok', issues: [], notes };
      const first = requests.reduce((m, r) => (r.from < m ? r.from : m), requests[0]?.from ?? '');
      const last = requests.reduce((m, r) => (r.to > m ? r.to : m), requests[0]?.to ?? '');
      const read = await readEvents(ref, first, last);
      if (read === null) return { state: 'ok', issues: [], notes };
      // Events that name no issue (another version of the API) cannot be attributed: a zero for an issue would be invented.
      if (read.items.length > 0 && read.items.every((e) => e.group === null))
        return { state: 'not_available', issues: [], notes: [] };
      if (read.truncated) notes.push('cut');
      // One tally for every issue: the events of the project by group (the issue) and day.
      const tally = new Map<string, Map<string, number>>();
      for (const e of read.items) {
        if (e.group === null) continue;
        const days = tally.get(e.group) ?? new Map<string, number>();
        days.set(e.day, (days.get(e.day) ?? 0) + 1);
        tally.set(e.group, days);
      }
      const issues: IssueDailyCounts[] = [];
      for (const r of requests) {
        // The days of a cut read start after the oldest day it saw (that day may have more events behind the cap). A quiet day inside what was read is a written zero.
        const from = r.from > read.from ? r.from : read.from;
        const counts: IssueDailyCounts['counts'] = [];
        const days = tally.get(r.issueId);
        for (
          let t = Date.parse(`${from}T00:00:00Z`);
          t <= Date.parse(`${r.to}T00:00:00Z`);
          t += 86_400_000
        ) {
          const day = dayOf(t);
          counts.push({ day, count: days?.get(day) ?? 0 });
        }
        issues.push({ issueId: r.issueId, counts });
      }
      return { state: 'ok', issues, notes };
    },
  };
  return adapter;
}
