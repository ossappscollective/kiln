import { type Action, can, isIsoDate, isPolled } from '@kiln/core';
import { type Context, Hono, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { type AppEnv, parseBody } from '../../http.ts';
import { memberRole } from '../../services/accounts.ts';
import { recordAudit } from '../../services/audit.ts';
import type { Failure } from '../../services/repositories.ts';
import {
  addMarks,
  addPoints,
  createSource,
  editMark,
  getAppSource,
  importCsv,
  importPointsCsv,
  listAppSources,
  listSourceMarks,
  listSourcePoints,
  patchSource,
  removePoint,
  removeSource,
  setPoint,
  testSource,
} from './service.ts';
import { type CustomSourcesContext, queueSourceSync } from './sync.ts';

/**
 * Custom sources (docs/api/custom-sources.md, docs/adr/0078-custom-sources.md, docs/adr/0083-custom-series.md). Reading needs `analytics.read` (every role); making,
 * changing and removing a source and its marks or points needs `sources.write`; pushing marks or points needs only `marks.ingest`. A token limited to some apps reaches only their sources (the path's app
 * is checked by the token layer, the source is checked against the app here). Mounted under /api/workspaces.
 */
const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';
const ws = (c: Context<AppEnv>) => param(c, 'workspaceId');
const actor = (c: Context<AppEnv>) => ({ type: 'user' as const, id: c.get('user').id });
const respond = (c: Context<AppEnv>, f: Failure) => {
  for (const [name, value] of Object.entries(f.headers ?? {})) c.header(name, value);
  return c.json(f.body, f.status);
};

const markBody = z
  .object({
    title: z.string().min(1).max(2000),
    day: z.string().optional(),
    timestamp: z.union([z.number(), z.string()]).optional(),
    url: z.string().max(2000).nullable().optional(),
    kind: z.string().max(200).nullable().optional(),
    externalId: z.string().max(500).nullable().optional(),
  })
  .strict();
const pointValue = z.union([z.number().finite(), z.string().max(50)]);
const pointBody = z.object({ day: z.string().max(20), value: pointValue }).strict();
const sourceBody = z
  .object({
    name: z.string().min(1).max(200),
    type: z.enum(['git_path', 'ingest', 'feed', 'json_url']),
    shape: z.enum(['marks', 'series']).optional(),
    unit: z.string().max(200).nullable().optional(),
    config: z.record(z.unknown()).optional(),
    watch: z.boolean().optional(),
    colour: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']).nullable().optional(),
    lane: z.string().max(200).nullable().optional(),
    enabled: z.boolean().optional(),
    windowDays: z.number().int().min(0).max(30).optional(),
  })
  .strict();
const patchBody = sourceBody.omit({ type: true, shape: true }).partial().strict();
const testBody = z
  .object({ type: z.enum(['git_path', 'feed', 'json_url']), config: z.record(z.unknown()) })
  .strict();
const markPatch = markBody.partial().extend({ deleted: z.boolean().optional() }).strict();
const importBody = z.object({ csv: z.string().min(1), dryRun: z.boolean().optional() }).strict();
const ingestBody = z.union([
  markBody,
  z.object({ marks: z.array(markBody).min(1).max(100) }).strict(),
]);
const pointsBody = z.union([
  pointBody,
  z.object({ points: z.array(pointBody).min(1).max(100) }).strict(),
]);
const pointPut = z.object({ value: pointValue }).strict();

const tooLarge = (c: Context) =>
  c.json({ error: 'payload_too_large', message: 'The request body is too large.' }, 413);

export function customSourceRoutes(ctx: CustomSourcesContext) {
  const { db } = ctx;
  const routes = new Hono<AppEnv>();
  const needs = (action: Action) => async (c: Context<AppEnv>, next: Next) => {
    const role = await memberRole(db, ws(c), c.get('user').id);
    if (!role) return c.json({ error: 'not_found' }, 404);
    if (!can(role, action)) return c.json({ error: 'forbidden' }, 403);
    c.set('role', role);
    return next();
  };
  const base = '/:workspaceId/apps/:appId/custom-sources';
  const ids = (c: Context<AppEnv>) => ({
    workspaceId: ws(c),
    appId: param(c, 'appId'),
    sourceId: param(c, 'sourceId'),
  });
  const audit = (
    c: Context<AppEnv>,
    action: string,
    appId: string,
    detail: Record<string, unknown>,
  ) =>
    recordAudit(db, {
      workspaceId: ws(c),
      actor: actor(c),
      action,
      target: { type: 'app', id: appId },
      detail,
      at: ctx.now(),
    });

  routes.get(base, needs('analytics.read'), async (c) => {
    const done = await listAppSources(ctx, { workspaceId: ws(c), appId: param(c, 'appId') });
    if (!done.ok) return respond(c, done);
    c.header('Cache-Control', 'no-store');
    return c.json({ sources: done.sources });
  });

  routes.post(
    base,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, sourceBody);
      if (!body.ok) return body.response;
      const appId = param(c, 'appId');
      const done = await createSource(ctx, {
        workspaceId: ws(c),
        appId,
        by: c.get('user').id,
        data: body.data,
      });
      if (!done.ok) return respond(c, done);
      await audit(c, 'custom_source.created', appId, {
        sourceId: done.row.id,
        type: done.row.type,
      });
      // A polled source is read once now, the whole history bounded by the caps; the queue does it, the answer does not wait.
      if (isPolled(done.row.type) && done.row.enabled)
        await queueSourceSync(db, done.row, { now: ctx.now(), requestedBy: c.get('user').id });
      return c.json({ source: done.source }, 201);
    },
  );

  // A dry run is registered before `/:sourceId`, which would take `test` for an id.
  routes.post(
    `${base}/test`,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, testBody);
      if (!body.ok) return body.response;
      const done = await testSource(ctx, {
        workspaceId: ws(c),
        appId: param(c, 'appId'),
        type: body.data.type,
        config: body.data.config,
      });
      if ('ok' in done && done.ok === false) return respond(c, done);
      c.header('Cache-Control', 'no-store');
      const { ok: _ok, ...answer } = done as Exclude<typeof done, Failure>;
      return c.json(answer);
    },
  );

  routes.get(`${base}/:sourceId`, needs('analytics.read'), async (c) => {
    const done = await getAppSource(ctx, ids(c));
    if (!done.ok) return respond(c, done);
    c.header('Cache-Control', 'no-store');
    return c.json({ source: done.source });
  });

  routes.patch(
    `${base}/:sourceId`,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, patchBody);
      if (!body.ok) return body.response;
      const done = await patchSource(ctx, { ...ids(c), data: body.data });
      if (!done.ok) return respond(c, done);
      if (done.changed.length > 0)
        await audit(c, 'custom_source.updated', done.row.appId, {
          sourceId: done.row.id,
          fields: done.changed,
        });
      // A new address or folders start from the beginning.
      if (done.changed.includes('config') && isPolled(done.row.type) && done.row.enabled)
        await queueSourceSync(db, done.row, { now: ctx.now(), requestedBy: c.get('user').id });
      return c.json({ source: done.source, changed: done.changed });
    },
  );

  routes.delete(`${base}/:sourceId`, needs('sources.write'), async (c) => {
    const done = await removeSource(ctx, {
      ...ids(c),
      deleteMarks: c.req.query('deleteMarks') === 'true',
    });
    if (!done.ok) return respond(c, done);
    await audit(c, 'custom_source.deleted', param(c, 'appId'), {
      sourceId: param(c, 'sourceId'),
      marks: done.deletedMarks,
      points: done.deletedPoints,
    });
    return c.json({
      deleted: true,
      deletedMarks: done.deletedMarks,
      deletedPoints: done.deletedPoints,
    });
  });

  routes.post(`${base}/:sourceId/refresh`, needs('sources.write'), async (c) => {
    const found = await getAppSource(ctx, ids(c));
    if (!found.ok) return respond(c, found);
    if (!isPolled(found.row.type))
      return c.json(
        { error: 'not_polled', message: 'A source that is pushed in is never read.' },
        409,
      );
    if (!found.row.enabled) return c.json({ error: 'source_disabled' }, 409);
    await queueSourceSync(db, found.row, {
      now: ctx.now(),
      force: true,
      requestedBy: c.get('user').id,
    });
    await audit(c, 'custom_source.refreshed', found.row.appId, { sourceId: found.row.id });
    return c.json({ queued: true }, 202);
  });

  routes.get(`${base}/:sourceId/marks`, needs('analytics.read'), async (c) => {
    const q = (name: string) => c.req.query(name) || undefined;
    for (const name of ['from', 'to', 'day'] as const) {
      const v = q(name);
      if (v !== undefined && !isIsoDate(v))
        return c.json(
          { error: 'invalid_request', issues: [{ path: name, message: 'Use YYYY-MM-DD.' }] },
          400,
        );
    }
    const limit = q('limit') === undefined ? undefined : Number(q('limit'));
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500))
      return c.json(
        { error: 'invalid_request', issues: [{ path: 'limit', message: 'Use 1 to 500.' }] },
        400,
      );
    const offset = q('offset') === undefined ? undefined : Number(q('offset'));
    if (offset !== undefined && (!Number.isInteger(offset) || offset < 0))
      return c.json(
        { error: 'invalid_request', issues: [{ path: 'offset', message: 'Use 0 or more.' }] },
        400,
      );
    const done = await listSourceMarks(ctx, {
      ...ids(c),
      from: q('from'),
      to: q('to'),
      day: q('day'),
      includeDeleted: q('includeDeleted') === 'true',
      limit,
      offset,
    });
    if (!done.ok) return respond(c, done);
    c.header('Cache-Control', 'no-store');
    return c.json({ marks: done.marks, total: done.total, titlesRead: done.titlesRead });
  });

  routes.post(
    `${base}/:sourceId/marks`,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, markBody);
      if (!body.ok) return body.response;
      const done = await addMarks(ctx, { ...ids(c), marks: [body.data], via: 'manual' });
      if (!done.ok) return respond(c, done);
      const first = done.results[0] as { id: string; duplicate: boolean };
      if (!first.duplicate)
        await audit(c, 'custom_mark.added', param(c, 'appId'), {
          sourceId: param(c, 'sourceId'),
          markId: first.id,
        });
      return c.json(first, 201);
    },
  );

  routes.post(
    `${base}/:sourceId/marks/import`,
    bodyLimit({ maxSize: 300 * 1024, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, importBody);
      if (!body.ok) return body.response;
      const done = await importCsv(ctx, {
        ...ids(c),
        csv: body.data.csv,
        dryRun: body.data.dryRun === true,
      });
      if (!done.ok) return respond(c, done);
      if (!done.dryRun && done.added > 0)
        await audit(c, 'custom_mark.imported', param(c, 'appId'), {
          sourceId: param(c, 'sourceId'),
          added: done.added,
          duplicates: done.duplicates,
          rejected: done.rejected.length,
        });
      const { ok: _ok, ...answer } = done;
      return c.json(answer);
    },
  );

  routes.patch(
    `${base}/:sourceId/marks/:markId`,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, markPatch);
      if (!body.ok) return body.response;
      const done = await editMark(ctx, {
        ...ids(c),
        markId: param(c, 'markId'),
        data: body.data,
      });
      if (!done.ok) return respond(c, done);
      for (const change of done.changed)
        await audit(
          c,
          change === 'deleted' ? 'custom_mark.deleted' : 'custom_mark.updated',
          param(c, 'appId'),
          { sourceId: param(c, 'sourceId'), markId: param(c, 'markId'), change },
        );
      return c.json({ mark: done.mark, changed: done.changed });
    },
  );

  routes.delete(`${base}/:sourceId/marks/:markId`, needs('sources.write'), async (c) => {
    const done = await editMark(ctx, {
      ...ids(c),
      markId: param(c, 'markId'),
      data: { deleted: true },
    });
    if (!done.ok) return respond(c, done);
    if (done.changed.includes('deleted'))
      await audit(c, 'custom_mark.deleted', param(c, 'appId'), {
        sourceId: param(c, 'sourceId'),
        markId: param(c, 'markId'),
      });
    return c.json({ mark: done.mark });
  });

  routes.post(
    `${base}/:sourceId/ingest`,
    bodyLimit({ maxSize: 64 * 1024, onError: tooLarge }),
    needs('marks.ingest'),
    async (c) => {
      const body = await parseBody(c, ingestBody);
      if (!body.ok) return body.response;
      const marks = 'marks' in body.data ? body.data.marks : [body.data];
      const done = await addMarks(ctx, { ...ids(c), marks, via: 'ingest' });
      if (!done.ok) return respond(c, done);
      if (done.added > 0)
        await audit(c, 'custom_mark.ingested', param(c, 'appId'), {
          sourceId: param(c, 'sourceId'),
          added: done.added,
          duplicates: done.duplicates,
        });
      return c.json({
        added: done.added,
        duplicates: done.duplicates,
        results: done.results.filter((r): r is { id: string; duplicate: boolean } => 'id' in r),
      });
    },
  );

  // ----- Points (a series) -------------------------------------------------------------------

  const badDay = (c: Context<AppEnv>, name: string) =>
    c.json({ error: 'invalid_request', issues: [{ path: name, message: 'Use YYYY-MM-DD.' }] }, 400);

  routes.get(`${base}/:sourceId/points`, needs('analytics.read'), async (c) => {
    const from = c.req.query('from') || undefined;
    const to = c.req.query('to') || undefined;
    if (from !== undefined && !isIsoDate(from)) return badDay(c, 'from');
    if (to !== undefined && !isIsoDate(to)) return badDay(c, 'to');
    const done = await listSourcePoints(ctx, { ...ids(c), from, to });
    if (!done.ok) return respond(c, done);
    c.header('Cache-Control', 'no-store');
    return c.json({ points: done.points, total: done.total, latest: done.latest });
  });

  routes.post(
    `${base}/:sourceId/points`,
    bodyLimit({ maxSize: 64 * 1024, onError: tooLarge }),
    needs('marks.ingest'),
    async (c) => {
      const body = await parseBody(c, pointsBody);
      if (!body.ok) return body.response;
      const points = 'points' in body.data ? body.data.points : [body.data];
      const done = await addPoints(ctx, { ...ids(c), points, via: 'ingest' });
      if (!done.ok) return respond(c, done);
      if (done.added + done.replaced > 0)
        await audit(c, 'custom_point.ingested', param(c, 'appId'), {
          sourceId: param(c, 'sourceId'),
          added: done.added,
          replaced: done.replaced,
        });
      return c.json({ added: done.added, replaced: done.replaced, results: done.results });
    },
  );

  // A CSV file is registered before `/points/:day` only for readability: the verbs differ (POST here, PUT and DELETE there).
  routes.post(
    `${base}/:sourceId/points/csv`,
    bodyLimit({ maxSize: 300 * 1024, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const body = await parseBody(c, importBody);
      if (!body.ok) return body.response;
      const done = await importPointsCsv(ctx, {
        ...ids(c),
        csv: body.data.csv,
        dryRun: body.data.dryRun === true,
      });
      if (!done.ok) return respond(c, done);
      if (!done.dryRun && done.added + done.replaced > 0)
        await audit(c, 'custom_point.imported', param(c, 'appId'), {
          sourceId: param(c, 'sourceId'),
          added: done.added,
          replaced: done.replaced,
          rejected: done.rejected.length,
        });
      const { ok: _ok, ...answer } = done;
      return c.json(answer);
    },
  );

  routes.put(
    `${base}/:sourceId/points/:day`,
    bodyLimit({ maxSize: 8192, onError: tooLarge }),
    needs('sources.write'),
    async (c) => {
      const day = param(c, 'day');
      if (!isIsoDate(day)) return badDay(c, 'day');
      const body = await parseBody(c, pointPut);
      if (!body.ok) return body.response;
      const done = await setPoint(ctx, { ...ids(c), day, value: body.data.value });
      if (!done.ok) return respond(c, done);
      await audit(c, 'custom_point.set', param(c, 'appId'), {
        sourceId: param(c, 'sourceId'),
        day,
        replaced: done.replaced,
      });
      return c.json({ point: done.point, replaced: done.replaced });
    },
  );

  routes.delete(`${base}/:sourceId/points/:day`, needs('sources.write'), async (c) => {
    const day = param(c, 'day');
    if (!isIsoDate(day)) return badDay(c, 'day');
    const done = await removePoint(ctx, { ...ids(c), day });
    if (!done.ok) return respond(c, done);
    await audit(c, 'custom_point.deleted', param(c, 'appId'), {
      sourceId: param(c, 'sourceId'),
      day,
    });
    return c.json({ deleted: true });
  });

  return routes;
}
