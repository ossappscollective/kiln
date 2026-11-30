import type { Database } from '@kiln/db';
import {
  type FakeRoutes,
  fakeTracker,
  glitchtipFixture,
} from '../../../../../packages/connectors/src/error-tracker/test-helpers.ts';
import { bootCi } from '../ci/test-helpers.ts';

/** A fake GlitchTip (the sanitised answers of the 7.0.0 spike) and a booted server with an error tracker credential and an iOS app. Not a test file. */

export const TRACKER_TOKEN = 'glitchtip_token_9f8e7d6c5b4a39281706';
export const TRACKER_URL = 'https://tracker.example';
export const NOW = Date.parse('2026-11-28T12:00:00Z');

type Ev = { dateCreated: string; tags: unknown[]; entries: unknown[] };
export const event = (
  iso: string,
  release: string,
  handled: boolean | null,
  environment = 'production',
): Ev => ({
  dateCreated: iso,
  tags: [
    { key: 'release', value: release },
    { key: 'environment', value: environment },
  ],
  entries:
    handled === null
      ? [{ type: 'message', data: {} }]
      : [
          {
            type: 'exception',
            data: { values: [{ type: 'X', value: 'y', mechanism: { type: 'm', handled } }] },
          },
        ],
});

export const RELEASE_92 = 'com.acme.scanner@ios@2.00.1+92';
export const RELEASE_91 = 'com.acme.scanner@ios@2.00.0+91';

/** The routes of the fake GlitchTip. `events` is what the events list answers. */
export function glitchtipRoutes(
  options: { events?: Ev[]; issues?: object[]; extra?: FakeRoutes } = {},
): FakeRoutes {
  return {
    '/api/0/': { body: { version: '0', user: { id: '1' } } },
    '/api/settings/': { body: { version: '7.0.0', iPaidForGlitchTip: false } },
    '/api/0/projects/': { body: glitchtipFixture('projects') },
    '/api/0/projects/acme/scanner/releases/': { body: glitchtipFixture('project-releases') },
    '/api/0/projects/acme/scanner/environments/': { body: glitchtipFixture('environments') },
    '/api/0/organizations/acme/issues/': { body: options.issues ?? glitchtipFixture('issues') },
    '/api/0/projects/acme/scanner/events/': {
      body: options.events ?? [
        event('2026-11-28T10:00:00Z', RELEASE_92, false),
        event('2026-11-28T09:00:00Z', RELEASE_92, false),
        event('2026-11-27T08:00:00Z', RELEASE_91, false),
        event('2026-11-27T07:00:00Z', RELEASE_92, true),
      ],
    },
    ...options.extra,
  };
}

export async function bootTracker(
  db: Database,
  routes: FakeRoutes = glitchtipRoutes(),
  overrides: { backend?: string } = {},
) {
  const tracker = fakeTracker(routes);
  const sleeps: number[] = [];
  const net = {
    fetch: tracker.fetch,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
  const t = await bootCi(db, {}, { errorTracker: { net }, mcp: { enabled: true } });
  const secret = JSON.stringify({
    baseUrl: TRACKER_URL,
    token: TRACKER_TOKEN,
    ...(overrides.backend ? { backend: overrides.backend } : {}),
  });
  const trackerCredentialId = await t.addCredential('error_tracker', secret);
  /** An iOS app whose store versions match the sanitised tracker releases. */
  const seed = (identifier = 'com.acme.scanner') =>
    t.seedApp(
      'ios',
      [
        { version: '2.00.1', build: '92' },
        { version: '2.00.0', build: '91' },
        { version: '1.20.0', build: '90' },
      ],
      { identifier },
    );
  const link = (appId: string, over: Record<string, unknown> = {}) =>
    t.call(t.owner, 'PUT', `/apps/${appId}/error-tracker`, {
      credentialId: trackerCredentialId,
      organization: 'acme',
      projectId: '3',
      ...over,
    });
  return { ...t, tracker, net, sleeps, trackerCredentialId, seed, link, routes };
}

export type TrackerBoot = Awaited<ReturnType<typeof bootTracker>>;

/** Everything that could hold a secret as one string: the credentials (without ciphertext), the audit log and every tracker table. */
export async function dump(t: TrackerBoot) {
  const parts: string[] = [];
  for (const table of [
    'credentials',
    'audit_events',
    'app_tracker_links',
    'tracker_issues',
    'tracker_issue_days',
    'tracker_releases',
    'jobs',
    'release_links',
  ]) {
    const rows = await t.db.query(`SELECT * FROM ${table}`);
    parts.push(JSON.stringify(rows.map(({ ciphertext: _c, ...rest }) => rest)));
  }
  return parts.join('\n');
}

export type FakeRoutesInput = FakeRoutes;

/** A fake tracker with its network seam, for a boot that builds the server itself (the suspect tests). */
export function fakeTrackerFor(routes: FakeRoutes) {
  const tracker = fakeTracker(routes);
  const sleeps: number[] = [];
  const net = {
    fetch: tracker.fetch,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
  return { ...tracker, net, sleeps };
}
