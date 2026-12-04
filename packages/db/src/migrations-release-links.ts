import type { Dialect } from './dialect.ts';
import type { Migration } from './migrations.ts';

/**
 * Migration 75: release links (docs/adr/0073-release-identity.md). One release has several spellings: the store version (2.8.0), the git tag
 * (v2.8.0), the build (412) and, later, the release name of an error tracker (com.acme.notes@2.8.0+412). A row says which of them are one release.
 * It holds ids, names and shas only: NEVER a commit message, an author or a diff (those are read from the clone when shown and not stored).
 * `source` is `auto` (a naming rule proposed it and a person confirmed it) or `person` (a person typed or fixed it; auto never changes such a row);
 * `rule` is the id of the rule that proposed it (null for a person); `confidence` is `high`, `medium` or `low` for a rule and `person` for a person.
 * `tag_at` is the moment the tag was made (epoch milliseconds, the date git gives), kept so a release the store has no date for can be dated
 * without reading git on every page. `tracker_release` is unused until the error tracker phase. Never edit a migration that has shipped; add a new one.
 */

const epoch = (dialect: Dialect) => (dialect === 'postgres' ? 'BIGINT' : 'INTEGER');

export const releaseLinksMigrations: Migration[] = [
  {
    id: 75,
    name: 'Release links: store version, build, git tag and commit of one release',
    statements: (dialect) => {
      const t = epoch(dialect);
      // A store version is linked once per app record (one platform); a tag belongs to one version per app record. The unique index on
      // git_tag allows any number of NULLs on both databases (a link without a tag).
      return [
        `CREATE TABLE IF NOT EXISTS release_links (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           platform TEXT NOT NULL,
           version TEXT NOT NULL,
           build_number TEXT,
           git_tag TEXT,
           commit_sha TEXT,
           tag_at ${t},
           tracker_release TEXT,
           source TEXT NOT NULL,
           rule TEXT,
           confidence TEXT NOT NULL,
           created_by TEXT NOT NULL,
           created_at ${t} NOT NULL,
           updated_at ${t} NOT NULL
         )`,
        'CREATE UNIQUE INDEX IF NOT EXISTS release_links_app_version_idx ON release_links (app_id, platform, version)',
        'CREATE UNIQUE INDEX IF NOT EXISTS release_links_app_tag_idx ON release_links (app_id, platform, git_tag)',
        'CREATE INDEX IF NOT EXISTS release_links_workspace_idx ON release_links (workspace_id)',
      ];
    },
  },
];
