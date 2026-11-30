/**
 * The error tracker (docs/adr/0075-error-tracker.md, docs/api/error-tracker.md): the pure view model of the setup card and of the tracker on the Lifecycle page. What
 * the API answers, as far as the screens read it, and the words: what a backend will and will not show, the honest state of the page, the sentence of a sync, the one
 * link a person may follow out. Nothing here reads the network, the clock or the DOM. Written for the ES2017 web build.
 *
 * The rules: a crash-free RATE only with release health, else crash EVENTS per day and the page says it is not a rate; the tracker is never merged with the store's crash
 * numbers; an issue title and a release name are untrusted text, shown as plain text; a link out is https (or http to a loopback address) only; the server sends codes,
 * these functions write the sentences.
 */
import {
  crashKindOf,
  isTrackerBackend,
  TRACKER_CAPABILITIES,
  type TrackerBackend,
  type TrackerCapabilities,
  type TrackerCapability,
  type TrackerSupport,
} from '@kiln/core';
import { k, t } from '../i18n/t.ts';

export type TrackerCrashKind = 'crash_free' | 'crash_events' | 'none';

export type TrackerProjectApi = {
  id: string;
  slug: string;
  name: string;
  organization: string | null;
  platform: string | null;
};

export type TrackerProbeApi = {
  backend: TrackerBackend;
  version: string | null;
  capabilities: TrackerCapabilities;
  crashKind: TrackerCrashKind;
  projects: TrackerProjectApi[];
  truncated: boolean;
};

export type TrackerLinkApi = {
  appId: string;
  credentialId: string;
  credentialLabel: string | null;
  credentialAvailable: boolean;
  backend: TrackerBackend;
  organization: string | null;
  projectId: string;
  projectSlug: string;
  projectName: string;
  environment: string | null;
  capabilities: TrackerCapabilities;
  crashKind: TrackerCrashKind;
  trackerVersion: string | null;
  verifiedAt: number;
  createdAt: number;
  sync: {
    lastAttemptAt: number | null;
    lastSuccessAt: number | null;
    lastError: string | null;
    consecutiveFailures: number;
    lastSeriesDay: string | null;
    /** The events per day step of the sync (ADR 0079); absent from an older server. */
    dailyCounts?: {
      state: 'ok' | 'not_available' | 'failed' | null;
      lastReadAt: number | null;
      lastError: string | null;
    };
  };
};

export type TrackerStatusApi = {
  app: { id: string; name: string; platform: string };
  link: TrackerLinkApi | null;
  stored: {
    issues: number;
    bigIssues: number;
    releases: number;
    linkedReleases: number;
    seriesFirstDay: string | null;
    seriesLastDay: string | null;
    dailyCounts?: { issues: number; days: number; firstDay: string | null; lastDay: string | null };
  } | null;
  today: string;
};

export type SetTrackerBody = {
  credentialId: string;
  organization: string | null;
  projectId: string;
  environment: string | null;
};

// ---------------------------------------------------------------------------------------------
// What a backend will and will not show

/** The part of the page each capability feeds: a short word, the same as the plan's capability table. */
const feedKeys: Record<TrackerCapability, string> = {
  projects: k('error-tracker:feeds.projects'),
  releases: k('error-tracker:feeds.releases'),
  issues: k('error-tracker:feeds.issues'),
  issue_releases: k('error-tracker:feeds.issueReleases'),
  issue_users: k('error-tracker:feeds.issueUsers'),
  latest_event_frames: k('error-tracker:feeds.latestEventFrames'),
  daily_crash_events: k('error-tracker:feeds.dailyCrashEvents'),
  daily_by_release: k('error-tracker:feeds.dailyByRelease'),
  release_health: k('error-tracker:feeds.releaseHealth'),
  issue_daily_counts: k('error-tracker:feeds.issueDailyCounts'),
};

/** The capabilities a person is told about, in the order that matters: what the chart gets first, then the issues. */
export const CHECKLIST_ORDER: readonly TrackerCapability[] = [
  'release_health',
  'daily_crash_events',
  'daily_by_release',
  'issue_daily_counts',
  'issues',
  'issue_releases',
  'issue_users',
  'latest_event_frames',
  'releases',
];

export type ChecklistRow = {
  capability: TrackerCapability;
  support: TrackerSupport;
  /** "Crash-free users and sessions". */
  text: string;
};

/** One row per capability the page uses. `yes` and `partial` are "will show" (partial with its limit in `limit`); `no` is "will not show". */
export function checklist(c: TrackerCapabilities): ChecklistRow[] {
  return CHECKLIST_ORDER.map((capability) => ({
    capability,
    support: c[capability],
    text: t(feedKeys[capability]),
  }));
}

export const willShow = (rows: readonly ChecklistRow[]): ChecklistRow[] =>
  rows.filter((r) => r.support !== 'no');
export const willNotShow = (rows: readonly ChecklistRow[]): ChecklistRow[] =>
  rows.filter((r) => r.support === 'no');

const limitKeys: Partial<Record<TrackerCapability, string>> = {
  latest_event_frames: k('error-tracker:limit.latestEventFrames'),
  daily_crash_events: k('error-tracker:limit.dailyCrashEvents'),
  daily_by_release: k('error-tracker:limit.dailyByRelease'),
  issue_releases: k('error-tracker:limit.issueReleases'),
  issue_daily_counts: k('error-tracker:limit.issueDailyCounts'),
};
/** The limit of a `partial` capability, as a sentence; null for a plain `yes` or `no`. */
export const limitText = (r: Pick<ChecklistRow, 'capability' | 'support'>): string | null => {
  const key = limitKeys[r.capability];
  return r.support === 'partial' && key !== undefined ? t(key) : null;
};

const crashKeys: Record<TrackerCrashKind, string> = {
  crash_free: k('error-tracker:crash.free'),
  crash_events: k('error-tracker:crash.events'),
  none: k('error-tracker:crash.none'),
};
/** What the crash vital will be, in one sentence: a rate, a count (and that it is not a rate), or nothing. */
export const crashText = (kind: TrackerCrashKind): string => t(crashKeys[kind]);

export const crashKindFor = (c: TrackerCapabilities): TrackerCrashKind => crashKindOf(c);

const backendKeys: Record<TrackerBackend, string> = {
  sentry: k('error-tracker:backend.sentry'),
  glitchtip: k('error-tracker:backend.glitchtip'),
  bugsink: k('error-tracker:backend.bugsink'),
};
/** Brand names are not translated; an unknown backend stays as written. */
export const backendName = (b: string): string => (isTrackerBackend(b) ? t(backendKeys[b]) : b);

export const isCapabilities = (v: unknown): v is TrackerCapabilities =>
  typeof v === 'object' &&
  v !== null &&
  TRACKER_CAPABILITIES.every((c) => typeof (v as Record<string, unknown>)[c] === 'string');

// ---------------------------------------------------------------------------------------------
// The picker

export type ProjectOption = { value: string; label: string; project: TrackerProjectApi };

/** The projects of a probe grouped by organisation, as options: `<org> / <name>` (a backend without organisations lists the name). The value is `<org>\u0000<id>`. */
export function projectOptions(projects: readonly TrackerProjectApi[]): ProjectOption[] {
  return projects
    .map((p) => ({
      value: `${p.organization ?? ''}\u0000${p.id}`,
      label: p.organization ? `${p.organization} / ${p.name}` : p.name,
      project: p,
    }))
    .sort((a, b) => {
      const x = a.label.toLowerCase();
      const y = b.label.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
}

/** The project of an option value, or null. */
export const projectOfValue = (
  options: readonly ProjectOption[],
  value: string,
): TrackerProjectApi | null => options.find((o) => o.value === value)?.project ?? null;

/** The `error_tracker` credentials of a workspace, for the picker (a credential of another kind is not a tracker). */
export const trackerCredentials = <T extends { kind: string }>(
  list: readonly T[] | undefined,
): T[] => (list ?? []).filter((c) => c.kind === 'error_tracker');

// ---------------------------------------------------------------------------------------------
// The state of the connection of an app

export type ConnectionState = 'none' | 'syncing' | 'ok' | 'error' | 'credential_missing';

/** `none`: not connected. `credential_missing`: the credential was deleted. `error`: the last sync failed. `syncing`: linked, nothing read yet. `ok`. */
export function connectionState(
  link: Pick<TrackerLinkApi, 'credentialAvailable' | 'sync'> | null,
): ConnectionState {
  if (link === null) return 'none';
  if (!link.credentialAvailable) return 'credential_missing';
  if (link.sync.lastError !== null) return 'error';
  return link.sync.lastSuccessAt === null ? 'syncing' : 'ok';
}

const errorKeys: Record<string, string> = {
  tracker_auth: k('error-tracker:error.auth'),
  tracker_forbidden: k('error-tracker:error.forbidden'),
  tracker_not_found: k('error-tracker:error.notFound'),
  tracker_unreachable: k('error-tracker:error.unreachable'),
  tracker_url_blocked: k('error-tracker:error.urlBlocked'),
  tracker_url_invalid: k('error-tracker:error.urlInvalid'),
  tracker_not_recognised: k('error-tracker:error.notRecognised'),
  tracker_rate_limited: k('error-tracker:error.rateLimited'),
  tracker_unavailable: k('error-tracker:error.unavailable'),
  tracker_too_large: k('error-tracker:error.tooLarge'),
  tracker_redirect: k('error-tracker:error.redirect'),
};
/** The sentence of a sync error code; a code nobody knows reads as a plain failure, never raw. */
export const errorText = (code: string): string =>
  t(errorKeys[code] ?? k('error-tracker:error.other'));

// ---------------------------------------------------------------------------------------------
// A link out

/** The address of a tracker issue to open, or null: https, or http to a loopback address, nothing else (a tracker's text is untrusted). */
export function safeLink(href: string | null | undefined): string | null {
  if (!href) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch (_e) {
    return null;
  }
  if (u.protocol === 'https:') return u.toString();
  if (u.protocol === 'http:' && /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(u.hostname))
    return u.toString();
  return null;
}
