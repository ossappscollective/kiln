/**
 * The key of a recorded request (docs/demo.md, "Hosted demo"): the method, the path and the query with its parameters sorted, so the
 * same request always has the same key however the app (or the recorder) wrote the query. Shared by the recorder
 * (`scripts/demo-static/record.mjs`) and the replay layer, which is why it is plain TypeScript with no import.
 */

/** The path and the query of an address, whatever form it is written in (relative, absolute, with a fragment). */
export function splitUrl(url: string): { path: string; params: [string, string][] } {
  let rest = url;
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(rest);
  if (origin) rest = rest.slice(origin[0].length);
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const at = rest.indexOf('?');
  const path = (at < 0 ? rest : rest.slice(0, at)) || '/';
  const params: [string, string][] = [];
  if (at >= 0)
    for (const [name, value] of new URLSearchParams(rest.slice(at + 1))) params.push([name, value]);
  params.sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1,
  );
  return { path, params };
}

/** The sorted query of an address as written in a key (`a=1&b=2`, percent-encoded), or ''. */
export function sortedQuery(params: [string, string][]): string {
  return params
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
}

/** `GET /api/x?a=1&b=2`: the method in capitals, the path, and the sorted query when there is one. */
export function requestKey(method: string, url: string): string {
  const { path, params } = splitUrl(url);
  const query = sortedQuery(params);
  return `${method.toUpperCase()} ${path}${query ? `?${query}` : ''}`;
}

/** The part of a key before the query. */
export const pathOfKey = (key: string): string => {
  const at = key.indexOf('?');
  return at < 0 ? key : key.slice(0, at);
};

/** The path with every id-like segment (a UUID, a long hex string, a number) replaced by `:id`: what two apps' endpoints have in common. */
export function templateOfPath(path: string): string {
  return path
    .split('/')
    .map((part) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part) ||
      /^[0-9a-f]{24,}$/i.test(part) ||
      /^\d+$/.test(part)
        ? ':id'
        : part,
    )
    .join('/');
}
