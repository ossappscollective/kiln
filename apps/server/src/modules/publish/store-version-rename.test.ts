import assert from 'node:assert/strict';
import {
  StoreError,
  type StoreVersionRow,
  type VersionCreateResult,
  VersionDriftError,
  type VersionListState,
  VersionOutcomeUnknownError,
  type VersionRenameInput,
  type VersionRenameResult,
} from '@kiln/connectors';
import { dbTest } from '@kiln/db/testing';
import type { VersionConnector, VersionConnectorInput } from './store-version.ts';
import { bootStaged, type StagedBoot } from './test-helpers.ts';

/**
 * Renaming the editable App Store version (docs/api/store-version.md, "Rename"). Everything runs against a fake: no store is contacted.
 */

const HASH = 'a'.repeat(64);
const EDITABLE = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
];
const row = (id: string, versionString: string, state: string): StoreVersionRow => ({
  id,
  versionString,
  state,
  editable: EDITABLE.includes(state),
});

type Behavior =
  | { kind: 'ok' }
  | { kind: 'refuse'; error: StoreError }
  /** The PATCH is sent and no answer comes back; `applied` says whether the store applied it anyway. */
  | { kind: 'unknown'; applied: boolean };

class FakeVersionStore implements VersionConnector {
  versions: StoreVersionRow[] = [
    row('v1', '3.1.1', 'READY_FOR_SALE'),
    row('v0', '3.0', 'REPLACED_WITH_NEW_VERSION'),
    row('v-draft', '3.1.9', 'PREPARE_FOR_SUBMISSION'),
  ];
  behavior: Behavior = { kind: 'ok' };
  reads = 0;
  renames: { id: string; versionString: string }[] = [];
  /** Runs once, between the preview's read and the write's read. */
  beforeNextRead: (() => void) | undefined;
  readonly platform: 'ios' | 'macos';
  constructor(platform: 'ios' | 'macos' = 'ios') {
    this.platform = platform;
  }
  async readVersions(): Promise<VersionListState> {
    this.reads++;
    const hook = this.beforeNextRead;
    this.beforeNextRead = undefined;
    hook?.();
    return {
      store: 'appstoreconnect',
      platform: this.platform,
      versions: this.versions.map((v) => ({ ...v })),
    };
  }
  async createVersion(): Promise<VersionCreateResult> {
    throw new Error('a rename never creates');
  }
  async renameVersion(input: VersionRenameInput): Promise<VersionRenameResult> {
    const before = await this.readVersions();
    const id = input.guard(before);
    if (id === null) throw new VersionDriftError(before);
    this.renames.push({ id, versionString: input.versionString });
    const b = this.behavior;
    if (b.kind === 'refuse') throw b.error;
    if (b.kind === 'unknown') {
      if (b.applied) this.#apply(id, input.versionString);
      throw new VersionOutcomeUnknownError('lost the answer');
    }
    this.#apply(id, input.versionString);
    return {
      before,
      version: { id, versionString: input.versionString, state: 'PREPARE_FOR_SUBMISSION' },
    };
  }
  #apply(id: string, versionString: string) {
    this.versions = this.versions.map((v) => (v.id === id ? { ...v, versionString } : v));
  }
}

function boot(options: Parameters<typeof bootStaged>[1] = {}) {
  return async (db: Parameters<typeof bootStaged>[0]) => {
    const store = { ios: new FakeVersionStore('ios'), macos: new FakeVersionStore('macos') };
    const built: VersionConnectorInput[] = [];
    const t = await bootStaged(db, {
      ...options,
      extra: {
        storeVersion: {
          connectorFactory: (input: VersionConnectorInput) => {
            built.push(input);
            return input.platform === 'macos' ? store.macos : store.ios;
          },
        },
      },
    });
    const path = (appId: string, rest = '') => `/apps/${appId}/store-version/rename${rest}`;
    const preview = (appId: string, body: Record<string, unknown>, cookie = t.owner) =>
      t.call(cookie, 'POST', path(appId, '/preview'), body);
    const rename = (appId: string, body: Record<string, unknown>, cookie = t.owner) =>
      t.call(cookie, 'POST', path(appId), body);
    const previewAndRename = async (appId: string, versionString: string, cookie = t.owner) => {
      const p = await preview(appId, { versionString }, cookie);
      if (p.status !== 200 || !p.body.preview.confirmHash) return { preview: p, rename: p };
      return {
        preview: p,
        rename: await rename(
          appId,
          { versionString, confirmHash: p.body.preview.confirmHash },
          cookie,
        ),
      };
    };
    return { t, store, built, preview, rename, previewAndRename };
  };
}
type Booted = Awaited<ReturnType<Awaited<ReturnType<typeof boot>>>>;
const withBoot = (
  name: string,
  fn: (b: Booted) => Promise<void>,
  options: Parameters<typeof bootStaged>[1] = {},
) => dbTest(name, async (db) => fn(await (await boot(options))(db)));
const codes = (items: { code: string }[]) => items.map((i) => i.code);
const macApp = async (t: StagedBoot) => {
  const res = await t.call(t.owner, 'POST', '/apps', {
    platform: 'macos',
    identifier: 'com.acme.mac',
    credentialId: t.iosCredential,
    repositoryId: t.repositoryId,
    name: 'Mac',
  });
  assert.equal(res.status, 201, res.text);
  const id = res.body.app.id as string;
  await t.db.execute('UPDATE apps SET store_app_id = ? WHERE id = ?', ['1234567890', id]);
  return id;
};

// ----- the switch, the rights, Google Play -------------------------------------------------------------------------------

withBoot(
  'with the draft switch off both routes answer 409 store_draft_disabled and no store is reached',
  async (b) => {
    const app = await b.t.addApp('ios');
    for (const res of [
      await b.preview(app, { versionString: '3.2' }),
      await b.rename(app, { versionString: '3.2', confirmHash: HASH }),
    ]) {
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'store_draft_disabled');
    }
    assert.equal(b.store.ios.reads + b.store.ios.renames.length, 0);
    assert.equal(b.built.length, 0);
  },
  { draft: { enabled: false } },
);

withBoot('viewers and members get 403 on both routes, outsiders 404', async (b) => {
  const app = await b.t.addApp('ios');
  for (const role of ['viewer', 'member'] as const) {
    const cookie = await b.t.addMember(role);
    assert.equal((await b.preview(app, { versionString: '3.2' }, cookie)).status, 403);
    assert.equal(
      (await b.rename(app, { versionString: '3.2', confirmHash: HASH }, cookie)).status,
      403,
    );
  }
  assert.equal(b.built.length, 0);
});

withBoot('Google Play has no versions to rename', async (b) => {
  const app = await b.t.addApp('android');
  const res = await b.preview(app, { versionString: '3.2' });
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'not_supported');
  assert.equal(b.built.length, 0);
});

// ----- preview ----------------------------------------------------------------------------------------------------------

withBoot('the preview names the version that would be renamed and writes nothing', async (b) => {
  const app = await b.t.addApp('ios');
  const res = await b.preview(app, { versionString: '3.2' });
  assert.equal(res.status, 200, res.text);
  const p = res.body.preview;
  assert.deepEqual(p.version, { versionString: '3.1.9', state: 'PREPARE_FOR_SUBMISSION' });
  assert.equal(p.checks.canRename, true);
  assert.match(p.confirmHash, /^[0-9a-f]{64}$/);
  assert.equal(p.reversible, true);
  assert.equal(b.store.ios.renames.length, 0);
});

withBoot('checks block what the store would refuse; the hash is withheld', async (b) => {
  const app = await b.t.addApp('ios');
  const ask = async (versionString: string) =>
    (await b.preview(app, { versionString })).body.preview;
  for (const [asked, code] of [
    ['v3.2', 'invalid_version'],
    ['3.1.9', 'unchanged'],
    ['3.1.1', 'version_exists'],
    ['3.1.0', 'not_higher'],
  ] as const) {
    const p = await ask(asked);
    assert.deepEqual(codes(p.checks.blocking), [code], asked);
    assert.equal(p.confirmHash, null);
  }
  // A name the version itself has is not "existing elsewhere": renaming 3.1.9 to 3.1.10 is fine.
  assert.equal((await ask('3.1.10')).checks.canRename, true);
  b.store.ios.versions = b.store.ios.versions.filter((v) => !v.editable);
  const none = await ask('3.2');
  assert.deepEqual(codes(none.checks.blocking), ['no_editable_version']);
  assert.equal(none.version, null);
  b.store.ios.versions.push(
    row('d1', '3.2', 'PREPARE_FOR_SUBMISSION'),
    row('d2', '3.3', 'REJECTED'),
  );
  assert.deepEqual(codes((await ask('3.4')).checks.blocking), ['several_editable_versions']);
  assert.equal(b.store.ios.renames.length, 0);
});

withBoot(
  'the rename judges a name by the same bar as the create: an old 115.1 beside the live 2.0.1 does not refuse 2.0.2',
  async (b) => {
    const app = await b.t.addApp('ios');
    const april = Date.UTC(2026, 3, 28);
    const nov = Date.UTC(2026, 10, 5);
    b.store.ios.versions = [
      row('v115', '115.1', 'REPLACED_WITH_NEW_VERSION'),
      row('v201', '2.0.1', 'READY_FOR_DISTRIBUTION'),
      row('d1', '2.0.2', 'PREPARE_FOR_SUBMISSION'),
    ];
    for (const [version, status, raw, at] of [
      ['115.1', null, 'REPLACED_WITH_NEW_VERSION', april],
      ['2.0.1', 'live', 'READY_FOR_DISTRIBUTION', nov],
    ] as const)
      await b.t.db.execute(
        `INSERT INTO app_releases (id, app_id, workspace_id, platform, version, track, build, status, raw_state, details_json, store_updated_at, synced_at)
         VALUES (?, ?, ?, 'ios', ?, '', NULL, ?, ?, '{}', ?, 5)`,
        [`rel-${version}`, app, b.t.workspaceId, version, status, raw, at],
      );
    const ask = async (versionString: string) =>
      (await b.preview(app, { versionString })).body.preview;
    assert.equal((await ask('2.0.3')).checks.canRename, true);
    const low = await ask('1.9');
    assert.deepEqual(codes(low.checks.blocking), ['not_higher']);
    assert.match(low.checks.blocking[0].message, /higher than 2\.0\.1,/);
    assert.doesNotMatch(low.checks.blocking[0].message, /115\.1/);
  },
);

// ----- rename -----------------------------------------------------------------------------------------------------------

withBoot(
  'rename patches the editable version once, audits ids, and releases the claim',
  async (b) => {
    const app = await b.t.addApp('ios');
    const done = await b.previewAndRename(app, '3.2');
    assert.equal(done.rename.status, 200, done.rename.text);
    const r = done.rename.body.result;
    assert.deepEqual(r.version, {
      id: 'v-draft',
      versionString: '3.2',
      state: 'PREPARE_FOR_SUBMISSION',
      was: '3.1.9',
    });
    assert.equal(r.confirmedByReread, false);
    assert.deepEqual(b.store.ios.renames, [{ id: 'v-draft', versionString: '3.2' }]);
    assert.equal(await b.t.claim(app), undefined);
    const audit = await b.t.audit('store.version_%');
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.action, 'store.version_renamed');
    assert.equal(audit[0]?.detail.versionId, 'v-draft');
    assert.equal(audit[0]?.detail.from, '3.1.9');
    assert.equal(audit[0]?.detail.versionString, '3.2');
    assert.equal(audit[0]?.detail.hash, done.preview.body.preview.confirmHash);
    // The old hash no longer fits: the version is already named so.
    const again = await b.rename(app, {
      versionString: '3.2',
      confirmHash: done.preview.body.preview.confirmHash,
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'blocked');
    assert.equal(b.store.ios.renames.length, 1);
  },
);

withBoot('macOS renames the macOS version of the record', async (b) => {
  const app = await macApp(b.t);
  const done = await b.previewAndRename(app, '3.2');
  assert.equal(done.rename.status, 200, done.rename.text);
  assert.equal(b.built.at(-1)?.platform, 'macos');
  assert.equal(b.store.macos.renames.length, 1);
  assert.equal(b.store.ios.renames.length, 0);
});

withBoot('a hash of another request is refused; a malformed one is a 400', async (b) => {
  const app = await b.t.addApp('ios');
  const p = await b.preview(app, { versionString: '3.2' });
  const other = await b.rename(app, {
    versionString: '3.3',
    confirmHash: p.body.preview.confirmHash,
  });
  assert.equal(other.status, 409);
  assert.equal(other.body.error, 'state_changed');
  assert.equal((await b.rename(app, { versionString: '3.2', confirmHash: 'nope' })).status, 400);
  assert.equal(b.store.ios.renames.length, 0);
  assert.equal(await b.t.claim(app), undefined);
});

withBoot(
  'versions that changed since the preview write nothing and come back as a new preview',
  async (b) => {
    const app = await b.t.addApp('ios');
    const p = await b.preview(app, { versionString: '3.2' });
    b.store.ios.beforeNextRead = () => {
      b.store.ios.versions.push(row('v-rev', '3.1.5', 'IN_REVIEW'));
    };
    const res = await b.rename(app, {
      versionString: '3.2',
      confirmHash: p.body.preview.confirmHash,
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'state_changed');
    assert.ok(res.body.preview);
    assert.equal(b.store.ios.renames.length, 0);
    assert.equal(await b.t.claim(app), undefined);
  },
);

withBoot("Apple's refusal is an error, audited, with the claim released", async (b) => {
  const app = await b.t.addApp('ios');
  b.store.ios.behavior = {
    kind: 'refuse',
    error: new StoreError('appstoreconnect', 'invalid_input', 'not editable', 409),
  };
  const done = await b.previewAndRename(app, '3.2');
  assert.ok(done.rename.status >= 400);
  assert.equal(b.store.ios.renames.length, 1);
  assert.equal(await b.t.claim(app), undefined);
  const audit = await b.t.audit('store.version_%');
  assert.equal(audit[0]?.action, 'store.version_rename_failed');
});

withBoot('a lost answer: the versions are read back (applied), never sent again', async (b) => {
  const app = await b.t.addApp('ios');
  b.store.ios.behavior = { kind: 'unknown', applied: true };
  const done = await b.previewAndRename(app, '3.2');
  assert.equal(done.rename.status, 200, done.rename.text);
  assert.equal(done.rename.body.result.confirmedByReread, true);
  assert.equal(b.store.ios.renames.length, 1);
  assert.equal(await b.t.claim(app), undefined);
});

withBoot(
  'a lost answer the store does not show is unknown until a preview reads the store',
  async (b) => {
    const app = await b.t.addApp('ios');
    b.store.ios.behavior = { kind: 'unknown', applied: false };
    const done = await b.previewAndRename(app, '3.2');
    assert.equal(done.rename.status, 409);
    assert.equal(done.rename.body.error, 'outcome_unknown');
    assert.equal((await b.t.claim(app))?.status, 'unknown');
    b.store.ios.behavior = { kind: 'ok' };
    const blocked = await b.rename(app, {
      versionString: '3.2',
      confirmHash: done.preview.body.preview.confirmHash,
    });
    assert.equal(blocked.body.error, 'outcome_unknown');
    assert.equal(b.store.ios.renames.length, 1);
    assert.equal((await b.preview(app, { versionString: '3.2' })).status, 200);
    assert.equal(await b.t.claim(app), undefined);
  },
);
