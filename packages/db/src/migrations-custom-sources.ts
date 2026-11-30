import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 79: custom sources (docs/adr/0078-custom-sources.md, Lifecycle phase L6). Outside events an app's Lifecycle can show next to the store vitals:
 * a website followed through git history, marks pushed in (a webhook, a person, a CSV file), an RSS or Atom feed. Two tables.
 *
 * - `custom_sources`: one per source. `type` is `git_path`, `ingest` or `feed`; `shape` is `marks` (this phase) or `series` (phase L7, reserved so a source
 *   needs no rewrite). `config` is JSON WITHOUT SECRETS (a repository id, path prefixes, a branch, a subject filter, a public feed URL). `watch` is the
 *   per-source switch of the watches (L5). `window_days` is the trailing window: the days back that may still change and are read again on a sync; older
 *   data is final. `last_sync_at`, `last_error_code` (a code, never the text of an error) and `truncated` (the first read of a git source hit its cap), `sync_state` (JSON: the validators of a conditional GET, `etag` and `lastModified`;
 *   public values, never a secret).
 * - `custom_marks`: dated points. `day` is YYYY-MM-DD (UTC); `at` the moment in epoch milliseconds when known. `ref` is the commit sha (git), the item guid
 *   (feed) or the externalId a webhook sent (idempotency): unique per source when set. `title` is NULL for a git mark: Kiln never stores commit text. A title
 *   of any other mark is text from outside (untrusted). `deleted_at` is a SOFT delete (a pushed or typed mark cannot be read again). `fetched_at` is when the
 *   row was last read or written: the data rule says a row older than the window is not read again.
 *
 * Deleting an app deletes its sources and marks. Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const customSourceMigrations: Migration[] = [
  {
    id: 79,
    name: 'Custom sources: outside events (git path, ingest, feed) and their dated marks',
    statements: (dialect) => {
      const t = epoch(dialect);
      return [
        `CREATE TABLE IF NOT EXISTS custom_sources (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           name TEXT NOT NULL,
           type TEXT NOT NULL,
           shape TEXT NOT NULL DEFAULT 'marks',
           config TEXT NOT NULL DEFAULT '{}',
           watch INTEGER NOT NULL DEFAULT 0,
           colour TEXT,
           lane TEXT,
           enabled INTEGER NOT NULL DEFAULT 1,
           window_days INTEGER NOT NULL DEFAULT 0,
           last_sync_at ${t},
           last_error_code TEXT,
           truncated INTEGER NOT NULL DEFAULT 0,
           sync_state TEXT,
           created_by TEXT,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL
         )`,
        'CREATE INDEX IF NOT EXISTS custom_sources_app_idx ON custom_sources (workspace_id, app_id)',
        `CREATE TABLE IF NOT EXISTS custom_marks (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           source_id TEXT NOT NULL REFERENCES custom_sources(id),
           day TEXT NOT NULL,
           at ${t},
           ref TEXT,
           title TEXT,
           url TEXT,
           label TEXT,
           via TEXT NOT NULL,
           deleted_at ${t},
           deleted_by TEXT,
           fetched_at ${t} NOT NULL,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL
         )`,
        'CREATE UNIQUE INDEX IF NOT EXISTS custom_marks_source_ref_idx ON custom_marks (source_id, ref)',
        'CREATE INDEX IF NOT EXISTS custom_marks_source_day_idx ON custom_marks (source_id, day)',
        'CREATE INDEX IF NOT EXISTS custom_marks_app_day_idx ON custom_marks (workspace_id, app_id, day)',
      ];
    },
  },
];
