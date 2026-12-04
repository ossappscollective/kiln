import {
  type ActorType,
  crashKindOf,
  dateToDay,
  isBigIssue,
  supports,
  TRACKER_CAPABILITIES,
  type TrackerCapabilities,
  type TrackerCrashKind,
} from '@kiln/core';
import type { Database } from '@kiln/db';
import { coded } from '../../i18n/problem.ts';
import { enqueue } from '../../jobs.ts';
import { getApp } from '../../services/apps.ts';
import { recordAudit } from '../../services/audit.ts';
import { type Failure, failure, type Outcome } from '../../services/repositories.ts';
import { trackerFailure, trackerFor } from './client.ts';
import type { TrackerNet } from './net.ts';
import { readTrackerDays } from './series.ts';
import * as store from './store.ts';
import { TRACKER_SYNC_QUEUE } from './sync.ts';

/**
 * Connecting an app to an error tracker (docs/adr/0075-error-tracker.md, docs/api/error-tracker.md). One workspace credential (the address and a read token, like an
 * MCP configuration); each app picks an organisation, a project and an optional environment from what the token can see. Every call here READS the tracker; nothing
 * there is changed. What is typed is never stored: the project is looked up with the credential and what the tracker says (id, slug, name) is stored.
 */

type Actor = { type: ActorType; id: string };

export const TRACKER_TEST_PURPOSE = 'error_tracker.test';
export const TRACKER_LINK_PURPOSE = 'error_tracker.link';
/** The most projects a picker lists (a tracker with more is cut and says so). */
export const MAX_PICKER_PROJECTS = 300;

export type TrackerServiceContext = {
  db: Database;
  masterKey: Buffer;
  now: () => number;
  net?: TrackerNet | undefined;
};

/** What a probe says, with what it will and will not show: the screens write the sentences from these words. */
export type ProbeView = {
  backend: 'sentry' | 'glitchtip' | 'bugsink';
  version: string | null;
  capabilities: TrackerCapabilities;
  /** `crash_free` (a rate), `crash_events` (a count) or `none`: what the crash vital will be. */
  crashKind: TrackerCrashKind;
  projects: {
    id: string;
    slug: string;
    name: string;
    organization: string | null;
    platform: string | null;
  }[];
  truncated: boolean;
};

/** Asks the tracker of a credential which backend it is, what it can give and which projects the token sees. Reads only. */
export async function probeTracker(
  ctx: TrackerServiceContext,
  input: { workspaceId: string; credentialId: string; actor: Actor },
): Promise<Outcome<{ probe: ProbeView }>> {
  const opened = await trackerFor(
    ctx.db,
    ctx.masterKey,
    input.workspaceId,
    input.credentialId,
    ctx.net,
    {
      actor: input.actor,
      purpose: TRACKER_TEST_PURPOSE,
      now: ctx.now(),
    },
  );
  if (!opened.ok) return opened;
  try {
    const probe = await opened.adapter.probe();
    const projects = await opened.adapter.listProjects();
    return {
      ok: true,
      probe: {
        backend: probe.backend,
        version: probe.version,
        capabilities: probe.capabilities,
        crashKind: crashKindOf(probe.capabilities),
        projects: projects.slice(0, MAX_PICKER_PROJECTS),
        truncated: projects.length > MAX_PICKER_PROJECTS,
      },
    };
  } catch (error) {
    return trackerFailure(error);
  }
}

/** The environments of a project (the optional third pick). A backend that lists none answers an empty list. */
export async function listTrackerEnvironments(
  ctx: TrackerServiceContext,
  input: {
    workspaceId: string;
    credentialId: string;
    organization: string | null;
    projectId: string;
    projectSlug: string;
    actor: Actor;
  },
): Promise<Outcome<{ environments: string[] }>> {
  const opened = await trackerFor(
    ctx.db,
    ctx.masterKey,
    input.workspaceId,
    input.credentialId,
    ctx.net,
    {
      actor: input.actor,
      purpose: TRACKER_TEST_PURPOSE,
      now: ctx.now(),
    },
  );
  if (!opened.ok) return opened;
  try {
    const environments = await opened.adapter.listEnvironments({
      organization: input.organization,
      projectId: input.projectId,
      projectSlug: input.projectSlug,
    });
    return { ok: true, environments: environments.slice(0, 100) };
  } catch (error) {
    return trackerFailure(error);
  }
}

export type LinkView = {
  appId: string;
  credentialId: string;
  credentialLabel: string | null;
  credentialAvailable: boolean;
  backend: store.TrackerLink['backend'];
  organization: string | null;
  projectId: string;
  projectSlug: string;
  projectName: string;
  environment: string | null;
  capabilities: TrackerCapabilities;
  crashKind: TrackerCrashKind;
  trackerVersion: string | null;
  verifiedAt: number;
  createdAt: number;
  sync: {
    lastAttemptAt: number | null;
    lastSuccessAt: number | null;
    /** A code from the tracker connector (`tracker_auth`, ...), never the tracker's text. */
    lastError: string | null;
    consecutiveFailures: number;
    lastSeriesDay: string | null;
    /** The events per day step of the sync (ADR 0079): its own state, so a failure there does not read as a failed sync. */
    dailyCounts: {
      state: 'ok' | 'not_available' | 'failed' | null;
      lastReadAt: number | null;
      /** A code, never the tracker's text. */
      lastError: string | null;
    };
  };
};

export const linkView = (l: store.TrackerLink): LinkView => ({
  appId: l.appId,
  credentialId: l.credentialId,
  credentialLabel: l.credentialLabel,
  credentialAvailable: l.credentialAvailable,
  backend: l.backend,
  organization: l.organization,
  projectId: l.projectId,
  projectSlug: l.projectSlug,
  projectName: l.projectName,
  environment: l.environment,
  capabilities: l.capabilities,
  crashKind: l.seriesKind ?? crashKindOf(l.capabilities),
  trackerVersion: l.trackerVersion,
  verifiedAt: l.verifiedAt,
  createdAt: l.createdAt,
  sync: {
    lastAttemptAt: l.lastAttemptAt,
    lastSuccessAt: l.lastSuccessAt,
    lastError: l.lastError,
    consecutiveFailures: l.consecutiveFailures,
    lastSeriesDay: l.lastSeriesDay,
    dailyCounts: {
      state: l.dailyCounts.state,
      lastReadAt: l.dailyCounts.at,
      lastError: l.dailyCounts.error,
    },
  },
});

export type SetLinkInput = {
  workspaceId: string;
  appId: string;
  credentialId: string;
  /** The organisation slug (not for Bugsink). */
  organization: string | null;
  /** The tracker's own id of the project. */
  projectId: string;
  environment: string | null;
};

/**
 * Saves (or replaces) the link of an app. The project is looked up with the chosen credential first: a project the token cannot see is not saved, and what the tracker
 * says (id, slug, name, organisation) is stored, not what was typed. An environment is kept only when the project lists it. A changed project or credential drops what the
 * old one gave (issues, release names, daily numbers) and starts a first sync. Audited as `error_tracker.link_set` (ids and names, never a token).
 */
export async function setAppTracker(
  ctx: TrackerServiceContext,
  input: SetLinkInput,
  actor: Actor,
): Promise<Outcome<{ link: LinkView }>> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  if (!supports(app.platform, 'errorTrackerApi'))
    return failure(422, 'not_supported', 'This app cannot use an error tracker.');
  const at = ctx.now();
  const opened = await trackerFor(
    ctx.db,
    ctx.masterKey,
    input.workspaceId,
    input.credentialId,
    ctx.net,
    {
      actor,
      purpose: TRACKER_LINK_PURPOSE,
      now: at,
    },
  );
  if (!opened.ok) return opened;
  let probeVersion: string | null = null;
  let caps: TrackerCapabilities;
  let project: Awaited<ReturnType<typeof opened.adapter.listProjects>>[number] | undefined;
  let environment: string | null = null;
  try {
    const probe = await opened.adapter.probe();
    caps = probe.capabilities;
    probeVersion = probe.version;
    const projects = await opened.adapter.listProjects();
    project = projects.find(
      (p) => p.id === input.projectId && (p.organization ?? null) === (input.organization ?? null),
    );
    if (project && input.environment) {
      const known = await opened.adapter.listEnvironments({
        organization: project.organization,
        projectId: project.id,
        projectSlug: project.slug,
      });
      if (known.indexOf(input.environment) === -1) {
        return failure(
          422,
          'tracker_environment',
          'That environment is not one of the project’s.',
          coded('tracker.environmentUnknown'),
        );
      }
      environment = input.environment;
    }
  } catch (error) {
    return trackerFailure(error);
  }
  if (!project) {
    return failure(
      422,
      'tracker_not_found',
      'The tracker has no such project, or the token cannot see it.',
      coded('tracker.notFound'),
    );
  }
  const found = project;
  await ctx.db.transaction(async (tx) => {
    const before = await store.getLink(tx, input.workspaceId, app.id);
    const changed =
      before !== null &&
      (before.credentialId !== input.credentialId ||
        before.projectId !== found.id ||
        before.environment !== environment);
    if (changed) await store.clearTrackerData(tx, input.workspaceId, app.id);
    await store.saveLink(tx, {
      workspaceId: input.workspaceId,
      appId: app.id,
      credentialId: input.credentialId,
      backend: opened.backend,
      organization: found.organization,
      projectId: found.id,
      projectSlug: found.slug,
      projectName: found.name,
      environment,
      capabilities: caps,
      trackerVersion: probeVersion,
      seriesKind: crashKindOf(caps),
      actorId: actor.id,
      at,
    });
    if (changed) {
      // The new project starts from nothing: the series window is read again from the backfill.
      await tx.execute(
        'UPDATE app_tracker_links SET last_series_day = NULL, last_success_at = NULL, last_error = NULL, consecutive_failures = 0 WHERE app_id = ? AND workspace_id = ?',
        [app.id, input.workspaceId],
      );
    }
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actor,
      action: 'error_tracker.link_set',
      target: { type: 'app', id: app.id },
      detail: {
        appId: app.id,
        credentialId: input.credentialId,
        backend: opened.backend,
        projectId: found.id,
        projectSlug: found.slug,
        environment,
        replaced: before !== null,
      },
      at,
    });
  });
  // The first read of the project is a job (the events of a first read can be many); the screen shows it in the activity panel.
  await enqueue(
    ctx.db,
    TRACKER_SYNC_QUEUE,
    { workspaceId: input.workspaceId, appId: app.id, requestedBy: actor.id },
    { now: at },
  );
  const link = await store.getLink(ctx.db, input.workspaceId, app.id);
  if (!link) return failure(404, 'not_found');
  return { ok: true, link: linkView(link) };
}

/** Removes the link and what it gave (issues, release names, daily numbers, the name on release links). Nothing in the tracker is changed. False when the app had none. */
export async function removeAppTracker(
  ctx: Pick<TrackerServiceContext, 'db' | 'now'>,
  input: { workspaceId: string; appId: string },
  actor: Actor,
): Promise<boolean> {
  return ctx.db.transaction(async (tx) => {
    const before = await store.getLink(tx, input.workspaceId, input.appId);
    if (!before) return false;
    await store.deleteLink(tx, input.workspaceId, input.appId);
    await recordAudit(tx, {
      workspaceId: input.workspaceId,
      actor,
      action: 'error_tracker.link_remove',
      target: { type: 'app', id: input.appId },
      detail: { appId: input.appId, backend: before.backend, projectId: before.projectId },
      at: ctx.now(),
    });
    return true;
  });
}

export type StatusView = {
  app: { id: string; name: string; platform: string };
  link: LinkView | null;
  /** Counts of what is stored, and the days the daily numbers cover. Null with no link. */
  stored: {
    issues: number;
    bigIssues: number;
    releases: number;
    linkedReleases: number;
    seriesFirstDay: string | null;
    seriesLastDay: string | null;
    /** The events per day kept for issues: how many issues, how many days, and the span. */
    dailyCounts: { issues: number; days: number; firstDay: string | null; lastDay: string | null };
  } | null;
  /** Today (UTC): the tracker's newest day is today and partial until the next sync; the stores' numbers are two to five days late. */
  today: string;
};

export async function getAppTrackerStatus(
  ctx: Pick<TrackerServiceContext, 'db' | 'now'>,
  input: { workspaceId: string; appId: string },
): Promise<Outcome<{ view: StatusView }>> {
  const app = await getApp(ctx.db, input.workspaceId, input.appId);
  if (!app) return failure(404, 'not_found');
  const today = dateToDay(ctx.now());
  const link = await store.getLink(ctx.db, input.workspaceId, app.id);
  const head = { id: app.id, name: app.name, platform: app.platform };
  if (!link) return { ok: true, view: { app: head, link: null, stored: null, today } };
  const issues = await store.listIssues(ctx.db, input.workspaceId, app.id, {
    sort: 'volume',
    limit: 200,
  });
  const releases = await store.listReleases(ctx.db, input.workspaceId, app.id);
  const days = await readTrackerDays(ctx.db, {
    workspaceId: input.workspaceId,
    appId: app.id,
    platform: app.platform,
    from: '2000-01-01',
    to: today,
  });
  let first: string | null = null;
  let last: string | null = null;
  for (const m of days.totals.values())
    for (const day of m.keys()) {
      if (first === null || day < first) first = day;
      if (last === null || day > last) last = day;
    }
  return {
    ok: true,
    view: {
      app: head,
      link: linkView(link),
      stored: {
        issues: issues.length,
        bigIssues: issues.filter((i) => isBigIssue({ events: i.events, users: i.users })).length,
        releases: releases.length,
        linkedReleases: releases.filter((r) => r.storeVersion !== null).length,
        seriesFirstDay: first,
        seriesLastDay: last,
        dailyCounts: await store.countStats(ctx.db, input.workspaceId, app.id),
      },
      today,
    },
  };
}

export type { Failure };
export { TRACKER_CAPABILITIES };
