import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A fake tracker for tests: `routes` maps a path (with its query) to a JSON body or a function that answers; it records every request. */
export type FakeAnswer = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  raw?: string;
};
export type FakeRoutes = Record<string, FakeAnswer | ((url: URL) => FakeAnswer)>;

export function fakeTracker(routes: FakeRoutes, base = 'https://tracker.example') {
  const calls: { url: string; headers: Record<string, string>; init: RequestInit }[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({ url: `${url.pathname}${url.search}`, headers, init: init ?? {} });
    if (url.origin !== new URL(base).origin) throw new Error('unexpected host');
    const key = `${url.pathname}${url.search}`;
    const hit = routes[key] ?? routes[url.pathname];
    if (!hit)
      return new Response(JSON.stringify({ detail: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    const a = typeof hit === 'function' ? hit(url) : hit;
    const text = a.raw ?? (a.body === undefined ? '' : JSON.stringify(a.body));
    return new Response(text, {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json', ...(a.headers ?? {}) },
    });
  };
  return { fetch: impl as typeof fetch, calls };
}

const FIXTURES = fileURLToPath(
  new URL('../../../../docs/spikes/error-tracker-fixtures/', import.meta.url),
);

/** A sanitised response of the GlitchTip 7.0.0 spike. */
export const glitchtipFixture = <T = unknown>(name: string): T =>
  JSON.parse(readFileSync(`${FIXTURES}glitchtip/${name}.json`, 'utf8')) as T;

/** A hand written response from a tracker's documentation. UNVERIFIED against a live instance. */
export const handFixture = <T = unknown>(dir: 'sentry' | 'bugsink', name: string): T =>
  JSON.parse(readFileSync(`${FIXTURES}${dir}/${name}.json`, 'utf8')) as T;

export const glitchtipLinkHeader = (): string =>
  readFileSync(`${FIXTURES}glitchtip/link-header.txt`, 'utf8').trim();
