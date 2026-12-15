import type { Migration } from './migrations.ts';

/**
 * Migration 82: what the store answered when a read of an analytics source failed. `analytics_source_state.last_error_code` is a code of a fixed
 * vocabulary (`store_unavailable`), which says "the store did not answer or failed" for an HTTP 5xx, a cut connection and a file over the limit
 * alike. `last_error_detail` keeps the part that tells them apart, as one short line built by the server from safe parts only: the HTTP status, the
 * code Apple or Google named (upper case letters, digits and `_.-`) and a fixed word for the kinds without a status (`connection cut off`,
 * `file over the size limit`). Never the text of the store, a URL or a secret. NULL for a success, for a failure with no detail and for rows
 * written before this migration. Never edit a migration that has shipped; add a new one.
 */
export const analyticsErrorDetailMigrations: Migration[] = [
  {
    id: 82,
    name: 'Analytics source state: the short detail of the last failed read',
    statements: () => ['ALTER TABLE analytics_source_state ADD COLUMN last_error_detail TEXT'],
  },
];
