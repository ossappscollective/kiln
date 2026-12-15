# ADR 0082: The App Store keywords are counted in characters, and a text the store holds is never "too long" ("Keywords is 101 bytes, over the limit of 100" on a field that is published)

Status: implemented and tested against fakes (2026-12-04). **No real store was read for this change and the reporter's data was not available.** The reporter's published French keyword string measured 101 UTF-8 bytes; that is all we know of it. **Apple's exact counting rule is not verified by us** (see "What is not known"). Builds on [0026](0026-keywords-and-listing-editor.md) (the editor and its counter) and [0059](0059-listing-fixes-via-cart.md) (the fixes, which quoted the same message).

## Context

Kiln said "Keywords is 101 bytes, over the limit of 100. (fr-FR)" about a keyword string that was already published in the App Store. If the store holds it, it cannot be too long.

## The root cause

`APP_STORE_FIELD_SPECS.keywords` (`packages/core/src/listing/listing.ts`) had `unit: 'bytes'`, `maxLength: 100` and `unverified: []`, and `measureField` counted UTF-8 bytes. An accented French string of 100 characters (é, è, ç, à, ê are two bytes each) reads as 101 or more. Being `unverified: []`, the finding was an error, so it blocked the readiness of a draft and the push. Every surface asked the same function, so the web editor counter, the matrix, the fix review, the ASO budget and the submit checks all agreed on the wrong number. For Japanese, Thai or Chinese the same rule made a field of 100 characters read as 300 bytes.

## Evidence for the unit (what we know and what we do not)

- Apple's own pages disagree. App Store Connect Help, "Platform version information" (the page the spec cites as its source) says "up to 100 bytes". Apple's product page guidance ([developer.apple.com/app-store/product-page](https://developer.apple.com/app-store/product-page)) says the keywords are limited to 100 characters in total, separated by commas, no spaces.
- A 2013 article states that Apple moved to 100 **characters** in every language, commas included: [ibabbleon.com, "Apple finally allows 100 characters of keywords in all languages"](https://www.ibabbleon.com/copywriter-translator/2013/06/apple-finally-allows-100-characters-of-keywords-in-all-languages-of-the-app-store/). An Apple developer forum thread about Thai keywords also speaks of 100 characters.
- The reporter's own data: a string of 101 UTF-8 bytes is **published**. The store accepted it, so bytes are not the rule the store enforces (at least not for that string).

No source says how Apple counts an emoji or another character outside the Basic Multilingual Plane (one character? two? four bytes?). That stays unknown.

## Decision

1. **One counting unit for every limited text of both stores: Unicode code points, trimmed (`measureField`).** The App Store keywords are counted that way: 100, commas and spaces included, the whole string after the same trim policy as every other text. `countBytes` and `unit: 'bytes'` are gone. The `unit` field stays on the specs, the API and the AI proposals (always `characters`), so a client that reads it keeps working.
2. **The maximum stays an error (`unverified: []`), not a warning.** Characters never exceed bytes, so a string over 100 characters is over 100 bytes too: it is over the limit under **both** readings Apple's pages give, and the store refuses it. Flagging it before a push is therefore never a false alarm. What we stopped flagging is the zone between 101 bytes and 100 characters, where our old reading was the stricter one and the evidence (a published string) says the store accepts it. The note on the spec says all this.
3. **A text identical to the one the store holds is never "too long".** `isOverLimit(max, value, held)` in `@kiln/core` is the one verdict: a value is over when it measures more than `max` unless it is the same text (`sameListingText`: line breaks and trailing white space normalised) as `held`, the text the store holds for it, live or its own draft (the store validated it when it was saved). A published value is proof of its own length. `held` is an optional input of the one validation owner (`checkListingField`, `validateLocaleText`, `validateListing`, `checkTextField`, `validateListingText`), of the Insights checks (`CheckLocaleText.held`), the fixes (`FixInput.held`), the readiness (`DraftLocale.held`, which `predictDraft` fills from the store's text under the staged values) and the ASO budget (`held` of `listingBudget`, `analyzeKeywordField`, `listingFit`, `listingTerms`). Where it comes from:
   - drift and the listing grid: the live side is judged against itself, the repository side against the live value (`sideProblems(platform, values, held)`);
   - the staged view and the cart: the baseline of the staged text (the editable draft, else live: `stagedBaselineOf`);
   - readiness: the store's draft as read (`draftContentOf`), and under a staged text what the store held (`predictDraft`);
   - the Insights checks and the ASO tabs: the stored listing, which is the store's own text;
   - the editor, the compare columns, the pull dialog, the tray and the text diff on the web: the stored text of the field (`usage(value, limit, unit, held)`, `measureField(info, text, held)`, `isOverLimit` in `TextDiff`).
     Not given a held value, on purpose: the repository's own files (the repository editor, the change sets, the Expo store config): there is no store text to compare with, and a repository text that no store holds has to fit.
4. **A pull no longer refuses a text for its length** (the `over_limit` skip reason is removed): the pulled text is the store's own, so by 3 it is never too long. It is written as it is, never shortened.
5. **The ASO budget agrees with the listing rule from the same functions.** `analyzeKeywordField`, `listingBudget`, `keywordFieldWaste` and the listing terms count characters (`characters`, `totalCharacters`, `compactedCharacters`, `savedCharacters`, `separatorCharacters`, `wastedCharacters`; `APP_STORE_KEYWORD_LIMIT`), `over` is `isOverLimit`, and the sentence "18 of 100 characters, 82 left" / "3 over the limit of 100 characters" is built once (`meterText` of the web's `listing/edit.ts`) for the editor, the budget meter and the keyword field line. The unused `keywordMeter` is deleted.
6. **Bytes remain only where a file is meant**: image file sizes (asset rules `bytes`, `file_too_large` with `unit: 'bytes'` in the staged problems, upload caps). They are file sizes, not text.

## If Apple refuses a value anyway

Our reading is a guess where Apple's two pages disagree. If Apple refuses a keywords value at push (for example a string of at most 100 characters that Apple counts in bytes), its own message must reach the person. It does: a refused write is a `StoreError` whose message carries Apple's code, title and detail (`appleError`), the server answers `422 store_rejected` with that message and the store's body, and the web shows it. Two tests pin it (`appstore-draft.test.ts` for the connector, `store-draft.test.ts` for the answer). The next preview or submit check does not hide it either: a text Kiln flags is still an error, and a text Kiln does not flag but Apple refuses is Apple's message, not ours.

## What is not known

- Apple's exact rule: 100 bytes (Apple's help page), 100 characters (the 2013 article, the product page, the published 101-byte string), or characters on some scripts and bytes on others. We cannot see the reporter's data.
- How emoji and other non-BMP characters count. We count one code point each.
- Whether the store trims leading white space (we trim both ends; the push keeps leading white space, which under-counts by at most a few).
- The demo seed holds no real store: it has one French keyword field of exactly 100 characters and 106 bytes as a regression case (`demo/content.ts`, `demo.test.ts`).

## Consequences

- No migration. The wire keeps `unit` (always `characters`) and the names of the problem codes. Renamed fields (keyword budget and report): `bytes` is `characters`, `separatorBytes` and the others are `...Characters`; `over_limit` is no longer a pull skip reason. The `unit` of the staged problems is still `characters | bytes` because `file_too_large` is a file size.
- Strings: the byte messages are removed in en, de, es and fr (`listing`, `aso`, `insights`, `ai`, `core`, `common`, `repositories`).
- A published value that is over the limit as we read it is no longer reported anywhere (the listing, the matrix, readiness, the ASO budget).
