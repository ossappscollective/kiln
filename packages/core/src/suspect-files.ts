// How a file named in a stack frame is matched against the files a release changed (docs/adr/0076-suspects.md). Pure: no I/O, no file is ever opened
// from a frame's path. Written for the ES2017 web build: no flatMap or fromEntries.
//
// The rules, in one place:
// - A frame's file is DATA from an SDK. It is normalised (one slash style, no query string or fragment, no scheme, no `.` and empty segments, the builder's
//   home folder dropped), and refused when it points outside the app: a system or dependency location (`node_modules`, `Pods`, `DerivedData`, `/usr/`,
//   `/System/`, a device container), a pseudo file (`<anonymous>`, `[native code]`), or a path that climbs with `..`.
// - A mobile stack path rarely equals a repository path (bundle prefixes, `webpack:///./`, `app/src/...`, a builder's checkout folder), so the match is the
//   longest common SUFFIX of path segments, compared without case. The matched suffix is the evidence.
// - One segment alone (a file name) matches only when the name is distinctive: `index.ts`, `main.ts`, `utils.ts`, `AppDelegate.swift` and the like exist in
//   every project and match nothing alone. They match with two segments or more.
// - `.js` and `.ts`/`.tsx` (the JS and TS extensions are one family) are the same file after a source map when the frame gives the compiled name.
// - Classes: `exact` (the whole normalised path is the repository path), `long_suffix` (three segments or more), `short_suffix` (two segments, or one
//   distinctive file name), `directory` (the folder matches, the file name does not), `none`. A match says "this frame's file changed in the range"; it never
//   says the change is the cause.

export const FILE_MATCH_CLASSES = [
  'exact',
  'long_suffix',
  'short_suffix',
  'directory',
  'none',
] as const;
export type FileMatchClass = (typeof FILE_MATCH_CLASSES)[number];

/** The longest path of a frame Kiln reads. */
export const MAX_FRAME_PATH = 400;
/** The most segments of a path Kiln compares. */
export const MAX_PATH_SEGMENTS = 40;

/**
 * File names (without the extension, lower case) that exist in nearly every project: one of them alone is never a match. They match when at least one more
 * path segment agrees.
 */
export const GENERIC_NAMES: readonly string[] = [
  'index',
  'main',
  'app',
  'application',
  'utils',
  'util',
  'helpers',
  'helper',
  'types',
  'type',
  'constants',
  'config',
  'configuration',
  'settings',
  'mod',
  'lib',
  'init',
  '__init__',
  'setup',
  'test',
  'tests',
  'module',
  'model',
  'models',
  'view',
  'views',
  'style',
  'styles',
  'common',
  'base',
  'default',
  'router',
  'routes',
  'route',
  'store',
  'service',
  'services',
  'api',
  'client',
  'server',
  'page',
  'layout',
  'component',
  'components',
  'context',
  'provider',
  'hooks',
  'theme',
  'strings',
  'extensions',
  'appdelegate',
  'scenedelegate',
  'viewcontroller',
  'mainactivity',
  'mainapplication',
  'package',
  'program',
  'info',
  'build',
];

/** Folder names that hold code of someone else or of the toolchain: a frame inside one is not code of the app. */
const OUTSIDE_SEGMENTS = [
  'node_modules',
  'pods',
  'deriveddata',
  'sourcepackages',
  '.build',
  '.gradle',
  '.pub-cache',
  '.cocoapods',
  '.yarn',
];
const OUTSIDE_PREFIXES = [
  '/usr/',
  '/system/',
  '/library/developer/',
  '/applications/xcode',
  '/private/var/containers/',
  '/private/var/mobile/containers/',
  '/var/containers/',
  '/var/mobile/containers/',
  '/opt/homebrew/',
  '/nix/store/',
  '/proc/',
  '/data/app/',
  '/system_ext/',
];
/** Extensions of one language family: the compiled file and its source (a bundle written from `.tsx` names the `.js`). */
const EXT_FAMILIES: ReadonlyArray<readonly string[]> = [
  ['js', 'jsx', 'ts', 'tsx', 'mjs', 'mts', 'cjs', 'cts'],
];

export type FramePath = {
  /** The normalised path, `/`-separated, as shown. */
  path: string;
  /** Its segments. */
  segments: string[];
};

/**
 * The normal form of a frame's file name, or null when it is not a file of the app. The input is untrusted: nothing here reads a file.
 * `webpack:///./app/models/X.ts?1a2b` becomes `app/models/X.ts`; `/Users/ci/work/App/Sources/Checkout/Sheet.swift` becomes `work/App/Sources/Checkout/Sheet.swift`
 * (the builder's home folder `/Users/<name>` is dropped); `C:\Users\dev\App\src\a.ts` becomes `App/src/a.ts`.
 */
export function normalizeFramePath(raw: string): FramePath | null {
  if (typeof raw !== 'string') return null;
  let p = raw.trim();
  if (p.length === 0 || p.length > MAX_FRAME_PATH) return null;
  if (/[\u0000-\u001f\u007f]/.test(p)) return null;
  // `<anonymous>`, `[native code]`, `native`, `<unknown>`: not a file.
  if (/^[<[]/.test(p) || p === 'native' || p === 'unknown') return null;
  // A query string or a fragment (cache busters, source map ids) is not part of the path.
  p = p.replace(/[?#].*$/, '');
  p = p.replace(/\\/g, '/');
  // A scheme (`webpack://`, `file://`, `app://`, `http://host`): `webpack://` keeps its namespace as a first segment, `http(s)://host` drops the host.
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(p);
  if (scheme) {
    const name = (scheme[1] as string).toLowerCase();
    p = scheme[2] as string;
    if (name === 'http' || name === 'https') p = p.replace(/^[^/]*/, '');
  }
  // A drive letter (`C:/Users/...`).
  p = p.replace(/^[A-Za-z]:(?=\/)/, '');
  const absolute = p.startsWith('/');
  const lower = `/${p.replace(/^\/+/, '').toLowerCase()}`;
  for (const prefix of OUTSIDE_PREFIXES) if (lower.startsWith(prefix)) return null;
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  // The builder's home folder (`/Users/<name>`, `/home/<name>`, `Users/<name>` after a drive letter) says nothing about the repository.
  const first = (parts[0] ?? '').toLowerCase();
  if (absolute && (first === 'users' || first === 'home') && parts.length > 2) parts.splice(0, 2);
  for (const part of parts) if (OUTSIDE_SEGMENTS.indexOf(part.toLowerCase()) !== -1) return null;
  if (parts.length === 0 || parts.length > MAX_PATH_SEGMENTS) return null;
  if (parts.some((s) => s.length > 200)) return null;
  return { path: parts.join('/'), segments: parts };
}

const splitName = (name: string): { stem: string; ext: string } => {
  const dot = name.lastIndexOf('.');
  return dot <= 0
    ? { stem: name.toLowerCase(), ext: '' }
    : { stem: name.slice(0, dot).toLowerCase(), ext: name.slice(dot + 1).toLowerCase() };
};

/** True for a file name that exists in nearly every project (`index.ts`, `utils.swift`, `AppDelegate.m`). */
export function isGenericName(name: string): boolean {
  return GENERIC_NAMES.indexOf(splitName(name).stem) !== -1;
}

/** The names agree: the same without case, or the same stem with the extension of a compiled twin (`.js` for `.ts`). */
function sameName(a: string, b: string): 'same' | 'twin' | null {
  if (a.toLowerCase() === b.toLowerCase()) return 'same';
  const x = splitName(a);
  const y = splitName(b);
  if (x.stem !== y.stem || x.ext === '' || y.ext === '') return null;
  for (const family of EXT_FAMILIES)
    if (family.indexOf(x.ext) !== -1 && family.indexOf(y.ext) !== -1) return 'twin';
  return null;
}

export type FileMatch = {
  class: FileMatchClass;
  /** The changed file (repository path) that matched; null for `none`. */
  file: string | null;
  /** The matched tail of the path, from the repository's spelling; null for `none`. */
  suffix: string | null;
  /** Segments in the matched suffix. */
  segments: number;
  /** The frame names the compiled twin (`.js`) of the changed file (`.ts`). */
  twin: boolean;
  /** Other changed files that match as well as this one (a file name alone that two folders share): the match is then less certain. */
  others: number;
};

export const NO_MATCH: FileMatch = {
  class: 'none',
  file: null,
  suffix: null,
  segments: 0,
  twin: false,
  others: 0,
};

const RANK: Record<FileMatchClass, number> = {
  exact: 4,
  long_suffix: 3,
  short_suffix: 2,
  directory: 1,
  none: 0,
};

type Scored = { file: string; cls: FileMatchClass; segments: number; twin: boolean };

function score(frame: string[], repo: string[]): Scored | null {
  let n = 0;
  let twin = false;
  // The file name first: a suffix match needs it.
  const fi = frame.length - 1;
  const ri = repo.length - 1;
  const name = sameName(frame[fi] as string, repo[ri] as string);
  if (name !== null) {
    twin = name === 'twin';
    n = 1;
    while (
      n < frame.length &&
      n < repo.length &&
      (frame[fi - n] as string).toLowerCase() === (repo[ri - n] as string).toLowerCase()
    )
      n += 1;
    const whole = n === frame.length && n === repo.length;
    const distinct = !isGenericName(frame[fi] as string);
    let cls: FileMatchClass;
    if (whole && (n >= 2 || distinct)) cls = 'exact';
    else if (n >= 3) cls = 'long_suffix';
    else if (n === 2 || (n === 1 && distinct)) cls = 'short_suffix';
    else return null;
    return { file: repo.join('/'), cls, segments: n, twin };
  }
  // No file name match: the directories. Two folder names in a row (`Checkout/Sheets`) are the evidence; one folder name alone is not.
  const fd = frame.slice(0, -1);
  const rd = repo.slice(0, -1);
  let d = 0;
  while (
    d < fd.length &&
    d < rd.length &&
    (fd[fd.length - 1 - d] as string).toLowerCase() ===
      (rd[rd.length - 1 - d] as string).toLowerCase()
  )
    d += 1;
  if (d >= 2) return { file: repo.join('/'), cls: 'directory', segments: d, twin: false };
  return null;
}

/**
 * The best match of a frame's file among the files changed in a range, or `NO_MATCH`. `frameFile` is the raw name from the tracker, `changed` the repository
 * paths git listed. Capped: at most the first 20,000 changed files are compared.
 */
export function matchFrameFile(frameFile: string, changed: readonly string[]): FileMatch {
  const frame = normalizeFramePath(frameFile);
  if (!frame) return NO_MATCH;
  let best: Scored | null = null;
  let ties = 0;
  const limit = Math.min(changed.length, 20_000);
  for (let i = 0; i < limit; i += 1) {
    const repo = (changed[i] as string).split('/').filter((s) => s !== '');
    if (repo.length === 0) continue;
    const s = score(frame.segments, repo);
    if (!s) continue;
    if (
      !best ||
      RANK[s.cls] > RANK[best.cls] ||
      (s.cls === best.cls && s.segments > best.segments) ||
      (s.cls === best.cls && s.segments === best.segments && !s.twin && best.twin)
    ) {
      best = s;
      ties = 0;
    } else if (s.cls === best.cls && s.segments === best.segments) ties += 1;
  }
  if (!best) return NO_MATCH;
  const repoSegments = best.file.split('/');
  return {
    class: best.cls,
    file: best.file,
    suffix: repoSegments.slice(repoSegments.length - best.segments).join('/'),
    segments: best.segments,
    twin: best.twin,
    others: ties,
  };
}

/** Every changed file that matches the frame as well as the best one (for the commits that touched it), at most `max`. */
export function matchingFiles(frameFile: string, changed: readonly string[], max = 5): string[] {
  const frame = normalizeFramePath(frameFile);
  if (!frame) return [];
  const best = matchFrameFile(frameFile, changed);
  if (best.class === 'none') return [];
  const out: string[] = [];
  const limit = Math.min(changed.length, 20_000);
  for (let i = 0; i < limit && out.length < max; i += 1) {
    const path = changed[i] as string;
    const repo = path.split('/').filter((s) => s !== '');
    const s = repo.length > 0 ? score(frame.segments, repo) : null;
    if (s && s.cls === best.class && s.segments === best.segments) out.push(path);
  }
  return out;
}
