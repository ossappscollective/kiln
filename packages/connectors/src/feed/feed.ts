import { dateToDay } from '@kiln/core';

/**
 * RSS 2.0, Atom 1.0 and RSS 1.0 (RDF) read into dated items (docs/adr/0078-custom-sources.md, phase L6). Pure: it runs no request. The caller fetches the bytes
 * (the server's SSRF-safe GET, with a size cap and a conditional request) and passes the text.
 *
 * What is kept: the item's guid, its link, its title and its date. NOTHING ELSE (no body, no summary, no author, no enclosure): the point is a dated mark.
 *
 * The XML reader is small on purpose and safe by construction: no entity is ever defined or expanded (a DOCTYPE and its internal subset are skipped, so a
 * billion-laughs or an external entity does nothing), only the five predefined entities and numeric references are decoded, nesting is capped, the number
 * of elements is capped and the number of items is capped. A feed it cannot read is a typed error, never a partial guess.
 */

export type FeedFormat = 'rss2' | 'atom' | 'rss1';

export type FeedItem = {
  /** The item's stable identity: its guid (RSS), id (Atom) or `rdf:about` (RSS 1.0); the link when the feed gives none. */
  guid: string;
  /** Untrusted text. Falls back to the link when the item has no title; null when it has neither. */
  title: string | null;
  /** An absolute http(s) link, or null. */
  link: string | null;
  /** The moment the item was published (else updated), epoch milliseconds. Never null: an item with no readable date is skipped and counted. */
  at: number;
  day: string;
};

export type ParsedFeed = {
  format: FeedFormat;
  title: string | null;
  /** Newest first, at most `maxItems`. */
  items: FeedItem[];
  /** Items without a date or an identity: they cannot be a dated mark. */
  skipped: number;
  /** The feed had more items than `maxItems`. */
  truncated: boolean;
};

export type FeedErrorCode = 'not_a_feed' | 'too_deep' | 'too_large';

export class FeedError extends Error {
  readonly code: FeedErrorCode;
  constructor(code: FeedErrorCode, message: string) {
    super(message);
    this.name = 'FeedError';
    this.code = code;
  }
}

export const MAX_FEED_ITEMS = 200;
const MAX_DEPTH = 32;
const MAX_ELEMENTS = 100_000;
const MAX_TITLE = 500;
const MAX_LINK = 1000;
const MAX_GUID = 500;

type Node = {
  /** Lower case, without a namespace prefix. */
  name: string;
  /** The name as written (with its prefix, lower case): `dc:date`, `yt:videoid`. */
  qname: string;
  attrs: Record<string, string>;
  children: Node[];
  text: string;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,6});/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '';
    }
    return ENTITIES[body] ?? whole;
  });
}

const localName = (qname: string): string => {
  const i = qname.lastIndexOf(':');
  return i === -1 ? qname : qname.slice(i + 1);
};

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m = re.exec(raw);
  while (m !== null) {
    attrs[(m[1] as string).toLowerCase()] = decode((m[2] ?? m[3] ?? '') as string);
    m = re.exec(raw);
  }
  return attrs;
}

/** Reads the document into a tree of elements. Text is kept for leaf elements only (a feed's values are leaves). */
function readXml(xml: string): Node {
  const root: Node = { name: '#root', qname: '#root', attrs: {}, children: [], text: '' };
  const stack: Node[] = [root];
  let elements = 0;
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const top = stack[stack.length - 1] as Node;
    if (lt === -1) {
      top.text += decode(xml.slice(i));
      break;
    }
    if (lt > i) top.text += decode(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const stop = end === -1 ? n : end;
      top.text += xml.slice(lt + 9, stop);
      i = end === -1 ? n : end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) break;
      i = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      // A DOCTYPE (with or without an internal subset in brackets): skipped whole, nothing in it is ever defined or used.
      let depth = 0;
      let j = lt + 2;
      while (j < n) {
        const c = xml[j];
        if (c === '[') depth += 1;
        else if (c === ']') depth = Math.max(0, depth - 1);
        else if (c === '>' && depth === 0) break;
        j += 1;
      }
      i = j + 1;
    } else if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) break;
      const name = xml
        .slice(lt + 2, end)
        .trim()
        .toLowerCase();
      // Close the nearest open element of that name; a stray closing tag is ignored.
      for (let s = stack.length - 1; s > 0; s--) {
        if ((stack[s] as Node).qname === name) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
    } else {
      const end = findTagEnd(xml, lt + 1);
      if (end === -1) break;
      let inner = xml.slice(lt + 1, end);
      const selfClosing = inner.endsWith('/');
      if (selfClosing) inner = inner.slice(0, -1);
      const space = inner.search(/\s/);
      const qname = (space === -1 ? inner : inner.slice(0, space)).toLowerCase();
      if (qname === '') {
        i = end + 1;
        continue;
      }
      elements += 1;
      if (elements > MAX_ELEMENTS)
        throw new FeedError('too_large', 'The feed has too many elements.');
      const node: Node = {
        name: localName(qname),
        qname,
        attrs: space === -1 ? {} : parseAttrs(inner.slice(space)),
        children: [],
        text: '',
      };
      top.children.push(node);
      if (!selfClosing) {
        if (stack.length > MAX_DEPTH)
          throw new FeedError('too_deep', 'The feed is nested too deep.');
        stack.push(node);
      }
      i = end + 1;
    }
  }
  return root;
}

/** The `>` that ends a tag, skipping a `>` inside a quoted attribute value. */
function findTagEnd(xml: string, from: number): number {
  let quote = '';
  for (let j = from; j < xml.length; j++) {
    const c = xml[j] as string;
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
  }
  return -1;
}

const child = (node: Node, ...names: string[]): Node | undefined =>
  node.children.find((c) => names.includes(c.name));
const childText = (node: Node, ...names: string[]): string | null => {
  const t = child(node, ...names)
    ?.text.replace(/\s+/g, ' ')
    .trim();
  return t ? t : null;
};

const clip = (v: string | null, max: number): string | null =>
  v === null ? null : v.length > max ? `${v.slice(0, max - 1)}…` : v;

/** An absolute http(s) URL, else null: a relative link needs a base Kiln does not have, a `javascript:` link is never kept. */
function absolute(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (t === '' || t.length > MAX_LINK) return null;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** RFC 822 (`Mon, 02 Jan 2006 15:04:05 +0000`, `GMT`, `EST`) and ISO 8601 with a zone; a date without a zone is read as UTC. Null when it cannot be read. */
export function parseFeedDate(raw: string | null): number | null {
  if (!raw) return null;
  const t = raw.trim();
  if (t === '') return null;
  let ms = Date.parse(t);
  // `2026-11-20T10:00:00` and `2026-11-20 10:00:00` have no zone: V8 reads them as local time, a feed means UTC.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t))
    ms = Date.parse(`${t.replace(' ', 'T')}Z`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) ms = Date.parse(`${t}T00:00:00Z`);
  return Number.isFinite(ms) && ms > Date.UTC(1990, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : null;
}

function atomLink(entry: Node): string | null {
  const links = entry.children.filter((c) => c.name === 'link');
  const alt = links.find((l) => (l.attrs.rel ?? 'alternate') === 'alternate') ?? links[0];
  return absolute(alt?.attrs.href ?? alt?.text);
}

function toItem(
  guidRaw: string | null,
  titleRaw: string | null,
  linkRaw: string | null,
  dateRaw: string | null,
): FeedItem | null {
  const at = parseFeedDate(dateRaw);
  const link = absolute(linkRaw);
  const guid = clip(guidRaw ?? link, MAX_GUID);
  if (at === null || guid === null || guid === '') return null;
  return { guid, title: clip(titleRaw, MAX_TITLE) ?? link, link, at, day: dateToDay(at) };
}

/**
 * Reads a feed. The format is the root element: `rss` (2.0), `feed` (Atom) or `rdf` (RSS 1.0). Throws `FeedError('not_a_feed')` for anything else (an HTML
 * page, an error document, an empty body).
 */
export function parseFeed(xml: string, options: { maxItems?: number } = {}): ParsedFeed {
  const maxItems = Math.min(
    Math.max(Math.trunc(options.maxItems ?? MAX_FEED_ITEMS), 1),
    MAX_FEED_ITEMS,
  );
  const doc = readXml(xml.replace(/^﻿/, ''));
  const top = doc.children[0];
  if (!top) throw new FeedError('not_a_feed', 'The answer is not a feed.');
  const raw: (FeedItem | null)[] = [];
  let format: FeedFormat;
  let title: string | null = null;
  if (top.name === 'rss') {
    format = 'rss2';
    const channel = child(top, 'channel');
    if (!channel) throw new FeedError('not_a_feed', 'The answer is not a feed.');
    title = childText(channel, 'title');
    for (const item of channel.children.filter((c) => c.name === 'item'))
      raw.push(
        toItem(
          childText(item, 'guid'),
          childText(item, 'title'),
          childText(item, 'link'),
          childText(item, 'pubdate') ?? childText(item, 'date'),
        ),
      );
  } else if (top.name === 'feed') {
    format = 'atom';
    title = childText(top, 'title');
    for (const entry of top.children.filter((c) => c.name === 'entry'))
      raw.push(
        toItem(
          childText(entry, 'id'),
          childText(entry, 'title'),
          atomLink(entry),
          childText(entry, 'published') ?? childText(entry, 'updated'),
        ),
      );
  } else if (top.name === 'rdf') {
    format = 'rss1';
    title = childText(child(top, 'channel') ?? top, 'title');
    for (const item of top.children.filter((c) => c.name === 'item'))
      raw.push(
        toItem(
          item.attrs['rdf:about'] ?? null,
          childText(item, 'title'),
          childText(item, 'link'),
          childText(item, 'date') ?? childText(item, 'pubdate'),
        ),
      );
  } else throw new FeedError('not_a_feed', 'The answer is not a feed.');

  const seen = new Set<string>();
  const items: FeedItem[] = [];
  let skipped = 0;
  for (const item of raw) {
    if (item === null) skipped += 1;
    else if (!seen.has(item.guid)) {
      seen.add(item.guid);
      items.push(item);
    }
  }
  items.sort((a, b) => b.at - a.at || (a.guid < b.guid ? -1 : 1));
  return {
    format,
    title: clip(title, MAX_TITLE),
    items: items.slice(0, maxItems),
    skipped,
    truncated: items.length > maxItems,
  };
}
