import { type Action, can, isStoreVersion } from '@kiln/core';
import type { Database } from '@kiln/db';
import { type Context, Hono, type Next } from 'hono';
import { z } from 'zod';
import { type AppEnv, parseBody } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import type { Failure, RepoContext } from '../../services/repositories.ts';
import {
  confirmReleaseLink,
  listReleaseLinks,
  MAX_COMMITS,
  readReleaseCommits,
  removeReleaseLink,
  setReleaseLink,
} from './service.ts';

/**
 * Release identity and git (docs/api/release-links.md, docs/adr/0073-release-identity.md). Reading a release's links and commits needs `apps.read`;
 * confirming, fixing or removing a link needs `apps.write` (the right of the other app settings). The tags and commits come from the repository the app
 * is linked to (a local clone first, GitHub as the fall back); nothing here writes to a store or to git. Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');
const actor = (c: Context<AppEnv>) => ({ type: 'user' as const, id: c.get('user').id });
const respond = (c: Context<AppEnv>, f: Failure) => c.json(f.body, f.status);

const setBody = z
  .object({
    gitTag: z.string().max(120).nullable().optional(),
    buildNumber: z.string().max(40).nullable().optional(),
  })
  .strict();

export function releaseLinksRoutes(ctx: { db: Database; now: () => number; repo: RepoContext }) {
  const { db } = ctx;
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };
  const base = '/:workspaceId/apps/:appId';
  const badVersion = (c: Context<AppEnv>) =>
    c.json(
      {
        error: 'invalid_request',
        issues: [
          {
            path: 'version',
            message: 'A store version: letters, digits and . _ + -, up to 40 characters.',
          },
        ],
      },
      400,
    );

  routes.get(`${base}/release-links`, needs('apps.read'), async (c) => {
    const done = await listReleaseLinks(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      actor: actor(c),
    });
    return done.ok ? c.json(done.view) : respond(c, done);
  });

  routes.post(`${base}/release-links/:version/confirm`, needs('apps.write'), async (c) => {
    const version = param(c, 'version');
    if (!isStoreVersion(version)) return badVersion(c);
    const done = await confirmReleaseLink(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      version,
      actor: actor(c),
    });
    return done.ok ? c.json({ link: done.link }) : respond(c, done);
  });

  routes.put(`${base}/release-links/:version`, needs('apps.write'), async (c) => {
    const version = param(c, 'version');
    if (!isStoreVersion(version)) return badVersion(c);
    const body = await parseBody(c, setBody);
    if (!body.ok) return body.response;
    const done = await setReleaseLink(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      version,
      body: body.data,
      actor: actor(c),
    });
    return done.ok ? c.json({ link: done.link }) : respond(c, done);
  });

  routes.delete(`${base}/release-links/:version`, needs('apps.write'), async (c) => {
    const version = param(c, 'version');
    if (!isStoreVersion(version)) return badVersion(c);
    const done = await removeReleaseLink(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      version,
      actor: actor(c),
    });
    return done.ok ? c.json({ ok: true }) : respond(c, done);
  });

  routes.get(`${base}/releases/:version/commits`, needs('apps.read'), async (c) => {
    const version = param(c, 'version');
    if (!isStoreVersion(version)) return badVersion(c);
    const raw = c.req.query('limit');
    const limit = raw === undefined || raw === '' ? MAX_COMMITS : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_COMMITS)
      return c.json(
        {
          error: 'invalid_request',
          issues: [{ path: 'limit', message: `Use a whole number from 1 to ${MAX_COMMITS}.` }],
        },
        400,
      );
    const done = await readReleaseCommits(ctx, {
      workspaceId: ws(c),
      appId: param(c, 'appId'),
      version,
      limit,
      actor: actor(c),
    });
    return done.ok ? c.json(done.view) : respond(c, done);
  });

  return routes;
}
