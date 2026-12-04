# ADR 0081: What a new version has to be higher than (the create form said "2.0.2 must be higher than 115.1")

Status: implemented and tested against fakes (2026-12-04). **No real store was read for this change and the reporter's data was not available.** The cause below is what the code did with the rows the report implies (an Expo/EAS iOS app: the store lists `2.0.1 Ready for Distribution`, and an old `115.1` from April 2026, build `1015001`, uploaded before the `2.0.x` builds). **Apple's own rule for the lowest version a new one may take is not verified by us** (see "What is not known"). Builds on [0080](0080-stale-builds.md) (which taught the Overview that `115.1` is old history, not live) and [0031](0031-create-app-store-version.md) (the create). API: [api/store-version](../api/store-version.md).

## Context

After [0080](0080-stale-builds.md) the Overview said "1.6.2 on the store" and ignored `115.1`, but "Choose the build for this version" still said "2.0.2 must be higher than 115.1, the newest version that cannot be edited." and disabled "Create version 2.0.2". The app disagreed with itself: two definitions of "the version that sets the bar" were in use.

## The root cause

`createReleaseRules` (`packages/core/src/versions/rules.ts`) refused a version that was not higher than `newestNonEditableVersion`: the newest non-editable version **by version string, in any state and of any age**. 0080 fixed `liveOf` (by the store's time first) and the candidates, but left this rule alone, and both the web's offer (`createVerdictOf` of the stored releases, the "create" verdict of each build, the stepper's blocked step) and the server's authority (`evaluateChecks` of `publish/store-version.ts`, fed by the fresh `StoreVersionRow`s of the connector) asked it. A stale `115.1` therefore set the bar at 115.1 on every path. The suggested next version had the same bug in a second place: the web's `suggestedVersion` took the next patch of the highest number in the stored releases (`newestDottedVersion`), so with no prefill the form offered `115.1.1`.

An audit of every place that picks a "newest", "live", "latest" or "bar" version with a version-string compare or an ad-hoc sort is in the table below; `packages/core/src/versions/bar-guard.test.ts` now lists every file that orders version strings with what it uses the order for, so a new one has to be classified.

## Decision

1. **One function decides the bar: `versionBarOf(versions)` in `@kiln/core`**, from facts `{ version, editable, status?, at? }` (`status`: the normalized lifecycle; `at`: the store's time of the version, `storeTimeOf` = release date else the upload of its build). `createReleaseRules` (the refusal), `suggestedVersionOf` (the version offered), `analyzeCandidates` (the next step), the server's create and rename and the build verdicts all ask it; `newestNonEditableVersion` is kept as a thin delegate.
2. **The rule in plain words.** The bar is the newest readable, non-editable version **that is not older history**. It counts:
   - the live release (`liveOf`: the serving release the store made last, by its time, else by number) and every version that is not older history than it;
   - a version **on its way** (in review, approved, propagating, and on the server every state `IN_PROGRESS_STATES` names: waiting for review, processing, export compliance, pending release) **always counts, whatever its time says**.
   It leaves out a non-editable version that is neither on its way nor the live release and whose store time is **below** the live release's: a superseded, removed or stale old version such as `115.1`. Equal times are not "older". `basis` says which case it was: `time` (something was left out) or `version`.
3. **No time to judge by: as before.** When the live release has no time, or the version has none (no stored release with a build or a release date), nothing is left out and the newest by number is the bar. So a `115.1` row that carries no build still sets the bar; this is the case 0080 also leaves unsolved, and it would need the store's own marker of the current version. Nothing serves at all: the same.
4. **Where the time comes from.** Web and candidates: `ReleaseSummary` / `AppRelease` (`storeUpdatedAt`, `releasedAt`, from the last sync) through `storeVersionsOf`. Server (the create, its guard, the rename): the **fresh** rows of the connector for state and editability (a version may have moved since the sync), and the **stored** times of the same version from `app_releases` (`knownTimesOf`, `factsOf`), so the web and the server judge from the same facts. The version record's own `createdDate` is **not** used for the bar: a draft is made long before it is released, so it is not a time of release. The connector now reads it (`StoreVersionRow.createdAt`) only to order the versions the App Review Information is copied from. A test builds the same scenarios as web facts and as server rows and asserts the same answer for every probe version.
5. **The offer is the owner's.** `suggestedVersionOf`: the next patch of the bar, moved up while the store already has that number in any state; `''` when no version is known. For the user's app: `2.0.2`. The preview answers `ignored` (the versions left out of `live`), additive.
6. **The refusal names the real bar** (`must be higher than 2.0.1, the newest version that is live or on its way`), in the server's checks, the build verdicts and the web strings (en, de, es, fr).
7. **`115.2` is allowed.** It is above the bar. Whether Apple accepts it is Apple's to say; the stale row was released after, which is evidence that `115.1` does not bar a later number, not proof.
8. **The server stays the authority, and Apple's message reaches the user.** The create call is guarded and checked as before. If Apple refuses a version our check allowed, the answer is `422 store_rejected` with Apple's message and its reasons (`details`), and the web form shows exactly that and "Nothing was created."; it never says our check was right. A test fakes such an answer.
9. **Other places that decided "the live version" or "history" by number** moved to the owner: `latestRelease` of the portfolio (a replaced `115.1` with no state used to be "the latest release" and "in flight"), the metadata lock's "newest locked version" (`newestMadeFirst`, the order of `liveOf`), the on-sale version a sync dates (`services/apps.ts`), the version a release page opens on, the web's suggested version, the candidates' own history filter (`serving.slice(1)` dropped every serving release but the first, including a rolling-out one: now the rule decides). The version the App Review Information is copied from is ordered by the version record's creation time first.
10. **Platforms.** Google Play has no such rule (a Play release has version codes, no version to create: `422 not_supported`); `versionBarOf` is only asked for App Store records, and `liveOf`'s Play order is unchanged (a test pins that the store time never reorders production releases). The macOS record follows Apple.

### Every "newest / live / bar" decision found, and what was done

| Where | What it decided | Done |
| --- | --- | --- |
| `core/versions/rules.ts` `newestNonEditableVersion`, `createReleaseRules` | the bar of a create | **replaced** by `versionBarOf` |
| `core/versions/candidates.ts` `serving.slice(1)` | which serving releases are history for the "create release" plan | **replaced**: asks `createReleaseRules` with the full facts |
| `server/publish/store-version.ts` `liveVersionOf`, `evaluateChecks`, preview `live` / `suggested` | the server's refusal, the bar and the offer | **now** `versionBarOf` / `suggestedVersionOf` over fresh rows plus stored times |
| `server/publish/store-version-rename.ts` | the rename's `not_higher` and its text | **same facts** as the create |
| `server/publish/candidate-rules.ts` `createVerdictOf` | the verdict of each build, stored rows | **now** carries status and time (`storeVersionsOf`) |
| `web/lib/store-version.ts` `suggestedVersion` (`newestDottedVersion`) | the version the form offers | **now** `suggestedVersionOf` |
| `web/lib/portfolio.ts` `latestRelease` | the latest release / what is in flight | **now** `leftBehindOf`: also leaves out `versionBarOf(...).history` |
| `web/lib/app-header.ts` `buildVersionOptions` / `resolveVersion`, `lockInfo` fallback | the version a release page opens on (the header said "Version 115.1, Unknown state") | **now** old history after the rest (`leftBehindOf`); the lock fallback asks `latestRelease` |
| `core/release/metadata-lock.ts` | "the newest locked version" named in the lock message | **now** `newestMadeFirst` (store time first) |
| `server/services/apps.ts` `onSale` | which live version the public lookup dates | **now** `newestMadeFirst` |
| `core/release/review-information.ts` `reviewSourceOrder` | which version the review information is copied from | creation time first, then number |
| `core/versions/live.ts` `liveOf` | what is live | unchanged in meaning; its order is now `newestMadeFirst`, shared |
| `core/release/release-pipeline.ts`, `core/versions/candidates.ts` ordering | the newest version or build among those **not** left behind | left: they run after `liveOf` and the rule |
| `web/lib/portfolio.ts` `compareReleases`, `app-header.ts`, `releases-table.ts`, `release.ts`, `dashboard.ts` | display order (newest number first), a planned release newer than the latest release | left: display, or built on `latestRelease` |
| `core/insights/engine.ts` `versionRating`, `server/ratings/health.ts` (regression rule) | "the newest version with reviews / steady numbers" against the one before | **left, a gap**: by number; an old `115.1` that still has data would be "the newest". It needs the release times; not done here |
| `connectors/apple/appstore-draft.ts` notes history | newest creation date first | left: time first already |
| `connectors/github/git-history.ts`, `server/release-links/service.ts` | git tags in natural order | left: repository history, not the store |
| `server/listing/asset-proposal.ts` | the release before the one asked about | left: only lower versions are candidates |
| Google Play version codes (`topCodeOf`, `store-sections.ts`, `release-candidates.ts`) | the production track's codes | left: Play's rule |

## What is not known

- **Apple's exact rule** for the lowest version string a new version may take. The earlier comment in `rules.ts` said in review, approved, processing and live all count (checked by hand on a real account by the earlier author); we kept every case that comment lists and only dropped versions that are provably older than the live release. If Apple also counts a version we drop, the create is refused with Apple's own message (decision 8) and the preflight was too lenient; no real store was asked.
- **What App Store Connect reports for the stale `115.1`.** Tests cover `READY_FOR_SALE`, `READY_FOR_DISTRIBUTION`, `REPLACED_WITH_NEW_VERSION`, `REMOVED_FROM_SALE` and `DEVELOPER_REMOVED_FROM_SALE`. If the row carries no build and no release date, it has no time and still sets the bar (decision 3).
- The reporter's rows, the ASC responses and the EAS data were not available; the fixtures are a reading of the screenshot.
- The stored times may be a sync old; a version that appeared since has none and is not judged older.
- A processing version is read by the connector's map as `rolling_out`; the server reads it as on its way for the bar. A stored `rolling_out` row from a real phased release is serving and is compared by time like the live one.
- Postgres variants of the server tests were not run (skipped without `KILN_TEST_POSTGRES_URL`). Real data, a real create and a real refusal text were not seen.

## Consequences

- No migration. `StoreVersionRow` gains the optional `createdAt`; the preview gains `ignored`; the web's `VersionPreview` reads it as optional.
- `docs/state-model.md` (single owners) and `docs/api/store-version.md` are updated.
- The demo's Demo Focus on iOS lists the old `115.1` version (replaced, April) beside the live 1.6.2, and its editable read now answers "no editable version" (it invented one): the build step shows the create form offering 1.7.0 for the newest build. The demo has no version-create connector, so the button itself does not complete in it. Screenshots: [create form, light](../assets/screenshots/21-create-version-bar-light.png), [dark](../assets/screenshots/21-create-version-bar-dark.png).
