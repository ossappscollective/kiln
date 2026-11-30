import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CUSTOM_ERROR_CODES, type CustomEventInfo } from '@kiln/core';
import { useLocale } from '../i18n/test-setup.ts';
import {
  type CustomImportApi,
  type CustomMarkApi,
  type CustomSourceApi,
  type CustomTestApi,
  colourVar,
  createBody,
  csvIssueText,
  customEventText,
  customLeadText,
  emptyForm,
  emptyMarkForm,
  errorText,
  formDirty,
  formFromSource,
  formProblems,
  formValid,
  importView,
  ingestCurl,
  ingestUrl,
  isHasMarks,
  markEditable,
  markLink,
  markPatch,
  markProblems,
  markTitle,
  nextReadText,
  patchBody,
  pushedSources,
  serverProblems,
  sourceColour,
  sourceStatus,
  testBody,
  testFailureText,
  testReady,
  testView,
  titlesNote,
  viaText,
} from './custom-sources.ts';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

const source = (over: Partial<CustomSourceApi> = {}): CustomSourceApi => ({
  id: 's1',
  appId: 'a1',
  name: 'Website',
  type: 'git_path',
  shape: 'marks',
  config: { repositoryId: null, paths: ['docs-site/'], branch: null, subjectFilter: null },
  watch: false,
  colour: null,
  lane: null,
  enabled: true,
  windowDays: 7,
  polled: true,
  lastSyncAt: NOW - 3 * 3_600_000,
  lastErrorCode: null,
  truncated: false,
  marks: { total: 12, live: 12 },
  next: { mode: 'window', from: '2026-11-23' },
  createdAt: 1,
  updatedAt: 2,
  ...over,
});

const mark = (over: Partial<CustomMarkApi> = {}): CustomMarkApi => ({
  id: 'm1',
  sourceId: 's1',
  day: '2026-11-20',
  at: null,
  ref: null,
  title: 'We shipped dark mode',
  titleSource: 'stored',
  url: 'https://example.com/p/1',
  label: 'post',
  via: 'ingest',
  deleted: false,
  fetchedAt: null,
  ...over,
});

test('a link from outside is only ever http or https without a credential', () => {
  assert.equal(markLink('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(markLink('http://example.com/a'), 'http://example.com/a');
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com',
    'https://user:pass@example.com/',
    '//example.com',
    'not a url',
    '',
    null,
    undefined,
  ])
    assert.equal(markLink(bad), null, String(bad));
});

test('the colour of a source: its own token, else one by its place in the list; a value that is not a token never reaches a style', () => {
  assert.equal(sourceColour('c3', 0), 'c3');
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) => sourceColour(null, i)),
    ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c1', 'c2'],
  );
  assert.equal(sourceColour('expression(alert(1))', 1), 'c2');
  assert.equal(colourVar('c6'), 'var(--src6)');
});

test('the state of a source in words: reading, off, failing, waiting, pushed in; the facts and the next read', () => {
  const read = sourceStatus(source(), NOW);
  assert.equal(read.label, 'Reading');
  assert.equal(read.tone, 'ok');
  assert.ok(read.facts.includes('12 marks'));
  assert.ok(read.facts.some((f) => /Last good read/.test(f)));
  assert.ok(read.facts.includes('Reads the last 7 days again'));
  assert.ok(read.facts.some((f) => /Next read starts from .*23/.test(f)));
  assert.equal(read.error, null);
  assert.equal(read.cut, null);

  const off = sourceStatus(source({ enabled: false }), NOW);
  assert.equal(off.label, 'Off');
  assert.ok(off.facts.includes('Not read'));

  const failing = sourceStatus(source({ lastErrorCode: 'feed_blocked' }), NOW);
  assert.equal(failing.label, 'Failing');
  assert.equal(failing.tone, 'bad');
  assert.match(failing.error ?? '', /not allowed/);

  const waiting = sourceStatus(
    source({ lastSyncAt: null, next: { mode: 'full', from: null } }),
    NOW,
  );
  assert.equal(waiting.label, 'Waiting for the first read');
  assert.ok(waiting.facts.includes('Never read'));
  assert.ok(waiting.facts.includes('Next read: the whole history'));

  const pushed = sourceStatus(
    source({
      type: 'ingest',
      polled: false,
      windowDays: 0,
      lastSyncAt: null,
      next: { mode: 'none', from: null },
      marks: { total: 5, live: 3 },
    }),
    NOW,
  );
  assert.equal(pushed.label, 'Pushed in');
  assert.ok(pushed.facts.includes('3 marks, 2 hidden'));
  assert.ok(pushed.facts.includes('Marks are pushed in: nothing is read'));
  assert.ok(
    !pushed.facts.some((f) => /Last good read|Never read/.test(f)),
    'a pushed source has no read to report',
  );
});

test('a source cut by a cap says so, with the cap', () => {
  assert.equal(
    sourceStatus(source({ truncated: true }), NOW).cut,
    'The first read was cut at the newest 5,000 commits.',
  );
  assert.equal(
    sourceStatus(source({ type: 'feed', truncated: true }), NOW).cut,
    'The feed was cut at 200 items.',
  );
  assert.equal(nextReadText(source({ polled: true, enabled: false })), 'Not read');
});

test('every read failure code has a sentence of our own, and an unknown code is never shown raw', () => {
  for (const code of CUSTOM_ERROR_CODES) {
    const text = errorText(code);
    assert.notEqual(text, 'The source could not be read.', `${code} has its own sentence`);
    assert.doesNotMatch(text, /sources:|\{\{|_/, code);
  }
  assert.equal(errorText('from_the_future'), 'The source could not be read.');
  assert.equal(errorText(null), 'The source could not be read.');
});

test('the wizard form starts from the type: the watch default, the window, one empty folder', () => {
  const git = emptyForm('git_path');
  assert.equal(git.watch, false, 'git is noisy: off');
  assert.equal(git.windowDays, '7');
  assert.deepEqual(git.paths, ['']);
  assert.equal(emptyForm('feed').watch, false);
  assert.equal(emptyForm('feed').windowDays, '3');
  const pushed = emptyForm('ingest');
  assert.equal(pushed.watch, true, 'pushed marks are on purpose and rare: on');
  assert.equal(pushed.windowDays, '0');
});

test('validation: a name, folders as the core normalises them, a filter that compiles, an https address, the window', () => {
  const git = { ...emptyForm('git_path'), name: 'Website' };
  assert.equal(formValid(git), false, 'a folder or a filter is needed');
  assert.match(formProblems(git).paths ?? '', /at least one folder or a subject filter/);
  assert.equal(formValid({ ...git, paths: ['docs-site'] }), true);
  assert.equal(
    formValid({ ...git, paths: ['', ''], subjectFilter: '^\\w+\\(website\\)' }),
    true,
    'a filter alone is the fallback',
  );
  assert.match(
    formProblems({ ...git, paths: ['../etc'] })['paths.0'] ?? '',
    /path inside the repository/,
  );
  assert.match(
    formProblems({ ...git, paths: ['/abs'] })['paths.0'] ?? '',
    /path inside the repository/,
  );
  assert.match(
    formProblems({ ...git, paths: ['a'], subjectFilter: '(' }).subjectFilter ?? '',
    /not accepted/,
  );
  assert.match(
    formProblems({ ...git, paths: ['a'], subjectFilter: '(a+)+$' }).subjectFilter ?? '',
    /not accepted/,
    'a nested repeat is refused',
  );
  assert.match(
    formProblems({ ...git, paths: ['a'], subjectFilter: 'x'.repeat(201) }).subjectFilter ?? '',
    /too long/,
  );
  assert.match(
    formProblems({ ...git, paths: ['a'], branch: 'bad..branch' }).branch ?? '',
    /branch name/,
  );
  assert.match(formProblems({ ...git, name: '  ', paths: ['a'] }).name ?? '', /name/);
  assert.match(formProblems({ ...git, name: 'x'.repeat(61), paths: ['a'] }).name ?? '', /too long/);
  assert.match(
    formProblems({ ...git, paths: ['a'], windowDays: '31' }).windowDays ?? '',
    /0 to 30/,
  );
  assert.match(
    formProblems({ ...git, paths: ['a'], windowDays: '1.5' }).windowDays ?? '',
    /0 to 30/,
  );

  const feed = { ...emptyForm('feed'), name: 'Blog' };
  assert.match(formProblems(feed).url ?? '', /https/);
  assert.match(
    formProblems({ ...feed, url: 'http://example.com/feed.xml' }).url ?? '',
    /https/,
    'https only',
  );
  assert.match(
    formProblems({ ...feed, url: 'https://u:p@example.com/feed.xml' }).url ?? '',
    /user name or a password/,
  );
  assert.equal(formValid({ ...feed, url: 'https://example.com/feed.xml' }), true);

  assert.equal(
    formValid({ ...emptyForm('ingest'), name: 'Posts' }),
    true,
    'a pushed-in source needs a name only',
  );
});

test('the request bodies: the config as the API takes it, empty fields as null, no window for a pushed-in source', () => {
  const form = {
    ...emptyForm('git_path'),
    name: ' Website ',
    paths: ['docs-site', '  ', 'blog/'],
    branch: ' ',
    subjectFilter: '',
    repositoryId: 'r2',
    colour: 'c2' as const,
    lane: ' Web ',
    watch: true,
    windowDays: '5',
  };
  assert.deepEqual(createBody(form), {
    name: 'Website',
    type: 'git_path',
    config: {
      repositoryId: 'r2',
      paths: ['docs-site', 'blog/'],
      branch: null,
      subjectFilter: null,
    },
    watch: true,
    colour: 'c2',
    lane: 'Web',
    windowDays: 5,
  });
  assert.deepEqual(testBody(form), { type: 'git_path', config: createBody(form).config });
  assert.deepEqual(createBody({ ...emptyForm('ingest'), name: 'Posts' }), {
    name: 'Posts',
    type: 'ingest',
    config: {},
    watch: true,
    colour: null,
    lane: null,
  });
  assert.deepEqual(testBody({ ...emptyForm('feed'), url: ' https://example.com/f.xml ' }), {
    type: 'feed',
    config: { url: 'https://example.com/f.xml' },
  });
  assert.equal(
    testReady({ ...emptyForm('feed'), url: 'https://example.com/f.xml' }),
    true,
    'the name does not matter to a dry run',
  );
  assert.equal(testReady(emptyForm('feed')), false);
  assert.equal(testReady({ ...emptyForm('git_path'), paths: ['docs'] }), true);
  assert.equal(testReady(emptyForm('git_path')), false);
});

test('editing sends only what changed; a new config is the only change that restarts a read', () => {
  const s = source();
  const form = formFromSource(s);
  assert.deepEqual(patchBody(form, s), {});
  assert.equal(formDirty(form, s), false);
  assert.deepEqual(patchBody({ ...form, name: 'Docs' }, s), { name: 'Docs' });
  assert.deepEqual(patchBody({ ...form, watch: true, colour: 'c4', lane: 'Site' }, s), {
    watch: true,
    colour: 'c4',
    lane: 'Site',
  });
  assert.deepEqual(patchBody({ ...form, lane: '' }, source({ lane: 'Site' })), { lane: null });
  assert.deepEqual(patchBody({ ...form, windowDays: '10' }, s), { windowDays: 10 });
  assert.deepEqual(patchBody({ ...form, paths: ['docs-site/', 'blog/'] }, s), {
    config: {
      repositoryId: null,
      paths: ['docs-site/', 'blog/'],
      branch: null,
      subjectFilter: null,
    },
  });
  assert.equal(formDirty({ ...form, name: 'x' }, s), true);
});

test('the server’s field problems (config.paths.0, config.url, name) become the sentences of the form', () => {
  const problems = serverProblems({
    issues: [
      { path: 'config.paths.0', message: 'invalid_path' },
      { path: 'config.url', message: 'url_has_credentials' },
      { path: 'name', message: 'a code nobody knows' },
      { path: 'config.paths', message: 'paths_or_filter_needed' },
    ],
  });
  assert.match(problems['paths.0'] ?? '', /path inside the repository/);
  assert.match(problems.url ?? '', /user name or a password/);
  assert.equal(problems.name, 'This field is not valid.');
  assert.match(problems.paths ?? '', /at least one folder/);
  assert.deepEqual(serverProblems(undefined), {});
  assert.deepEqual(serverProblems({ issues: 'x' }), {});
});

test('the dry run in words: the count, the newest days with their titles, the cap, where git was read from, commits left out', () => {
  const git: CustomTestApi = {
    type: 'git_path',
    count: 42,
    sample: [
      { day: '2026-11-20', title: 'docs(website): dark mode', url: null, ref: 'a1' },
      { day: '2026-11-19', title: null, url: null, ref: 'a2' },
    ],
    truncated: true,
    cap: 300,
    source: 'github',
    feedTitle: null,
    unknown: 2,
  };
  const v = testView(git);
  assert.equal(v.headline, 'A first read would store 42 commits.');
  assert.equal(v.rows[0]?.title, 'docs(website): dark mode');
  assert.equal(v.rows[1]?.title, 'No title', 'a missing title is said, never blank');
  assert.ok(v.notes.some((n) => /cut at 300/.test(n)));
  assert.ok(v.notes.some((n) => /GitHub, which is less exact/.test(n)));
  assert.ok(v.notes.some((n) => /2 commits could not be judged/.test(n)));
  assert.ok(
    v.notes.some((n) => /does not store commit text/.test(n)),
    'the titles were read now, not stored',
  );
  assert.deepEqual(
    testView({ ...git, source: 'clone', truncated: false, cap: null, unknown: 0 }).notes,
    [
      'Read from the local clone of the repository.',
      'These titles were read now to show you. Kiln does not store commit text.',
    ],
  );
  assert.equal(
    testView({ ...git, count: 0, sample: [] }).headline,
    'No commit matches these folders and this filter.',
  );

  const feed = testView({
    type: 'feed',
    count: 1,
    sample: [{ day: '2026-11-20', title: 'Post', url: 'javascript:alert(1)', ref: 'g' }],
    truncated: false,
    cap: null,
    source: null,
    feedTitle: 'My blog',
    unknown: 0,
  });
  assert.equal(feed.headline, 'A first read would store 1 item.');
  assert.equal(feed.rows[0]?.url, null, 'a link that is not http(s) is dropped');
  assert.deepEqual(feed.notes, ['Feed title: My blog']);
});

test('a failed dry run says why in a sentence of ours, from the reason the server sends', () => {
  assert.match(testFailureText({ reason: 'feed_not_a_feed' }) ?? '', /RSS or Atom/);
  assert.match(testFailureText({ reason: 'repository_unreadable' }) ?? '', /could not be read/);
  assert.equal(testFailureText({}), null);
  assert.equal(testFailureText(undefined), null);
});

test('deleting an ingest source that holds marks is refused with has_marks; nothing else is', () => {
  assert.equal(isHasMarks({ status: 409, code: 'has_marks' }), true);
  assert.equal(isHasMarks({ status: 409, code: 'source_disabled' }), false);
  assert.equal(isHasMarks({ status: 404, code: 'has_marks' }), false);
});

test('how to feed a pushed-in source: the address, a call with a placeholder token, never a real one', () => {
  const url = ingestUrl('https://kiln.example.com/', 'w 1', 'a1', 's1');
  assert.equal(
    url,
    'https://kiln.example.com/api/workspaces/w%201/apps/a1/custom-sources/s1/ingest',
  );
  const curl = ingestCurl(url, '2026-11-30');
  assert.match(curl, /^curl -X POST "https:\/\/kiln\.example\.com\//);
  assert.match(curl, /Authorization: Bearer \$KILN_TOKEN/);
  assert.match(curl, /"day":"2026-11-30"/);
  assert.doesNotMatch(curl, /kiln_[A-Za-z0-9]/, 'no token value');
});

test('a mark by hand: the same limits as the server, a link only when it is http(s), empty optional fields cleared on edit', () => {
  const today = '2026-11-30';
  assert.deepEqual(markProblems(emptyMarkForm(today), today), { title: 'A mark needs a title.' });
  const ok = { title: ' Dark mode ', day: '2026-11-20', url: '', kind: '' };
  assert.deepEqual(markProblems(ok, today), {});
  assert.match(markProblems({ ...ok, day: '1999-12-31' }, today).day ?? '', /not valid/);
  assert.match(
    markProblems({ ...ok, day: '2026-12-02' }, today).day ?? '',
    /not valid/,
    'tomorrow is the latest',
  );
  assert.deepEqual(
    markProblems({ ...ok, day: '2026-12-01' }, today),
    {},
    'tomorrow is allowed (a time zone)',
  );
  assert.match(markProblems({ ...ok, day: '' }, today).day ?? '', /Give a day/);
  assert.match(
    markProblems({ ...ok, url: 'javascript:alert(1)' }, today).url ?? '',
    /http or https/,
  );

  const m = mark();
  assert.deepEqual(
    markPatch({ title: m.title ?? '', day: m.day, url: m.url ?? '', kind: m.label ?? '' }, m),
    {},
  );
  assert.deepEqual(markPatch({ title: 'New', day: m.day, url: '', kind: m.label ?? '' }, m), {
    title: 'New',
    url: null,
  });
  assert.deepEqual(
    markPatch({ title: m.title ?? '', day: '2026-11-21', url: m.url ?? '', kind: '' }, m),
    { day: '2026-11-21', kind: null },
  );
});

test('which marks can be edited: only those of a pushed-in source; any mark can be hidden', () => {
  const pushed = { type: 'ingest' } as const;
  assert.equal(markEditable(pushed, mark()), true);
  assert.equal(markEditable(pushed, mark({ via: 'csv' })), true);
  assert.equal(
    markEditable(pushed, mark({ deleted: true })),
    false,
    'a hidden mark is restored first',
  );
  assert.equal(markEditable({ type: 'git_path' }, mark({ via: 'git' })), false);
  assert.equal(markEditable({ type: 'feed' }, mark({ via: 'feed' })), false);
  assert.equal(
    markTitle(mark({ title: null, via: 'git' })),
    'A commit (Kiln does not store commit text)',
  );
  assert.equal(markTitle(mark({ title: null, via: 'ingest' })), 'No title');
  assert.equal(viaText('manual'), 'Typed by hand');
  assert.equal(viaText('something_new'), 'something_new');
  assert.deepEqual(
    pushedSources([
      source({ type: 'ingest', id: 'a' }),
      source({ type: 'ingest', id: 'b', enabled: false }),
      source({ id: 'c' }),
    ]).map((s) => s.id),
    ['a'],
    'a disabled source and a read source do not take marks by hand',
  );
});

test('the CSV import in words: rows, new marks, duplicates, and each rejected line with its sentence', () => {
  const dry: CustomImportApi = {
    rows: 5,
    added: 2,
    duplicates: 1,
    rejected: [
      { row: 3, issue: 'invalid_day' },
      { row: 6, issue: 'title_required' },
    ],
    dryRun: true,
  };
  const v = importView(dry);
  assert.equal(v.headline, '5 rows checked. Nothing was stored.');
  assert.deepEqual(v.lines, [
    '2 marks would be added.',
    '1 row is a duplicate: the source already holds its id, so it is left as it is.',
    '2 rows are rejected and will be skipped.',
  ]);
  assert.deepEqual(
    v.issues.map((i) => i.text),
    ['Line 3: the day is not valid (use YYYY-MM-DD, from 2000 to tomorrow).', 'Line 6: no title.'],
  );
  const done = importView({ ...dry, dryRun: false, added: 1, duplicates: 0, rejected: [] });
  assert.equal(done.headline, '5 rows read.');
  assert.deepEqual(done.lines, ['1 mark was added.']);
  assert.equal(csvIssueText('something_new'), 'the row is not valid');
  const many = importView({
    rows: 100,
    added: 0,
    duplicates: 0,
    dryRun: true,
    rejected: Array.from({ length: 30 }, (_, i) => ({ row: i + 2, issue: 'invalid_day' })),
  });
  assert.equal(many.issues.length, 20);
  assert.equal(many.more, 10);
});

const info = (over: Partial<CustomEventInfo> = {}): CustomEventInfo => ({
  sourceId: 's1',
  sourceName: 'Website',
  sourceType: 'ingest',
  lane: 'Website',
  colour: null,
  count: 1,
  url: null,
  markLabel: null,
  items: [],
  outside: true,
  watch: true,
  ...over,
});

test('the words of an outside event: the title (with "and N more"), else the commits or marks of the day, always with the source; a lead and a watch name the source', () => {
  assert.equal(
    customEventText({ title: 'We shipped dark mode', custom: info() }),
    'We shipped dark mode',
  );
  assert.equal(
    customEventText({ title: 'We shipped dark mode', custom: info({ count: 3 }) }),
    'We shipped dark mode and 2 more',
  );
  assert.equal(
    customEventText({ title: null, custom: info({ sourceType: 'git_path', count: 4 }) }),
    '4 commits in Website',
  );
  assert.equal(
    customEventText({ title: null, custom: info({ sourceType: 'git_path', count: 1 }) }),
    '1 commit in Website',
  );
  assert.equal(
    customEventText({ title: null, custom: info({ sourceType: 'feed', count: 2 }) }),
    '2 marks from Website',
  );
  assert.equal(customEventText({ title: null }), 'Outside Kiln');
  assert.equal(customLeadText('Website', 'Dark mode'), 'Website: Dark mode');
  assert.equal(customLeadText('Website', null), 'Outside Kiln: Website');
  // Text from outside is text: markup in it is kept as typed (the screens escape it), never interpreted here.
  assert.equal(
    customEventText({ title: '<img src=x onerror=alert(1)>', custom: info() }),
    '<img src=x onerror=alert(1)>',
  );
  assert.equal(titlesNote('none'), null);
  assert.match(titlesNote('repository') ?? '', /does not store commit text/);
  assert.match(titlesNote('failed') ?? '', /could not be read/);
});

test('no sentence of the sources catalogs claims a cause, in any language: a mark says that something happened', () => {
  const dir = fileURLToPath(new URL('../../../locales/sources/', import.meta.url));
  const bad =
    /\b(caused|because of|worked|proves?|due to|dank|verursacht|causó|causado|a causé|causé|gracias a|grâce à)\b/i;
  const en = JSON.parse(readFileSync(`${dir}en.json`, 'utf8')) as Record<string, string>;
  for (const lang of ['en', 'de', 'es', 'fr']) {
    const messages = JSON.parse(readFileSync(`${dir}${lang}.json`, 'utf8')) as Record<
      string,
      string
    >;
    assert.ok(Object.keys(messages).length >= Object.keys(en).length, lang);
    for (const [key, text] of Object.entries(messages))
      assert.doesNotMatch(text, bad, `${lang} ${key}`);
  }
  // The other catalogs this change touched say it too.
  const base = fileURLToPath(new URL('../../../locales/', import.meta.url));
  for (const [ns, keys] of [
    ['lifecycle', ['lane.outsideMarker', 'sources.note', 'tooltip.outside']],
    ['workspace', ['token.actionHint.marksIngest']],
  ] as const)
    for (const lang of ['en', 'de', 'es', 'fr']) {
      const messages = JSON.parse(readFileSync(`${base}${ns}/${lang}.json`, 'utf8')) as Record<
        string,
        string
      >;
      for (const key of keys) assert.doesNotMatch(messages[key] ?? '', bad, `${lang} ${ns}:${key}`);
    }
});

test('the words exist in every language: no English left in the sentences a person reads', () => {
  for (const lang of ['de', 'es', 'fr']) {
    useLocale(lang);
    assert.notEqual(
      errorText('feed_blocked'),
      'That address is not allowed: only public https addresses are read, never a private or local one.',
      lang,
    );
    assert.notEqual(sourceStatus(source(), NOW).label, 'Reading', lang);
    assert.notEqual(
      testView({
        type: 'feed',
        count: 3,
        sample: [],
        truncated: false,
        cap: null,
        source: null,
        feedTitle: null,
        unknown: 0,
      }).headline,
      'A first read would store 3 items.',
      lang,
    );
    assert.doesNotMatch(
      customEventText({ title: null, custom: info({ sourceType: 'git_path', count: 2 }) }),
      /sources:|\{\{/,
      lang,
    );
    assert.doesNotMatch(
      importView({
        rows: 2,
        added: 1,
        duplicates: 0,
        rejected: [{ row: 3, issue: 'invalid_day' }],
        dryRun: true,
      }).issues[0]?.text ?? '',
      /sources:|\{\{/,
      lang,
    );
  }
  useLocale('en');
});
