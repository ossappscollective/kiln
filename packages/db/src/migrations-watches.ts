import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 78: watches (docs/adr/0077-watches.md, Lifecycle phase L5). A watch follows what changed for an app: a week, two weeks and four weeks after the
 * change reached the store, Kiln reads the vitals before against after and stores the verdicts. Four tables. They hold ids, days, numbers, verdicts and
 * titles of Kiln-owned things: NEVER a commit message, a diff or review text.
 *
 * - `watches`: one per group of changes that reached the store on the same day (`live_day`; NULL while a change waits for a release). `next_days` and
 *   `next_ready_day` are the next checkpoint and the first day it can be read (the store's lag included): "waiting for data until <day>". `dismissed_at` stops
 *   the following; the row stays so the same subject is never recorded again.
 * - `watch_subjects`: what changed, by an OPEN reference: the event kind as text, the stable event key, the day, a display title and an optional source id.
 *   No foreign key to a release or a listing table: a new kind of event (a website commit, a post) is a new `kind` value and needs no migration. One watch per
 *   subject (`app_id`, `subject_key` is unique).
 * - `watch_checkpoints`: one row per checkpoint read (7, 14 or 28), with the overall verdict and the changes that overlapped the windows (a JSON of ids, days and titles).
 * - `watch_checkpoint_metrics`: the verdict of each vital at a checkpoint with its numbers. Numbers follow the convention of the analytics store (integers): means and
 *   rates times 1,000,000,000 (`*_nano`), a relative change and a confidence times 10,000 (`*_bp`). NULL is no number, never zero.
 *
 * The switch is the workspace setting `watches.enabled` (on by default), not a column. Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const watchMigrations: Migration[] = [
  {
    id: 78,
    name: 'Watches: follow-ups of changes, their subjects, checkpoints and per-vital verdicts',
    statements: (dialect) => {
      const t = epoch(dialect);
      const big = dialect === 'postgres' ? 'BIGINT' : 'INTEGER';
      return [
        `CREATE TABLE IF NOT EXISTS watches (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           platform TEXT NOT NULL,
           live_day TEXT,
           next_days INTEGER,
           next_ready_day TEXT,
           lag_days INTEGER NOT NULL DEFAULT 0,
           dismissed_at ${t},
           dismissed_by TEXT,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL
         )`,
        'CREATE INDEX IF NOT EXISTS watches_app_idx ON watches (app_id, live_day)',
        'CREATE INDEX IF NOT EXISTS watches_workspace_idx ON watches (workspace_id)',
        `CREATE TABLE IF NOT EXISTS watch_subjects (
           watch_id TEXT NOT NULL REFERENCES watches(id),
           subject_key TEXT NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           kind TEXT NOT NULL,
           day TEXT NOT NULL,
           title TEXT,
           label_code TEXT,
           label_params TEXT,
           version TEXT,
           source_id TEXT,
           waits_for_release INTEGER NOT NULL DEFAULT 0,
           created_at ${t} NOT NULL,
           PRIMARY KEY (watch_id, subject_key)
         )`,
        'CREATE UNIQUE INDEX IF NOT EXISTS watch_subjects_app_key_idx ON watch_subjects (app_id, subject_key)',
        'CREATE INDEX IF NOT EXISTS watch_subjects_workspace_idx ON watch_subjects (workspace_id)',
        `CREATE TABLE IF NOT EXISTS watch_checkpoints (
           watch_id TEXT NOT NULL REFERENCES watches(id),
           days INTEGER NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           window_days INTEGER NOT NULL,
           early INTEGER NOT NULL DEFAULT 0,
           overall TEXT NOT NULL,
           mixed INTEGER NOT NULL DEFAULT 0,
           overlap_count INTEGER NOT NULL DEFAULT 0,
           overlaps TEXT,
           lag_days INTEGER NOT NULL DEFAULT 0,
           read_day TEXT NOT NULL,
           read_at ${t} NOT NULL,
           PRIMARY KEY (watch_id, days)
         )`,
        'CREATE INDEX IF NOT EXISTS watch_checkpoints_app_idx ON watch_checkpoints (app_id, read_day)',
        'CREATE INDEX IF NOT EXISTS watch_checkpoints_workspace_idx ON watch_checkpoints (workspace_id)',
        `CREATE TABLE IF NOT EXISTS watch_checkpoint_metrics (
           watch_id TEXT NOT NULL REFERENCES watches(id),
           days INTEGER NOT NULL,
           metric TEXT NOT NULL,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           kind TEXT NOT NULL,
           verdict TEXT NOT NULL,
           tone TEXT,
           before_nano ${big},
           after_nano ${big},
           change_bp INTEGER,
           confidence_bp INTEGER,
           before_days INTEGER NOT NULL DEFAULT 0,
           after_days INTEGER NOT NULL DEFAULT 0,
           source TEXT,
           delay_days INTEGER NOT NULL DEFAULT 0,
           caveats TEXT,
           PRIMARY KEY (watch_id, days, metric)
         )`,
        'CREATE INDEX IF NOT EXISTS watch_checkpoint_metrics_workspace_idx ON watch_checkpoint_metrics (workspace_id)',
      ];
    },
  },
];
