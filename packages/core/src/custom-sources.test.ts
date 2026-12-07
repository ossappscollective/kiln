import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CUSTOM_LIMITS,
  CUSTOM_WINDOW_DAYS,
  checkConfig,
  cleanMark,
  cleanText,
  cleanUrl,
  clusterByDay,
  commitQualifies,
  compileSubjectFilter,
  csvColumns,
  csvRowToInput,
  customEventId,
  customEvents,
  defaultWatchFor,
  isFinalDay,
  normalisePathPrefix,
  parseCustomEventId,
  pathMatches,
  planMarks,
  planSync,
} from './custom-sources.ts';
import { mergeEvents } from './timeline-events.ts';
import { planWatches, watchRules } from './watches.ts';

const source = {
  id: 's1',
  name: 'Website',
  type: 'git_path' as const,
  shape: 'marks' as const,
  colour: 'c2' as const,
  lane: null,
  watch: false,
};

test('the window: a first sync and a forced refresh read everything, an incremental one starts before the last sync', () => {
  assert.deepEqual(planSync({ type: 'git_path', windowDays: 7, lastDay: null, force: false }), {
    mode: 'full',
    from: null,
  });
  assert.deepEqual(
    planSync({ type: 'git_path', windowDays: 7, lastDay: '2026-11-20', force: true }),
    { mode: 'full', from: null },
  );
  // From the window before the last sync: a gap in syncing is covered (everything since lastDay) and the rewritable days are read again.
  assert.deepEqual(
    planSync({ type: 'git_path', windowDays: 7, lastDay: '2026-11-20', force: false }),
    { mode: 'window', from: '2026-11-13' },
  );
  assert.deepEqual(planSync({ type: 'feed', windowDays: 3, lastDay: '2026-11-20', force: false }), {
    mode: 'window',
    from: '2026-11-17',
  });
  // Ingest is pushed in: nothing to read, even when forced.
  assert.deepEqual(planSync({ type: 'ingest', windowDays: 0, lastDay: null, force: true }), {
    mode: 'none',
    from: null,
  });
  // A window is clamped.
  assert.deepEqual(
    planSync({ type: 'feed', windowDays: 400, lastDay: '2026-11-30', force: false }),
    {
      mode: 'window',
      from: '2026-10-31',
    },
  );
  assert.deepEqual(CUSTOM_WINDOW_DAYS, { git_path: 7, feed: 3, ingest: 0, json_url: 0 });
});

test('older than the window is final, a full read is not', () => {
  const window = { mode: 'window', from: '2026-11-13' } as const;
  assert.equal(isFinalDay('2026-11-12', window), true);
  assert.equal(isFinalDay('2026-11-13', window), false);
  assert.equal(isFinalDay('2020-01-01', { mode: 'full', from: null }), false);
});

const incoming = (ref: string, day: string, title: string | null = null) => ({
  ref,
  day,
  at: null,
  title,
  url: null,
  label: null,
});

test('marks: new ones are inserted whatever their age, stored ones are rewritten only inside the window, old stored ones are left alone', () => {
  const plan = planMarks({
    stored: [
      { ref: 'old', day: '2026-10-01', deleted: false },
      { ref: 'recent', day: '2026-11-15', deleted: false },
    ],
    incoming: [
      incoming('old', '2026-10-01', 'edited upstream'),
      incoming('recent', '2026-11-15', 'edited'),
      incoming('ancient', '2026-01-01', 'an old item seen for the first time'),
      incoming('recent', '2026-11-15', 'duplicate in the same read'),
    ],
    plan: { mode: 'window', from: '2026-11-13' },
    reconcile: false,
  });
  assert.deepEqual(
    plan.insert.map((m) => m.ref),
    ['ancient'],
  );
  assert.deepEqual(
    plan.update.map((m) => m.ref),
    ['recent'],
  );
  assert.equal(plan.untouched, 1);
  assert.deepEqual(plan.gone, []);
});

test('marks: a mark a person deleted is never rewritten, a rewritten git history drops the window rows it no longer has', () => {
  const plan = planMarks({
    stored: [
      { ref: 'a', day: '2026-11-20', deleted: true },
      { ref: 'b', day: '2026-11-20', deleted: false },
      { ref: 'c', day: '2026-11-21', deleted: false },
      { ref: 'final', day: '2026-09-01', deleted: false },
    ],
    incoming: [incoming('a', '2026-11-20'), incoming('c', '2026-11-21')],
    plan: { mode: 'window', from: '2026-11-13' },
    reconcile: true,
  });
  assert.equal(plan.update.length, 1);
  assert.equal(plan.untouched, 1);
  // `b` was in the window and is gone (rewritten away); `final` is older than the window and is never judged.
  assert.deepEqual(plan.gone, ['b']);
  // A feed does not reconcile: a feed drops old items from its list.
  assert.deepEqual(
    planMarks({
      stored: [{ ref: 'b', day: '2026-11-20', deleted: false }],
      incoming: [],
      plan: { mode: 'window', from: '2026-11-13' },
      reconcile: false,
    }).gone,
    [],
  );
});

test('path prefixes name a folder, never a prefix of another folder', () => {
  assert.equal(normalisePathPrefix('docs-site'), 'docs-site/');
  assert.equal(normalisePathPrefix('./docs-site/'), 'docs-site/');
  assert.equal(normalisePathPrefix('apps/web/site'), 'apps/web/site/');
  for (const bad of ['', '/etc', '../x', 'a/../b', 'a\\b', '.git/x', 'a//b', 'a/*', 'x\0y'])
    assert.equal(normalisePathPrefix(bad), null, bad);
  assert.equal(pathMatches('docs-site/a.md', ['docs-site/']), true);
  assert.equal(pathMatches('docs-site-old/a.md', ['docs-site/']), false);
  assert.equal(pathMatches('README.md', ['docs-site/', 'site/']), false);
});

test('the subject filter: a pattern on the subject, nothing nested, nothing long', () => {
  const f = compileSubjectFilter('^\\w+\\(website\\)');
  assert.equal(f.ok, true);
  if (f.ok) {
    assert.equal(f.test('feat(website): new pricing page'), true);
    assert.equal(f.test('FIX(Website): typo'), true);
    assert.equal(f.test('fix(app): crash'), false);
  }
  for (const bad of ['', '(a+)+$', '(.*)*x', '[', 'x'.repeat(201)])
    assert.equal(compileSubjectFilter(bad).ok, false, bad);
  // Only the start of a subject is tested, so a long subject cannot make the test slow.
  const long = compileSubjectFilter('website$');
  assert.equal(long.ok && long.test(`${'x'.repeat(CUSTOM_LIMITS.subjectSample)}website`), false);
});

test('a commit belongs to a git source when it passes the paths AND the filter (when both are given)', () => {
  const both = { paths: ['docs-site/'], subjectFilter: '^feat' };
  assert.equal(commitQualifies({ files: ['docs-site/a.md'], subject: 'feat: x' }, both), true);
  assert.equal(commitQualifies({ files: ['docs-site/a.md'], subject: 'fix: x' }, both), false);
  assert.equal(commitQualifies({ files: ['src/a.ts'], subject: 'feat: x' }, both), false);
  const pathsOnly = { paths: ['docs-site/'], subjectFilter: null };
  assert.equal(
    commitQualifies({ files: ['docs-site/a.md', 'src/a.ts'], subject: 'x' }, pathsOnly),
    true,
  );
  const subjectOnly = { paths: [], subjectFilter: '^\\w+\\(website\\)' };
  assert.equal(
    commitQualifies({ files: ['anything'], subject: 'feat(website): x' }, subjectOnly),
    true,
  );
  assert.equal(
    commitQualifies({ files: ['anything'], subject: 'feat(app): x' }, subjectOnly),
    false,
  );
  // A source that already applied the paths (git's pathspec, GitHub's `path`) says `files: null`: only the subject is tested.
  assert.equal(commitQualifies({ files: null, subject: 'fix: x' }, both), false);
  assert.equal(commitQualifies({ files: null, subject: 'feat: x' }, both), true);
  assert.equal(commitQualifies({ files: null, subject: 'x' }, pathsOnly), true);
  // Neither: nothing belongs (a config the checker refuses anyway).
  assert.equal(
    commitQualifies({ files: ['a'], subject: 'x' }, { paths: [], subjectFilter: null }),
    false,
  );
});

test('config: a git source needs paths or a filter, a feed an https URL without credentials, ingest has none', () => {
  assert.deepEqual(
    checkConfig('git_path', { paths: ['docs-site', 'docs-site/'], branch: 'main' }),
    {
      ok: true,
      config: { repositoryId: null, paths: ['docs-site/'], branch: 'main', subjectFilter: null },
    },
  );
  assert.deepEqual(checkConfig('git_path', {}), {
    ok: false,
    issues: [{ path: 'paths', code: 'paths_or_filter_needed' }],
  });
  assert.deepEqual(checkConfig('git_path', { paths: ['../x'], subjectFilter: '(' }), {
    ok: false,
    issues: [
      { path: 'paths.0', code: 'invalid_path' },
      { path: 'subjectFilter', code: 'invalid_pattern' },
    ],
  });
  assert.equal(checkConfig('git_path', { subjectFilter: '^x', branch: 'a..b' }).ok, false);
  assert.equal(checkConfig('git_path', { subjectFilter: '^\\w+\\(website\\)' }).ok, true);
  assert.deepEqual(checkConfig('feed', { url: ' https://example.com/feed.xml ' }), {
    ok: true,
    config: { url: 'https://example.com/feed.xml' },
  });
  for (const bad of [
    '',
    'ftp://x/feed',
    'http://example.com/feed',
    'not a url',
    'https://u:p@example.com/feed',
  ])
    assert.equal(checkConfig('feed', { url: bad }).ok, false, bad);
  assert.deepEqual(checkConfig('ingest', { anything: 1 }), { ok: true, config: {} });
});

test('text from outside: control characters out, cut, never markup interpreted; links are http(s) only', () => {
  assert.equal(cleanText('  a\u0000b\n\tc  ', 10), 'a b c');
  assert.equal(cleanText('x'.repeat(300), 200)?.length, 200);
  assert.equal(cleanText('   ', 10), null);
  assert.equal(cleanText(5, 10), null);
  // Markup is data: kept as text for the screen to escape.
  assert.equal(cleanText('<img src=x onerror=alert(1)>', 100), '<img src=x onerror=alert(1)>');
  assert.equal(cleanUrl('https://example.com/p?a=1'), 'https://example.com/p?a=1');
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,x',
    'https://u:p@example.com/',
    '/relative',
    '',
  ])
    assert.equal(cleanUrl(bad), null, bad);
});

test('a mark: a title and a day or a timestamp; the day of a person wins; the future and the year 1999 are refused', () => {
  const today = '2026-11-30';
  assert.deepEqual(cleanMark({ title: 'New post', day: '2026-11-20', externalId: 'p1' }, today), {
    ok: true,
    mark: { day: '2026-11-20', at: null, title: 'New post', url: null, label: null, ref: 'p1' },
  });
  const ts = Date.parse('2026-11-20T23:30:00-05:00');
  const both = cleanMark(
    { title: 't', day: '2026-11-20', timestamp: '2026-11-20T23:30:00-05:00' },
    today,
  );
  assert.ok(both.ok && both.mark.day === '2026-11-20' && both.mark.at === ts);
  const onlyTs = cleanMark({ title: 't', timestamp: ts }, today);
  assert.ok(onlyTs.ok && onlyTs.mark.day === '2026-11-21', 'the UTC day of the moment');
  assert.deepEqual(cleanMark({ day: '2026-11-20' }, today), { ok: false, issue: 'title_required' });
  assert.deepEqual(cleanMark({ title: 't' }, today), { ok: false, issue: 'day_required' });
  assert.deepEqual(cleanMark({ title: 't', day: '2026-02-30' }, today), {
    ok: false,
    issue: 'invalid_day',
  });
  assert.deepEqual(cleanMark({ title: 't', day: '2026-12-15' }, today), {
    ok: false,
    issue: 'invalid_day',
  });
  assert.deepEqual(cleanMark({ title: 't', day: '1999-12-31' }, today), {
    ok: false,
    issue: 'invalid_day',
  });
  assert.deepEqual(cleanMark({ title: 't', timestamp: 'yesterday' }, today), {
    ok: false,
    issue: 'invalid_timestamp',
  });
  assert.equal(cleanMark({ title: 't', day: '2026-12-01' }, today).ok, true, 'a time zone ahead');
  const withLink = cleanMark(
    { title: 't', day: '2026-11-20', url: 'javascript:1', kind: 'post' },
    today,
  );
  assert.ok(withLink.ok && withLink.mark.url === null && withLink.mark.label === 'post');
});

test('csv: the columns are found by name, a file needs a title and a day or a timestamp', () => {
  const columns = csvColumns(['Date', 'Title', 'Link', 'Kind', 'External ID', 'Unknown']);
  assert.ok(columns);
  assert.deepEqual(
    csvRowToInput(['2026-11-20', 'Hello', 'https://x.test/1', 'post', 'p1', 'ignored'], columns),
    { day: '2026-11-20', title: 'Hello', url: 'https://x.test/1', kind: 'post', externalId: 'p1' },
  );
  assert.equal(csvColumns(['title']), null);
  assert.equal(csvColumns(['date']), null);
  const ts = csvColumns(['title', 'timestamp']);
  assert.ok(ts);
  assert.deepEqual(csvRowToInput(['t', '1700000000000'], ts), {
    title: 't',
    timestamp: 1700000000000,
  });
});

test('same-day marks of one source are one event with a count; the key is <sourceId>:<day>', () => {
  const marks = [
    { day: '2026-11-20', at: 3000, ref: 'b', title: null, url: null, label: null },
    { day: '2026-11-20', at: 1000, ref: 'a', title: null, url: null, label: null },
    { day: '2026-11-22', at: null, ref: 'c', title: null, url: null, label: null },
  ];
  const clusters = clusterByDay('s1', marks);
  assert.deepEqual(
    clusters.map((c) => [c.key, c.count, c.marks.map((m) => m.ref)]),
    [
      ['s1:2026-11-20', 2, ['a', 'b']],
      ['s1:2026-11-22', 1, ['c']],
    ],
  );
  const events = customEvents(source, marks);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.id, 'c:s1:2026-11-20');
  assert.equal(events[0]?.kind, 'custom');
  assert.equal(events[0]?.origin, 'custom');
  assert.equal(events[0]?.title, null, 'a git mark has no stored title');
  assert.equal(events[0]?.custom?.count, 2);
  assert.equal(events[0]?.custom?.outside, true);
  assert.equal(events[0]?.custom?.lane, 'Website');
  assert.deepEqual(parseCustomEventId(customEventId('s1', '2026-11-20')), {
    sourceId: 's1',
    day: '2026-11-20',
  });
  assert.equal(parseCustomEventId('m:abc'), null);
});

test('two sources never merge, and no day means no event (null is not zero)', () => {
  const a = customEvents({ ...source, id: 'a', name: 'A' }, [
    { day: '2026-11-20', at: null, ref: '1', title: 'one', url: null, label: null },
  ]);
  const b = customEvents({ ...source, id: 'b', name: 'B', type: 'ingest' }, [
    { day: '2026-11-20', at: null, ref: '1', title: 'two', url: null, label: null },
  ]);
  const merged = mergeEvents([a, b]);
  assert.equal(merged.length, 2);
  assert.deepEqual(customEvents(source, []), []);
});

test('watch defaults: on for ingest, off for git and feed; the rule is an overlap and the source decides the watch', () => {
  assert.equal(defaultWatchFor('ingest'), true);
  assert.equal(defaultWatchFor('git_path'), false);
  assert.equal(defaultWatchFor('feed'), false);
  assert.deepEqual(watchRules.custom, { watch: false, overlap: true });
  const marks = [{ day: '2026-11-20', at: null, ref: '1', title: 'post', url: null, label: null }];
  const input = (watch: boolean) =>
    customEvents({ ...source, watch }, marks).map((e) => ({
      id: e.id,
      day: e.day,
      kind: e.kind,
      title: e.title,
      watch: e.custom?.watch,
    }));
  const plan = (watch: boolean) =>
    planWatches({ events: input(watch), existing: [], today: '2026-11-25' });
  assert.equal(plan(false).create.length, 0);
  const on = plan(true);
  assert.equal(on.create.length, 1);
  assert.equal(on.create[0]?.subjects[0]?.key, 'c:s1:2026-11-20');
  assert.equal(on.create[0]?.subjects[0]?.kind, 'custom');
});
