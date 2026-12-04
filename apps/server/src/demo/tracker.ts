import { rng } from './data.ts';
import type { DemoWorld } from './world.ts';

/**
 * The simulated error trackers of the demo (docs/adr/0075-error-tracker.md): no network, deterministic, the same on every machine. Two of them, so both ways the page can
 * look are in the demo:
 *
 * - `sentry.demo.example`: a Sentry shaped tracker WITH release health. Demo Notes (iOS) reads it: the crash vital is a crash-free rate (users and sessions), split by
 *   release, and the big issue that appeared with 3.4.0 has users.
 * - `glitchtip.demo.example`: a GlitchTip shaped tracker WITHOUT release health (its link header is the wrapped one of GlitchTip 7). Demo Weather (iOS) reads it: the crash
 *   vital is crash events per day, counted from its events list, and users are not reported.
 *
 * The story is the same on both, so the Lifecycle page has something to say: the newest release went live 20 days before the demo's "now", the crashes rise after it and
 * a big new issue appears in it. Bundle ids and names are the demo's own; nothing here is real data.
 *
 * The simulated Sentry also answers `events-stats` for one issue (docs/adr/0079-tracker-daily-counts.md), so the suspect finder can say whether an issue grew after the
 * release: NOTES-1A, 1B and 1C appear with 3.4.0 and grow after it, NOTES-1D (first seen four days before it) is steady on both sides.
 */

export const DEMO_TRACKER_SENTRY = 'https://sentry.demo.example';
export const DEMO_TRACKER_GLITCHTIP = 'https://glitchtip.demo.example';
export const DEMO_TRACKER_TOKEN = 'demo-tracker-token-not-a-secret-0123456789';

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const day = (t: number) => iso(t).slice(0, 10);

const json = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const notFound = () => json({ detail: 'Not found' }, {}, 404);

type Release = { name: string; at: number };
type Issue = {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  level: 'fatal' | 'error';
  count: number;
  users: number;
  firstSeen: number;
  lastSeen: number;
  first: string;
  last: string;
};

export function createTrackerFetch(world: DemoWorld): typeof fetch {
  const t0 = () => world.seededAt;
  const notes = (): { releases: Release[]; issues: Issue[]; current: string; old: string } => {
    const current = 'com.demostudio.notes@ios@3.4.0';
    const old = 'com.demostudio.notes@ios@3.3.0';
    return {
      current,
      old,
      releases: [
        { name: 'com.demostudio.notes@ios@3.5.0-rc.1', at: t0() - 5 * DAY },
        { name: current, at: t0() - 20 * DAY },
        { name: old, at: t0() - 61 * DAY },
      ],
      issues: [
        {
          id: '1001',
          shortId: 'NOTES-1A',
          title: 'EXC_BAD_ACCESS in NoteListView.reload()',
          culprit: 'NoteListView.reload',
          level: 'fatal',
          count: 5210,
          users: 1940,
          firstSeen: t0() - 20 * DAY + 2 * 3_600_000,
          lastSeen: t0() - 3_600_000,
          first: current,
          last: current,
        },
        {
          id: '1002',
          shortId: 'NOTES-1B',
          title: 'Fatal error: Index out of range',
          culprit: 'SharedFolderView.body',
          level: 'error',
          count: 860,
          users: 310,
          firstSeen: t0() - 19 * DAY,
          lastSeen: t0() - 2 * 3_600_000,
          first: current,
          last: current,
        },
        {
          id: '1003',
          shortId: 'NOTES-1C',
          title: 'NSInvalidArgumentException: -[Note title]: unrecognized selector',
          culprit: 'NoteCell.configure',
          level: 'error',
          count: 41,
          users: 22,
          firstSeen: t0() - 8 * DAY,
          lastSeen: t0() - 4 * 3_600_000,
          first: current,
          last: current,
        },
        {
          // First seen four days before 3.4.0, under 3.3.0, and as busy before the release as after it: the issue that did not grow.
          id: '1005',
          shortId: 'NOTES-1D',
          title: 'Fatal error: Unexpectedly found nil while unwrapping an Optional value',
          culprit: 'NoteStore.load',
          level: 'fatal',
          count: 340,
          users: 150,
          firstSeen: t0() - 24 * DAY,
          lastSeen: t0() - 3_600_000,
          first: old,
          last: current,
        },
        {
          id: '1004',
          shortId: 'NOTES-0F',
          title: 'URLSession task timed out',
          culprit: 'SyncClient.fetch',
          level: 'error',
          count: 12100,
          users: 4020,
          firstSeen: t0() - 150 * DAY,
          lastSeen: t0() - 600_000,
          first: old,
          last: current,
        },
      ],
    };
  };
  const weather = () => {
    const current = 'com.demostudio.weather@ios@2.8.1';
    const old = 'com.demostudio.weather@ios@2.8.0';
    return {
      current,
      old,
      releases: [
        { name: current, at: t0() - 14 * DAY },
        { name: old, at: t0() - 40 * DAY },
      ] as Release[],
      issues: [
        {
          id: '2001',
          shortId: 'WEATHER-A',
          title: "TypeError: Cannot read properties of undefined (reading 'temp')",
          culprit: '',
          level: 'error',
          count: 240,
          users: 0,
          firstSeen: t0() - 12 * DAY,
          lastSeen: t0() - 3_600_000,
          first: current,
          last: current,
        },
        {
          id: '2002',
          shortId: 'WEATHER-B',
          title: 'Network request failed',
          culprit: '',
          level: 'error',
          count: 3100,
          users: 0,
          firstSeen: t0() - 80 * DAY,
          lastSeen: t0() - 900_000,
          first: old,
          last: current,
        },
        {
          id: '2003',
          shortId: 'WEATHER-C',
          title: 'Segfault',
          culprit: '',
          level: 'fatal',
          count: 36,
          users: 0,
          firstSeen: t0() - 5 * DAY,
          lastSeen: t0() - 2 * 3_600_000,
          first: current,
          last: current,
        },
      ] as Issue[],
    };
  };

  // The in-app frame of each Notes issue, by the path the build wrote. The files are the demo repository's (apps/server/src/demo/repo.ts, `readRangeFiles`): the first two are changed
  // in the release's range (a long and a short path ending), the third is not, the fourth is a sync file that has no new issue.
  const notesFrame = (id: string) => {
    const frames: Record<string, { filename: string; function: string; lineNo: number }> = {
      '1001': {
        filename: 'DemoNotes/Notes/NoteListView.swift',
        function: 'NoteListView.reload()',
        lineNo: 88,
      },
      '1002': {
        filename: 'Notes/SharedFolderView.swift',
        function: 'SharedFolderView.body',
        lineNo: 41,
      },
      '1003': { filename: 'Notes/NoteCell.swift', function: 'NoteCell.configure(_:)', lineNo: 17 },
      '1004': { filename: 'Sync/SyncClient.swift', function: 'SyncClient.fetch()', lineNo: 203 },
      '1005': { filename: 'Notes/NoteStore.swift', function: 'NoteStore.load()', lineNo: 64 },
    };
    return { ...(frames[id] ?? frames['1001']), inApp: true };
  };

  const issueJson = (host: 'sentry' | 'glitchtip', i: Issue, perm: string) => ({
    id: i.id,
    shortId: i.shortId,
    title: i.title,
    culprit: i.culprit,
    level: i.level,
    status: 'unresolved',
    count: String(i.count),
    userCount: i.users,
    firstSeen: iso(i.firstSeen),
    lastSeen: iso(i.lastSeen),
    permalink: perm,
    // Sentry's list has no release; GlitchTip's has both (docs/spikes/error-tracker-glitchtip.md).
    ...(host === 'glitchtip'
      ? { firstRelease: { version: i.first }, lastRelease: { version: i.last } }
      : {}),
  });

  const sort = (issues: Issue[], by: string | null) => {
    const list = [...issues];
    if (by === '-count' || by === 'freq') list.sort((a, b) => b.count - a.count);
    else if (by === '-first_seen' || by === 'new') list.sort((a, b) => b.firstSeen - a.firstSeen);
    else list.sort((a, b) => b.lastSeen - a.lastSeen);
    return list;
  };

  /**
   * The events of a Notes issue on one UTC day, for `events-stats`. Deterministic. The three issues of 3.4.0 start with it and grow (1001 settles after a first spike, 1002 turns
   * from a trickle to a steady flow, 1003 is a small steady stream); 1004 (old) and 1005 (four days before the release) are steady on both sides. Today is half a day.
   */
  const issueEvents = (i: Issue, d: number): number => {
    const first = Math.floor(i.firstSeen / DAY) * DAY;
    if (d < first || d > t0()) return 0;
    const k = Math.round((d - first) / DAY);
    const rate =
      i.id === '1001'
        ? 190 + 170 * 0.72 ** k
        : i.id === '1002'
          ? k < 5
            ? 8
            : 60
          : i.id === '1003'
            ? 5
            : i.id === '1004'
              ? 80
              : 14;
    const r = rng(`sentry:issue:${i.id}:${day(d)}`);
    const partial = day(d) === day(t0()) ? 0.5 : 1;
    return Math.max(0, Math.round(rate * partial * (0.85 + r() * 0.3)));
  };

  const sentry = (url: URL): Response => {
    const n = notes();
    const p = url.pathname;
    if (p === '/api/0/organizations/')
      return json([{ id: '1', slug: 'demo-studio', name: 'Demo Studio' }]);
    if (p === '/api/0/organizations/demo-studio/projects/')
      return json([{ id: '11', slug: 'notes', name: 'Demo Notes', platform: 'apple-ios' }]);
    if (p === '/api/0/projects/demo-studio/notes/environments/')
      return json([{ name: 'production', id: 1, isHidden: false }]);
    if (p === '/api/0/organizations/demo-studio/releases/')
      return json(
        n.releases.map((r) => ({
          version: r.name,
          dateCreated: iso(r.at - 3_600_000),
          dateReleased: iso(r.at),
          projects: [{ slug: 'notes' }],
        })),
      );
    if (p === '/api/0/organizations/demo-studio/issues/')
      return json(
        sort(n.issues, url.searchParams.get('sort')).map((i) =>
          issueJson(
            'sentry',
            i,
            `${DEMO_TRACKER_SENTRY}/organizations/demo-studio/issues/${i.id}/`,
          ),
        ),
      );
    const one = /^\/api\/0\/organizations\/demo-studio\/issues\/(\d+)\/(events\/latest\/)?$/.exec(
      p,
    );
    if (one) {
      const issue = n.issues.find((i) => i.id === one[1]);
      if (!issue) return notFound();
      if (one[2])
        return json({
          eventID: `e${issue.id}`,
          dateCreated: iso(issue.lastSeen),
          tags: [{ key: 'release', value: issue.last }],
          entries: [
            {
              type: 'exception',
              data: {
                values: [
                  {
                    type: 'EXC_BAD_ACCESS',
                    mechanism: { type: 'mach', handled: false },
                    stacktrace: {
                      frames: [
                        { filename: 'UIKitCore', function: 'UITableView.reloadData', inApp: false },
                        notesFrame(issue.id),
                      ],
                    },
                  },
                ],
              },
            },
          ],
        });
      return json({
        ...issueJson(
          'sentry',
          issue,
          `${DEMO_TRACKER_SENTRY}/organizations/demo-studio/issues/${issue.id}/`,
        ),
        firstRelease: { version: issue.first },
        lastRelease: { version: issue.last },
      });
    }
    if (p === '/api/0/organizations/demo-studio/events-stats/') {
      const id = /^issue\.id:(\d+)$/.exec(url.searchParams.get('query') ?? '')?.[1];
      const issue = n.issues.find((i) => i.id === id);
      const start = Date.parse(`${(url.searchParams.get('start') ?? '').slice(0, 10)}T00:00:00Z`);
      const end = Date.parse(`${(url.searchParams.get('end') ?? '').slice(0, 10)}T00:00:00Z`);
      if (!issue || !Number.isFinite(start) || !Number.isFinite(end))
        return json({ detail: 'bad query' }, {}, 400);
      // One bucket per UTC day, zero filled, as Sentry answers.
      const data: unknown[] = [];
      for (let d = start; d <= end; d += DAY)
        data.push([d / 1000, [{ count: issueEvents(issue, d) }]]);
      return json({ data, start: start / 1000, end: (end + DAY) / 1000 });
    }
    if (p === '/api/0/organizations/demo-studio/sessions/') {
      const start = Date.parse(`${(url.searchParams.get('start') ?? '').slice(0, 10)}T00:00:00Z`);
      const end = Date.parse(`${(url.searchParams.get('end') ?? '').slice(0, 10)}T00:00:00Z`);
      if (!Number.isFinite(start) || !Number.isFinite(end))
        return json({ detail: 'bad range' }, {}, 400);
      const byRelease = url.searchParams.get('groupBy') === 'release';
      const days: number[] = [];
      for (let d = start; d <= end; d += DAY) days.push(d);
      const release20 = t0() - 20 * DAY;
      // The newest release crashes more for about a week after it went live; the older one is steady.
      const dip = (d: number) => (d >= release20 && d < release20 + 9 * DAY ? 1 : 0);
      const value = (
        d: number,
        kind: 'user' | 'session',
        rel: 'all' | 'new' | 'old',
      ): number | null => {
        if (rel === 'new' && d < release20) return null;
        const r = rng(`sentry:${kind}:${rel}:${day(d)}`);
        const base = kind === 'user' ? 0.994 : 0.997;
        const effect =
          rel === 'old'
            ? -0.0005 * (d >= release20 ? 1 : 0)
            : dip(d) * (kind === 'user' ? 0.016 : 0.008) * (rel === 'new' ? 1.4 : 1);
        return Math.round((base - effect + (r() - 0.5) * 0.002) * 10000) / 10000;
      };
      const group = (by: Record<string, string>, rel: 'all' | 'new' | 'old') => ({
        by,
        totals: {},
        series: {
          'crash_free_rate(user)': days.map((d) => value(d, 'user', rel)),
          'crash_free_rate(session)': days.map((d) => value(d, 'session', rel)),
        },
      });
      return json({
        start: iso(start),
        end: iso(end + DAY),
        query: '',
        intervals: days.map((d) => iso(d)),
        groups: byRelease
          ? [group({ release: n.current }, 'new'), group({ release: n.old }, 'old')]
          : [group({}, 'all')],
      });
    }
    return notFound();
  };

  const glitchtip = (url: URL): Response => {
    const w = weather();
    const p = url.pathname;
    if (p === '/api/0/') return json({ version: '0', user: { id: '1' } });
    if (p === '/api/settings/')
      return json({
        version: '7.0.0',
        iPaidForGlitchTip: false,
        enabledFeatures: ['logs', 'uptime'],
      });
    if (p === '/api/0/projects/')
      return json([
        {
          id: '3',
          slug: 'weather',
          name: 'Demo Weather',
          platform: 'react-native',
          organization: { slug: 'demo-studio', name: 'Demo Studio', id: '1' },
        },
      ]);
    if (p === '/api/0/projects/demo-studio/weather/environments/')
      return json([
        { name: 'production', id: 4, isHidden: false },
        { name: 'development', id: 18, isHidden: false },
      ]);
    if (p === '/api/0/projects/demo-studio/weather/releases/')
      return json(
        w.releases.map((r) => ({
          version: r.name,
          shortVersion: r.name,
          dateCreated: iso(r.at),
          dateReleased: iso(r.at),
          projects: [{ slug: 'weather' }],
          commitCount: 0,
        })),
      );
    if (p === '/api/0/organizations/demo-studio/issues/')
      return json(
        sort(w.issues, url.searchParams.get('sort')).map((i) =>
          issueJson('glitchtip', i, `${DEMO_TRACKER_GLITCHTIP}/weather/issues/${i.id}`),
        ),
      );
    const one = /^\/api\/0\/organizations\/demo-studio\/issues\/(\d+)\/(events\/latest\/)?$/.exec(
      p,
    );
    if (one) {
      const issue = w.issues.find((i) => i.id === one[1]);
      if (!issue) return notFound();
      if (one[2])
        return json({
          eventID: `w${issue.id}`,
          dateCreated: iso(issue.lastSeen),
          tags: [{ key: 'release', value: issue.last }],
          entries: [
            {
              type: 'exception',
              data: {
                values: [
                  {
                    type: 'TypeError',
                    mechanism: { type: 'generic', handled: issue.level === 'error' },
                    stacktrace: {
                      frames: [
                        {
                          filename: '/./app/weather/forecast.ts',
                          function: 'Forecast.render',
                          lineNo: 120,
                          inApp: true,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        });
      return json(
        issueJson('glitchtip', issue, `${DEMO_TRACKER_GLITCHTIP}/weather/issues/${issue.id}`),
      );
    }
    if (p === '/api/0/projects/demo-studio/weather/events/') {
      const start = Date.parse(url.searchParams.get('start') ?? '');
      const end = Date.parse(url.searchParams.get('end') ?? '');
      if (!Number.isFinite(start) || !Number.isFinite(end))
        return json({ detail: 'bad range' }, {}, 400);
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 100);
      // Newest first: a few events a day, more for about a week after the newest release went live.
      const events: unknown[] = [];
      const release14 = t0() - 14 * DAY;
      for (let d = end - DAY; d >= start; d -= DAY) {
        const r = rng(`glitchtip:${day(d)}`);
        const bump = d >= release14 && d < release14 + 8 * DAY ? 9 : 0;
        const n = 3 + Math.floor(r() * 4) + bump;
        for (let i = 0; i < n; i++) {
          const at = d + Math.floor((1 - i / n) * (DAY - 1));
          const release = d >= release14 ? weather().current : weather().old;
          // The issue of the event (`groupID`, as GlitchTip names it): one that was already first seen at that moment, the oldest one most often.
          const open = weather().issues.filter((i) => i.firstSeen <= at);
          const group = open[Math.floor(r() * r() * open.length)];
          events.push({
            dateCreated: iso(at),
            ...(group ? { groupID: group.id } : {}),
            tags: [
              { key: 'release', value: release },
              { key: 'environment', value: 'production' },
            ],
            entries: [
              {
                type: 'exception',
                data: {
                  values: [{ type: 'Error', mechanism: { type: 'generic', handled: r() > 0.6 } }],
                },
              },
            ],
          });
        }
      }
      const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
      const page = events.slice(offset, offset + limit);
      const next = new URL(url.toString());
      next.searchParams.set('cursor', String(offset + limit));
      const more = offset + limit < events.length;
      // The wrapped form of GlitchTip 7 (a Python set around the header).
      const link = `{'<${url.origin}${url.pathname}?limit=${limit}>; rel="previous"; results="false", <${next.toString()}>; rel="next"; results="${more}"'}`;
      return json(page, { link });
    }
    return notFound();
  };

  return (async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    if (url.origin === DEMO_TRACKER_SENTRY) return sentry(url);
    if (url.origin === DEMO_TRACKER_GLITCHTIP) return glitchtip(url);
    throw new Error('blocked');
  }) as typeof fetch;
}
