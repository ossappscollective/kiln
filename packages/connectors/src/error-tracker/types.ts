import type { TrackerBackend, TrackerCapabilities } from '@kiln/core';

/**
 * What every error tracker adapter gives (docs/adr/0075-error-tracker.md). One small interface; each backend implements the parts it has and says which in
 * `capabilities`. Everything returned is ids, counts, dates and short names: NO stack trace, event payload or user data leaves an adapter, except the one
 * in-app top frame (file, function, line) of the latest event of one issue, which L4 matches against changed files and which is never stored.
 * Text a tracker wrote (a title, a culprit) is untrusted: the module caps it before it is stored or shown.
 */

/** A project as the picker lists it. `organization` is null for a backend without organisations (Bugsink). `id` is the tracker's own id. */
export type TrackerProject = {
  id: string;
  slug: string;
  name: string;
  organization: string | null;
  platform: string | null;
};

/** Where an app reads from: the organisation (null for Bugsink), the project and an optional environment. */
export type TrackerProjectRef = {
  organization: string | null;
  projectId: string;
  projectSlug: string;
  environment?: string | null | undefined;
};

export type TrackerRelease = {
  /** The release name as the tracker writes it (`com.acme.notes@ios@2.8.0+412`). */
  name: string;
  /** Epoch milliseconds, or null. */
  createdAt: number | null;
  releasedAt: number | null;
};

export type TrackerIssue = {
  id: string;
  shortId: string | null;
  title: string;
  culprit: string;
  level: string;
  status: string;
  /** Events over the life of the issue. */
  events: number;
  /** Users, or null when the backend does not give a reliable number. */
  users: number | null;
  firstSeen: number | null;
  lastSeen: number | null;
  firstRelease: string | null;
  lastRelease: string | null;
  permalink: string | null;
};

/** How the module asks for issues. The adapter maps these to the backend's own sort and query words. */
export type IssueQuery = {
  /** `volume`: the most events first. `new`: first seen, newest first. `recent`: last seen, newest first. */
  sort: 'volume' | 'new' | 'recent';
  /** Only issues seen in this release (the tracker's own `release:` query). */
  release?: string | undefined;
  /** Only issues last seen at or after this moment (epoch ms): the incremental read. */
  since?: number | undefined;
  /** One page's size, at most 100. */
  pageSize?: number | undefined;
  /** At most this many pages (default 4). */
  maxPages?: number | undefined;
};

export type IssuePage = { issues: TrackerIssue[]; truncated: boolean };

/** The top in-app frame of an event, as far as the tracker symbolicated it. Never stored. */
export type TopFrame = { file: string; function: string | null; line: number | null };

export type TrackerLatestEvent = {
  eventId: string | null;
  at: number | null;
  release: string | null;
  /** `false` for an event the SDK marked as unhandled (a crash), `null` when the event does not say. */
  handled: boolean | null;
  /** The top in-app frame that has a file name, or null (no frames, none in-app, or not symbolicated). */
  topFrame: TopFrame | null;
  frameCount: number;
};

/** One day of a series. `release` is the tracker's release name when the point is split by release, else null (the total). */
export type DailyPoint = {
  day: string;
  metric: 'crash_free_users' | 'crash_free_sessions' | 'crash_events';
  value: number;
  release: string | null;
};

export type DailySeries = {
  /** `crash_free`: rates (0 to 1) from release health. `crash_events`: counts per day. `none`: the backend cannot give a series. */
  kind: 'crash_free' | 'crash_events' | 'none';
  points: DailyPoint[];
  /** The first and last day the points are complete for; days outside were not read or are left out. Null when nothing was read. */
  covered: { from: string; to: string } | null;
  /** Fixed notes about how the numbers were made: `events_counted` (counted from the events list under a cap), `all_events` (not only crashes), `cut` (the read stopped at its cap). */
  notes: string[];
};

/** One issue and the days its counts are wanted for (UTC days, inclusive). */
export type IssueCountRequest = { issueId: string; from: string; to: string };

/** The events of one issue per day. Only days the backend gave or that were counted exactly are listed: a day not listed is NOT zero, it was not read. */
export type IssueDailyCounts = {
  issueId: string;
  counts: Array<{ day: string; count: number }>;
};

export type IssueDailyResult = {
  /** `not_available`: the backend (or this version of it) cannot give an issue's events per day; nothing is invented from it. */
  state: 'ok' | 'not_available';
  issues: IssueDailyCounts[];
  /** Fixed notes: `events_counted` (counted from an events list, not given as a statistic), `cut` (the read stopped at its cap, the oldest days are left out). */
  notes: string[];
};

export type SeriesQuery = {
  /** UTC days, inclusive. */
  from: string;
  to: string;
};

export type ProbeResult = {
  backend: TrackerBackend;
  /** The version the tracker reports, when it says. */
  version: string | null;
  capabilities: TrackerCapabilities;
};

export type TrackerAdapter = {
  readonly backend: TrackerBackend;
  /** What this backend can give (static knowledge of the backend; `probe` reports it for a connection). */
  readonly capabilities: TrackerCapabilities;
  /** Whether the token works and which backend and version answer. Throws a `TrackerError`. */
  probe(): Promise<ProbeResult>;
  listProjects(): Promise<TrackerProject[]>;
  listEnvironments(ref: TrackerProjectRef): Promise<string[]>;
  listReleases(
    ref: TrackerProjectRef,
    options?: { maxPages?: number | undefined },
  ): Promise<TrackerRelease[]>;
  listIssues(ref: TrackerProjectRef, query: IssueQuery): Promise<IssuePage>;
  getIssue(ref: TrackerProjectRef, issueId: string): Promise<TrackerIssue>;
  /** The latest event of an issue with its top in-app frame, or null when the backend gives none. */
  latestEvent(ref: TrackerProjectRef, issueId: string): Promise<TrackerLatestEvent | null>;
  dailyCrashSeries(ref: TrackerProjectRef, query: SeriesQuery): Promise<DailySeries>;
  /**
   * The events per day of some issues (docs/adr/0079-tracker-daily-counts.md). Sentry: one `events-stats` call per issue (UNVERIFIED). GlitchTip: counted from the
   * events list of the project, ONE read for all the issues asked (and shared with the crash series when it covers the same days). Bugsink: counted from the events
   * list of each issue (UNVERIFIED). A backend that cannot says `not_available` and invents nothing.
   */
  issueDailyCounts(
    ref: TrackerProjectRef,
    requests: readonly IssueCountRequest[],
  ): Promise<IssueDailyResult>;
};
