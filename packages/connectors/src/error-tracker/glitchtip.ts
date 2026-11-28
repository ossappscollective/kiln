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
      const start = Date.parse(`${query.from}T00:00:00Z`);
      const end = Date.parse(`${query.to}T00:00:00Z`) + 86_400_000;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
        return { kind: 'crash_events', points: [], covered: null, notes: ['events_counted'] };
      const params = [
        `limit=${GLITCHTIP_EVENT_PAGE}`,
        `start=${encodeURIComponent(new Date(start).toISOString().replace('.000Z', 'Z'))}`,
        `end=${encodeURIComponent(new Date(end).toISOString().replace('.000Z', 'Z'))}`,
      ];
      const path = `/api/0/projects/${needOrg(ref)}/${segment(ref.projectSlug)}/events/?${params.join('&')}`;
      type Counted = { day: string; release: string | null; crash: boolean };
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
            out.push({
              day: dayOf(at),
              release: releaseTag(e.tags),
              crash: exceptionOf(arr(e.entries)).handled === false,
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
      const notes = ['events_counted'];
      let from = query.from;
      if (truncated) {
        // Newest first: the oldest day read may have more events behind the cap, so it is left out.
        notes.push('cut');
        const oldest = items.reduce((m, e) => (e.day < m ? e.day : m), query.to);
        const next = new Date(Date.parse(`${oldest}T00:00:00Z`) + 86_400_000);
        from = dayOf(next.getTime());
        if (from > query.to) return { kind: 'crash_events', points: [], covered: null, notes };
      }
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
  };
  return adapter;
}
