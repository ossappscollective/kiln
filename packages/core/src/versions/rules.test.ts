import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReleaseFact } from './live.ts';
import {
  createReleaseRules,
  newestNonEditableVersion,
  storeVersionsOf,
  suggestedVersionOf,
  versionBarOf,
} from './rules.ts';

/**
 * The server's refusals (publish/store-version.ts `evaluateChecks`) asked before a button is offered (audit B6).
 */

const v = (version: string | null, editable = false) => ({ version, editable });

test('a free, higher version is fine', () => {
  assert.deepEqual(createReleaseRules('2.0.1', [v('2.0.0'), v('1.9.0')]), { ok: true });
  assert.deepEqual(createReleaseRules('1.0', []), { ok: true });
  assert.deepEqual(createReleaseRules('2.00.1', [v('2.0.0')]), { ok: true });
});

test('invalid_version: four parts, a v, a suffix', () => {
  for (const bad of ['2.0.1.90', 'v2.0', '2.0-beta', '']) {
    const r = createReleaseRules(bad, [v('1.0')]);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.equal(r.reason, 'invalid_version', bad);
  }
});

test('editable_version_exists: an obsolete draft blocks creating another (no connector can delete a version)', () => {
  const r = createReleaseRules('1.20.0', [v('1.19.0'), v('1.11.6', true)]);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'editable_version_exists');
    assert.equal(r.editableVersion, '1.11.6');
    assert.deepEqual(r.reasons, ['editable_version_exists']);
  }
});

test('version_exists: any state, written alike or not', () => {
  const r = createReleaseRules('2.0', [v('2.0.0')]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'version_exists');
});

test('not_higher: against the newest NON-EDITABLE version, which can be higher than live (in review)', () => {
  // 1.19.0 is live, 2.0.0 is in review (not editable): 1.20.0 is higher than live but refused
  const versions = [v('1.19.0'), v('2.0.0')];
  const r = createReleaseRules('1.20.0', versions);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'not_higher');
    assert.equal(r.newestFixed, '2.0.0');
  }
  assert.deepEqual(createReleaseRules('2.0.1', versions), { ok: true });
  // an editable version does not set the bar (it has to be used instead, which is the other refusal)
  assert.equal(newestNonEditableVersion([v('3.0.0', true), v('1.0.0')]), '1.0.0');
});

test('several refusals are all listed, in the server order', () => {
  const r = createReleaseRules('1.0.0.1', [v('2.0.0', true)]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.deepEqual(r.reasons, ['invalid_version', 'editable_version_exists']);
  const s = createReleaseRules('1.0.0', [v('2.0.0'), v('1.5.0', true)]);
  if (!s.ok) assert.deepEqual(s.reasons, ['editable_version_exists', 'not_higher']);
  else assert.fail('should refuse');
});

test('unreadable store versions never set the bar', () => {
  assert.deepEqual(createReleaseRules('1.0.0', [v(null), v('beta'), v('1.2.3.4')]), { ok: true });
});

test('storeVersionsOf: preparing and rejected are editable; in review, approved, live are not', () => {
  const rows = storeVersionsOf([
    { version: '1', status: 'draft' },
    { version: '2', status: 'build_chosen' },
    { version: '3', status: 'ready' },
    { version: '4', status: 'rejected' },
    { version: '5', status: 'in_review' },
    { version: '6', status: 'approved' },
    { version: '7', status: 'live' },
    { version: '8', status: null },
  ]);
  assert.deepEqual(
    rows.map((r) => r.editable),
    [true, true, true, true, false, false, false, false],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// The user's app: an old `115.1` (April 2026, build uploaded long before the others) still sits in the store's list, the live version is
// 2.0.1 (docs/adr/0081-version-bar.md). The bar is the live release and what is on its way, never the stale number.

const APRIL = Date.UTC(2026, 3, 28);
const OCT = Date.UTC(2026, 9, 12);
const NOV = Date.UTC(2026, 10, 5);
const DEC = Date.UTC(2026, 11, 1);

type Row = Pick<ReleaseFact, 'version' | 'status' | 'storeUpdatedAt' | 'releasedAt'>;
const row = (
  version: string,
  status: ReleaseFact['status'],
  storeUpdatedAt: number | null,
  releasedAt: number | null = null,
): Row => ({ version, status, storeUpdatedAt, releasedAt });

/** What the store listed: 115.1 in the given state, 2.0.0 replaced, 2.0.1 live; nothing editable. */
const lyynk = (old: ReleaseFact['status'], extra: Row[] = []): Row[] => [
  row('115.1', old, APRIL),
  row('2.0.0', null, OCT),
  row('2.0.1', 'live', NOV),
  ...extra,
];

const refusal = (version: string, rows: readonly Row[]) => {
  const r = createReleaseRules(version, storeVersionsOf(rows));
  return r.ok ? null : r;
};

test('the user case: 115.1 is old history, whatever state the store reports for it', () => {
  // `live`: a stale serving row; `rolling_out`/`halted`: other serving states; null: replaced or removed from sale (no mapping)
  for (const old of ['live', 'rolling_out', 'halted', null] as const) {
    const rows = lyynk(old);
    const bar = versionBarOf(storeVersionsOf(rows));
    assert.equal(bar.version, '2.0.1', String(old));
    assert.equal(bar.live, '2.0.1', String(old));
    assert.deepEqual([...bar.history].sort(), ['115.1', '2.0.0'], String(old));
    assert.equal(bar.basis, 'time');
    assert.equal(refusal('2.0.2', rows), null, `2.0.2 allowed with 115.1 ${old}`);
    assert.equal(suggestedVersionOf(storeVersionsOf(rows)), '2.0.2', String(old));
    const same = refusal('2.0.1', rows);
    assert.equal(same?.reason, 'version_exists');
    for (const lower of ['2.0.0', '1.9']) {
      const r = refusal(lower, rows);
      // 2.0.0 exists: `version_exists`; 1.9 does not and is not above the bar
      if (lower === '2.0.0') assert.equal(r?.reason, 'version_exists', String(old));
      else {
        assert.equal(r?.reason, 'not_higher', String(old));
        assert.equal(r?.newestFixed, '2.0.1', 'the refusal names the real bar, never 115.1');
      }
    }
  }
});

test('2.0.0 is not_higher once it is not in the list at all (the bar is 2.0.1)', () => {
  const rows = [row('115.1', 'live', APRIL), row('2.0.1', 'live', NOV)];
  const r = refusal('2.0.0', rows);
  assert.equal(r?.reason, 'not_higher');
  assert.equal(r?.newestFixed, '2.0.1');
});

test('115.2 is allowed: above the bar (2.0.1), and Apple, not Kiln, is the judge of anything stranger', () => {
  assert.equal(refusal('115.2', lyynk('live')), null);
  assert.equal(refusal('115.2', lyynk(null)), null);
});

test('a version in review, newer than live, still sets the bar', () => {
  const rows = lyynk('live', [row('2.0.2', 'in_review', DEC)]);
  const bar = versionBarOf(storeVersionsOf(rows));
  assert.equal(bar.version, '2.0.2');
  assert.equal(refusal('2.0.2', rows)?.reason, 'version_exists');
  const r = refusal('2.0.1.5', rows);
  assert.equal(r?.reason, 'invalid_version');
  assert.equal(refusal('2.0.3', rows), null);
  assert.equal(suggestedVersionOf(storeVersionsOf(rows)), '2.0.3');
});

test('a version on its way counts whatever its time says (approved, in review, propagating)', () => {
  for (const status of ['in_review', 'approved', 'propagating'] as const) {
    // its time is before the live release (an odd read): it is not judged history
    const rows = [row('2.0.1', 'live', NOV), row('2.1.0', status, OCT)];
    assert.equal(versionBarOf(storeVersionsOf(rows)).version, '2.1.0', status);
    assert.equal(refusal('2.0.9', rows)?.reason, 'not_higher', status);
  }
});

test('an editable draft still gives editable_version_exists, and does not set the bar', () => {
  const rows = [...lyynk('live'), row('2.0.2', 'draft', null)];
  const r = refusal('2.0.3', rows);
  assert.equal(r?.reason, 'editable_version_exists');
  assert.deepEqual(r?.reasons, ['editable_version_exists']);
  assert.equal(versionBarOf(storeVersionsOf(rows)).version, '2.0.1');
});

test('no time to judge by: the newest by number counts, as before (115.1 sets the bar)', () => {
  // the stale row has no build and so no time, the live one has: not provably older
  const noTimeOld = [row('115.1', 'live', null), row('2.0.1', 'live', NOV)];
  const bar = versionBarOf(storeVersionsOf(noTimeOld));
  assert.equal(bar.version, '115.1');
  assert.equal(bar.basis, 'version');
  assert.equal(refusal('2.0.2', noTimeOld)?.reason, 'not_higher');
  // the live one has no time
  const noTimeLive = [row('115.1', 'live', APRIL), row('2.0.1', 'live', null)];
  assert.equal(versionBarOf(storeVersionsOf(noTimeLive)).version, '115.1');
  // nothing serves: nothing to compare with
  const nothingLive = [row('115.1', null, APRIL), row('2.0.1', null, NOV)];
  const none = versionBarOf(storeVersionsOf(nothingLive));
  assert.equal(none.version, '115.1');
  assert.equal(none.live, null);
});

test('equal times are not "older" (not provably history)', () => {
  const rows = [row('115.1', 'live', NOV), row('2.0.1', 'live', NOV)];
  assert.equal(versionBarOf(storeVersionsOf(rows)).version, '115.1');
});

test('the store release date wins over the build upload time (releasedAt first)', () => {
  // 2.0.1 was uploaded in October but went out in November; 2.0.0 was uploaded in November, released in October
  const rows = [row('2.0.0', 'live', NOV, OCT), row('2.0.1', 'live', OCT, NOV)];
  const bar = versionBarOf(storeVersionsOf(rows));
  assert.equal(bar.live, '2.0.1');
  assert.deepEqual(bar.history, ['2.0.0']);
});

test('a version that is live and the stale one both listed without any editable: suggested skips a taken number', () => {
  const rows = [row('2.0.1', 'live', NOV), row('2.0.2', null, APRIL)];
  // 2.0.2 is old history by time but exists: suggest 2.0.3, never a number the store has
  assert.equal(suggestedVersionOf(storeVersionsOf(rows)), '2.0.3');
  assert.equal(suggestedVersionOf([]), '');
  assert.equal(suggestedVersionOf([{ version: 'beta', editable: false }]), '');
});

test('facts without status or time read as before: the newest non-editable by number', () => {
  assert.equal(newestNonEditableVersion([v('1.19.0'), v('115.1'), v('2.0.0')]), '115.1');
  assert.deepEqual(versionBarOf([v('1.0'), v('2.0')]).history, []);
});
