import { isBytes, type Replay } from './fixture.ts';
import { splitUrl } from './key.ts';

/**
 * The fake API of the hosted demo: a `fetch` that answers the app's own addresses (`/api/...` and `/demo/...`) from the recording and
 * hands everything else (its scripts, language files) to the real `fetch`. The words of the refusal are in `locales/errors` under the
 * code `demo.readOnly`; `message` is the English fallback the app shows when it has no catalog for the code.
 */
export const READ_ONLY_MESSAGE =
  'This is a recorded demo: you can look at every screen, but nothing you do is saved.';

/** Addresses of the server: the API and the demo status route. */
export const isServerPath = (path: string): boolean =>
  path.startsWith('/api/') || path === '/api' || path.startsWith('/demo/');

const reply = (
  status: number,
  type: string,
  body: BodyInit | null,
  extra?: Record<string, string>,
): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': type, 'x-static-demo': 'recorded', ...extra },
  });

const jsonReply = (status: number, value: unknown, extra?: Record<string, string>): Response =>
  reply(status, 'application/json', JSON.stringify(value), extra);

/** The bytes of a recorded image or file. */
function bytesOf(b64: string): Uint8Array {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** What happened to one request of the app, for `window.__kilnStaticDemo` (a way to see what the recording could not answer). */
export type Outcome = 'exact' | 'path' | 'empty' | 'miss' | 'refused';
export type DemoFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function createDemoFetch(
  replay: Replay,
  passThrough: DemoFetch,
  onOutcome: (outcome: Outcome, method: string, url: string) => void = () => {},
): DemoFetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (
      init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    ).toUpperCase();
    const { path } = splitUrl(url);
    // An address on another host is never answered here (the demo makes no third-party request, and is not asked to).
    const foreign = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !url.startsWith(location.origin);
    if (foreign || !isServerPath(path)) return passThrough(input, init);

    if (method !== 'GET' && method !== 'HEAD') {
      const recorded = replay.findRecordedWrite(method, url);
      if (recorded) {
        onOutcome('exact', method, url);
        return typeof recorded.body === 'string'
          ? reply(recorded.status, recorded.type, recorded.body)
          : reply(recorded.status, recorded.type, JSON.stringify(recorded.body));
      }
      onOutcome('refused', method, url);
      return jsonReply(403, {
        error: 'static_demo',
        code: 'demo.readOnly',
        message: READ_ONLY_MESSAGE,
      });
    }
    const found = replay.find('GET', url);
    onOutcome(found ? found.how : 'miss', method, url);
    if (!found) {
      return jsonReply(404, {
        error: 'not_in_static_demo',
        message: 'This part of the app was not recorded for the hosted demo.',
      });
    }
    if (found.status === 204 || found.body === undefined || found.body === null) {
      return reply(
        found.status,
        found.type,
        found.status === 204 ? null : '',
        found.how === 'empty' ? { 'x-static-demo': 'empty' } : undefined,
      );
    }
    if (isBytes(found.body)) {
      return reply(
        found.status,
        found.body.type || found.type,
        bytesOf(found.body.b64) as BodyInit,
      );
    }
    const extra = found.how === 'empty' ? { 'x-static-demo': 'empty' } : undefined;
    return typeof found.body === 'string'
      ? reply(found.status, found.type, found.body, extra)
      : reply(found.status, found.type, JSON.stringify(found.body), extra);
  };
}
