import type { Exchange } from '../services/safe-fetch.ts';
import type { Resolver } from '../services/webhook-transport.ts';
import type { DemoWorld } from './world.ts';

/**
 * The outside sources of the demo's Lifecycle (docs/adr/0078-custom-sources.md): no network, deterministic, the same on every machine. Demo Notes has three:
 *
 * - **Website**, a git source on the folder `docs-site/` of the demo repository: the commits below. The demo repository answers GitHub's commit list (repo.ts); the
 *   subjects are read on demand when a person opens a day and are never stored.
 * - **Social posts**, a source that is pushed in: the posts below, as a Zapier recipe holding a `marks.ingest` token would push them.
 * - **Blog**, an RSS feed at `blog.demo-studio.example` served by the fixture below (`createFeedNet`).
 * - **Followers**, a numeric line (docs/adr/0083-custom-series.md) pushed in: a follower count each day for 89 days with a few days missing (a gap is a gap, not a zero), as a
 *   recipe holding a `marks.ingest` token would push it. It climbs slowly, with a small step on the day the announcement went out.
 *
 * Days are counted back from the demo's "now" (`world.seededAt`); the newest release of Demo Notes (3.4.0) went live 20 days before it, so the announcement and the
 * website's landing page sit on that day and show as an overlap in the release's watch. Nothing here is real data.
 */

const DAY = 86_400_000;

export const DEMO_FEED_URL = 'https://blog.demo-studio.example/notes/feed.xml';

export type DemoCommit = { sha: string; at: number; subject: string; paths: string[] };

/** The commits of the demo repository that matter to the website: some touch `docs-site/`, some only the app. Newest first. */
export function demoWebsiteCommits(t0: number): DemoCommit[] {
  const sha = (n: number) =>
    (0xb7c3d21 + n * 104_729).toString(16).padStart(7, '0').repeat(6).slice(0, 40);
  const at = (days: number, hour: number) => t0 - days * DAY + hour * 3_600_000;
  return [
    {
      sha: sha(1),
      at: at(2, 10),
      subject: 'fix(app): keep the scroll position after a sync',
      paths: ['Notes/NoteListView.swift'],
    },
    {
      sha: sha(2),
      at: at(3, 15),
      subject: 'feat(website): Black Friday banner on the pricing page',
      paths: ['docs-site/pricing.md', 'docs-site/assets/banner.png'],
    },
    {
      sha: sha(3),
      at: at(8, 11),
      subject: 'docs(website): a guide to shared folders',
      paths: ['docs-site/guides/shared-folders.md'],
    },
    {
      sha: sha(4),
      at: at(12, 9),
      subject: 'chore: bump dependencies',
      paths: ['Package.resolved'],
    },
    {
      sha: sha(5),
      at: at(19, 14),
      subject: 'feat(website): new landing page for Notes 3.4',
      paths: ['docs-site/index.md', 'docs-site/assets/hero.png'],
    },
    {
      sha: sha(6),
      at: at(27, 16),
      subject: 'docs(website): update the privacy policy',
      paths: ['docs-site/privacy.md'],
    },
    {
      sha: sha(7),
      at: at(41, 10),
      subject: 'feat(website): pricing page',
      paths: ['docs-site/pricing.md'],
    },
    {
      sha: sha(8),
      at: at(63, 13),
      subject: 'feat(website): first version of the site',
      paths: ['docs-site/index.md', 'docs-site/privacy.md'],
    },
  ];
}

/** The posts a recipe pushes in, as the ingest route takes them. `days` counts back from the demo's now. */
export const DEMO_SOCIAL_POSTS: {
  days: number;
  title: string;
  url: string;
  kind: string;
  externalId: string;
}[] = [
  {
    days: 33,
    title: 'Dark mode is coming to Notes: a first look',
    url: 'https://bsky.app/profile/demostudio.example/post/3kdark',
    kind: 'post',
    externalId: 'bsky-3kdark',
  },
  {
    days: 20,
    title: 'Notes 3.4 is out: shared folders for everyone',
    url: 'https://bsky.app/profile/demostudio.example/post/3kship',
    kind: 'post',
    externalId: 'bsky-3kship',
  },
  {
    days: 14,
    title: 'Featured in the Sunday productivity newsletter',
    url: 'https://mastodon.example/@demostudio/110001',
    kind: 'press',
    externalId: 'masto-110001',
  },
  {
    days: 9,
    title: 'Five tips for shared folders (thread)',
    url: 'https://bsky.app/profile/demostudio.example/post/3ktips',
    kind: 'post',
    externalId: 'bsky-3ktips',
  },
  {
    days: 4,
    title: 'Black Friday: 40% off Notes Pro this week',
    url: 'https://bsky.app/profile/demostudio.example/post/3ksale',
    kind: 'post',
    externalId: 'bsky-3ksale',
  },
];

/** The days with no number in the demo's follower line (counted back from the demo's now): the recipe did not run, so the chart shows gaps and never zeros. */
const FOLLOWER_GAPS: ReadonlySet<number> = new Set([71, 70, 69, 52, 38, 37, 17, 6]);

/**
 * The follower count of the demo, one number a day from 89 days back to yesterday, deterministic (no random): a slow climb with a small weekly wobble and a step of 140 on the
 * day of the announcement (20 days back). `days` counts back from the demo's now, like the posts.
 */
export function demoFollowerPoints(): { days: number; value: number }[] {
  const out: { days: number; value: number }[] = [];
  for (let days = 89; days >= 1; days -= 1) {
    if (FOLLOWER_GAPS.has(days)) continue;
    const climb = Math.round((89 - days) * 6.5);
    const wobble = Math.round(18 * Math.sin((days * 2 * Math.PI) / 7));
    const step = days <= 20 ? 140 : 0;
    out.push({ days, value: 1840 + climb + wobble + step });
  }
  return out;
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The feed of the demo's blog: an RSS 2.0 document, newest items from the days before the demo's now. */
export function demoFeedXml(t0: number): string {
  const items: [string, string, number][] = [
    ['notes-turns-five', 'Notes turns five', 6],
    ['notes-3-4', 'Notes 3.4: shared folders', 20],
    ['dark-mode-how', 'How we built dark mode', 35],
    ['changelog-3-3', 'Changelog 3.3', 61],
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Demo Studio blog</title><link>https://blog.demo-studio.example/notes</link><description>Notes, written by the people who make it.</description>
${items
  .map(
    ([guid, title, days]) =>
      `<item><title>${xml(title)}</title><link>https://blog.demo-studio.example/notes/${guid}</link><guid isPermaLink="false">${guid}</guid><pubDate>${new Date(t0 - days * DAY + 9 * 3_600_000).toUTCString()}</pubDate><description>Never kept by Kiln.</description></item>`,
  )
  .join('\n')}
</channel></rss>`;
}

/** The network of the feed reader in the demo: the blog answers with the fixture, every other host answers 404, and every name resolves to a public address. */
export function createFeedNet(world: DemoWorld): { resolve: Resolver; exchange: Exchange } {
  const resolve: Resolver = async () => [{ address: '93.184.216.34', family: 4 }];
  const exchange: Exchange = async (request) => {
    if (request.url.hostname !== 'blog.demo-studio.example')
      return { status: 404, headers: {}, body: new Uint8Array(), overflow: false };
    return {
      status: 200,
      headers: { 'content-type': 'application/rss+xml', etag: `"demo-feed-${world.seededAt}"` },
      body: new TextEncoder().encode(demoFeedXml(world.seededAt)),
      overflow: false,
    };
  };
  return { resolve, exchange };
}
