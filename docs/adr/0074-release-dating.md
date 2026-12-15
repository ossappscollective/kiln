# ADR 0074: Release dating: a real store date first, the git tag second, the day Kiln first saw it last

Status: implemented and tested against fakes and fixtures (2026-11-28). Migration 76 (`app_releases.released_at`). Amends [ADR 0073](0073-release-identity.md) decision 7.
API: `dateSource` and `approximate` on the events of [api/lifecycle](../api/lifecycle.md), `date` on the rows of [api/release-links](../api/release-links.md) and on the releases of
[api/apps](../api/apps.md).

## Context

ADR 0073 dated a release by "the store's date", and then admitted what that was: `app_releases.status_since`, the day **Kiln's sync first saw** the version live. For an app with a long
history that is wrong in the most visible way: Kiln is connected today, the store has had version 2.8.0 live for five weeks, the git tag `v2.8.0` is five weeks old, and the tag lost to a
"store date" of today. A lower bound had been presented as a date and had beaten a better one.

The decision (the user's): use the **real release date from the store APIs** when they give one; if they do not, the **git tag date**; Kiln's **first-seen day is the last resort**, said
to be that, and never presented as a real date.

## Decision

1. **The precedence** (`releaseDate` and `releaseDay` in `@kiln/core`, the one place):
   1. `store`: a real release date the store API gave (`app_releases.released_at`),
   2. `tag`: the date of the linked git tag (`release_links.tag_at`),
   3. `first_seen`: the day Kiln first saw the version live (`app_releases.status_since`, else `synced_at`).
      Null when none exists: a gap is a gap.
2. **Always say where the date came from.** `dateSource` (`store`, `tag`, `first_seen`) is a code from the server on a Lifecycle release event, on a row of the release links list and on
   a release of an app (`date: { day, source, approximate }`). `approximate` is true exactly for `first_seen`. The web shows `first seen <date>` (never a bare date) for it, a note in the
   Lifecycle drawer ("the day Kiln first saw the version live, not a release date; the release may be older") and a source line in the Release links table and on the Releases page.
   The text lives in the web catalogs (English, French, Spanish, German); the server sends codes.
3. **Where the real date is read: the app sync** (`readStore`), stored in the new nullable column `released_at` (migration 76, portable SQL). `NULL` is "the store did not say", never
   zero, and no value is derived from another column. A sync that has no date for a version **keeps** the one an earlier sync stored (`COALESCE`): the public lookup only knows the
   current version, and a date found once must survive the next release.
4. **What counts as a real date, per store** (see the research below):
   - **App Store, phased release**: the `startDate` of the version's phased release, when the phased release has begun (`phasedReleaseState` is not `INACTIVE`).
   - **App Store, current version**: `currentVersionReleaseDate` of the public iTunes Lookup (the same lookup Kiln already makes for ratings, storefront `US`), only for the newest live
     version, only when the lookup names **that** version (`version` equal), only when no phased start and no stored date exists yet (the lookup is rate limited), and only when the date is
     not in the future and not before the version record was created in App Store Connect (`createdDate`: a version cannot go live before it exists; an earlier date is stale).
   - **Not used as a live date**: `earliestReleaseDate` (a scheduled "no earlier than" date a person chose), `createdDate` (when the version record was made), the upload date of the build
     (`storeUpdatedAt`: the build's, not the release's), `submittedDate` of a review submission (when it was sent), `releaseDate` of the lookup (the app's first release).
   - **Google Play**: nothing. The tracks API has no date, so for Play the rule reduces to tag, then first seen.
5. **A version with no live row** (an old release, a version from before Kiln was connected) that a stored release link dates through its tag keeps the `k:tag:<link id>` event of ADR 0073
   (`dateSource: tag`). A version Kiln did see live has one event, `k:release:<id>`, dated by the whole rule: a tag no longer adds a second event, and a tag now **moves** the event of a
   version Kiln only first saw today to the tag's day.
6. **A release that is not out** (draft, in review, rejected) has no `date`: first-seen of a draft is not a release.

## Research: what each store gives as a real date

Sources: Apple's data pages (`developer.apple.com/tutorials/data/documentation/appstoreconnectapi/...`, the JSON behind the documentation site), Apple Developer Forums threads, Google's
REST reference (`developers.google.com/android-publisher/api-ref/rest/v3/...`), fetched 2026-11-28. CONFIRMED means the page says it; UNVERIFIED means a forum report, a third party or
Kiln's own earlier note, not a first-party statement, and not run against a live account.

### Apple App Store Connect

- **CONFIRMED (names and types only).** `AppStoreVersion.Attributes`: `platform`, `appStoreState` (deprecated), `copyright`, `earliestReleaseDate` (date-time), `releaseType` (`MANUAL`,
  `AFTER_APPROVAL`, `SCHEDULED`), `versionString`, `createdDate` (date-time), `downloadable`, `appVersionState`, `reviewType`, `usesIdfa`. There is **no release, live or ready-for-sale date
  attribute**, and Apple's pages give **no description** of any of them.
- UNVERIFIED (forum, no Apple reply): `createdDate` is when the version was made in App Store Connect ("Prepare for Submission"), not when it was released (thread 695330);
  `earliestReleaseDate` is the date chosen for an automatic release and is null for a version that was released manually or phased (threads 695330, 714644). Both are therefore **not live
  dates**.
- **CONFIRMED (names and types).** `AppStoreVersionPhasedRelease.Attributes`: `currentDayNumber` (integer), `phasedReleaseState`, `startDate` (date-time), `totalPauseDuration` (integer).
  UNVERIFIED (forum workaround, thread 695330, no Apple reply): `startDate` is the day the phased rollout started, which is the day the version reached its first users. Kiln's rollout
  connector already read it as UNVERIFIED. It exists only for a version a person released in phases; "release to all users at once" leaves no phased release, so **no date**.
- UNVERIFIED: `GET /v1/apps/{id}/appStoreVersions?include=appStoreVersionPhasedRelease` (the include is documented for the version list; the new read treats a rejected answer as "no
  dates", never an error).
- **CONFIRMED (names).** `ReviewSubmission.Attributes`: `platform`, `state`, `submittedDate`: when the version was sent for review, not when it went live. The appStoreVersionSubmissions
  page lists no date. Neither dates a release.
- UNVERIFIED (forum thread 775855, no Apple reply, a feedback was filed): the App Store Connect History page shows "Ready for Distribution" dates and no API read of them was found.
- **Public iTunes Lookup** (`itunes.apple.com/lookup?id=...&country=...`): Kiln already reads it for the store-wide rating (`packages/connectors/src/apple/itunes-rating.ts`). Its reply
  carries `version` and `currentVersionReleaseDate` for the **current** version only, and `releaseDate` (the first release of the app, per third parties). UNVERIFIED: the fields are not on
  Apple's pages (the existing note already says so for the rating fields), and thread 710663 reports a `currentVersionReleaseDate` that was two years older than the App Store page showed
  (no reply). It is therefore a claim to check, which is why decision 4 requires the version to match and the date to be plausible, and why a lookup failure is "no date".

### Google Play Developer API

- **CONFIRMED.** `edits.tracks`: a `Release` has `name`, `versionCodes`, `releaseNotes`, `status` (`draft`, `inProgress`, `halted`, `completed`), `userFraction`, `countryTargeting`,
  `inAppUpdatePriority`. **No date field.** `edits.bundles` (`versionCode`, `sha1`, `sha256`) and `edits.apks` (`versionCode`, `binary.sha1`, `binary.sha256`) carry no date either, so even the
  upload of a bundle cannot be dated. The release name, when Google generates one for a release with several APKs, is "generated from the date" (the page says so) but is not a stored date
  and is not parsed.
- UNVERIFIED (not found, not exhaustively ruled out): a publishing history read in the Play Console that the API does not expose. Nothing in the reference Kiln reads dates a release.
- Decision: **Google Play has no real date.** The rule gives the tag date, then the first-seen day.

## Consequences

- The Releases page and Lifecycle now tell apart three kinds of day. A person who sees `first seen` knows the release may be older.
- An app with a stored tag link (ADR 0073) and a long history is dated by its tag, not by the day Kiln was connected; an app with no repository link and no phased release still shows
  `first seen` for old versions, honestly.
- `status_since` is "last move seen by a sync": a version that went from rolling out to live reads the day it became live. That is one more reason `first_seen` is approximate.
- The iTunes Lookup is one more public request per sync of an Apple app, and only until the current version has a date. It uses the guarded fetch of the sync (the sync's own timeout and
  abort) and is **off** in tests unless a fake is passed (`appSync.currentVersionLookup`); production passes the real one.
- Left: the phased start is read on every sync (the whole version list with the include); a version released to all at once keeps no date until it is the current version during a sync that
  reaches the lookup. A release that has been replaced before the first sync after this change never gets a real date.

UNVERIFIED, together: the semantics of `startDate`, `createdDate`, `earliestReleaseDate` and `currentVersionReleaseDate` (no description on Apple's pages), the `include` on the version list,
and everything above against a live Apple account; Postgres was not run for migration 76 (the SQLite test is the same SQL; CI's `KILN_TEST_POSTGRES_URL` job runs it).
