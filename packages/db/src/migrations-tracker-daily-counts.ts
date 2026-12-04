import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 80: the events per day of a tracker issue (docs/adr/0079-tracker-daily-counts.md, Lifecycle phase L4). One table, only ids, days and numbers:
 *
 * - `tracker_issue_days`: for one issue of one app record, the number of events of one UTC day, and the moment that count was fetched (`fetched_at`). A day is
 *   final once it is behind the trailing window of the sync; only that window is read again, so an old row keeps its fetch date. A day with no row was not read
 *   (it is NOT zero); a day the tracker was read for and had no event is a row with a count of 0. No title, no stack trace, no event, no user.
 * - `app_tracker_links` gets the state of that step of the sync: `daily_counts_state` (`ok`, `not_available`, `failed`), the moment of the last good read and the
 *   code of the last failure, so a failure of this step is recorded without failing the rest of the sync.
 *
 * Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const trackerDailyCountsMigrations: Migration[] = [
  {
    id: 80,
    name: 'Error tracker: events per day of an issue, and the state of that step of the sync',
    statements: (dialect) => {
      const t = epoch(dialect);
      return [
        `CREATE TABLE IF NOT EXISTS tracker_issue_days (
           app_id TEXT NOT NULL,
           tracker_issue_id TEXT NOT NULL,
           day TEXT NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           events INTEGER NOT NULL,
           fetched_at ${t} NOT NULL,
           PRIMARY KEY (app_id, tracker_issue_id, day)
         )`,
        'CREATE INDEX IF NOT EXISTS tracker_issue_days_workspace_idx ON tracker_issue_days (workspace_id)',
        'ALTER TABLE app_tracker_links ADD COLUMN daily_counts_state TEXT',
        `ALTER TABLE app_tracker_links ADD COLUMN daily_counts_at ${t}`,
        'ALTER TABLE app_tracker_links ADD COLUMN daily_counts_error TEXT',
      ];
    },
  },
];
