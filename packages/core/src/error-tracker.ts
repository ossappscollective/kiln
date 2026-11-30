// The vocabulary and the pure rules of the error tracker (docs/adr/0075-error-tracker.md, docs/api/error-tracker.md): which backends exist, what each can
// give (the capabilities a probe reports), how the crash series are defined, which new issues become markers, and how a base URL is read. Pure: no I/O.
// Written for the ES2017 web build: no flatMap or fromEntries.
//
// The rules, in one place:
// - A tracker is a base URL and a token (one workspace credential). Each app picks an organisation and a project, and may pick an environment.
// - Sentry, GlitchTip and Bugsink are NOT the same API. Each backend says what it can give (`TrackerCapabilities`); a person is told what will and will not be shown.
// - The tracker crash series is its own vital, never merged with the store's crash rate: crash-free users or sessions when the backend has release health (Sentry),
//   else crash events per day (a count, not a rate). Its source is on screen.
// - A new issue is a marker on the Lifecycle lane only when it is big: at least `ISSUE_MARKER_MIN_EVENTS` events or `ISSUE_MARKER_MIN_USERS` users.
// - Titles and culprits are untrusted text: capped and never read as instructions. No stack trace, event payload or user data is stored.

export const TRACKER_BACKENDS = ['sentry', 'glitchtip', 'bugsink'] as const;
export type TrackerBackend = (typeof TRACKER_BACKENDS)[number];
export const isTrackerBackend = (v: unknown): v is TrackerBackend =>
  typeof v === 'string' && (TRACKER_BACKENDS as readonly string[]).indexOf(v) !== -1;

/** What an adapter may be able to give. `yes`: the backend has it. `partial`: with a stated limit (see `TRACKER_CAPABILITY_NOTES`). `no`: not offered. */
export const TRACKER_CAPABILITIES = [
  'projects', // lists the projects the token sees
  'releases', // lists the releases of a project
  'issues', // lists issues with counts, first and last seen
  'issue_releases', // an issue carries its first release (and last) on the list or the single read
  'issue_users', // an issue carries a reliable number of users
  'latest_event_frames', // the latest event of an issue has stack frames with a file and the in-app flag
  'daily_crash_events', // events per day can be counted
  'daily_by_release', // those daily counts can be split by release
  'release_health', // crash-free users and sessions per day (Sentry sessions)
  'issue_daily_counts', // events per day of one issue (docs/adr/0079-tracker-daily-counts.md)
] as const;
export type TrackerCapability = (typeof TRACKER_CAPABILITIES)[number];
export type TrackerSupport = 'yes' | 'partial' | 'no';
export type TrackerCapabilities = Readonly<Record<TrackerCapability, TrackerSupport>>;

/** Which part of the page each capability feeds, so the setup screen can say "will show" and "will not show". */
export const TRACKER_CAPABILITY_FEEDS: Readonly<Record<TrackerCapability, string>> = {
  projects: 'picker',
  releases: 'release_markers',
  issues: 'issue_markers',
  issue_releases: 'issue_release',
  issue_users: 'issue_users',
  latest_event_frames: 'top_frame',
  daily_crash_events: 'crash_series',
  daily_by_release: 'version_split',
  release_health: 'crash_free',
  issue_daily_counts: 'issue_growth',
};

/** The crash series a backend can feed to the Lifecycle page. */
export type TrackerCrashKind = 'crash_free' | 'crash_events' | 'none';

/** What the vital will be, from the capabilities: a crash-free rate only with release health, else events per day, else nothing. */
export function crashKindOf(c: TrackerCapabilities): TrackerCrashKind {
  if (c.release_health !== 'no') return 'crash_free';
  if (c.daily_crash_events !== 'no') return 'crash_events';
  return 'none';
}

/** The analytics metrics the tracker writes (source `error_tracker`). */
export const TRACKER_METRICS = ['crash_free_users', 'crash_free_sessions', 'crash_events'] as const;

/** A new issue is a marker only from this many events or users (a documented constant: the plan's volume bar). */
export const ISSUE_MARKER_MIN_EVENTS = 50;
export const ISSUE_MARKER_MIN_USERS = 50;
export const isBigIssue = (i: { events: number; users: number | null }): boolean =>
  i.events >= ISSUE_MARKER_MIN_EVENTS || (i.users !== null && i.users >= ISSUE_MARKER_MIN_USERS);

/** The longest title or culprit Kiln keeps or shows. They are written by the SDK of an app and by users: data, never instructions. */
export const TRACKER_TEXT_MAX = 200;
export const trackerText = (v: unknown, max = TRACKER_TEXT_MAX): string => {
  if (typeof v !== 'string') return '';
  // Control characters (a log line can carry them) are dropped; one line.
  const flat = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** What failed, as a code the screens turn into a sentence. Never the text of an answer. */
export const TRACKER_ERROR_CODES = [
  'tracker_url_invalid', // the base URL is not usable (not https, has a user name, has a query)
  'tracker_url_blocked', // a private or loopback address while this server does not allow them
  'tracker_unreachable', // no answer (network, DNS, timeout)
  'tracker_not_recognised', // the address answers but is none of the known backends
  'tracker_auth', // the token was refused
  'tracker_forbidden', // the token may not read that
  'tracker_not_found', // the organisation or project is not there (or not visible)
  'tracker_rate_limited', // the tracker asked to slow down
  'tracker_unavailable', // a 5xx or an unreadable answer
  'tracker_too_large', // an answer over the size cap
  'tracker_redirect', // the tracker answered with a redirect; never followed
] as const;
export type TrackerErrorCode = (typeof TRACKER_ERROR_CODES)[number];

export type TrackerUrlResult =
  | { ok: true; url: string }
  | { ok: false; code: 'tracker_url_invalid' };

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Reads the base URL of a tracker: `https` (plain `http` only to localhost), no user name or password, no query string or fragment. The normal form has no
 * trailing slash and keeps a path prefix (`https://host/sentry`). Whether the address may be reached (private ranges) is the server's rule, not this one.
 */
export function normalizeTrackerBaseUrl(raw: string): TrackerUrlResult {
  const text = raw.trim();
  if (text.length === 0 || text.length > 300) return { ok: false, code: 'tracker_url_invalid' };
  let u: URL;
  try {
    u = new URL(text);
  } catch (_e) {
    return { ok: false, code: 'tracker_url_invalid' };
  }
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '')
    return { ok: false, code: 'tracker_url_invalid' };
  if (u.protocol === 'http:' ? !LOOPBACK.test(u.hostname) : u.protocol !== 'https:')
    return { ok: false, code: 'tracker_url_invalid' };
  const path = u.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${u.protocol}//${u.host}${path}` };
}

/** The first and last day a tracker window covers, as the sync reads them: the most days one sync asks for. */
export const TRACKER_SYNC_DAYS = 14;
/** The most days of history a first sync asks for (a tracker keeps events for a limited time, and a count needs the events). */
export const TRACKER_BACKFILL_DAYS = 30;

/** The days of an issue's daily counts a sync reads again (today and the days just behind it: a tracker restates a day as late events arrive). Older days are final. */
export const TRACKER_COUNT_WINDOW_DAYS = 3;
/** The most issues whose daily counts one sync reads (the biggest that are new in the last 90 days): one call each at most on the backends that need one. */
export const TRACKER_COUNT_ISSUES = 20;
/** How far back an issue is worth a count: the same look back as the suspect finder. */
export const TRACKER_COUNT_LOOKBACK_DAYS = 90;
