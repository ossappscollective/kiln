import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atomFeed, entityBomb, htmlPage, rss1Feed, rss2Feed } from './feed.fixtures.ts';
import { FeedError, MAX_FEED_ITEMS, parseFeed, parseFeedDate } from './feed.ts';

test('RSS 2.0: guid, title (CDATA and entities), link and date; no guid falls back to the link; undated and repeated guids are not items', () => {
  const feed = parseFeed(rss2Feed);
  assert.equal(feed.format, 'rss2');
  assert.equal(feed.title, 'Acme blog');
  assert.deepEqual(
    feed.items.map((i) => [i.guid, i.title, i.day]),
    [
      ['acme-post-34', 'Version 3.4 is out & about', '2026-11-20'],
      // 23:30 at -05:00 is the next day in UTC.
      ['https://acme.example/blog/dark-mode', 'Dark mode & widgets', '2026-11-03'],
      ['https://acme.example/blog/no-guid', 'No guid, the link is its identity', '2026-11-01'],
    ],
  );
  assert.equal(feed.skipped, 1, 'the undated item');
  assert.equal(feed.items[0]?.link, 'https://acme.example/blog/3-4');
  // Only dates, guid, link and title are kept.
  assert.deepEqual(Object.keys(feed.items[0] ?? {}).sort(), ['at', 'day', 'guid', 'link', 'title']);
});

test('Atom: id, the alternate link, published before updated, a zone is respected; a link that is not http(s) is dropped', () => {
  const feed = parseFeed(atomFeed);
  assert.equal(feed.format, 'atom');
  assert.equal(feed.title, 'Acme channel');
  assert.deepEqual(
    feed.items.map((i) => [i.guid, i.day, i.link]),
    [
      ['yt:video:abc123XYZ_0', '2026-11-21', 'https://www.youtube.com/watch?v=abc123XYZ_0'],
      ['tag:bsky.app,2026:post/3k4', '2026-11-11', 'https://bsky.app/profile/acme/post/3k4'],
      ['tag:example.test,2026:no-title', '2026-11-05', null],
    ],
  );
  assert.equal(feed.items[0]?.at, Date.parse('2026-11-21T08:15:00Z'), 'published, not updated');
  // Markup in a title is text, kept as written for the screen to escape.
  assert.equal(feed.items[1]?.title, 'A post with <b>markup</b>');
  assert.equal(feed.items[2]?.title, null, 'no title and no link: nothing to show');
});

test('RSS 1.0 (RDF): rdf:about is the identity, dc:date the date (a date alone is midnight UTC)', () => {
  const feed = parseFeed(rss1Feed);
  assert.equal(feed.format, 'rss1');
  assert.equal(feed.title, 'Old school');
  assert.deepEqual(
    feed.items.map((i) => [i.guid, i.day]),
    [
      ['https://old.example/news/2', '2026-10-20'],
      ['https://old.example/news/1', '2026-10-15'],
    ],
  );
});

test('an entity bomb and an external entity do nothing: entities are never defined or expanded', () => {
  const feed = parseFeed(entityBomb);
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0]?.title, '&xxe; &lol2;', 'left as written, not expanded');
  assert.equal(feed.title, '&lol2;');
});

test('what is not a feed is a typed error', () => {
  for (const body of [htmlPage, '', 'plain text', '<rss version="2.0"></rss>'])
    assert.throws(
      () => parseFeed(body),
      (e) => e instanceof FeedError && e.code === 'not_a_feed',
      body,
    );
});

test('limits: nesting, element count and the number of items', () => {
  const deep = `<rss><channel>${'<a>'.repeat(60)}x${'</a>'.repeat(60)}</channel></rss>`;
  assert.throws(
    () => parseFeed(deep),
    (e) => e instanceof FeedError && e.code === 'too_deep',
  );
  const many = (n: number) =>
    `<rss version="2.0"><channel>${Array.from(
      { length: n },
      (_, i) =>
        `<item><title>t${i}</title><guid>g${i}</guid><pubDate>${new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toUTCString()}</pubDate></item>`,
    ).join('')}</channel></rss>`;
  const capped = parseFeed(many(MAX_FEED_ITEMS + 20));
  assert.equal(capped.items.length, MAX_FEED_ITEMS);
  assert.equal(capped.truncated, true);
  assert.equal(
    capped.items[0]?.guid,
    `g${MAX_FEED_ITEMS + 19}`,
    'newest first, the oldest are cut',
  );
  assert.equal(parseFeed(many(5), { maxItems: 2 }).items.length, 2);
  assert.throws(
    () => parseFeed(`<rss><channel>${'<i/>'.repeat(100_001)}</channel></rss>`),
    (e) => e instanceof FeedError && e.code === 'too_large',
  );
});

test('dates: RFC 822 and ISO 8601, a missing zone is UTC, nonsense is null', () => {
  assert.equal(parseFeedDate('Fri, 20 Nov 2026 09:30:00 GMT'), Date.UTC(2026, 10, 20, 9, 30));
  assert.equal(parseFeedDate('2026-11-20T09:30:00+02:00'), Date.UTC(2026, 10, 20, 7, 30));
  assert.equal(parseFeedDate('2026-11-20T09:30:00'), Date.UTC(2026, 10, 20, 9, 30));
  assert.equal(parseFeedDate('2026-11-20'), Date.UTC(2026, 10, 20));
  for (const bad of [null, '', 'yesterday', '0001-01-01', '3000-01-01'])
    assert.equal(parseFeedDate(bad), null, String(bad));
});
