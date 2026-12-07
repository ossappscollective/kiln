/**
 * Watches (docs/adr/0077-watches.md, docs/api/watches.md): the pure view model. `GET .../watches` gives the follow-ups of changes with a verdict per vital at
 * each checkpoint (a week, two weeks and four weeks after the change reached the store); this file turns them into the words and tones the screens draw: the
 * strip, the panel of the Lifecycle drawer and the "Watched changes" section of the report. Nothing here reads the network, the clock or the DOM. Written for
 * the ES2017 web build.
 *
 * The rules: a verdict is a reading ("moved higher after"), never a cause; a number that is missing is a dash, never a zero; the lag and the source of every
 * vital are said; another change in the same days is named ("overlapped") and the screen says the two cannot be told apart; the tone (good or bad news) is a
 * second cue next to the words, never the only one; the overall chip says better or worse (a vital that moved the wrong way makes it worse), the vitals say
 * higher or lower.
 */
import type { EventLabel, TimelineEvent } from '@kiln/core';
import { formatDay, formatExact, lagText, sourceLabel } from '../analytics/analytics.ts';
import { customWatchText } from '../custom-sources/custom-sources.ts';
import { formatNumber } from '../i18n/format.ts';
import { k, t } from '../i18n/t.ts';
import { metricBase } from '../lifecycle/lifecycle.ts';
import { eventText, kindLabelKeys } from '../timeline/timeline.ts';

// ---------------------------------------------------------------------------------------------
// What the API answers, as far as the screens read it

export type WatchVerdict = 'higher' | 'lower' | 'no_clear_change' | 'not_enough_data';
export type WatchStatus = 'waiting_release' | 'following' | 'finished' | 'dismissed';
export type WatchTone = 'good' | 'bad' | null;

export type WatchSubjectApi = {
  kind: string;
  key: string;
  day: string;
  title: string | null;
  label: EventLabel | null;
  version: string | null;
  sourceId: string | null;
  waitsForRelease: boolean;
};

export type WatchMetricApi = {
  metric: string;
  kind: 'count' | 'ratio' | 'level';
  verdict: WatchVerdict;
  tone: WatchTone;
  before: number | null;
  after: number | null;
  change: number | null;
  confidence: number | null;
  beforeDays: number;
  afterDays: number;
  source: string | null;
  delayDays: number;
  caveats: string[];
};

export type WatchOverlapApi = {
  kind: string;
  key: string;
  day: string;
  title: string | null;
  label: EventLabel | null;
};

export type WatchCheckpointApi = {
  days: number;
  windowDays: number;
  early: boolean;
  overall: WatchVerdict;
  mixed: boolean;
  overlapped: boolean;
  overlapCount: number;
  overlaps: WatchOverlapApi[];
  metrics: WatchMetricApi[];
  readDay: string;
  lagDays: number;
};

export type WatchApi = {
  id: string;
  appId: string;
  platform: 'ios' | 'android' | 'macos';
  status: WatchStatus;
  liveDay: string | null;
  next: { days: number; waitingUntil: string | null } | null;
  overall: WatchVerdict | null;
  subjects: WatchSubjectApi[];
  checkpoints: WatchCheckpointApi[];
  dismissed: { at: number; by: string | null } | null;
  createdAt: number;
};

export type WatchListApi = { enabled: boolean; watches: WatchApi[]; total: number };
export type WatchRevertApi = { available: boolean; items: { locale: string; field: string }[] };
export type WatchDetailApi = { watch: WatchApi; revert: WatchRevertApi };
export type WatchRevertResultApi = {
  staged: number;
  failed: { locale: string; field: string; error: string }[];
};

/** A checkpoint of the weekly report: the watch's day and subjects, and the checkpoint read in the period. */
export type ReportedWatchApi = {
  watchId: string;
  liveDay: string | null;
  subjects: Pick<WatchSubjectApi, 'kind' | 'key' | 'day' | 'title' | 'label' | 'version'>[];
  checkpoint: WatchCheckpointApi;
};

// ---------------------------------------------------------------------------------------------
// Words

const verdictKeys: Record<WatchVerdict, string> = {
  higher: k('watches:verdict.higher'),
  lower: k('watches:verdict.lower'),
  no_clear_change: k('watches:verdict.noClearChange'),
  not_enough_data: k('watches:verdict.notEnoughData'),
};
/** What a vital did: "Higher", "Lower", "No clear change", "Not enough data". */
export const verdictText = (v: WatchVerdict): string => t(verdictKeys[v]);

const overallKeys: Record<WatchVerdict, string> = {
  higher: k('watches:overall.higher'),
  lower: k('watches:overall.lower'),
  no_clear_change: k('watches:overall.noClearChange'),
  not_enough_data: k('watches:overall.notEnoughData'),
};
/** The overall reading of a checkpoint: "Better" (a vital moved the right way and none the wrong way), "Worse" (a vital moved the wrong way), or no clear change. */
export const overallText = (v: WatchVerdict): string => t(overallKeys[v]);

export type ChipTone = 'ok' | 'bad' | 'warn' | 'info' | 'neutral';

/** The tone of the overall chip: worse is bad, better is ok, mixed is a warning (worse with something better), no clear change is neutral, no data is info. */
export function overallTone(v: WatchVerdict, mixed = false): ChipTone {
  if (v === 'lower') return mixed ? 'warn' : 'bad';
  if (v === 'higher') return 'ok';
  return v === 'not_enough_data' ? 'info' : 'neutral';
}

/** The tone of a vital's verdict: bad or good news by the direction that matters for it; none for a vital with no direction or no clear move. */
export const metricTone = (tone: WatchTone): ChipTone =>
  tone === 'bad' ? 'bad' : tone === 'good' ? 'ok' : 'neutral';

/** A verdict read aloud with its tone, so colour is never the only carrier. */
export function spokenVerdict(verdict: WatchVerdict, tone: WatchTone): string {
  const word = verdictText(verdict);
  return tone === null
    ? word
    : t('watches:verdict.spokenTone', {
        verdict: word,
        tone: t(tone === 'bad' ? k('lifecycle:tone.bad') : k('lifecycle:tone.ok')),
      });
}

/**
 * The text of a subject: a mark from outside Kiln as "Outside Kiln: <source>" (the source's name is text from outside), a person's title as written, a Kiln change from its label
 * code, a kind nobody has words for as a generic change with its kind.
 */
export function subjectText(s: Pick<WatchSubjectApi, 'kind' | 'title' | 'label'>): string {
  if (s.label?.code === 'customMark') return customWatchText(String(s.label.params.source ?? ''));
  const known = Object.hasOwn(kindLabelKeys, s.kind);
  if (s.title) return s.title;
  if (known && s.label)
    return eventText({
      kind: s.kind as TimelineEvent['kind'],
      origin: 'kiln',
      title: null,
      label: s.label,
    });
  if (known) {
    const key = kindLabelKeys[s.kind as TimelineEvent['kind']];
    return t(key);
  }
  return t('watches:subject.other', { kind: s.kind });
}

/** The one line of a watch: its first subject (a change of Kiln's own before a mark from outside), and how many more reached the store the same day. */
export function watchTitle(w: Pick<WatchApi, 'subjects'>): string {
  const first = w.subjects.find((s) => s.kind !== 'custom') ?? w.subjects[0];
  if (!first) return t('watches:subject.none');
  const more = w.subjects.length - 1;
  const text = subjectText(first);
  return more > 0 ? t('watches:subject.andMore', { title: text, count: more }) : text;
}

/** The kind labels of every subject, for the tooltip of a watch that holds several. */
export const watchSubjectLines = (w: Pick<WatchApi, 'subjects'>): string[] =>
  w.subjects.map(subjectText);

/** Where the watch stands: "Waiting for data until 21 Nov", "Waits for the release", "Next read: +14 days", "Finished", "Dismissed". */
export function statusText(w: Pick<WatchApi, 'status' | 'next' | 'liveDay'>): string {
  switch (w.status) {
    case 'dismissed':
      return t('watches:status.dismissed');
    case 'finished':
      return t('watches:status.finished');
    case 'waiting_release':
      return t('watches:status.waitingRelease');
    default:
      if (!w.next) return t('watches:status.following');
      return w.next.waitingUntil
        ? t('watches:status.waitingData', {
            days: w.next.days,
            date: formatDay(w.next.waitingUntil),
          })
        : t('watches:status.readingSoon', { days: w.next.days });
  }
}

/** "Live 9 Oct" (the day the change reached the store), or nothing while it waits for a release. */
export const liveText = (w: Pick<WatchApi, 'liveDay'>): string =>
  w.liveDay ? t('watches:live', { date: formatDay(w.liveDay) }) : '';

/** The day of the checkpoint read: "7 days after". */
export const checkpointLabel = (c: Pick<WatchCheckpointApi, 'days'>): string =>
  t('watches:checkpoint.after', { days: c.days });

/** The newest checkpoint of a watch, or null before the first. */
export const latestCheckpoint = (w: Pick<WatchApi, 'checkpoints'>): WatchCheckpointApi | null =>
  w.checkpoints.length > 0 ? (w.checkpoints[w.checkpoints.length - 1] as WatchCheckpointApi) : null;

// ---------------------------------------------------------------------------------------------
// Numbers

const unitOf: Record<string, 'count' | 'ratio' | 'rating'> = {
  visits: 'count',
  installs: 'count',
  uninstalls: 'count',
  crash: 'ratio',
  rating: 'rating',
  tracker_crash_free: 'ratio',
  tracker_crash_events: 'count',
};

const dash = '–';
const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '');

/** A vital's name; one the page does not know is its id. */
export const watchMetricName = (id: string): string =>
  Object.hasOwn(unitOf, id) ? metricBase(id as Parameters<typeof metricBase>[0]) : id;

/** The number before or after: a count is a per day average, a rate a percentage, a rating in stars. A missing number is a dash, never a zero. */
export function metricValueText(metric: string, value: number | null): string {
  if (value === null) return dash;
  const unit = unitOf[metric] ?? 'count';
  if (unit === 'count') return t('watches:value.perDay', { value: formatExact('count', value) });
  return formatExact(unit, value);
}

/** How far it moved, sign always written: a count by its share, a rate in percentage points, a rating in stars; a zero before has no percentage. */
export function metricChangeText(
  m: Pick<WatchMetricApi, 'metric' | 'before' | 'after' | 'change'>,
): string {
  if (m.before === null || m.after === null) return dash;
  const unit = unitOf[m.metric] ?? 'count';
  if (unit === 'count')
    return m.change === null
      ? t('watches:change.fromNone')
      : `${sign(m.change)}${formatNumber(Math.abs(m.change) * 100, { maximumFractionDigits: 1 })}%`;
  const d = unit === 'ratio' ? (m.after - m.before) * 100 : m.after - m.before;
  const value = `${sign(d)}${formatNumber(Math.abs(d), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return unit === 'ratio'
    ? t('lifecycle:value.points', { value })
    : t('lifecycle:value.stars', { value });
}

/** "Apple analytics, up to 3 days behind": where the numbers come from and how late they can be. Store and tracker numbers are never merged. */
export function metricSourceText(m: Pick<WatchMetricApi, 'source' | 'delayDays'>): string {
  if (m.source === null) return '';
  if (m.source === 'rating_history') return t('lifecycle:source.ratingHistory');
  return t('lifecycle:source.line', {
    source: sourceLabel(m.source),
    lag: lagText(m.source, m.delayDays),
  });
}

const caveatKeys: Record<string, string> = {
  short_window: k('lifecycle:caveat.shortWindow'),
  gaps: k('lifecycle:caveat.gaps'),
  small_numbers: k('lifecycle:caveat.smallNumbers'),
  not_tested: k('lifecycle:caveat.notTested'),
  approximate_test: k('lifecycle:caveat.approximateTest'),
  zero_baseline: k('watches:caveat.zeroBaseline'),
  level_by_step: k('watches:caveat.levelByStep'),
  level_needs_full_window: k('watches:caveat.levelNeedsFullWindow'),
  level_few_days: k('watches:caveat.levelFewDays'),
};
/** The sentences of a checkpoint's caveats, each once; a code nobody knows is left out, never shown raw. `other_events` is the overlap, said on its own. */
export function caveatLines(metrics: readonly Pick<WatchMetricApi, 'caveats'>[]): string[] {
  const out: string[] = [];
  for (const m of metrics)
    for (const c of m.caveats) {
      const key = caveatKeys[c];
      if (key && out.indexOf(t(key)) < 0) out.push(t(key));
    }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Overlap

/** "Overlapped by Dark mode and 2 more: the numbers cannot tell the changes apart." Empty when nothing overlapped. */
export function overlapText(
  c: Pick<WatchCheckpointApi, 'overlapped' | 'overlapCount' | 'overlaps'>,
): string {
  if (!c.overlapped) return '';
  const names = c.overlaps.map(subjectText);
  const shown = names.slice(0, 2).join(', ');
  const more = c.overlapCount - Math.min(2, names.length);
  return more > 0
    ? t('watches:overlap.withMore', { names: shown, count: more })
    : t('watches:overlap.names', { names: shown });
}

// ---------------------------------------------------------------------------------------------
// The strip and the drawer

/** The order of the strip: watches still being followed first (the one read soonest first), then the finished ones, newest first; dismissed ones are not shown. */
export function stripOrder(list: readonly WatchApi[]): WatchApi[] {
  const open = list.filter((w) => w.status === 'following' || w.status === 'waiting_release');
  const done = list.filter((w) => w.status === 'finished');
  const readOn = (w: WatchApi) => w.next?.waitingUntil ?? '';
  return [
    ...open.sort(
      (a, b) =>
        (a.status === b.status ? 0 : a.status === 'following' ? -1 : 1) ||
        readOn(a).localeCompare(readOn(b)),
    ),
    ...done.sort((a, b) => (b.liveDay ?? '').localeCompare(a.liveDay ?? '')),
  ];
}

/**
 * The strip's rows split in two: the watches with something to read (a checkpoint is read, or the watch is finished) and those that only
 * wait (no reading yet: "waiting for data until 10 Dec"). The waiting ones say nothing a person can use, so the strip folds them into one line.
 */
export function stripSplit(list: readonly WatchApi[]): { read: WatchApi[]; waiting: WatchApi[] } {
  const ordered = stripOrder(list);
  return {
    read: ordered.filter((w) => w.checkpoints.length > 0 || w.status === 'finished'),
    waiting: ordered.filter((w) => w.checkpoints.length === 0 && w.status !== 'finished'),
  };
}

/** The one line for the watches that only wait: "3 changes wait for the store's data, the first reading is on 10 Dec". */
export function waitingText(waiting: readonly Pick<WatchApi, 'next'>[]): string {
  const first = waiting
    .map((w) => w.next?.waitingUntil ?? '')
    .filter((d) => d !== '')
    .sort()[0];
  return first
    ? t('watches:strip.waitingUntil', { count: waiting.length, date: formatDay(first) })
    : t('watches:strip.waiting', { count: waiting.length });
}

/** The watch whose subjects include an event of the Lifecycle page (a person selected it), or null. */
export function watchForEvent(list: readonly WatchApi[], eventId: string): WatchApi | null {
  return list.find((w) => w.subjects.some((s) => s.key === eventId)) ?? null;
}

/** The event to select on the Lifecycle page for a watch: the first subject that is among the events read (the range may not reach the others). */
export function eventForWatch(
  w: Pick<WatchApi, 'subjects'>,
  eventIds: ReadonlySet<string>,
): string | null {
  for (const s of w.subjects) if (eventIds.has(s.key)) return s.key;
  return null;
}

/** `?watch=<id>` of the Lifecycle address (the alert, the dashboard strip): the watch to open. */
export function watchParam(hash: string): string | null {
  const q = hash.indexOf('?');
  if (q < 0) return null;
  const v = new URLSearchParams(hash.slice(q + 1)).get('watch');
  return v && /^[A-Za-z0-9-]{1,80}$/.test(v) ? v : null;
}

/** The Lifecycle address of an app with a watch to open. `appId` is a record id. */
export const watchHref = (appId: string, watchId: string): string =>
  `#/portfolio/${encodeURIComponent(appId)}/lifecycle?watch=${encodeURIComponent(watchId)}`;

/** "+7 days Worse · +14 days Better": one short line of what each checkpoint read, for a tooltip. */
export const checkpointsLine = (w: Pick<WatchApi, 'checkpoints'>): string =>
  w.checkpoints.map((c) => `${checkpointLabel(c)}: ${overallText(c.overall)}`).join(' · ');

/** The lines of a report row: what changed, when, and what each checkpoint read. */
export function reportRow(r: ReportedWatchApi): {
  title: string;
  live: string;
  days: string;
  overall: WatchVerdict;
  tone: ChipTone;
  overlap: string;
  moved: string[];
} {
  const c = r.checkpoint;
  const first = r.subjects[0];
  const more = r.subjects.length - 1;
  const title = first
    ? more > 0
      ? t('watches:subject.andMore', { title: subjectText(first), count: more })
      : subjectText(first)
    : t('watches:subject.none');
  return {
    title,
    live: r.liveDay ? t('watches:live', { date: formatDay(r.liveDay) }) : '',
    days: checkpointLabel(c),
    overall: c.overall,
    tone: overallTone(c.overall, c.mixed),
    overlap: overlapText(c),
    moved: c.metrics
      .filter((m) => m.verdict === 'higher' || m.verdict === 'lower')
      .map((m) => `${watchMetricName(m.metric)}: ${verdictText(m.verdict)} ${metricChangeText(m)}`),
  };
}
