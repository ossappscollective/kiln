// "What could explain this move" (docs/adr/0076-suspects.md, docs/api/lifecycle.md): the pure rules that order the leads behind a move of a vital. Pure: no I/O.
// Written for the ES2017 web build: no flatMap or fromEntries.
//
// The rules, in one place:
// - A move is a change of a vital around a day, read with the same maths as an event's before and after (`impactOf`). Its direction is higher or lower; whether
//   that is bad news comes from the vital's `worse` field.
// - A SUSPECT is a lead to open, never a verdict. The score (0 to 1) ONLY ORDERS the list. It is NOT a probability and it is not a measure of cause: two leads
//   of 0.6 and 0.3 do not mean "twice as likely". Each suspect carries the evidence it was scored on, as codes with parameters.
// - Time counts first. An event dated after the end of the move cannot explain it and is excluded. Before the move, the closer the day the likelier the lead, by
//   a half life of `HALF_LIFE_DAYS`; past `TOO_FAR_DAYS` it is still listed, scored low and marked `too_far`.
// - Every part of a score is optional. What Kiln does not know (a tracker that is not connected, no stack frame, a series that cannot be split by version)
//   adds nothing and says so as evidence; it is never read as a zero measurement. A user count that is null is not zero: the volume then rests on events.
// - Weights are fixed per kind of suspect. A release and a tracker issue can reach 1; a version split alone tops out at 0.7 and any other event at 0.4, so a lead
//   with little evidence cannot outrank one that has more.
import { addDays, daysBetween } from './analytics.ts';
import type { FileMatchClass } from './suspect-files.ts';
import type { Impact, ImpactVerdict } from './timeline-impact.ts';

export const SUSPECT_KINDS = ['release', 'tracker_issue', 'version_split', 'other'] as const;
export type SuspectKind = (typeof SUSPECT_KINDS)[number];

/** Half life of the time proximity: a lead one week before the move counts half as much as one on the day. */
export const HALF_LIFE_DAYS = 7;
/** Past this many days before the move, a lead is listed as `too_far`. */
export const TOO_FAR_DAYS = 28;
/** The most issues a read looks at, the most latest events it fetches, the most commits it lists per file. */
export const MAX_SUSPECT_ISSUES = 10;
export const MAX_SUSPECT_COMMITS = 5;
/** Events and users at which the volume part of a tracker issue reaches 1 (on a log scale: 1,000 users or events). */
export const VOLUME_FULL = 1000;
/** The crash-free users gap (in rate: 0.02 is two points) at which the version split reaches full strength. */
export const SPLIT_FULL_RATE_GAP = 0.02;

/** Codes of the reasons a suspect carries. The screens write the sentence; params are numbers and short names. */
export const SUSPECT_EVIDENCE_CODES = [
  'time_same_day', // the event is dated the day of the move
  'time_before', // {days}: the event is dated `days` before the move
  'time_inside_move', // {days}: the event is dated `days` after the day the move starts, inside the move's window
  'too_far', // {days}: dated long before the move
  'version_split', // {version, against}: the new version does worse than the older one
  'tracker_volume', // {events, users?}: events and users of the issue (`users` absent when the backend does not say)
  'file_match', // {matchClass, suffix}: the frame's file is among the files changed in the range
  'no_file_match', // the frame's file is not among the files changed in the range
  'no_file_in_stack', // the event has no frame with a file (native crash, hang, not symbolicated)
  'frames_not_read', // the stack could not be read (no tracker answer, rate limit, no event)
  'range_not_read', // the files changed in the release could not be read
  'first_seen_in_release', // {release}: the issue was first seen in the release that was live at the move
  'unhandled_crash', // the SDK marked the event as unhandled: it ended the app
  'new_issues_in_release', // {count}: big issues first seen in this release
  'same_release', // {version}: the event belongs to the release that was live at the move
  'issue_grew', // {release, before, after, days}: the issue has more events a day after the release than before it (before and after: events per day, one decimal)
  'issue_flat', // {release, before, after, days}: no clear difference in events a day between the two windows
  'issue_shrank', // {release, before, after, days}: fewer events a day after the release than before it
  'issue_growth_unknown', // {reason}: not enough data to say (a reason of `GROWTH_REASONS`, or `not_available` when the tracker gives no daily counts)
] as const;
export type SuspectEvidenceCode = (typeof SUSPECT_EVIDENCE_CODES)[number];

export type SuspectEvidence = {
  code: SuspectEvidenceCode;
  params: Record<string, string | number>;
  /** What this reason added to the score (0 for a note). */
  points: number;
};

/** How much the new version differs from the old one, from the tracker's split by version. `strength` is 0 to 1; null facts mean the split could not be told. */
export type SplitFacts = { version: string; against: string; strength: number };

type Common = {
  /** Days from the event to the day the move starts: positive is before, 0 the same day, negative inside the move's window. */
  lagDays: number;
  /** The most days after the start a move is read over (the impact's `days`): an event dated later cannot explain it. */
  windowDays: number;
};

export type ReleaseFacts = Common & {
  kind: 'release';
  version: string;
  split: SplitFacts | null;
  /** Big tracker issues first seen in this release; null when no tracker is connected. */
  newIssues: number | null;
};
export type IssueFacts = Common & {
  kind: 'tracker_issue';
  events: number;
  users: number | null;
  /** The file match of the top frame; `no_file` when the event has no frame with a file, `not_read` when the stack could not be read, `no_range` when the range could not be read. */
  file:
    | { state: 'match'; class: Exclude<FileMatchClass, 'none'>; suffix: string; others: number }
    | { state: 'no_match' }
    | { state: 'no_file' }
    | { state: 'not_read' }
    | { state: 'no_range' };
  /** The issue was first seen in the release live at the move; null when that is not known. */
  firstInRelease: { release: string } | null;
  split: SplitFacts | null;
  unhandled: boolean | null;
  /**
   * Whether the issue's events a day grew after the release (docs/adr/0079-tracker-daily-counts.md). Null: not asked (no tracker, or no release for the move), which
   * adds nothing and says nothing. `unknown` says why there is no answer.
   */
  growth?:
    | {
        state: 'grew' | 'flat' | 'shrank';
        release: string;
        before: number;
        after: number;
        days: number;
      }
    | { state: 'unknown'; reason: string }
    | null;
};
export type SplitOnlyFacts = Common & { kind: 'version_split'; split: SplitFacts };
export type OtherFacts = Common & {
  kind: 'other';
  /** The event is of the release that was live at the move. */
  sameRelease: { version: string } | null;
};
export type SuspectFacts = ReleaseFacts | IssueFacts | SplitOnlyFacts | OtherFacts;

/** The weights, per kind: a row adds up to the most that kind of suspect can score (1 for a release and a tracker issue, 0.7 for a version split alone, 0.4 for another event). */
export const SUSPECT_WEIGHTS = {
  release: { time: 0.55, split: 0.25, newIssues: 0.2 },
  // Growth after the release (0079) took 0.05 from time and 0.05 from volume; an issue with no daily counts simply cannot reach the 0.1 (it adds nothing).
  tracker_issue: {
    time: 0.15,
    volume: 0.2,
    file: 0.2,
    firstInRelease: 0.15,
    split: 0.1,
    unhandled: 0.1,
    growth: 0.1,
  },
  version_split: { split: 0.5, time: 0.2 },
  other: { time: 0.3, sameRelease: 0.1 },
} as const;

/** What each file match class is worth (of the file part), before the "other files match as well" cut. */
export const FILE_CLASS_VALUE: Record<Exclude<FileMatchClass, 'none'>, number> = {
  exact: 1,
  long_suffix: 0.85,
  short_suffix: 0.5,
  directory: 0.2,
};
/** A file name that two changed folders share is less certain: the part is cut to this share. */
export const AMBIGUOUS_FACTOR = 0.7;

const round2 = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** 1 on the day, half after `HALF_LIFE_DAYS`, and so on; the distance counts the same before and inside the move. */
export function timeFactor(lagDays: number): number {
  return 0.5 ** (Math.abs(lagDays) / HALF_LIFE_DAYS);
}

/** 0 to 1 on a log scale: 0 for none, 1 at `VOLUME_FULL`. */
export function volumeFactor(events: number, users: number | null): number {
  const v = users !== null ? users : events;
  if (!(v > 0)) return 0;
  return clamp01(Math.log10(1 + v) / Math.log10(1 + VOLUME_FULL));
}

type Part = { points: number; evidence?: SuspectEvidence };

function timePart(f: Common, weight: number): Part {
  const factor = timeFactor(f.lagDays);
  const points = weight * factor;
  const days = Math.abs(f.lagDays);
  if (f.lagDays === 0)
    return { points, evidence: { code: 'time_same_day', params: {}, points: round2(points) } };
  if (f.lagDays < 0)
    return {
      points,
      evidence: { code: 'time_inside_move', params: { days }, points: round2(points) },
    };
  if (f.lagDays > TOO_FAR_DAYS)
    return { points, evidence: { code: 'too_far', params: { days }, points: round2(points) } };
  return { points, evidence: { code: 'time_before', params: { days }, points: round2(points) } };
}

function splitPart(split: SplitFacts | null, weight: number): Part {
  if (!split || !(split.strength > 0)) return { points: 0 };
  const points = weight * clamp01(split.strength);
  return {
    points,
    evidence: {
      code: 'version_split',
      params: { version: split.version, against: split.against },
      points: round2(points),
    },
  };
}

/**
 * The score of one suspect and why, or null when the event cannot explain the move (it is dated after the end of the move). The score is 0 to 1 and only orders
 * the list; the evidence is ordered by what each reason added, notes last.
 */
export function scoreSuspect(
  f: SuspectFacts,
): { score: number; evidence: SuspectEvidence[] } | null {
  if (f.lagDays < -f.windowDays) return null;
  const parts: Part[] = [];
  const notes: SuspectEvidence[] = [];
  if (f.kind === 'release') {
    const w = SUSPECT_WEIGHTS.release;
    parts.push(timePart(f, w.time), splitPart(f.split, w.split));
    if (f.newIssues !== null && f.newIssues > 0) {
      const points = w.newIssues * clamp01(f.newIssues / 3);
      parts.push({
        points,
        evidence: {
          code: 'new_issues_in_release',
          params: { count: f.newIssues },
          points: round2(points),
        },
      });
    }
  } else if (f.kind === 'tracker_issue') {
    const w = SUSPECT_WEIGHTS.tracker_issue;
    parts.push(timePart(f, w.time), splitPart(f.split, w.split));
    const vol = w.volume * volumeFactor(f.events, f.users);
    parts.push({
      points: vol,
      evidence: {
        code: 'tracker_volume',
        params: { events: f.events, ...(f.users !== null ? { users: f.users } : {}) },
        points: round2(vol),
      },
    });
    if (f.file.state === 'match') {
      const value = FILE_CLASS_VALUE[f.file.class] * (f.file.others > 0 ? AMBIGUOUS_FACTOR : 1);
      const points = w.file * value;
      parts.push({
        points,
        evidence: {
          code: 'file_match',
          params: { matchClass: f.file.class, suffix: f.file.suffix, others: f.file.others },
          points: round2(points),
        },
      });
    } else {
      notes.push({
        code:
          f.file.state === 'no_match'
            ? 'no_file_match'
            : f.file.state === 'no_file'
              ? 'no_file_in_stack'
              : f.file.state === 'no_range'
                ? 'range_not_read'
                : 'frames_not_read',
        params: {},
        points: 0,
      });
    }
    if (f.firstInRelease) {
      const points = w.firstInRelease;
      parts.push({
        points,
        evidence: {
          code: 'first_seen_in_release',
          params: { release: f.firstInRelease.release },
          points: round2(points),
        },
      });
    }
    if (f.unhandled === true) {
      const points = w.unhandled;
      parts.push({
        points,
        evidence: { code: 'unhandled_crash', params: {}, points: round2(points) },
      });
    }
    const g = f.growth;
    if (g && g.state === 'unknown') {
      notes.push({ code: 'issue_growth_unknown', params: { reason: g.reason }, points: 0 });
    } else if (g) {
      // Only growth adds to the score; a flat or shrinking issue is shown and adds nothing (a score never goes down for being quiet: it only orders the leads).
      const points = g.state === 'grew' ? w.growth : 0;
      const code =
        g.state === 'grew' ? 'issue_grew' : g.state === 'shrank' ? 'issue_shrank' : 'issue_flat';
      const evidence: SuspectEvidence = {
        code,
        params: { release: g.release, before: g.before, after: g.after, days: g.days },
        points: round2(points),
      };
      if (points > 0) parts.push({ points, evidence });
      else notes.push(evidence);
    }
  } else if (f.kind === 'version_split') {
    const w = SUSPECT_WEIGHTS.version_split;
    parts.push(splitPart(f.split, w.split), timePart(f, w.time));
  } else {
    const w = SUSPECT_WEIGHTS.other;
    parts.push(timePart(f, w.time));
    if (f.sameRelease) {
      const points = w.sameRelease;
      parts.push({
        points,
        evidence: {
          code: 'same_release',
          params: { version: f.sameRelease.version },
          points: round2(points),
        },
      });
    }
  }
  const total = parts.reduce((sum, p) => sum + p.points, 0);
  const evidence = parts
    .map((p) => p.evidence)
    .filter((e): e is SuspectEvidence => e !== undefined)
    .sort((a, b) => b.points - a.points);
  return { score: round2(clamp01(total)), evidence: [...evidence, ...notes] };
}

const KIND_ORDER: Record<SuspectKind, number> = {
  release: 0,
  tracker_issue: 1,
  version_split: 2,
  other: 3,
};

export type Ranked<T> = T & { score: number; evidence: SuspectEvidence[] };

/** Scores and orders the candidates, best first (ties: the kind, then the id); the ones that cannot explain the move are left out. */
export function rankSuspects<T extends { id: string; facts: SuspectFacts }>(
  candidates: readonly T[],
  limit: number,
): Ranked<T>[] {
  const out: Ranked<T>[] = [];
  for (const c of candidates) {
    const scored = scoreSuspect(c.facts);
    if (scored) out.push({ ...c, score: scored.score, evidence: scored.evidence });
  }
  out.sort(
    (a, b) =>
      b.score - a.score ||
      KIND_ORDER[a.facts.kind] - KIND_ORDER[b.facts.kind] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return out.slice(0, Math.max(0, limit));
}

/** The lag of an event dated `eventDay` to the day a move starts. */
export const lagOf = (eventDay: string, moveDay: string): number => daysBetween(eventDay, moveDay);

// ---------------------------------------------------------------------------------------------
// The move

export type MoveDirection = 'higher' | 'lower' | 'flat';

export type MoveView = {
  /** The day the move starts: the first day of the after window is the day after it. */
  anchor: string;
  days: number;
  direction: MoveDirection;
  /** `true` when the way it moved is bad news for this vital, `false` when it is good news, null when neither way is (visits, installs) or it did not move. */
  bad: boolean | null;
  /** The impact's own verdict: the move is only "clear" when it says `higher` or `lower`. */
  clear: boolean;
  verdict: ImpactVerdict;
  change: number | null;
  confidence: number | null;
};

/** Which way a vital moved, from its impact (the same maths as an event's before and after) and which way is bad. Pure. */
export function moveFromImpact(impact: Impact, worse: 'up' | 'down' | null): MoveView {
  const clear = impact.verdict === 'higher' || impact.verdict === 'lower';
  const change = impact.change;
  // A rate that moved a point is a tiny relative change, so the way it moved is read from its sign whenever the maths had something to compare; only "no clear
  // difference" (a full window that could not tell the two apart) and a missing number are flat. `clear` says whether the maths dared to call it.
  const direction: MoveDirection =
    change === null || change === 0 || impact.verdict === 'no_clear_difference'
      ? 'flat'
      : change > 0
        ? 'higher'
        : 'lower';
  const bad =
    direction === 'flat' || worse === null
      ? null
      : (worse === 'up' && direction === 'higher') || (worse === 'down' && direction === 'lower');
  return {
    anchor: impact.anchor,
    days: impact.days,
    direction,
    bad,
    clear,
    verdict: impact.verdict,
    change,
    confidence: impact.confidence,
  };
}

/** The end of the window a move is read over: the days after the anchor, never past `latest` (the newest final day). */
export const moveEnd = (anchor: string, days: number, latest: string): string => {
  const end = addDays(anchor, days);
  return end < latest ? end : latest;
};

/**
 * The version split of a move: how much worse the new version did than the older one over the same windows. `count` series (crash events, worse when up):
 * the share of the total rise that comes from the new version. `ratio` series (crash-free, worse when down): the gap in the rate, full at `SPLIT_FULL_RATE_GAP`.
 * `before` and `after` are the means over the two windows (null with no data); null is returned when it cannot be told.
 */
export function splitStrength(input: {
  kind: 'count' | 'ratio';
  worse: 'up' | 'down';
  next: { before: number | null; after: number | null };
  previous: { before: number | null; after: number | null };
}): number | null {
  const { next, previous } = input;
  if (input.kind === 'ratio') {
    if (next.after === null || previous.after === null) return null;
    const gap = input.worse === 'down' ? previous.after - next.after : next.after - previous.after;
    return clamp01(gap / SPLIT_FULL_RATE_GAP);
  }
  if (next.after === null) return null;
  const rise = (v: { before: number | null; after: number | null }) =>
    v.after === null
      ? 0
      : Math.max(0, input.worse === 'up' ? v.after - (v.before ?? 0) : (v.before ?? 0) - v.after);
  const n = rise(next);
  const p = rise(previous);
  if (n + p <= 0) return null;
  return clamp01(n / (n + p));
}
