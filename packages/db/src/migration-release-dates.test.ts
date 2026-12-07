import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns } from './testing.ts';

const ID = 76;

/** The state of a user who ran the app before migration 76, with a live release in the table. */
async function upTo75(db: Database) {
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
  'migration 76: a release gains a nullable real release date; existing rows keep NULL, not zero, and their other dates',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    assert.ok(migrations.length >= ID);
    await upTo75(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'W', 1)");
    await db.execute(
      `INSERT INTO apps (id, workspace_id, name, platform, identifier, credential_id, created_at)
       VALUES ('a1', 'w1', 'Acme', 'ios', 'com.acme.app', 'c', 1)`,
    );
    await db.execute(
      `INSERT INTO app_releases (id, app_id, workspace_id, platform, version, track, build, status, raw_state, store_updated_at, status_since, synced_at)
       VALUES ('rel1', 'a1', 'w1', 'ios', '2.4.0', '', '412', 'live', 'READY_FOR_SALE', 5, 777, 800)`,
    );
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.ok((await tableColumns(db, 'app_releases')).map((c) => c.name).includes('released_at'));
    const [old] = await db.query(
      'SELECT released_at, status_since, store_updated_at FROM app_releases WHERE id = ?',
      ['rel1'],
    );
    assert.equal(old?.released_at, null);
    assert.equal(Number(old?.status_since), 777);
    assert.equal(Number(old?.store_updated_at), 5);
    await db.execute("UPDATE app_releases SET released_at = 1700000000000 WHERE id = 'rel1'");
    const [now] = await db.query('SELECT released_at FROM app_releases WHERE id = ?', ['rel1']);
    assert.equal(Number(now?.released_at), 1700000000000);
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
