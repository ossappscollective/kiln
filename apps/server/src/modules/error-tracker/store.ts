import { randomUUID } from 'node:crypto';
import {
  isTrackerBackend,
  TRACKER_CAPABILITIES,
  TRACKER_TEXT_MAX,
  type TrackerBackend,
  type TrackerCapabilities,
  type TrackerSupport,
  trackerText,
} from '@kiln/core';
import { mapOrNull, type Param, type Row, type Sql } from '@kiln/db';

/**
 * Storage of the error tracker (docs/adr/0075-error-tracker.md, migration 77): the link of an app to a project of the workspace's tracker, the issues and the release
 * names Kiln keeps. Ids, counts, dates and short names only: NEVER a stack trace, an event payload or a user. A title is untrusted text, capped at 200 characters here,
 * before it is stored, whatever the caller did. The token is not here: it is the credential.
 */

export type TrackerLink = {
  appId: string;
  credentialId: string;
  /** The credential's name, or null when it was deleted. */
  credentialLabel: string | null;
  /** The credential still exists and is an error tracker credential. */
  credentialAvailable: boolean;
  backend: TrackerBackend;
  organization: string | null;
  projectId: string;
  projectSlug: string;
  projectName: string;
  environment: string | null;
  capabilities: TrackerCapabilities;
  trackerVersion: string | null;
  verifiedAt: number;
  linkedBy: string;
  createdAt: number;
  updatedAt: number;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
  /** The newest day the daily series was read for. */
  lastSeriesDay: string | null;
  seriesKind: 'crash_free' | 'crash_events' | 'none' | null;
  /** The events per day step of the sync (docs/adr/0079-tracker-daily-counts.md). `state` is null before the first read. */
  dailyCounts: {
    state: 'ok' | 'not_available' | 'failed' | null;
    at: number | null;
    error: string | null;
  };
};

const SELECT = `SELECT l.*, c.label AS credential_label, c.kind AS credential_kind
                  FROM app_tracker_links l
                  LEFT JOIN credentials c ON c.id = l.credential_id AND c.workspace_id = l.workspace_id`;

export const capabilitiesFrom = (text: string): TrackerCapabilities => {
  let parsed: Record<string, unknown> = {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
  } catch {
    // An unreadable record says nothing is known.
  }
  const out = {} as Record<(typeof TRACKER_CAPABILITIES)[number], TrackerSupport>;
  for (const c of TRACKER_CAPABILITIES) {
    const v = parsed[c];
    out[c] = v === 'yes' || v === 'partial' ? v : 'no';
  }
  return out;
};

const toLink = (r: Row): TrackerLink => {
  const kind = String(r.series_kind ?? '');
  return {
    appId: String(r.app_id),
    credentialId: String(r.credential_id),
    credentialLabel: mapOrNull(r.credential_label, String),
    credentialAvailable: mapOrNull(r.credential_kind, String) === 'error_tracker',
    backend: isTrackerBackend(String(r.backend)) ? (String(r.backend) as TrackerBackend) : 'sentry',
    organization: mapOrNull(r.organization, String),
    projectId: String(r.project_id),
    projectSlug: String(r.project_slug),
    projectName: String(r.project_name),
    environment: mapOrNull(r.environment, String),
    capabilities: capabilitiesFrom(String(r.capabilities)),
    trackerVersion: mapOrNull(r.tracker_version, String),
    verifiedAt: Number(r.verified_at),
    linkedBy: String(r.linked_by),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAttemptAt: mapOrNull(r.last_attempt_at, Number),
    lastSuccessAt: mapOrNull(r.last_success_at, Number),
    lastError: mapOrNull(r.last_error, String),
    consecutiveFailures: Number(r.consecutive_failures ?? 0),
    lastSeriesDay: mapOrNull(r.last_series_day, String),
    seriesKind: kind === 'crash_free' || kind === 'crash_events' || kind === 'none' ? kind : null,
    dailyCounts: {
      state:
        r.daily_counts_state === 'ok' ||
        r.daily_counts_state === 'not_available' ||
        r.daily_counts_state === 'failed'
          ? r.daily_counts_state
          : null,
      at: mapOrNull(r.daily_counts_at, Number),
      error: mapOrNull(r.daily_counts_error, String),
    },
  };
};

export async function getLink(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<TrackerLink | null> {
  const [row] = await sql.query(`${SELECT} WHERE l.app_id = ? AND l.workspace_id = ?`, [
    appId,
    workspaceId,
  ]);
  return row ? toLink(row) : null;
}

/** Every link of the workspace, for a feature that walks the apps. Database only. */
export async function listLinks(sql: Sql, workspaceId: string): Promise<TrackerLink[]> {
  const rows = await sql.query(
    `${SELECT} WHERE l.workspace_id = ? ORDER BY l.created_at, l.app_id`,
    [workspaceId],
  );
  return rows.map(toLink);
}

export type LinkInput = {
  workspaceId: string;
  appId: string;
  credentialId: string;
  backend: TrackerBackend;
  organization: string | null;
  projectId: string;
  projectSlug: string;
  projectName: string;
  environment: string | null;
  capabilities: TrackerCapabilities;
  trackerVersion: string | null;
  seriesKind: 'crash_free' | 'crash_events' | 'none';
  actorId: string;
  at: number;
};

export async function saveLink(sql: Sql, i: LinkInput): Promise<void> {
  await sql.execute(
    `INSERT INTO app_tracker_links
       (app_id, workspace_id, credential_id, backend, organization, project_id, project_slug, project_name, environment, capabilities, tracker_version,
        verified_at, linked_by, created_at, updated_at, series_kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (app_id) DO UPDATE SET
       credential_id = excluded.credential_id, backend = excluded.backend, organization = excluded.organization, project_id = excluded.project_id,
       project_slug = excluded.project_slug, project_name = excluded.project_name, environment = excluded.environment, capabilities = excluded.capabilities,
       tracker_version = excluded.tracker_version, verified_at = excluded.verified_at, linked_by = excluded.linked_by, updated_at = excluded.updated_at,
       series_kind = excluded.series_kind`,
    [
      i.appId,
      i.workspaceId,
      i.credentialId,
      i.backend,
      i.organization,
      i.projectId,
      i.projectSlug,
      i.projectName,
      i.environment,
      JSON.stringify(i.capabilities),
      i.trackerVersion,
      i.at,
      i.actorId,
      i.at,
      i.at,
      i.seriesKind,
    ],
  );
}

/** Everything the tracker gave for an app record: the issues, their events per day, the release names, the daily numbers (source `error_tracker`) and the name on a release link. */
export async function clearTrackerData(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<void> {
  for (const table of ['tracker_issues', 'tracker_issue_days', 'tracker_releases']) {
    await sql.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
      appId,
      workspaceId,
    ]);
  }
  await sql.execute(
    "DELETE FROM analytics_daily WHERE app_id = ? AND workspace_id = ? AND source = 'error_tracker'",
    [appId, workspaceId],
  );
  await sql.execute(
    'UPDATE release_links SET tracker_release = NULL WHERE app_id = ? AND workspace_id = ?',
    [appId, workspaceId],
  );
}

export async function deleteLink(sql: Sql, workspaceId: string, appId: string): Promise<void> {
  await sql.execute('DELETE FROM app_tracker_links WHERE app_id = ? AND workspace_id = ?', [
    appId,
    workspaceId,
  ]);
  await clearTrackerData(sql, workspaceId, appId);
}

export async function recordAttempt(
  sql: Sql,
  workspaceId: string,
  appId: string,
  at: number,
): Promise<void> {
  await sql.execute(
    'UPDATE app_tracker_links SET last_attempt_at = ? WHERE app_id = ? AND workspace_id = ?',
    [at, appId, workspaceId],
  );
}

export async function recordSuccess(
  sql: Sql,
  workspaceId: string,
  appId: string,
  input: {
    at: number;
    lastSeriesDay: string | null;
    capabilities: TrackerCapabilities;
    trackerVersion: string | null;
    seriesKind: string;
    projectName: string;
  },
): Promise<void> {
  await sql.execute(
    `UPDATE app_tracker_links SET last_attempt_at = ?, last_success_at = ?, last_error = NULL, consecutive_failures = 0,
            last_series_day = COALESCE(?, last_series_day), capabilities = ?, tracker_version = COALESCE(?, tracker_version), series_kind = ?, project_name = ?
      WHERE app_id = ? AND workspace_id = ?`,
    [
      input.at,
      input.at,
      input.lastSeriesDay,
      JSON.stringify(input.capabilities),
      input.trackerVersion,
      input.seriesKind,
      input.projectName,
      appId,
      workspaceId,
    ],
  );
}

export async function recordFailure(
  sql: Sql,
  workspaceId: string,
  appId: string,
  at: number,
  code: string,
): Promise<void> {
  await sql.execute(
    `UPDATE app_tracker_links SET last_attempt_at = ?, last_error = ?, consecutive_failures = consecutive_failures + 1
      WHERE app_id = ? AND workspace_id = ?`,
    [at, code.slice(0, 60), appId, workspaceId],
  );
}

// ---------------------------------------------------------------------------------------------
// Issues

export type StoredIssue = {
  trackerIssueId: string;
  shortId: string | null;
  /** UNTRUSTED TEXT, capped at 200 characters. */
  title: string;
  firstRelease: string | null;
  lastRelease: string | null;
  firstSeen: number | null;
  lastSeen: number | null;
  users: number | null;
  events: number;
  level: string;
  status: string;
  permalink: string | null;
  updatedAt: number;
};

const COLUMNS = `tracker_issue_id, short_id, title, first_release, last_release, first_seen, last_seen, users, events, level, status, permalink, updated_at`;

const toIssue = (r: Row): StoredIssue => ({
  trackerIssueId: String(r.tracker_issue_id),
  shortId: mapOrNull(r.short_id, String),
  title: String(r.title),
  firstRelease: mapOrNull(r.first_release, String),
  lastRelease: mapOrNull(r.last_release, String),
  firstSeen: mapOrNull(r.first_seen, Number),
  lastSeen: mapOrNull(r.last_seen, Number),
  users: mapOrNull(r.users, Number),
  events: Number(r.events),
  level: String(r.level),
  status: String(r.status),
  permalink: mapOrNull(r.permalink, String),
  updatedAt: Number(r.updated_at),
});

export type IssueWrite = Omit<StoredIssue, 'updatedAt' | 'title'> & { title: string };

/** A link that is an address a person can follow: https only (a tracker's text is untrusted, and `javascript:` is text). */
export const safePermalink = (v: string | null): string | null => {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString().slice(0, 500) : null;
  } catch {
    return null;
  }
};

/** The most issues kept per app record: far above what a sync reads, so it is a guard and not a limit anyone meets. */
export const MAX_ISSUES_PER_APP = 5000;

/** Writes issues by (app, tracker id): an issue read again is replaced, and one the tracker did not send this time is left as it was. */
export async function upsertIssues(
  sql: Sql,
  input: { workspaceId: string; appId: string; platform: string; at: number },
  issues: readonly IssueWrite[],
): Promise<number> {
  let written = 0;
  for (const i of issues) {
    const params: Param[] = [
      randomUUID(),
      input.workspaceId,
      input.appId,
      input.platform,
      i.trackerIssueId.slice(0, 100),
      i.shortId ? i.shortId.slice(0, 60) : null,
      trackerText(i.title, TRACKER_TEXT_MAX),
      i.firstRelease ? i.firstRelease.slice(0, 200) : null,
      i.lastRelease ? i.lastRelease.slice(0, 200) : null,
      i.firstSeen,
      i.lastSeen,
      i.users,
      Math.max(0, Math.trunc(i.events)),
      i.level.slice(0, 20),
      i.status.slice(0, 20),
      safePermalink(i.permalink),
      input.at,
    ];
    written += await sql.execute(
      `INSERT INTO tracker_issues
         (id, workspace_id, app_id, platform, tracker_issue_id, short_id, title, first_release, last_release, first_seen, last_seen, users, events, level, status,
          permalink, updated_at)
       VALUES (${params.map(() => '?').join(', ')})
       ON CONFLICT (app_id, tracker_issue_id) DO UPDATE SET
         short_id = excluded.short_id, title = excluded.title,
         first_release = COALESCE(excluded.first_release, tracker_issues.first_release), last_release = COALESCE(excluded.last_release, tracker_issues.last_release),
         first_seen = COALESCE(excluded.first_seen, tracker_issues.first_seen), last_seen = excluded.last_seen, users = excluded.users, events = excluded.events,
         level = excluded.level, status = excluded.status, permalink = COALESCE(excluded.permalink, tracker_issues.permalink), updated_at = excluded.updated_at`,
      params,
    );
  }
  return written;
}

export async function countIssues(sql: Sql, workspaceId: string, appId: string): Promise<number> {
  const [row] = await sql.query(
    'SELECT COUNT(*) AS n FROM tracker_issues WHERE workspace_id = ? AND app_id = ?',
    [workspaceId, appId],
  );
  return Number(row?.n ?? 0);
}

export type IssueFilter = {
  /** `volume`: most events first. `new`: first seen, newest first. `recent`: last seen, newest first. */
  sort: 'volume' | 'new' | 'recent';
  /** Only issues first seen in one of these tracker release names. */
  firstReleases?: readonly string[] | undefined;
  /** Only issues first seen at or after this moment (epoch ms). */
  firstSeenFrom?: number | undefined;
  firstSeenTo?: number | undefined;
  limit: number;
};

const ORDER = {
  volume: 'events DESC, tracker_issue_id',
  new: 'first_seen DESC, tracker_issue_id',
  recent: 'last_seen DESC, tracker_issue_id',
} as const;

export async function listIssues(
  sql: Sql,
  workspaceId: string,
  appId: string,
  f: IssueFilter,
): Promise<StoredIssue[]> {
  const where = ['workspace_id = ?', 'app_id = ?'];
  const params: Param[] = [workspaceId, appId];
  if (f.firstReleases !== undefined) {
    if (f.firstReleases.length === 0) return [];
    where.push(`first_release IN (${f.firstReleases.map(() => '?').join(', ')})`);
    params.push(...f.firstReleases);
  }
  if (f.firstSeenFrom !== undefined) {
    where.push('first_seen >= ?');
    params.push(f.firstSeenFrom);
  }
  if (f.firstSeenTo !== undefined) {
    where.push('first_seen < ?');
    params.push(f.firstSeenTo);
  }
  const rows = await sql.query(
    `SELECT ${COLUMNS} FROM tracker_issues WHERE ${where.join(' AND ')} ORDER BY ${ORDER[f.sort]} LIMIT ${Math.min(Math.max(Math.trunc(f.limit), 1), 200)}`,
    params,
  );
  return rows.map(toIssue);
}

export async function getIssue(
  sql: Sql,
  workspaceId: string,
  appId: string,
  trackerIssueId: string,
): Promise<StoredIssue | null> {
  const [row] = await sql.query(
    `SELECT ${COLUMNS} FROM tracker_issues WHERE workspace_id = ? AND app_id = ? AND tracker_issue_id = ?`,
    [workspaceId, appId, trackerIssueId],
  );
  return row ? toIssue(row) : null;
}

// ---------------------------------------------------------------------------------------------
// Releases

export type StoredTrackerRelease = {
  name: string;
  createdAt: number | null;
  releasedAt: number | null;
  storeVersion: string | null;
  confidence: 'high' | 'medium' | 'low' | null;
};

export async function replaceReleases(
  sql: Sql,
  input: { workspaceId: string; appId: string; at: number },
  releases: readonly StoredTrackerRelease[],
): Promise<void> {
  // The tracker's list is the truth for which names exist; a name that is gone is dropped.
  await sql.execute('DELETE FROM tracker_releases WHERE app_id = ? AND workspace_id = ?', [
    input.appId,
    input.workspaceId,
  ]);
  for (const r of releases) {
    await sql.execute(
      `INSERT INTO tracker_releases (app_id, name, workspace_id, created_at, released_at, store_version, confidence, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.appId,
        r.name.slice(0, 200),
        input.workspaceId,
        r.createdAt,
        r.releasedAt,
        r.storeVersion,
        r.confidence,
        input.at,
      ],
    );
  }
}

export async function listReleases(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<StoredTrackerRelease[]> {
  const rows = await sql.query(
    'SELECT name, created_at, released_at, store_version, confidence FROM tracker_releases WHERE workspace_id = ? AND app_id = ? ORDER BY COALESCE(released_at, created_at, 0) DESC, name',
    [workspaceId, appId],
  );
  return rows.map((r) => {
    const confidence = String(r.confidence ?? '');
    return {
      name: String(r.name),
      createdAt: mapOrNull(r.created_at, Number),
      releasedAt: mapOrNull(r.released_at, Number),
      storeVersion: mapOrNull(r.store_version, String),
      confidence:
        confidence === 'high' || confidence === 'medium' || confidence === 'low'
          ? confidence
          : null,
    };
  });
}

/** Fills the tracker release name on the existing links of the app (never creates a row, never overwrites a name that is there): `release_links` is written by a person. */
export async function fillLinkNames(
  sql: Sql,
  input: { workspaceId: string; appId: string; platform: string },
  matches: ReadonlyArray<{ version: string; name: string }>,
): Promise<number> {
  let n = 0;
  for (const m of matches) {
    n += await sql.execute(
      `UPDATE release_links SET tracker_release = ?
        WHERE workspace_id = ? AND app_id = ? AND platform = ? AND version = ? AND tracker_release IS NULL`,
      [m.name.slice(0, 200), input.workspaceId, input.appId, input.platform, m.version],
    );
  }
  return n;
}

/** The tracker names already on release links (a person's link, or an earlier run): they win, the resolver leaves those versions and names alone. */
export async function linkedNames(sql: Sql, workspaceId: string, appId: string, platform: string) {
  const rows = await sql.query(
    'SELECT version, tracker_release FROM release_links WHERE workspace_id = ? AND app_id = ? AND platform = ? AND tracker_release IS NOT NULL',
    [workspaceId, appId, platform],
  );
  return rows.map((r) => ({ version: String(r.version), name: String(r.tracker_release) }));
}

// ---------------------------------------------------------------------------------------------
// Events per day of an issue (migration 80, docs/adr/0079-tracker-daily-counts.md)

/**
 * The issues whose daily counts a sync reads: first seen since `firstSeenFrom`, the biggest first. These are the issues the suspect finder can look at (new in a
 * release, or first seen around a move), bounded.
 */
export async function listCountIssues(
  sql: Sql,
  workspaceId: string,
  appId: string,
  input: { firstSeenFrom: number; limit: number },
): Promise<Array<{ trackerIssueId: string; events: number }>> {
  const rows = await sql.query(
    `SELECT tracker_issue_id, events FROM tracker_issues
      WHERE workspace_id = ? AND app_id = ? AND first_seen IS NOT NULL AND first_seen >= ?
      ORDER BY events DESC, tracker_issue_id LIMIT ${Math.min(Math.max(Math.trunc(input.limit), 1), 200)}`,
    [workspaceId, appId, input.firstSeenFrom],
  );
  return rows.map((r) => ({
    trackerIssueId: String(r.tracker_issue_id),
    events: Number(r.events),
  }));
}

/** The newest day stored for each of these issues (an issue with no row is absent): where a sync's window starts. */
export async function newestCountDays(
  sql: Sql,
  workspaceId: string,
  appId: string,
  issueIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (issueIds.length === 0) return out;
  const rows = await sql.query(
    `SELECT tracker_issue_id, MAX(day) AS day FROM tracker_issue_days
      WHERE workspace_id = ? AND app_id = ? AND tracker_issue_id IN (${issueIds.map(() => '?').join(', ')})
      GROUP BY tracker_issue_id`,
    [workspaceId, appId, ...issueIds],
  );
  for (const r of rows) out.set(String(r.tracker_issue_id), String(r.day));
  return out;
}

export type IssueDayWrite = { trackerIssueId: string; day: string; events: number };

/**
 * Writes the days a sync read. A day written again takes the new count and the new fetch date; a day the sync did not ask for is not touched, so a settled day keeps
 * the date it was fetched. Whole numbers only: a count is never negative.
 */
export async function upsertIssueDays(
  sql: Sql,
  input: { workspaceId: string; appId: string; at: number },
  rows: readonly IssueDayWrite[],
): Promise<number> {
  let written = 0;
  for (const r of rows) {
    written += await sql.execute(
      `INSERT INTO tracker_issue_days (app_id, tracker_issue_id, day, workspace_id, events, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, tracker_issue_id, day) DO UPDATE SET events = excluded.events, fetched_at = excluded.fetched_at`,
      [
        input.appId,
        r.trackerIssueId.slice(0, 100),
        r.day,
        input.workspaceId,
        Math.max(0, Math.trunc(r.events)),
        input.at,
      ],
    );
  }
  return written;
}

/** The stored events per day of these issues from `from` to `to`: issue to day to count. A day that is not in a map was not read. */
export async function readIssueDays(
  sql: Sql,
  workspaceId: string,
  appId: string,
  issueIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (issueIds.length === 0) return out;
  const rows = await sql.query(
    `SELECT tracker_issue_id, day, events FROM tracker_issue_days
      WHERE workspace_id = ? AND app_id = ? AND day >= ? AND day <= ? AND tracker_issue_id IN (${issueIds.map(() => '?').join(', ')})
      ORDER BY day`,
    [workspaceId, appId, from, to, ...issueIds],
  );
  for (const r of rows) {
    const id = String(r.tracker_issue_id);
    const days = out.get(id) ?? new Map<string, number>();
    days.set(String(r.day), Number(r.events));
    out.set(id, days);
  }
  return out;
}

export type DayIssue = { issueId: string; shortId: string | null; title: string; events: number };

/**
 * The biggest issues of each day of a range, from the stored events per day (`tracker_issue_days`: the biggest 20 issues first seen in the
 * last 90 days). Days with nothing stored are not in the list; an issue the sync did not count is not in it either, so the list says what
 * is KNOWN about the day, never that nothing else happened. `title` is UNTRUSTED TEXT, cut to `TITLE_MAX`.
 */
export async function readTopIssuesPerDay(
  sql: Sql,
  workspaceId: string,
  appId: string,
  from: string,
  to: string,
  perDay: number,
): Promise<{ day: string; issues: DayIssue[] }[]> {
  const rows = await sql.query(
    `SELECT d.day, d.tracker_issue_id, i.short_id, i.title, d.events
       FROM tracker_issue_days d
       JOIN tracker_issues i ON i.workspace_id = d.workspace_id AND i.app_id = d.app_id AND i.tracker_issue_id = d.tracker_issue_id
      WHERE d.workspace_id = ? AND d.app_id = ? AND d.day >= ? AND d.day <= ? AND d.events > 0
      ORDER BY d.day, d.events DESC, d.tracker_issue_id`,
    [workspaceId, appId, from, to],
  );
  const out: { day: string; issues: DayIssue[] }[] = [];
  for (const r of rows) {
    const day = String(r.day);
    let last = out[out.length - 1];
    if (last === undefined || last.day !== day) {
      last = { day, issues: [] };
      out.push(last);
    }
    if (last.issues.length >= perDay) continue;
    last.issues.push({
      issueId: String(r.tracker_issue_id),
      shortId: r.short_id === null || r.short_id === undefined ? null : String(r.short_id),
      title: String(r.title ?? '').slice(0, TITLE_MAX),
      events: Number(r.events),
    });
  }
  return out;
}

const TITLE_MAX = 120;

export type CountStats = {
  issues: number;
  days: number;
  firstDay: string | null;
  lastDay: string | null;
};

export async function countStats(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<CountStats> {
  const [row] = await sql.query(
    `SELECT COUNT(DISTINCT tracker_issue_id) AS issues, COUNT(*) AS days, MIN(day) AS first_day, MAX(day) AS last_day
       FROM tracker_issue_days WHERE workspace_id = ? AND app_id = ?`,
    [workspaceId, appId],
  );
  return {
    issues: Number(row?.issues ?? 0),
    days: Number(row?.days ?? 0),
    firstDay: mapOrNull(row?.first_day, String),
    lastDay: mapOrNull(row?.last_day, String),
  };
}

/** The state of the events per day step of the sync: a read that worked, one the backend cannot give, or a failure as a CODE. The rest of the sync is not affected. */
export async function recordDailyCounts(
  sql: Sql,
  workspaceId: string,
  appId: string,
  input: { state: 'ok' | 'not_available' | 'failed'; at: number; error: string | null },
): Promise<void> {
  // A failure keeps the moment of the last good read.
  if (input.state === 'failed') {
    await sql.execute(
      'UPDATE app_tracker_links SET daily_counts_state = ?, daily_counts_error = ? WHERE app_id = ? AND workspace_id = ?',
      [input.state, (input.error ?? 'tracker_unavailable').slice(0, 60), appId, workspaceId],
    );
    return;
  }
  await sql.execute(
    'UPDATE app_tracker_links SET daily_counts_state = ?, daily_counts_at = ?, daily_counts_error = NULL WHERE app_id = ? AND workspace_id = ?',
    [input.state, input.at, appId, workspaceId],
  );
}
