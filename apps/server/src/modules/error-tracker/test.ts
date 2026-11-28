import { crashKindOf } from '@kiln/core';
import type { TestOutcome } from '../../services/credential-tests.ts';
import { adapterForSecret, trackerFailure } from './client.ts';
import type { TrackerNet } from './net.ts';

/**
 * "Test connection" of an error tracker credential (the credentials route calls it instead of the generic tester, which uses a plain fetch): the address is chosen by a
 * person, so the request goes through the same address rules as every other (modules/error-tracker/net.ts). It asks which backend answers and which projects the token
 * sees, and says what will and will not be shown. Reads only; the secret is used for this one call; the messages are fixed sentences.
 */
const FEEDS: Record<string, string> = {
  release_health: 'crash-free users and sessions',
  daily_crash_events: 'crash events per day',
  issues: 'the biggest and the new issues',
  issue_users: 'users per issue',
  latest_event_frames: 'the top in-app file of an issue',
};

export async function testTrackerSecret(
  net: TrackerNet | undefined,
  secret: string,
): Promise<TestOutcome> {
  const opened = await adapterForSecret(secret, net);
  if (!opened.ok)
    return {
      ok: false,
      message: String(opened.body.message ?? 'The tracker could not be reached.'),
    };
  try {
    const probe = await opened.adapter.probe();
    const projects = await opened.adapter.listProjects();
    const kind = crashKindOf(probe.capabilities);
    const will = Object.entries(FEEDS)
      .filter(([c]) => probe.capabilities[c as keyof typeof probe.capabilities] !== 'no')
      .map(([, label]) => label);
    const wont = Object.entries(FEEDS)
      .filter(([c]) => probe.capabilities[c as keyof typeof probe.capabilities] === 'no')
      .map(([, label]) => label);
    return {
      ok: true,
      message: `Connected to ${probe.backend}${probe.version ? ` ${probe.version}` : ''}. The token sees ${projects.length} project${projects.length === 1 ? '' : 's'}.`,
      details: [
        kind === 'crash_free'
          ? 'The crash vital will be a crash-free rate.'
          : kind === 'crash_events'
            ? 'The crash vital will be crash events per day, not a crash-free rate.'
            : 'No crash vital: this backend gives no daily numbers.',
        `Will show: ${will.join(', ') || 'nothing'}.`,
        ...(wont.length > 0 ? [`Will not show: ${wont.join(', ')}.`] : []),
      ],
    };
  } catch (error) {
    return {
      ok: false,
      message: String(trackerFailure(error).body.message ?? 'The tracker could not be read.'),
    };
  }
}
