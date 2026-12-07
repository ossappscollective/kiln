import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 79;

/** The state of a user who ran the app before migration 79. */
async function upTo78(db: Database) {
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

const source = (db: Database, id: string, type = 'ingest') =>
  db.execute(
    `INSERT INTO custom_sources (id, workspace_id, app_id, name, type, created_at, updated_at) VALUES (?, 'w1', 'a1', 'Posts', ?, 1, 1)`,
    [id, type],
  );
const mark = (db: Database, id: string, sourceId: string, ref: string | null, day = '2026-11-20') =>
  db.execute(
    `INSERT INTO custom_marks (id, workspace_id, app_id, source_id, day, ref, via, fetched_at, created_at, updated_at) VALUES (?, 'w1', 'a1', ?, ?, ?, 'ingest', 1, 1, 1)`,
    [id, sourceId, day, ref],
  );

dbTest(
  'migration 79 adds custom sources and their marks: marks only for now, no title column needed for git, one mark per reference, soft delete',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo78(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.equal(String((await db.query('SELECT name FROM workspaces'))[0]?.name), 'Acme');

    assert.deepEqual((await tableColumns(db, 'custom_sources')).map((c) => c.name).sort(), [
      'app_id',
      'colour',
      'config',
      'created_at',
      'created_by',
      'enabled',
      'id',
      'lane',
      'last_error_code',
      'last_sync_at',
      'name',
      'shape',
      'sync_state',
      'truncated',
      'type',
      'unit', // migration 81
      'updated_at',
      'watch',
      'window_days',
      'workspace_id',
    ]);
    assert.deepEqual((await tableColumns(db, 'custom_marks')).map((c) => c.name).sort(), [
      'app_id',
      'at',
      'created_at',
      'day',
      'deleted_at',
      'deleted_by',
      'fetched_at',
      'id',
      'label',
      'ref',
      'source_id',
      'title',
      'updated_at',
      'url',
      'via',
      'workspace_id',
    ]);
    assert.ok((await tableIndexes(db, 'custom_marks')).includes('custom_marks_source_ref_idx'));

    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO custom_sources (id, workspace_id, app_id, name, type, created_at, updated_at) VALUES ('x', 'nope', 'a1', 'n', 'feed', 1, 1)",
        ),
      'the workspace must exist',
    );
    await source(db, 's1');
    await source(db, 's2', 'git_path');
    const [defaults] = await db.query(
      "SELECT shape, watch, enabled, truncated, last_sync_at, last_error_code FROM custom_sources WHERE id = 's1'",
    );
    assert.equal(defaults?.shape, 'marks');
    assert.equal(Number(defaults?.watch), 0);
    assert.equal(Number(defaults?.enabled), 1);
    assert.equal(defaults?.last_sync_at, null, 'never synced is no time, not zero');

    await mark(db, 'm1', 's1', 'post-1');
    await assert.rejects(
      () => mark(db, 'm2', 's1', 'post-1'),
      'one mark per reference of a source',
    );
    await mark(db, 'm3', 's2', 'post-1'); // the same reference in another source is another mark
    await mark(db, 'm4', 's1', null);
    await mark(db, 'm5', 's1', null); // a mark without a reference is never deduplicated
    await assert.rejects(() => mark(db, 'm6', 'ghost', 'r'), 'a mark needs its source');
    const [git] = await db.query("SELECT title FROM custom_marks WHERE id = 'm3'");
    assert.equal(git?.title, null, 'a git mark holds no commit text');
    await db.execute("UPDATE custom_marks SET deleted_at = 5, deleted_by = 'u1' WHERE id = 'm1'");
    assert.equal(
      Number(
        (await db.query('SELECT COUNT(*) AS n FROM custom_marks WHERE deleted_at IS NULL'))[0]?.n,
      ),
      3,
    );
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
