import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 77: the error tracker (docs/adr/0075-error-tracker.md, Lifecycle phase L3). Three tables, all ids, counts, dates and short names:
 * NEVER a stack trace, an event payload or a user (those are read from the tracker when shown and not stored).
 *
 * - `app_tracker_links`: which organisation, project and environment of the workspace's tracker an app record reads, the backend and what it can give (as a JSON
 *   of capability words), and the state of the sync (attempts, the last error as a CODE, the last day read). The token is not here: it is the credential.
 * - `tracker_issues`: the issues Kiln keeps per app record: the tracker's id and short id, the first and last release NAME, first and last seen, users (null when the
 *   backend does not report them), events, level, status, link. The title is untrusted text the tracker's SDK wrote: capped at 200 characters before it is stored.
 * - `tracker_releases`: the release names the tracker lists for the project and the store version each was linked to (null when none fits: ambiguous stays unmatched).
 *
 * The daily numbers go to `analytics_daily` as source `error_tracker`: no table of their own. Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const errorTrackerMigrations: Migration[] = [
  {
    id: 77,
    name: 'Error tracker: app links, issues and releases (ids and counts only)',
    statements: (dialect) => {
      const t = epoch(dialect);
      return [
        `CREATE TABLE IF NOT EXISTS app_tracker_links (
           app_id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           credential_id TEXT NOT NULL,
           backend TEXT NOT NULL,
           organization TEXT,
           project_id TEXT NOT NULL,
           project_slug TEXT NOT NULL,
           project_name TEXT NOT NULL,
           environment TEXT,
           capabilities TEXT NOT NULL,
           tracker_version TEXT,
           verified_at ${t} NOT NULL,
           linked_by TEXT NOT NULL,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL,
           last_attempt_at ${t},
           last_success_at ${t},
           last_error TEXT,
           consecutive_failures INTEGER NOT NULL DEFAULT 0,
           last_series_day TEXT,
           series_kind TEXT
         )`,
        'CREATE INDEX IF NOT EXISTS app_tracker_links_workspace_idx ON app_tracker_links (workspace_id)',
        `CREATE TABLE IF NOT EXISTS tracker_issues (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           platform TEXT NOT NULL,
           tracker_issue_id TEXT NOT NULL,
           short_id TEXT,
           title TEXT NOT NULL,
           first_release TEXT,
           last_release TEXT,
           first_seen ${t},
           last_seen ${t},
           users INTEGER,
           events INTEGER NOT NULL,
           level TEXT NOT NULL,
           status TEXT NOT NULL,
           permalink TEXT,
           updated_at ${t} NOT NULL
         )`,
        'CREATE UNIQUE INDEX IF NOT EXISTS tracker_issues_app_issue_idx ON tracker_issues (app_id, tracker_issue_id)',
        'CREATE INDEX IF NOT EXISTS tracker_issues_first_seen_idx ON tracker_issues (app_id, first_seen)',
        'CREATE INDEX IF NOT EXISTS tracker_issues_workspace_idx ON tracker_issues (workspace_id)',
        `CREATE TABLE IF NOT EXISTS tracker_releases (
           app_id TEXT NOT NULL,
           name TEXT NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           created_at ${t},
           released_at ${t},
           store_version TEXT,
           confidence TEXT,
           updated_at ${t} NOT NULL,
           PRIMARY KEY (app_id, name)
         )`,
        'CREATE INDEX IF NOT EXISTS tracker_releases_workspace_idx ON tracker_releases (workspace_id)',
      ];
    },
  },
];
