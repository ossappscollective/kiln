import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 81;

/** The state of a user who ran the app before migration 81. */
async function upTo80(db: Database) {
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

const source = (db: Database, id: string) =>
  db.execute(
    `INSERT INTO custom_sources (id, workspace_id, app_id, name, type, shape, created_at, updated_at) VALUES (?, 'w1', 'a1', 'Followers', 'ingest', 'series', 1, 1)`,
    [id],
  );
const point = (db: Database, id: string, sourceId: string, day: string, value: number) =>
  db.execute(
    `INSERT INTO custom_points (id, workspace_id, app_id, source_id, day, value, via, created_at, updated_at) VALUES (?, 'w1', 'a1', ?, ?, ?, 'ingest', 1, 1)`,
    [id, sourceId, day, value],
  );

dbTest(
  'migration 81 adds the unit of a series and its daily points: one value a day per source, a real number, a source that exists',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo80(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    await db.execute(
      "INSERT INTO custom_sources (id, workspace_id, app_id, name, type, created_at, updated_at) VALUES ('old', 'w1', 'a1', 'Posts', 'ingest', 1, 1)",
    );
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    const [kept] = await db.query("SELECT name, shape, unit FROM custom_sources WHERE id = 'old'");
    assert.equal(kept?.name, 'Posts', 'a source made before keeps its data');
    assert.equal(kept?.shape, 'marks');
    assert.equal(kept?.unit, null, 'no unit is no text, not an empty one');

    assert.deepEqual((await tableColumns(db, 'custom_points')).map((c) => c.name).sort(), [
      'app_id',
      'created_at',
      'day',
      'id',
      'source_id',
      'updated_at',
      'value',
      'via',
      'workspace_id',
    ]);
    assert.ok(
      (await tableIndexes(db, 'custom_points')).includes('custom_points_source_day_idx'),
      'one value a day per source',
    );

    await source(db, 's1');
    await source(db, 's2');
    await point(db, 'p1', 's1', '2026-12-01', 1204);
    await assert.rejects(
      () => point(db, 'p2', 's1', '2026-12-01', 5),
      'a second value for the same day of a source',
    );
    await point(db, 'p3', 's2', '2026-12-01', 5); // another source is another line
    await point(db, 'p4', 's1', '2026-12-02', 12.25);
    await point(db, 'p5', 's1', '2026-12-03', -3);
    await point(db, 'p6', 's1', '2026-12-04', 0);
    await assert.rejects(
      () => point(db, 'p7', 'ghost', '2026-12-01', 1),
      'a point needs its source',
    );
    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO custom_points (id, workspace_id, app_id, source_id, day, value, via, created_at, updated_at) VALUES ('p8', 'nope', 'a1', 's1', '2026-12-09', 1, 'ingest', 1, 1)",
        ),
      'the workspace must exist',
    );
    const rows = await db.query(
      "SELECT day, value FROM custom_points WHERE source_id = 's1' ORDER BY day",
    );
    assert.deepEqual(
      rows.map((r) => [r.day, Number(r.value)]),
      [
        ['2026-12-01', 1204],
        ['2026-12-02', 12.25],
        ['2026-12-03', -3],
        ['2026-12-04', 0],
      ],
      'a value keeps its decimals; zero is a value, and a day with no row is the gap',
    );
    assert.equal(typeof rows[1]?.value, 'number', 'a double comes back as a number');
    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO custom_points (id, workspace_id, app_id, source_id, day, via, created_at, updated_at) VALUES ('p9', 'w1', 'a1', 's1', '2026-12-10', 'ingest', 1, 1)",
        ),
      'a value is required',
    );
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
