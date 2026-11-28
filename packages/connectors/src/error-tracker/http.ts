import { normalizeTrackerBaseUrl } from '@kiln/core';
import { redactSecrets, secretStrings } from '../errors.ts';
import { TrackerError } from './errors.ts';

/**
 * The one way every tracker adapter talks to a tracker: GET only, `Authorization: Bearer <token>`, a time limit, a size cap, no redirect ever followed (it would carry
 * the token to another address), a rate-limit aware pause, and pagination that never leaves the host the base URL names.
 *
 * - `fetch`, `sleep` and `now` are injected: tests use fakes; the server passes a `fetch` that refuses private addresses (services/translate-net.ts).
 * - Throws only `TrackerError`. The text of a tracker's answer, the address and the token never reach a message.
 * - A `429` waits for `Retry-After` when that is short (at most `maxWaitMs`) and retries up to `retries` times; a longer wait is an error with the seconds. Sentry's
 *   `X-Sentry-Rate-Limit-Remaining: 0` with a `X-Sentry-Rate-Limit-Reset` pauses the next request until the reset (same cap). GlitchTip sends no such header.
 * - The token lives in this closure only.
 */

export const DEFAULT_TRACKER_TIMEOUT_MS = 20_000;
export const DEFAULT_TRACKER_MAX_BYTES = 6 * 1024 * 1024;
export const DEFAULT_TRACKER_MAX_WAIT_MS = 30_000;
export const DEFAULT_TRACKER_RETRIES = 2;

export type TrackerHttpOptions = {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  maxResponseBytes?: number | undefined;
  maxWaitMs?: number | undefined;
  retries?: number | undefined;
  userAgent?: string | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
};

export type TrackerResponse = {
  status: number;
  /** The parsed body, or `undefined` when it was empty or not JSON (a detection probe tolerates that). */
  body: unknown;
  headers: Headers;
};

export type GetOptions = {
  /** Statuses that are an answer and not an error (a probe tolerates `404`). */
  allow?: readonly number[] | undefined;
  /** A larger cap for one call (the events list is big). */
  maxBytes?: number | undefined;
};

export type TrackerHttp = {
  /** The base URL as normalised (no trailing slash). */
  readonly baseUrl: string;
  /** The clock of this client (a test injects one). */
  now(): number;
  /** `path` starts with `/` and may hold a query string. */
  get(path: string, options?: GetOptions): Promise<TrackerResponse>;
  /** Follows pages from `path`: `nextOf` returns the next path of a response (or null). Stops at `maxPages` and says it was cut. */
  pages<T>(
    path: string,
    read: (body: unknown) => T[],
    nextOf: (r: TrackerResponse) => string | null,
    options?: { maxPages?: number | undefined; maxItems?: number | undefined } & GetOptions,
  ): Promise<{ items: T[]; truncated: boolean }>;
};

const SAFE_PATH = /^\/[A-Za-z0-9._~/%:@+=&?,*()!'-]*$/;

/** Seconds of a Retry-After header (a number of seconds); null when absent or not a number. */
const retryAfterSeconds = (header: string | null): number | null => {
  if (header === null) return null;
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.ceil(n), 3600) : null;
};

async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  const body = response.body;
  if (!body) {
    const text = await response.text();
    return text.length > maxBytes ? undefined : text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The path and query of a URL a tracker sent for the next page, re-based on our own base URL: its host is never used, so a page link cannot lead the token elsewhere. */
export function rebase(baseUrl: string, link: string): string | null {
  let u: URL;
  try {
    u = new URL(link, baseUrl);
  } catch (_e) {
    return null;
  }
  const prefix = new URL(baseUrl).pathname.replace(/\/+$/, '');
  const path =
    prefix && u.pathname.startsWith(`${prefix}/`) ? u.pathname.slice(prefix.length) : u.pathname;
  const full = `${path}${u.search}`;
  return SAFE_PATH.test(full) && !full.includes('..') && !full.startsWith('//') ? full : null;
}

export function createTrackerHttp(options: TrackerHttpOptions): TrackerHttp {
  const base = normalizeTrackerBaseUrl(options.baseUrl);
  if (!base.ok) throw new TrackerError('tracker_url_invalid');
  const baseUrl = base.url;
  const token = options.token.trim();
  // A token with a space or a line break cannot be a token (and could split a header).
  if (!token || /\s/.test(token)) throw new TrackerError('tracker_auth');
  const known = [...secretStrings(token), token];
  const send = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TRACKER_TIMEOUT_MS;
  const defaultMax = options.maxResponseBytes ?? DEFAULT_TRACKER_MAX_BYTES;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_TRACKER_MAX_WAIT_MS;
  const retries = options.retries ?? DEFAULT_TRACKER_RETRIES;
  const userAgent = options.userAgent ?? 'kiln';
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const fail = (
    code: ConstructorParameters<typeof TrackerError>[0],
    extra: ConstructorParameters<typeof TrackerError>[1] = {},
  ) => new TrackerError(code, { ...extra, known });

  /** Until when the tracker asked us to wait (epoch ms), from a rate-limit header. */
  let pausedUntil = 0;

  async function once(
    path: string,
    maxBytes: number,
  ): Promise<{ response: Response; text: string | undefined }> {
    const limit = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      limit.abort();
    }, timeoutMs);
    try {
      const response = await send(`${baseUrl}${path}`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          'user-agent': userAgent,
        },
        redirect: 'manual',
        signal: limit.signal,
      });
      return { response, text: await readCapped(response, maxBytes) };
    } catch (error) {
      if (error instanceof TrackerError) throw error;
      const name = error instanceof Error ? error.name : '';
      const message = error instanceof Error ? error.message : '';
      // The guarded fetch of the server throws a plain `blocked` for an address it refuses and `too large` for an answer over its cap.
      if (message === 'blocked') throw fail('tracker_url_blocked');
      if (message === 'too large' || name === 'TooLargeError') throw fail('tracker_too_large');
      if (timedOut || name === 'TimeoutError')
        throw fail('tracker_unreachable', { timedOut: true });
      throw fail('tracker_unreachable');
    } finally {
      clearTimeout(timer);
    }
  }

  async function get(path: string, o: GetOptions = {}): Promise<TrackerResponse> {
    if (!SAFE_PATH.test(path) || path.includes('..') || path.startsWith('//'))
      throw fail('tracker_url_invalid');
    const maxBytes = o.maxBytes ?? defaultMax;
    for (let attempt = 0; ; attempt += 1) {
      const wait = pausedUntil - now();
      if (wait > 0) {
        if (wait > maxWaitMs)
          throw fail('tracker_rate_limited', { retryAfterSeconds: Math.ceil(wait / 1000) });
        await sleep(wait);
        // The wait is over (the clock moved on by itself in real life; a test's sleep does not move it).
        pausedUntil = 0;
      }
      const { response, text } = await once(path, maxBytes);
      const status = response.status;
      // Sentry: when the budget is spent, the next call waits for its reset.
      if (response.headers.get('x-sentry-rate-limit-remaining') === '0') {
        const reset = Number(response.headers.get('x-sentry-rate-limit-reset'));
        if (Number.isFinite(reset) && reset * 1000 > now()) pausedUntil = reset * 1000;
      }
      if (status === 429) {
        const seconds = retryAfterSeconds(response.headers.get('retry-after')) ?? 5;
        if (attempt < retries && seconds * 1000 <= maxWaitMs) {
          pausedUntil = now() + seconds * 1000;
          continue;
        }
        throw fail('tracker_rate_limited', { status, retryAfterSeconds: Math.max(seconds, 1) });
      }
      if (status >= 300 && status < 400) throw fail('tracker_redirect', { status });
      const allowed = (o.allow ?? []).indexOf(status) !== -1;
      if (!allowed) {
        if (status === 401) throw fail('tracker_auth', { status });
        if (status === 403) throw fail('tracker_forbidden', { status });
        if (status === 404) throw fail('tracker_not_found', { status });
        if (status >= 500 || status < 200 || status >= 300)
          throw fail('tracker_unavailable', { status });
      }
      if (text === undefined) throw fail('tracker_too_large', { status });
      let body: unknown;
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch (_e) {
          // A detection probe tolerates a page that is not JSON; anything else wanted JSON.
          if (!allowed) throw fail('tracker_unavailable', { status });
        }
      }
      return { status, body, headers: response.headers };
    }
  }

  async function pages<T>(
    path: string,
    read: (body: unknown) => T[],
    nextOf: (r: TrackerResponse) => string | null,
    o: { maxPages?: number | undefined; maxItems?: number | undefined } & GetOptions = {},
  ): Promise<{ items: T[]; truncated: boolean }> {
    const maxPages = o.maxPages ?? 5;
    const maxItems = o.maxItems ?? 2000;
    const items: T[] = [];
    let next: string | null = path;
    let truncated = false;
    for (let page = 0; next !== null; page += 1) {
      if (page >= maxPages || items.length >= maxItems) {
        truncated = true;
        break;
      }
      const r: TrackerResponse = await get(next, o);
      items.push(...read(r.body));
      const link = nextOf(r);
      next = link === null ? null : rebase(baseUrl, link);
    }
    return { items, truncated };
  }

  return { baseUrl, now, get, pages };
}

/** `Link` of Sentry and GlitchTip: the next page, or null. GlitchTip 7 wraps the whole value as a Python set (`{'<...>; rel="next"; results="true"'}`): the wrapper is stripped. */
export function nextFromLinkHeader(header: string | null): string | null {
  if (!header) return null;
  const text = header
    .trim()
    .replace(/^\{\s*'/, '')
    .replace(/'\s*\}$/, '');
  for (const part of text.split(/,\s*(?=<)/)) {
    const m = /^\s*<([^>]+)>(.*)$/.exec(part);
    if (!m) continue;
    const params = m[2] as string;
    if (/rel="next"/.test(params) && !/results="false"/.test(params)) return m[1] as string;
  }
  return null;
}

export { redactSecrets };
