import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 76;

/** The state of a user who ran the app before migration 76. */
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

const issue = (db: Database, id: string, trackerId: string, app = 'a1') =>
  db.execute(
    `INSERT INTO tracker_issues (id, workspace_id, app_id, platform, tracker_issue_id, title, events, level, status, updated_at)
     VALUES (?, 'w1', ?, 'ios', ?, 'Crash', 3, 'error', 'unresolved', 1)`,
    [id, app, trackerId],
  );

dbTest(
  'migration 76 adds the error tracker tables: ids, counts and short names, no trace, no payload, no user',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo75(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.equal(String((await db.query('SELECT name FROM workspaces'))[0]?.name), 'Acme');

    assert.deepEqual((await tableColumns(db, 'tracker_issues')).map((c) => c.name).sort(), [
      'app_id',
      'events',
      'first_release',
      'first_seen',
      'id',
      'last_release',
      'last_seen',
      'level',
      'permalink',
      'platform',
      'short_id',
      'status',
      'title',
      'tracker_issue_id',
      'updated_at',
      'users',
      'workspace_id',
    ]);
    assert.deepEqual((await tableColumns(db, 'tracker_releases')).map((c) => c.name).sort(), [
      'app_id',
      'confidence',
      'created_at',
      'name',
      'released_at',
      'store_version',
      'updated_at',
      'workspace_id',
    ]);
    const links = (await tableColumns(db, 'app_tracker_links')).map((c) => c.name);
    for (const name of [
      'app_id',
      'credential_id',
      'backend',
      'organization',
      'project_id',
      'environment',
      'capabilities',
      'last_error',
      'last_series_day',
    ])
      assert.ok(links.includes(name), name);
    for (const forbidden of ['token', 'secret', 'stacktrace', 'payload', 'user_id', 'email'])
      assert.ok(!links.some((c) => c.includes(forbidden)), forbidden);

    const indexes = await tableIndexes(db, 'tracker_issues');
    for (const name of [
      'tracker_issues_app_issue_idx',
      'tracker_issues_first_seen_idx',
      'tracker_issues_workspace_idx',
    ])
      assert.ok(indexes.includes(name), name);

    await issue(db, 'i1', 'T-1');
    await assert.rejects(() => issue(db, 'i2', 'T-1'), 'one row per tracker issue and app record');
    await issue(db, 'i3', 'T-1', 'a2');
    const [row] = await db.query('SELECT users, first_release FROM tracker_issues WHERE id = ?', [
      'i1',
    ]);
    assert.equal(row?.users, null, 'users the backend did not report are null, not zero');
    assert.equal(row?.first_release, null);

    await db.execute(
      "INSERT INTO tracker_releases (app_id, name, workspace_id, updated_at) VALUES ('a1', 'com.acme@1.0+1', 'w1', 1)",
    );
    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO tracker_releases (app_id, name, workspace_id, updated_at) VALUES ('a1', 'com.acme@1.0+1', 'w1', 1)",
        ),
      'one row per release name and app record',
    );
    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO tracker_releases (app_id, name, workspace_id, updated_at) VALUES ('a1', 'x', 'nope', 1)",
        ),
      'the workspace must exist',
    );
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
