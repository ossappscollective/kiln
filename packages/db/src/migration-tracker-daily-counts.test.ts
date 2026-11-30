import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 80;

/** The state of a user who ran the app before migration 80 (the id before it may be taken by another change: every earlier migration is applied). */
async function upTo79(db: Database) {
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

const day = (db: Database, app: string, issue: string, d: string, events = 3, ws = 'w1') =>
  db.execute(
    'INSERT INTO tracker_issue_days (app_id, tracker_issue_id, day, workspace_id, events, fetched_at) VALUES (?, ?, ?, ?, ?, 5)',
    [app, issue, d, ws, events],
  );

dbTest(
  'migration 80 adds the events per day of an issue: ids, days and numbers, one row per issue and day, the fetch date kept',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, Math.max(...migrations.map((m) => m.id)), 'in order');
    await upTo79(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    await db.execute(
      `INSERT INTO app_tracker_links (app_id, workspace_id, credential_id, backend, project_id, project_slug, project_name, capabilities, verified_at, linked_by, created_at, updated_at)
       VALUES ('a1', 'w1', 'c1', 'glitchtip', '3', 'scanner', 'Scanner', '{}', 1, 'u1', 1, 1)`,
    );
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.equal(String((await db.query('SELECT name FROM workspaces'))[0]?.name), 'Acme');

    assert.deepEqual((await tableColumns(db, 'tracker_issue_days')).map((c) => c.name).sort(), [
      'app_id',
      'day',
      'events',
      'fetched_at',
      'tracker_issue_id',
      'workspace_id',
    ]);
    assert.ok(
      (await tableIndexes(db, 'tracker_issue_days')).includes('tracker_issue_days_workspace_idx'),
    );

    // The link keeps what it had; the state of the step starts empty.
    const [link] = await db.query(
      'SELECT backend, daily_counts_state, daily_counts_at, daily_counts_error FROM app_tracker_links WHERE app_id = ?',
      ['a1'],
    );
    assert.equal(link?.backend, 'glitchtip');
    assert.equal(link?.daily_counts_state, null);
    assert.equal(link?.daily_counts_at, null);
    assert.equal(link?.daily_counts_error, null);

    await day(db, 'a1', 'T-1', '2026-11-20');
    await day(db, 'a1', 'T-1', '2026-11-21', 0);
    await assert.rejects(() => day(db, 'a1', 'T-1', '2026-11-20'), 'one row per issue and day');
    await day(db, 'a1', 'T-2', '2026-11-20');
    await day(db, 'a2', 'T-1', '2026-11-20');
    await assert.rejects(
      () => day(db, 'a1', 'T-9', '2026-11-20', 1, 'nope'),
      'the workspace must exist',
    );
    const [zero] = await db.query(
      "SELECT events, fetched_at FROM tracker_issue_days WHERE tracker_issue_id = 'T-1' AND day = '2026-11-21'",
    );
    assert.equal(Number(zero?.events), 0, 'a quiet day is a written zero, not a missing row');
    assert.equal(Number(zero?.fetched_at), 5, 'the row keeps its fetch date');
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
