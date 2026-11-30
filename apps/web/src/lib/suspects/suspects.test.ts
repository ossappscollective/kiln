import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SUSPECT_EVIDENCE_CODES } from '@kiln/core';
import { useLocale } from '../i18n/test-setup.ts';
import {
  classText,
  eventForSuspects,
  evidenceText,
  type GrowthApi,
  growthBars,
  growthReasonText,
  growthView,
  issueCard,
  kindText,
  missingLines,
  moveCaveat,
  moveHeadline,
  moveTone,
  pointsText,
  rangeHeadline,
  rangeNotes,
  rangeRows,
  rangeStateText,
  type SuspectApi,
  type SuspectIssueApi,
  type SuspectsApi,
  scoreText,
  shortSha,
  suspectKindText,
  suspectsHref,
  suspectsParam,
  suspectTitle,
} from './suspects.ts';

const issue = (over: Partial<SuspectIssueApi> = {}): SuspectIssueApi => ({
  id: '9001',
  shortId: 'SCAN-1',
  title: 'EXC_BAD_ACCESS in CheckoutSheet',
  level: 'error',
  status: 'unresolved',
  events: 5210,
  users: null,
  firstSeen: 1_800_000_000_000,
  lastSeen: 1_800_000_100_000,
  firstRelease: '2.8.0',
  permalink: 'https://tracker.example/scanner/issues/9001',
  frame: {
    state: 'ok',
    file: 'Checkout/CheckoutSheet.swift',
    function: 'present()',
    line: 88,
    frameCount: 12,
    unhandled: true,
  },
  fileMatch: {
    class: 'exact',
    file: 'Checkout/CheckoutSheet.swift',
    suffix: 'Checkout/CheckoutSheet.swift',
    segments: 2,
    twin: false,
    others: 0,
  },
  commits: [
    {
      sha: 'a41f9c2'.padEnd(40, '0'),
      author: 'Dana K.',
      subject: 'checkout: reuse sheet controller',
      at: 1_800_000_000_000,
      file: 'Checkout/CheckoutSheet.swift',
    },
  ],
  commitsState: 'ok',
  ...over,
});

const api = (over: Partial<SuspectsApi> = {}): SuspectsApi => ({
  app: { id: 'a1', name: 'Scanner', platform: 'ios' },
  vital: 'crash',
  unit: 'ratio',
  kind: 'ratio',
  estimate: false,
  worse: 'up',
  move: {
    anchor: '2026-10-09',
    days: 14,
    direction: 'higher',
    bad: true,
    clear: true,
    verdict: 'higher',
    change: 3,
    confidence: 0.99,
    before: { from: '2026-09-25', to: '2026-10-08', value: 0.002, dataDays: 14 },
    after: { from: '2026-10-10', to: '2026-10-23', value: 0.008, dataDays: 14 },
  },
  release: { version: '2.8.0', day: '2026-10-09', dateSource: 'store', previous: '2.7.1' },
  tracker: {
    state: 'connected',
    backend: 'glitchtip',
    issuesExamined: 3,
    issuesCap: 10,
    framesRead: 3,
    framesCached: 0,
    framesState: 'ok',
    framesError: null,
  },
  range: {
    state: 'ok',
    error: null,
    source: 'clone',
    repository: 'acme/app',
    from: { version: '2.7.1', tag: 'v2.7.1' },
    to: { version: '2.8.0', tag: 'v2.8.0' },
    total: 23,
    files: 61,
    filesTruncated: false,
    commitPaths: 'git',
    commitsTruncated: true,
    unlistedCommits: 0,
    commits: [
      {
        sha: 'a41f9c2'.padEnd(40, '0'),
        author: 'Dana K.',
        subject: 'checkout: reuse sheet controller',
        at: 1_800_000_000_000,
        files: 3,
        matchedIssues: ['9001'],
      },
      {
        sha: '7be03d1'.padEnd(40, '0'),
        author: 'Sam',
        subject: 'settings: dark icon variants',
        at: null,
        files: null,
        matchedIssues: [],
      },
    ],
  },
  suspects: [],
  limits: { issuesCap: 10, commitsPerFile: 5, tooFarDays: 28 },
  ...over,
});

test('the address: a vital and optionally a release open the panel; anything else is ignored', () => {
  assert.deepEqual(suspectsParam('#/portfolio/a1/lifecycle?suspects=crash'), {
    vital: 'crash',
    version: null,
  });
  assert.deepEqual(
    suspectsParam('#/portfolio/a1/lifecycle?range=30&suspects=tracker_crash_events&version=2.8.0'),
    {
      vital: 'tracker_crash_events',
      version: '2.8.0',
    },
  );
  assert.equal(suspectsParam('#/portfolio/a1/lifecycle?suspects=nope'), null);
  assert.equal(suspectsParam('#/portfolio/a1/lifecycle'), null);
  assert.equal(
    suspectsParam('#/portfolio/a1/lifecycle?suspects=crash&version=../x')?.version,
    null,
    'a version that is not a store version is dropped',
  );
  assert.equal(
    suspectsHref('a 1', 'crash', '2.8.0'),
    '#/portfolio/a%201/lifecycle?suspects=crash&version=2.8.0',
  );
  assert.equal(suspectsHref('a1', 'crash'), '#/portfolio/a1/lifecycle?suspects=crash');
  assert.deepEqual(suspectsParam(suspectsHref('a1', 'crash', '2.8.0')), {
    vital: 'crash',
    version: '2.8.0',
  });
});

test('the deep link picks the named release, else the newest one that went live', () => {
  const events = [
    { id: 'k:1', kind: 'release', version: '2.7.0', day: '2026-09-01', liveDay: '2026-09-01' },
    { id: 'k:2', kind: 'release', version: '2.8.0', day: '2026-10-09', liveDay: '2026-10-09' },
    { id: 'k:3', kind: 'release', version: '2.9.0', day: '2026-12-01', liveDay: '2026-12-01' },
    { id: 'k:4', kind: 'screenshots', version: null, day: '2026-10-20', liveDay: '2026-10-20' },
  ];
  assert.equal(
    eventForSuspects(events, { version: null }, '2026-10-30'),
    'k:2',
    'a release in the future has not gone live',
  );
  assert.equal(eventForSuspects(events, { version: '2.7.0' }, '2026-10-30'), 'k:1');
  assert.equal(eventForSuspects(events, { version: '9.9.9' }, '2026-10-30'), null);
  assert.equal(eventForSuspects([], { version: null }, '2026-10-30'), null);
});

test('every evidence code of the server has a sentence; none says "caused" or shows a probability', () => {
  const params: Record<string, Record<string, string | number>> = {
    time_before: { days: 3 },
    time_inside_move: { days: 2 },
    too_far: { days: 41 },
    version_split: { version: '2.8.0', against: '2.7.1' },
    tracker_volume: { events: 1940, users: 1200 },
    file_match: { matchClass: 'exact', suffix: 'a/b.swift', others: 0 },
    first_seen_in_release: { release: '2.8.0' },
    new_issues_in_release: { count: 2 },
    same_release: { version: '2.8.0' },
    issue_grew: { release: '2.8.0', before: 1, after: 6.5, days: 14 },
    issue_flat: { release: '2.8.0', before: 14, after: 14, days: 14 },
    issue_shrank: { release: '2.8.0', before: 9, after: 0.3, days: 14 },
    issue_growth_unknown: { reason: 'no_counts' },
  };
  for (const code of SUSPECT_EVIDENCE_CODES) {
    const text = evidenceText({ code, params: params[code] ?? {}, points: 0.1 });
    assert.ok(text.length > 0 && text !== code, code);
    assert.ok(!/caus(ed|e)\b/i.test(text), `${code}: ${text}`);
    assert.ok(!/probab|%/i.test(text), `${code}: ${text}`);
    assert.ok(!text.includes('{{'), `${code} has an unfilled parameter`);
  }
  assert.equal(
    evidenceText({ code: 'from_the_future', params: {}, points: 0 }),
    'from_the_future',
    'an unknown code is shown as its code',
  );
});

test('evidence wording: days are plural, users not reported are said, the file match shows its class and suffix', () => {
  assert.equal(
    evidenceText({ code: 'time_before', params: { days: 1 }, points: 0 }),
    '1 day before the move',
  );
  assert.equal(
    evidenceText({ code: 'time_before', params: { days: 5 }, points: 0 }),
    '5 days before the move',
  );
  assert.equal(
    evidenceText({ code: 'too_far', params: { days: 41 }, points: 0 }),
    'Too far: 41 days before the move',
  );
  assert.equal(
    evidenceText({ code: 'tracker_volume', params: { events: 5210 }, points: 0 }),
    '5,210 events (users are not reported)',
  );
  assert.equal(
    evidenceText({ code: 'tracker_volume', params: { events: 5210, users: 1940 }, points: 0 }),
    '5,210 events, 1,940 users',
  );
  assert.equal(
    evidenceText({
      code: 'file_match',
      params: { matchClass: 'long_suffix', suffix: 'ios/App/A.swift' },
      points: 0,
    }),
    'File match (long path ending): ios/App/A.swift',
  );
  assert.equal(classText('weird'), 'weird');
  assert.equal(pointsText(0.2), '+0.20');
  assert.equal(pointsText(0), '', 'a note adds nothing and shows nothing');
  assert.equal(scoreText(0.7), '0.70');
  assert.equal(scoreText(1), '1.00');
});

test('titles: a release, a split, an issue (the SDK’s title as it is), an event of the app', () => {
  const base = { score: 0.5, evidence: [] };
  assert.equal(
    suspectTitle({
      ...base,
      id: 'release:2.8.0',
      kind: 'release',
      release: { version: '2.8.0', day: '2026-10-09', dateSource: 'store', isMove: true },
    }),
    'Release 2.8.0 went live on Oct 9, 2026',
  );
  assert.equal(
    suspectTitle({
      ...base,
      id: 'split:2.8.0',
      kind: 'version_split',
      release: { version: '2.8.0', day: '2026-10-09', dateSource: 'store', isMove: true },
      evidence: [
        { code: 'version_split', params: { version: '2.8.0', against: '2.7.1' }, points: 0.3 },
      ],
    } as SuspectApi),
    'Version 2.8.0 does worse than 2.7.1',
  );
  assert.equal(
    suspectTitle({
      ...base,
      id: 'issue:1',
      kind: 'tracker_issue',
      issue: issue({ title: '<img src=x onerror=alert(1)>' }),
    }),
    '<img src=x onerror=alert(1)>',
    'plain text: the screen escapes it',
  );
  assert.equal(
    suspectTitle({ ...base, id: 'issue:2', kind: 'tracker_issue', issue: issue({ title: '' }) }),
    'SCAN-1',
  );
  // A lead that is a mark from outside Kiln names its source (the name and the title are text from outside).
  assert.equal(
    suspectTitle({
      ...base,
      id: 'event:c:s1:2026-10-08',
      kind: 'other',
      event: {
        id: 'c:s1:2026-10-08',
        day: '2026-10-08',
        kind: 'custom',
        label: null,
        title: 'We shipped dark mode',
        version: null,
        source: { id: 's1', name: 'Blog' },
      },
    }),
    'Blog: We shipped dark mode · Oct 8, 2026',
  );
  assert.equal(
    suspectTitle({
      ...base,
      id: 'event:c:s2:2026-10-08',
      kind: 'other',
      event: {
        id: 'c:s2:2026-10-08',
        day: '2026-10-08',
        kind: 'custom',
        label: null,
        title: null,
        version: null,
        source: { id: 's2', name: 'Website' },
      },
    }),
    'Outside Kiln: Website · Oct 8, 2026',
  );
  assert.equal(
    suspectKindText({
      kind: 'other',
      event: {
        id: 'c:s2:2026-10-08',
        day: '2026-10-08',
        kind: 'custom',
        label: null,
        title: null,
        version: null,
        source: { id: 's2', name: 'Website' },
      },
    }),
    'Outside Kiln',
  );
  assert.equal(suspectKindText({ kind: 'other' }), 'Other change');
  assert.match(
    suspectTitle({
      ...base,
      id: 'event:m:1',
      kind: 'other',
      event: {
        id: 'm:1',
        day: '2026-08-29',
        kind: 'other',
        label: null,
        title: 'New screenshots',
        version: null,
      },
    }),
    /New screenshots · Aug 29, 2026/,
  );
  assert.equal(kindText('tracker_issue'), 'Tracker issue');
});

test('the move: direction, numbers in the unit of the vital, bad or good in words, and a move that is not clear says so', () => {
  const a = api();
  assert.match(moveHeadline(a), /went higher after Oct 9, 2026/);
  assert.match(
    moveHeadline(a),
    /0\.20% → 0\.80% \(\+0\.60 pt\)/,
    'a ratio shows percentage points',
  );
  assert.deepEqual(moveTone(a), { tone: 'bad', text: 'Bad news' });
  assert.deepEqual(moveTone(api({ move: { ...a.move, bad: false } })), {
    tone: 'ok',
    text: 'Good news',
  });
  assert.deepEqual(moveTone(api({ move: { ...a.move, bad: null } })), {
    tone: 'neutral',
    text: '',
  });
  assert.equal(moveCaveat(a), '');
  assert.match(
    moveCaveat(api({ move: { ...a.move, clear: false, verdict: 'too_early' } })),
    /too early/,
  );
  assert.match(
    moveCaveat(api({ move: { ...a.move, clear: false, verdict: 'not_tested' } })),
    /compared, not tested/,
  );
  assert.match(
    moveCaveat(api({ move: { ...a.move, clear: false, verdict: 'no_clear_difference' } })),
    /no clear difference/,
  );
  assert.match(
    moveCaveat(api({ move: { ...a.move, clear: false, verdict: 'no_data' } })),
    /not clear/,
  );
  assert.match(moveHeadline(api({ move: { ...a.move, direction: 'flat' } })), /did not move/);
  assert.match(
    moveHeadline(api({ move: { ...a.move, before: { ...a.move.before, value: null } } })),
    /no numbers on both sides/,
    'a missing number is not drawn as a zero',
  );
});

test('the issue card: the top frame file and line, the file match with its class, the likely commit, users not reported', () => {
  const card = issueCard(issue());
  assert.equal(card.frame, 'Checkout/CheckoutSheet.swift:88');
  assert.equal(card.fileMatch, 'File match (exact path): Checkout/CheckoutSheet.swift');
  assert.equal(card.facts, '5,210 events · users not reported · first seen in 2.8.0');
  assert.equal(card.commits[0]?.short, 'a41f9c2');
  assert.equal(card.commits[0]?.subject, 'checkout: reuse sheet controller');
  assert.equal(card.link, 'https://tracker.example/scanner/issues/9001');
  assert.equal(card.commitsNote, '');
  const users = issueCard(issue({ users: 1 }));
  assert.match(users.facts, /1 user\b/);
});

test('the issue card says what is missing: no file in the stack, a stack not read, no file match, no commit that says it', () => {
  const noFile = issueCard(
    issue({
      frame: {
        state: 'no_file',
        file: null,
        function: null,
        line: null,
        frameCount: 6,
        unhandled: true,
      },
      fileMatch: null,
      commits: [],
      commitsState: 'not_checked',
    }),
  );
  assert.equal(noFile.frame, '');
  assert.match(noFile.frameNote, /No file in the stack/);
  assert.equal(noFile.fileMatch, '');
  const unread = issueCard(
    issue({ frame: null, fileMatch: null, commits: [], commitsState: 'not_checked' }),
  );
  assert.match(unread.frameNote, /could not be read/);
  const none = issueCard(
    issue({
      fileMatch: { class: 'none', file: null, suffix: null, segments: 0, twin: false, others: 0 },
      commits: [],
      commitsState: 'not_checked',
    }),
  );
  assert.equal(none.fileMatch, '');
  assert.match(none.fileMatchNote, /No file match/);
  const github = issueCard(issue({ commits: [], commitsState: 'unknown' }));
  assert.match(github.commitsNote, /GitHub does not say which commit/);
  const merges = issueCard(issue({ commits: [], commitsState: 'none_listed' }));
  assert.match(merges.commitsNote, /no listed commit says so/);
  const twin = issueCard(
    issue({
      fileMatch: {
        class: 'exact',
        file: 'a/B.tsx',
        suffix: 'a/B.tsx',
        segments: 2,
        twin: true,
        others: 2,
      },
    }),
  );
  assert.match(twin.fileMatchNote, /compiled file/);
  assert.match(twin.fileMatchNote, /2 other changed files match/);
});

test('a link that is not http or https is not a link', () => {
  assert.equal(issueCard(issue({ permalink: 'javascript:alert(1)' })).link, null);
  assert.equal(issueCard(issue({ permalink: null })).link, null);
  assert.equal(issueCard(issue({ permalink: 'not a url' })).link, null);
});

test('the commits of the range: highlighted when they changed a lead’s file, files unknown said and never zero', () => {
  const a = api();
  const rows = rangeRows(a);
  assert.deepEqual(
    rows.map((r) => r.matched),
    [true, false],
  );
  assert.equal(rows[0]?.filesText, '3 files');
  assert.equal(rows[1]?.filesText, 'files not known');
  assert.equal(shortSha('a41f9c2'.padEnd(40, '0')), 'a41f9c2');
  assert.equal(rangeHeadline(a), '23 commits in v2.7.1…v2.8.0');
  const notes = rangeNotes(a);
  assert.ok(notes.includes('61 files changed in the range.'));
  assert.ok(notes.includes('Showing 2 of 23 commits, newest first.'));
  assert.ok(notes.includes('Read from the local clone.'));
});

test('the range notes: a cut file list, no per commit files from GitHub, commits that could not be checked', () => {
  const cut = rangeNotes(api({ range: { ...api().range, filesTruncated: true, files: null } }));
  assert.ok(cut.some((n) => /missing file match is not final/.test(n)));
  assert.ok(
    !cut.some((n) => /files changed in the range/.test(n)),
    'an unknown file count is not shown as a number',
  );
  const github = rangeNotes(
    api({ range: { ...api().range, source: 'github', commitPaths: 'none' } }),
  );
  assert.ok(github.some((n) => /does not say which commit changed which file/.test(n)));
  assert.ok(github.some((n) => /Read from GitHub/.test(n)));
  const unlisted = rangeNotes(api({ range: { ...api().range, unlistedCommits: 2 } }));
  assert.ok(unlisted.some((n) => /2 commits could not be checked/.test(n)));
  assert.deepEqual(rangeNotes(api({ range: { ...api().range, state: 'no_repository' } })), []);
});

test('empty states: no tracker, no repository, no release link, no previous release, a limited tracker, each in words', () => {
  const none = api({
    tracker: {
      ...api().tracker,
      state: 'not_connected',
      backend: null,
      issuesExamined: 0,
      framesState: null,
    },
    range: { ...api().range, state: 'no_repository' },
  });
  const lines = missingLines(none);
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', /No error tracker is connected/);
  assert.match(lines[1] ?? '', /No repository is linked/);
  for (const state of [
    'release_not_linked',
    'no_previous_release',
    'tag_missing',
    'no_release',
    'unreadable',
  ] as const) {
    const text = rangeStateText(state);
    assert.ok(text.length > 20 && !text.includes('{{'), state);
  }
  assert.equal(rangeStateText('ok'), '');
  assert.match(rangeStateText('release_not_linked'), /Release links/);
  const limited = missingLines(api({ tracker: { ...api().tracker, framesState: 'rate_limited' } }));
  assert.match(limited[0] ?? '', /slow down/);
  assert.match(
    missingLines(api({ tracker: { ...api().tracker, framesState: 'not_supported' } }))[0] ?? '',
    /does not give stack frames/,
  );
  assert.match(
    missingLines(api({ tracker: { ...api().tracker, framesState: 'error' } }))[0] ?? '',
    /could not be asked/,
  );
  assert.match(
    missingLines(api({ tracker: { ...api().tracker, issuesExamined: 0 } }))[0] ?? '',
    /no new issue/,
  );
  assert.deepEqual(missingLines(api()), [], 'nothing missing, nothing said');
});

test('the words are in German, Spanish and French too, and the evidence needs no English', () => {
  for (const lang of ['de', 'es', 'fr']) {
    useLocale(lang);
    const text = evidenceText({ code: 'time_before', params: { days: 3 }, points: 0 });
    assert.ok(text.length > 0 && !/before the move/.test(text), `${lang}: ${text}`);
    assert.ok(moveHeadline(api()).length > 0);
    assert.match(rangeStateText('no_repository'), /\S/);
  }
  useLocale('en');
});

// ---------------------------------------------------------------------------------------------
// Growth after the release (docs/adr/0079-tracker-daily-counts.md)

const win = (from: string, to: string, calendarDays: number, perDay: number | null) => ({
  from,
  to,
  calendarDays,
  dataDays: calendarDays,
  sum: perDay === null ? 0 : perDay * calendarDays,
  perDay,
});
const growth = (over: Partial<GrowthApi> = {}): GrowthApi => ({
  state: 'grew',
  reason: null,
  release: { version: '2.8.0', day: '2026-10-09' },
  days: 3,
  before: win('2026-10-06', '2026-10-08', 3, 1),
  after: win('2026-10-10', '2026-10-12', 3, 6.5),
  daysAfter: 3,
  change: 5.5,
  confidence: 0.99,
  caveats: ['small_numbers'],
  series: [
    { day: '2026-10-06', events: 1 },
    { day: '2026-10-07', events: 1 },
    { day: '2026-10-08', events: 1 },
    { day: '2026-10-09', events: 40 },
    { day: '2026-10-10', events: 6 },
    { day: '2026-10-11', events: 7 },
    { day: '2026-10-12', events: 6 },
  ],
  ...over,
});

test('the issue card says in words whether the issue grew after the release, with the two rates and the release', () => {
  const g = growthView(growth());
  assert.ok(g);
  assert.equal(g.state, 'grew');
  assert.equal(g.tone, 'bad');
  assert.equal(g.title, 'Grew after the release');
  assert.match(g.detail, /1 a day over 3 days before/);
  assert.match(g.detail, /6\.5 a day over 3 days after/);
  assert.match(g.detail, /release 2\.8\.0/);
  assert.match(g.note, /Small numbers/);
  assert.ok(!/caus(ed|e)\b|probab|%/i.test(`${g.title} ${g.detail} ${g.note}`));
  assert.equal(growthView(growth({ state: 'shrank' }))?.tone, 'ok');
  assert.equal(growthView(growth({ state: 'flat' }))?.tone, 'neutral');
  assert.equal(growthView(undefined), null, 'an older server says nothing: nothing is drawn');
  assert.equal(issueCard(issue({ growth: growth() })).growth?.state, 'grew');
  assert.equal(issueCard(issue()).growth, null);
});

test('the bars leave the release day out of both sides, show a day that was not read as no bar, and scale to the tallest day', () => {
  const g = growth({
    series: [
      { day: '2026-10-06', events: 2 },
      { day: '2026-10-08', events: 4 },
      { day: '2026-10-09', events: 40 },
      { day: '2026-10-10', events: 8 },
    ],
  });
  const { bars, releaseIndex } = growthBars(g);
  assert.deepEqual(
    bars.map((b) => [b.day, b.after]),
    [
      ['2026-10-06', false],
      ['2026-10-08', false],
      ['2026-10-09', false],
      ['2026-10-10', true],
    ],
    '2026-10-07 was not read: no bar',
  );
  assert.equal(releaseIndex, 2);
  assert.equal(Math.max(...bars.map((b) => b.height)), 1);
  assert.equal(growthBars(growth({ series: [] })).bars.length, 0);
});

test('no answer: the reason is said in words and nothing is drawn', () => {
  for (const reason of [
    'no_counts',
    'no_before',
    'no_after',
    'too_early',
    'gaps',
    'no_release',
    'not_available',
  ]) {
    const text = growthReasonText(reason);
    assert.ok(text.length > 10 && !text.includes('{{'), reason);
    const g = growthView({ state: 'not_enough_data', reason });
    assert.equal(g?.title, 'Not enough data to say if it grew');
    assert.equal(g?.detail, text);
    assert.deepEqual(g?.bars, []);
  }
  assert.equal(growthReasonText('from_the_future'), 'from_the_future');
});

test('the panel says when the tracker gives no events per day, or when reading them failed', () => {
  const base = api();
  const counts = (
    state: 'ok' | 'not_available' | 'failed' | null,
    lastError: string | null = null,
  ) =>
    missingLines(
      api({ tracker: { ...base.tracker, dailyCounts: { state, lastReadAt: null, lastError } } }),
    );
  assert.deepEqual(counts('ok'), []);
  assert.deepEqual(counts(null), []);
  assert.match(counts('not_available')[0] ?? '', /gives no events per day/);
  assert.match(counts('failed', 'tracker_rate_limited')[0] ?? '', /tracker_rate_limited/);
  assert.deepEqual(missingLines(base), [], 'an older server: nothing said');
});

test('the growth words are in German, Spanish and French too', () => {
  for (const lang of ['de', 'es', 'fr']) {
    useLocale(lang);
    const g = growthView(growth());
    assert.ok(g && g.title !== 'Grew after the release' && !g.detail.includes('{{'), lang);
    assert.ok(!/ a day over /.test(g?.detail ?? ''), lang);
    const e = evidenceText({
      code: 'issue_grew',
      params: { release: '2.8.0', before: 1, after: 6.5, days: 14 },
      points: 0.1,
    });
    assert.ok(e.length > 0 && !/grew after/i.test(e) && !e.includes('{{'), `${lang}: ${e}`);
    assert.ok(
      growthReasonText('no_counts') !== 'no daily count is stored for this issue yet',
      lang,
    );
    assert.match(
      missingLines(
        api({
          tracker: {
            ...api().tracker,
            dailyCounts: { state: 'not_available', lastReadAt: null, lastError: null },
          },
        }),
      )[0] ?? '',
      /\S/,
    );
  }
  useLocale('en');
});
