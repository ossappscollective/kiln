import { TRACKER_CAPABILITIES, type TrackerCapabilities } from '@kiln/core';
import type { TrackerHttp, TrackerResponse } from './http.ts';
import { arr, dayOf, ms, num, rec, segment, str, topInAppFrame, unreadable } from './read.ts';
import type {
  DailyPoint,
  DailySeries,
  IssuePage,
  IssueQuery,
  ProbeResult,
  TrackerAdapter,
  TrackerIssue,
  TrackerLatestEvent,
  TrackerProject,
  TrackerRelease,
} from './types.ts';

/**
 * Bugsink, written against its documented canonical API (https://www.bugsink.com/docs/api/, OpenAPI 2.7.1) and **UNVERIFIED against a live instance**: the spike
 * had none (docs/spikes/error-tracker-glitchtip.md). The fixtures of its tests are hand written from the documentation and say so. What the documentation states:
 *
 * - bearer token; `GET /api/canonical/0/...`; cursor pagination: the body has `next` and `previous` URLs and `results`.
 * - `projects/` (`id` an integer, `team`, `name`, `slug`; no organisation: a team is not one), `releases/?project=<id>` (`version`, `date_released`),
 *   `issues/?project=&sort=digest_order|digested_event_count|last_seen&order=&state=&q=` (`friendly_id`, `digested_event_count`, `first_seen`, `last_seen`,
 *   `calculated_type`, `calculated_value`, `transaction`, `is_resolved`; NO release, NO users, NO level, NO link), `events/?issue=<id>&order=` and `events/{id}/` (the
 *   `data` payload; its shape is NOT documented, so the stack frames are read as Sentry shaped and are null when absent).
 * - `projects/{id}/event-counts/?start=&end=`: hourly buckets of the events of the project, UTC hour boundaries, at most 90 days. This is the only series: EVERY event
 *   of the project per day, not only crashes, and not split by release. No release health, no commits, no sessions.
 */

const CAPS: Record<string, 'yes' | 'partial' | 'no'> = {
  projects: 'yes',
  releases: 'yes',
  issues: 'yes',
  issue_releases: 'no',
  issue_users: 'no',
  latest_event_frames: 'partial',
  daily_crash_events: 'partial',
  daily_by_release: 'no',
  release_health: 'no',
};
export const BUGSINK_CAPABILITIES = Object.fromEntries(
  TRACKER_CAPABILITIES.map((c) => [c, CAPS[c] ?? 'no']),
) as unknown as TrackerCapabilities;

const API = '/api/canonical/0';

const SORT = {
  volume: 'sort=digested_event_count&order=desc',
  new: 'sort=digest_order&order=desc',
  recent: 'sort=last_seen&order=desc',
} as const;

const nextOfBody = (r: TrackerResponse): string | null => str(rec(r.body)?.next);
const results = (body: unknown): unknown[] => arr(rec(body)?.results);

export function createBugsinkAdapter(http: TrackerHttp): TrackerAdapter {
  const adapter: TrackerAdapter = {
    backend: 'bugsink',
    capabilities: BUGSINK_CAPABILITIES,

    async probe(): Promise<ProbeResult> {
      await http.get(`${API}/projects/`);
      return { backend: 'bugsink', version: null, capabilities: BUGSINK_CAPABILITIES };
    },

    async listProjects(): Promise<TrackerProject[]> {
      const { items } = await http.pages(`${API}/projects/`, results, nextOfBody, { maxPages: 10 });
      const out: TrackerProject[] = [];
      for (const v of items) {
        const p = rec(v);
        const id = p && (num(p.id) !== null ? String(num(p.id)) : null);
        const slug = p && str(p.slug);
        if (!p || !id || !slug) continue;
        out.push({ id, slug, name: str(p.name) ?? slug, organization: null, platform: null });
      }
      return out;
    },

    async listEnvironments() {
      // Bugsink documents no environment list.
      return [];
    },

    async listReleases(ref, options = {}): Promise<TrackerRelease[]> {
      const { items } = await http.pages(
        `${API}/releases/?project=${segment(ref.projectId)}`,
        results,
        nextOfBody,
        { maxPages: options.maxPages ?? 5 },
      );
      const out: TrackerRelease[] = [];
      for (const v of items) {
        const r = rec(v);
        const name = r && str(r.version);
        if (!r || !name) continue;
        out.push({ name, createdAt: null, releasedAt: ms(r.date_released) });
      }
      return out;
    },

    async listIssues(ref, query: IssueQuery): Promise<IssuePage> {
      const size = Math.min(Math.max(query.pageSize ?? 100, 1), 100);
      const maxPages = query.maxPages ?? 4;
      let stop = false;
      const { items, truncated } = await http.pages(
        `${API}/issues/?project=${segment(ref.projectId)}&${SORT[query.sort]}&state=unresolved`,
        (body) => {
          const read: TrackerIssue[] = [];
          for (const v of results(body)) {
            const issue = bugsinkIssue(v);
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
        (r) => (stop ? null : nextOfBody(r)),
        { maxPages, maxItems: size * maxPages },
      );
      return { issues: items, truncated };
    },

    async getIssue(_ref, issueId) {
      const r = await http.get(`${API}/issues/${segment(issueId)}/`);
      const issue = bugsinkIssue(r.body);
      if (!issue) throw unreadable();
      return issue;
    },

    async latestEvent(_ref, issueId): Promise<TrackerLatestEvent | null> {
      const list = await http.get(`${API}/events/?issue=${segment(issueId)}&order=desc`);
      const first = rec(results(list.body)[0]);
      const id = first && str(first.id);
      if (!first || !id) return null;
      const r = await http.get(`${API}/events/${segment(id)}/`);
      const e = rec(r.body);
      if (!e) throw unreadable();
      const data = rec(e.data);
      const values = arr(rec(data?.exception)?.values);
      const last = rec(values[values.length - 1]);
      const frames = arr(rec(last?.stacktrace)?.frames);
      const handled = rec(last?.mechanism)?.handled;
      return {
        eventId: str(e.event_id) ?? id,
        at: ms(e.timestamp) ?? ms(e.ingested_at),
        release: str(data?.release),
        handled: typeof handled === 'boolean' ? handled : null,
        topFrame: topInAppFrame(frames),
        frameCount: frames.length,
      };
    },

    async dailyCrashSeries(ref, query): Promise<DailySeries> {
      const start = Date.parse(`${query.from}T00:00:00Z`);
      const end = Date.parse(`${query.to}T00:00:00Z`) + 86_400_000;
      const notes = ['all_events'];
      if (!Number.isFinite(start) || end <= start)
        return { kind: 'crash_events', points: [], covered: null, notes };
      // At most 90 days back, on an hour boundary: a longer ask is cut to what the tracker allows.
      const floor = Math.ceil((http.now() - 89 * 86_400_000) / 3_600_000) * 3_600_000;
      const from = Math.max(start, floor);
      const r = await http.get(
        `${API}/projects/${segment(ref.projectId)}/event-counts/?start=${encodeURIComponent(new Date(from).toISOString())}&end=${encodeURIComponent(new Date(end).toISOString())}`,
      );
      const body = rec(r.body);
      if (!body) throw unreadable();
      const totals = new Map<string, number>();
      for (const b of arr(body.buckets)) {
        const bucket = rec(b);
        const at = bucket && ms(bucket.timestamp);
        const count = bucket && num(bucket.count);
        if (at === null || at === undefined || count === null || count === undefined) continue;
        const day = dayOf(at);
        totals.set(day, (totals.get(day) ?? 0) + count);
      }
      // The read may start inside a day when it was cut at 90 days: that day is partial and left out. A day with no bucket had no event: zero.
      const cut = from > start;
      const coveredFrom = dayOf(
        cut && new Date(from).getUTCHours() !== 0 ? from + 86_400_000 : from,
      );
      if (coveredFrom > query.to) return { kind: 'crash_events', points: [], covered: null, notes };
      const points: DailyPoint[] = [];
      for (
        let t = Date.parse(`${coveredFrom}T00:00:00Z`);
        t <= Date.parse(`${query.to}T00:00:00Z`);
        t += 86_400_000
      ) {
        const day = dayOf(t);
        points.push({ day, metric: 'crash_events', value: totals.get(day) ?? 0, release: null });
      }
      return { kind: 'crash_events', points, covered: { from: coveredFrom, to: query.to }, notes };
    },
  };
  return adapter;
}

function bugsinkIssue(v: unknown): TrackerIssue | null {
  const i = rec(v);
  const id = i && str(i.id);
  if (!i || !id) return null;
  const type = str(i.calculated_type) ?? '';
  const value = str(i.calculated_value) ?? '';
  return {
    id,
    shortId: str(i.friendly_id),
    title: type && value ? `${type}: ${value}` : type || value,
    culprit: str(i.transaction) ?? '',
    // Bugsink has no level on an issue.
    level: 'error',
    status: i.is_resolved === true ? 'resolved' : i.is_muted === true ? 'muted' : 'unresolved',
    events: num(i.digested_event_count) ?? 0,
    users: null,
    firstSeen: ms(i.first_seen),
    lastSeen: ms(i.last_seen),
    firstRelease: null,
    lastRelease: null,
    permalink: null,
  };
}
