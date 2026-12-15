# Connect an AI assistant (MCP)

Kiln can act as an [MCP](https://modelcontextprotocol.io) server, so Claude, Cursor and other assistants can read a workspace:
which apps are blocked, what the new reviews say, how keywords, ratings and downloads moved, what the screenshots look like and whether a change worked.
Design and rules: [ADR 0023](adr/0023-mcp-server.md); what is read and why: [ADR 0071](adr/0071-mcp-full-read-coverage.md) (with the audit of the web
app against the tools). Wire details: [api/mcp](api/mcp.md).

**Status: tested against a fake MCP client only. See [Unverified](#unverified).**

## Turn it on

1. Set `KILN_MCP_ENABLED=true` in the server's environment and restart. While it is off, `/mcp` answers 404. Behind a proxy also set `KILN_PUBLIC_ORIGIN`
   (the links the assistant gives you to confirm things point there).
2. In the web app, **Settings → Connect an AI assistant** (owners and admins): **Create an "MCP read-only" token**. It is a `viewer` token that names only
   the read tools' actions and expires after 90 days. It is shown once, together with the configuration to paste.

## Configure the assistant

Replace the token. HTTP needs the assistant to reach the server; stdio runs a small local command that talks to the server for it (Node 22.18 or
newer; use the real path of this repository).

Claude Code, HTTP:

```sh
claude mcp add --transport http kiln https://kiln.example.com/mcp --header 'Authorization: Bearer kiln_...'
```

Claude Code, stdio:

```sh
claude mcp add kiln --env KILN_URL=https://kiln.example.com --env KILN_TOKEN=kiln_... -- node /path/to/kiln/apps/server/src/mcp/stdio.ts
```

Claude Desktop, `claude_desktop_config.json` (stdio):

```json
{
  "mcpServers": {
    "kiln": {
      "command": "node",
      "args": ["/path/to/kiln/apps/server/src/mcp/stdio.ts"],
      "env": { "KILN_URL": "https://kiln.example.com", "KILN_TOKEN": "kiln_..." }
    }
  }
}
```

Cursor, `~/.cursor/mcp.json` (HTTP; the stdio form is the same as Claude Desktop's):

```json
{
  "mcpServers": {
    "kiln": {
      "url": "https://kiln.example.com/mcp",
      "headers": { "Authorization": "Bearer kiln_..." }
    }
  }
}
```

The stdio command refuses a plain `http` address unless it is this machine, never prints the token, and is a transport only: every rule below is the
server's.

## What an assistant can do

**Read tools** (all on for the read-only token; each one needs the action of the operation it views, so a token without `analytics.read` is not offered
the timeline tools, and so on). Grouped by the question they answer; the guide `kiln://guide/conventions` has the same map.

- Apps and releases: `list_apps`, `get_app`, `list_releases`, `get_app_status` (where the release is and the next step), `get_release_overview`,
  `list_release_candidates`, `get_editable_release`, `check_play_release` (asks Google Play whether it would refuse a release; saves nothing; "no errors" is
  not "no warnings"), `get_release_notes_history`, `list_release_plans`, `list_builds`, `list_build_artifacts` (links only), `list_internal_shares`,
  `list_events`, `list_alerts`, `list_activity` (what the server runs in the background).
- What is waiting to go out (read only): `get_pending_changes`, `get_pending_overview`, `get_pending_cart_summary`, `get_pending_cart`,
  `get_pending_cart_item` (one item with its full before and after), `get_pending_item`, `get_publishing_status`, `get_publish_readiness` (the blockers of a
  submit NOW; the blockers of a failed publish are history), `list_publish_runs`, `get_staged_changes`, `get_release_asset_proposal`.
- The store listing: `get_listing` (texts per locale), `get_store_listing` (locales and base language), `get_listing_history` (how a field changed between
  syncs), `get_listing_drift`, `get_listing_checks` (limits, wasted space, untranslated text, per locale), `get_download_countries` (countries that download
  without a covering language).
- Screenshots and graphics: `get_store_graphics` (sets, devices, counts and a `ref` per image), `get_store_graphic_image`, `get_repo_graphics` (the
  repository's graphics with their problems), `get_repo_graphic_image`, `get_graphics_diff` (repository against store), `get_staged_graphic_image`,
  `get_graphics_impact` (did the newest graphics work), `list_experiments` (product page tests and custom product pages), and
  `get_competitor_graphic_image`. The four `*_image` tools return the picture as MCP **image content**.
- Reviews and quality: `list_reviews` and `list_workspace_reviews` (search with `q`, `mentions: crash`, rating, `territory`, `language`, `version`, status,
  time), `get_review`, `get_reviews_summary`, `get_reviews_overview`, `get_ratings` (rating over time, per country), `get_app_health` (crash and freeze
  rate by day and version, the regression finding), `list_testflight_feedback`, `get_testflight_crash_groups`.
- Keywords and competitors: `get_aso_summary`, `list_aso_keywords`, `get_aso_keyword_history`, `get_aso_markets`, `get_aso_fit`, `get_aso_listing_keywords`,
  `get_aso_gaps`, `get_aso_ideas`, `get_aso_coach`, `list_aso_keyword_estimates` and `list_aso_keyword_suggestions` (estimates, never Apple's score),
  `get_aso_rank_vs_downloads`, `get_aso_search_terms` (Google Play), `list_aso_competitors`, `get_competitor_history`, `list_competitor_changes`,
  `get_competitor_review_stats`, `get_aso_competitor_suggestions`, and the Apple Ads reads `get_ads_overview`, `list_ads_campaigns`, `list_ads_terms`.
- Did a change work: `get_app_lifecycle` (the store funnel (impressions, visits, installs, conversion), uninstalls, crash and rating on one axis with every event and its before and after), `get_app_timeline` (any metric by day, with the events around it and their before and after), `get_graphics_impact`, `get_tracker_status`, `list_tracker_issues` and `get_tracker_series` (the error tracker: crash-free rate or crash events per day, the biggest and new issues, as third-party text), `list_release_links` and `get_release_commits` (which tag, build and commit are one release, and the commits of a release as untrusted text), `get_lifecycle_suspects` (what could explain a move of a vital: ranked leads with their evidence, a tracker issue's top frame file matched against the files the release changed, and whether the issue's events a day grew after the release; leads, never causes, the score only orders), `list_custom_sources` (the outside sources of an app's Lifecycle: git folders, pushed marks, feeds and numeric lines, with their last read and error code and a line's unit, point count and latest point; their marks are `custom` events of `get_app_lifecycle` and their lines its `customSeries`, a separate array on the same days as `series`, never a vital and never an event; titles, names and units as untrusted text; writing them is API only), `list_watches` and `get_watch` (the follow-ups of changes: a week, two and four weeks after a release, rollout step, graphics or listing text, the verdict per vital with its lag, source and any overlapping change; a reading, never a cause),
  `get_app_report` (week, month or year against the one before), `get_insight_cards`, `get_analytics_overview` (series with source, delay and coverage;
  `breakdown` by territory, source type, app version, currency, product or duration), `get_analytics_status`, `get_analytics_product_sales`,
  `get_revenuecat_metrics` (RevenueCat's project-wide overview figures, with currency; any member who can read the app can read them).
- `whoami` (what this token may do).

**Write tools** (change only this workspace's own data; the token must name the action):

| Tool               | Action           | Also needs                       |
| ------------------ | ---------------- | -------------------------------- |
| `triage_review`    | `reviews.triage` | nothing                          |
| `save_reply_draft` | `reviews.triage` | `KILN_REVIEW_REPLY_ENABLED=true` |

A reply is only ever saved as a **draft**; a person reviews and sends it in the web app. Nothing is sent to a store from here.

**Preview tools** (show what a store action would do; never apply it). The token must name the action; the server switch must be on:

| Tool                     | Action             | Server switch                        | Confirm at      |
| ------------------------ | ------------------ | ------------------------------------ | --------------- |
| `preview_rollout`        | `releases.rollout` | `KILN_STORE_ROLLOUT_ENABLED`         | Releases        |
| `preview_store_release`  | `store.release`    | `KILN_STORE_RELEASE_ENABLED`         | Releases        |
| `preview_store_submit`   | `store.submit`     | `KILN_STORE_SUBMIT_ENABLED`          | Pending changes |
| `preview_staged_push`    | `store.push_draft` | `KILN_STORE_DRAFT_WRITE_ENABLED`     | Pending changes |
| `preview_publish_batch`  | `store.publish`    | `KILN_STORE_PUBLISH_BATCH_ENABLED`   | Pending changes |
| `preview_internal_share` | `builds.share`     | `KILN_PLAY_INTERNAL_SHARING_ENABLED` | Builds          |

A preview answer holds the preview, `confirmHash` (the `planHash` for a batch), `applied: false` and `confirmInApp.url`. **There is no apply tool and
there will not be one**: confirming needs a passkey or password ([ADR 0019](adr/0019-step-up-confirmation.md)), which an API token cannot give. You open
the link, read the preview and confirm in the app. To let an assistant preview, make a token under **API tokens** whose actions name the preview's
action (an admin token without a list never gets one).

**Resources:** `kiln://guide/conventions` (how to read the numbers, and which tool answers which question; no app data), and per app
`kiln://apps/{appId}/overview`, `release-state`, `listing/{locale}`, `aso`, `reviews`, `timeline` and `graphics` (listed through `resources/list` and
`resources/templates/list`; each is composed from tools and gated like them).
**Prompts:** `release_readiness_check`, `summarise_new_reviews`, `aso_review` (audit the search listing), `screenshot_review` (the store's screenshots next to
the competitors'), `review_fix_list` (reviews, crashes and health into a ranked fix list), `measure_change_impact` (did the change work) and
`localisation_coverage`. They hold no data and say to skip a step whose tool the token does not have.

**Reading the answers.** Times are epoch milliseconds (UTC) and days are `YYYY-MM-DD` (UTC). `null` is "no number", never zero. Keep `coverage`,
`delayDays`, `source`, `partial`, `caveats` and `verdict` in mind before comparing two periods. Money is per currency and never converted; a rank is a
position (1 is best). Ids are stable. Most tools are **compact by default** (25 items, 500 characters per text): `expand: true` returns more, `nextCursor`
pages on, and `truncated` says what was cut.

## What never happens

- No tool changes credentials, workspace settings, AI settings, feature switches, members, tokens or webhooks, and none applies, submits, publishes,
  releases, rolls out, shares a build or sends a reply.
- No secret is in a result: no credential, token, private key or download link (filtered by key name and by shape), and no binary download. The only
  binaries are the capped **pictures** of the four `*_image` tools (png, jpeg, webp or gif, at most 1.5 MB, 2 MB for repository and staged files), which
  are third party content: text drawn in them is data too.
- Review, listing, release-note, competitor, timeline-note and tester text is returned inside `<untrusted-data id="…">` markers with an id that changes with every result
  (tools derived from the registry wrap every string that looks like free text, so a new field is wrapped without anyone listing it); the server's
  `instructions`, the tool descriptions and every result `notice` tell the assistant to treat it as data. This lowers the risk of prompt injection; it
  cannot remove it. Keep write tokens off assistants that read untrusted text unless you want them to triage on its say-so.
- Results are capped (24,000 characters, 50 items per list, 2,000 characters per text; compact tools 16,000, 25 and 500) and say when something was cut.

## Limits and logs

120 MCP requests a minute per token (the API's own 300 a minute applies too); 429 with `Retry-After`. Bad tokens from one address are limited like on
the API. The audit log shows the token for every change it made (`actorType: "token"`) and one `mcp.tool_call` event per write or preview call (tool,
app id, outcome; no arguments or text). Revoke the token under **API tokens** to cut an assistant off at once.

## Unverified

- **No real client was used.** Claude Desktop, Claude Code, Cursor and the MCP Inspector were never connected. The protocol surface was built from the
  specification (revisions 2024-11-05, 2025-03-26, 2025-06-18) and tested with a fake client that speaks JSON-RPC to the app; the stdio bridge was tested
  against the real app through an in-process fetch, not as a spawned process by a real client.
- The configuration snippets follow each product's documentation as remembered; check the exact keys against its current docs.
- Remote connectors of Claude (web and desktop "custom connectors") expect OAuth, which this server does not offer (bearer tokens only): use stdio or
  Claude Code/Cursor over HTTP.
- No server-to-client stream (GET), sessions, resource subscriptions, logging or completion are implemented; clients that insist on them will not work.
- Output was checked against fakes for size and shape; real store data (very long listings, many locales) may need other caps.
- `tools/list` is about 88,140 characters with every tool on (89 tools; the test budget is 90,000, so the next tool must be paid for by shortening others; two phrases every derived tool repeated, the `appId` and `expand` descriptions, were shortened for `list_custom_sources`). How a client copes with that, and how each client shows `image` content, was not
  checked. Give an assistant a token whose `actions` list is narrower to offer it fewer tools.
- The store and competitor image tools were tested against a fake route layer; the staged image tool against the real route.

## For a module that adds read operations

A read operation becomes a tool by a tag in the registry, not by a change here: `mcp: { tool, description, units, untrusted }` on the operation. The
checklist (tags, descriptions, units, untrusted text, bounds, secrets) is in [ADR 0071](adr/0071-mcp-full-read-coverage.md#checklist-making-a-new-module-mcp-ready);
a test fails for a read that is neither tagged nor listed as not exposed.
