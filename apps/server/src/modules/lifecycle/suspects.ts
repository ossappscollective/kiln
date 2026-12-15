import { type RangeFiles, TrackerError, type TrackerLatestEvent } from '@kiln/connectors';
import {
  type ActorType,
  addDays,
  dateToDay,
  daysBetween,
  dayToMs,
  type Impact,
  type IssueGrowth,
  impactOf,
  isBigIssue,
  isIsoDate,
  isLifecycleMetricId,
  isStoreVersion,
  issueGrowthOf,
  isTrackerMetricId,
  type LifecycleMetric,
  type LifecycleMetricId,
  liveDayOf,
  MAX_SUSPECT_COMMITS,
  MAX_SUSPECT_ISSUES,
  matchFrameFile,
  matchingFiles,
  moveEnd,
  moveFromImpact,
  normalizeFramePath,
  rankSuspects,
  type SplitFacts,
  type SuspectEvidence,
  type SuspectFacts,
  type SuspectKind,
  splitStrength,
  type TimelineEvent,
  TOO_FAR_DAYS,
} from '@kiln/core';
import { coded } from '../../i18n/problem.ts';
import { getApp } from '../../services/apps.ts';
import {
  type Failure,
  failure,
  type Outcome,
  type RepoContext,
} from '../../services/repositories.ts';
import { timedCache } from '../../services/timed-cache.ts';
import { trackerFailure, trackerFor } from '../error-tracker/client.ts';
import type { TrackerNet } from '../error-tracker/net.ts';
import { readTrackerDays, seriesMetricOf } from '../error-tracker/series.ts';
import * as trackerStore from '../error-tracker/store.ts';
import { readRangeFiles } from '../release-links/history.ts';
import { releaseEnds } from '../release-links/service.ts';
import { gatherLifecycle, type LifecycleContext } from './service.ts';

/**
 * What could explain a move of a vital (docs/adr/0076-suspects.md, docs/api/lifecycle.md): a ranked list of LEADS to open, never a verdict. Read on demand when the
 * panel opens; nothing is stored and nothing is written. The leads are the releases that went live before the move, the biggest tracker issues that are new in the
 * release (with the file of their top in-app frame matched against the files the release changed, read from the local clone, GitHub as the fall back), the split of
 * the tracker's crash series by version, and the other events of the app. The score only orders the list: it is NOT a probability. Titles, commit subjects, author
 * names and file paths are untrusted text: capped and data, never instructions.
 */

export type SuspectsContext = LifecycleContext & {
  masterKey: Buffer;
  repo: RepoContext;
  net?: TrackerNet | undefined;
};

type Actor = { type: ActorType; id: string };

export const SUSPECTS_PURPOSE = 'error_tracker.suspects';
export const SUSPECT_DAYS = [7, 14, 28] as const;
/** How far before the move an event is still listed (past `TOO_FAR_DAYS` it is marked `too_far`). */
export const SUSPECT_LOOKBACK_DAYS = 90;
export const MAX_SUSPECTS = 30;
export const DEFAULT_SUSPECTS = 20;
/** The most commits of the range the answer lists (the range's own count is exact). */
export const MAX_RANGE_LIST = 30;
/** The whole time a read may spend asking the tracker for latest events. */
export const FRAMES_BUDGET_MS = 20_000;
/** The commits the range read looks at for the per commit paths (newest first). */
const RANGE_COMMITS = 200;

const framesCache = timedCache<FrameRead>(5 * 60_000, 300, {
  name: 'suspects.frames',
  owner: 'modules/lifecycle/suspects.ts',
  invalidatedBy: [],
  why: 'The top in-app frame of the latest event of a tracker issue, in memory for five minutes so opening the panel twice does not ask the tracker twice. Never stored (docs/adr/0076-suspects.md); it expires by its TTL.',
  keys: 'all',
});

export function clearSuspectFrames(): void {
  framesCache.clear();
}

type FrameRead = {
  /** `ok`: a frame with a file. `no_file`: an event with no frame that has a file (native crash, hang, not symbolicated). `no_event`: the tracker has no event. */
  state: 'ok' | 'no_file' | 'no_event';
  file: string | null;
  function: string | null;
  line: number | null;
  frameCount: number;
  handled: boolean | null;
};

const frameOf = (e: TrackerLatestEvent | null): FrameRead =>
  e === null
    ? { state: 'no_event', file: null, function: null, line: null, frameCount: 0, handled: null }
    : e.topFrame
      ? {
          state: 'ok',
          file: e.topFrame.file,
          function: e.topFrame.function,
          line: e.topFrame.line,
          frameCount: e.frameCount,
          handled: e.handled,
        }
      : {
          state: 'no_file',
          file: null,
          function: null,
          line: null,
          frameCount: e.frameCount,
          handled: e.handled,
        };

export type SuspectsInput = {
  workspaceId: string;
  appId: string;
  vital: string;
  /** The day the move starts (the first day after it is the first of the after window). */
  day?: string | undefined;
  /** A window instead of a day: its first day minus one is the anchor and its length the window (7 to 28 days). */
  from?: string | undefined;
  to?: string | undefined;
  /** Days on each side of the anchor (7, 14 or 28); with a window, its length. */
  days?: number | undefined;
  /** A store version to take as the release of the move (default: the newest release live on the anchor). */
  version?: string | undefined;
  limit?: number | undefined;
  actor: Actor;
};

const badInput = (path: string, message: string): Failure =>
  failure(422, 'invalid_request', message, { issues: [{ path, message }] });

type Candidate = { id: string; facts: SuspectFacts; view: Record<string, unknown> };

const mean = (
  m: ReadonlyMap<string, number> | undefined,
  from: string,
  to: string,
): number | null => {
  if (!m) return null;
  let sum = 0;
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const v = m.get(d);
    if (v !== undefined) {
      sum += v;
      n += 1;
    }
  }
  return n === 0 ? null : sum / n;
};

export async function readSuspects(
  ctx: SuspectsContext,
  input: SuspectsInput,
): Promise<Outcome<{ view: ReturnType<typeof viewOf> }>> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  if (!isLifecycleMetricId(input.vital))
    return badInput(
      'vital',
      'Use one of impressions, visits, tap_rate, installs, conversion, redownloads, sessions, uninstalls, crash, rating, tracker_crash_free, tracker_crash_events.',
    );
  const vital: LifecycleMetricId = input.vital;
  const today = dateToDay(ctx.now());

  // The move: a day (the anchor) or a window (its day before is the anchor).
  let anchor: string;
  let days: number;
  if (input.from !== undefined || input.to !== undefined) {
    if (input.day !== undefined)
      return badInput('day', 'Give a day or a window (from and to), not both.');
    if (!input.from || !input.to || !isIsoDate(input.from) || !isIsoDate(input.to))
      return badInput('from', 'A window needs from and to as YYYY-MM-DD.');
    days = daysBetween(input.from, input.to) + 1;
    if (days < 7 || days > 28) return badInput('to', 'A window is 7 to 28 days.');
    anchor = addDays(input.from, -1);
  } else {
    if (!input.day || !isIsoDate(input.day))
      return badInput('day', 'Give the day the move starts as YYYY-MM-DD.');
    anchor = input.day;
    days = input.days ?? 14;
    if ((SUSPECT_DAYS as readonly number[]).indexOf(days) === -1)
      return badInput('days', 'Use 7, 14 or 28.');
  }
  if (anchor > today) return badInput('day', 'The move cannot start in the future.');
  if (input.version !== undefined && !isStoreVersion(input.version))
    return badInput(
      'version',
      'A store version: letters, digits and . _ + -, up to 40 characters.',
    );
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_SUSPECTS), 1), MAX_SUSPECTS);

  const from = addDays(anchor, -SUSPECT_LOOKBACK_DAYS);
  const to = moveEnd(anchor, days, today) < anchor ? anchor : moveEnd(anchor, days, today);
  const g = await gatherLifecycle(ctx, { workspaceId: input.workspaceId, app, from, to, days });
  const metric = g.metrics.find((m) => m.id === vital);
  if (!metric)
    return failure(422, 'no_data', 'That vital has no data for this app.', {
      ...coded('lifecycle.noData'),
    });

  // The move itself: the same before and after as an event's impact.
  const impact = impactOf({
    kind: metric.kind,
    values: metric.values,
    denominators: metric.denominators,
    anchor,
    latest: g.latestOf(metric),
    days,
  });
  const move = moveFromImpact(impact, metric.worse);
  const end = moveEnd(anchor, days, g.latestOf(metric));

  // Releases, from the events of the app.
  type Rel = { id: string; version: string; day: string; dateSource: string | null };
  const releases: Rel[] = g.all
    .filter((e) => e.kind === 'release' && e.version !== null)
    .map((e) => ({
      id: e.id,
      version: e.version as string,
      day: liveDayOf(e, g.releaseDays) ?? e.day,
      dateSource: e.dateSource ?? null,
    }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.version < b.version ? -1 : 1));
  const asked =
    input.version !== undefined ? releases.find((r) => r.version === input.version) : undefined;
  if (input.version !== undefined && !asked)
    return failure(
      404,
      'not_found',
      'That version has no release event for this app.',
      coded('lifecycle.versionNotFound'),
    );
  const live = releases.filter((r) => r.day <= anchor);
  const moveRelease: Rel | null = asked ?? live[live.length - 1] ?? null;
  const previousRelease: Rel | null = moveRelease
    ? ([...releases].reverse().find((r) => r.day < moveRelease.day) ?? null)
    : null;

  // The tracker: its link, the names of its releases for the store versions, its version split.
  const link = await trackerStore.getLink(ctx.db, input.workspaceId, app.id);
  const trackerReleases = link
    ? await trackerStore.listReleases(ctx.db, input.workspaceId, app.id)
    : [];
  const namesOf = (version: string): string[] =>
    trackerReleases.filter((r) => r.storeVersion === version).map((r) => r.name);

  let split: SplitFacts | null = null;
  const crashVital =
    vital === 'crash' || vital === 'tracker_crash_free' || vital === 'tracker_crash_events';
  if (link && crashVital && moveRelease && previousRelease) {
    const days0 = await readTrackerDays(ctx.db, {
      workspaceId: input.workspaceId,
      appId: app.id,
      platform: app.platform,
      from: addDays(anchor, -days),
      to: end,
    });
    const trackerMetric = seriesMetricOf(link.capabilities, days0);
    const byVersion = trackerMetric ? days0.byVersion.get(trackerMetric) : undefined;
    if (trackerMetric && byVersion) {
      const windows = (version: string) => ({
        before: mean(byVersion.get(version), addDays(anchor, -days), addDays(anchor, -1)),
        after: mean(byVersion.get(version), addDays(anchor, 1), end),
      });
      const strength = splitStrength({
        kind: trackerMetric === 'crash_events' ? 'count' : 'ratio',
        worse: trackerMetric === 'crash_events' ? 'up' : 'down',
        next: windows(moveRelease.version),
        previous: windows(previousRelease.version),
      });
      if (strength !== null && strength > 0)
        split = { version: moveRelease.version, against: previousRelease.version, strength };
    }
  }

  // The range of the release of the move, and the files it changed.
  const rangeResult = await readRange(ctx, input, app, moveRelease?.version ?? null);

  const candidates: Candidate[] = [];
  const lagOf = (day: string) => daysBetween(day, anchor);

  // Releases (the newest eight that can explain the move).
  const releaseCandidates = releases
    .filter((r) => r.day >= from && lagOf(r.day) >= -days)
    .slice(-8);
  for (const r of releaseCandidates) {
    const isMove = moveRelease !== null && r.version === moveRelease.version;
    let newIssues: number | null = null;
    if (link) {
      const names = namesOf(r.version);
      const issues = names.length
        ? await trackerStore.listIssues(ctx.db, input.workspaceId, app.id, {
            sort: 'volume',
            firstReleases: names,
            limit: 50,
          })
        : [];
      newIssues = issues.filter((i) => isBigIssue({ events: i.events, users: i.users })).length;
    }
    candidates.push({
      id: `release:${r.version}`,
      facts: {
        kind: 'release',
        lagDays: lagOf(r.day),
        windowDays: days,
        version: r.version,
        split: isMove ? split : null,
        newIssues,
      },
      view: { release: { version: r.version, day: r.day, dateSource: r.dateSource, isMove } },
    });
  }

  // The split by version as a lead of its own.
  if (split && moveRelease)
    candidates.push({
      id: `split:${split.version}`,
      facts: { kind: 'version_split', lagDays: lagOf(moveRelease.day), windowDays: days, split },
      view: {
        release: {
          version: moveRelease.version,
          day: moveRelease.day,
          dateSource: moveRelease.dateSource,
          isMove: true,
        },
      },
    });

  // Tracker issues: the biggest new in the release of the move, and the biggest first seen around it.
  const trackerView = {
    state: link ? ('connected' as const) : ('not_connected' as const),
    backend: link?.backend ?? null,
    issuesExamined: 0,
    issuesCap: MAX_SUSPECT_ISSUES,
    framesRead: 0,
    framesCached: 0,
    framesState: null as null | 'ok' | 'not_supported' | 'rate_limited' | 'error',
    framesError: null as string | null,
    // The events per day step of the last sync (docs/adr/0079-tracker-daily-counts.md): what growth after the release rests on.
    dailyCounts: {
      state: link?.dailyCounts.state ?? null,
      lastReadAt: link?.dailyCounts.at ?? null,
      lastError: link?.dailyCounts.error ?? null,
    },
  };
  const issueCandidates: {
    id: string;
    facts: Extract<SuspectFacts, { kind: 'tracker_issue' }>;
    issue: trackerStore.StoredIssue;
    frame: FrameRead | null;
    frameError: boolean;
    growth: GrowthRead;
  }[] = [];
  if (link) {
    const byRelease = moveRelease
      ? await trackerStore.listIssues(ctx.db, input.workspaceId, app.id, {
          sort: 'volume',
          firstReleases: namesOf(moveRelease.version),
          limit: MAX_SUSPECT_ISSUES,
        })
      : [];
    const byTime = await trackerStore.listIssues(ctx.db, input.workspaceId, app.id, {
      sort: 'volume',
      firstSeenFrom: dayToMs(addDays(anchor, -7)),
      firstSeenTo: dayToMs(end) + 86_400_000,
      limit: MAX_SUSPECT_ISSUES,
    });
    const seen = new Set<string>();
    const chosen = [...byRelease, ...byTime]
      .filter((i) => (seen.has(i.trackerIssueId) ? false : (seen.add(i.trackerIssueId), true)))
      .filter((i) => i.firstSeen !== null && lagOf(dateToDay(i.firstSeen)) >= -days)
      .sort((a, b) => b.events - a.events || (a.trackerIssueId < b.trackerIssueId ? -1 : 1))
      .slice(0, MAX_SUSPECT_ISSUES);
    trackerView.issuesExamined = chosen.length;
    const frames = await readFrames(
      ctx,
      input,
      app.id,
      link,
      chosen.map((i) => i.trackerIssueId),
      trackerView,
    );
    const moveNames = moveRelease ? new Set(namesOf(moveRelease.version)) : new Set<string>();
    // The events per day of these issues around the day the release went live: from what the sync stored, nothing is fetched here.
    const countDays = moveRelease
      ? await trackerStore.readIssueDays(
          ctx.db,
          input.workspaceId,
          app.id,
          chosen.map((i) => i.trackerIssueId),
          addDays(moveRelease.day, -days),
          addDays(moveRelease.day, days),
        )
      : new Map<string, Map<string, number>>();
    for (const issue of chosen) {
      const growth = growthOf({
        link,
        moveRelease,
        values: countDays.get(issue.trackerIssueId),
        days,
        today,
        firstSeenDay: issue.firstSeen === null ? null : dateToDay(issue.firstSeen),
      });
      const frame = frames.get(issue.trackerIssueId) ?? null;
      let file: Extract<SuspectFacts, { kind: 'tracker_issue' }>['file'];
      if (frame === null) file = { state: 'not_read' };
      else if (frame.state !== 'ok')
        file = frame.state === 'no_file' ? { state: 'no_file' } : { state: 'not_read' };
      else if (rangeResult.state !== 'ok' || rangeResult.range === null)
        file = { state: 'no_range' };
      else {
        const m = matchFrameFile(frame.file as string, rangeResult.range.files);
        file =
          m.class === 'none'
            ? { state: 'no_match' }
            : { state: 'match', class: m.class, suffix: m.suffix as string, others: m.others };
      }
      issueCandidates.push({
        id: `issue:${issue.trackerIssueId}`,
        issue,
        frame,
        growth,
        frameError: frame === null,
        facts: {
          kind: 'tracker_issue',
          lagDays: lagOf(dateToDay(issue.firstSeen as number)),
          windowDays: days,
          events: issue.events,
          users: issue.users,
          file,
          firstInRelease:
            moveRelease && issue.firstRelease !== null && moveNames.has(issue.firstRelease)
              ? { release: moveRelease.version }
              : null,
          split:
            moveRelease && issue.firstRelease !== null && moveNames.has(issue.firstRelease)
              ? split
              : null,
          unhandled: frame ? (frame.handled === null ? null : !frame.handled) : null,
          growth: growth.facts,
        },
      });
    }
  }

  // The other events of the app inside the look back.
  // A competitor's change is context, not a change of this app (the page starts that kind off): it is not a lead.
  const kinds = new Set<string>([
    'release',
    'tracker_issue',
    'tracker_release',
    'competitor_change',
  ]);
  const others = g.all
    .filter((e: TimelineEvent) => !kinds.has(e.kind) && e.day >= from && lagOf(e.day) >= -days)
    .sort((a, b) => Math.abs(lagOf(a.day)) - Math.abs(lagOf(b.day)))
    .slice(0, 30);
  for (const e of others)
    candidates.push({
      id: `event:${e.id}`,
      facts: {
        kind: 'other',
        lagDays: lagOf(e.day),
        windowDays: days,
        sameRelease:
          moveRelease && e.version !== null && e.version === moveRelease.version
            ? { version: moveRelease.version }
            : null,
      },
      view: {
        event: {
          id: e.id,
          day: e.day,
          kind: e.kind,
          label: e.label,
          title: e.title === null ? null : e.title.slice(0, 200),
          version: e.version,
          // A mark from outside Kiln is a lead like any other event, labelled with the name of its source (untrusted text).
          source: e.custom ? { id: e.custom.sourceId, name: e.custom.sourceName } : null,
        },
      },
    });

  const all = [
    ...candidates,
    ...issueCandidates.map((c) => ({
      id: c.id,
      facts: c.facts,
      view: {} as Record<string, unknown>,
    })),
  ];
  const ranked = rankSuspects(all, limit);
  const issueOf = new Map(issueCandidates.map((c) => [c.id, c]));
  const range = rangeResult.range;
  const suspects = ranked.map((r) => {
    const base = {
      id: r.id,
      kind: r.facts.kind satisfies SuspectKind,
      score: r.score,
      evidence: r.evidence as SuspectEvidence[],
    };
    const c = candidates.find((x) => x.id === r.id);
    if (c) return { ...base, ...c.view };
    const ic = issueOf.get(r.id);
    if (!ic) return base;
    const issue = ic.issue;
    const frame = ic.frame;
    const match =
      frame?.state === 'ok' && range !== null
        ? matchFrameFile(frame.file as string, range.files)
        : null;
    const files =
      match && match.class !== 'none' && range
        ? matchingFiles(frame?.file as string, range.files, 3)
        : [];
    const commits =
      range === null || files.length === 0
        ? []
        : range.commits
            .filter((c) => c.paths !== null && c.paths.some((p) => files.indexOf(p) !== -1))
            .slice(0, MAX_SUSPECT_COMMITS)
            .map((c) => ({
              sha: c.sha,
              author: c.author,
              subject: c.subject,
              at: c.at,
              file: (c.paths as string[]).find((p) => files.indexOf(p) !== -1) as string,
            }));
    return {
      ...base,
      issue: {
        id: issue.trackerIssueId,
        shortId: issue.shortId,
        title: issue.title.slice(0, 200),
        level: issue.level,
        status: issue.status,
        events: issue.events,
        users: issue.users,
        firstSeen: issue.firstSeen,
        lastSeen: issue.lastSeen,
        firstRelease: issue.firstRelease,
        permalink: issue.permalink,
        frame: frame
          ? {
              state: frame.state,
              file: frame.file === null ? null : (normalizeFramePath(frame.file)?.path ?? null),
              function: frame.function,
              line: frame.line,
              frameCount: frame.frameCount,
              unhandled: frame.handled === null ? null : !frame.handled,
            }
          : null,
        fileMatch:
          match === null
            ? null
            : {
                class: match.class,
                file: match.file,
                suffix: match.suffix,
                segments: match.segments,
                twin: match.twin,
                others: match.others,
              },
        growth: ic.growth.view,
        commits,
        // `unknown`: the source cannot say which commit changed which file (GitHub's compare). `none_listed`: the files are known but no listed commit changed the file.
        commitsState:
          files.length === 0
            ? ('not_checked' as const)
            : range?.commitPaths === 'none'
              ? ('unknown' as const)
              : commits.length === 0
                ? ('none_listed' as const)
                : ('ok' as const),
      },
    };
  });

  return {
    ok: true,
    view: viewOf({
      app,
      vital,
      metric,
      impact,
      move,
      moveRelease,
      previousRelease,
      tracker: trackerView,
      range: rangeResult,
      issues: issueCandidates,
      suspects,
      days,
    }),
  };
}

type GrowthRead = {
  facts: NonNullable<Extract<SuspectFacts, { kind: 'tracker_issue' }>['growth']>;
  /** What the panel shows: the state and the two windows, or why there is no answer. */
  view: Record<string, unknown>;
};

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * Whether one issue's events a day grew after the release of the move (docs/adr/0079-tracker-daily-counts.md): its stored daily counts, the days before the release
 * day against the days after it (`issueGrowthOf`, the rules of an event's before and after). Nothing is fetched; no count stored, or a tracker that gives none, is
 * "unknown" with the reason and never a zero.
 */
function growthOf(i: {
  link: trackerStore.TrackerLink | null;
  moveRelease: { version: string; day: string } | null;
  values: ReadonlyMap<string, number> | undefined;
  days: number;
  today: string;
  firstSeenDay: string | null;
}): GrowthRead {
  const unknown = (reason: string): GrowthRead => ({
    facts: { state: 'unknown', reason },
    view: { state: 'not_enough_data', reason },
  });
  if (
    !i.link ||
    i.link.capabilities.issue_daily_counts === 'no' ||
    i.link.dailyCounts.state === 'not_available'
  )
    return unknown('not_available');
  if (!i.moveRelease) return unknown('no_release');
  const values = i.values ?? new Map<string, number>();
  let newest: string | null = null;
  for (const day of values.keys()) if (newest === null || day > newest) newest = day;
  // Today is partial until the next sync; a stale sync is read as less data after the release, not as gaps.
  const yesterday = addDays(i.today, -1);
  const latest = newest === null ? yesterday : newest < yesterday ? newest : yesterday;
  const g: IssueGrowth = issueGrowthOf({
    values,
    anchor: i.moveRelease.day,
    latest,
    days: i.days,
    firstSeenDay: i.firstSeenDay,
  });
  const view = {
    state: g.state,
    reason: g.reason,
    release: { version: i.moveRelease.version, day: i.moveRelease.day },
    days: g.days,
    before: { ...g.before, perDay: round1(g.before.perDay) },
    after: { ...g.after, perDay: round1(g.after.perDay) },
    daysAfter: g.daysAfter,
    change: g.change === null ? null : Math.round(g.change * 1000) / 1000,
    confidence: g.confidence === null ? null : Math.round(g.confidence * 1000) / 1000,
    caveats: g.caveats,
    // The days that were read, oldest first: enough to draw the two windows.
    series: [...values.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, events]) => ({ day, events })),
  };
  if (g.state === 'not_enough_data')
    return { facts: { state: 'unknown', reason: g.reason ?? 'too_early' }, view };
  return {
    facts: {
      state: g.state,
      release: i.moveRelease.version,
      before: round1(g.before.perDay) ?? 0,
      after: round1(g.after.perDay) ?? 0,
      days: g.days,
    },
    view,
  };
}

type RangeRead = {
  state:
    | 'ok'
    | 'no_repository'
    | 'release_not_linked'
    | 'no_previous_release'
    | 'tag_missing'
    | 'no_release'
    | 'unreadable';
  error: string | null;
  source: 'clone' | 'github' | null;
  from: { version: string; tag: string } | null;
  to: { version: string; tag: string } | null;
  repository: string | null;
  range: RangeFiles | null;
};

async function readRange(
  ctx: SuspectsContext,
  input: SuspectsInput,
  app: NonNullable<Awaited<ReturnType<typeof getApp>>>,
  version: string | null,
): Promise<RangeRead> {
  const empty = (
    state: RangeRead['state'],
    error: string | null = null,
    repository: string | null = null,
  ): RangeRead => ({
    state,
    error,
    source: null,
    from: null,
    to: null,
    repository,
    range: null,
  });
  if (version === null) return empty('no_release');
  const ends = await releaseEnds(ctx, input.workspaceId, app, version, input.actor);
  if (ends.kind === 'failure')
    return empty('unreadable', String(ends.failure.body.error ?? 'unreadable'));
  if (ends.kind === 'state') return empty(ends.state, null, ends.repository.name);
  const read = await readRangeFiles(ctx.repo, input.workspaceId, ends.repository, input.actor, {
    from: { name: ends.from.tag, sha: ends.from.sha },
    to: { name: ends.to.tag, sha: ends.to.sha },
    limit: RANGE_COMMITS,
  });
  if (!read.ok)
    return {
      ...empty('unreadable', String(read.body.error ?? 'unreadable'), ends.repository.name),
      from: { version: ends.from.version, tag: ends.from.tag },
      to: { version: ends.to.version, tag: ends.to.tag },
    };
  return {
    state: 'ok',
    error: null,
    source: read.source,
    from: { version: ends.from.version, tag: ends.from.tag },
    to: { version: ends.to.version, tag: ends.to.tag },
    repository: ends.repository.name,
    range: read.range,
  };
}

/**
 * The top in-app frame of the latest event of each issue, read through the tracker's adapter, one issue at a time (a tracker's rate limit is respected: the adapter
 * waits for a short `Retry-After`, and a long wait, an error or the time budget stops the reads; the issues not read say so). Only the frame comes back: no event
 * payload, user, request, header, environment or breadcrumb is read here. In memory for five minutes, never stored.
 */
async function readFrames(
  ctx: SuspectsContext,
  input: SuspectsInput,
  appId: string,
  link: trackerStore.TrackerLink,
  issueIds: string[],
  view: {
    framesRead: number;
    framesCached: number;
    framesState: 'ok' | 'not_supported' | 'rate_limited' | 'error' | null;
    framesError: string | null;
  },
): Promise<Map<string, FrameRead>> {
  const out = new Map<string, FrameRead>();
  if (issueIds.length === 0) return out;
  if (link.capabilities.latest_event_frames === 'no') {
    view.framesState = 'not_supported';
    return out;
  }
  const pending: string[] = [];
  for (const id of issueIds) {
    const hit = framesCache.get(`${input.workspaceId}|${appId}|${id}`, ctx.now());
    if (hit) {
      out.set(id, hit);
      view.framesCached += 1;
    } else pending.push(id);
  }
  view.framesState = 'ok';
  if (pending.length === 0) return out;
  const opened = await trackerFor(
    ctx.db,
    ctx.masterKey,
    input.workspaceId,
    link.credentialId,
    ctx.net,
    {
      actor: input.actor,
      purpose: SUSPECTS_PURPOSE,
      now: ctx.now(),
    },
  );
  if (!opened.ok) {
    view.framesState = 'error';
    view.framesError = String(opened.body.error ?? 'tracker_unavailable');
    return out;
  }
  const ref = {
    organization: link.organization,
    projectId: link.projectId,
    projectSlug: link.projectSlug,
    environment: link.environment,
  };
  const started = Date.now();
  for (const id of pending) {
    if (Date.now() - started > FRAMES_BUDGET_MS) {
      view.framesState = 'error';
      view.framesError = 'time_budget';
      break;
    }
    try {
      const event = await opened.adapter.latestEvent(ref, id);
      const frame = frameOf(event);
      framesCache.set(`${input.workspaceId}|${appId}|${id}`, frame, ctx.now());
      out.set(id, frame);
      view.framesRead += 1;
    } catch (error) {
      const failed = trackerFailure(error);
      const limited = error instanceof TrackerError && error.code === 'tracker_rate_limited';
      view.framesState = limited ? 'rate_limited' : 'error';
      view.framesError = String(failed.body.error ?? 'tracker_unavailable');
      break;
    }
  }
  return out;
}

function viewOf(i: {
  app: { id: string; name: string; platform: string };
  vital: LifecycleMetricId;
  metric: LifecycleMetric;
  impact: Impact;
  move: ReturnType<typeof moveFromImpact>;
  moveRelease: { version: string; day: string; dateSource: string | null } | null;
  previousRelease: { version: string; day: string } | null;
  tracker: {
    state: 'connected' | 'not_connected';
    backend: string | null;
    issuesExamined: number;
    issuesCap: number;
    framesRead: number;
    framesCached: number;
    framesState: string | null;
    framesError: string | null;
  };
  range: RangeRead;
  issues: unknown[];
  suspects: Record<string, unknown>[];
  days: number;
}) {
  const range = i.range.range;
  const listed = range ? range.commits.slice(0, MAX_RANGE_LIST) : [];
  // The files each suspect issue matched, so the commit list can highlight the commits that changed them.
  const matched = new Map<string, string[]>();
  for (const s of i.suspects) {
    const issue = s.issue as { id: string; commits: { sha: string }[] } | undefined;
    if (!issue) continue;
    for (const c of issue.commits) matched.set(c.sha, [...(matched.get(c.sha) ?? []), issue.id]);
  }
  const unlisted = range
    ? range.commits.filter((c) => c.paths === null && c.files === null).length
    : 0;
  return {
    app: i.app,
    vital: i.vital,
    unit: i.metric.unit,
    kind: i.metric.kind,
    estimate: i.metric.estimate,
    worse: i.metric.worse,
    move: {
      anchor: i.move.anchor,
      days: i.move.days,
      direction: i.move.direction,
      bad: i.move.bad,
      clear: i.move.clear,
      verdict: i.impact.verdict,
      change: i.move.change,
      confidence: i.move.confidence,
      before: {
        from: i.impact.before.from,
        to: i.impact.before.to,
        value: i.impact.before.value,
        dataDays: i.impact.before.dataDays,
      },
      after: {
        from: i.impact.after.from,
        to: i.impact.after.to,
        value: i.impact.after.value,
        dataDays: i.impact.after.dataDays,
      },
    },
    release: i.moveRelease
      ? {
          version: i.moveRelease.version,
          day: i.moveRelease.day,
          dateSource: i.moveRelease.dateSource,
          previous: i.previousRelease?.version ?? null,
        }
      : null,
    tracker: i.tracker,
    range: {
      state: i.range.state,
      error: i.range.error,
      source: i.range.source,
      repository: i.range.repository,
      from: i.range.from,
      to: i.range.to,
      total: range ? range.total : null,
      files: range ? range.filesTotal : null,
      filesTruncated: range ? range.filesTruncated : false,
      commitPaths: range ? range.commitPaths : null,
      commitsTruncated: range ? range.commitsTruncated : false,
      unlistedCommits: unlisted,
      commits: listed.map((c) => ({
        sha: c.sha,
        author: c.author,
        subject: c.subject,
        at: c.at,
        files: c.files,
        matchedIssues: matched.get(c.sha) ?? [],
      })),
    },
    suspects: i.suspects,
    limits: {
      issuesCap: MAX_SUSPECT_ISSUES,
      commitsPerFile: MAX_SUSPECT_COMMITS,
      tooFarDays: TOO_FAR_DAYS,
    },
  };
}

export { isTrackerMetricId };
