import { TrackerError } from './errors.ts';
import type { TopFrame, TrackerIssue } from './types.ts';

/**
 * Small readers for JSON a tracker sent. A tracker's answer is untrusted input: every field is read defensively, and what is missing is `null`, never a guess.
 */
export const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;
/** A number, or a string that holds one (Sentry and GlitchTip send counts as strings). */
export const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
};
export const ms = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** The UTC day (YYYY-MM-DD) of epoch milliseconds. */
export const dayOf = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** A path segment: an organisation or project slug, an id. Refused when it could change the path. */
export function segment(v: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v)) throw new TrackerError('tracker_url_invalid');
  return encodeURIComponent(v);
}

/** An unreadable answer is the tracker's problem, not the caller's. */
export const unreadable = (): TrackerError => new TrackerError('tracker_unavailable');

/**
 * The top in-app frame with a file name of a list of Sentry-shaped frames (oldest first, the top is the last): `inApp` or `in_app`, `filename` or `abs_path`. A frame
 * of native code that no debug file symbolicated has no file and is skipped; the answer is null when none is left.
 */
export function topInAppFrame(frames: unknown[]): TopFrame | null {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const f = rec(frames[i]);
    if (!f) continue;
    const inApp = f.inApp === true || f.in_app === true;
    if (!inApp) continue;
    const file = str(f.filename) ?? str(f.abs_path) ?? str(f.absPath);
    if (!file) continue;
    return {
      file: file.slice(0, 300),
      function: str(f.function)?.slice(0, 200) ?? null,
      line: num(f.lineNo) ?? num(f.lineno),
    };
  }
  return null;
}

/** The exception entry of a Sentry-shaped event: its frames, and whether the SDK marked it handled. Several exceptions: the last (the cause is first). */
export function exceptionOf(entries: unknown[]): { frames: unknown[]; handled: boolean | null } {
  for (const e of entries) {
    const entry = rec(e);
    if (entry?.type !== 'exception') continue;
    const values = arr(rec(entry.data)?.values);
    const last = rec(values[values.length - 1]);
    if (!last) continue;
    const frames = arr(rec(last.stacktrace)?.frames);
    const handled = rec(last.mechanism)?.handled;
    return { frames, handled: typeof handled === 'boolean' ? handled : null };
  }
  return { frames: [], handled: null };
}

/** The `release` tag of a Sentry-shaped event. */
export function releaseTag(tags: unknown): string | null {
  for (const t of arr(tags)) {
    const tag = rec(t);
    if (tag?.key === 'release') return str(tag.value);
  }
  return null;
}

/** An issue of Sentry and GlitchTip (the shapes agree): counts are strings, the releases are objects with a `version`. */
export function sentryShapedIssue(v: unknown): TrackerIssue | null {
  const i = rec(v);
  const id = i ? (str(i.id) ?? (typeof i.id === 'number' ? String(i.id) : null)) : null;
  if (!i || !id) return null;
  const users = num(i.userCount);
  return {
    id,
    shortId: str(i.shortId),
    title: str(i.title) ?? str(rec(i.metadata)?.value) ?? '',
    culprit: str(i.culprit) ?? '',
    level: str(i.level) ?? 'error',
    status: str(i.status) ?? 'unresolved',
    events: num(i.count) ?? 0,
    users,
    firstSeen: ms(i.firstSeen),
    lastSeen: ms(i.lastSeen),
    firstRelease: str(rec(i.firstRelease)?.version),
    lastRelease: str(rec(i.lastRelease)?.version),
    permalink: str(i.permalink),
  };
}
