import { type Action, can } from '@kiln/core';
import type { Sql } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import type { AppEnv } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import { activityFor } from './service.ts';

/**
 * The background activity of a workspace (docs/api/activity.md, docs/adr/0070-job-progress.md). Read only. Mounted under /api/workspaces.
 */

export type ActivityRoutesContext = { db: Sql; now: () => number };

const ws = (c: Context<AppEnv>) => c.req.param('workspaceId') ?? '';

export function activityRoutes(ctx: ActivityRoutesContext) {
  const { db } = ctx;
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };

  routes.get('/:workspaceId/activity', needs('apps.read'), async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(
      await activityFor(db, {
        workspaceId: ws(c),
        now: ctx.now(),
        appIds: c.get('token')?.appIds ?? null,
      }),
    );
  });

  return routes;
}
