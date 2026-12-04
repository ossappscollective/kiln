import {
  type StoreVersionRow,
  VersionDriftError,
  type VersionListState,
  VersionOutcomeUnknownError,
  type VersionRenameResult,
} from '@kiln/connectors';
import { createReleaseRules, type Platform, sameVersion, versionBarOf } from '@kiln/core';
import { coded } from '../../i18n/problem.ts';
import { getApp, type ManagedApp } from '../../services/apps.ts';
import { emitCacheEvent } from '../../services/cache-registry.ts';
import { type Failure, failure } from '../../services/repositories.ts';
import { storeFor } from '../reviews/sync.ts';
import { connect } from './store-draft.ts';
import {
  type Actor,
  audit,
  clearUnknown,
  factsOf,
  type KnownTime,
  knownTimesOf,
  mapped,
  markUnknown,
  RENAME_ACTION,
  ready,
  releaseClaim,
  sha,
  takeClaim,
  VERSION_PURPOSE,
  type VersionCheck,
  type VersionContext,
  VersionTimeout,
  versionDisabledFailure,
  withConnector,
} from './store-version.ts';

/**
 * RENAMING the editable App Store version (docs/api/store-version.md, "Rename"): a version made with the wrong number no longer
 * matches its build. `PATCH /v1/appStoreVersions/{id}` with `versionString`. A STORE WRITE, and a reversible one (a version that can be
 * edited can be renamed again). Gated and guarded like the create it sits next to (docs/adr/0031-create-app-store-version.md): the
 * draft-write switch, `store.push_draft`, a preview and a hash, a re-read of the store right before the write, one write in flight per
 * app and platform (the claim of the draft push), never retried.
 *
 * Refused (checks): no editable version, several, a string that is not one to three dotted numbers, one that is already the name, one
 * another version already has, one that is not higher than every version that cannot be edited. Only the version string is sent: not the
 * build, not the text, not the release type. A lost answer: the versions are read back (`confirmedByReread`) or `409 outcome_unknown`.
 */

export type RenameInput = { versionString: string };

export type RenameChecks = {
  blocking: VersionCheck[];
  warnings: VersionCheck[];
  canRename: boolean;
};

const label = (v: StoreVersionRow) => `${v.versionString ?? v.id} (${v.state || 'state unknown'})`;

/** The ONE version a rename is for: the editable one. Null when there is none or several (a check says which). */
export function renameTarget(state: VersionListState): StoreVersionRow | null {
  const editable = state.versions.filter((v) => v.editable);
  return editable.length === 1 ? (editable[0] as StoreVersionRow) : null;
}

/**
 * The refusals of a rename. The string is judged by the rule of the create (`createReleaseRules`, @kiln/core) against every version
 * except the one being renamed: it may not exist elsewhere and has to be higher than the newest version that cannot be edited.
 */
export function evaluateRename(
  request: RenameInput,
  state: VersionListState,
  known: readonly KnownTime[] = [],
): RenameChecks {
  const blocking: VersionCheck[] = [];
  const editable = state.versions.filter((v) => v.editable);
  const wanted = request.versionString;
  if (editable.length === 0) {
    blocking.push({
      code: 'no_editable_version',
      message:
        'There is no version in App Store Connect that can be edited, so there is nothing to rename. A version that is in review or live keeps its number.',
    });
  } else if (editable.length > 1) {
    blocking.push({
      code: 'several_editable_versions',
      message: `${editable.length} versions can be edited (${editable.map(label).join(', ')}). Rename is for one: remove the others in App Store Connect.`,
    });
  }
  const target = renameTarget(state);
  const others = state.versions.filter((v) => v !== target);
  // The same facts as the create (`factsOf`, `versionBarOf`): the bar is not an old stale version's number.
  const facts = factsOf(others, known).map((f) => ({ ...f, editable: false }));
  const rules = createReleaseRules(wanted, facts);
  const reasons = rules.ok ? [] : rules.reasons;
  for (const reason of reasons) {
    if (reason === 'invalid_version') {
      blocking.push({
        code: 'invalid_version',
        message:
          'A version is one to three numbers separated by periods, for example 3.1.2. Letters, a leading "v" and suffixes are not allowed.',
      });
    } else if (reason === 'version_exists') {
      const same = others.filter(
        (v) => v.versionString !== null && sameVersion(v.versionString, wanted),
      );
      blocking.push({
        code: 'version_exists',
        message: `Version ${label((same[0] ?? others[0]) as StoreVersionRow)} already exists in App Store Connect.`,
      });
    } else if (reason === 'not_higher') {
      blocking.push({
        code: 'not_higher',
        message: `The version must be higher than ${versionBarOf(facts).version}, the newest version in App Store Connect that is live or on its way.`,
      });
    }
  }
  if (target !== null && target.versionString === wanted) {
    blocking.push({ code: 'unchanged', message: `The version is already named ${wanted}.` });
  }
  return { blocking, warnings: [], canRename: blocking.length === 0 };
}

/** What the person confirms: this app, the version to rename and the name asked for, and the versions the store lists as they were read. */
export function renameConfirmHash(input: {
  workspaceId: string;
  app: { id: string; platform: Platform };
  request: RenameInput;
  state: VersionListState;
}): string {
  const target = renameTarget(input.state);
  return sha(
    JSON.stringify({
      v: 1,
      op: 'rename',
      workspaceId: input.workspaceId,
      appId: input.app.id,
      platform: input.app.platform,
      versionId: target?.id ?? null,
      versionString: input.request.versionString,
      versions: input.state.versions
        .map((v) => `${v.id}|${v.versionString ?? ''}|${v.state}`)
        .sort(),
    }),
  );
}

const requestOf = (input: RenameInput): RenameInput => ({
  versionString: input.versionString.trim(),
});

const NOTE =
  'Changes the version number of the editable version in App Store Connect. Nothing else is changed and nothing is submitted. It can be renamed again while it can still be edited.';

export type RenamePreview = {
  app: { id: string; name: string; platform: Platform; store: string };
  request: { versionString: string };
  /** The version that would be renamed (null: there is none, or several). */
  version: { versionString: string | null; state: string } | null;
  versions: { versionString: string | null; state: string; editable: boolean }[];
  checks: RenameChecks;
  /** Null while a check blocks. */
  confirmHash: string | null;
  /** Always true: the version can be renamed again while it can be edited. */
  reversible: true;
  note: string;
};

const viewOf = (app: ManagedApp) => ({
  id: app.id,
  name: app.name,
  platform: app.platform,
  store: storeFor(app.platform),
});

function previewOf(
  workspaceId: string,
  app: ManagedApp,
  request: RenameInput,
  state: VersionListState,
  known: readonly KnownTime[],
): RenamePreview {
  const checks = evaluateRename(request, state, known);
  const target = renameTarget(state);
  return {
    app: viewOf(app),
    request: { versionString: request.versionString },
    version: target === null ? null : { versionString: target.versionString, state: target.state },
    versions: state.versions.map((v) => ({
      versionString: v.versionString,
      state: v.state,
      editable: v.editable,
    })),
    checks,
    confirmHash: checks.canRename ? renameConfirmHash({ workspaceId, app, request, state }) : null,
    reversible: true,
    note: NOTE,
  };
}

/** `POST .../store-version/rename/preview`: reads the versions of the platform and shows what would be renamed and what stands in the way. Writes nothing. */
export async function previewRename(
  ctx: VersionContext,
  input: RenameInput & { workspaceId: string; appId: string; actor: Actor },
): Promise<{ ok: true; preview: RenamePreview } | Failure> {
  if (!ctx.versionEnabled) return versionDisabledFailure();
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const unsupported = ready(app);
  if (unsupported) return unsupported;
  const request = requestOf(input);
  const known = await knownTimesOf(ctx.db, input.workspaceId, app);
  const connected = await connect(ctx, input.workspaceId, app, input.actor, VERSION_PURPOSE);
  if (!connected.ok) return connected;
  const { connection } = connected;
  let state: VersionListState;
  try {
    state = await withConnector(ctx, connection.input, (c) => c.readVersions());
  } catch (error) {
    if (error instanceof VersionTimeout)
      return failure(
        504,
        'timeout',
        'The store did not answer in time. Nothing was changed.',
        coded('store.noAnswerNothingChanged'),
      );
    return mapped(error, connection.secret).failure;
  }
  await clearUnknown(ctx.db, app);
  return { ok: true, preview: previewOf(input.workspaceId, app, request, state, known) };
}

export type RenameResult = {
  app: { id: string; name: string; platform: Platform; store: string };
  version: { id: string | null; versionString: string; state: string; was: string | null };
  /** Always true: the version can be renamed again while it can be edited. */
  reversible: true;
  /** True when the store did not answer and reading it back showed the new name. */
  confirmedByReread: boolean;
  renamedAt: number;
  note: string;
};

/**
 * `POST .../store-version/rename`: re-reads the versions, checks they are still what `confirmHash` was made from and that nothing blocks,
 * writes once. Never retried.
 */
export async function applyRename(
  ctx: VersionContext,
  input: RenameInput & {
    workspaceId: string;
    appId: string;
    confirmHash: string;
    actor: Actor;
  },
): Promise<{ ok: true; result: RenameResult } | Failure> {
  if (!ctx.versionEnabled) return versionDisabledFailure();
  const { db } = ctx;
  const app = await getApp(db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const unsupported = ready(app);
  if (unsupported) return unsupported;
  const request = requestOf(input);
  const known = await knownTimesOf(db, input.workspaceId, app);
  const taken = await takeClaim(
    ctx,
    { workspaceId: input.workspaceId, app, actor: input.actor },
    RENAME_ACTION,
  );
  if (!taken.ok) return taken;
  const claim = taken.claim;
  const stop = async (f: Failure): Promise<Failure> => {
    await releaseClaim(db, claim);
    return f;
  };
  const connected = await connect(ctx, input.workspaceId, app, input.actor, VERSION_PURPOSE);
  if (!connected.ok) return stop(connected);
  const { connection } = connected;

  let accepted: { state: VersionListState; target: StoreVersionRow } | undefined;
  let blocked: RenameChecks | undefined;
  let renamed: VersionRenameResult | undefined;
  let unknown: { cause: string } | undefined;

  const succeed = async (
    target: StoreVersionRow,
    version: RenameResult['version'],
    reread: boolean,
    cause?: string,
  ): Promise<{ ok: true; result: RenameResult }> => {
    const at = ctx.now();
    await db.transaction(async (tx) => {
      await audit(
        ctx,
        input,
        app,
        'store.version_renamed',
        {
          versionId: target.id,
          ...(target.versionString !== null ? { from: target.versionString } : {}),
          versionString: request.versionString,
          confirmedByReread: reread,
          ...(cause ? { cause } : {}),
        },
        tx,
      );
    });
    await releaseClaim(db, claim);
    // The version of the store has another name: the readiness, the candidates and the notes history read it.
    emitCacheEvent('release_changed', { workspaceId: input.workspaceId, appId: app.id });
    return {
      ok: true,
      result: {
        app: viewOf(app),
        version,
        reversible: true,
        confirmedByReread: reread,
        renamedAt: at,
        note: 'The version was renamed. Sync this app to see it everywhere. Nothing was submitted.',
      },
    };
  };

  try {
    renamed = await withConnector(ctx, connection.input, (connector) => {
      if (!connector.renameVersion) throw new Error('This connector cannot rename a version.');
      return connector.renameVersion({
        versionString: request.versionString,
        guard: (current) => {
          const checks = evaluateRename(request, current, known);
          if (!checks.canRename) {
            blocked = checks;
            return null;
          }
          const target = renameTarget(current);
          const same =
            renameConfirmHash({ workspaceId: input.workspaceId, app, request, state: current }) ===
            input.confirmHash;
          if (!same || target === null) return null;
          accepted = { state: current, target };
          return target.id;
        },
      });
    });
  } catch (error) {
    if (error instanceof VersionDriftError) {
      if (blocked) {
        await audit(ctx, input, app, 'store.version_rename_failed', {
          code: 'blocked',
          outcome: 'refused',
          blocking: blocked.blocking.map((b) => b.code).slice(0, 10),
        });
        await releaseClaim(db, claim);
        return failure(
          409,
          'blocked',
          'Something stands in the way of renaming this version, so nothing was changed. See `checks`.',
          { checks: blocked, ...coded('publish.blocked.versionRename') },
        );
      }
      await audit(ctx, input, app, 'store.version_rename_failed', {
        code: 'state_changed',
        outcome: 'refused',
      });
      await releaseClaim(db, claim);
      return failure(
        409,
        'state_changed',
        'The versions in App Store Connect changed since this was previewed, so nothing was renamed. Review the new preview and confirm it.',
        {
          preview: previewOf(input.workspaceId, app, request, error.current, known),
          ...coded('publish.versionRenameChanged'),
        },
      );
    }
    if (error instanceof VersionOutcomeUnknownError || error instanceof VersionTimeout) {
      unknown = { cause: error instanceof VersionTimeout ? 'timeout' : 'network' };
    } else {
      const m = mapped(error, connection.secret);
      await audit(ctx, input, app, 'store.version_rename_failed', {
        code: m.code,
        outcome: 'failed',
      });
      await releaseClaim(db, claim);
      return m.failure;
    }
  }

  if (renamed && accepted) {
    return succeed(
      accepted.target,
      {
        id: renamed.version?.id ?? accepted.target.id,
        versionString: renamed.version?.versionString ?? request.versionString,
        state: renamed.version?.state || accepted.target.state,
        was: accepted.target.versionString,
      },
      false,
    );
  }

  // ----- an unknown outcome is checked, not sent again
  const cause = unknown?.cause ?? 'unknown';
  let current: VersionListState | undefined;
  try {
    current = await withConnector(ctx, connection.input, (c) => c.readVersions());
  } catch {
    current = undefined;
  }
  if (current !== undefined && accepted !== undefined) {
    const { target } = accepted;
    const now = current.versions.find((v) => v.id === target.id);
    if (now !== undefined && now.versionString === request.versionString) {
      return succeed(
        target,
        {
          id: now.id,
          versionString: request.versionString,
          state: now.state,
          was: target.versionString,
        },
        true,
        cause,
      );
    }
  }
  await markUnknown(db, claim);
  await audit(ctx, input, app, 'store.version_rename_failed', {
    code: cause,
    outcome: 'unknown',
    readBack: current === undefined ? 'failed' : 'not_shown',
  });
  return failure(
    409,
    'outcome_unknown',
    'It is not known whether the version was renamed: App Store Connect did not answer in a way that says. Look at the app in App Store Connect, then preview again. Nothing is renamed until you confirm a new preview.',
    coded('publish.unknown.versionRename'),
  );
}
