import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TrackerError } from './errors.ts';
import { createTrackerAdapter } from './index.ts';
import { fakeTracker } from './test-helpers.ts';

const TOKEN = 'tok_secret_value_123456';
const detect = async (
  routes: Parameters<typeof fakeTracker>[0],
  base = 'https://tracker.example',
) => {
  const fake = fakeTracker(routes, base);
  return createTrackerAdapter({
    baseUrl: base,
    token: TOKEN,
    fetch: fake.fetch,
    sleep: async () => {},
  });
};

test('sentry.io is Sentry without a single request', async () => {
  const fake = fakeTracker({}, 'https://sentry.io');
  const a = await createTrackerAdapter({
    baseUrl: 'https://sentry.io',
    token: TOKEN,
    fetch: fake.fetch,
  });
  assert.equal(a.backend, 'sentry');
  assert.equal(fake.calls.length, 0);
});

test('GlitchTip is told by the key iPaidForGlitchTip of its settings', async () => {
  const a = await detect({
    '/api/settings/': { body: { version: '7.0.0', iPaidForGlitchTip: false } },
  });
  assert.equal(a.backend, 'glitchtip');
});

test('Bugsink is told by a canonical projects list', async () => {
  const a = await detect({
    '/api/settings/': { status: 404, body: {} },
    '/api/canonical/0/projects/': { body: { next: null, previous: null, results: [] } },
  });
  assert.equal(a.backend, 'bugsink');
});

test('a self-hosted Sentry answers the organisation list', async () => {
  const a = await detect({
    '/api/settings/': { status: 404, body: {} },
    '/api/canonical/0/projects/': { status: 404, body: {} },
    '/api/0/organizations/': { body: [{ slug: 'acme' }] },
  });
  assert.equal(a.backend, 'sentry');
});

test('a login page or an unknown server is not recognised', async () => {
  await assert.rejects(
    detect({ '/api/settings/': { raw: '<html>login</html>' } }),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_not_recognised',
  );
});

test('a wrong token on a Bugsink or a Sentry is the token, not the address', async () => {
  await assert.rejects(
    detect({
      '/api/settings/': { status: 404, body: {} },
      '/api/canonical/0/projects/': { status: 401, body: { detail: 'x' } },
    }),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_auth',
  );
  await assert.rejects(
    detect({
      '/api/settings/': { status: 404, body: {} },
      '/api/canonical/0/projects/': { status: 404, body: {} },
      '/api/0/organizations/': { status: 401, body: { detail: 'Unauthorized' } },
    }),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_auth',
  );
});

test('an address that is not https is refused before any request', async () => {
  await assert.rejects(
    createTrackerAdapter({ baseUrl: 'http://tracker.example.com', token: TOKEN }),
    (e: unknown) => e instanceof TrackerError && e.code === 'tracker_url_invalid',
  );
});
