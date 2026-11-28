import { isTrackerBackend, type TrackerBackend } from '@kiln/core';
import { createBugsinkAdapter } from './bugsink.ts';
import { TrackerError } from './errors.ts';
import { createGlitchtipAdapter } from './glitchtip.ts';
import { createTrackerHttp, type TrackerHttp, type TrackerHttpOptions } from './http.ts';
import { rec } from './read.ts';
import { createSentryAdapter } from './sentry.ts';
import type { TrackerAdapter } from './types.ts';

export * from './bugsink.ts';
export * from './errors.ts';
export * from './glitchtip.ts';
export * from './http.ts';
export * from './sentry.ts';
export * from './types.ts';

/**
 * Which backend answers at a base URL, asked with the token (docs/adr/0075-error-tracker.md). A person may name it; otherwise `sentry.io` is Sentry and every other
 * address is asked in this order, each a cheap `GET`:
 *   1. `/api/settings/` has the key `iPaidForGlitchTip`: GlitchTip (7.0.0 verified).
 *   2. `/api/canonical/0/projects/` answers `200` with `results`: Bugsink; a `401` or `403` there is the token's problem (only Bugsink has that route).
 *   3. `/api/0/organizations/` answers `200` with a list: Sentry.
 * Anything else is `tracker_not_recognised`. A page that is not JSON (a login page) is never a match.
 */
export async function detectBackend(http: TrackerHttp): Promise<TrackerBackend> {
  const host = new URL(http.baseUrl).hostname.toLowerCase();
  if (host === 'sentry.io' || host.endsWith('.sentry.io')) return 'sentry';
  const settings = await http.get('/api/settings/', { allow: [401, 403, 404] }).catch((e) => {
    if (e instanceof TrackerError && e.code === 'tracker_unavailable') return undefined;
    throw e;
  });
  if (
    settings &&
    settings.status === 200 &&
    rec(settings.body) &&
    'iPaidForGlitchTip' in (rec(settings.body) as object)
  )
    return 'glitchtip';
  const bugsink = await http
    .get('/api/canonical/0/projects/', { allow: [401, 403, 404] })
    .catch(() => undefined);
  if (
    bugsink &&
    bugsink.status === 200 &&
    rec(bugsink.body) &&
    Array.isArray(rec(bugsink.body)?.results)
  )
    return 'bugsink';
  if (bugsink && (bugsink.status === 401 || bugsink.status === 403) && rec(bugsink.body)) {
    throw new TrackerError(bugsink.status === 401 ? 'tracker_auth' : 'tracker_forbidden', {
      status: bugsink.status,
    });
  }
  const sentry = await http
    .get('/api/0/organizations/', { allow: [401, 403, 404] })
    .catch(() => undefined);
  if (sentry && sentry.status === 200 && Array.isArray(sentry.body)) return 'sentry';
  if (sentry && (sentry.status === 401 || sentry.status === 403) && rec(sentry.body))
    throw new TrackerError(sentry.status === 401 ? 'tracker_auth' : 'tracker_forbidden', {
      status: sentry.status,
    });
  throw new TrackerError('tracker_not_recognised');
}

export type TrackerOptions = TrackerHttpOptions & { backend?: TrackerBackend | string | undefined };

/** An adapter for the named backend, or for the one detected at the address. */
export async function createTrackerAdapter(options: TrackerOptions): Promise<TrackerAdapter> {
  const http = createTrackerHttp(options);
  const backend = isTrackerBackend(options.backend) ? options.backend : await detectBackend(http);
  return adapterFor(backend, http);
}

export function adapterFor(backend: TrackerBackend, http: TrackerHttp): TrackerAdapter {
  switch (backend) {
    case 'glitchtip':
      return createGlitchtipAdapter(http);
    case 'bugsink':
      return createBugsinkAdapter(http);
    case 'sentry':
      return createSentryAdapter(http);
  }
}
