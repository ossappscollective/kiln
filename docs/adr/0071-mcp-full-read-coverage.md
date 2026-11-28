# ADR 0071: MCP reads everything an ASO, screenshots and reviews analysis needs

Status: implemented and tested against a fake MCP client, like [0023](0023-mcp-server.md). **Never run against a real client** (Claude, Cursor, the MCP
Inspector): see [mcp](../mcp.md#unverified). Extends 0023; nothing in it is relaxed except that a few tools now return pictures.

## Context

An assistant that is asked "why did our downloads fall, and what should the screenshots and the keywords say" needs what a person sees in the web app:
the timeline with the effect of each change, the ratings and crash health, the Insights cards, keyword ranks and the competitors' changes, the screenshot
sets (as pictures, not as file names), the experiments, the listing as it was and as it is, and the reviews, searchable, with the crash mentions. The MCP
server of 0023 covered the store listing, reviews, keyword ranks and an analytics overview, and every other read had to be added as a hand written
catalog entry. A parallel stream (Lifecycle: vitals timeline, releases, commits, error tracker, suspects) will add more reads and must not need a change
in `mcp/` to reach an assistant.

## Audit

Every read operation of the registry that an API token may call (163 of the 182 `GET`s; 37 had a tool before this ADR, 76 have one now, the other 87 are
reviewed below) was checked against what the web app shows. `mcp-coverage.test.ts` keeps this audit true: it fails for any such read that is neither a tool nor listed with its reason.

| What a person sees (web app)                                                | Operation                                                                                                  | Before              | Now                                                                                                                                                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Apps, versions, release state, candidates, notes history, plans             | `listApps`, `getApp`, `getReleasePipeline`, ...                                                            | tools               | unchanged                                                                                                                                                    |
| Live listing per locale, locales and base language, repo/store drift        | `getLiveListing`, `getStoreListing`, `getListingDrift`                                                     | tools               | unchanged                                                                                                                                                    |
| **How a listing field changed between syncs**                               | `getListingHistory`                                                                                        | gap                 | `get_listing_history`                                                                                                                                        |
| **Listing checks per locale (limits, wasted space, untranslated)**          | `getAppListingChecks`                                                                                      | gap                 | `get_listing_checks`; prompt `localisation_coverage`                                                                                                         |
| **Countries that download without a covering language**                     | `getAppInsightsCountries`                                                                                  | gap                 | `get_download_countries`                                                                                                                                     |
| Staged changes, cart, what blocks a submit, publishing now                  | `getStagedChanges`, `getAppPendingCart`, ...                                                               | tools               | unchanged                                                                                                                                                    |
| **One cart item with its full before and after**; a pushed or approved item | `getAppPendingCartDetail`, `getAppPendingItemDetail`                                                       | gap                 | `get_pending_cart_item`, `get_pending_item` (read only)                                                                                                      |
| **Batch publishes of an app and why a step failed**                         | `listStorePublishRuns`                                                                                     | gap                 | `list_publish_runs`                                                                                                                                          |
| **What changed in the repository since the last release**                   | `getReleaseAssetProposal`                                                                                  | gap                 | `get_release_asset_proposal`                                                                                                                                 |
| **Screenshot sets of the store: devices, counts, order**                    | `getAppStoreImages`                                                                                        | gap                 | `get_store_graphics`                                                                                                                                         |
| **The screenshots themselves**                                              | `getStoreImageThumbnail`                                                                                   | gap                 | `get_store_graphic_image` (MCP image content)                                                                                                                |
| **Graphics in the repository with their problems; the images**              | `getAppAssets`, `getAppAssetFile`                                                                          | gap                 | `get_repo_graphics`, `get_repo_graphic_image`                                                                                                                |
| **Repository graphics against the store's**                                 | `getAppAssetDiff`                                                                                          | gap                 | `get_graphics_diff`                                                                                                                                          |
| **Uploaded or fixed images not yet sent**                                   | `getStagedAssetBlob`                                                                                       | gap                 | `get_staged_graphic_image`                                                                                                                                   |
| **Did the newest screenshots work**                                         | `getAppGraphicsImpact`                                                                                     | gap                 | `get_graphics_impact`                                                                                                                                        |
| **Experiments and custom product pages**                                    | `listAppExperiments`                                                                                       | gap                 | `list_experiments`                                                                                                                                           |
| Reviews: list, filter by rating, status, reply                              | `listReviews`, `listWorkspaceReviews`                                                                      | tools, few filters  | the same; **`q`, `mentions: crash`, `territory`, `language`, `version`, `until` added**                                                                      |
| Review statistics, inbox statistics                                         | `getReviewsSummary`, `getWorkspaceReviewsSummary`                                                          | tools               | unchanged                                                                                                                                                    |
| **TestFlight feedback and crash groups**                                    | `listTestflightFeedback`, `getTestflightCrashGroups`                                                       | gap                 | `list_testflight_feedback`, `get_testflight_crash_groups`                                                                                                    |
| **Ratings over time, per country; crash and freeze health**                 | `getAppRatings`, `getAppHealth`                                                                            | gap                 | `get_ratings`, `get_app_health`                                                                                                                              |
| **Insights cards**                                                          | `getAppInsights`                                                                                           | gap                 | `get_insight_cards`                                                                                                                                          |
| **Timeline: a metric by day, the events, before and after**                 | `getAppTimeline`                                                                                           | gap                 | `get_app_timeline`                                                                                                                                           |
| **Weekly, monthly, yearly report**                                          | `getAppReport`                                                                                             | gap                 | `get_app_report`                                                                                                                                             |
| Analytics series; product sales; RevenueCat; sources                        | `getAppAnalyticsOverview`, ...                                                                             | tools; no dimension | the same; **`breakdown` (territory, source type, app version, currency, product, duration) added**; any metric by day through `get_app_timeline`             |
| Keywords, ranks, history, summary, coach, gaps                              | `listAsoKeywords`, `getAsoKeywordHistory`, ...                                                             | tools               | unchanged                                                                                                                                                    |
| **Fit, ideas, markets, listing keywords, competitor suggestions**           | `getAsoFit`, `getAsoIdeas`, `getAsoMarkets`, ...                                                           | gap                 | `get_aso_fit`, `get_aso_ideas`, `get_aso_markets`, `get_aso_listing_keywords`, `get_aso_competitor_suggestions`                                              |
| **Keyword popularity and difficulty estimates; related terms**              | `listAsoKeywordEstimates`, `listAsoKeywordSuggestions`                                                     | gap                 | `list_aso_keyword_estimates`, `list_aso_keyword_suggestions` (estimates, null is no estimate)                                                                |
| **Rank against downloads; Google Play search terms**                        | `getAsoRankVsDownloads`, `getAsoSearchTerms`                                                               | gap                 | `get_aso_rank_vs_downloads`, `get_aso_search_terms`                                                                                                          |
| **Competitors: listing changes, snapshots, reviews, screenshots**           | `listAsoCompetitorChanges`, `getAsoCompetitorHistory`, `listAsoCompetitorReviews`, `getAsoCompetitorImage` | only the list       | `list_competitor_changes`, `get_competitor_history`, `get_competitor_review_stats`, `get_competitor_graphic_image`                                           |
| **Apple Ads totals, campaigns, search terms**                               | `getAdsOverview`, `listAdsCampaigns`, `listAdsTerms`                                                       | gap                 | `get_ads_overview`, `list_ads_campaigns`, `list_ads_terms`                                                                                                   |
| **The alert inbox**                                                         | `listAlerts`                                                                                               | gap                 | `list_alerts`                                                                                                                                                |
| Builds, test builds, internal shares (links only)                           | `listBuilds`, ...                                                                                          | tools               | unchanged                                                                                                                                                    |
| Rollout state, submit state, release state (reads the store)                | `getRolloutState`, `getStoreSubmitState`, `getStoreReleaseState`                                           | previews only       | **not exposed**: they read the store behind a server switch; `get_app_status`, `get_publishing_status` and `get_pending_changes` answer the question without |
| Repositories, CI runs, EAS, change sets                                     | `listWorkflowRuns`, ...                                                                                    | not exposed         | **not exposed**: release engineering, not ASO (the Lifecycle module brings commits and builds)                                                               |
| Products and prices, release plans' templates, AI advice and settings       | `listAppProducts`, `listAppAiSuggestions`, ...                                                             | not exposed         | **not exposed** here: outside the ASO scope or advice, not evidence. One tag each when wanted                                                                |
| Credentials, members, audit, settings, webhooks, tokens                     | -                                                                                                          | never exposed       | never exposed                                                                                                                                                |

The complete list of what is left out, with the reason, is `NOT_EXPOSED` in `apps/server/src/mcp-coverage.test.ts`.

Two web features were found to be covered only in part, not missing: the review search with crash-word detection exists in the route (`mentions=crash`,
the phrase list of `modules/ratings/crash-words.ts`) but the tool did not pass it; the analytics `breakdown` exists in the route but the tool did not pass it.
Both are passed now.

## Decision

1. **Tools come from the registry, by a tag on the operation.** `Operation.mcp` (`operations/openapi.ts`) turns an operation into a read tool:
   `mcp: { tool, description, units, untrusted, verbose, limits, image }`. `mcp/derive.ts` builds the tool: arguments are the path parameters (`id` and
   `appId` are `appId`) and the query parameters of the operation, with its own zod constraints; the permission, app restriction, token allow-list and
   rate limit are the operation's own (the checks of 0023 run unchanged); the answer is the route's answer shaped by `shape.ts`. Nothing is written in
   `mcp/` to add a read. The tag also puts `x-kiln-mcp-tool` in the OpenAPI document, and the actions of the tools feed the "MCP read-only" token preset.
   Curated tools (`mcp/tool-defs.ts`) stay for what needs a reshaped answer (the review views, the listing rows) and for write and preview tools.
2. **Only a safe read can carry the tag.** `deriveTools` refuses (and a test reports) an operation that is not a `GET` with `risk: 'read'`, that tokens
   cannot call, whose tool name is not `snake_case` or starts like an action (`apply_`, `publish_`, `send_`, `delete_` ...), whose name is taken, or whose
   query clashes with a path argument or with `expand`. A wrong tag never reaches a client and never stops the server.
3. **Free text is wrapped by default.** A derived tool wraps, in `<untrusted-data>` as in 0023, every string that is not plain (it has white space or markup,
   or is longer than 80 characters), whatever its key; `untrusted` lists the keys whose single words are text too (a keyword, a competitor name). A new
   field with new text is therefore wrapped without anyone listing it. The notice and the marker rules are 0023's.
4. **Compact by default, `expand` on request.** A derived tool answers with at most 25 items per list, 500 characters per text and 16,000 characters in
   all; `expand: true` raises that to the caps of 0023 (50, 2,000, 24,000); a tool may declare `limits` for series that must stay whole (timeline, ratings and
   health: 120 points) and `verbose` fields that the compact form leaves out and names (`omittedFields`). What was cut is always reported (`truncated`).
   Lists page with the route's own `cursor`, `before` or `offset` and its own `limit` cap. Nothing is summed, rounded or defaulted: `null` stays `null`.
5. **Units and coverage are said, not guessed.** Every tagged tool says in `units` how to read its numbers (days are UTC, money is per currency, a rank is a
   position, `null` is no number, what `delayDays`, `coverage`, `partial`, `verdict` and `caveats` mean). The server `instructions` and the resource
   `kiln://guide/conventions` repeat the rules once. Times are epoch milliseconds (UTC) and days are `YYYY-MM-DD` (UTC): the routes' own.
6. **Pictures are MCP image content, behind the same gates.** Four tools (`get_store_graphic_image`, `get_repo_graphic_image`,
   `get_competitor_graphic_image`, `get_staged_graphic_image`) are derived from the image routes (`mcp.image: { maxBytes, source }`). They call the same
   routes (host allow-lists, SSRF checks and sniffing of the route), read the bytes through the dispatcher with a cap of 1.5 MB (2 MB for repository and
   staged files; larger is `too_large`), accept png, jpeg, webp and gif only (never svg), and return one `image` content item next to a text envelope with
   the source, type and size. The bytes are never repeated in the text and never in `structuredContent`. Pictures and the text drawn in them are third party
   content: the result carries an `imageNotice` and the instructions say so. The binary download of a build and the original 8 MB store file stay
   unexposed: there is still no tool that returns a download link or a binary other than these capped pictures.
7. **Resources and prompts help the agent start.** Resources `kiln://apps/{appId}/aso`, `reviews`, `timeline`, `graphics` (each composed from tools and gated
   like them) and `kiln://guide/conventions` (no app data: units, UTC, null, caps, untrusted text, which tool answers which question). Prompts:
   `aso_review` (fuller), `screenshot_review`, `review_fix_list`, `measure_change_impact`, `localisation_coverage`, besides the two of 0023. A test pins that every
   tool a prompt or the guide names exists. Prompts say to skip a step whose tool is not offered.
8. **A tripwire keeps the audit true.** `mcp-coverage.test.ts` fails for a read that a token may call and that is neither a tool nor listed with a reason, and
   for a reason that went stale. A module that lands reads fails it until each is tagged or explained, so a read is never left out by accident and never
   exposed by accident either.
9. **Read only.** No write tool is added. Everything here is a `GET` of risk `read`. The pending cart and the step-up confirmation stay the only way to change
   a store, and a person is the only one who confirms.
10. **Reads that contact the store are reads.** `get_store_graphics` reads the store through the app's credential (the route audits it as `credential.use`,
    purpose `store.images_read`, keeps the answer 60 seconds and has its own workspace rate limit); the image tools fetch store and competitor images
    through the routes' proxies. Both are reads under the token's own permission; the credential is never in a result.

## Checklist: making a new module MCP ready

A module (Lifecycle is the first) is MCP ready when its read operations are in the registry and carry this. No file of `mcp/` changes.

1. **Register the operation** in `modules/<id>/operations.ts` with `method: 'get'`, `risk: 'read'`, an `access` action that tokens may hold, and `appScope`
   (`param` for an app route, `list` for a workspace list that is filtered to the token's apps). Without `appScope` an app-restricted token does not see
   the tool (it would be workspace wide).
2. **Tag it**: `mcp: { tool: 'get_<what>', description, units, untrusted, ... }`. The name is `get_`, `list_` or `check_` plus what it returns, never an action.
   `description` says what the answer is for, in a sentence or two, not the route's reference text. Keep it under about 700 characters: the catalog is read
   in full for every conversation (the whole `tools/list` is held under 90,000 characters).
3. **Say how to read the numbers** in `units`: time zone and format of times and days, the unit of every rate and amount (and that money is per currency),
   what `null` means (no number, never zero), lag (`delayDays`), coverage and partial answers, and what is an estimate. A series keeps its `null`s, its
   `coverage`, `source` and `delayDays` fields: do not drop them in the route's answer to make it smaller.
4. **Say what is third party text.** Free text is wrapped for you. List in `untrusted` the keys that hold single words of third party text (commit author,
   release name, error type, competitor name, keyword). Commit messages, issue titles, stack traces, review text and error messages are untrusted: never
   build them into a sentence of your own in the answer, send the parts.
5. **Send codes, not sentences**, where the repository does (`{ code, params }`, enum values): the assistant reads English; the screens translate.
6. **Bound the answer.** Declare `limit` (with a `max`) and a `cursor` or `before` on a list; a series declares a range cap. If a series must stay whole, set
   `mcp.limits.maxArray`; if a part is long and rarely needed, list its key in `verbose`. Stable ids (`id`, `ref`, `eventId`) must be in the answer so another
   tool can be asked about them.
7. **No secrets and no downloads.** A credential, a token, a signed URL, a connection string or a DSN is not in the answer (the shaper removes by key name and
   shape, but the route must not send it). A route that returns bytes is a tool only through `mcp.image` and a picture type.
8. **Test it**: the registry tests (every operation exists, its action is the route's) cover the route; `mcp.test.ts` has the pattern for a call through
   `tools/call` with a token that lacks the action (it must be unknown) and one restricted to another app (it must be `not_found`).
9. **If an operation must not be a tool**, add it to `NOT_EXPOSED` in `mcp-coverage.test.ts` with the reason. Writes are never tagged: see the next section.

## Writes (proposal only, not built)

An assistant that can read this much will want to act on it. No write tool is added by this ADR. If one is wanted, the only acceptable shape is the one of
0023: it changes the workspace's own data, needs the action named in the token's `actions` list, and never touches a store.

- `stage_listing_text` and `stage_release_field`: put one proposed text into the pending cart (what the web editor's "stage" does), with the same validation.
  The cart is the single place where a change waits for a person; a push or publish still needs the preview and the step-up confirmation of
  [0015](0015-pending-and-batch-publish.md) and [0019](0019-step-up-confirmation.md), which a token cannot give.
- `add_timeline_event` and `save_experiment_note`: the person's own notes, so an assistant can mark "I changed the subtitle". Own data, audited, no store.
- Not proposed: staging graphics (a binary upload by an assistant needs a design of its own), review replies beyond the draft of 0023, anything that sends,
  pushes, submits, releases or rolls out, and anything that changes settings, credentials, tokens, members or webhooks.

## Consequences

- Adding a read tool is a tag on its operation; a module that lands reads must decide on each one (the tripwire).
- The catalog is larger: 87 tools (39 derived), about 85,000 characters of `tools/list` for a token that may use all of them and every switch on. An assistant that cannot afford that
  should be given a token whose `actions` list is narrower (tools it may not use are not listed), which is also the right least-privilege answer.
- A derived answer is the route's answer, capped. It is not curated: a field the route adds shows up, wrapped if it is text. The route's schema, not this
  folder, is where an answer's shape is decided and documented.
- Image content needs a client that renders it; the text envelope says what the picture is (source, type, size) for a client that does not.
- The tools are views of operations, so a change to a route's query is a change to a tool's arguments (the schemas are the same objects).

## Unverified

- No real client was used (see [mcp](../mcp.md#unverified)); in particular how Claude Desktop, Claude Code and Cursor present `image` content, and whether they
  cut a catalog of this size.
- The image routes were exercised through the staged image route; the store and competitor image routes (they need a CDN) were exercised against a fake
  dispatcher only.
- Real store data (very long listings, many locales, many competitors) may need other caps than the compact defaults.
