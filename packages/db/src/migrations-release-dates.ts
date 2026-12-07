import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 76: the store's real release date of a version (docs/adr/0074-release-dating.md). `app_releases.status_since` is the day the sync first
 * saw the release in its state, which is not the day it went out; `store_updated_at` is the upload time of the build on Apple. `released_at` (epoch
 * milliseconds) is a date the store API itself gives for when the version went live (an App Store phased release's start date, the iTunes lookup's
 * `currentVersionReleaseDate` of the current version) and stays NULL when the store gave none: NULL is "the store did not say", never zero, and no
 * date is guessed from another column. A sync that has no date keeps the one an earlier sync found (the lookup only knows the current version).
 * Rows keep NULL until the next sync. Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const releaseDatesMigrations: Migration[] = [
  {
    id: 76,
    name: 'Releases: the real release date the store gave',
    statements: (dialect) => [`ALTER TABLE app_releases ADD COLUMN released_at ${epoch(dialect)}`],
  },
];
