# ADR 0075: Error tracker (Lifecycle phase L3)

Status: implemented and tested against fakes and sanitised fixtures (2026-11-28). The GlitchTip adapter was written against a **real GlitchTip 7.0.0**
([spike](../spikes/error-tracker-glitchtip.md)); the **Sentry and Bugsink adapters are UNVERIFIED**: built from their documentation with hand-written fixtures, never run
against a live instance. Builds on [0072](0072-lifecycle.md) (the page), [0073](0073-release-identity.md) (release links), [0017](0017-analytics-foundation.md) (daily facts),
[0070](0070-job-progress.md) (job progress) and [0071](0071-mcp-full-read-coverage.md) (MCP reads). API: [api/error-tracker](../api/error-tracker.md). Migration 77.

## Context

The store's crash numbers are two to five days late and see only people who share data. A tracker sees the crash the day it happens and carries the issue behind it, but
**Sentry, GlitchTip and Bugsink are not the same API**: the spike found no release health and no events-per-day statistics on GlitchTip, a different sort vocabulary, a
malformed `Link` header, issues of several apps in one project, and a `userCount` that is `0` on every issue. A single "Sentry client" would have been wrong for two of three.

## Decision

1. **One small adapter interface, one adapter per backend, a capability probe.** `TrackerAdapter` (`packages/connectors/src/error-tracker/types.ts`): `probe`, `listProjects`,
   `listEnvironments`, `listReleases`, `listIssues`, `getIssue`, `latestEvent` (the top in-app frame with a file, when the backend gives it) and `dailyCrashSeries`. Each backend
   states `capabilities` (`yes`, `partial`, `no` for ten capabilities, core `error-tracker.ts`; the tenth, `issue_daily_counts`, is [0079](0079-tracker-daily-counts.md)); connecting asks the tracker and the screen says what **will and will not be shown**
   (and a `partial` states its limit). The module speaks one vocabulary; the adapter owns the backend's sort words, query words, paging and shapes.
2. **Access is a base URL and a token, like an MCP configuration.** One workspace credential of the new kind `error_tracker` (a JSON secret `{ baseUrl, token, backend? }`; encrypted, bound
   to its owner, never returned; its address is shown as a non secret identifier, the token never). No OAuth: GlitchTip and Bugsink have plain tokens, so OAuth would only work for
   sentry.io. Each app then picks organisation, project and an optional environment from what the token can see (`app_tracker_links`). The credential guide asks for a read-only token.
3. **The address is chosen by a person, so it follows the repository's outbound rules** (the LibreTranslate and webhook rules): https only (plain http only to loopback), no user name,
   query or fragment, resolved here with every answer public unless `KILN_TRACKER_ALLOW_PRIVATE_URLS=true` (cloud metadata never), connection to the checked address, **a redirect is never
   followed**, an answer capped (6 MiB, 12 MiB for the events read), a time limit. A `Link` page URL is **re-based on our own host** (its host is never used). The generic "test
   connection" (a plain fetch) does not exist for this kind; the credentials route calls the tracker module's own test.
4. **What is stored: ids, counts, dates and short names.** `tracker_issues` (tracker id, short id, first and last release name, first and last seen, users **null when the backend does
   not report them**, events, level, status, permalink, the **title capped at 200 characters and treated as untrusted text**), `tracker_releases` (name, dates, the store version it was
   linked to), `app_tracker_links` (the link, the capability words, the sync state as a **code**). **Never a stack trace, an event payload or a user.** The latest event is read live (L4)
   and not kept. The daily numbers go to `analytics_daily` as source `error_tracker` (no table of their own); the audit holds ids and counts.
5. **Crash series, as each backend can express them, never merged with the store's crash number.**

   | Backend              | Series                                    | Definition                                                                                                                                                                                                                                                                                                                                   |
   | -------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Sentry (UNVERIFIED)  | `crash_free_users`, `crash_free_sessions` | a **rate** 0 to 1 per day from release health (`sessions`, `interval=1d`), total and `groupBy=release`; a day with no session is a gap                                                                                                                                                                                                       |
   | GlitchTip (verified) | `crash_events`                            | a **count** per day: events of the project whose exception the SDK marked unhandled (`mechanism.handled === false`), **counted** from the events list (about 46 KB each) newest first under a cap of 12 pages of 50; a read that hits the cap drops the oldest day it saw; a quiet day is a written zero; split by the event's `release` tag |
   | Bugsink (UNVERIFIED) | `crash_events`                            | a **count** per day: **every** event of the project from the hourly `event-counts` (not only crashes, not split by release); the read is cut at the 90 days the API allows                                                                                                                                                                   |

   On the Lifecycle page the tracker's vital is its own series (`tracker_crash_free` a RATE, or `tracker_crash_events` a COUNT) with `source: error_tracker`, `delayDays: 0`, and notes that
   say it sees only the users that run its SDK, that a count is not a rate, how it was counted. **Two lines, each with its source.** It shares the crash hue (the page keeps its five hues),
   is dashed, is named "Tracker: ...", and its chip is **off by default when the five store vitals are already drawn**. The split by store version (top four) is drawn in its panel in the stacked
   layout, told apart by dash and label.
6. **Release identity: tracker spellings in the resolver.** `core/release/tracker-release.ts` reads `bundleId@variant@version+build` (the spike's real shape, variant `ios` or
   `android.playstore`), `bundleId@version+build`, `version (build)`, `version+build`, `version`; the same rules as git tags: **ambiguous stays unmatched, a wrong link is worse than none**, the
   version is compared as written, another app's bundle id or another platform's variant is **ignored** (one tracker project held two apps), a build the store contradicts is a conflict, a name
   already on a release link wins. The sync stores the link in `tracker_releases.store_version` and fills `release_links.tracker_release` **only on rows that already exist** (nothing writes
   a release link by itself, as in 0073). Issues and releases of another app of the same project are left out.
7. **Sync.** Queue job `error_tracker.sync` (kind `error_tracker_sync`, steps `projects`, `releases`, `series`, `issues`, and since [0079](0079-tracker-daily-counts.md) `counts`, reported with `jobProgress.track`) once a day per connected app
   (`KILN_TRACKER_INTERVAL_MINUTES`, default 1440, `0` off) and on demand (`POST .../error-tracker/sync`, a job). Incremental by day: from two days behind the newest stored day (the tracker
   restates a day); the first read goes 30 days back (90 on Sentry). Rate limits: `Retry-After` and `X-Sentry-Rate-Limit-*` pause the next request (bounded), a long wait is an error with the
   seconds; a failure is a code, counted, and the scheduler backs off by it. **Honest lag:** tracker numbers are fresh (the newest day is today and partial until the next sync), the stores' are two
   to five days late.
8. **Operations.** Seven in the registry. Reads with an `mcp` tag: `get_tracker_status` (`apps.read`), `list_tracker_issues`, `get_tracker_series` (`analytics.read`); issue titles, release names and
   the project name are named untrusted (wrapped). Writes: probe and environments (read the tracker, `apps.write`, 20 a minute), connect (`PUT`), disconnect (`DELETE`) (`apps.write`, audited
   `error_tracker.link_set` / `link_remove` with ids), sync (`apps.sync`). The Lifecycle read gains the vital, `tracker_issue` markers (a new issue first seen in the range at **50 events or 50 users**, a
   documented constant), `tracker_release` markers (a release only the tracker knows, dated by the tracker; a linked release has the store's marker, dated by the store/git rule) and a
   `tracker` block (state, backend, capabilities, split).
9. **Suspects are L4** ([0076](0076-suspects.md)). No suspect-commit route exists in any of the three; this phase stores the issue's first release and reads the top in-app frame on demand; the matching is 0076.

## Capability table (from the spike; Sentry and Bugsink columns UNVERIFIED)

See the filled table in [the spike](../spikes/error-tracker-glitchtip.md#capability-table-filled-from-facts). In short: all three give projects, releases and issues by volume; **only Sentry has release health**;
GlitchTip gives first and last release on the list, no users, a latest event whose frames have a file only when debug files were uploaded, and no per-day statistics; Bugsink gives per-hour counts per
project but no release, no users, no level and an undocumented event payload.

## Consequences

A tracker project that holds several apps is handled by the bundle id in the release name; an SDK that writes a bare version is linked with low confidence or not at all. GlitchTip's count reads up to
about 28 MB a sync, bounded and incremental. `userCount` is not trusted on GlitchTip and is stored null. Not verified: Sentry's endpoints, field names and rate headers; Bugsink's whole API (its event `data` is
undocumented, so its frames are a seam); GlitchTip's 403 and 429; a token with fewer rights; the Postgres migration test (needs `KILN_TEST_POSTGRES_URL`, skipped). Translations to German, Spanish and French
were written for this change and are not reviewed in Weblate.
