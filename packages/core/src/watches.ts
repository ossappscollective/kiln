// Watches (docs/adr/0077-watches.md, Lifecycle phase L5): when something changed for an app, Kiln records a watch on it and, a week, two weeks and four
// weeks after the change reached the store, reads the vitals before against after with the maths of `timeline-impact.ts`. Pure: no I/O. ES2017.
//
// The rules, in one place:
// - A watch points at its subject through an OPEN reference (`WatchSubject`: the event kind as a string, the event's stable key, a day, a display title). It
//   never holds a foreign key to a release or a listing table, and the planner and the evaluator take any event shaped like `WatchEventInput` (a
//   `TimelineEvent` fits, and so will a website commit, a social post or a manual entry): a new kind of event needs one line in `watchRules` (and none at
//   all to be a context for the others, see `DEFAULT_WATCH_RULE`).
// - One watch per subject. Subjects whose change reached the store on the same day are one watch listing all of them.
// - Data that is not there yet is waited for, never guessed: a checkpoint is read only once the vitals' own lag has passed (`checkpointState`).
// - The numbers are `impactOf`'s. A level (a rating) is not tested by that maths; here it is compared by a plain step, which is a judgement (`LEVEL_STEP`).
// - Another change inside the compared windows is NEVER dropped: the checkpoint says "overlapped" and names it, and a verdict then cannot separate them.
// - A verdict is a reading ("moved after"), never a cause, and it never triggers an action by itself.
import { addDays, daysBetween } from './analytics.ts';
import type { EventLabel } from './timeline-events.ts';
import { type DayValues, type ImpactKind, impactOf, verdictFor } from './timeline-impact.ts';

// ---------------------------------------------------------------------------------------------
// Vocabulary

export const WATCH_CHECKPOINTS = [7, 14, 28] as const;
export type WatchCheckpoint = (typeof WATCH_CHECKPOINTS)[number];
export const isWatchCheckpoint = (v: unknown): v is WatchCheckpoint =>
  (WATCH_CHECKPOINTS as readonly unknown[]).indexOf(v) !== -1;

export const watchVerdicts = ['higher', 'lower', 'no_clear_change', 'not_enough_data'] as const;
export type WatchVerdict = (typeof watchVerdicts)[number];

/** `good`: the way it moved is good news for the vital; `bad`: bad news; null: no way is (or the vital is unknown to the rules). */
export type WatchTone = 'good' | 'bad' | null;

export const watchStatuses = ['waiting_release', 'following', 'finished', 'dismissed'] as const;
export type WatchStatus = (typeof watchStatuses)[number];

/** The sentences of the screens, as catalog keys: the server sends the verdict, the web app writes "moved higher after". Never a claim of cause. */
export const WATCH_WORDING = {
  higher: 'movedHigher',
  lower: 'movedLower',
  no_clear_change: 'noClearChange',
  not_enough_data: 'notEnoughData',
} as const satisfies Record<WatchVerdict, string>;

/** A checkpoint read at +7 days has seen one week: its bar is the early 99% one and it says so. */
export const EARLY_CHECKPOINT: WatchCheckpoint = 7;
/** A change is recorded while its live day is at most this many days old: older ones are history for the Lifecycle drawer, not something to follow. */
export const WATCH_BACKFILL_DAYS = 28;
/** A change that waits for a release (an App Store listing) is recorded while it is at most this many days old. */
export const WATCH_WAITING_RECORD_DAYS = 60;
/** A checkpoint whose data is still short this many days after it was due is read on what there is (the verdicts say what is missing). */
export const GRACE_DAYS = 7;
/** At most this many overlapping changes are kept and listed per checkpoint; the count is kept whole. */
export const MAX_OVERLAPS = 5;
export const WATCH_TITLE_MAX = 120;

// ---------------------------------------------------------------------------------------------
// Which kinds of event get a watch

export type WatchRule = {
  /** A watch is recorded for an event of this kind without anyone asking. */
  watch: boolean;
  /** An event of this kind inside a compared window is something that could also have moved the numbers (shown as an overlap). */
  overlap: boolean;
};

/**
 * What an event kind nobody wrote a rule for does: it is not watched (a source nobody decided about must not fill the strip), and it counts as
 * an overlap (an unknown change in the window is exactly what a reader needs to know about). This is the whole cost of a new kind of event.
 */
export const DEFAULT_WATCH_RULE: WatchRule = { watch: false, overlap: true };

const WATCHED: WatchRule = { watch: true, overlap: true };
const CONTEXT: WatchRule = { watch: false, overlap: true };
const EFFECT: WatchRule = { watch: false, overlap: false };

/**
 * The rule of each kind Kiln knows. Watched by default: releases, rollout steps, graphics, listing text, keyword set changes (no such event exists yet:
 * Kiln keeps no keyword history, the rule is there for when it does), a change of the store page Kiln did not make, and the things a person writes down
 * as a change (campaign, price, feature, press, ad campaign). Not watched, but an overlap: experiments, outages and other notes. Not watched and not an
 * overlap, because they are effects, not changes: review spikes, rating shifts, tracker issues and competitors' changes.
 */
export const watchRules: Readonly<Record<string, WatchRule>> = {
  release: WATCHED,
  rollout: WATCHED,
  graphics: WATCHED,
  listing_text: WATCHED,
  keywords: WATCHED,
  listing_drift: WATCHED,
  ad_campaign: WATCHED,
  price_change: WATCHED,
  press: WATCHED,
  campaign: WATCHED,
  feature: WATCHED,
  experiment_started: CONTEXT,
  experiment_ended: CONTEXT,
  tracker_release: CONTEXT,
  outage: CONTEXT,
  other: CONTEXT,
  // Marks from outside Kiln (docs/adr/0078-custom-sources.md): whether one is watched is its source's own switch (`WatchEventInput.watch`); always an overlap.
  custom: CONTEXT,
  competitor_change: EFFECT,
  review_spike: EFFECT,
  rating_shift: EFFECT,
  tracker_issue: EFFECT,
};

export function ruleFor(
  kind: string,
  rules: Readonly<Record<string, WatchRule>> = watchRules,
): WatchRule {
  return Object.hasOwn(rules, kind) ? (rules[kind] as WatchRule) : DEFAULT_WATCH_RULE;
}

// ---------------------------------------------------------------------------------------------
// The open reference to what changed

/**
 * Anything that happened on a day. A `TimelineEvent` is one; so is a website commit or a social post a later source brings. `id` is the stable key
 * (the same across reads). `liveDay`: the day the change reached the store; `undefined` means the event's own day, `null` means not live yet.
 */
export type WatchEventInput = {
  id: string;
  day: string;
  kind: string;
  label?: EventLabel | null | undefined;
  title?: string | null | undefined;
  version?: string | null | undefined;
  liveDay?: string | null | undefined;
  waitsForRelease?: boolean | undefined;
  /** The id of the thing in the system it came from (a webhook delivery, a feed item), when it has one. */
  sourceId?: string | null | undefined;
  /** A source's own switch overrides the kind's rule for a watch (a custom source decides per source; `undefined`: the rule of the kind). */
  watch?: boolean | undefined;
};

/** What a watch keeps about one subject: ids, a day and a title. No commit text, no diff. */
export type WatchSubject = {
  kind: string;
  key: string;
  day: string;
  title: string | null;
  label: EventLabel | null;
  version: string | null;
  sourceId: string | null;
  waitsForRelease: boolean;
};

const clip = (v: string | null | undefined, n: number): string | null =>
  typeof v === 'string' && v !== '' ? v.slice(0, n) : null;

export function subjectOf(e: WatchEventInput): WatchSubject {
  return {
    kind: e.kind,
    key: e.id,
    day: e.day,
    title: clip(e.title, WATCH_TITLE_MAX),
    label: e.label ?? null,
    version: clip(e.version, 40),
    sourceId: clip(e.sourceId, 120),
    waitsForRelease: e.waitsForRelease === true,
  };
}

/** The day the change reached the store: its own day unless it waits for a release (`liveDay` null: not yet). */
export const liveDayOfEvent = (e: WatchEventInput): string | null =>
  e.liveDay === undefined ? e.day : e.liveDay;

// ---------------------------------------------------------------------------------------------
// Recording: which watches to create, join or move

export type ExistingWatch = {
  id: string;
  liveDay: string | null;
  subjectKeys: readonly string[];
  /** Checkpoints already read. A watch with some is never moved to another day. */
  evaluated: number;
};

export type WatchPlan = {
  create: { liveDay: string | null; subjects: WatchSubject[] }[];
  attach: { to: string; subject: WatchSubject }[];
  setLiveDay: { watchId: string; liveDay: string }[];
  /** Waiting watches whose subject moved into another watch: delete them (they have no checkpoint). */
  remove: string[];
};

export type PlanInput = {
  events: readonly WatchEventInput[];
  existing: readonly ExistingWatch[];
  today: string;
  rules?: Readonly<Record<string, WatchRule>> | undefined;
};

/**
 * What to record now. Pure: the caller stores the plan. A subject already held by a watch (dismissed or not) is never recorded twice; subjects whose
 * change reached the store on the same day are one watch; a change that waits for a release is its own watch until its release day is known, then it
 * joins the watch of that day (or gives it a day); a watch that has read no checkpoint follows its subjects when their store day is corrected.
 */
export function planWatches(input: PlanInput): WatchPlan {
  const { today, existing } = input;
  const plan: WatchPlan = { create: [], attach: [], setLiveDay: [], remove: [] };
  const byKey = new Map<string, WatchEventInput>();
  for (const e of input.events) byKey.set(e.id, e);
  const held = new Set<string>();
  const watchOfDay = new Map<string, string>();
  for (const w of existing) {
    for (const k of w.subjectKeys) held.add(k);
    if (w.liveDay !== null && !watchOfDay.has(w.liveDay)) watchOfDay.set(w.liveDay, w.id);
  }
  const createOfDay = new Map<string, number>();
  const join = (day: string, subject: WatchSubject) => {
    const into = watchOfDay.get(day);
    if (into !== undefined) {
      plan.attach.push({ to: into, subject });
      return;
    }
    const index = createOfDay.get(day);
    if (index !== undefined) {
      (plan.create[index] as WatchPlan['create'][number]).subjects.push(subject);
      return;
    }
    createOfDay.set(day, plan.create.length);
    plan.create.push({ liveDay: day, subjects: [subject] });
  };
  const oldest = addDays(today, -WATCH_BACKFILL_DAYS);
  const oldestWaiting = addDays(today, -WATCH_WAITING_RECORD_DAYS);

  // 0. A watch that has read nothing and whose every subject is no event any more (a release Kiln stopped calling one, a note a person
  // deleted) follows nothing: it goes. One that has read a checkpoint stays, it is history.
  const gone = new Set<string>();
  for (const w of existing) {
    if (w.evaluated > 0 || w.subjectKeys.length === 0 || w.subjectKeys.some((k) => byKey.has(k)))
      continue;
    gone.add(w.id);
    plan.remove.push(w.id);
    if (w.liveDay !== null && watchOfDay.get(w.liveDay) === w.id) watchOfDay.delete(w.liveDay);
    for (const k of w.subjectKeys) held.delete(k);
  }

  // 1. Watches that follow the corrected or learned store day of their subjects (before new ones, so a day they leave is free).
  for (const w of existing) {
    if (w.evaluated > 0 || gone.has(w.id)) continue;
    const days = new Set<string | null>();
    let known = 0;
    for (const k of w.subjectKeys) {
      const e = byKey.get(k);
      if (!e) continue;
      known += 1;
      days.add(liveDayOfEvent(e));
    }
    if (known === 0 || days.size !== 1) continue;
    const day = Array.from(days)[0] as string | null;
    if (day === null || day === w.liveDay || day > today) continue;
    const owner = watchOfDay.get(day);
    if (owner !== undefined && owner !== w.id) {
      // The day belongs to another watch: this one's subjects join it (a waiting watch only; one with a day keeps its own).
      if (w.liveDay !== null) continue;
      for (const k of w.subjectKeys) {
        const e = byKey.get(k);
        if (e) plan.attach.push({ to: owner, subject: subjectOf(e) });
      }
      plan.remove.push(w.id);
      continue;
    }
    if (w.liveDay !== null && watchOfDay.get(w.liveDay) === w.id) watchOfDay.delete(w.liveDay);
    watchOfDay.set(day, w.id);
    plan.setLiveDay.push({ watchId: w.id, liveDay: day });
  }

  // 2. New subjects.
  for (const e of input.events) {
    if (held.has(e.id) || !(e.watch ?? ruleFor(e.kind, input.rules).watch)) continue;
    const live = liveDayOfEvent(e);
    if (live === null) {
      if (e.day >= oldestWaiting && e.day <= today)
        plan.create.push({ liveDay: null, subjects: [subjectOf(e)] });
      continue;
    }
    if (live < oldest || live > today) continue;
    join(live, subjectOf(e));
  }
  return plan;
}

// ---------------------------------------------------------------------------------------------
// Scheduling: when a checkpoint can be read

/** The first day a checkpoint can be read: the day after the compared day, plus the days the store is still behind (`lagDays`). */
export const readyDayOf = (liveDay: string, days: number, lagDays: number): string =>
  addDays(liveDay, days + 1 + Math.max(0, lagDays));

export type CheckpointState = { state: 'evaluate' } | { state: 'waiting'; waitingUntil: string };

/**
 * Whether a checkpoint is read now or waited for. It waits until the vitals' own lag has passed, so a verdict is never drawn on days the store may
 * still change. When the lag has passed but a vital's newest final day is still short of the checkpoint (a sync that did not deliver), it waits a few
 * more days (`GRACE_DAYS`) and then reads what there is: the verdicts of the vitals without data say "not enough data". A vital with no day at all is
 * not waited for (it is not connected); with none at all the same grace applies.
 */
export function checkpointState(input: {
  liveDay: string;
  days: number;
  today: string;
  lagDays: number;
  /** The newest final day of each vital that has data (`null`: a vital with no data at all). */
  latest: ReadonlyArray<string | null>;
}): CheckpointState {
  const ready = readyDayOf(input.liveDay, input.days, input.lagDays);
  if (input.today < ready) return { state: 'waiting', waitingUntil: ready };
  const target = addDays(input.liveDay, input.days);
  const withData = input.latest.filter((l): l is string => l !== null);
  const short = withData.length === 0 || withData.some((l) => l < target);
  const patience = addDays(ready, GRACE_DAYS);
  if (short && input.today < patience) return { state: 'waiting', waitingUntil: patience };
  return { state: 'evaluate' };
}

export type NextCheckpoint = { days: WatchCheckpoint; readyOn: string };

/** The next checkpoint to read, or null when there is none (the change is not live, or all three are read). */
export function nextCheckpoint(
  liveDay: string | null,
  done: readonly number[],
  lagDays: number,
): NextCheckpoint | null {
  if (liveDay === null) return null;
  for (const days of WATCH_CHECKPOINTS)
    if (done.indexOf(days) === -1) return { days, readyOn: readyDayOf(liveDay, days, lagDays) };
  return null;
}

export function watchStatus(input: {
  dismissed: boolean;
  liveDay: string | null;
  done: readonly number[];
}): WatchStatus {
  if (input.dismissed) return 'dismissed';
  if (input.liveDay === null) return 'waiting_release';
  return WATCH_CHECKPOINTS.every((d) => input.done.indexOf(d) !== -1) ? 'finished' : 'following';
}

// ---------------------------------------------------------------------------------------------
// Overlap

export type WatchOverlap = {
  kind: string;
  key: string;
  day: string;
  title: string | null;
  label: EventLabel | null;
};

/**
 * The other changes inside the two compared windows: from `beforeDays` before the live day to `afterDays` after it. The subjects themselves are not
 * overlaps; nor is the release that carried a change that waited for one (`carriedByRelease`); nor an event of a kind that is an effect, not a change.
 * Closest to the live day first. `total` is whole; `list` is cut to `MAX_OVERLAPS`.
 */
export function overlapsOf(input: {
  liveDay: string;
  beforeDays: number;
  afterDays: number;
  events: readonly WatchEventInput[];
  subjectKeys: readonly string[];
  carriedByRelease?: boolean | undefined;
  rules?: Readonly<Record<string, WatchRule>> | undefined;
}): { total: number; list: WatchOverlap[] } {
  const from = addDays(input.liveDay, -input.beforeDays);
  const to = addDays(input.liveDay, input.afterDays);
  const own = new Set(input.subjectKeys);
  const hits = input.events.filter(
    (e) =>
      !own.has(e.id) &&
      e.day >= from &&
      e.day <= to &&
      ruleFor(e.kind, input.rules).overlap &&
      !(input.carriedByRelease === true && e.kind === 'release' && e.day === input.liveDay),
  );
  hits.sort(
    (a, b) =>
      Math.abs(daysBetween(input.liveDay, a.day)) - Math.abs(daysBetween(input.liveDay, b.day)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return {
    total: hits.length,
    list: hits.slice(0, MAX_OVERLAPS).map((e) => ({
      kind: e.kind,
      key: e.id,
      day: e.day,
      title: clip(e.title, WATCH_TITLE_MAX),
      label: e.label ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Evaluation

/**
 * The way each vital moving is good news. Visits and installs are not good or bad on the Lifecycle page (they are read next to each other); a
 * watch needs a direction to say "something moved the wrong way", so it takes the plain one: more visits and installs are good, more uninstalls
 * and crashes are bad, a higher rating and crash-free rate are good. A vital not listed has no direction (its tone is null).
 */
export const watchGoodDirection: Readonly<Record<string, 'up' | 'down'>> = {
  visits: 'up',
  installs: 'up',
  uninstalls: 'down',
  crash: 'down',
  rating: 'up',
  tracker_crash_free: 'up',
  tracker_crash_events: 'down',
};

/** A level (a rating) is not tested by the impact maths. Here: it moved when the means of the two windows differ by this many stars... */
export const LEVEL_STEP_RATING = 0.2;
/** ...or, for any other level, by this share of the mean before. Both are judgement, not statistics (docs/adr/0077-watches.md). */
export const LEVEL_STEP_RELATIVE = 0.25;
/** A level needs this many days with a number on each side. */
export const LEVEL_MIN_DAYS = 3;

export type WatchMetric = {
  id: string;
  kind: ImpactKind;
  unit: 'count' | 'ratio' | 'rating';
  values: DayValues;
  denominators?: DayValues | undefined;
  /** The newest day whose number the store has finished changing. */
  latest: string;
  delayDays: number;
  source: string | null;
};

export type WatchCaveat =
  | 'short_window'
  | 'gaps'
  | 'small_numbers'
  | 'not_tested'
  | 'approximate_test'
  | 'other_events'
  | 'zero_baseline'
  | 'level_by_step'
  | 'level_needs_full_window'
  | 'level_few_days';

export type WatchMetricResult = {
  metric: string;
  kind: ImpactKind;
  verdict: WatchVerdict;
  tone: WatchTone;
  /** The mean per day (a count or level) or the rate (a ratio) of the days before and after. Null without a day with a number: never zero. */
  before: number | null;
  after: number | null;
  /** Relative change; null when not computable (a zero before). */
  change: number | null;
  /** Two-sided confidence that the windows differ; null when not tested. */
  confidence: number | null;
  /** Days with a number in each window. */
  beforeDays: number;
  afterDays: number;
  source: string | null;
  delayDays: number;
  caveats: WatchCaveat[];
};

export type WatchCheckpointResult = {
  days: WatchCheckpoint;
  /** Days compared on each side (14 for the +7 and +14 checkpoints, 28 for +28). */
  windowDays: number;
  /** The +7 read: one week after, the 99% bar. */
  early: boolean;
  overall: WatchVerdict;
  /** Some vital moved the right way and another the wrong way (`overall` is then `lower`). */
  mixed: boolean;
  overlapped: boolean;
  overlapCount: number;
  overlaps: WatchOverlap[];
  metrics: WatchMetricResult[];
};

/** Days compared on each side at a checkpoint: a week-old change is read against two weeks before it (the after side is still filling). */
export const windowDaysFor = (days: WatchCheckpoint): number => (days === 7 ? 14 : days);

const toneOf = (metric: string, verdict: WatchVerdict): WatchTone => {
  const good = Object.hasOwn(watchGoodDirection, metric) ? watchGoodDirection[metric] : undefined;
  if (!good || (verdict !== 'higher' && verdict !== 'lower')) return null;
  return (verdict === 'higher') === (good === 'up') ? 'good' : 'bad';
};

function readMetric(m: WatchMetric, liveDay: string, days: WatchCheckpoint): WatchMetricResult {
  const windowDays = windowDaysFor(days);
  const target = addDays(liveDay, days);
  // The checkpoint is read as of its own day, however late the job runs: a later number never changes what "+14 days" said.
  const latest = m.latest < target ? m.latest : target;
  const impact = impactOf({
    kind: m.kind,
    values: m.values,
    denominators: m.denominators,
    anchor: liveDay,
    latest,
    days: windowDays,
  });
  const caveats: WatchCaveat[] = impact.caveats.filter((c) => c !== 'other_events');
  const before = impact.before.value;
  const after = impact.after.value;
  let verdict: WatchVerdict;
  let change = impact.change;
  if (m.kind === 'level') {
    if (before === null || after === null) verdict = 'not_enough_data';
    else if (impact.daysAfter < windowDays) {
      verdict = 'not_enough_data';
      caveats.push('level_needs_full_window');
    } else if (Math.min(impact.before.dataDays, impact.after.dataDays) < LEVEL_MIN_DAYS) {
      verdict = 'not_enough_data';
      caveats.push('level_few_days');
    } else {
      const moved =
        m.unit === 'rating'
          ? Math.abs(after - before) >= LEVEL_STEP_RATING
          : change !== null && Math.abs(change) >= LEVEL_STEP_RELATIVE;
      verdict = !moved ? 'no_clear_change' : after > before ? 'higher' : 'lower';
      caveats.push('level_by_step');
    }
  } else if (before === null || after === null) {
    verdict = 'not_enough_data';
  } else if (change === null) {
    // A zero before: the relative change does not exist, but the test does. Nothing then something is a move; nothing both sides is a quiet window.
    if (before === 0 && after === 0) {
      verdict = impact.daysAfter >= windowDays ? 'no_clear_change' : 'not_enough_data';
      caveats.push('zero_baseline');
    } else if (before === 0 && impact.confidence !== null) {
      const v = verdictFor(
        Number.POSITIVE_INFINITY,
        impact.confidence,
        impact.daysAfter,
        windowDays,
      );
      verdict =
        v === 'higher'
          ? 'higher'
          : v === 'no_clear_difference'
            ? 'no_clear_change'
            : 'not_enough_data';
      caveats.push('zero_baseline');
    } else verdict = 'not_enough_data';
  } else {
    verdict =
      impact.verdict === 'higher'
        ? 'higher'
        : impact.verdict === 'lower'
          ? 'lower'
          : impact.verdict === 'no_clear_difference'
            ? 'no_clear_change'
            : 'not_enough_data';
  }
  if (!Number.isFinite(change as number)) change = null;
  return {
    metric: m.id,
    kind: m.kind,
    verdict,
    tone: toneOf(m.id, verdict),
    before,
    after,
    change,
    confidence: impact.confidence,
    beforeDays: impact.before.dataDays,
    afterDays: impact.after.dataDays,
    source: m.source,
    delayDays: m.delayDays,
    caveats: Array.from(new Set(caveats)),
  };
}

/** The overall reading of a checkpoint from its vitals: any vital that moved the wrong way makes it `lower`; else any that moved the right way `higher`. */
export function overallOf(results: readonly Pick<WatchMetricResult, 'verdict' | 'tone'>[]): {
  overall: WatchVerdict;
  mixed: boolean;
} {
  const bad = results.some((r) => r.tone === 'bad');
  const good = results.some((r) => r.tone === 'good');
  if (bad) return { overall: 'lower', mixed: good };
  if (good) return { overall: 'higher', mixed: false };
  if (results.some((r) => r.verdict === 'no_clear_change'))
    return { overall: 'no_clear_change', mixed: false };
  return { overall: 'not_enough_data', mixed: false };
}

export type EvaluateInput = {
  liveDay: string;
  days: WatchCheckpoint;
  metrics: readonly WatchMetric[];
  /** Every event of the app in and around the windows (any kind: the rules decide what overlaps). */
  events: readonly WatchEventInput[];
  subjectKeys: readonly string[];
  /** A subject waited for a release: the release of the live day is its carrier, not an overlap. */
  carriedByRelease?: boolean | undefined;
  rules?: Readonly<Record<string, WatchRule>> | undefined;
};

/** One checkpoint: each vital before against after (the maths of the timeline's impact), the overall reading and the changes that overlap the windows. */
export function evaluateCheckpoint(input: EvaluateInput): WatchCheckpointResult {
  const windowDays = windowDaysFor(input.days);
  const metrics = input.metrics.map((m) => readMetric(m, input.liveDay, input.days));
  const { overall, mixed } = overallOf(metrics);
  const overlap = overlapsOf({
    liveDay: input.liveDay,
    beforeDays: windowDays,
    afterDays: input.days,
    events: input.events,
    subjectKeys: input.subjectKeys,
    carriedByRelease: input.carriedByRelease,
    rules: input.rules,
  });
  return {
    days: input.days,
    windowDays,
    early: input.days === EARLY_CHECKPOINT,
    overall,
    mixed,
    overlapped: overlap.total > 0,
    overlapCount: overlap.total,
    overlaps: overlap.list,
    metrics,
  };
}

// ---------------------------------------------------------------------------------------------
// Telling people

/** Alerts say a vital that matters moved the wrong way; by default a move of at least this share (10%) is worth a message. A judgement. */
export const ALERT_MIN_CHANGE = 0.1;

export type WatchAlert = {
  /** `worse`: a vital moved the wrong way. `better`: none did and one moved the right way (good news, off by default). */
  tone: 'worse' | 'better';
  metrics: string[];
  /** The vital that moved most (by relative change; a zero before counts as the most). */
  lead: string;
  change: number | null;
};

/** The alert a checkpoint gives rise to, or null. Only clear verdicts (higher or lower) count, and the move must reach `minChange`. */
export function watchAlertOf(
  result: { metrics: readonly Pick<WatchMetricResult, 'metric' | 'tone' | 'change'>[] },
  minChange: number = ALERT_MIN_CHANGE,
): WatchAlert | null {
  type Row = Pick<WatchMetricResult, 'metric' | 'tone' | 'change'>;
  const counts = (r: Row) => r.change === null || Math.abs(r.change) >= minChange;
  const strong = (tone: 'bad' | 'good') =>
    result.metrics.filter((r) => r.tone === tone && counts(r));
  const bad = strong('bad');
  const pick = bad.length > 0 ? bad : strong('good');
  if (pick.length === 0) return null;
  const size = (r: Row) => (r.change === null ? Number.POSITIVE_INFINITY : Math.abs(r.change));
  const lead = pick.reduce((a, b) => (size(b) > size(a) ? b : a));
  return {
    tone: bad.length > 0 ? 'worse' : 'better',
    metrics: pick.map((r) => r.metric),
    lead: lead.metric,
    change: lead.change,
  };
}

// ---------------------------------------------------------------------------------------------
// The revert shortcut

/**
 * The kinds of change Kiln has a safe earlier state for (docs/adr/0077-watches.md): a text it pushed has its earlier value in the stored listing history,
 * and the pending cart can stage that value as a draft. A release, a rollout step, graphics, a keyword set or a note have none that Kiln holds as a
 * restorable value, so they get no button.
 */
export const REVERTABLE_KINDS: readonly string[] = ['listing_text'];

/** Whether a checkpoint can offer "Prepare a revert": a vital moved the wrong way and a subject is of a kind Kiln can restore. */
export function offersRevert(
  result: Pick<WatchCheckpointResult, 'metrics'>,
  subjectKinds: readonly string[],
): boolean {
  return (
    result.metrics.some((r) => r.tone === 'bad') &&
    subjectKinds.some((k) => REVERTABLE_KINDS.indexOf(k) !== -1)
  );
}
