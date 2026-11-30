import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AMBIGUOUS_FACTOR,
  FILE_CLASS_VALUE,
  HALF_LIFE_DAYS,
  type IssueFacts,
  moveEnd,
  moveFromImpact,
  rankSuspects,
  SUSPECT_EVIDENCE_CODES,
  SUSPECT_WEIGHTS,
  scoreSuspect,
  splitStrength,
  TOO_FAR_DAYS,
  timeFactor,
  volumeFactor,
} from './suspects.ts';
import type { Impact } from './timeline-impact.ts';

const issue = (over: Partial<IssueFacts> = {}): IssueFacts => ({
  kind: 'tracker_issue',
  lagDays: 1,
  windowDays: 14,
  events: 5210,
  users: 1940,
  file: { state: 'match', class: 'exact', suffix: 'Checkout/CheckoutSheet.swift', others: 0 },
  firstInRelease: { release: '2.8.0' },
  split: null,
  unhandled: true,
  ...over,
});

test('the weights add up to what each kind can reach, never over 1', () => {
  const most = { release: 1, tracker_issue: 1, version_split: 0.7, other: 0.4 };
  for (const [kind, w] of Object.entries(SUSPECT_WEIGHTS)) {
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - most[kind as keyof typeof most]) < 1e-9, `${kind} adds up to ${sum}`);
  }
});

test('time counts by a half life, the same before and inside the move', () => {
  assert.equal(timeFactor(0), 1);
  assert.equal(timeFactor(HALF_LIFE_DAYS), 0.5);
  assert.equal(timeFactor(-HALF_LIFE_DAYS), 0.5);
  assert.ok(timeFactor(TOO_FAR_DAYS) < 0.07);
});

test('volume: users when known, events when users are null, never zero by default; log scale to 1', () => {
  assert.equal(volumeFactor(0, null), 0);
  assert.equal(volumeFactor(5210, 1940), 1);
  assert.ok(volumeFactor(10, null) > 0);
  // users null: the events carry it. users 0 reported would be a measured zero (a backend that says so).
  assert.equal(volumeFactor(5000, null), 1);
  assert.equal(volumeFactor(5000, 0), 0);
  assert.ok(volumeFactor(1000, 10) < volumeFactor(1000, 100));
});

test('an event dated after the end of the move is excluded; one before it is scored lower the further away', () => {
  assert.equal(
    scoreSuspect({ kind: 'other', lagDays: -15, windowDays: 14, sameRelease: null }),
    null,
  );
  const near = scoreSuspect({ kind: 'other', lagDays: 0, windowDays: 14, sameRelease: null });
  const week = scoreSuspect({ kind: 'other', lagDays: 7, windowDays: 14, sameRelease: null });
  const far = scoreSuspect({ kind: 'other', lagDays: 41, windowDays: 14, sameRelease: null });
  assert.ok(near && week && far);
  assert.ok(near.score > week.score && week.score > far.score);
  assert.equal(near.evidence[0]?.code, 'time_same_day');
  assert.equal(week.evidence[0]?.code, 'time_before');
  assert.equal(far.evidence[0]?.code, 'too_far');
  assert.equal(far.evidence[0]?.params.days, 41);
  assert.ok(far.score < 0.05, 'a screenshot change 41 days earlier scores low');
});

test('an event inside the move is listed with its distance', () => {
  const s = scoreSuspect({ kind: 'other', lagDays: -3, windowDays: 14, sameRelease: null });
  assert.equal(s?.evidence[0]?.code, 'time_inside_move');
  assert.equal(s?.evidence[0]?.params.days, 3);
});

test('an other event cannot pass what its kind can show', () => {
  const best = scoreSuspect({
    kind: 'other',
    lagDays: 0,
    windowDays: 14,
    sameRelease: { version: '2.8.0' },
  });
  assert.equal(best?.score, 0.4);
});

test('a release that went live the day of the move, with a split and new issues, ranks high; without a tracker it still ranks on time', () => {
  const full = scoreSuspect({
    kind: 'release',
    lagDays: 0,
    windowDays: 14,
    version: '2.8.0',
    split: { version: '2.8.0', against: '2.7.1', strength: 1 },
    newIssues: 3,
  });
  assert.equal(full?.score, 1);
  const bare = scoreSuspect({
    kind: 'release',
    lagDays: 0,
    windowDays: 14,
    version: '2.8.0',
    split: null,
    newIssues: null,
  });
  assert.equal(bare?.score, 0.55);
  assert.deepEqual(
    bare?.evidence.map((e) => e.code),
    ['time_same_day'],
    'what is not known adds nothing and invents no evidence',
  );
});

test('a tracker issue: file match class, volume, first seen in the release; each reason is evidence', () => {
  const exact = scoreSuspect(issue());
  assert.ok(exact);
  const codes = exact.evidence.map((e) => e.code);
  assert.ok(
    codes.includes('file_match') &&
      codes.includes('tracker_volume') &&
      codes.includes('first_seen_in_release') &&
      codes.includes('unhandled_crash') &&
      codes.includes('time_before'),
  );
  const file = exact.evidence.find((e) => e.code === 'file_match');
  assert.deepEqual(file?.params, {
    matchClass: 'exact',
    suffix: 'Checkout/CheckoutSheet.swift',
    others: 0,
  });
  assert.equal(file?.points, 0.2);
  const order = exact.evidence.map((e) => e.points);
  assert.deepEqual(
    order,
    [...order].sort((a, b) => b - a),
    'ordered by what each added',
  );

  const scores = (['exact', 'long_suffix', 'short_suffix', 'directory'] as const).map(
    (c) =>
      scoreSuspect(issue({ file: { state: 'match', class: c, suffix: 'a/b.ts', others: 0 } }))
        ?.score ?? 0,
  );
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => b - a),
  );
  assert.ok(FILE_CLASS_VALUE.exact > FILE_CLASS_VALUE.directory);
  const ambiguous = scoreSuspect(
    issue({ file: { state: 'match', class: 'short_suffix', suffix: 'W.swift', others: 2 } }),
  );
  const sole = scoreSuspect(
    issue({ file: { state: 'match', class: 'short_suffix', suffix: 'W.swift', others: 0 } }),
  );
  assert.ok(ambiguous && sole && ambiguous.score < sole.score);
  assert.equal(AMBIGUOUS_FACTOR < 1, true);
});

test('no file evidence adds a note and no points; each state names why', () => {
  const states = {
    no_match: 'no_file_match',
    no_file: 'no_file_in_stack',
    not_read: 'frames_not_read',
    no_range: 'range_not_read',
  } as const;
  const base = scoreSuspect(issue({ file: { state: 'no_file' } }));
  for (const [state, code] of Object.entries(states)) {
    const s = scoreSuspect(issue({ file: { state: state as keyof typeof states } }));
    assert.ok(s);
    const note = s.evidence.find((e) => e.code === code);
    assert.ok(note, state);
    assert.equal(note.points, 0);
    assert.equal(s.score, base?.score);
    assert.equal(s.evidence[s.evidence.length - 1]?.code, code, 'notes come last');
  }
});

test('users null: the issue is scored on events and the evidence omits users', () => {
  const s = scoreSuspect(issue({ users: null, events: 200 }));
  const v = s?.evidence.find((e) => e.code === 'tracker_volume');
  assert.deepEqual(v?.params, { events: 200 });
});

test('a tracker issue without a file match and little volume ranks under a release; with a file match it can rank over a version split', () => {
  const ranked = rankSuspects(
    [
      {
        id: 'r',
        facts: {
          kind: 'release' as const,
          lagDays: 1,
          windowDays: 14,
          version: '2.8.0',
          split: null,
          newIssues: 1,
        },
      },
      { id: 'i', facts: issue() },
      {
        id: 's',
        facts: {
          kind: 'version_split' as const,
          lagDays: 1,
          windowDays: 14,
          split: { version: '2.8.0', against: '2.7.1', strength: 0.5 },
        },
      },
      {
        id: 'o',
        facts: { kind: 'other' as const, lagDays: 41, windowDays: 14, sameRelease: null },
      },
      {
        id: 'late',
        facts: { kind: 'other' as const, lagDays: -30, windowDays: 14, sameRelease: null },
      },
    ],
    10,
  );
  assert.deepEqual(
    ranked.map((r) => r.id),
    ['i', 'r', 's', 'o'],
    'the late one is excluded',
  );
  for (const r of ranked) assert.ok(r.score >= 0 && r.score <= 1);
  assert.equal(rankSuspects([{ id: 'x', facts: issue() }], 0).length, 0);
});

test('ties: the kind decides, then the id', () => {
  const same = { lagDays: 0, windowDays: 14 };
  const ranked = rankSuspects(
    [
      { id: 'b', facts: { kind: 'other' as const, ...same, sameRelease: null } },
      { id: 'a', facts: { kind: 'other' as const, ...same, sameRelease: null } },
    ],
    5,
  );
  assert.deepEqual(
    ranked.map((r) => r.id),
    ['a', 'b'],
  );
});

test('every evidence code a score can emit is in the list the screens translate', () => {
  const emitted = new Set<string>();
  const facts = [
    issue(),
    issue({
      users: null,
      firstInRelease: null,
      unhandled: null,
      split: { version: 'a', against: 'b', strength: 1 },
    }),
    issue({ file: { state: 'no_file' }, lagDays: 40 }),
    issue({ file: { state: 'no_match' }, lagDays: -2 }),
    issue({ file: { state: 'not_read' }, lagDays: 0 }),
    issue({ file: { state: 'no_range' } }),
    issue({ growth: { state: 'grew', release: 'v', before: 1, after: 9, days: 14 } }),
    issue({ growth: { state: 'flat', release: 'v', before: 9, after: 9, days: 14 } }),
    issue({ growth: { state: 'shrank', release: 'v', before: 9, after: 1, days: 14 } }),
    issue({ growth: { state: 'unknown', reason: 'no_counts' } }),
    {
      kind: 'release' as const,
      lagDays: 0,
      windowDays: 14,
      version: 'v',
      split: { version: 'a', against: 'b', strength: 1 },
      newIssues: 2,
    },
    { kind: 'other' as const, lagDays: 2, windowDays: 14, sameRelease: { version: 'v' } },
    {
      kind: 'version_split' as const,
      lagDays: 2,
      windowDays: 14,
      split: { version: 'a', against: 'b', strength: 1 },
    },
  ];
  for (const f of facts) for (const e of scoreSuspect(f)?.evidence ?? []) emitted.add(e.code);
  for (const code of emitted)
    assert.ok((SUSPECT_EVIDENCE_CODES as readonly string[]).includes(code), code);
  for (const code of SUSPECT_EVIDENCE_CODES)
    assert.ok(emitted.has(code), `${code} is never produced`);
});

const impact = (over: Partial<Impact>): Impact =>
  ({
    anchor: '2026-10-09',
    days: 14,
    before: {} as Impact['before'],
    after: {} as Impact['after'],
    daysAfter: 14,
    daysToFirstRead: 0,
    daysToFull: 0,
    change: -0.012,
    confidence: 0.99,
    verdict: 'lower',
    caveats: [],
    ...over,
  }) as Impact;

test('a move: direction from the change, bad from which way is worse, clear from the verdict', () => {
  const drop = moveFromImpact(impact({ change: -0.1 }), 'down');
  assert.deepEqual([drop.direction, drop.bad, drop.clear], ['lower', true, true]);
  const rise = moveFromImpact(impact({ change: 0.2, verdict: 'higher' }), 'down');
  assert.deepEqual([rise.direction, rise.bad], ['higher', false]);
  const crashUp = moveFromImpact(impact({ change: 0.3, verdict: 'higher' }), 'up');
  assert.equal(crashUp.bad, true);
  const neutral = moveFromImpact(impact({ change: 0.3, verdict: 'higher' }), null);
  assert.equal(neutral.bad, null);
  const flat = moveFromImpact(impact({ change: 0.001, verdict: 'no_clear_difference' }), 'down');
  assert.deepEqual([flat.direction, flat.bad, flat.clear], ['flat', null, false]);
  const unknown = moveFromImpact(impact({ change: null, verdict: 'too_early' }), 'down');
  assert.deepEqual([unknown.direction, unknown.clear], ['flat', false]);
  // A level (a rating, a crash-free rate) is compared, not tested: it still moved, the maths just does not call it.
  const level = moveFromImpact(
    impact({ change: -0.0158, verdict: 'not_tested', confidence: null }),
    'down',
  );
  assert.deepEqual([level.direction, level.bad, level.clear], ['lower', true, false]);
  const early = moveFromImpact(impact({ change: 0.4, verdict: 'too_early' }), 'up');
  assert.deepEqual([early.direction, early.bad, early.clear], ['higher', true, false]);
});

test('the move ends at the window or at the newest final day', () => {
  assert.equal(moveEnd('2026-10-09', 14, '2026-12-01'), '2026-10-23');
  assert.equal(moveEnd('2026-10-09', 14, '2026-10-12'), '2026-10-12');
});

test('the version split: a count rise comes from the new version; a rate gap is full at two points', () => {
  assert.equal(
    splitStrength({
      kind: 'count',
      worse: 'up',
      next: { before: null, after: 30 },
      previous: { before: 10, after: 10 },
    }),
    1,
  );
  assert.equal(
    splitStrength({
      kind: 'count',
      worse: 'up',
      next: { before: 0, after: 10 },
      previous: { before: 10, after: 20 },
    }),
    0.5,
  );
  assert.equal(
    splitStrength({
      kind: 'count',
      worse: 'up',
      next: { before: 5, after: 5 },
      previous: { before: 5, after: 5 },
    }),
    null,
  );
  assert.equal(
    splitStrength({
      kind: 'count',
      worse: 'up',
      next: { before: null, after: null },
      previous: { before: 1, after: 2 },
    }),
    null,
  );
  assert.equal(
    splitStrength({
      kind: 'ratio',
      worse: 'down',
      next: { before: null, after: 0.982 },
      previous: { before: 0.995, after: 0.994 },
    }),
    0.6000000000000005,
  );
  assert.equal(
    splitStrength({
      kind: 'ratio',
      worse: 'down',
      next: { before: null, after: 0.99 },
      previous: { before: 0.99, after: 0.985 },
    }),
    0,
    'the new version doing better is no split',
  );
  assert.equal(
    splitStrength({
      kind: 'ratio',
      worse: 'down',
      next: { before: null, after: null },
      previous: { before: 1, after: 1 },
    }),
    null,
  );
});

test('growth after the release: only "grew" adds points; flat, shrank and unknown are shown and add nothing', () => {
  const base = scoreSuspect(issue({ growth: null }));
  assert.ok(base);
  assert.ok(!base.evidence.some((e) => e.code.startsWith('issue_')));
  const grew = scoreSuspect(
    issue({ growth: { state: 'grew', release: '2.8.0', before: 4.5, after: 31, days: 14 } }),
  );
  assert.ok(grew);
  assert.equal(
    Math.round((grew.score - base.score) * 100) / 100,
    SUSPECT_WEIGHTS.tracker_issue.growth,
    'growth adds its weight and nothing else',
  );
  const g = grew.evidence.find((e) => e.code === 'issue_grew');
  assert.deepEqual(g?.params, { release: '2.8.0', before: 4.5, after: 31, days: 14 });
  assert.equal(g?.points, SUSPECT_WEIGHTS.tracker_issue.growth);

  for (const [state, code] of [
    ['flat', 'issue_flat'],
    ['shrank', 'issue_shrank'],
  ] as const) {
    const s = scoreSuspect(
      issue({
        growth: { state, release: '2.8.0', before: 10, after: state === 'flat' ? 10 : 2, days: 14 },
      }),
    );
    assert.ok(s);
    assert.equal(s.score, base.score, `${state} does not change the score`);
    const e = s.evidence.find((x) => x.code === code);
    assert.equal(e?.points, 0);
    assert.equal(s.evidence.at(-1)?.code, code, 'a note with no points comes last');
  }
  const unknown = scoreSuspect(issue({ growth: { state: 'unknown', reason: 'no_counts' } }));
  assert.ok(unknown);
  assert.equal(unknown.score, base.score);
  assert.deepEqual(unknown.evidence.at(-1), {
    code: 'issue_growth_unknown',
    params: { reason: 'no_counts' },
    points: 0,
  });
});

test('growth can reorder two otherwise equal tracker issues, and a quiet one never ranks below what it scored without counts', () => {
  const grew = {
    id: 'issue:a',
    facts: issue({ growth: { state: 'grew', release: '2.8.0', before: 1, after: 9, days: 14 } }),
  };
  const flat = {
    id: 'issue:0',
    facts: issue({ growth: { state: 'flat', release: '2.8.0', before: 9, after: 9, days: 14 } }),
  };
  // Equal in everything else, the id would put `issue:0` first: growth puts the issue that grew ahead.
  assert.deepEqual(
    rankSuspects([flat, grew], 5).map((r) => r.id),
    ['issue:a', 'issue:0'],
  );
  const without = scoreSuspect(issue({ growth: null }));
  const quiet = scoreSuspect(
    issue({ growth: { state: 'shrank', release: '2.8.0', before: 9, after: 1, days: 14 } }),
  );
  assert.equal(quiet?.score, without?.score);
});
