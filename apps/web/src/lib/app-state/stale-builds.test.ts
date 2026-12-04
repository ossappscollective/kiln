import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluatePipeline, HOUR_MS, type PipelineFacts, type Role } from '@kiln/core';
import { deriveAppState } from './derive.ts';
import { facts, IOS, iosRelease, NOW, testflight } from './fixtures.ts';
import { releaseFactsOf } from './release-facts.ts';
import type { AppFacts } from './types.ts';

/**
 * The Lyynk case (docs/adr/0080-stale-builds.md): the store lists a stale 115.1 as live beside the real 2.0.1; its April build and a failed
 * April run are history; TestFlight holds 2.0.2 (1017018), "Ready to test", uploaded after the 2.0.1 release. The Overview said "Version
 * 115.1 on iOS is on its way (ci failed)" and never proposed 2.0.2. The pipeline is the core's own answer (`evaluatePipeline`), not a
 * hand-written one.
 */

const DAY = 86_400_000;
const APRIL = NOW - 220 * DAY;
const NOVEMBER = NOW - 40 * DAY;
const FIVE_HOURS = NOW - 5 * HOUR_MS;

const releases = () => [
  iosRelease({
    id: 'rel-115.1',
    version: '115.1',
    build: '1015001',
    storeUpdatedAt: APRIL,
    statusSince: APRIL,
  }),
  iosRelease({
    id: 'rel-2.0.1',
    version: '2.0.1',
    build: '1017001',
    storeUpdatedAt: NOVEMBER,
    statusSince: NOVEMBER,
  }),
];
const builds = (newest: boolean) => [
  testflight({ buildNumber: '1015001', version: '115.1', uploadedAt: APRIL, expired: true }),
  testflight({ buildNumber: '1017001', version: '2.0.1', uploadedAt: NOVEMBER }),
  ...(newest
    ? [testflight({ buildNumber: '1017018', version: '2.0.2', uploadedAt: FIVE_HOURS })]
    : []),
];

const pipelineOf = (newest: boolean, failedAt: number) => {
  const input: PipelineFacts = {
    appId: IOS.id,
    platform: 'ios',
    now: NOW,
    stalledAfterHours: 48,
    lastSyncedAt: NOW - 15 * 60_000,
    runs: [
      {
        id: '9',
        workflow: 'iOS release',
        runNumber: 9,
        status: 'completed',
        conclusion: 'failure',
        active: false,
        startedAt: failedAt,
        updatedAt: failedAt + HOUR_MS,
        url: null,
      },
    ],
    builds: builds(newest).map((b) => ({
      buildNumber: b.buildNumber,
      version: b.version,
      state: b.state,
      rawState: 'VALID',
      expired: b.expired,
      uploadedAt: b.uploadedAt,
      firstSeenAt: b.uploadedAt ?? 0,
      runId: null,
    })),
    versions: releases().map((r) => ({
      version: r.version,
      track: null,
      status: r.status,
      rawState: r.rawState,
      build: r.build,
      versionCodes: null,
      rolloutFraction: null,
      since: r.statusSince ?? NOW,
      storeUpdatedAt: r.storeUpdatedAt,
    })),
  };
  return {
    app: {
      id: IOS.id,
      name: IOS.name,
      platform: 'ios' as const,
      store: 'appstoreconnect' as const,
    },
    pipeline: evaluatePipeline(input),
  };
};

const lyynk = (over: Partial<AppFacts> = {}, newest = true, failedAt = APRIL + HOUR_MS): AppFacts =>
  facts({
    records: [IOS],
    pending: { [IOS.id]: { count: 0, blocking: 0 } },
    releases: { [IOS.id]: releases() },
    builds: { [IOS.id]: builds(newest) },
    pipelines: { [IOS.id]: pipelineOf(newest, failedAt) },
    ...over,
  });

test('Lyynk: the Overview proposes the release of the newest test build, with its version and build named', () => {
  const s = deriveAppState(lyynk(), 'ios');
  assert.equal(s.phase, 'candidate_ready');
  assert.match(s.headline, /2\.0\.2/);
  assert.match(s.headline, /1017018/);
  assert.doesNotMatch(`${s.headline} ${s.reason}`, /115\.1/);
  assert.equal(s.primaryAction.action, 'create_release');
  assert.equal(s.primaryAction.enabled, true);
  assert.equal(s.candidates[0]?.plan.candidate.version, '2.0.2');
  assert.equal(s.candidates[0]?.plan.candidate.buildNumber, '1017018');
});

test('Lyynk: the platform tile says what is on the store: 2.0.1, never 115.1', () => {
  const s = deriveAppState(lyynk(), 'ios');
  assert.equal(s.analysis[IOS.id]?.live?.version, '2.0.1');
});

test('Lyynk: nothing newer than the release: the card does not name a release on its way, and a failed April run is not red', () => {
  const s = deriveAppState(lyynk({}, false), 'ios');
  assert.doesNotMatch(`${s.headline} ${s.reason}`, /115\.1|on its way|ci failed/i);
  assert.notEqual(s.tone, 'bad');
  assert.equal(s.candidates.length, 0);
});

test('Lyynk: a CI run that failed AFTER the release is still news, but it never names the live version as a release on its way', () => {
  const s = deriveAppState(lyynk({}, false, NOW - 3 * HOUR_MS), 'ios');
  assert.equal(s.tone, 'bad');
  assert.doesNotMatch(`${s.headline} ${s.reason}`, /2\.0\.1|115\.1/);
});

test('Lyynk: a viewer sees the proposal but cannot start it', () => {
  const viewer = lyynk({ role: 'viewer' as Role });
  const s = deriveAppState(viewer, 'ios');
  assert.equal(s.phase, 'candidate_ready');
  assert.equal(s.primaryAction.enabled, false);
});

test('Lyynk: the tiles read 2.0.1 as live and the latest release, and nothing as in flight', () => {
  const f = releaseFactsOf(releases(), 'ios');
  assert.equal(f.live?.version, '2.0.1');
  assert.equal(f.latest?.version, '2.0.1');
  assert.equal(f.inFlight, null);
});
