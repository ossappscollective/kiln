import { randomUUID } from 'node:crypto';
import {
  AppStoreConnectConnector,
  appleScope,
  type CurrentVersionRelease,
  connectorFactory,
  fetchCurrentVersionRelease,
  GooglePlayConnector,
  isPlayPackageName,
  redactSecrets,
  type StoreBuild,
  type StoreConnector,
  type StoreConnectorInput,
  StoreError,
  StoreRateLimitError,
  type StoreVersion,
  secretStrings,
} from '@kiln/connectors';
import {
  type ActorType,
  byFamily,
  compareBuildNumbers,
  type DateSource,
  SYNC_ERROR_MAX_CHARS as MAX_ERROR_LENGTH,
  needsStoreAppId,
  newestMadeFirst,
  PLATFORM_META,
  PLATFORMS,
  type Platform,
  parsePlatform,
  platformLabel,
  type ReleaseState,
  releaseDay,
  type StoreCredentialKind,
  supports,
} from '@kiln/core';
import { type Database, mapOrNull, oneOf, type Row, type Sql } from '@kiln/db';
import { coded, messageCoding } from '../i18n/problem.ts';
import { enqueue, type JobHandler } from '../jobs.ts';
import { deleteAiData } from '../modules/ai/ai-suggestions.ts';
import { deleteAnalyticsData } from '../modules/analytics/store.ts';
import { deleteAsoData } from '../modules/aso/data.ts';
import { deleteProposalStates } from '../modules/listing/asset-proposal.ts';
import { deleteListingData, syncListing } from '../modules/listing/live.ts';
import { recordAppliedChangeSets } from '../modules/listing/repo.ts';
import { deleteAppRuns } from '../modules/publish/publish-runs.ts';
import { datedLinks } from '../modules/release-links/store.ts';
import { deleteReviewData } from '../modules/reviews/service.ts';
import { deleteAppAppearance } from './app-appearance.ts';
import { deleteAppIcon } from './app-icon-store.ts';
import { deleteAppListingSettings } from './app-listing-settings.ts';
import { deleteAppReleaseSettings } from './app-release-settings.ts';
import { recordAudit } from './audit.ts';
import { emitCacheEvent } from './cache-registry.ts';
import { useCredentialSecret } from './credentials.ts';
import { recordSyncEvents, releaseStatusChanges } from './events.ts';
import { jobProgress, reportFailure, sourceOf } from './job-progress.ts';
import { type Failure, failure, type Outcome } from './repositories.ts';

type Actor = { type: ActorType; id: string };

export const APP_SYNC_QUEUE = 'app.sync';
export const DEFAULT_SYNC_TIMEOUT_MS = 60_000;

/** The credential kind each platform needs (from the platform table in @kiln/core). */
export const credentialKindFor: Readonly<Record<Platform, StoreCredentialKind>> = {
  ios: PLATFORM_META.ios.credentialKind,
  macos: PLATFORM_META.macos.credentialKind,
  android: PLATFORM_META.android.credentialKind,
};

// ---------------------------------------------------------------------------------------------
// Connectors

export type { StoreConnectorInput };

/** Builds the read-only store connector for one app. Replaced by a fake in tests. */
export type StoreConnectorFactory = (input: StoreConnectorInput) => StoreConnector;

export const defaultStoreConnectorFactory: StoreConnectorFactory = connectorFactory<StoreConnector>(
  {
    app_store_connect: (input) =>
      AppStoreConnectConnector.fromSecret(input.secret, {
        fetch: input.fetch,
        platform: appleScope(input),
      }),
    google_play: (input) =>
      new GooglePlayConnector({
        serviceAccount: input.secret,
        packages: [input.identifier],
        fetch: input.fetch,
      }),
  },
);

/** What the sync services need. Built once in createApp (and in index.ts for the worker). */
export type AppsContext = {
  db: Database;
  masterKey: Buffer;
  now: () => number;
  connectorFactory: StoreConnectorFactory;
  /** Longest one sync may take. Default 60 seconds. */
  timeoutMs: number;
  /** The public iTunes lookup of the current App Store version (its release date). Null or absent: off (tests); production passes the real one. */
  currentVersionLookup?: CurrentVersionLookup | null;
};

/** What a lookup of the version on sale answers (the connector's `fetchCurrentVersionRelease`; a fake in tests). */
export type CurrentVersionLookup = (input: {
  appStoreId: string;
  country: string;
  platform?: 'ios' | 'macos';
  fetch?: typeof fetch;
}) => Promise<CurrentVersionRelease | undefined>;

export const defaultCurrentVersionLookup: CurrentVersionLookup = (input) =>
  fetchCurrentVersionRelease(input);

/** The storefront whose lookup dates the current version (the one the store-wide rating reads too). */
const LOOKUP_COUNTRY = 'US';

// ---------------------------------------------------------------------------------------------
// Rows

export type ManagedApp = {
  id: string;
  name: string;
  platform: Platform;
  identifier: string;
  storeAppId: string | null;
  credentialId: string;
  repositoryId: string | null;
  createdAt: number;
  lastSyncedAt: number | null;
  lastSyncAttemptAt: number | null;
  lastSyncError: string | null;
  /**
   * The stable code of `lastSyncError` and the values its sentence needs (docs/i18n-server.md): the web app shows
   * `errors:<code>` in the person's language and `lastSyncError` (English) when the code is null or unknown. Both are null for a note
   * written before codes existed, and for a failure that has no code.
   */
  lastSyncErrorCode: string | null;
  lastSyncErrorParams: Record<string, string | number | boolean | null> | null;
  /**
   * Whether the tool holds an icon for the app right now (app-icons.ts). A hint for the UI, not a
   * promise: `GET .../icon` is the truth.
   */
  hasIcon: boolean;
  /**
   * The URL to show the icon from, or null when the last look found none and the next look is
   * not due (so the UI does not ask for nothing). Ends in `?v=<etag>` when an icon is held.
   */
  iconUrl: string | null;
};

export type AppRelease = {
  id: string;
  appId: string;
  platform: Platform;
  version: string;
  track: string | null;
  build: string | null;
  status: ReleaseState | null;
  rawState: string;
  rolloutFraction: number | null;
  versionCodes: string[] | null;
  storeUpdatedAt: number | null;
  /** When this server first saw the release in its current state: when a sync noticed it, not when it went out. */
  statusSince: number | null;
  /** A real release date the store API gave (an App Store phased release's start, the iTunes lookup's date of the current version). Null: it gave none. */
  releasedAt: number | null;
  /**
   * The day the release went out and where that came from (`releaseDay`): the store's `releasedAt`, else the date of the linked git tag, else the
   * day this server first saw it live (`approximate`). Null for a release that is not live or rolling out.
   */
  date: ReleaseDated | null;
  /**
   * Google Play: when this server sent the release to Google (a release started from here, in the last 7 days, for these version
   * codes in this track). Google Play does not report the review state through its API, so this is all that is known: a release
   * read as live or rolling out may still be waiting for Google's review. Null for everything else.
   */
  sentForReviewAt?: number | null;
  syncedAt: number;
};

const toApp = (r: Row): ManagedApp => ({
  id: String(r.id),
  name: String(r.name),
  platform: oneOf(r.platform, PLATFORMS, 'platform'),
  identifier: String(r.identifier),
  storeAppId: mapOrNull(r.store_app_id, String),
  credentialId: String(r.credential_id),
  repositoryId: mapOrNull(r.repository_id, String),
  createdAt: Number(r.created_at),
  lastSyncedAt: mapOrNull(r.last_synced_at, Number),
  lastSyncAttemptAt: mapOrNull(r.last_sync_attempt_at, Number),
  lastSyncError: mapOrNull(r.last_sync_error, String),
  lastSyncErrorCode: mapOrNull(r.last_sync_error_code, String),
  lastSyncErrorParams: parsedParams(r.last_sync_error_params),
  ...iconHint(r),
});

/** The stored JSON parameters of a failure note, or null when there are none or the text is not a JSON object. */
function parsedParams(raw: unknown): ManagedApp['lastSyncErrorParams'] {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as NonNullable<ManagedApp['lastSyncErrorParams']>)
      : null;
  } catch {
    return null;
  }
}

/** The icon hint of an app row joined with its app_icons row (the columns of APP_COLUMNS). */
function iconHint(r: Row): { hasIcon: boolean; iconUrl: string | null } {
  const base = `/api/workspaces/${String(r.workspace_id)}/apps/${String(r.id)}/icon`;
  if (r.icon_has !== null && r.icon_has !== undefined && Number(r.icon_has) === 1) {
    return {
      hasIcon: true,
      iconUrl: r.icon_etag ? `${base}?v=${encodeURIComponent(String(r.icon_etag))}` : base,
    };
  }
  // No row: a look has not happened yet. A row without an image: look again only when its backoff is over.
  const waiting =
    r.icon_backoff !== null && r.icon_backoff !== undefined && Number(r.icon_backoff) > Date.now();
  return {
    hasIcon: false,
    iconUrl: r.icon_checked === null || r.icon_checked === undefined || !waiting ? base : null,
  };
}

type Details = { versionCodes?: string[]; rolloutFraction?: number };

const parseDetails = (raw: unknown): Details => {
  if (typeof raw !== 'string') return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Details) : {};
  } catch {
    return {};
  }
};

/** The day a release went out, where it came from, and whether it is only the day Kiln first saw it (`first_seen`). */
export type ReleaseDated = { day: string; source: DateSource; approximate: boolean };

const toRelease = (r: Row): AppRelease => {
  const details = parseDetails(r.details_json);
  return {
    id: String(r.id),
    appId: String(r.app_id),
    platform: oneOf(r.platform, PLATFORMS, 'platform'),
    version: String(r.version),
    track: String(r.track ?? '') === '' ? null : String(r.track),
    build: mapOrNull(r.build, String),
    status: mapOrNull(r.status, String) as ReleaseState | null,
    rawState: String(r.raw_state),
    rolloutFraction: typeof details.rolloutFraction === 'number' ? details.rolloutFraction : null,
    versionCodes: Array.isArray(details.versionCodes) ? details.versionCodes.map(String) : null,
    storeUpdatedAt: mapOrNull(r.store_updated_at, Number),
    statusSince: mapOrNull(r.status_since, Number),
    releasedAt: mapOrNull(r.released_at, Number),
    date: null,
    syncedAt: Number(r.synced_at),
  };
};

// The repository id reads null when that repository has been disconnected since.
const APP_COLUMNS = `a.id, a.name, a.platform, a.identifier, a.store_app_id, a.credential_id,
  (SELECT r.id FROM repositories r WHERE r.id = a.repository_id AND r.workspace_id = a.workspace_id)
    AS repository_id,
  a.created_at, a.last_synced_at, a.last_sync_attempt_at, a.last_sync_error, a.last_sync_error_code,
  a.last_sync_error_params, a.workspace_id,
  CASE WHEN i.data IS NULL THEN 0 ELSE 1 END AS icon_has, i.etag AS icon_etag,
  i.backoff_until AS icon_backoff, i.checked_at AS icon_checked`;
const APP_FROM = `apps a LEFT JOIN app_icons i ON i.app_id = a.id AND i.workspace_id = a.workspace_id`;

export async function listApps(sql: Sql, workspaceId: string): Promise<ManagedApp[]> {
  const rows = await sql.query(
    `SELECT ${APP_COLUMNS} FROM ${APP_FROM} WHERE a.workspace_id = ? ORDER BY a.created_at, a.id`,
    [workspaceId],
  );
  return rows.map(toApp);
}

export async function getApp(
  sql: Sql,
  workspaceId: string,
  id: string,
): Promise<ManagedApp | undefined> {
  const [row] = await sql.query(
    `SELECT ${APP_COLUMNS} FROM ${APP_FROM} WHERE a.id = ? AND a.workspace_id = ?`,
    [id, workspaceId],
  );
  return row ? toApp(row) : undefined;
}

export async function listAppReleases(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<AppRelease[]> {
  const rows = await sql.query(
    `SELECT id, app_id, platform, version, track, build, status, raw_state, details_json,
            store_updated_at, status_since, released_at, synced_at
       FROM app_releases WHERE app_id = ? AND workspace_id = ? ORDER BY track, version, id`,
    [appId, workspaceId],
  );
  const sent = await releasesSentHere(sql, workspaceId, appId);
  const first = rows[0] ? oneOf(rows[0].platform, PLATFORMS, 'platform') : undefined;
  const tagAt = new Map(
    first === undefined
      ? []
      : (await datedLinks(sql, workspaceId, appId, first)).map((l) => [l.version, l.tagAt]),
  );
  return rows.map((r) => {
    const release = toRelease(r);
    const overlaid = !supports(release.platform, 'releaseTracks')
      ? release
      : (() => {
          const overlay = sentOverlay(sent, release);
          return overlay.sentForReviewAt === null
            ? release
            : { ...release, status: overlay.status, sentForReviewAt: overlay.sentForReviewAt };
        })();
    return { ...overlaid, date: releaseDated(overlaid, tagAt.get(overlaid.version) ?? null) };
  });
}

/** The date of a release that is out (live or rolling out): store date, else tag, else the day it was first seen. Null for any other state. */
function releaseDated(
  release: Pick<AppRelease, 'status' | 'releasedAt' | 'statusSince' | 'syncedAt'>,
  tagAt: number | null,
): ReleaseDated | null {
  if (release.status !== 'live' && release.status !== 'rolling_out') return null;
  const dated = releaseDay({
    storeAt: release.releasedAt,
    tagAt,
    firstSeenAt: release.statusSince ?? release.syncedAt,
  });
  return dated ? { ...dated, approximate: dated.source === 'first_seen' } : null;
}

/**
 * THE "sent for review" overlay of Google Play, in ONE place (the web's releases, the release pipeline and the timeline all call it).
 * Google reports a release in review as live (or rolling out). One this server sent in the last `SENT_FOR_REVIEW_DAYS` days reads "in
 * review" until the window ends or a newer release replaces it; `rawState` stays Google's. `sentForReviewAt` is when it was sent, or null
 * when this release was not sent from here (then `status` is unchanged).
 *
 * NOT applied by the release watch (`release.stalled` events, webhooks, alerts): a stall must not run on a state Google never reported.
 * `release-watch.test.ts` pins that.
 */
export function sentOverlay<S extends string | null>(
  sent: readonly { track: string; codes: string[]; at: number }[],
  release: { track: string | null; status: S; versionCodes: readonly string[] | null },
): { status: S | 'in_review'; sentForReviewAt: number | null } {
  if (release.track === null || sent.length === 0)
    return { status: release.status, sentForReviewAt: null };
  const at = sentAtOf(sent, release.track, release.versionCodes);
  if (at === null) return { status: release.status, sentForReviewAt: null };
  const inReview = release.status === 'live' || release.status === 'rolling_out';
  return { status: inReview ? 'in_review' : release.status, sentForReviewAt: at };
}

/** When the newest send from here matches a Google Play release (its track and one of its version codes), else null. */
export function sentAtOf(
  sent: readonly { track: string; codes: string[]; at: number }[],
  track: string | null,
  versionCodes: readonly string[] | null,
): number | null {
  const codes = versionCodes ?? [];
  return sent
    .filter((s) => s.track === track && s.codes.some((c) => codes.indexOf(c) >= 0))
    .reduce<number | null>((latest, s) => (latest === null || s.at > latest ? s.at : latest), null);
}

/** How long a release started from here is shown as "sent for review" (Google Play never says when the review ends). */
export const SENT_FOR_REVIEW_DAYS = 7;

/** The Google Play releases this server started in the last `SENT_FOR_REVIEW_DAYS` days (from the audit log: ids only). */
export async function releasesSentHere(
  sql: Sql,
  workspaceId: string,
  appId: string,
): Promise<{ track: string; codes: string[]; at: number }[]> {
  const since = Date.now() - SENT_FOR_REVIEW_DAYS * 24 * 60 * 60 * 1000;
  const rows = await sql.query(
    `SELECT detail, created_at FROM audit_events
      WHERE workspace_id = ? AND action = 'store.released' AND target_id = ? AND created_at >= ?`,
    [workspaceId, appId, since],
  );
  const out: { track: string; codes: string[]; at: number }[] = [];
  for (const row of rows) {
    try {
      const d = JSON.parse(String(row.detail ?? '{}')) as {
        track?: unknown;
        versionCodes?: unknown;
      };
      if (typeof d.track !== 'string' || !Array.isArray(d.versionCodes)) continue;
      out.push({ track: d.track, codes: d.versionCodes.map(String), at: Number(row.created_at) });
    } catch {
      // A row that is not JSON is not a release this server recorded.
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Add and remove

export type RegisterInput = {
  workspaceId: string;
  platform: Platform;
  identifier: string;
  credentialId: string;
  name?: string | undefined;
  repositoryId?: string | undefined;
};

/** Rules for the identifier, shared with the route. Returns a message, or undefined when fine. */
export function checkIdentifier(platform: Platform, identifier: string): string | undefined {
  if (!supports(platform, 'bundleIdentifier')) {
    return isPlayPackageName(identifier)
      ? undefined
      : 'Not an Android package name. Use the application id, for example com.acme.app.';
  }
  return /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(identifier)
    ? undefined
    : 'Not a bundle id. Use letters, digits, dots and hyphens, for example com.acme.app.';
}

export async function registerApp(
  ctx: AppsContext,
  input: RegisterInput,
  actor: Actor,
): Promise<Outcome<{ app: ManagedApp }>> {
  const { db } = ctx;
  const [credential] = await db.query(
    'SELECT kind FROM credentials WHERE id = ? AND workspace_id = ?',
    [input.credentialId, input.workspaceId],
  );
  if (!credential) {
    return failure(
      422,
      'credential_not_found',
      'That credential does not exist in this workspace (it may have been deleted).',
      coded('credential.notInWorkspace'),
    );
  }
  const needed = credentialKindFor[input.platform];
  if (String(credential.kind) !== needed) {
    return failure(
      422,
      'credential_kind',
      supports(input.platform, 'bundleIdentifier')
        ? `${platformLabel(input.platform)} apps need an App Store Connect API key credential.`
        : 'An Android app needs a Google Play service account credential.',
    );
  }
  if (input.repositoryId !== undefined) {
    const [repository] = await db.query(
      'SELECT id FROM repositories WHERE id = ? AND workspace_id = ?',
      [input.repositoryId, input.workspaceId],
    );
    if (!repository) {
      return failure(
        422,
        'repository_not_found',
        'That repository is not connected in this workspace.',
        coded('repository.notConnected'),
      );
    }
  }

  // Apple bundle ids are not case sensitive; Play package names are.
  const taken = async () => {
    const rows = supports(input.platform, 'bundleIdentifier')
      ? await db.query(
          'SELECT id FROM apps WHERE workspace_id = ? AND platform = ? AND lower(identifier) = ?',
          [input.workspaceId, input.platform, input.identifier.toLowerCase()],
        )
      : await db.query(
          'SELECT id FROM apps WHERE workspace_id = ? AND platform = ? AND identifier = ?',
          [input.workspaceId, input.platform, input.identifier],
        );
    return rows.length > 0;
  };
  const duplicate = () =>
    failure(
      409,
      'already_exists',
      `${input.identifier} is already added for ${input.platform}.`,
      coded('app.alreadyAdded', { identifier: input.identifier, platform: input.platform }),
    );
  if (await taken()) return duplicate();

  const id = randomUUID();
  const now = ctx.now();
  const name = input.name ?? input.identifier;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO apps
           (id, workspace_id, name, platform, identifier, credential_id, repository_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.workspaceId,
          name,
          input.platform,
          input.identifier,
          input.credentialId,
          input.repositoryId ?? null,
          now,
        ],
      );
      await recordAudit(tx, {
        workspaceId: input.workspaceId,
        actor,
        action: 'app.create',
        target: { type: 'app', id },
        detail: {
          platform: input.platform,
          identifier: input.identifier,
          credentialId: input.credentialId,
        },
        at: now,
      });
    });
  } catch (error) {
    // Two requests at once: the unique index decides.
    if (await taken()) return duplicate();
    throw error;
  }
  return { ok: true, app: (await getApp(db, input.workspaceId, id)) as ManagedApp };
}

export async function deleteApp(
  ctx: AppsContext,
  input: { workspaceId: string; id: string },
  actor: Actor,
): Promise<boolean> {
  return ctx.db.transaction(async (tx) => {
    const app = await getApp(tx, input.workspaceId, input.id);
    if (!app) return false;
    await tx.execute('DELETE FROM app_releases WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await deleteListingData(tx, input.workspaceId, input.id);
    await deleteReviewData(tx, input.workspaceId, input.id);
    await deleteAsoData(tx, input.workspaceId, input.id);
    await deleteAiData(tx, input.workspaceId, input.id);
    await deleteAnalyticsData(tx, input.workspaceId, input.id);
    await deleteAppIcon(tx, input.workspaceId, input.id);
    await tx.execute('DELETE FROM store_rollout_claims WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM staged_changes WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM staged_asset_blobs WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM store_draft_claims WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM store_draft_pushes WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM store_submit_claims WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM store_release_claims WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM store_publish_claims WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await deleteAppRuns(tx, input.workspaceId, input.id);
    await deleteAppReleaseSettings(tx, input.workspaceId, input.id);
    await deleteAppListingSettings(tx, input.workspaceId, input.id);
    await deleteAppAppearance(tx, input.workspaceId, input.id);
    await deleteProposalStates(tx, input.workspaceId, input.id);
    // The release pipeline's own rows: the builds seen, the stall reminder, and the app's share of CI runs.
    await tx.execute('DELETE FROM app_builds WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM release_stall_reminders WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await tx.execute('DELETE FROM ci_run_apps WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // The link to the app's Expo (EAS) project (modules/eas/link.ts).
    await tx.execute('DELETE FROM app_expo_links WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // The link to the app's error tracker project and what it gave (modules/error-tracker; the daily numbers go with the analytics rows).
    for (const table of [
      'app_tracker_links',
      'tracker_issues',
      'tracker_issue_days',
      'tracker_releases',
    ]) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    await tx.execute(
      "DELETE FROM analytics_daily WHERE app_id = ? AND workspace_id = ? AND source = 'error_tracker'",
      [input.id, input.workspaceId],
    );
    // The cached EAS builds and submissions of the app (modules/eas/status.ts).
    for (const table of ['eas_builds', 'eas_submissions', 'eas_updates', 'eas_status_sync']) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // In-app products read from the stores and the write claim (modules/monetization).
    for (const table of [
      'store_product_prices',
      'store_product_localizations',
      'store_products',
      'store_product_sync',
      'store_product_claims',
    ]) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // Store experiments and custom product pages read from the store, and the manual tracker (modules/experiments).
    for (const table of ['store_experiments', 'store_experiments_sync', 'store_experiment_notes']) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // Events a person added to the timeline (modules/timeline).
    await tx.execute('DELETE FROM timeline_events WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // Which tag, build and commit are one release of the app (modules/release-links): ids and shas only.
    await tx.execute('DELETE FROM release_links WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // The watches of the app's changes and what they read (modules/watches): children first.
    for (const table of ['watch_checkpoint_metrics', 'watch_checkpoints', 'watch_subjects']) {
      await tx.execute(
        `DELETE FROM ${table} WHERE watch_id IN (SELECT id FROM watches WHERE app_id = ? AND workspace_id = ?)`,
        [input.id, input.workspaceId],
      );
    }
    await tx.execute('DELETE FROM watches WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // The outside sources of the app's Lifecycle and their marks and points (modules/custom-sources): the rows that point at a source first.
    for (const table of ['custom_marks', 'custom_points', 'custom_sources']) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // Insights cards the app's people dismissed (modules/insights).
    await tx.execute('DELETE FROM insight_dismissals WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // TestFlight feedback and crashes read from Apple, with their triage, and the sync state (modules/testflight).
    for (const table of ['testflight_feedback', 'testflight_sync']) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // The build numbers read from inside the app's CI artifacts (modules/builds/artifact-inspect.ts).
    await tx.execute('DELETE FROM ci_artifact_meta WHERE app_id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    // The link to the app's RevenueCat project and the cached RevenueCat configuration (modules/revenuecat).
    for (const table of [
      'app_revenuecat_links',
      'revenuecat_products',
      'revenuecat_entitlements',
      'revenuecat_offerings',
      'revenuecat_sync',
      'revenuecat_metrics',
    ]) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    // The link to the app's Apple Ads account and the campaign, search term and keyword rows read through it (modules/ads).
    for (const table of [
      'app_ads_links',
      'ads_sync',
      'ads_campaign_daily',
      'ads_term_daily',
      'competitor_review_schedules',
    ]) {
      await tx.execute(`DELETE FROM ${table} WHERE app_id = ? AND workspace_id = ?`, [
        input.id,
        input.workspaceId,
      ]);
    }
    await tx.execute('DELETE FROM apps WHERE id = ? AND workspace_id = ?', [
      input.id,
      input.workspaceId,
    ]);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actor,
      action: 'app.delete',
      target: { type: 'app', id: input.id },
      detail: { platform: app.platform, identifier: app.identifier },
      at: ctx.now(),
    });
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// Sync

class SyncTimeout extends Error {}

/** A failure as the response, the safe text to store on the app, and whether a retry may help. */
type Classified = { failure: Failure; message: string; transient: boolean };

function classify(error: unknown, secret: string): Classified {
  const clean = (text: string) =>
    redactSecrets(text, secret ? secretStrings(secret) : []).slice(0, MAX_ERROR_LENGTH);
  const make = (
    status: Failure['status'],
    code: string,
    message: string,
    transient: boolean,
    extra: Record<string, unknown> = {},
    headers?: Record<string, string>,
  ): Classified => {
    const safe = clean(message);
    return {
      failure: {
        ok: false,
        status,
        body: { error: code, message: safe, ...messageCoding(error, message), ...extra },
        ...(headers ? { headers } : {}),
      },
      message: safe,
      transient,
    };
  };
  if (error instanceof SyncTimeout) {
    return make(
      504,
      'timeout',
      'The store did not answer in time. Try again.',
      true,
      coded('sync.timeout'),
    );
  }
  if (error instanceof StoreRateLimitError) {
    const wait = error.retryAfterSeconds;
    return make(
      429,
      'rate_limited',
      error.message,
      true,
      { retryAfterSeconds: wait },
      {
        'Retry-After': String(wait),
      },
    );
  }
  if (error instanceof StoreError) {
    switch (error.kind) {
      case 'auth':
      case 'clock_skew':
      case 'invalid_input':
        return make(422, 'store_auth', error.message, false);
      case 'forbidden':
      case 'api_disabled':
        return make(422, 'store_forbidden', error.message, false);
      case 'not_found':
        return make(422, 'store_not_found', error.message, false);
      case 'server':
      case 'network':
      case 'edit_invalid':
        return make(502, 'store_unavailable', error.message, true);
      default:
        return make(502, 'store_unavailable', error.message, false);
    }
  }
  // Not ours to explain, and the text may echo what was sent. Nothing of it is kept.
  return make(
    502,
    'sync_failed',
    'The sync could not be completed. Try again in a moment.',
    false,
    coded('sync.failed'),
  );
}

/** Apps being synced right now, in this process. A second sync of the same app is refused. */
const running = new Set<string>();

type Read = { appStoreId: string; releases: ReleaseInput[]; builds: BuildSeen[] };

/** A build the store showed (App Store Connect build, or a Google Play version code of a track release): `app_builds`. */
export type BuildSeen = {
  buildNumber: string;
  storeId: string | null;
  version: string | null;
  state: 'processing' | 'processed' | 'invalid' | 'unknown';
  rawState: string | null;
  expired: boolean | null;
  uploadedAt: number | null;
};

/** Builds kept per app: the newest. A store with more is cut (the oldest are not a release in flight). */
export const MAX_BUILDS_SEEN = 200;

function seenFromAppleBuilds(builds: readonly StoreBuild[]): BuildSeen[] {
  return [...builds]
    .sort(
      (a, b) =>
        (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0) ||
        compareBuildNumbers(b.buildNumber, a.buildNumber),
    )
    .slice(0, MAX_BUILDS_SEEN)
    .map((b) => ({
      buildNumber: b.buildNumber,
      storeId: b.storeId,
      version: b.versionString ?? null,
      state: b.processing,
      rawState: b.rawProcessingState ?? null,
      expired: b.expired ?? null,
      uploadedAt: b.uploadedAt ?? null,
    }));
}

function seenFromPlayVersions(versions: readonly StoreVersion[]): BuildSeen[] {
  const out = new Map<string, BuildSeen>();
  for (const v of versions) {
    for (const code of v.versionCodes ?? []) {
      // The newest-looking release that holds the code names it; Google does not say when a code was uploaded.
      if (!out.has(code)) {
        out.set(code, {
          buildNumber: code,
          storeId: null,
          version: v.versionString,
          state: 'processed',
          rawState: v.rawState,
          expired: null,
          uploadedAt: null,
        });
      }
    }
  }
  return [...out.values()]
    .sort((a, b) => compareBuildNumbers(b.buildNumber, a.buildNumber))
    .slice(0, MAX_BUILDS_SEEN);
}

type ReleaseInput = {
  version: string;
  track: string;
  build: string | null;
  status: ReleaseState | null;
  rawState: string;
  details: Details;
  storeUpdatedAt: number | null;
  /** A real release date the store gave (epoch milliseconds), or null. */
  releasedAt: number | null;
};

/** States of a version that can still be edited: its build is whatever Apple says is attached, never a guess. */
const EDITABLE_LIFECYCLE: readonly string[] = ['draft', 'build_chosen', 'ready', 'rejected'];

/**
 * The build of a version. Apple's own link (the build attached to the version) wins. When it is not known, the newest build of the same
 * version string is a heuristic, preferring processed builds, for a version that is past editing (in review, approved, live) only: an
 * EDITABLE version with no attached build has NO build. Guessing one made the plan say "submit" for a draft that still needed
 * "attach the build" (a dead end: Apple refused the submit).
 */
export function pickBuild(version: StoreVersion, builds: StoreBuild[]): StoreBuild | undefined {
  if (version.buildStoreId !== undefined) {
    const linked = builds.find((b) => b.storeId === version.buildStoreId);
    if (linked) return linked;
  }
  if (
    version.lifecycleState !== undefined &&
    EDITABLE_LIFECYCLE.indexOf(version.lifecycleState) >= 0
  )
    return undefined;
  const candidates = builds.filter((b) => b.versionString === version.versionString);
  const usable = candidates.filter((b) => b.processing === 'processed' && b.expired !== true);
  const pool = usable.length > 0 ? usable : candidates;
  return [...pool].sort(
    (a, b) =>
      (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0) ||
      compareBuildNumbers(b.buildNumber, a.buildNumber),
  )[0];
}

/** What a sync needs from the store side besides the connector: the lookup of the current version, and the versions that already have a real date. */
type StoreReadOptions = {
  lookup: CurrentVersionLookup | null;
  fetch: typeof fetch;
  now: number;
  /** Versions whose release date is stored already: the public lookup is not asked about them again. */
  dated: ReadonlySet<string>;
};

const LIVE_STATES: readonly (ReleaseState | null)[] = ['live', 'rolling_out'];
const DAY_MS = 86_400_000;

/**
 * The real release date of the version on sale from the public iTunes lookup, or null. The store's claim is checked against what Kiln knows:
 * the lookup must name THIS version (it describes the current one only), and the date must not be in the future nor before the version record
 * was created in App Store Connect (a version cannot go live before it exists: the date is then stale). A failed lookup is no date, never an error.
 */
async function lookedUpRelease(
  options: StoreReadOptions,
  app: ManagedApp,
  appStoreId: string,
  current: { version: string; createdAt: number | undefined },
): Promise<number | null> {
  if (options.lookup === null) return null;
  try {
    const hit = await options.lookup({
      appStoreId,
      country: LOOKUP_COUNTRY,
      ...(app.platform === 'macos' ? { platform: 'macos' as const } : {}),
      fetch: options.fetch,
    });
    if (!hit || hit.version !== current.version) return null;
    if (hit.releasedAt > options.now + DAY_MS) return null;
    if (current.createdAt !== undefined && hit.releasedAt < current.createdAt) return null;
    return hit.releasedAt;
  } catch {
    return null;
  }
}

async function readStore(
  connector: StoreConnector,
  app: ManagedApp,
  options: StoreReadOptions,
): Promise<Read> {
  if (needsStoreAppId(app.platform)) {
    let appStoreId = app.storeAppId;
    if (!appStoreId) {
      const apps = await connector.listApps();
      const hit = apps.find((a) => a.bundleId.toLowerCase() === app.identifier.toLowerCase());
      if (!hit) {
        throw new StoreError(
          'appstoreconnect',
          'not_found',
          `No app with the bundle id ${app.identifier} is visible to this App Store Connect key. Check the bundle id, and that the key's team owns the app.`,
        );
      }
      appStoreId = hit.storeId;
    }
    // The versions, the builds and the version-to-build links are three independent reads: side by side (the host gate bounds them).
    const [versions, builds, linked, startedAt] = await Promise.all([
      connector.listVersions(appStoreId),
      connector.listBuilds(appStoreId),
      connector.listVersionBuilds
        ? connector.listVersionBuilds(appStoreId).catch(() => new Map<string, string>())
        : Promise.resolve(new Map<string, string>()),
      connector.listVersionReleaseDates
        ? connector.listVersionReleaseDates(appStoreId).catch(() => new Map<string, number>())
        : Promise.resolve(new Map<string, number>()),
    ]);
    if (app.platform === 'macos' && versions.length === 0) {
      throw new StoreError(
        'appstoreconnect',
        'not_found',
        `App Store Connect has no macOS version for app ${appStoreId}. Add the macOS platform to the app in App Store Connect first (a macOS app that is its own app record is added with its own bundle id).`,
      );
    }
    // `linked`: the build Apple says each version uses; a version created under another name than its build's still gets the right one.
    // The version on sale now (the newest live one) may be dated by the public lookup when no phased release dates it. Only when no date of it is
    // known yet: the lookup is rate limited and a date, once found, is kept.
    // The one the store made last (`newestMadeFirst` of core, the order of `liveOf`), not the highest number: a stale `115.1` beside the live `2.0.1`
    // would be the one asked about, and the public lookup answers for the current version only.
    const madeOf = (v: StoreVersion) => {
      const linkedId = linked.get(v.storeId);
      const used = pickBuild(linkedId ? { ...v, buildStoreId: linkedId } : v, builds);
      return {
        version: v.versionString,
        build: used?.buildNumber ?? null,
        storeUpdatedAt: used?.uploadedAt ?? null,
        releasedAt: startedAt.get(v.storeId) ?? null,
      };
    };
    const onSale = versions
      .filter((v) => LIVE_STATES.indexOf(v.lifecycleState ?? null) !== -1)
      .sort((a, b) => newestMadeFirst(madeOf(a), madeOf(b)))[0];
    const looked =
      onSale && !startedAt.has(onSale.storeId) && !options.dated.has(onSale.versionString)
        ? await lookedUpRelease(options, app, appStoreId, {
            version: onSale.versionString,
            createdAt: onSale.createdAt,
          })
        : null;
    return {
      appStoreId,
      builds: seenFromAppleBuilds(builds),
      releases: versions.map((v) => {
        const linkedId = linked.get(v.storeId);
        const build = pickBuild(linkedId ? { ...v, buildStoreId: linkedId } : v, builds);
        return {
          version: v.versionString,
          track: '',
          build: build?.buildNumber ?? null,
          status: v.lifecycleState ?? null,
          rawState: v.rawState,
          details: {},
          storeUpdatedAt: build?.uploadedAt ?? null,
          releasedAt: startedAt.get(v.storeId) ?? (v === onSale ? looked : null),
        };
      }),
    };
  }
  const versions = await connector.listVersions(app.identifier);
  return {
    appStoreId: app.identifier,
    builds: seenFromPlayVersions(versions),
    releases: versions.map((v) => {
      const codes = v.versionCodes ?? [];
      return {
        version: v.versionString,
        track: v.track ?? '',
        build: codes.length > 0 ? codes.join(',') : null,
        status: v.lifecycleState ?? null,
        rawState: v.rawState,
        details: {
          versionCodes: codes,
          ...(v.rolloutFraction !== undefined ? { rolloutFraction: v.rolloutFraction } : {}),
        },
        storeUpdatedAt: null,
        // Google Play gives no release date: the tracks API has a status and a fraction, no date (docs/adr/0074-release-dating.md).
        releasedAt: null,
      };
    }),
  };
}

/** Replaces the builds of an app with what the store showed; a build seen before keeps its `first_seen_at`. */
async function writeBuildsSeen(
  tx: Sql,
  input: {
    appId: string;
    workspaceId: string;
    platform: Platform;
    builds: readonly BuildSeen[];
    at: number;
  },
): Promise<void> {
  const keep = new Set<string>();
  for (const b of input.builds) {
    if (keep.has(b.buildNumber)) continue;
    keep.add(b.buildNumber);
    await tx.execute(
      `INSERT INTO app_builds
         (app_id, platform, build_number, workspace_id, store_id, version, processing_state, raw_state, expired,
          uploaded_at, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, platform, build_number) DO UPDATE SET
         store_id = excluded.store_id, version = excluded.version, processing_state = excluded.processing_state,
         raw_state = excluded.raw_state, expired = excluded.expired, uploaded_at = excluded.uploaded_at,
         last_seen_at = excluded.last_seen_at`,
      [
        input.appId,
        input.platform,
        b.buildNumber,
        input.workspaceId,
        b.storeId,
        b.version,
        b.state,
        b.rawState,
        b.expired === null ? null : b.expired ? 1 : 0,
        b.uploadedAt,
        input.at,
        input.at,
      ],
    );
  }
  const stored = await tx.query(
    'SELECT build_number FROM app_builds WHERE app_id = ? AND platform = ?',
    [input.appId, input.platform],
  );
  for (const row of stored) {
    if (!keep.has(String(row.build_number))) {
      await tx.execute(
        'DELETE FROM app_builds WHERE app_id = ? AND platform = ? AND build_number = ?',
        [input.appId, input.platform, String(row.build_number)],
      );
    }
  }
}

export type SyncSummary = {
  at: number;
  found: number;
  added: number;
  updated: number;
  removed: number;
  unmapped: number;
};

export type SyncTrigger = { trigger: 'request' } | { trigger: 'job'; requestedBy: string };

async function recordSyncFailure(
  ctx: AppsContext,
  app: ManagedApp,
  workspaceId: string,
  c: Classified,
  actor: Actor,
  trigger: SyncTrigger,
): Promise<void> {
  const at = ctx.now();
  const code = typeof c.failure.body.code === 'string' ? c.failure.body.code : null;
  const params =
    code !== null && c.failure.body.params ? JSON.stringify(c.failure.body.params) : null;
  await ctx.db.transaction(async (tx) => {
    const changed = await tx.execute(
      `UPDATE apps SET last_sync_attempt_at = ?, last_sync_error = ?, last_sync_error_code = ?,
              last_sync_error_params = ?
        WHERE id = ? AND workspace_id = ?`,
      [at, c.message, code, params, app.id, workspaceId],
    );
    if (changed === 0) return;
    await recordAudit(tx, {
      workspaceId,
      actor,
      action: 'app.sync',
      target: { type: 'app', id: app.id },
      detail: { ok: false, code: String(c.failure.body.error), ...trigger },
      at,
    });
  });
}

/** What `syncApp` returns on failure: the response plus whether a retry may help. */
export type SyncFailure = Failure & { transient: boolean };

const withApp = async (ctx: AppsContext, workspaceId: string, id: string, f: Failure) => {
  const app = await getApp(ctx.db, workspaceId, id);
  return app ? { ...f, body: { ...f.body, app } } : f;
};

/**
 * Reads the app from its store (read-only) and replaces the stored snapshot of its releases.
 * The credential's secret is decrypted for this call only (audited as `credential.use`), and
 * every message that leaves this function is redacted against it. A failure is remembered on the
 * app (`last_sync_error`) and audited.
 */
export async function syncApp(
  ctx: AppsContext,
  input: { workspaceId: string; id: string },
  actor: Actor,
  trigger: SyncTrigger = { trigger: 'request' },
): Promise<{ ok: true; app: ManagedApp; releases: AppRelease[]; sync: SyncSummary } | SyncFailure> {
  const { db } = ctx;
  const { workspaceId } = input;
  const app = await getApp(db, workspaceId, input.id);
  if (!app) return { ...failure(404, 'not_found'), transient: false };
  if (running.has(app.id)) {
    return {
      ...failure(
        409,
        'sync_in_progress',
        'A sync of this app is already running.',
        coded('sync.inProgress'),
      ),
      transient: false,
    };
  }
  running.add(app.id);
  try {
    return await jobProgress.track(
      {
        workspaceId,
        kind: 'app_sync',
        appId: app.id,
        source: sourceOf(trigger.trigger === 'job' ? trigger.requestedBy : undefined),
        now: ctx.now,
      },
      async () => {
        const result = await runSync(ctx, app, workspaceId, actor, trigger);
        if (!result.ok) reportFailure(String(result.body.error));
        return result;
      },
    );
  } finally {
    running.delete(app.id);
  }
}

async function runSync(
  ctx: AppsContext,
  app: ManagedApp,
  workspaceId: string,
  actor: Actor,
  trigger: SyncTrigger,
) {
  const { db } = ctx;
  const stop = async (c: Classified): Promise<SyncFailure> => {
    await recordSyncFailure(ctx, app, workspaceId, c, actor, trigger);
    return { ...(await withApp(ctx, workspaceId, app.id, c.failure)), transient: c.transient };
  };
  const plain = (status: Failure['status'], code: string, message: string) =>
    stop({ failure: failure(status, code, message), message, transient: false });

  const [credential] = await db.query(
    'SELECT kind FROM credentials WHERE id = ? AND workspace_id = ?',
    [app.credentialId, workspaceId],
  );
  if (!credential) {
    return plain(
      422,
      'credential_not_found',
      'The credential of this app no longer exists. Add the app again with a new credential.',
    );
  }
  const kind = String(credential.kind);
  if (kind !== credentialKindFor[app.platform]) {
    return plain(
      422,
      'credential_kind',
      "This app's credential is not the kind its platform needs.",
    );
  }
  let secret: string | undefined;
  try {
    secret = await useCredentialSecret(
      db,
      ctx.masterKey,
      { workspaceId, id: app.credentialId, purpose: APP_SYNC_QUEUE },
      actor,
      ctx.now(),
    );
  } catch {
    return plain(
      422,
      'credential_unreadable',
      'The credential could not be decrypted. Enter its secret again.',
    );
  }
  if (secret === undefined) {
    return plain(422, 'credential_not_found', 'The credential of this app no longer exists.');
  }

  // Aborting also cancels the request the connector has in flight.
  const controller = new AbortController();
  const baseFetch = globalThis.fetch;
  const guardedFetch: typeof fetch = (input, init) =>
    baseFetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SyncTimeout('timeout'));
    }, ctx.timeoutMs);
  });
  let read: Read;
  let connector: StoreConnector | undefined;
  try {
    connector = ctx.connectorFactory({
      kind: kind as StoreConnectorInput['kind'],
      secret,
      identifier: app.identifier,
      platform: app.platform,
      fetch: guardedFetch,
    });
    const dated = new Set(
      (
        await db.query(
          'SELECT version FROM app_releases WHERE app_id = ? AND released_at IS NOT NULL',
          [app.id],
        )
      ).map((r) => String(r.version)),
    );
    const work = readStore(connector, app, {
      lookup: ctx.currentVersionLookup ?? null,
      fetch: guardedFetch,
      now: ctx.now(),
      dated,
    });
    // The race may lose to the timeout; the abandoned read must not become an unhandled rejection.
    work.catch(() => undefined);
    read = await Promise.race([work, timedOut]);
  } catch (error) {
    return stop(classify(error, secret));
  } finally {
    clearTimeout(timer);
  }

  const at = ctx.now();
  // A sync is the person's "read the store again": whatever was cached about what the app's store holds (the graphics, the current readiness
  // behind a blocked submit, the build lists) is stale now. It is told AFTER the rows are written (below), so a reader that refills a
  // cache in between cannot keep the picture from before the sync.
  const outcome = await db.transaction(async (tx) => {
    // The app may have been deleted while the store was being read.
    const [still] = await tx.query('SELECT id FROM apps WHERE id = ? AND workspace_id = ?', [
      app.id,
      workspaceId,
    ]);
    if (!still) return undefined;
    // One row per version and track: if the store repeats one, the last wins.
    const wanted = new Map<string, ReleaseInput>();
    for (const release of read.releases)
      wanted.set(`${release.track}\u0000${release.version}`, release);
    const existing = new Map<string, Row>();
    const rows = await tx.query(
      'SELECT id, version, track, build, status, raw_state, details_json, store_updated_at, status_since, released_at, synced_at FROM app_releases WHERE app_id = ?',
      [app.id],
    );
    for (const row of rows) existing.set(`${String(row.track)}\u0000${String(row.version)}`, row);

    let added = 0;
    let updated = 0;
    let removed = 0;
    for (const [key, release] of wanted) {
      const detailsJson = JSON.stringify(release.details);
      const old = existing.get(key);
      if (!old) {
        await tx.execute(
          `INSERT INTO app_releases
             (id, app_id, workspace_id, platform, version, track, build, status, raw_state,
              details_json, store_updated_at, synced_at, status_since, released_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            app.id,
            workspaceId,
            app.platform,
            release.version,
            release.track,
            release.build,
            release.status,
            release.rawState,
            detailsJson,
            release.storeUpdatedAt,
            at,
            at,
            release.releasedAt,
          ],
        );
        added++;
        continue;
      }
      const same =
        (old.build ?? null) === release.build &&
        (old.status ?? null) === release.status &&
        String(old.raw_state) === release.rawState &&
        String(old.details_json ?? '') === detailsJson &&
        (old.store_updated_at === null || old.store_updated_at === undefined
          ? null
          : Number(old.store_updated_at)) === release.storeUpdatedAt &&
        (release.releasedAt === null ||
          Number(old.released_at ?? Number.NaN) === release.releasedAt);
      if (!same) updated++;
      // The time of the last move (state, state name or build): what the release pipeline measures "nothing moved" from.
      const moved =
        (old.build ?? null) !== release.build ||
        (old.status ?? null) !== release.status ||
        String(old.raw_state) !== release.rawState;
      const since = moved ? at : Number(old.status_since ?? old.synced_at);
      await tx.execute(
        `UPDATE app_releases SET build = ?, status = ?, raw_state = ?, details_json = ?,
                store_updated_at = ?, synced_at = ?, status_since = ?, released_at = COALESCE(?, released_at)
          WHERE id = ? AND app_id = ?`,
        [
          release.build,
          release.status,
          release.rawState,
          detailsJson,
          release.storeUpdatedAt,
          at,
          since,
          release.releasedAt,
          String(old.id),
          app.id,
        ],
      );
    }
    for (const [key, old] of existing) {
      if (wanted.has(key)) continue;
      await tx.execute('DELETE FROM app_releases WHERE id = ? AND app_id = ?', [
        String(old.id),
        app.id,
      ]);
      removed++;
    }
    await writeBuildsSeen(tx, {
      appId: app.id,
      workspaceId,
      platform: app.platform,
      builds: read.builds,
      at,
    });
    await tx.execute(
      `UPDATE apps SET store_app_id = ?, last_synced_at = ?, last_sync_attempt_at = ?,
              last_sync_error = NULL, last_sync_error_code = NULL, last_sync_error_params = NULL
        WHERE id = ? AND workspace_id = ?`,
      [read.appStoreId, at, at, app.id, workspaceId],
    );
    const unmapped = [...wanted.values()].filter((r) => r.status === null).length;
    const sync: SyncSummary = { at, found: wanted.size, added, updated, removed, unmapped };
    await recordAudit(tx, {
      workspaceId,
      actor,
      action: 'app.sync',
      target: { type: 'app', id: app.id },
      detail: { ok: true, found: sync.found, added, updated, removed, unmapped, ...trigger },
      at,
    });
    // `app.release.status_changed` per release whose status moved, then `app.synced`. The first
    // sync of an app is a quiet baseline (see releaseStatusChanges).
    await recordSyncEvents(tx, {
      workspaceId,
      appId: app.id,
      at,
      summary: sync,
      changes: releaseStatusChanges(existing, wanted, app.lastSyncedAt !== null),
      trigger: trigger.trigger,
    });
    return sync;
  });
  if (!outcome) return { ...failure(404, 'not_found'), transient: false } as SyncFailure;
  emitCacheEvent('sync', { workspaceId, appId: app.id });
  // Best effort and read-only: the live listing (name, description, ...) is read and recorded as
  // snapshots. It never fails the sync; a failure is kept as the app's `listing_error`.
  if (connector) {
    await syncListing(ctx, {
      workspaceId,
      app,
      appStoreId: read.appStoreId,
      connector,
      abort: () => controller.abort(),
      secret,
      actor,
    });
  }
  await recordAppliedChangeSets(db, workspaceId, app, ctx.now()).catch(() => 0);
  return {
    ok: true as const,
    app: (await getApp(db, workspaceId, app.id)) as ManagedApp,
    releases: await listAppReleases(db, workspaceId, app.id),
    sync: outcome,
  };
}

// ---------------------------------------------------------------------------------------------
// As a job

export type AppSyncPayload = { workspaceId: string; appId: string; requestedBy: string };

/** Queues a sync for the worker. The caller has already checked the app and the rate limit. */
export function enqueueAppSync(
  ctx: Pick<AppsContext, 'db' | 'now'>,
  payload: AppSyncPayload,
): Promise<string> {
  return enqueue(ctx.db, APP_SYNC_QUEUE, payload, { now: ctx.now() });
}

const isPayload = (value: unknown): value is AppSyncPayload =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as AppSyncPayload).workspaceId === 'string' &&
  typeof (value as AppSyncPayload).appId === 'string' &&
  typeof (value as AppSyncPayload).requestedBy === 'string';

/**
 * The worker's handler for `app.sync`. A temporary failure (store down, rate limit, timeout)
 * throws, so the queue retries it with backoff; a permanent one (bad key, no access) is recorded
 * on the app and the job ends. An app that was deleted meanwhile ends the job quietly.
 */
export function createAppSyncHandler(ctx: AppsContext): JobHandler {
  return async (payload) => {
    if (!isPayload(payload)) return;
    const done = await syncApp(
      ctx,
      { workspaceId: payload.workspaceId, id: payload.appId },
      { type: 'system', id: APP_SYNC_QUEUE },
      { trigger: 'job', requestedBy: payload.requestedBy },
    );
    if (done.ok) return;
    if (done.transient) throw new Error(String(done.body.message ?? done.body.error));
  };
}

// ---------------------------------------------------------------------------------------------
// Discover and import

export const APP_DISCOVER_PURPOSE = 'app.discover';
/** Most apps one import may carry, and most package names one Google Play check may carry. */
export const MAX_IMPORT_ITEMS = 50;
const MAX_CANDIDATES = 1_000;

/** The platforms a credential kind can have apps on. An App Store Connect app can have an iOS and a macOS version. */
const DISCOVERABLE = {
  app_store_connect: ['ios', 'macos'],
  google_play: ['android'],
} as const satisfies Record<string, readonly Platform[]>;

type DiscoverKind = keyof typeof DISCOVERABLE;

const isDiscoverKind = (kind: string): kind is DiscoverKind => kind in DISCOVERABLE;

export type DiscoverCandidate = {
  platform: Platform;
  /** The store's own id: Apple's numeric app id, or the package name. */
  storeId: string;
  /** The bundle id (iOS) or the package name (Android). */
  identifier: string;
  name: string;
  alreadyAdded: boolean;
  /** The id of the app in this workspace, when `alreadyAdded`. */
  appId?: string;
};

/** A package that could not be verified. `error` is one of the documented codes. */
export type DiscoverFailure = { identifier: string; error: string; message: string };

export type Discovery = {
  credentialId: string;
  kind: DiscoverKind;
  candidates: DiscoverCandidate[];
  failures: DiscoverFailure[];
};

const identityKey = (platform: Platform, identifier: string) =>
  `${platform}\u0000${supports(platform, 'bundleIdentifier') ? identifier.toLowerCase() : identifier}`;

/** The apps of the workspace by platform and identifier (bundle ids compared without case). */
async function existingApps(sql: Sql, workspaceId: string): Promise<Map<string, string>> {
  const rows = await sql.query('SELECT id, platform, identifier FROM apps WHERE workspace_id = ?', [
    workspaceId,
  ]);
  const known = new Map<string, string>();
  for (const r of rows) {
    const platform = parsePlatform(String(r.platform));
    if (platform !== undefined)
      known.set(identityKey(platform, String(r.identifier)), String(r.id));
  }
  return known;
}

/** Looks up the credential's kind. Not found, and another workspace's, are the same. */
async function discoverableCredential(
  db: Database,
  workspaceId: string,
  credentialId: string,
): Promise<{ ok: true; kind: DiscoverKind } | Failure> {
  const [credential] = await db.query(
    'SELECT kind FROM credentials WHERE id = ? AND workspace_id = ?',
    [credentialId, workspaceId],
  );
  if (!credential) {
    return failure(
      422,
      'credential_not_found',
      'That credential does not exist in this workspace (it may have been deleted).',
      coded('credential.notInWorkspace'),
    );
  }
  const kind = String(credential.kind);
  if (!isDiscoverKind(kind)) {
    return failure(
      422,
      'credential_kind',
      'Apps can be found with an App Store Connect API key or a Google Play service account credential.',
      coded('app.discoverKinds'),
    );
  }
  return { ok: true, kind };
}

/** A clean one-line name of at most 100 characters, or the identifier. */
const cleanName = (name: string, identifier: string): string =>
  name
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 100) || identifier;

/**
 * Finds the apps behind a credential, read-only, and marks the ones the workspace already has.
 *
 * - App Store Connect: every app the key can see.
 * - Google Play: the API cannot list a developer account's apps, so `packages` is required.
 *   Each package is verified on its own with a read-only edit (never committed), and one that
 *   fails is reported in `failures` with a code, without failing the call. A problem of the
 *   credential itself (rejected key, API disabled, rate limit) or the time limit ends the checks;
 *   the packages not reached carry that code.
 *
 * The secret is decrypted for this call only (audited as `credential.use`, purpose
 * `app.discover`); every message is redacted against it. `take` is the per-workspace rate limit,
 * asked only once the credential is known to be usable.
 */
export async function discoverApps(
  ctx: AppsContext,
  input: { workspaceId: string; credentialId: string; packages?: string[] | undefined },
  actor: Actor,
  take: (workspaceId: string) => number = () => 0,
): Promise<Outcome<{ discovery: Discovery }>> {
  const { db } = ctx;
  const { workspaceId } = input;
  const found = await discoverableCredential(db, workspaceId, input.credentialId);
  if (!found.ok) return found;
  const { kind } = found;
  const packages = [...new Set(input.packages ?? [])];
  if (kind === 'google_play' && packages.length === 0) {
    return failure(
      422,
      'packages_required',
      'Google Play cannot list the apps of an account. Enter the package names to check.',
      coded('app.playCannotList'),
    );
  }
  const wait = take(workspaceId);
  if (wait > 0) {
    return {
      ...failure(429, 'rate_limited', `Too many store reads. Try again in ${wait} seconds.`, {
        retryAfterSeconds: wait,
        ...coded('rate.storeReads', { count: wait }),
      }),
      headers: { 'Retry-After': String(wait) },
    };
  }

  let secret: string | undefined;
  try {
    secret = await useCredentialSecret(
      db,
      ctx.masterKey,
      { workspaceId, id: input.credentialId, purpose: APP_DISCOVER_PURPOSE },
      actor,
      ctx.now(),
    );
  } catch {
    return failure(
      422,
      'credential_unreadable',
      'The credential could not be decrypted. Enter its secret again.',
      coded('credential.undecryptable'),
    );
  }
  if (secret === undefined) {
    return failure(
      422,
      'credential_not_found',
      'That credential no longer exists.',
      coded('credential.noLongerExists'),
    );
  }

  // Aborting also cancels the request the connector has in flight.
  const controller = new AbortController();
  const baseFetch = globalThis.fetch;
  const guardedFetch: typeof fetch = (url, init) =>
    baseFetch(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SyncTimeout('timeout'));
    }, ctx.timeoutMs);
  });
  timedOut.catch(() => undefined);
  const read = async (identifier: string) => {
    const connector = ctx.connectorFactory({
      kind,
      secret: secret as string,
      identifier,
      fetch: guardedFetch,
    });
    const work = connector.listApps(kind === 'app_store_connect' ? { withPlatforms: true } : {});
    // The race may lose to the timeout; the abandoned read must not become an unhandled rejection.
    work.catch(() => undefined);
    return Promise.race([work, timedOut]);
  };
  // The text a person sees for a failure: the classified message, with a discovery-specific
  // wording for the one generic case.
  const describe = (error: unknown) => {
    const c = classify(error, secret as string);
    if (c.failure.body.error === 'sync_failed') {
      return {
        c,
        code: 'discover_failed',
        message: 'The apps could not be read. Try again in a moment.',
      };
    }
    return { c, code: c.failure.body.error, message: c.message };
  };

  const taken = await existingApps(db, workspaceId);
  const candidates: DiscoverCandidate[] = [];
  const failures: DiscoverFailure[] = [];
  const add = (platform: Platform, storeId: string, identifier: string, name: string) => {
    const appId = taken.get(identityKey(platform, identifier));
    candidates.push({
      platform,
      storeId,
      identifier,
      name: cleanName(name, identifier),
      alreadyAdded: appId !== undefined,
      ...(appId !== undefined ? { appId } : {}),
    });
  };

  try {
    if (kind === 'app_store_connect') {
      let apps: Awaited<ReturnType<StoreConnector['listApps']>>;
      try {
        apps = await read('');
      } catch (error) {
        const { c, code, message } = describe(error);
        if (code === 'discover_failed') return failure(502, code, message);
        return c.failure;
      }
      const seen = new Set<string>();
      for (const a of apps) {
        if (!supports(a.platform, 'bundleIdentifier') || checkIdentifier('ios', a.bundleId))
          continue;
        // `platforms` is known only when the store answered the platform read: then one candidate per Apple platform
        // the app has (a universal purchase app has both, with the same store id and bundle id). Unknown: iOS, as before.
        const platforms = (a.platforms ?? []).filter((p) => p === 'ios' || p === 'macos');
        for (const platform of platforms.length > 0 ? platforms : (['ios'] as const)) {
          const key = identityKey(platform, a.bundleId);
          if (seen.has(key)) continue;
          seen.add(key);
          add(platform, a.storeId, a.bundleId, a.name);
        }
        if (candidates.length >= MAX_CANDIDATES) break;
      }
      candidates.sort(
        (a, b) => a.name.localeCompare(b.name) || a.identifier.localeCompare(b.identifier),
      );
    } else {
      let stop: { error: string; message: string } | undefined;
      for (const name of packages) {
        if (stop) {
          failures.push({ identifier: name, ...stop });
          continue;
        }
        try {
          const apps = await read(name);
          const hit = apps.find((a) => a.bundleId === name || a.storeId === name);
          if (!hit) {
            failures.push({
              identifier: name,
              error: 'store_not_found',
              message: `Google Play returned no app named ${name}.`,
              ...coded('app.playNotFound', { name }),
            });
            continue;
          }
          add('android', hit.storeId, name, hit.name);
        } catch (error) {
          const { code, message } = describe(error);
          failures.push({ identifier: name, error: code, message });
          // These say something about the key or the time left, not about this package.
          const global =
            error instanceof SyncTimeout ||
            error instanceof StoreRateLimitError ||
            (error instanceof StoreError &&
              (error.kind === 'auth' ||
                error.kind === 'clock_skew' ||
                error.kind === 'api_disabled'));
          if (global) stop = { error: code, message };
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return { ok: true, discovery: { credentialId: input.credentialId, kind, candidates, failures } };
}

export type ImportItem = {
  platform: Platform;
  identifier: string;
  storeAppId?: string | undefined;
  name?: string | undefined;
  repositoryId?: string | undefined;
};

export type ImportResult = {
  platform: Platform;
  identifier: string;
  status: 'created' | 'skipped' | 'failed';
  /** The new app, or (skipped) the one that already exists. */
  app?: ManagedApp;
  error?: string;
  message?: string;
};

export type ImportSummary = { created: number; skipped: number; failed: number };

/**
 * Adds the selected apps in one transaction: apps the workspace already has are skipped, an item
 * that cannot be added (wrong credential kind for its platform, unknown repository) fails alone,
 * and the rest are created and audited as `app.create` (with `source: 'import'`). Nothing contacts
 * a store. Importing the same items again creates nothing.
 */
export async function importApps(
  ctx: AppsContext,
  input: { workspaceId: string; credentialId: string; items: ImportItem[] },
  actor: Actor,
): Promise<Outcome<{ results: ImportResult[]; summary: ImportSummary }>> {
  const { db } = ctx;
  const { workspaceId } = input;
  const found = await discoverableCredential(db, workspaceId, input.credentialId);
  if (!found.ok) return found;
  const kindPlatforms: readonly Platform[] = DISCOVERABLE[found.kind];

  const repositoryIds = [
    ...new Set(input.items.flatMap((i) => (i.repositoryId ? [i.repositoryId] : []))),
  ];
  const knownRepositories = new Set<string>();
  for (const id of repositoryIds) {
    const [row] = await db.query('SELECT id FROM repositories WHERE id = ? AND workspace_id = ?', [
      id,
      workspaceId,
    ]);
    if (row) knownRepositories.add(id);
  }

  const run = () =>
    db.transaction(async (tx) => {
      const taken = await existingApps(tx, workspaceId);
      const results: ImportResult[] = [];
      for (const item of input.items) {
        const base = { platform: item.platform, identifier: item.identifier };
        const key = identityKey(item.platform, item.identifier);
        if (!kindPlatforms.includes(item.platform)) {
          results.push({
            ...base,
            status: 'failed',
            error: 'credential_kind',
            message: supports(item.platform, 'bundleIdentifier')
              ? `${platformLabel(item.platform)} apps need an App Store Connect API key credential.`
              : 'An Android app needs a Google Play service account credential.',
          });
          continue;
        }
        if (item.repositoryId !== undefined && !knownRepositories.has(item.repositoryId)) {
          results.push({
            ...base,
            status: 'failed',
            error: 'repository_not_found',
            message: 'That repository is not connected in this workspace.',
            ...coded('repository.notConnected'),
          });
          continue;
        }
        const existingId = taken.get(key);
        if (existingId !== undefined) {
          const app = await getApp(tx, workspaceId, existingId);
          results.push({
            ...base,
            status: 'skipped',
            error: 'already_exists',
            message: `${item.identifier} is already added for ${item.platform}.`,
            ...coded('app.alreadyAdded', { identifier: item.identifier, platform: item.platform }),
            ...(app ? { app } : {}),
          });
          continue;
        }
        const id = randomUUID();
        const now = ctx.now();
        await tx.execute(
          `INSERT INTO apps
             (id, workspace_id, name, platform, identifier, store_app_id, credential_id,
              repository_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            workspaceId,
            cleanName(item.name ?? '', item.identifier),
            item.platform,
            item.identifier,
            item.storeAppId ?? byFamily(item.platform, { apple: null, google: item.identifier }),
            input.credentialId,
            item.repositoryId ?? null,
            now,
          ],
        );
        await recordAudit(tx, {
          workspaceId,
          actor,
          action: 'app.create',
          target: { type: 'app', id },
          detail: {
            platform: item.platform,
            identifier: item.identifier,
            credentialId: input.credentialId,
            source: 'import',
          },
          at: now,
        });
        taken.set(key, id);
        results.push({
          ...base,
          status: 'created',
          app: (await getApp(tx, workspaceId, id)) as ManagedApp,
        });
      }
      return results;
    });

  let results: ImportResult[];
  try {
    results = await run();
  } catch {
    // Another request may have added one of these meanwhile (the unique index refused it and the
    // whole transaction was rolled back). Once more: that app is now seen as existing.
    results = await run();
  }
  const count = (status: ImportResult['status']) =>
    results.filter((r) => r.status === status).length;
  return {
    ok: true,
    results,
    summary: { created: count('created'), skipped: count('skipped'), failed: count('failed') },
  };
}
