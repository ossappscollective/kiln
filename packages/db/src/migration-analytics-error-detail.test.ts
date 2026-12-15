import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns } from './testing.ts';

const ID = 82;

/** The state of a user who ran the app before migration 82. */
async function upTo81(db: Database) {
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

dbTest(
  'migration 82 adds the detail of the last failed read of a source; an old failure keeps its code and has no detail',
  async (db) => {
    assert.equal(migrations.find((m) => m.id === ID)?.id, ID);
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo81(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    await db.execute(
      `INSERT INTO analytics_source_state (app_id, platform, source, workspace_id, last_attempt_at, last_error_code, updated_at)
       VALUES ('a1', 'ios', 'apple_sales', 'w1', 1, 'store_unavailable', 1)`,
    );

    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.ok(
      (await tableColumns(db, 'analytics_source_state')).some(
        (c) => c.name === 'last_error_detail',
      ),
    );

    const [old] = await db.query(
      'SELECT last_error_code, last_error_detail FROM analytics_source_state WHERE app_id = ?',
      ['a1'],
    );
    assert.equal(old?.last_error_code, 'store_unavailable');
    assert.equal(old?.last_error_detail, null);

    await db.execute('UPDATE analytics_source_state SET last_error_detail = ? WHERE app_id = ?', [
      'HTTP 500',
      'a1',
    ]);
    const [row] = await db.query(
      'SELECT last_error_detail FROM analytics_source_state WHERE app_id = ?',
      ['a1'],
    );
    assert.equal(row?.last_error_detail, 'HTTP 500');

    assert.deepEqual(await migrate(db), []);
  },
);
