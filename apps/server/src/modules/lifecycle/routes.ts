import { type Action, can, isLifecycleMetricId, type LifecycleMetricId } from '@kiln/core';
import type { Database } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import type { AppEnv } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import { createTestLimiter, type TestLimiter } from '../../services/credential-tests.ts';
import type { RepoContext } from '../../services/repositories.ts';
import type { TrackerNet } from '../error-tracker/net.ts';
import { buildLifecycle, IMPACT_DAYS } from './service.ts';
import { MAX_SUSPECTS, readSuspects, SUSPECT_DAYS } from './suspects.ts';

/**
 * The Lifecycle read of an app (docs/api/lifecycle.md, docs/adr/0072-lifecycle.md). Everything is read from what is stored; nothing here
 * contacts a store and nothing writes. Reading needs `analytics.read` (every role), like the timeline. Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');

export function lifecycleRoutes(ctx: {
  db: Database;
  now: () => number;
  masterKey: Buffer;
  repo: RepoContext;
  net?: TrackerNet | undefined;
  limiter?: TestLimiter | undefined;
}) {
  const { db } = ctx;
  // The suspects read may ask the tracker (up to ten latest events) and the repository: a workspace gets a handful a minute.
  const limiter = ctx.limiter ?? createTestLimiter({ limit: 30, now: ctx.now });
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };

  routes.get('/:workspaceId/apps/:appId/lifecycle', needs('analytics.read'), async (c) => {
    const days = c.req.query('days');
    if (
      days !== undefined &&
      days !== '' &&
      (IMPACT_DAYS as readonly number[]).indexOf(Number(days)) === -1
    )
      return c.json(
        { error: 'invalid_request', issues: [{ path: 'days', message: 'Use 7, 14 or 28.' }] },
        400,
      );
    const asked = (c.req.query('impact') ?? '').split(',').filter((v) => v !== '');
    const unknown = asked.find((v) => !isLifecycleMetricId(v));
    if (unknown !== undefined)
      return c.json(
        {
          error: 'invalid_request',
          issues: [
            {
              path: 'impact',
              message:
                'Use a comma list of impressions, visits, tap_rate, installs, conversion, redownloads, sessions, uninstalls, crash, rating, tracker_crash_free, tracker_crash_events.',
            },
          ],
        },
        400,
      );
    const done = await buildLifecycle(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      query: {
        from: c.req.query('from') || undefined,
        to: c.req.query('to') || undefined,
        days: days ? Number(days) : undefined,
        impact: asked.length > 0 ? (asked as LifecycleMetricId[]) : undefined,
      },
    });
    return done.ok ? c.json(done.view) : c.json(done.body, done.status);
  });

  routes.get('/:workspaceId/apps/:appId/lifecycle/suspects', needs('analytics.read'), async (c) => {
    const bad = (path: string, message: string) =>
      c.json({ error: 'invalid_request', issues: [{ path, message }] }, 400);
    const vital = c.req.query('vital') ?? '';
    if (!isLifecycleMetricId(vital))
      return bad(
        'vital',
        'Use one of impressions, visits, tap_rate, installs, conversion, redownloads, sessions, uninstalls, crash, rating, tracker_crash_free, tracker_crash_events.',
      );
    const days = c.req.query('days');
    if (
      days !== undefined &&
      days !== '' &&
      (SUSPECT_DAYS as readonly number[]).indexOf(Number(days)) === -1
    )
      return bad('days', 'Use 7, 14 or 28.');
    const rawLimit = c.req.query('limit');
    const limit = rawLimit === undefined || rawLimit === '' ? undefined : Number(rawLimit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_SUSPECTS))
      return bad('limit', `Use a whole number from 1 to ${MAX_SUSPECTS}.`);
    const day = c.req.query('day') || undefined;
    const from = c.req.query('from') || undefined;
    const to = c.req.query('to') || undefined;
    if ((day !== undefined) === (from !== undefined || to !== undefined))
      return bad(
        'day',
        'Give the day the move starts (day), or a window (from and to), not both and not neither.',
      );
    const wait = limiter.take(ws(c));
    if (wait > 0)
      return c.json({ error: 'rate_limited', retryAfterSeconds: wait }, 429, {
        'Retry-After': String(wait),
      });
    const done = await readSuspects(
      { ...ctx },
      {
        workspaceId: ws(c),
        appId: param(c, 'appId'),
        vital,
        day,
        from,
        to,
        days: days ? Number(days) : undefined,
        version: c.req.query('version') || undefined,
        limit,
        actor: { type: 'user', id: c.get('user').id },
      },
    );
    return done.ok ? c.json(done.view) : c.json(done.body, done.status, done.headers);
  });

  return routes;
}
