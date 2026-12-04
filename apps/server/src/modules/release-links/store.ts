import { randomUUID } from 'node:crypto';
import type { LinkSource, StoredConfidence } from '@kiln/core';
import { mapOrNull, type Row, type Sql } from '@kiln/db';

/**
 * The stored release links of an app (docs/adr/0073-release-identity.md, migration 75). A row says that a store version, a build, a git tag and a
 * commit are one release. Ids, names and shas only: never a commit message, an author or a diff. Rows are written by a person (a link they typed or
 * fixed, `source: 'person'`) or by a person confirming a proposal of the naming rules (`source: 'auto'`); nothing writes a row by itself.
 */

export type StoredLink = {
  id: string;
  appId: string;
  platform: string;
  version: string;
  buildNumber: string | null;
  gitTag: string | null;
  commitSha: string | null;
  /** When the tag was made, epoch milliseconds, as git said when the link was written. */
  tagAt: number | null;
  trackerRelease: string | null;
  source: LinkSource;
  rule: string | null;
  confidence: StoredConfidence;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
};

/** The most links one app record keeps: far above the releases an app has, so it is a guard and not a limit anyone meets. */
export const MAX_LINKS_PER_APP = 2000;

const COLUMNS = `id, app_id, platform, version, build_number, git_tag, commit_sha, tag_at, tracker_release, source, rule, confidence,
  created_by, created_at, updated_at`;

const toLink = (r: Row): StoredLink => ({
  id: String(r.id),
  appId: String(r.app_id),
  platform: String(r.platform),
  version: String(r.version),
  buildNumber: mapOrNull(r.build_number, String),
  gitTag: mapOrNull(r.git_tag, String),
  commitSha: mapOrNull(r.commit_sha, String),
  tagAt: mapOrNull(r.tag_at, Number),
  trackerRelease: mapOrNull(r.tracker_release, String),
  source: String(r.source) === 'person' ? 'person' : 'auto',
  rule: mapOrNull(r.rule, String),
  confidence: String(r.confidence) as StoredConfidence,
  createdBy: String(r.created_by),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export async function listLinks(
  sql: Sql,
  workspaceId: string,
  appId: string,
  platform: string,
): Promise<StoredLink[]> {
  const rows = await sql.query(
    `SELECT ${COLUMNS} FROM release_links WHERE workspace_id = ? AND app_id = ? AND platform = ? ORDER BY version`,
    [workspaceId, appId, platform],
  );
  return rows.map(toLink);
}

export async function getLink(
  sql: Sql,
  workspaceId: string,
  appId: string,
  platform: string,
  version: string,
): Promise<StoredLink | undefined> {
  const [row] = await sql.query(
    `SELECT ${COLUMNS} FROM release_links WHERE workspace_id = ? AND app_id = ? AND platform = ? AND version = ?`,
    [workspaceId, appId, platform, version],
  );
  return row ? toLink(row) : undefined;
}

/** The link that holds a tag (a tag belongs to one version per app record), if any. */
export async function getLinkByTag(
  sql: Sql,
  workspaceId: string,
  appId: string,
  platform: string,
  gitTag: string,
): Promise<StoredLink | undefined> {
  const [row] = await sql.query(
    `SELECT ${COLUMNS} FROM release_links WHERE workspace_id = ? AND app_id = ? AND platform = ? AND git_tag = ?`,
    [workspaceId, appId, platform, gitTag],
  );
  return row ? toLink(row) : undefined;
}

export type LinkWrite = Omit<
  StoredLink,
  'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'trackerRelease'
> & {
  actorId: string;
  at: number;
};

/** Inserts the link of a version or replaces the one it has (one row per version). Returns the row. */
export async function saveLink(
  sql: Sql,
  workspaceId: string,
  input: LinkWrite,
): Promise<StoredLink> {
  const existing = await getLink(sql, workspaceId, input.appId, input.platform, input.version);
  if (existing) {
    await sql.execute(
      `UPDATE release_links SET build_number = ?, git_tag = ?, commit_sha = ?, tag_at = ?, source = ?, rule = ?, confidence = ?, updated_at = ?
        WHERE id = ? AND workspace_id = ?`,
      [
        input.buildNumber,
        input.gitTag,
        input.commitSha,
        input.tagAt,
        input.source,
        input.rule,
        input.confidence,
        input.at,
        existing.id,
        workspaceId,
      ],
    );
    return { ...existing, ...pick(input), updatedAt: input.at };
  }
  const id = randomUUID();
  await sql.execute(
    `INSERT INTO release_links (id, workspace_id, app_id, platform, version, build_number, git_tag, commit_sha, tag_at, source, rule, confidence,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      workspaceId,
      input.appId,
      input.platform,
      input.version,
      input.buildNumber,
      input.gitTag,
      input.commitSha,
      input.tagAt,
      input.source,
      input.rule,
      input.confidence,
      input.actorId,
      input.at,
      input.at,
    ],
  );
  return {
    id,
    ...pick(input),
    trackerRelease: null,
    createdBy: input.actorId,
    createdAt: input.at,
    updatedAt: input.at,
  };
}

const pick = (i: LinkWrite) => ({
  appId: i.appId,
  platform: i.platform,
  version: i.version,
  buildNumber: i.buildNumber,
  gitTag: i.gitTag,
  commitSha: i.commitSha,
  tagAt: i.tagAt,
  source: i.source,
  rule: i.rule,
  confidence: i.confidence,
});

export async function deleteLink(sql: Sql, workspaceId: string, id: string): Promise<void> {
  await sql.execute('DELETE FROM release_links WHERE id = ? AND workspace_id = ?', [
    id,
    workspaceId,
  ]);
}

export async function countLinks(sql: Sql, workspaceId: string, appId: string): Promise<number> {
  const [row] = await sql.query(
    'SELECT COUNT(*) AS n FROM release_links WHERE workspace_id = ? AND app_id = ?',
    [workspaceId, appId],
  );
  return Number(row?.n ?? 0);
}

/** The links of an app that carry a tag date, for dating the releases the store has no date for (the Lifecycle page). */
export async function datedLinks(
  sql: Sql,
  workspaceId: string,
  appId: string,
  platform: string,
): Promise<{ id: string; version: string; tagAt: number }[]> {
  const rows = await sql.query(
    `SELECT id, version, tag_at FROM release_links
      WHERE workspace_id = ? AND app_id = ? AND platform = ? AND tag_at IS NOT NULL ORDER BY version`,
    [workspaceId, appId, platform],
  );
  return rows.map((r) => ({
    id: String(r.id),
    version: String(r.version),
    tagAt: Number(r.tag_at),
  }));
}
