import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { deriveTools } from './mcp/derive.ts';
import { noFlags } from './mcp/flags.ts';
import { handleMessage, type ServerContext } from './mcp/server.ts';
import { derivationProblems, tools } from './mcp/tool-defs.ts';
import { callTool } from './mcp/tools.ts';
import {
  type Operation,
  pathParams,
  tokenAllowedFor,
  zodToJsonSchema,
} from './operations/openapi.ts';
import { operations } from './operations/registry.ts';

type Any = any;

/** What a module that tags its read operations looks like to the catalog (the Lifecycle module is the first that will). */
const lifecycleLike = (over: Partial<Operation> = {}): Operation => ({
  id: 'getAppVitalsTimeline',
  method: 'get',
  path: '/api/workspaces/{workspaceId}/apps/{appId}/vitals/timeline',
  tags: ['lifecycle'],
  summary: 'Crash and error rates of an app with its releases and commits',
  risk: 'read',
  access: { action: 'analytics.read' },
  appScope: { kind: 'param', name: 'appId' },
  query: z.object({
    from: z.string().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  responses: { '200': { description: 'The timeline.' } },
  mcp: {
    tool: 'get_vitals_timeline',
    description: 'Crash and error rates by day with the releases and commits around them.',
    units: 'Rates are per 1,000 sessions; days are UTC.',
    untrusted: ['message'],
  },
  ...over,
});

// ---------------------------------------------------------------------------------------------
// The catalog is derived from the registry

test('every operation tagged with `mcp` is a tool of that name, and nothing was left out', () => {
  assert.deepEqual(derivationProblems, []);
  for (const op of operations.filter((o) => o.mcp)) {
    const tool = tools.find((t) => t.name === op.mcp?.tool);
    assert.ok(tool, `${op.id} is a tool`);
    assert.equal(tool.op, op.id);
    assert.equal(tool.kind, 'read');
  }
  assert.ok(operations.filter((o) => o.mcp).length >= 30, 'the gaps of the audit are tagged');
});

test('a derived tool takes the path parameters and the query of its operation, strictly', () => {
  const byId = new Map(operations.map((o) => [o.id, o]));
  for (const tool of tools.filter((t) => t.autoUntrusted)) {
    const op = byId.get(tool.op ?? '');
    assert.ok(op, tool.name);
    assert.equal(op.method, 'get');
    assert.equal(op.risk, 'read');
    assert.ok(
      tokenAllowedFor(op) && typeof op.access === 'object',
      `${tool.name}: a token may call it`,
    );
    assert.deepEqual(
      Object.keys(tool.params ?? {}).sort(),
      pathParams(op.path)
        .filter((p) => p !== 'workspaceId')
        .sort(),
    );
    const schema = zodToJsonSchema(tool.input) as Any;
    assert.equal(schema.additionalProperties, false, tool.name);
    for (const key of Object.keys(
      (op.query as z.ZodObject<z.ZodRawShape> | undefined)?.shape ?? {},
    ))
      assert.ok(key in schema.properties, `${tool.name} takes ${key}`);
    assert.equal('expand' in schema.properties, tool.image === undefined, `${tool.name} expand`);
    assert.ok(tool.description.length > 40 && tool.description.length < 1_600, tool.name);
  }
});

test('a tagged operation of a new module becomes a tool with no change in mcp/', () => {
  const { tools: made, problems } = deriveTools([lifecycleLike()]);
  assert.deepEqual(problems, []);
  const [tool] = made;
  assert.ok(tool);
  assert.equal(tool.name, 'get_vitals_timeline');
  assert.deepEqual(tool.params, { appId: 'appId' });
  assert.deepEqual(Object.keys(tool.input.shape).sort(), ['appId', 'expand', 'from', 'limit']);
  assert.match(tool.description, /Units and coverage: Rates are per 1,000 sessions/);
  assert.deepEqual(tool.query?.({ appId: 'a', from: '2026-01-01', limit: 5, expand: true }), {
    from: '2026-01-01',
    limit: 5,
  });
  assert.equal(
    tool.input.safeParse({ appId: 'a', limit: 500 }).success,
    false,
    'the page cap of the route is kept',
  );
  assert.equal(tool.input.safeParse({ appId: 'a', sneaky: 1 }).success, false);
});

test('an operation that cannot be a safe read tool is reported and never offered', () => {
  const cases: [string, Partial<Operation>][] = [
    ['write', { method: 'post', risk: 'write' }],
    ['destructive', { risk: 'destructive' }],
    ['session only', { token: false }],
    ['public', { access: 'public' }],
    ['apply name', { mcp: { tool: 'apply_vitals', description: 'x' } }],
    ['bad name', { mcp: { tool: 'Get-Vitals', description: 'x' } }],
    ['clash with expand', { query: z.object({ expand: z.string().optional() }) }],
    [
      'clash with the path',
      {
        path: '/api/workspaces/{workspaceId}/apps/{appId}/x',
        query: z.object({ appId: z.string() }),
      },
    ],
  ];
  for (const [name, over] of cases) {
    const { tools: made, problems } = deriveTools([lifecycleLike(over)]);
    assert.equal(made.length, 0, name);
    assert.equal(problems.length, 1, name);
  }
  const twice = deriveTools([lifecycleLike(), lifecycleLike({ id: 'getOther' })]);
  assert.equal(twice.tools.length, 1);
  assert.match(twice.problems.join(), /used twice/);
});

// ---------------------------------------------------------------------------------------------
// A picture comes back as image content, with the facts about it as text

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const ctxWith = (answer: Any, seen: Any[] = []): ServerContext =>
  ({
    principal: {
      tokenId: 't1',
      name: 'T',
      workspaceId: 'w1',
      user: { id: 'u1', email: 'a@b', displayName: 'A' },
      tokenRole: 'viewer',
      memberRole: 'owner',
      ceiling: 'viewer',
      appIds: null,
      actions: null,
    } as ServerContext['principal'],
    flags: noFlags,
    origin: 'https://kiln.example.com',
    version: 'test',
    protocolVersion: '2025-06-18',
    dispatch: async (request: Any) => {
      seen.push(request);
      return answer;
    },
  }) as ServerContext;

test('a picture tool asks for bytes, caps them, and returns image content next to a text envelope', async () => {
  const seen: Any[] = [];
  const ctx = ctxWith(
    {
      status: 200,
      body: {},
      binary: { mimeType: 'image/png', base64: PNG.toString('base64'), bytes: PNG.length },
    },
    seen,
  );
  const answer = (await handleMessage(ctx, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'get_store_graphic_image',
      arguments: { appId: 'a1', ref: 'r.1', size: '640' },
    },
  })) as Any;
  assert.equal(answer.result.isError, false, JSON.stringify(answer));
  const [text, image] = answer.result.content;
  assert.equal(text.type, 'text');
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, PNG.toString('base64'));
  const envelope = JSON.parse(text.text);
  assert.equal(envelope.data.source, 'store');
  assert.equal(envelope.data.bytes, PNG.length);
  assert.equal(envelope.data.ref, 'r.1');
  assert.ok(!text.text.includes(PNG.toString('base64')), 'the bytes are not repeated in the text');
  assert.match(envelope.imageNotice, /third party content/);
  assert.match(envelope.notice, /untrusted-data/);
  assert.deepEqual(answer.result.structuredContent.data.mimeType, 'image/png');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].path, '/api/workspaces/w1/apps/a1/assets/store/thumb');
  assert.deepEqual(seen[0].query, { ref: 'r.1', size: '640' });
  assert.equal(seen[0].image.maxBytes, 1_500_000);
});

test('a picture that is not a safe raster type, or never came, is refused with a fixed code', async () => {
  const svg = ctxWith({
    status: 200,
    body: {},
    binary: { mimeType: 'image/svg+xml', base64: 'PHN2Zz4=', bytes: 5 },
  });
  const refused = await callTool(svg, 'get_store_graphic_image', { appId: 'a1', ref: 'r.1' });
  assert.ok(
    !refused.unknown && !refused.outcome.ok && refused.outcome.error.error === 'unavailable',
  );
  const none = await callTool(
    ctxWith({ status: 200, body: { oops: true } }),
    'get_store_graphic_image',
    {
      appId: 'a1',
      ref: 'r.1',
    },
  );
  assert.ok(!none.unknown && !none.outcome.ok && none.outcome.error.error === 'unavailable');
  const big = await callTool(
    ctxWith({ status: 413, body: { error: 'payload_too_large' } }),
    'get_repo_graphic_image',
    {
      appId: 'a1',
      path: 'a.png',
    },
  );
  assert.ok(!big.unknown && !big.outcome.ok && big.outcome.error.error === 'too_large');
  const wrong = await callTool(ctxWith({ status: 200, body: {} }), 'get_store_graphic_image', {
    appId: 'a1',
    ref: 'r.1',
    expand: true,
  });
  assert.ok(
    !wrong.unknown && !wrong.outcome.ok && wrong.outcome.error.error === 'invalid_input',
    'a picture has no expand',
  );
});

test('no picture tool can reach a route that is not an image route, and every one names its source and a cap', () => {
  const pictures = tools.filter((t) => t.image);
  assert.deepEqual(pictures.map((t) => t.name).sort(), [
    'get_competitor_graphic_image',
    'get_repo_graphic_image',
    'get_staged_graphic_image',
    'get_store_graphic_image',
  ]);
  const byId = new Map(operations.map((o) => [o.id, o]));
  for (const tool of pictures) {
    const op = byId.get(tool.op ?? '');
    assert.equal(op?.responses['200']?.contentType?.startsWith('image/'), true, tool.name);
    assert.ok((tool.image?.maxBytes ?? 0) <= 2_000_000, tool.name);
  }
});
