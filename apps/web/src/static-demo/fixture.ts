import { pathOfKey, requestKey, sortedQuery, splitUrl, templateOfPath } from './key.ts';

/**
 * The recorded fixture (written by `scripts/demo-static/record.mjs`) and how a request finds its answer in it.
 *
 *   { version: 1, recordedAt, workspaceId, bodies: [...], entries: { "GET /api/x?a=1": { s: 200, t: "application/json", b: 0 } } }
 *
 * `bodies` holds each distinct answer once; an entry points to it by index. A body is a JSON value (a JSON answer), a string (text) or
 * `{ b64, type }` (bytes: an image).
 */
export type Entry = { s: number; t: string; b: number };
export type Fixture = {
  version: 1;
  recordedAt: number;
  workspaceId?: string;
  bodies: unknown[];
  entries: Record<string, Entry>;
};
export type Found = {
  status: number;
  type: string;
  body: unknown;
  how: 'exact' | 'path' | 'empty';
};

const json = (v: unknown) => v !== null && typeof v === 'object';
const isBytes = (v: unknown): v is { b64: string; type: string } =>
  json(v) && typeof (v as { b64?: unknown }).b64 === 'string';

/** How many parameters two sorted queries share (name and value). */
function sharedParams(a: [string, string][], b: [string, string][]): number {
  const have = new Set(b.map(([n, v]) => `${n}=${v}`));
  let n = 0;
  for (const [name, value] of a) if (have.has(`${name}=${value}`)) n++;
  return n;
}

/** An empty twin of a recorded answer: arrays emptied, numbers zero, objects kept in shape. Null when the answer has no list in it. */
export function emptyTwin(value: unknown): { value: unknown; lists: number } | null {
  let lists = 0;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      lists++;
      return [];
    }
    if (typeof v === 'number') return 0;
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [name, item] of Object.entries(v)) out[name] = walk(item);
      return out;
    }
    return v;
  };
  const twin = walk(value);
  return lists > 0 ? { value: twin, lists } : null;
}

export class Replay {
  private byPath = new Map<string, { key: string; params: [string, string][] }[]>();
  private byTemplate = new Map<string, string[]>();

  readonly fixture: Fixture;

  constructor(fixture: Fixture) {
    this.fixture = fixture;
    for (const key of Object.keys(fixture.entries)) {
      const [method = '', ...rest] = key.split(' ');
      if (method !== 'GET') continue;
      const { path, params } = splitUrl(rest.join(' '));
      const list = this.byPath.get(path) ?? [];
      list.push({ key, params });
      this.byPath.set(path, list);
      const template = templateOfPath(path);
      const siblings = this.byTemplate.get(template) ?? [];
      siblings.push(key);
      this.byTemplate.set(template, siblings);
    }
  }

  private at(key: string, how: Found['how']): Found | null {
    const entry = this.fixture.entries[key];
    if (!entry) return null;
    return { status: entry.s, type: entry.t, body: this.fixture.bodies[entry.b], how };
  }

  /**
   * The answer to a GET. 1. The exact key. 2. The same path with another query: the recorded query that shares the most
   * parameters (an app opened with another date range still shows data). 3. For an address nobody recorded whose shape a sibling shows
   * (the same endpoint of another app), an empty answer of that shape: a list endpoint reads as "nothing here yet". 4. Nothing.
   */
  find(method: string, url: string): Found | null {
    // Only reads are ever answered; a write has no recording.
    if (method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') return null;
    const key = requestKey('GET', url);
    const exact = this.at(key, 'exact');
    if (exact) return exact;
    const { path, params } = splitUrl(url);
    const same = this.byPath.get(path);
    if (same && same.length > 0) {
      let best = same[0] as (typeof same)[number];
      let score = -1;
      for (const candidate of same) {
        const s = sharedParams(params, candidate.params);
        if (s > score) {
          best = candidate;
          score = s;
        }
      }
      return this.at(best.key, 'path');
    }
    const siblings = this.byTemplate.get(templateOfPath(path));
    for (const sibling of siblings ?? []) {
      const entry = this.fixture.entries[sibling];
      if (entry?.s !== 200 || !entry.t.includes('json')) continue;
      const twin = emptyTwin(this.fixture.bodies[entry.b]);
      if (twin) return { status: 200, type: entry.t, body: twin.value, how: 'empty' };
    }
    return null;
  }

  /**
   * The answer to a request that is not a GET, only when the recorder kept one for exactly this method and address (a few writes that only
   * read, such as inspecting a build file: `READ_ONLY_WRITES` in `scripts/demo-static/lib.mjs`). Every other write has no recording.
   */
  findRecordedWrite(method: string, url: string): Found | null {
    if (method.toUpperCase() === 'GET' || method.toUpperCase() === 'HEAD') return null;
    return this.at(requestKey(method, url), 'exact');
  }

  /** The recorded bytes of an image address, as a data: URL, or null. */
  imageUrl(url: string): string | null {
    const found = this.find('GET', url);
    if (!found || found.how === 'empty' || !isBytes(found.body)) return null;
    return `data:${found.body.type || found.type};base64,${found.body.b64}`;
  }
}

export { isBytes, pathOfKey, sortedQuery };
