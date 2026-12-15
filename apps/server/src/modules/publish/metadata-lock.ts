import { computeMetadataLock, type MetadataLock, OPEN_METADATA } from '@kiln/core';
import type { Sql } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import type { ManagedApp } from '../../services/apps.ts';
import { type Failure, failure } from '../../services/repositories.ts';

/**
 * Asks the store whether the app has an editable version now: true (one exists), false (none), null (the store could not be asked,
 * so nothing is known). Only asked when the stored state says "locked" (see `metadataLock`).
 */
export type StoreEditableCheck = (
  app: Pick<ManagedApp, 'id' | 'platform'>,
) => Promise<boolean | null>;

export type LiveLockCheck = { editable: StoreEditableCheck; now: () => number };

/** How long an answer of the store is reused for one app: a version that was just created must not wait long, a found one may. */
const FOUND_MS = 30_000;
const NONE_MS = 5_000;
const asked = new Map<string, { at: number; editable: boolean }>();

/** Forgets what the store said (tests). */
export function forgetLiveLockAnswers(): void {
  asked.clear();
}

async function storeHasEditable(
  live: LiveLockCheck,
  app: Pick<ManagedApp, 'id' | 'platform'>,
): Promise<boolean> {
  const known = asked.get(app.id);
  const at = live.now();
  if (known && at - known.at < (known.editable ? FOUND_MS : NONE_MS)) return known.editable;
  // A store that cannot be asked changes nothing: the stored answer stands, and nothing is remembered.
  const answer = await live.editable(app).catch(() => null);
  if (answer === null) return false;
  asked.set(app.id, { at, editable: answer });
  return answer;
}

/**
 * ONE answer to "may the listing of this app still be changed?", from STORED state (`app_releases` as of the last sync).
 * Apple locks the metadata of a version once it is released, in review or approved; with no editable version the listing is
 * locked until a new version is prepared. Google Play never locks: a listing edit is a draft that is always editable. An app
 * that was never synced is open. See docs/api/staged-changes.md ("Locked versions").
 *
 * With `live`, a stored "locked" is checked against the store before it is believed: a version made since the last sync (in the
 * stepper or in App Store Connect) is not in the stored state yet, and refusing it for a stale snapshot is wrong. Only a refusal
 * costs a store read; an open app never does. When the store cannot be asked the stored answer stands.
 */
export async function metadataLock(
  sql: Sql,
  workspaceId: string,
  app: Pick<ManagedApp, 'id' | 'platform'>,
  live?: LiveLockCheck,
): Promise<MetadataLock> {
  const stored = await storedLock(sql, workspaceId, app);
  if (!stored.locked || live === undefined) return stored;
  return (await storeHasEditable(live, app)) ? OPEN_METADATA : stored;
}

async function storedLock(
  sql: Sql,
  workspaceId: string,
  app: Pick<ManagedApp, 'id' | 'platform'>,
): Promise<MetadataLock> {
  const rows = await sql.query(
    'SELECT version, status, store_updated_at, released_at FROM app_releases WHERE app_id = ? AND workspace_id = ?',
    [app.id, workspaceId],
  );
  return computeMetadataLock(
    app.platform,
    rows.map((r) => ({
      version: String(r.version),
      status: r.status === null || r.status === undefined ? null : String(r.status),
      storeUpdatedAt:
        r.store_updated_at === null || r.store_updated_at === undefined
          ? null
          : Number(r.store_updated_at),
      releasedAt:
        r.released_at === null || r.released_at === undefined ? null : Number(r.released_at),
    })),
  );
}

/** The refusal for staging or pushing a listing on a locked app (409 `metadata_locked`), or undefined when it is open. */
export async function metadataLockedFailure(
  sql: Sql,
  workspaceId: string,
  app: Pick<ManagedApp, 'id' | 'platform'>,
  live?: LiveLockCheck,
): Promise<Failure | undefined> {
  const lock = await metadataLock(sql, workspaceId, app, live);
  if (!lock.locked) return undefined;
  return failure(
    409,
    'metadata_locked',
    `Version ${lock.liveVersion ?? ''} is ${lock.reason === 'in_review' || lock.reason === 'approved' ? 'waiting in App Review' : 'live'} and its listing can no longer be changed. Prepare a new version first, then stage the change.`,
    {
      reason: lock.reason,
      liveVersion: lock.liveVersion,
      ...coded('staged.metadataLocked', { version: lock.liveVersion ?? '' }),
    },
  );
}
