import { type Action, can } from '@kiln/core';
import type { Database } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import { z } from 'zod';
import { type AppEnv, parseBody } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import { recordAudit } from '../../services/audit.ts';
import type { Failure, RepoContext } from '../../services/repositories.ts';
import type { StagedContext } from '../publish/staged-changes.ts';
import { prepareRevert, revertPreview } from './revert.ts';
import { dismissWatch, getWatch, listWatches, type WatchFilter } from './service.ts';
import { loadWatches } from './store.ts';

/**
 * Watches (docs/api/watches.md, docs/adr/0077-watches.md). Reading needs `analytics.read` (every role); dismissing needs `aso.write` (the right of the other
 * dismissals); preparing a revert needs `changesets.write`, like staging a text. A token limited to some apps sees only their watches. Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');
const actor = (c: Context<AppEnv>) => ({ type: 'user' as const, id: c.get('user').id });
const respond = (c: Context<AppEnv>, f: Failure) => {
  for (const [name, value] of Object.entries(f.headers ?? {})) c.header(name, value);
  return c.json(f.body, f.status);
};
const updateBody = z.object({ dismissed: z.boolean() }).strict();

export function watchRoutes(ctx: { db: Database; now: () => number; repo: RepoContext }) {
  const { db } = ctx;
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };
  const scope = (c: Context<AppEnv>) => c.get('token')?.appIds ?? null;

  routes.get('/:workspaceId/watches', needs('analytics.read'), async (c) => {
    const status = c.req.query('status');
    if (
      status !== undefined &&
      status !== '' &&
      status !== 'open' &&
      status !== 'finished' &&
      status !== 'all'
    )
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'status', message: 'Use open, finished or all.' }],
        },
        400,
      );
    const rawLimit = c.req.query('limit');
    const limit = rawLimit === undefined || rawLimit === '' ? undefined : Number(rawLimit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'limit', message: 'Use a whole number from 1 to 100.' }],
        },
        400,
      );
    c.header('Cache-Control', 'no-store');
    return c.json(
      await listWatches(ctx, {
        workspaceId: ws(c),
        appId: c.req.query('appId') || undefined,
        appIds: scope(c),
        filter: (status || 'all') as WatchFilter,
        limit,
      }),
    );
  });

  routes.get('/:workspaceId/watches/:watchId', needs('analytics.read'), async (c) => {
    const done = await getWatch(ctx, {
      workspaceId: ws(c),
      id: param(c, 'watchId'),
      appIds: scope(c),
    });
    if (!done.ok) return respond(c, done);
    const [loaded] = await loadWatches(db, ws(c), { id: done.watch.id });
    const revert = loaded ? await revertPreview(db, loaded) : { available: false, items: [] };
    c.header('Cache-Control', 'no-store');
    return c.json({ watch: done.watch, revert });
  });

  routes.patch('/:workspaceId/watches/:watchId', needs('aso.write'), async (c) => {
    const body = await parseBody(c, updateBody);
    if (!body.ok) return body.response;
    const done = await dismissWatch(ctx, {
      workspaceId: ws(c),
      id: param(c, 'watchId'),
      dismissed: body.data.dismissed,
      by: c.get('user').id,
      appIds: scope(c),
    });
    if (!done.ok) return respond(c, done);
    if (done.changed)
      await recordAudit(db, {
        workspaceId: ws(c),
        actor: actor(c),
        action: body.data.dismissed ? 'watch.dismissed' : 'watch.restored',
        target: { type: 'app', id: done.watch.appId },
        detail: { watchId: done.watch.id },
        at: ctx.now(),
      });
    return c.json({ watch: done.watch, changed: done.changed });
  });

  routes.post('/:workspaceId/watches/:watchId/revert', needs('changesets.write'), async (c) => {
    const staged: StagedContext = { db, now: ctx.now, assets: { repo: ctx.repo } };
    const done = await prepareRevert(staged, {
      workspaceId: ws(c),
      id: param(c, 'watchId'),
      actor: actor(c),
      appIds: scope(c),
    });
    return done.ok ? c.json({ staged: done.staged, failed: done.failed }) : respond(c, done);
  });

  return routes;
}
