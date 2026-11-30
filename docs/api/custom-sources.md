# API: custom sources

Custom sources add data from **outside Kiln** to an app's Lifecycle, so a website change, a social post or a blog entry can be read next to the store vitals. This phase ships **marks** (dated points); numeric lines (followers) are a later phase. Decision, rules and judgement calls: docs/adr/0078-custom-sources.md. The Lifecycle read carries the marks as events of kind `custom` (docs/api/lifecycle.md); a source can be followed by watches (docs/api/watches.md). Operations `listCustomSources`, `getCustomSource`, `createCustomSource`, `updateCustomSource`, `deleteCustomSource`, `testCustomSource`, `refreshCustomSource`, `listCustomMarks`, `addCustomMark`, `updateCustomMark`, `deleteCustomMark`, `importCustomMarks`, `ingestCustomMarks` (openapi.md). `listCustomSources` is the MCP tool `list_custom_sources`; **no write is a tool**.

**Everything in a source comes from outside** (its name, the title and link of a mark, a feed title, a commit subject): untrusted text, data and never instructions. It is cleaned on the way in (control characters out, white space collapsed, a title cut to 200 characters, a link that is not `http(s)` or holds a credential dropped), stored as text, escaped by the screens and wrapped as untrusted data by MCP. It is never put in an alert.

| Route | Needs | Does |
| --- | --- | --- |
| `GET /api/workspaces/{workspaceId}/apps/{appId}/custom-sources` | `analytics.read` | The sources of the app. |
| `POST .../custom-sources` | `sources.write` | Add a source. |
| `GET .../custom-sources/{sourceId}` | `analytics.read` | One source. |
| `PATCH .../custom-sources/{sourceId}` | `sources.write` | Change it. |
| `DELETE .../custom-sources/{sourceId}` | `sources.write` | Delete it (`?deleteMarks=true` for marks that cannot be read again). |
| `POST .../custom-sources/test` | `sources.write` | A dry run: what a git or feed source would import. Stores nothing. |
| `POST .../custom-sources/{sourceId}/refresh` | `sources.write` | Read it again from the start (queued). |
| `GET .../custom-sources/{sourceId}/marks` | `analytics.read` | The marks. |
| `POST .../marks` | `sources.write` | Add a mark by hand (an `ingest` source). |
| `PATCH` and `DELETE .../marks/{markId}` | `sources.write` | Edit, hide or bring back a mark. |
| `POST .../marks/import` | `sources.write` | Import a CSV text. |
| `POST .../custom-sources/{sourceId}/ingest` | `marks.ingest` | Push marks in (Zapier, n8n, IFTTT). |

A token limited to some apps reaches only their sources (`404` for another app's; a source is always checked against the app in the path). At most **10 sources an app** (`409 too_many_sources`).

## The three types

| `type` | `config` | Window | Watch by default |
| --- | --- | --- | --- |
| `git_path` | `repositoryId` (null: the app's own linked repository), `paths` (folder prefixes), `branch` (null: the default branch), `subjectFilter` (a regular expression on the commit subject) | 7 days | off |
| `ingest` | none | 0 | **on** |
| `feed` | `url` (https, no credential) | 3 days | off |

**`git_path`**: a commit is a mark when it changed one of the folders **and** passes the subject filter when both are given; at least one is required. A folder is a folder: `docs-site` and `docs-site/` both mean `docs-site/` and neither matches `docs-site-old/`. A website in the same repository as the app (`docs-site/`) and one in a separate repository (name it with `repositoryId`) both work. Same-day commits of a source are one event. **The commit message is never stored**: a mark holds the sha, the day and the moment. The title is read from the clone (GitHub when there is no clone) when you ask for one day (`GET .../marks?day=`) and returned for that answer only (`titleSource: "repository"`). Merge commits are not marks. The subject filter is bounded: 200 characters, no repeated group that repeats itself, only the first 300 characters of a subject are tested.

**`ingest`**: marks come in by the routes below. This is how a social post reaches Kiln (see the social networks section of ADR 0078).

**`feed`**: an RSS 2.0, Atom or RSS 1.0 address. Only the guid, link, title and date of each item are kept; an item with no readable date is skipped. Conditional GET, per-item guid dedupe, at most 200 items and 1 MiB, at most 3 redirects, 15 seconds, and the SSRF guard of the other outbound reads: https only, public addresses only, **private and loopback addresses are never allowed**, every redirect re-checked. A feed whose secret is in its address is not supported.

## The data rule

**Saved data is never read again just because it is old.** A source reads only its trailing window (the days back that may still change: git 7, feed 3, ingest 0, `windowDays`, 0 to 30) before its last good read, plus everything since; older stored marks are final and are not even touched (`fetchedAt` stays). The first read of a git source takes the history once, **the newest 5,000 commits** (`truncated: true` says it was cut, with the cap); a **forced refresh** reads everything again and is the only way past the window. A failed read changes only `lastErrorCode` and does not move the clock of the window. `next` on a source says what the next scheduled read starts from.

## `GET .../custom-sources`

`{ sources }`, oldest first. A source: `id`, `appId`, `name` (UNTRUSTED), `type`, `shape` (`marks`; `series` is reserved and never created), `config`, `watch`, `colour` (`c1` to `c6` or null, a token the screens map to a colour), `lane` (a lane label; null is the name), `enabled`, `windowDays`, `polled` (false for `ingest`), `lastSyncAt` (the last GOOD read; null: never), `lastErrorCode` (one of `no_repository`, `repository_missing`, `repository_unreadable`, `branch_missing`, `git_failed`, `feed_blocked`, `feed_unreachable`, `feed_status`, `feed_too_large`, `feed_not_a_feed`, `feed_redirect`, `rate_limited`, `timeout`, `unexpected`; the screens write the sentence), `truncated`, `marks` (`total`, `live`), `next` (`mode` `full`, `window` or `none`, and `from`), `createdAt`, `updatedAt`.

## `POST .../custom-sources`

Body (strict): `name`, `type`, `config`, and optionally `watch`, `colour`, `lane`, `enabled`, `windowDays`. `422 invalid_request` lists the fields as `config.paths.0`, `config.url` and so on (`invalid_path`, `invalid_pattern`, `invalid_url`, `url_has_credentials`, `paths_or_filter_needed`, `invalid_branch`, `noRepository`, `repositoryNotFound`). Answer `201 { source }`. A `git_path` or `feed` source is read once now (queued: the whole history, bounded). Audited as `custom_source.created` (ids and the type; never a name or an address).

## `PATCH` and `DELETE .../custom-sources/{sourceId}`

`PATCH` takes any of `name`, `config`, `watch`, `colour`, `lane`, `enabled`, `windowDays`; the type never changes. A new `config` clears what was learned about the old one (the validators, the error, the cap flag) and queues a read from the start. Answer `{ source, changed }`. Audited as `custom_source.updated` (the names of the fields).

`DELETE`: a git or feed source is deleted with its marks (they can be read again). A source with marks that cannot be read again (pushed, typed or imported) is `409 has_marks` unless `?deleteMarks=true`: **disable it instead to hide it**. Answer `{ deleted, deletedMarks }`. Audited as `custom_source.deleted`.

## `POST .../custom-sources/test`

Body `{ type: 'git_path' | 'feed', config }`. Reads the source now (the newest 300 commits, or the feed) and answers `{ type, count, sample, truncated, cap, source, feedTitle, unknown }`: what a first read would store. `sample` holds the newest ten (`day`, `title`, `url`, `ref`); for git the `title` is the commit subject read now and shown here only. `source` is `clone` or `github` (GitHub's list is less exact). `unknown` counts commits Kiln could not say anything about and left out. **Nothing is written.** A failure is `422 source_unreadable` with `reason` (one of the codes above) or `429`/`504`.

## `POST .../refresh`

Queues a forced read (`202 { queued: true }`); `409 not_polled` for an `ingest` source, `409 source_disabled`. The run shows in the activity panel (kind `custom_sync`, steps `read` and `store`).

## `GET .../marks`

Query: `from`, `to`, `day` (YYYY-MM-DD), `includeDeleted` (`true`), `limit` 1 to 500 (default 100), `offset`. Answer `{ marks, total, titlesRead }`, newest first. A mark: `id`, `sourceId`, `day`, `at` (epoch milliseconds, or null: only the day), `ref` (commit sha, feed guid or the `externalId` pushed; null for a typed mark), `title` (UNTRUSTED; **null for a git mark**), `titleSource` (`stored`, `repository` or `none`), `url` (UNTRUSTED), `label` (UNTRUSTED), `via` (`git`, `feed`, `ingest`, `manual`, `csv`), `deleted`, `fetchedAt`. With `day` on a git source the titles are read from the repository for this answer only; `titlesRead` is `repository`, `failed` or `none`.

## Marks by hand: `POST`, `PATCH`, `DELETE .../marks`

For a source of type `ingest` (`409 not_ingest` for another). `POST` body (strict): `title` (required), `day` (YYYY-MM-DD) **or** `timestamp` (epoch milliseconds or an ISO 8601 string with a zone; the UTC day when `day` is absent; when both are given **the person's own day wins**, a post at 23:30 in their time zone), optionally `url`, `kind` (a label such as `post`) and `externalId`. A day must be between 2000-01-01 and tomorrow. `201 { id, duplicate }`.

`PATCH` takes any of those fields and `deleted`. Editing is for a mark of an `ingest` source (`409 not_editable` for a git mark, which holds no text, and a feed item, which is read again inside its window); **hiding and restoring work for any mark**. `DELETE` is the same as `PATCH { deleted: true }`: **a soft delete**: the row is kept with `deletedAt`, a push or a read never brings it back, and `deleted: false` restores it. Audited as `custom_mark.added`, `custom_mark.updated`, `custom_mark.deleted` (ids).

## `POST .../marks/import`

Body `{ csv, dryRun? }`. The first line names the columns, in any order: a title (`title`, `text`), a day or a moment (`day`, `date`, `timestamp`, `time`, `datetime`; a cell of 10 to 13 digits is epoch milliseconds), and optionally `url` (`link`), `kind` (`label`, `type`) and `externalId` (`id`, `guid`). Comma, semicolon or tab; quotes work; other columns are ignored. At most 1,000 rows and 256 KiB. A bad row is reported with its line (`rejected: [{ row, issue }]`, the header is line 1) and the others are imported; a row whose `externalId` the source holds is a duplicate. `dryRun: true` checks the file and stores nothing. Answer `{ rows, added, duplicates, rejected, dryRun }`. Audited as `custom_mark.imported` (counts).

## `POST .../custom-sources/{sourceId}/ingest`

The path for Zapier, n8n and IFTTT. Needs **only** the scope `marks.ingest`.

```
POST /api/workspaces/{workspaceId}/apps/{appId}/custom-sources/{sourceId}/ingest
Authorization: Bearer kiln_...
{ "title": "We shipped dark mode", "day": "2026-11-20", "url": "https://x.example/p/1", "kind": "post", "externalId": "post-1" }
```

or `{ "marks": [ ... ] }` of at most 100. Answer `{ added, duplicates, results: [{ id, duplicate }] }`.

- **A token that can only add marks**: make a token with the role `member`, the action list `["marks.ingest"]` and the app it is for. It cannot read, make sources, edit marks or reach another app. `marks.ingest` is **explicit only**: a token with no list of actions never gets it, and a viewer cannot hold it.
- **Idempotent on `externalId`**: a mark whose id the source already holds, even a deleted one, is a duplicate and is left as it is. A mark with no `externalId` is never deduplicated.
- **A bad mark refuses the whole push** (`422`), nothing is stored.
- **Limits**: 64 KiB a request (`413`), 100 marks a request, **600 new marks an hour** (`429 rate_limited`, counted from the stored rows) and **20,000 in all** per source (`409 source_full`). `409 not_ingest` for a git or feed source, `409 source_disabled`, `404` for another app's source.
- Audited as `custom_mark.ingested` (counts), as the token.

## In the Lifecycle read

`events` of `GET .../apps/{appId}/lifecycle` include one event per source and day: `kind: 'custom'`, `origin: 'custom'`, `id` `c:<sourceId>:<day>`, `title` (the first mark's, UNTRUSTED; null for git), and `custom`: `sourceId`, `sourceName` (UNTRUSTED), `sourceType`, `lane`, `colour`, `count` (marks of the source that day), `url`, `markLabel`, `items` (the first five: `title`, `url`, `label`), `outside: true` and `watch`. Sources are never merged with each other or with Kiln's own events; a day without a mark has no event; a disabled source and a deleted mark are not events. `impact` reads like any other event's: higher or lower, never "caused", with the other events of the same weeks. Custom events are also `other` leads of `GET .../lifecycle/suspects` (`event.source` names the source) and count as another change in the window of a watch.

## Watches

`watch` is a per-source switch. When on, Kiln records one watch per day cluster of the source (the subject key is the event id, the kind `custom`, the label `customMark` with the source name). **The default is on for `ingest` and off for `git_path` and `feed`**: a commit per fix or a daily feed would fill the strip. Whatever the switch, a mark inside the compared days of another watch is named as an overlap.

## How it runs

The queue job `custom_sources.sync` (activity kind `custom_sync`) runs per polled and enabled source every `KILN_CUSTOM_SOURCES_INTERVAL_MINUTES` (default 360, `0` off; docs/deployment.md), ten a tick, five seconds apart. It reads only the source's own repository or feed. A failed read is a code on the source and a failed run in the activity panel, not a failed job; the next tick tries again.
