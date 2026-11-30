import assert from 'node:assert/strict';
import { type Database, migrate, migrations } from './index.ts';
import { dbTest, tableColumns, tableIndexes } from './testing.ts';

const ID = 78;

/** The state of a user who ran the app before migration 78. */
async function upTo77(db: Database) {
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

const watch = (db: Database, id: string, liveDay: string | null = '2026-11-01') =>
  db.execute(
    `INSERT INTO watches (id, workspace_id, app_id, platform, live_day, created_at, updated_at) VALUES (?, 'w1', 'a1', 'ios', ?, 1, 1)`,
    [id, liveDay],
  );
const subject = (db: Database, watchId: string, key: string, kind = 'release') =>
  db.execute(
    `INSERT INTO watch_subjects (watch_id, subject_key, workspace_id, app_id, kind, day, created_at) VALUES (?, ?, 'w1', 'a1', ?, '2026-11-01', 1)`,
    [watchId, key, kind],
  );

dbTest(
  'migration 78 adds watches: an open reference to the subject, one watch per subject, numbers as integers',
  async (db) => {
    assert.equal(migrations.at(-1)?.id, migrations.length, 'ids run 1..n without a gap');
    await upTo77(db);
    await db.execute("INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Acme', 1)");
    assert.deepEqual(
      (await migrate(db)).filter((id) => id === ID),
      [ID],
    );
    assert.equal(String((await db.query('SELECT name FROM workspaces'))[0]?.name), 'Acme');

    assert.deepEqual((await tableColumns(db, 'watch_subjects')).map((c) => c.name).sort(), [
      'app_id',
      'created_at',
      'day',
      'kind',
      'label_code',
      'label_params',
      'source_id',
      'subject_key',
      'title',
      'version',
      'waits_for_release',
      'watch_id',
      'workspace_id',
    ]);
    assert.deepEqual((await tableColumns(db, 'watches')).map((c) => c.name).sort(), [
      'app_id',
      'created_at',
      'dismissed_at',
      'dismissed_by',
      'id',
      'lag_days',
      'live_day',
      'next_days',
      'next_ready_day',
      'platform',
      'updated_at',
      'workspace_id',
    ]);
    assert.deepEqual(
      (await tableColumns(db, 'watch_checkpoint_metrics')).map((c) => c.name).sort(),
      [
        'after_days',
        'after_nano',
        'before_days',
        'before_nano',
        'caveats',
        'change_bp',
        'confidence_bp',
        'days',
        'delay_days',
        'kind',
        'metric',
        'source',
        'tone',
        'verdict',
        'watch_id',
        'workspace_id',
      ],
    );
    const indexes = await tableIndexes(db, 'watch_subjects');
    assert.ok(indexes.includes('watch_subjects_app_key_idx'));

    await assert.rejects(
      () =>
        db.execute(
          "INSERT INTO watches (id, workspace_id, app_id, platform, created_at, updated_at) VALUES ('x', 'nope', 'a1', 'ios', 1, 1)",
        ),
      'the workspace must exist',
    );
    await watch(db, 'k1');
    await watch(db, 'k2', null);
    await subject(db, 'k1', 'k:release:r1');
    // A kind is plain text: a source nobody has heard of today needs no migration.
    await subject(db, 'k1', 'webhook:abc', 'website_commit');
    await assert.rejects(() => subject(db, 'k2', 'k:release:r1'), 'one watch per subject');
    await assert.rejects(() => subject(db, 'ghost', 'k:other'), 'a subject needs its watch');

    await db.execute(
      `INSERT INTO watch_checkpoints (watch_id, days, workspace_id, app_id, window_days, overall, read_day, read_at) VALUES ('k1', 7, 'w1', 'a1', 14, 'lower', '2026-11-09', 1)`,
    );
    await assert.rejects(
      () =>
        db.execute(
          `INSERT INTO watch_checkpoints (watch_id, days, workspace_id, app_id, window_days, overall, read_day, read_at) VALUES ('k1', 7, 'w1', 'a1', 14, 'lower', '2026-11-09', 1)`,
        ),
      'one row per checkpoint',
    );
    // A number that is missing stays NULL, never zero.
    await db.execute(
      `INSERT INTO watch_checkpoint_metrics (watch_id, days, metric, workspace_id, kind, verdict) VALUES ('k1', 7, 'installs', 'w1', 'count', 'not_enough_data')`,
    );
    await db.execute(
      `INSERT INTO watch_checkpoint_metrics (watch_id, days, metric, workspace_id, kind, verdict, before_nano, after_nano, change_bp) VALUES ('k1', 7, 'crash', 'w1', 'ratio', 'higher', 12300000, 24600000000, 10000)`,
    );
    const [row] = await db.query(
      "SELECT before_nano, change_bp FROM watch_checkpoint_metrics WHERE metric = 'installs'",
    );
    assert.equal(row?.before_nano, null);
    assert.equal(row?.change_bp, null);
    const [big] = await db.query(
      "SELECT after_nano FROM watch_checkpoint_metrics WHERE metric = 'crash'",
    );
    assert.equal(Number(big?.after_nano), 24_600_000_000);
    assert.deepEqual(await migrate(db), [], 'a second run applies nothing');
  },
);
