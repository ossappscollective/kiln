import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  APP_STORE_FIELD_SPECS,
  countCharacters,
  isOverLimit,
  type Listing,
  listingIsValid,
  measureField,
  validateListing,
  validateLocaleText,
} from './listing.ts';

const goodApple = {
  name: 'Trail Notes',
  subtitle: 'Hike, log, share',
  description: 'Log every hike and share it with friends.',
  keywords: 'hiking,trail,gps,journal',
  promotional_text: 'New trails every week.',
  support_url: 'https://example.com/support',
  privacy_url: 'https://example.com/privacy',
};

const goodPlay = {
  title: 'Trail Notes',
  short_description: 'Log every hike.',
  full_description: 'Log every hike and share it with friends.',
};

const find = (problems: ReturnType<typeof validateListing>, field: string, code: string) =>
  problems.find((p) => p.field === field && p.code === code);

test('a complete listing has no problems', () => {
  const listing: Listing = {
    appStore: { locales: { 'en-US': goodApple }, copyright: '2026 Example, Inc.' },
    googlePlay: { locales: { 'en-US': goodPlay }, changelogs: { 'en-US': { '42': 'Fixes.' } } },
  };
  assert.deepEqual(validateListing(listing), []);
});

test('counts code points, never UTF-16 units or UTF-8 bytes', () => {
  assert.equal(countCharacters('a😀b'), 3);
  assert.equal(measureField('a😀b'), 3);
  assert.equal(measureField('é'), 1);
  assert.equal(
    measureField('  é, e\n'),
    4,
    'trimmed at both ends, inner commas and spaces counted',
  );
});

test('App Store limits: name 30, subtitle 30, promo 170, description 4000, release notes 4000', () => {
  const listing: Listing = {
    appStore: {
      copyright: '2026 Example',
      locales: {
        'en-US': {
          ...goodApple,
          name: 'x'.repeat(31),
          subtitle: 'x'.repeat(31),
          promotional_text: 'x'.repeat(171),
          description: 'x'.repeat(4001),
          release_notes: 'x'.repeat(4001),
        },
      },
    },
  };
  const problems = validateListing(listing);
  for (const field of ['name', 'subtitle', 'promotional_text', 'description', 'release_notes']) {
    const p = find(problems, field, 'too_long');
    assert.ok(p, `${field} should be too long`);
    assert.equal(p.severity, 'error');
  }
  assert.equal(find(problems, 'name', 'too_long')?.limit, 30);
  assert.equal(find(problems, 'name', 'too_long')?.actual, 31);
});

test('limits are inclusive', () => {
  const listing: Listing = {
    appStore: {
      copyright: '2026 Example',
      locales: {
        'en-US': { ...goodApple, name: 'x'.repeat(30), promotional_text: 'x'.repeat(170) },
      },
    },
  };
  assert.deepEqual(validateListing(listing), []);
});

const keywordsListing = (keywords: string, held?: string): ReturnType<typeof validateListing> =>
  validateListing(
    { appStore: { copyright: 'c', locales: { 'fr-FR': { ...goodApple, keywords } } } },
    held === undefined
      ? undefined
      : { appStore: { copyright: 'c', locales: { 'fr-FR': { ...goodApple, keywords: held } } } },
  );

// A French string of exactly 100 characters whose accents make it 101 or more UTF-8 bytes: the case of a keyword field the store had
// already published, which Kiln called "101 bytes, over the limit of 100".
const FRENCH_100 = `${'éè,çàê,'.repeat(14)}éè`;

test('keywords are limited in characters, not bytes: 100 accented characters are fine', () => {
  assert.equal(countCharacters(FRENCH_100), 100);
  assert.ok(new TextEncoder().encode(FRENCH_100).length > 100);
  assert.equal(find(keywordsListing(FRENCH_100), 'keywords', 'too_long'), undefined);
  assert.deepEqual(APP_STORE_FIELD_SPECS.keywords.unverified, []);
  assert.equal(APP_STORE_FIELD_SPECS.keywords.unit, 'characters');
});

test('keywords: 101 characters are an error, with the count and the limit in characters', () => {
  const p = find(keywordsListing(`${FRENCH_100}é`), 'keywords', 'too_long');
  assert.ok(p);
  assert.equal(p.severity, 'error');
  assert.equal(p.unit, 'characters');
  assert.equal(p.actual, 101);
  assert.equal(p.limit, 100);
  assert.equal(p.message, 'Keywords is 101 characters, over the limit of 100.');
});

test('keywords: an emoji is one character, a trailing comma or space is trimmed as before', () => {
  assert.equal(find(keywordsListing(`${'a'.repeat(99)}😀`), 'keywords', 'too_long'), undefined);
  assert.ok(find(keywordsListing(`${'a'.repeat(100)}😀`), 'keywords', 'too_long'));
  assert.equal(find(keywordsListing(`${'a'.repeat(100)}  \n`), 'keywords', 'too_long'), undefined);
  // a trailing comma is not trimmed: it is part of the string the store receives
  assert.ok(find(keywordsListing(`${'a'.repeat(100)},`), 'keywords', 'too_long'));
});

test('keywords: a Japanese, Thai or Chinese string of 100 characters is fine (it was 300 bytes)', () => {
  for (const unit of ['キーワード', 'คำค้นหา', '关键字词']) {
    const value = unit.repeat(25).slice(0, 100);
    assert.equal(countCharacters(value), 100);
    assert.ok(new TextEncoder().encode(value).length >= 200);
    assert.equal(find(keywordsListing(value), 'keywords', 'too_long'), undefined, unit);
    assert.ok(find(keywordsListing(`${value}x`), 'keywords', 'too_long'), unit);
  }
});

test('a value identical to what the store holds is never too long; a different over-limit value is', () => {
  const over = 'x'.repeat(130);
  assert.ok(find(keywordsListing(over), 'keywords', 'too_long'));
  assert.equal(find(keywordsListing(over, over), 'keywords', 'too_long'), undefined);
  // identical once normalised (line ends, trailing white space), as the stores compare
  assert.equal(find(keywordsListing(over, `${over}\n`), 'keywords', 'too_long'), undefined);
  // another over-limit value than the held one is still flagged
  assert.ok(find(keywordsListing(`${over}y`, over), 'keywords', 'too_long'));
  // the rule is the owner's, for every limited text and every entry point
  assert.equal(isOverLimit(100, over, over), false);
  assert.equal(isOverLimit(100, over, null), true);
  assert.equal(isOverLimit(100, over, 'other'), true);
  assert.equal(isOverLimit(null, over), false);
  const locale = validateLocaleText(
    'app_store',
    'fr-FR',
    { ...goodApple, name: 'n'.repeat(40) },
    undefined,
    {
      name: 'n'.repeat(40),
    },
  );
  assert.equal(find(locale, 'name', 'too_long'), undefined);
});

test('keyword advice is only a warning', () => {
  const listing: Listing = {
    appStore: {
      copyright: 'c',
      locales: { 'en-US': { ...goodApple, keywords: 'hiking,Hiking,,ab,trail\n' } },
    },
  };
  const problems = validateListing(listing);
  for (const code of [
    'keywords_duplicate',
    'keywords_empty_entry',
    'keywords_short_entry',
    'keywords_newline',
  ]) {
    const p = find(problems, 'keywords', code);
    assert.ok(p, code);
    assert.equal(p.severity, 'warning');
  }
  assert.equal(listingIsValid(problems), true);
});

test('missing required fields are reported per locale', () => {
  const listing: Listing = {
    appStore: { locales: { 'en-US': { name: 'Trail Notes' }, de: { ...goodApple } } },
  };
  const problems = validateListing(listing);
  const missing = problems.filter((p) => p.code === 'missing_required' && p.locale === 'en-US');
  assert.deepEqual(missing.map((p) => p.field).sort(), [
    'description',
    'keywords',
    'privacy_url',
    'support_url',
  ]);
  // Required and confirmed by Apple, so an error.
  assert.equal(find(problems, 'keywords', 'missing_required')?.severity, 'error');
  // copyright is not per locale.
  const copyright = problems.find((p) => p.field === 'copyright');
  assert.equal(copyright?.locale, undefined);
  assert.equal(copyright?.code, 'missing_required');
});

test('a whitespace-only required field counts as missing', () => {
  const listing: Listing = {
    appStore: { copyright: 'c', locales: { 'en-US': { ...goodApple, description: '  \n' } } },
  };
  assert.ok(find(validateListing(listing), 'description', 'missing_required'));
});

test('the default folder fills gaps in other locales and is not itself required to be complete', () => {
  const listing: Listing = {
    appStore: {
      copyright: 'c',
      locales: {
        default: {
          support_url: 'https://example.com/support',
          privacy_url: 'https://example.com/privacy',
        },
        'en-US': {
          name: 'Trail Notes',
          description: 'Log every hike and share it.',
          keywords: 'hiking,trail',
        },
      },
    },
  };
  assert.deepEqual(validateListing(listing), []);
});

test('unverified rules produce warnings, not errors', () => {
  const listing: Listing = {
    appStore: {
      copyright: 'c',
      locales: {
        'en-US': {
          ...goodApple,
          description: 'short',
          support_url: `https://example.com/${'x'.repeat(260)}`,
        },
        fr: { name: 'Trail Notes' },
      },
    },
  };
  const problems = validateListing(listing);
  assert.equal(find(problems, 'description', 'too_short')?.severity, 'warning');
  assert.equal(find(problems, 'support_url', 'too_long')?.severity, 'warning');
});

test('name has a verified minimum of two characters', () => {
  const listing: Listing = {
    appStore: { copyright: 'c', locales: { 'en-US': { ...goodApple, name: 'A' } } },
  };
  const p = find(validateListing(listing), 'name', 'too_short');
  assert.equal(p?.severity, 'error');
  assert.equal(p?.limit, 2);
});

test('URLs need a protocol', () => {
  const listing: Listing = {
    appStore: {
      copyright: 'c',
      locales: { 'en-US': { ...goodApple, marketing_url: 'example.com' } },
    },
  };
  assert.ok(find(validateListing(listing), 'marketing_url', 'invalid_url'));
});

test('Play limits: title 30, short 80, full 4000, changelog 500', () => {
  const listing: Listing = {
    googlePlay: {
      locales: {
        'en-US': {
          title: 'x'.repeat(31),
          short_description: 'x'.repeat(81),
          full_description: 'x'.repeat(4001),
        },
      },
      changelogs: { 'en-US': { '42': 'x'.repeat(501), default: 'ok' } },
    },
  };
  const problems = validateListing(listing);
  assert.equal(find(problems, 'title', 'too_long')?.limit, 30);
  assert.equal(find(problems, 'short_description', 'too_long')?.limit, 80);
  assert.equal(find(problems, 'full_description', 'too_long')?.limit, 4000);
  const changelog = find(problems, 'changelog/42', 'too_long');
  assert.equal(changelog?.limit, 500);
  assert.equal(changelog?.severity, 'error');
  assert.equal(find(problems, 'changelog/default', 'too_long'), undefined);
});

test('Play required fields are warnings until Google confirms them', () => {
  const listing: Listing = { googlePlay: { locales: { 'en-US': {} }, changelogs: {} } };
  const problems = validateListing(listing);
  assert.equal(problems.filter((p) => p.code === 'missing_required').length, 3);
  assert.ok(listingIsValid(problems));
});

test('Play video should be a YouTube URL', () => {
  const play = (video: string): Listing => ({
    googlePlay: { locales: { 'en-US': { ...goodPlay, video } }, changelogs: {} },
  });
  assert.deepEqual(validateListing(play('https://www.youtube.com/watch?v=abc')), []);
  assert.deepEqual(validateListing(play('https://youtu.be/abc')), []);
  assert.equal(
    find(validateListing(play('https://vimeo.com/1')), 'video', 'invalid_url')?.severity,
    'warning',
  );
  assert.equal(
    find(validateListing(play('youtube.com/x')), 'video', 'invalid_url')?.severity,
    'error',
  );
});
