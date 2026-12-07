import { type Action, can, isStoreVersion } from '@kiln/core';
import type { Database } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import { z } from 'zod';
import { type AppEnv, parseBody } from '../../http.ts';
import { coded } from '../../i18n/problem.ts';
import { enqueue } from '../../jobs.ts';
import { memberRole } from '../../services/accounts.ts';
import { getApp } from '../../services/apps.ts';
import { createTestLimiter, type TestLimiter } from '../../services/credential-tests.ts';
import type { Failure } from '../../services/repositories.ts';
import type { TrackerNet } from './net.ts';
import {
  getAppTrackerSeries,
  ISSUE_LIMIT,
  ISSUE_SORTS,
  listAppTrackerIssues,
  SERIES_MAX_DAYS,
} from './read.ts';
import {
  getAppTrackerStatus,
  listTrackerEnvironments,
  probeTracker,
  removeAppTracker,
  setAppTracker,
} from './service.ts';
import { getLink } from './store.ts';
import { TRACKER_SYNC_QUEUE } from './sync.ts';

/**
 * The routes of the error tracker (docs/api/error-tracker.md, docs/adr/0075-error-tracker.md). Reading the status of an app needs `apps.read`; the issues and the series
 * need `analytics.read`; probing a credential, picking the project and removing the link need `apps.write` (the right of the other app settings); a sync needs
 * `apps.sync`. A probe and a pick READ the tracker with the credential (audited as `credential.use`); nothing in the tracker is ever changed. Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');
const actor = (c: Context<AppEnv>) => ({ type: 'user' as const, id: c.get('user').id });
const respond = (c: Context<AppEnv>, f: Failure) => {
  for (const [name, value] of Object.entries(f.headers ?? {})) c.header(name, value);
  return c.json(f.body, f.status);
};

const slug = z.string().min(1).max(100);
/** The optional body of a sync: read the events per day of the issues over the whole available range again, settled days included. */
export const syncBody = z.strictObject({
  refreshDailyCounts: z
    .boolean()
    .optional()
    .describe(
      'Read the events per day of the issues over the whole available range again, settled days included.',
    ),
});
export const probeBody = z.strictObject({ credentialId: z.string().min(1).max(100) });
export const environmentsBody = z.strictObject({
  credentialId: z.string().min(1).max(100),
  organization: slug.nullable().optional(),
  projectId: slug,
  projectSlug: slug,
});
export const setBody = z.strictObject({
  credentialId: z.string().min(1).max(100),
  organization: slug.nullable().optional(),
  projectId: slug,
  environment: z.string().min(1).max(100).nullable().optional(),
});

export type ErrorTrackerRoutesContext = {
  db: Database;
  masterKey: Buffer;
  now: () => number;
  net: TrackerNet | undefined;
  limiter?: TestLimiter | undefined;
};

export function errorTrackerRoutes(ctx: ErrorTrackerRoutesContext) {
  const { db } = ctx;
  const limiter = ctx.limiter ?? createTestLimiter({ limit: 20, now: ctx.now });
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };
  const tooMany = (c: Context<AppEnv>, wait: number) =>
    respond(c, {
      ok: false,
      status: 429,
      body: {
        error: 'rate_limited',
        message: `Too many tracker checks. Try again in ${wait} seconds.`,
        ...coded('rate.tracker', { count: wait }),
        retryAfterSeconds: wait,
      },
      headers: { 'Retry-After': String(wait) },
    });
  const base = '/:workspaceId/apps/:appId/error-tracker';
  const service = () => ({ db, masterKey: ctx.masterKey, now: ctx.now, net: ctx.net });

  routes.post('/:workspaceId/error-tracker/probe', needs('apps.write'), async (c) => {
    const body = await parseBody(c, probeBody);
    if (!body.ok) return body.response;
    const wait = limiter.take(ws(c));
    if (wait > 0) return tooMany(c, wait);
    const done = await probeTracker(service(), {
      workspaceId: ws(c),
      credentialId: body.data.credentialId,
      actor: actor(c),
    });
    return done.ok ? c.json({ probe: done.probe }) : respond(c, done);
  });

  routes.post('/:workspaceId/error-tracker/environments', needs('apps.write'), async (c) => {
    const body = await parseBody(c, environmentsBody);
    if (!body.ok) return body.response;
    const wait = limiter.take(ws(c));
    if (wait > 0) return tooMany(c, wait);
    const done = await listTrackerEnvironments(service(), {
      workspaceId: ws(c),
      credentialId: body.data.credentialId,
      organization: body.data.organization ?? null,
      projectId: body.data.projectId,
      projectSlug: body.data.projectSlug,
      actor: actor(c),
    });
    return done.ok ? c.json({ environments: done.environments }) : respond(c, done);
  });

  routes.get(base, needs('apps.read'), async (c) => {
    const done = await getAppTrackerStatus(service(), {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
    });
    return done.ok ? c.json(done.view) : respond(c, done);
  });

  routes.put(base, needs('apps.write'), async (c) => {
    const body = await parseBody(c, setBody);
    if (!body.ok) return body.response;
    if (!(await getApp(db, ws(c), param(c, 'appId')))) return c.json({ error: 'not_found' }, 404);
    const wait = limiter.take(ws(c));
    if (wait > 0) return tooMany(c, wait);
    const done = await setAppTracker(
      service(),
      {
        workspaceId: ws(c),
        appId: param(c, 'appId'),
        credentialId: body.data.credentialId,
        organization: body.data.organization ?? null,
        projectId: body.data.projectId,
        environment: body.data.environment ?? null,
      },
      actor(c),
    );
    return done.ok ? c.json({ link: done.link }) : respond(c, done);
  });

  routes.delete(base, needs('apps.write'), async (c) => {
    if (!(await getApp(db, ws(c), param(c, 'appId')))) return c.json({ error: 'not_found' }, 404);
    const removed = await removeAppTracker(
      { db, now: ctx.now },
      { workspaceId: ws(c), appId: param(c, 'appId') },
      actor(c),
    );
    return removed ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  routes.post(`${base}/sync`, needs('apps.sync'), async (c) => {
    if (!(await getApp(db, ws(c), param(c, 'appId')))) return c.json({ error: 'not_found' }, 404);
    if (!(await getLink(db, ws(c), param(c, 'appId'))))
      return c.json(
        {
          error: 'not_linked',
          message: 'This app is not connected to an error tracker.',
          ...coded('tracker.notLinked'),
        },
        404,
      );
    const wait = limiter.take(ws(c));
    if (wait > 0) return tooMany(c, wait);
    // The body is optional: `{ refreshDailyCounts: true }` reads the events per day over the whole range again.
    const asked = syncBody.safeParse(await c.req.json().catch(() => ({})));
    if (!asked.success) return c.json({ error: 'invalid_request' }, 422);
    // A sync can read many pages: it is a job, and the activity panel shows its steps.
    await enqueue(
      db,
      TRACKER_SYNC_QUEUE,
      {
        workspaceId: ws(c),
        appId: param(c, 'appId'),
        requestedBy: c.get('user').id,
        ...(asked.data.refreshDailyCounts === true ? { refreshDailyCounts: true } : {}),
      },
      { now: ctx.now() },
    );
    return c.json({ queued: true }, 202);
  });

  routes.get(`${base}/issues`, needs('analytics.read'), async (c) => {
    const sort = c.req.query('sort') ?? 'volume';
    if ((ISSUE_SORTS as readonly string[]).indexOf(sort) === -1)
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'sort', message: 'Use volume, new or recent.' }],
        },
        400,
      );
    const raw = c.req.query('limit');
    const limit = raw === undefined || raw === '' ? 25 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > ISSUE_LIMIT)
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'limit', message: `Use a whole number from 1 to ${ISSUE_LIMIT}.` }],
        },
        400,
      );
    const release = c.req.query('newInRelease');
    if (
      release !== undefined &&
      release !== '' &&
      (release.length > 200 || (!isStoreVersion(release) && !/^[\x21-\x7e]{1,200}$/.test(release)))
    )
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'newInRelease', message: 'A store version or a tracker release name.' }],
        },
        400,
      );
    const done = await listAppTrackerIssues(
      { db, now: ctx.now },
      {
        workspaceId: ws(c),
        appId: param(c, 'appId'),
        sort: sort as (typeof ISSUE_SORTS)[number],
        newInRelease: release || undefined,
        limit,
      },
    );
    return done.ok ? c.json(done.view) : respond(c, done);
  });

  routes.get(`${base}/series`, needs('analytics.read'), async (c) => {
    const date = /^\d{4}-\d{2}-\d{2}$/;
    const from = c.req.query('from') || undefined;
    const to = c.req.query('to') || undefined;
    for (const [name, v] of [
      ['from', from],
      ['to', to],
    ] as const)
      if (v !== undefined && !date.test(v))
        return c.json(
          {
            error: 'invalid_request',
            issues: [{ path: name, message: `Use YYYY-MM-DD, at most ${SERIES_MAX_DAYS} days.` }],
          },
          400,
        );
    const done = await getAppTrackerSeries(
      { db, now: ctx.now },
      { workspaceId: ws(c), appId: param(c, 'appId'), from, to },
    );
    return done.ok ? c.json(done.view) : respond(c, done);
  });

  return routes;
}
