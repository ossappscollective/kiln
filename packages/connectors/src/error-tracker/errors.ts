import type { TrackerErrorCode } from '@kiln/core';
import { redactSecrets } from '../errors.ts';

/**
 * Typed errors of the error tracker connector. The code is one of `TRACKER_ERROR_CODES` (core); the message is a fixed sentence per code: a tracker's own
 * text is never copied into it (it can name ids and echo a request), `redactSecrets` runs over it anyway, and the token is never part of an error.
 */
const MESSAGES: Record<TrackerErrorCode, string> = {
  tracker_url_invalid:
    'The address of the tracker is not usable. Use https://host, with no user name, query or fragment.',
  tracker_url_blocked:
    'This server may not reach that address (a private or loopback address needs the server switch KILN_TRACKER_ALLOW_PRIVATE_URLS).',
  tracker_unreachable:
    'Could not reach the tracker. Check the address and that this server can reach it, then try again.',
  tracker_not_recognised:
    'The address answers, but it is not a Sentry, GlitchTip or Bugsink this server knows.',
  tracker_auth:
    'The tracker did not accept the token. Check that it is correct and has not been revoked.',
  tracker_forbidden:
    'The tracker accepted the token, but it may not read that. Allow reading organisations, projects, releases and issues.',
  tracker_not_found: 'The tracker has no such organisation or project, or the token cannot see it.',
  tracker_rate_limited: 'The tracker said to slow down. Try again in a few minutes.',
  tracker_unavailable:
    'The tracker had a problem or answered with something this server could not read. Try again later.',
  tracker_too_large: 'The tracker sent a larger answer than this server accepts.',
  tracker_redirect:
    'The tracker answered with a redirect, which is never followed. Use its final address.',
};

export class TrackerError extends Error {
  readonly code: TrackerErrorCode;
  readonly status?: number;
  readonly timedOut: boolean;
  readonly retryAfterSeconds?: number;
  constructor(
    code: TrackerErrorCode,
    options: {
      status?: number | undefined;
      timedOut?: boolean | undefined;
      retryAfterSeconds?: number | undefined;
      known?: Iterable<string> | undefined;
    } = {},
  ) {
    super(redactSecrets(MESSAGES[code], options.known ?? []));
    this.name = 'TrackerError';
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
    this.timedOut = options.timedOut === true;
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const isTrackerError = (v: unknown): v is TrackerError => v instanceof TrackerError;
export const trackerErrorMessage = (code: TrackerErrorCode): string => MESSAGES[code];
