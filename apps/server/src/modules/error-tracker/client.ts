import { createTrackerAdapter, type TrackerAdapter, TrackerError } from '@kiln/connectors';
import {
  type ActorType,
  isTrackerBackend,
  type TrackerBackend,
  type TrackerErrorCode,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import { useCredentialSecret } from '../../services/credentials.ts';
import { type Failure, failure } from '../../services/repositories.ts';
import { type TrackerNet, trackerFetch } from './net.ts';

/**
 * The one way every tracker feature gets an adapter (docs/adr/0075-error-tracker.md). It reads the `error_tracker` credential (a JSON secret: address, token and an
 * optional backend), decrypts it for this one call (audited as `credential.use` with the purpose the caller names) and hands back an adapter whose closure is the only
 * place the token lives. Nothing returned, thrown or logged here carries it. Build an adapter per operation and drop it; do not keep one.
 */

type Actor = { type: ActorType; id: string };

export type TrackerUse = { actor: Actor; purpose: string; now: number };

export type OpenedTracker = {
  ok: true;
  adapter: TrackerAdapter;
  backend: TrackerBackend;
  /** The address of the tracker, for a link out; never the token. */
  baseUrl: string;
};

export type TrackerSecret = { baseUrl: string; token: string; backend: TrackerBackend | undefined };

/** Reads the stored JSON secret of an `error_tracker` credential. Undefined when it is not usable. */
export function parseTrackerSecret(secret: string): TrackerSecret | undefined {
  try {
    const o = JSON.parse(secret) as Record<string, unknown>;
    if (typeof o.baseUrl !== 'string' || typeof o.token !== 'string') return undefined;
    const backend =
      typeof o.backend === 'string' && isTrackerBackend(o.backend) ? o.backend : undefined;
    return { baseUrl: o.baseUrl, token: o.token, backend };
  } catch {
    return undefined;
  }
}

/** An adapter for a secret, or the failure. Detects the backend with a few `GET`s when the secret does not name one. */
export async function adapterForSecret(
  secret: string,
  net: TrackerNet | undefined,
): Promise<OpenedTracker | Failure> {
  const parsed = parseTrackerSecret(secret);
  if (!parsed) {
    return failure(
      422,
      'credential_unreadable',
      'The credential could not be read.',
      coded('credential.undecryptable'),
    );
  }
  try {
    const adapter = await createTrackerAdapter({
      baseUrl: parsed.baseUrl,
      token: parsed.token,
      backend: parsed.backend,
      fetch: trackerFetch(net),
      ...(net?.sleep ? { sleep: net.sleep } : {}),
    });
    return {
      ok: true,
      adapter,
      backend: adapter.backend,
      baseUrl: parsed.baseUrl.replace(/\/+$/, ''),
    };
  } catch (error) {
    return trackerFailure(error, secret);
  }
}

export async function trackerFor(
  db: Database,
  masterKey: Buffer,
  workspaceId: string,
  credentialId: string,
  net: TrackerNet | undefined,
  use: TrackerUse,
): Promise<OpenedTracker | Failure> {
  const [row] = await db.query('SELECT kind FROM credentials WHERE id = ? AND workspace_id = ?', [
    credentialId,
    workspaceId,
  ]);
  if (!row) {
    return failure(
      422,
      'credential_not_found',
      'That credential does not exist in this workspace (it may have been deleted).',
      coded('credential.notInWorkspace'),
    );
  }
  if (String(row.kind) !== 'error_tracker') {
    return failure(
      422,
      'credential_kind',
      'An error tracker needs a credential of the error tracker kind.',
      coded('tracker.credentialKind'),
    );
  }
  let secret: string | undefined;
  try {
    secret = await useCredentialSecret(
      db,
      masterKey,
      { workspaceId, id: credentialId, purpose: use.purpose },
      use.actor,
      use.now,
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
      'That credential does not exist.',
      coded('credential.notFound'),
    );
  }
  return adapterForSecret(secret, net);
}

/** The HTTP status each code answers with. The message is the connector's fixed sentence; the code is for the screens. */
const STATUS: Record<TrackerErrorCode, Failure['status']> = {
  tracker_url_invalid: 422,
  tracker_url_blocked: 422,
  tracker_unreachable: 502,
  tracker_not_recognised: 422,
  tracker_auth: 422,
  tracker_forbidden: 422,
  tracker_not_found: 422,
  tracker_rate_limited: 429,
  tracker_unavailable: 502,
  tracker_too_large: 502,
  tracker_redirect: 502,
};

/** A response for whatever a call to a tracker threw. The text of a tracker's answer is never in it. */
export function trackerFailure(error: unknown, secret = ''): Failure {
  if (!(error instanceof TrackerError)) {
    return failure(
      502,
      'tracker_unavailable',
      'The tracker request could not be completed. Try again in a moment.',
      coded(messageCode('tracker_unavailable')),
    );
  }
  const message = secret ? error.message.split(secret).join('[redacted]') : error.message;
  if (error.code === 'tracker_rate_limited') {
    const wait = error.retryAfterSeconds ?? 60;
    return {
      ok: false,
      status: 429,
      body: {
        error: error.code,
        message,
        ...coded(messageCode('tracker_rate_limited')),
        retryAfterSeconds: wait,
      },
      headers: { 'Retry-After': String(wait) },
    };
  }
  const status = error.code === 'tracker_unreachable' && error.timedOut ? 504 : STATUS[error.code];
  return failure(
    status === 504 ? 504 : status,
    error.code,
    message,
    coded(messageCode(error.code)),
  );
}

/** `tracker_not_found` as the dot.case message code `tracker.notFound` (the catalog of the web app, docs/i18n-server.md). */
export const messageCode = (code: TrackerErrorCode): string =>
  `tracker.${code.replace(/^tracker_/, '').replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())}`;

/** The code of a failure for the sync record: the connector's code, never a sentence. */
export const failureCode = (f: Failure): string => String(f.body.error);
