/** Feeds as the three formats are written in the wild, small and by hand (not captured from a live site: see docs/adr/0078-custom-sources.md, UNVERIFIED). */

export const rss2Feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Acme blog</title>
    <link>https://acme.example/blog</link>
    <description>News</description>
    <item>
      <title><![CDATA[Version 3.4 is out & about]]></title>
      <link>https://acme.example/blog/3-4</link>
      <guid isPermaLink="false">acme-post-34</guid>
      <pubDate>Fri, 20 Nov 2026 09:30:00 +0000</pubDate>
      <description>The long body is never kept.</description>
      <content:encoded><![CDATA[<p>Never kept either.</p>]]></content:encoded>
    </item>
    <item>
      <title>Dark mode &amp; widgets</title>
      <link>https://acme.example/blog/dark-mode</link>
      <guid>https://acme.example/blog/dark-mode</guid>
      <pubDate>Mon, 02 Nov 2026 23:30:00 -0500</pubDate>
    </item>
    <item>
      <title>No guid, the link is its identity</title>
      <link>https://acme.example/blog/no-guid</link>
      <pubDate>Sun, 01 Nov 2026 08:00:00 GMT</pubDate>
    </item>
    <item>
      <title>No date, cannot be a mark</title>
      <link>https://acme.example/blog/undated</link>
      <guid>undated</guid>
    </item>
    <item>
      <title>Same guid as the first</title>
      <guid isPermaLink="false">acme-post-34</guid>
      <pubDate>Fri, 20 Nov 2026 10:00:00 +0000</pubDate>
    </item>
  </channel>
</rss>`;

export const atomFeed = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Acme channel</title>
  <updated>2026-11-21T12:00:00+00:00</updated>
  <entry>
    <id>yt:video:abc123XYZ_0</id>
    <yt:videoId>abc123XYZ_0</yt:videoId>
    <title>Acme 3.4 walkthrough</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ_0"/>
    <published>2026-11-21T08:15:00+00:00</published>
    <updated>2026-11-21T09:00:00+00:00</updated>
    <media:group><media:description>Never kept.</media:description></media:group>
  </entry>
  <entry>
    <id>tag:bsky.app,2026:post/3k4</id>
    <title type="html">A post with &lt;b&gt;markup&lt;/b&gt;</title>
    <link rel="self" href="https://example.test/self"/>
    <link href="https://bsky.app/profile/acme/post/3k4"/>
    <updated>2026-11-10T22:00:00-02:00</updated>
  </entry>
  <entry>
    <id>tag:example.test,2026:no-title</id>
    <link href="javascript:alert(1)"/>
    <published>2026-11-05T00:00:00Z</published>
  </entry>
</feed>`;

export const rss1Feed = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://old.example/">
    <title>Old school</title>
    <link>https://old.example/</link>
  </channel>
  <item rdf:about="https://old.example/news/1">
    <title>News one</title>
    <link>https://old.example/news/1</link>
    <dc:date>2026-10-15T10:00:00Z</dc:date>
  </item>
  <item rdf:about="https://old.example/news/2">
    <title>News two</title>
    <link>https://old.example/news/2</link>
    <dc:date>2026-10-20</dc:date>
  </item>
</rdf:RDF>`;

/** A billion-laughs shaped document: entities must never be expanded. */
export const entityBomb = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<rss version="2.0"><channel><title>&lol2;</title>
<item><title>&xxe; &lol2;</title><guid>bomb</guid><pubDate>Fri, 20 Nov 2026 09:30:00 GMT</pubDate></item>
</channel></rss>`;

export const htmlPage = '<!doctype html><html><body><h1>Not a feed</h1></body></html>';
