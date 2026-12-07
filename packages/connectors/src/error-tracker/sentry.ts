import { TRACKER_CAPABILITIES, type TrackerCapabilities } from '@kiln/core';
import { TrackerError } from './errors.ts';
import { nextFromLinkHeader, type TrackerHttp } from './http.ts';
import {
  arr,
  dayOf,
  exceptionOf,
  ms,
  num,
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
 * Sentry (sentry.io and self-hosted), written against docs.sentry.io/api and **UNVERIFIED against a live account**: no Sentry token was available for the spike
 * (docs/spikes/error-tracker-glitchtip.md). The fixtures of its tests are hand written from the documentation and say so. What the documentation states, and this adapter uses:
 *
 * - `GET /api/0/organizations/` and `GET /api/0/organizations/{org}/projects/`; releases `GET /api/0/organizations/{org}/releases/?project={id}`.
 * - issues `GET /api/0/organizations/{org}/issues/` with `project`, `query`, `sort=freq|new|date`, `statsPeriod`, `limit` up to 100; `count` is a string; the single read
 *   `GET /api/0/organizations/{org}/issues/{id}/` has `firstRelease` and `lastRelease` (the list may not: it is read for the biggest issues only).
 * - release health: `GET /api/0/organizations/{org}/sessions/?field=crash_free_rate(user)&field=crash_free_rate(session)&interval=1d&project={id}` and `groupBy=release`;
 *   `intervals` and `groups[].series`, a rate from 0 to 1 or `null`. The interval is one day at most; 10,000 points an answer.
 * - the latest event `GET /api/0/organizations/{org}/issues/{id}/events/latest/`, with `entries[].data.values[].stacktrace.frames[]` (`inApp`, `filename`).
 * - `Link` pagination (`results="false"` ends it); `X-Sentry-Rate-Limit-*` headers (http.ts pauses on them).
 * - the events of one issue per day (docs/adr/0079-tracker-daily-counts.md): `GET /api/0/organizations/{org}/events-stats/?project={id}&query=issue.id:{id}&yAxis=count()
 *   &interval=1d&start=&end=` answers `{ data: [[epochSeconds, [{ count }]], ...] }`, zero filled, one bucket per UTC day. **UNVERIFIED** (written from memory of the Discover API and from
 *   the published `events-timeseries` page, whose newer shape is not used: no live account was available to tell which of the two a given Sentry serves). A `404` or `400` there
 *   is `not_available` (an old self-hosted Sentry): nothing is read from the issue list's `stats` instead, because those buckets are not days.
 * A suspect-commit route is not documented and is not used.
 */

const CAPS: Record<string, 'yes' | 'partial' | 'no'> = {
  projects: 'yes',
  releases: 'yes',
  issues: 'yes',
  issue_releases: 'partial',
  issue_users: 'yes',
  latest_event_frames: 'yes',
  daily_crash_events: 'no',
  daily_by_release: 'yes',
  release_health: 'yes',
  // `events-stats`, one call per issue, a count per day (zero filled). UNVERIFIED: no Sentry token was available; the endpoint is not in Sentry's published API reference.
  issue_daily_counts: 'yes',
};
export const SENTRY_CAPABILITIES = Object.fromEntries(
  TRACKER_CAPABILITIES.map((c) => [c, CAPS[c] ?? 'no']),
) as unknown as TrackerCapabilities;

const SORT = { volume: 'freq', new: 'new', recent: 'date' } as const;

const needOrg = (ref: TrackerProjectRef): string => {
  if (!ref.organization) throw new TrackerError('tracker_not_found');
  return segment(ref.organization);
};

export function createSentryAdapter(http: TrackerHttp): TrackerAdapter {
  const link = (r: { headers: Headers }) => nextFromLinkHeader(r.headers.get('link'));

  async function sessions(
    ref: TrackerProjectRef,
    q: { from: string; to: string },
    groupByRelease: boolean,
  ) {
    const params = [
      `project=${segment(ref.projectId)}`,
      'field=crash_free_rate(user)',
      'field=crash_free_rate(session)',
      'interval=1d',
      `start=${encodeURIComponent(`${q.from}T00:00:00`)}`,
      `end=${encodeURIComponent(`${q.to}T23:59:59`)}`,
    ];
    if (groupByRelease) params.push('groupBy=release');
    if (ref.environment) params.push(`environment=${encodeURIComponent(ref.environment)}`);
    const r = await http.get(`/api/0/organizations/${needOrg(ref)}/sessions/?${params.join('&')}`);
    const body = rec(r.body);
    if (!body) throw unreadable();
    const intervals = arr(body.intervals).map((v) => (typeof v === 'string' ? v.slice(0, 10) : ''));
    return { intervals, groups: arr(body.groups).map(rec) };
  }

  const adapter: TrackerAdapter = {
    backend: 'sentry',
    capabilities: SENTRY_CAPABILITIES,

    async probe(): Promise<ProbeResult> {
      await http.get('/api/0/organizations/');
      return { backend: 'sentry', version: null, capabilities: SENTRY_CAPABILITIES };
    },

    async listProjects(): Promise<TrackerProject[]> {
      const orgs = await http.pages('/api/0/organizations/', (b) => arr(b), link, { maxPages: 3 });
      const out: TrackerProject[] = [];
      for (const o of orgs.items.slice(0, 20)) {
        const slug = str(rec(o)?.slug);
        if (!slug) continue;
        const { items } = await http.pages(
          `/api/0/organizations/${segment(slug)}/projects/`,
          (b) => arr(b),
          link,
          { maxPages: 10 },
        );
        for (const v of items) {
          const p = rec(v);
          const id = p && (str(p.id) ?? (typeof p.id === 'number' ? String(p.id) : null));
          const pslug = p && str(p.slug);
          if (!p || !id || !pslug) continue;
          out.push({
            id,
            slug: pslug,
            name: str(p.name) ?? pslug,
            organization: slug,
            platform: str(p.platform),
          });
        }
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
        `/api/0/organizations/${needOrg(ref)}/releases/?project=${segment(ref.projectId)}&per_page=100`,
        (b) => arr(b),
        link,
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
      const terms = ['is:unresolved'];
      if (query.release) terms.push(`release:"${query.release.replace(/"/g, '')}"`);
      const params = [
        `project=${segment(ref.projectId)}`,
        `limit=${size}`,
        `sort=${SORT[query.sort]}`,
        `query=${encodeURIComponent(terms.join(' '))}`,
        'statsPeriod=90d',
      ];
      if (ref.environment) params.push(`environment=${encodeURIComponent(ref.environment)}`);
      let stop = false;
      const { items, truncated } = await http.pages(
        `/api/0/organizations/${needOrg(ref)}/issues/?${params.join('&')}`,
        (body) => {
          const read: TrackerIssue[] = [];
          for (const v of arr(body)) {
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
        (r) => (stop ? null : link(r)),
        { maxPages: query.maxPages ?? 4, maxItems: size * (query.maxPages ?? 4) },
      );
      return { issues: items, truncated };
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
        eventId: str(e.eventID) ?? str(e.id),
        at: ms(e.dateCreated),
        release: releaseTag(e.tags),
        handled,
        topFrame: topInAppFrame(frames),
        frameCount: frames.length,
      };
    },

    async dailyCrashSeries(ref, query): Promise<DailySeries> {
      const points: DailyPoint[] = [];
      const days = new Set<string>();
      const read = (
        res: { intervals: string[]; groups: (Record<string, unknown> | undefined)[] },
        release: boolean,
      ) => {
        for (const g of res.groups) {
          const rel = release ? str(rec(g?.by)?.release) : null;
          if (release && !rel) continue;
          const series = rec(g?.series);
          for (const [field, metric] of [
            ['crash_free_rate(user)', 'crash_free_users'],
            ['crash_free_rate(session)', 'crash_free_sessions'],
          ] as const) {
            const values = arr(series?.[field]);
            res.intervals.forEach((day, i) => {
              const v = num(values[i]);
              if (day.length !== 10 || v === null) return;
              if (!release) days.add(day);
              points.push({ day, metric, value: v, release: rel });
            });
          }
        }
      };
      read(await sessions(ref, query, false), false);
      // The split by release is its own call: a release health answer is at most 10,000 points.
      read(await sessions(ref, query, true), true);
      const covered =
        days.size > 0
          ? { from: [...days].sort()[0] as string, to: [...days].sort().reverse()[0] as string }
          : null;
      // Sentry fills a day with no session with `null`: that day is a gap, never a zero (the loops above skip it).
      return { kind: 'crash_free', points, covered, notes: [] };
    },

    async issueDailyCounts(ref, requests: readonly IssueCountRequest[]): Promise<IssueDailyResult> {
      const issues: IssueDailyCounts[] = [];
      for (const r of requests) {
        const params = [
          `project=${segment(ref.projectId)}`,
          `query=${encodeURIComponent(`issue.id:${r.issueId.replace(/[^A-Za-z0-9_-]/g, '')}`)}`,
          `yAxis=${encodeURIComponent('count()')}`,
          'interval=1d',
          `start=${encodeURIComponent(`${r.from}T00:00:00`)}`,
          `end=${encodeURIComponent(`${r.to}T23:59:59`)}`,
        ];
        if (ref.environment) params.push(`environment=${encodeURIComponent(ref.environment)}`);
        const res = await http.get(
          `/api/0/organizations/${needOrg(ref)}/events-stats/?${params.join('&')}`,
          { allow: [400, 404] },
        );
        // An answer that says no (the route or the query is not served) is "not available" for every issue: no later call is made.
        if (res.status === 400 || res.status === 404)
          return { state: 'not_available', issues: [], notes: [] };
        const body = rec(res.body);
        const data = body && Array.isArray(body.data) ? body.data : null;
        if (!data) throw unreadable();
        const counts: IssueDailyCounts['counts'] = [];
        for (const bucket of data) {
          const pair = arr(bucket);
          const t = num(pair[0]);
          const first = rec(arr(pair[1])[0]);
          const count = first ? num(first.count) : null;
          if (t === null || count === null) continue;
          const day = dayOf(t * 1000);
          if (day < r.from || day > r.to) continue;
          counts.push({ day, count });
        }
        issues.push({ issueId: r.issueId, counts });
      }
      return { state: 'ok', issues, notes: [] };
    },
  };
  return adapter;
}
