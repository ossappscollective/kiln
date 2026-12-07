// Pure parts of the recorder (record.mjs): request keys, the sanitiser, the fixture builder and the checks. No browser, no network, no files,
// so `node --test` covers them (lib.test.mjs). The request key is the same module the hosted demo uses to find an answer.
import { createHash } from 'node:crypto';

export { requestKey, splitUrl, templateOfPath } from '../../apps/web/src/static-demo/key.ts';

import { requestKey } from '../../apps/web/src/static-demo/key.ts';

/** The answers worth keeping: the API, plus the demo status route the shell reads once at start. */
export function isRecordable(url) {
  let path;
  try {
    path = new URL(url, 'http://x').pathname;
  } catch {
    return false;
  }
  return path.startsWith('/api/') || path === '/demo/status';
}

/**
 * Requests that are not GET but only read: the Test builds screen reads the build number of each CI artifact with a POST that unpacks
 * the file and answers (it saves nothing that matters). The recorder lets exactly these through and keeps their answers, keyed by
 * method and address (the body is not part of the key). Every other write is refused during the walk and by the hosted demo.
 */
export const READ_ONLY_WRITES = [
  /^\/api\/workspaces\/[^/]+\/apps\/[^/]+\/builds\/artifacts\/[^/]+\/inspect$/,
];

export function isReadOnlyWrite(method, url) {
  if (method.toUpperCase() !== 'POST') return false;
  let path;
  try {
    path = new URL(url, 'http://x').pathname;
  } catch {
    return false;
  }
  return READ_ONLY_WRITES.some((re) => re.test(path));
}

// ---------------------------------------------------------------------------------------------
// The sanitiser. The demo server is a throwaway and its data is made up, but a recording is committed and served to the world, so
// nothing that belongs to a session, to a machine or to a secret may stay in it.

/** Names of JSON members whose string value is replaced, whatever it is (session state, one-time codes, secrets). */
const SECRET_NAME =
  /^(csrf|csrf_?token|session|session_?id|session_?token|secret|client_?secret|password|passphrase|private_?key|grant|step_?up_?grant|challenge|totp_?secret|otp|otpauth|recovery_?codes?|authorization|cookie|set-cookie|access_?token|refresh_?token|api_?key|bearer)$/i;

/** Strings that look like a credential wherever they appear (a GitHub token, a private key, a JWT, an API token of this product, a bearer header). */
export const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/,
  /\bkiln_(?:pat|tok|api|sk)_[A-Za-z0-9]{16,}/,
];

export const REDACTED = '[removed from the recording]';
/** The folder the demo keeps its files in is part of every absolute path it could leak. */
export const DEMO_DIR_NAME = '.kiln-demo';

/** Replaces the absolute folders of this run (the demo folder, the repository, the home folder) by short placeholders. */
export function scrubPaths(text, { dirs = [] } = {}) {
  let out = text;
  const list = [...dirs]
    .filter((d) => typeof d === 'string' && d.length > 3)
    .sort((a, b) => b.length - a.length);
  for (const dir of list) out = out.split(dir).join('/demo');
  return out;
}

/** Walks a JSON value: secret-named members and secret-looking strings are replaced, absolute folders scrubbed. */
export function sanitiseValue(value, ctx = {}, name = '') {
  if (typeof value === 'string') {
    if (name && SECRET_NAME.test(name) && value !== '') return REDACTED;
    const text = scrubPaths(value, ctx);
    return SECRET_PATTERNS.some((p) => p.test(text)) ? REDACTED : text;
  }
  if (Array.isArray(value)) return value.map((v) => sanitiseValue(v, ctx, name));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitiseValue(v, ctx, k);
    return out;
  }
  return value;
}

/** The sanitised body of one response: JSON is walked, other text is scrubbed, bytes are kept as they are. */
export function sanitiseBody(buffer, contentType, ctx = {}) {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (type.includes('json')) {
    let parsed;
    try {
      parsed = JSON.parse(buffer.toString('utf8'));
    } catch {
      return { kind: 'text', value: scrubPaths(buffer.toString('utf8'), ctx) };
    }
    return { kind: 'json', value: sanitiseValue(parsed, ctx) };
  }
  if (type.startsWith('text/') || type === 'application/xml') {
    return { kind: 'text', value: scrubPaths(buffer.toString('utf8'), ctx) };
  }
  return { kind: 'bytes', value: { b64: buffer.toString('base64'), type } };
}

// ---------------------------------------------------------------------------------------------
// The fixture

const stable = (value) => JSON.stringify(value);

export class FixtureBuilder {
  constructor({ workspaceId, recordedAt }) {
    this.workspaceId = workspaceId;
    this.recordedAt = recordedAt;
    this.bodies = [];
    this.index = new Map(); // body hash -> index
    this.entries = {};
    this.skipped = [];
  }

  /** Adds an answer (a GET, or one of the read-only writes above); the first answer to a key wins (a later one is the same screen read again). Returns true when it was new. */
  add(method, url, status, contentType, body) {
    if (method.toUpperCase() !== 'GET' && !isReadOnlyWrite(method, url)) {
      this.skipped.push(`${method.toUpperCase()} ${url}`);
      return false;
    }
    const key = requestKey(method, url);
    if (key in this.entries) return false;
    const type =
      (contentType ?? '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    let b = -1;
    if (body !== undefined && body !== null) {
      const hash = createHash('sha1').update(stable(body.value)).digest('hex');
      b = this.index.get(hash) ?? -1;
      if (b < 0) {
        b = this.bodies.length;
        this.bodies.push(body.value);
        this.index.set(hash, b);
      }
    }
    this.entries[key] = { s: status, t: type, b };
    return true;
  }

  toJSON() {
    const keys = Object.keys(this.entries).sort();
    const entries = {};
    for (const k of keys) entries[k] = this.entries[k];
    return {
      version: 1,
      recordedAt: this.recordedAt,
      workspaceId: this.workspaceId,
      bodies: this.bodies,
      entries,
    };
  }
}

/** Bodies of no use to the replay (an empty body stays an entry with `b: -1`). Returns a compact JSON string of the fixture. */
export const serialise = (fixture) => JSON.stringify(fixture);

/** Every string of a fixture that matches a forbidden word or a secret pattern: `[{ where, what }]`. Empty means clean. */
export function findLeaks(
  fixture,
  { forbidden = [DEMO_DIR_NAME], patterns = SECRET_PATTERNS } = {},
) {
  const leaks = [];
  const visit = (value, where) => {
    if (typeof value === 'string') {
      for (const word of forbidden)
        if (word && value.includes(word)) leaks.push({ where, what: word });
      for (const p of patterns) if (p.test(value)) leaks.push({ where, what: String(p) });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        visit(v, `${where}[${i}]`);
      });
      return;
    }
    if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) visit(v, `${where}.${k}`);
  };
  fixture.bodies.forEach((b, i) => {
    if (b && typeof b === 'object' && typeof b.b64 === 'string') {
      // A picture: look at its bytes as text too (an SVG is text), but never at the base64 as such.
      const text = Buffer.from(b.b64, 'base64').toString('latin1');
      for (const word of forbidden)
        if (word && text.includes(word)) leaks.push({ where: `bodies[${i}] (bytes)`, what: word });
      return;
    }
    visit(b, `bodies[${i}]`);
  });
  for (const key of Object.keys(fixture.entries)) visit(key, `key ${key}`);
  return leaks;
}

/** How many entries and distinct bodies, and the size of the JSON, for the report. */
export function summarise(fixture) {
  const text = serialise(fixture);
  return {
    entries: Object.keys(fixture.entries).length,
    bodies: fixture.bodies.length,
    bytes: Buffer.byteLength(text),
  };
}

// ---------------------------------------------------------------------------------------------
// The routes of the tour

export const WORKSPACE_VIEWS = [
  'portfolio',
  'reviews',
  'pending',
  'aso',
  'repositories',
  'workflows',
  'credentials',
  'members',
  'tokens',
  'webhooks',
  'chat',
  'alerts',
  'audit',
  'settings',
];
export const SETTINGS_SECTIONS = [
  'store-refresh',
  'reviews',
  'releases',
  'translation',
  'analytics',
  'language',
  'confirm',
  'second-factor',
  'mail',
  'ai',
  'mcp',
  'chat',
  'webhooks',
];
export const RELEASE_STEPS = ['build', 'notes', 'assets', 'review', 'confirm'];
export const INSIGHTS_VIEWS = [
  'overview',
  'highlights',
  'countries',
  'ratings',
  'timeline',
  'keywords',
  'terms',
  'ads',
  'experiments',
];
export const ASO_VIEWS = [
  'keywords',
  'listing',
  'competitors',
  'ideas',
  'fit',
  'gaps',
  'markets',
  'terms',
  'rank',
];
export const BUILD_SECTIONS = [
  'submissions',
  'builds',
  'tests',
  'eas-config',
  'eas-updates',
  'workflows',
];
export const APP_SETTINGS_SECTIONS = ['connections', 'releases', 'data', 'display', 'danger'];
export const LIFECYCLE_RANGES = [30, 90, 180, 365];
export const LIFECYCLE_WINDOWS = [7, 14, 28];

/** `#/path?a=1&b=2` with its query sorted: two spellings of one screen are one route. */
export function routeKey(route) {
  const raw = route.replace(/^#/, '');
  const at = raw.indexOf('?');
  const path = at < 0 ? raw : raw.slice(0, at);
  if (at < 0) return `#${path}`;
  const params = [...new URLSearchParams(raw.slice(at + 1))].sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1,
  );
  const query = new URLSearchParams(params).toString();
  return `#${path}${query ? `?${query}` : ''}`;
}

const qs = (query) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** The address of one page of an app: `#/portfolio/<id>[/section]?platform=...&...`. */
export function appRoute(id, section, query = {}) {
  return `#/portfolio/${encodeURIComponent(id)}${section ? `/${section}` : ''}${qs(query)}`;
}

/**
 * Every address the tour opens first (the page itself then offers more: tabs, rows and links are followed by the crawler):
 * the workspace pages, and for each demo app record every page of the app with its views, steps, ranges and settings sections.
 * `apps` is the answer of `GET /api/workspaces/<id>/apps`.
 */
export function planRoutes(apps) {
  const out = [];
  const add = (r) => out.push(r);
  for (const v of WORKSPACE_VIEWS) add(`#/${v}`);
  for (const s of SETTINGS_SECTIONS) add(`#/settings?section=${s}`);
  const groups = new Map();
  for (const a of apps ?? []) {
    if (!a?.id || !a?.platform) continue;
    const list = groups.get(a.name) ?? [];
    list.push(a);
    groups.set(a.name, list);
  }
  for (const a of apps ?? []) if (a?.id) add(`#/reviews?apps=${encodeURIComponent(a.id)}`);
  for (const members of groups.values()) {
    const first = members[0];
    // All platforms of the app together (no platform in the address), and each record on its own.
    const scopes = [
      { id: first.id, platform: null },
      ...members.map((m) => ({ id: m.id, platform: m.platform })),
    ];
    for (const { id, platform } of scopes) {
      const q = (more = {}) => ({ platform, ...more });
      add(appRoute(id, '', q()));
      add(appRoute(id, 'pending', q()));
      add(appRoute(id, 'listing', q()));
      add(appRoute(id, 'listing', q({ view: 'graphics' })));
      add(appRoute(id, 'releases', q()));
      for (const step of RELEASE_STEPS) add(appRoute(id, 'releases', q({ step })));
      add(appRoute(id, 'products', q()));
      add(appRoute(id, 'reviews', q()));
      add(appRoute(id, 'reviews', q({ view: 'testflight' })));
      for (const view of INSIGHTS_VIEWS) add(appRoute(id, 'insights', q({ view })));
      for (const view of ASO_VIEWS) add(appRoute(id, 'insights', q({ view })));
      add(appRoute(id, 'lifecycle', q()));
      // Every range and window on each record of its own platform; the all-platforms scope shows the default and the extremes.
      for (const range of LIFECYCLE_RANGES)
        for (const window of LIFECYCLE_WINDOWS)
          if (
            platform !== null ||
            (range !== 90 && window !== 14 && (range === 30 || range === 365))
          )
            add(
              appRoute(
                id,
                'lifecycle',
                q({ range: range === 90 ? '' : range, window: window === 14 ? '' : window }),
              ),
            );
      add(appRoute(id, 'lifecycle', q({ layout: 'stacked' })));
      add(appRoute(id, 'lifecycle', q({ scale: 'index' })));
      for (const view of ['builds', 'workflows', 'tests']) add(appRoute(id, 'builds', q({ view })));
      for (const section of BUILD_SECTIONS) add(appRoute(id, 'builds', q({ section })));
      for (const section of APP_SETTINGS_SECTIONS) add(appRoute(id, 'settings', q({ section })));
    }
  }
  const seen = new Set();
  return out.filter((r) => {
    const k = routeKey(r);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Hash links the crawler must not follow (an invitation, anything that is not a screen). */
export const skipRoute = (route) =>
  /^#\/(invite|logout|login|setup)\b/.test(route) || !route.startsWith('#/');
