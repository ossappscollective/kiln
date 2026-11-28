import { type Action, can, isLifecycleMetricId, type LifecycleMetricId } from '@kiln/core';
import type { Database } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import type { AppEnv } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import { buildLifecycle, IMPACT_DAYS } from './service.ts';

/**
 * The Lifecycle read of an app (docs/api/lifecycle.md, docs/adr/0072-lifecycle.md). Everything is read from what is stored; nothing here
 * contacts a store and nothing writes. Reading needs `analytics.read` (every role), like the timeline. Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');

export function lifecycleRoutes(ctx: { db: Database; now: () => number }) {
  const { db } = ctx;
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
                'Use a comma list of visits, installs, uninstalls, crash, rating, tracker_crash_free, tracker_crash_events.',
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

  return routes;
}
