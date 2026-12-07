import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 81: custom series, a numeric line per source (docs/adr/0083-custom-series.md, Lifecycle phase L7). The source model of migration 79 already had a
 * `shape` (`marks` or `series`); a source of shape `series` holds points instead of marks.
 *
 * - `custom_sources.unit`: the short unit of a series (`followers`), at most 16 characters, cleaned text from outside (untrusted). NULL for a marks source and
 *   for a series with no unit. A column of its own, not part of `config`: changing it must not look like a new address to read.
 * - `custom_points`: one value a day per source. `day` is YYYY-MM-DD (UTC), `value` a double (a count, a total; the server keeps it finite and at most 1e15).
 *   `via` is how it came: `ingest` (a push), `manual` (typed), `csv` or `poll` (read from a JSON address). One row a day: UNIQUE (source_id, day). A day with
 *   no row is a gap, NOT zero. A point is deleted for good (it can be pushed again); deleting a source or an app deletes its points.
 *
 * Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');
const double = (dialect: Dialect) => (dialect === 'postgres' ? 'DOUBLE PRECISION' : 'REAL');

export const customSeriesMigrations: Migration[] = [
  {
    id: 81,
    name: 'Custom series: the unit of a numeric line and its daily points',
    statements: (dialect) => {
      const t = epoch(dialect);
      return [
        'ALTER TABLE custom_sources ADD COLUMN unit TEXT',
        `CREATE TABLE IF NOT EXISTS custom_points (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           source_id TEXT NOT NULL REFERENCES custom_sources(id),
           day TEXT NOT NULL,
           value ${double(dialect)} NOT NULL,
           via TEXT NOT NULL,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL
         )`,
        'CREATE UNIQUE INDEX IF NOT EXISTS custom_points_source_day_idx ON custom_points (source_id, day)',
        'CREATE INDEX IF NOT EXISTS custom_points_app_idx ON custom_points (workspace_id, app_id)',
      ];
    },
  },
];
