import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 75;

/** The state of a user who ran the app before migration 75. */
async function upTo74(db: Database) {
  const t = db.dialect === 'postgres' ? 'BIGINT' : 'INTEGER';
  await db.execute(
    `CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at ${t} NOT NULL)`,
  );
  for (const migration of migrations.filter((m) => m.id < ID)) {
    await db.transaction(async (tx) => {
      for (const statement of migration.statements(tx.dialect)) await tx.execute(statement);
      await tx.execute('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)', [
        migration.id,
        migration.name,
        1,
      ]);
    });
  }
}

const insert = (db: Database, id: string, version: string, tag: string | null, workspace = 'w1') =>
  db.execute(
    `INSERT INTO release_links (id, workspace_id, app_id, platform, version, git_tag, source, confidence, created_by, created_at, updated_at)
     VALUES (?, ?, 'a1', 'ios', ?, ?, 'person', 'person', 'u1', 1, 1)`,
    [id, workspace, version, tag],
  );

dbTest(
  'migration 75 adds release links: one link per version, one version per tag, no text of a commit',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo74(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.equal(String((await db.query('SELECT name FROM workspaces'))[0]?.name), 'Acme');
    assert.deepEqual((await tableColumns(db, 'release_links')).map((c) => c.name).sort(), [
      'app_id',
      'build_number',
      'commit_sha',
      'confidence',
      'created_at',
      'created_by',
      'git_tag',
      'id',
      'platform',
      'rule',
      'source',
      'tag_at',
      'tracker_release',
      'updated_at',
      'version',
      'workspace_id',
    ]);
    const indexes = await tableIndexes(db, 'release_links');
    for (const name of [
      'release_links_app_version_idx',
      'release_links_app_tag_idx',
      'release_links_workspace_idx',
    ])
      assert.ok(indexes.includes(name), name);

    await assert.rejects(() => insert(db, 'l0', '1.0.0', null, 'nope'), 'the workspace must exist');
    await insert(db, 'l1', '2.8.0', 'v2.8.0');
    await assert.rejects(() => insert(db, 'l2', '2.8.0', null), 'one link per version');
    await assert.rejects(() => insert(db, 'l3', '2.9.0', 'v2.8.0'), 'one version per tag');
    // Links without a tag do not collide on the (null) tag.
    await insert(db, 'l4', '2.7.0', null);
    await insert(db, 'l5', '2.6.0', null);
    const [row] = await db.query(
      'SELECT tag_at, build_number, commit_sha FROM release_links WHERE id = ?',
      ['l1'],
    );
    assert.equal(row?.tag_at, null);
    assert.equal(row?.build_number, null);
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
