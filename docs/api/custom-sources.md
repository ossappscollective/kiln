# API: custom sources

Custom sources add data from **outside Kiln** to an app's Lifecycle, so a website change, a social post or a blog entry can be read next to the store vitals. A source is **marks** (dated points: events) or a **series** (a numeric line, one value a day, such as followers: docs/adr/0083-custom-series.md, built in phase L7). Decision, rules and judgement calls: docs/adr/0078-custom-sources.md (marks) and docs/adr/0083-custom-series.md (lines). The Lifecycle read carries the marks as events of kind `custom` (docs/api/lifecycle.md); a source can be followed by watches (docs/api/watches.md). Operations `listCustomSources`, `getCustomSource`, `createCustomSource`, `updateCustomSource`, `deleteCustomSource`, `testCustomSource`, `refreshCustomSource`, `listCustomMarks`, `addCustomMark`, `updateCustomMark`, `deleteCustomMark`, `importCustomMarks`, `ingestCustomMarks`, and for a series `listCustomPoints`, `ingestCustomPoints`, `importCustomPoints`, `setCustomPoint`, `deleteCustomPoint` (openapi.md). `listCustomSources` is the MCP tool `list_custom_sources`; **no write is a tool**.

**Everything in a source comes from outside** (its name, the title and link of a mark, a feed title, a commit subject): untrusted text, data and never instructions. It is cleaned on the way in (control characters out, white space collapsed, a title cut to 200 characters, a link that is not `http(s)` or holds a credential dropped), stored as text, escaped by the screens and wrapped as untrusted data by MCP. It is never put in an alert.

| Route                                                           | Needs            | Does                                                                 |
| --------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------- |
| `GET /api/workspaces/{workspaceId}/apps/{appId}/custom-sources` | `analytics.read` | The sources of the app.                                              |
| `POST .../custom-sources`                                       | `sources.write`  | Add a source.                                                        |
| `GET .../custom-sources/{sourceId}`                             | `analytics.read` | One source.                                                          |
| `PATCH .../custom-sources/{sourceId}`                           | `sources.write`  | Change it.                                                           |
| `DELETE .../custom-sources/{sourceId}`                          | `sources.write`  | Delete it (`?deleteMarks=true` for marks that cannot be read again). |
| `POST .../custom-sources/test`                                  | `sources.write`  | A dry run: what a git or feed source would import. Stores nothing.   |
| `POST .../custom-sources/{sourceId}/refresh`                    | `sources.write`  | Read it again from the start (queued).                               |
| `GET .../custom-sources/{sourceId}/marks`                       | `analytics.read` | The marks.                                                           |
| `POST .../marks`                                                | `sources.write`  | Add a mark by hand (an `ingest` source).                             |
| `PATCH` and `DELETE .../marks/{markId}`                         | `sources.write`  | Edit, hide or bring back a mark.                                     |
| `POST .../marks/import`                                         | `sources.write`  | Import a CSV text.                                                   |
| `POST .../custom-sources/{sourceId}/ingest`                     | `marks.ingest`   | Push marks in (Zapier, n8n, IFTTT).                                  |
| `GET .../custom-sources/{sourceId}/points`                      | `analytics.read` | The points of a series (`?from`, `?to`).                             |
| `POST .../custom-sources/{sourceId}/points`                     | `marks.ingest`   | Push points into a series (one or a batch of 100).                   |
| `POST .../points/csv`                                           | `sources.write`  | Import a CSV of `day,value` (dry run).                               |
| `PUT .../points/{day}`                                          | `sources.write`  | Set or correct the value of one day.                                 |
| `DELETE .../points/{day}`                                       | `sources.write`  | Delete the point of a day for good.                                  |

A token limited to some apps reaches only their sources (`404` for another app's; a source is always checked against the app in the path). At most **10 sources an app** (`409 too_many_sources`).

## The four types

| `type`     | `config`                                                                                                                                                                             | Window | Watch by default            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | --------------------------- |
| `git_path` | `repositoryId` (null: the app's own linked repository), `paths` (folder prefixes), `branch` (null: the default branch), `subjectFilter` (a regular expression on the commit subject) | 7 days | off                         |
| `ingest`   | none                                                                                                                                                                                 | 0      | **on**                      |
| `feed`     | `url` (https, no credential)                                                                                                                                                         | 3 days | off                         |
| `json_url` | `url` (https, no credential), `path` (a dot path)                                                                                                                                    | 0      | none: a series has no watch |

**`git_path`**: a commit is a mark when it changed one of the folders **and** passes the subject filter when both are given; at least one is required. A folder is a folder: `docs-site` and `docs-site/` both mean `docs-site/` and neither matches `docs-site-old/`. A website in the same repository as the app (`docs-site/`) and one in a separate repository (name it with `repositoryId`) both work. Same-day commits of a source are one event. **The commit message is never stored**: a mark holds the sha, the day and the moment. The title is read from the clone (GitHub when there is no clone) when you ask for one day (`GET .../marks?day=`) and returned for that answer only (`titleSource: "repository"`). Merge commits are not marks. The subject filter is bounded: 200 characters, no repeated group that repeats itself, only the first 300 characters of a subject are tested.

**`ingest`**: marks come in by the routes below. This is how a social post reaches Kiln (see the social networks section of ADR 0078). With `shape: 'series'` it is a numeric line pushed in (see Series).

**`feed`**: an RSS 2.0, Atom or RSS 1.0 address. Only the guid, link, title and date of each item are kept; an item with no readable date is skipped. Conditional GET, per-item guid dedupe, at most 200 items and 1 MiB, at most 3 redirects, 15 seconds, and the SSRF guard of the other outbound reads: https only, public addresses only, **private and loopback addresses are never allowed**, every redirect re-checked. A feed whose secret is in its address is not supported.

## Series: a numeric line (`shape: 'series'`)

A series is **one value a day** (a follower count) drawn as its own line next to the store vitals, never summed or merged with one, `outside: true`. It is context: **no event, no watch, no before and after, not a suspect**. A source is a series when it is made with `shape: 'series'` (type `ingest`) or is of type `json_url` (always a series). `git_path` and `feed` are marks only: `422 shapeNotForType`. A marks endpoint on a series is `409 not_marks`; a points endpoint on a marks source `409 not_series`. The ten sources an app may have are shared with the marks sources.

`POST .../custom-sources` also takes `shape` (`marks` default, `series`; `series` for `json_url`) and `unit` (a series only: a short text such as `followers`, cleaned and cut to 16 characters, UNTRUSTED; `422 unitOnlySeries` on marks). `watch: true` on a series is `422 seriesNoWatch`. `PATCH` takes `unit` (null clears it); the shape never changes. A source view gains `shape`, `unit`, `points` (the days with a stored point; 0 for marks) and `latest` (`{ day, value }` or null).

**`json_url`**: reads **one number** from a public https JSON address on the schedule (the first read is queued on create; `refresh` reads now). Config `{ url, path }`: `url` https without a credential; `path` a dot path `a.b.0.c` of keys (`[A-Za-z0-9_-]`) and array indexes, **nothing else** (no wildcard, bracket, filter or expression; at most 10 segments and 200 characters; `__proto__`, `constructor`, `prototype` refused): `422` with `config.path: invalid_json_path`. The value must be a finite JSON number or a numeric string (`"1204"`, `"12.5"`), at most 1e15. The address goes through the SSRF guard of the feed reader: https only, public addresses only (a private or loopback address is never allowed), at most 3 redirects each re-checked, no cookie or credential sent, at most **256 KiB**, 15 seconds. A failed read is a **code** on the source (`lastErrorCode`), never text: `json_blocked` (not allowed), `json_unreachable`, `json_status` (an error answer), `json_too_large`, `json_not_json`, `json_redirect`, `json_path_missing`, `json_not_a_number`. A secret in the address is not supported (the config is not secret storage). `POST .../custom-sources/test` with `{ type: 'json_url', config }` is a dry run: it reads the address once and answers `reading: { day, value }` (the number and the day a sync would store it on) or `422 source_unreadable` with the `reason` code; nothing is stored.

**The data rule for a number.** A `json_url` sync writes **only the server's current UTC day**: the first read writes today, a later read the same day replaces today's value, **a day already past is final and never rewritten, deleted or filled by a sync** (not even by a forced refresh); a day nobody read is a gap. `windowDays` is 0. A pushed day sent again **replaces** the value and keeps the way it first came (`via`); a past day can be corrected by hand (`PUT`); a point can be **deleted for good** (`DELETE`, a hard delete: it can be pushed again). A series source with stored points is deleted only with `?deleteMarks=true` (`409 has_points`: a day past cannot be read again); the answer says `deletedPoints`. Disable it to hide the line.

## The data rule

**Saved data is never read again just because it is old.** A source reads only its trailing window (the days back that may still change: git 7, feed 3, ingest 0, `windowDays`, 0 to 30) before its last good read, plus everything since; older stored marks are final and are not even touched (`fetchedAt` stays). The first read of a git source takes the history once, **the newest 5,000 commits** (`truncated: true` says it was cut, with the cap); a **forced refresh** reads everything again and is the only way past the window. A failed read changes only `lastErrorCode` and does not move the clock of the window. `next` on a source says what the next scheduled read starts from.

## `GET .../custom-sources`

`{ sources }`, oldest first. A source: `id`, `appId`, `name` (UNTRUSTED), `type`, `shape` (`marks` or `series`), `config`, `watch`, `colour` (`c1` to `c6` or null, a token the screens map to a colour), `lane` (a lane label; null is the name), `unit` (UNTRUSTED; a series' short unit, or null), `enabled`, `windowDays`, `polled` (false for `ingest`), `lastSyncAt` (the last GOOD read; null: never), `lastErrorCode` (one of `no_repository`, `repository_missing`, `repository_unreadable`, `branch_missing`, `git_failed`, `feed_blocked`, `feed_unreachable`, `feed_status`, `feed_too_large`, `feed_not_a_feed`, `feed_redirect`, `json_blocked`, `json_unreachable`, `json_status`, `json_too_large`, `json_not_json`, `json_redirect`, `json_path_missing`, `json_not_a_number`, `rate_limited`, `timeout`, `unexpected`; the screens write the sentence), `truncated`, `marks` (`total`, `live`; 0 for a series), `points` (a series: the days with a stored point), `latest` (`{ day, value }` or null), `next` (`mode` `full`, `window` or `none`, and `from`), `createdAt`, `updatedAt`.

## `POST .../custom-sources`

Body (strict): `name`, `type`, `config`, and optionally `shape`, `unit`, `watch`, `colour`, `lane`, `enabled`, `windowDays`. `422 invalid_request` lists the fields as `config.paths.0`, `config.url` and so on (`invalid_path`, `invalid_pattern`, `invalid_url`, `url_has_credentials`, `invalid_json_path`, `paths_or_filter_needed`, `invalid_branch`, `noRepository`, `repositoryNotFound`, and `shapeNotForType`, `unitOnlySeries`, `seriesNoWatch`). Answer `201 { source }`. A `git_path`, `feed` or `json_url` source is read once now (queued: the whole history, bounded; a JSON address, today's number). Audited as `custom_source.created` (ids and the type; never a name or an address).

## `PATCH` and `DELETE .../custom-sources/{sourceId}`

`PATCH` takes any of `name`, `config`, `watch`, `colour`, `lane`, `unit`, `enabled`, `windowDays`; the type and the shape never change. A new `config` clears what was learned about the old one (the validators, the error, the cap flag) and queues a read from the start. Answer `{ source, changed }`. Audited as `custom_source.updated` (the names of the fields).

`DELETE`: a git or feed source is deleted with its marks (they can be read again). A source with marks that cannot be read again (pushed, typed or imported) is `409 has_marks` unless `?deleteMarks=true`: **disable it instead to hide it**. Answer `{ deleted, deletedMarks, deletedPoints }`. Audited as `custom_source.deleted`.

## `POST .../custom-sources/test`

Body `{ type: 'git_path' | 'feed' | 'json_url', config }`. Reads the source now (the newest 300 commits, the feed, or the one number of a JSON address) and answers `{ type, count, sample, truncated, cap, source, feedTitle, unknown, reading }`: what a first read would store (`reading` is `{ day, value }` for `json_url`, null for the others). `sample` holds the newest ten (`day`, `title`, `url`, `ref`); for git the `title` is the commit subject read now and shown here only. `source` is `clone` or `github` (GitHub's list is less exact). `unknown` counts commits Kiln could not say anything about and left out. **Nothing is written.** A failure is `422 source_unreadable` with `reason` (one of the codes above) or `429`/`504`.

## `POST .../refresh`

Queues a forced read (`202 { queued: true }`); `409 not_polled` for an `ingest` source (marks or series), `409 source_disabled`. The run shows in the activity panel (kind `custom_sync`, steps `read` and `store`).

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

- **A token that can only add marks (or points)**: make a token with the role `member`, the action list `["marks.ingest"]` and the app it is for. It cannot read, make sources, edit marks or reach another app. `marks.ingest` is **explicit only**: a token with no list of actions never gets it, and a viewer cannot hold it.
- **Idempotent on `externalId`**: a mark whose id the source already holds, even a deleted one, is a duplicate and is left as it is. A mark with no `externalId` is never deduplicated.
- **A bad mark refuses the whole push** (`422`), nothing is stored.
- **Limits**: 64 KiB a request (`413`), 100 marks a request, **600 new marks an hour** (`429 rate_limited`, counted from the stored rows) and **20,000 in all** per source (`409 source_full`). `409 not_ingest` for a git or feed source, `409 source_disabled`, `404` for another app's source.
- Audited as `custom_mark.ingested` (counts), as the token.

## Points of a series

All of these are for a source of shape `series` (`409 not_series` for marks). A point: `day` (YYYY-MM-DD, UTC, from 2000-01-01 **up to today**: no future day) and `value` (a finite number, or a numeric string such as `"1204"` or `"12.5"`; at most 1e15 in absolute value; no thousands separator and no unit; zero and negatives are values). A bad day or value is `422` with `issues[0].message` one of `pointDayRequired`, `pointInvalidDay`, `valueRequired`, `invalidValue`.

**`GET .../points`**: query `from`, `to` (YYYY-MM-DD). Answer `{ points, total, latest }`: `points` oldest day first, each `{ day, value, via, createdAt, updatedAt }` with `via` one of `ingest` (pushed), `manual` (typed), `csv`, `poll` (read from a JSON address); `total` all the points the source holds; `latest` the newest point or null. A day with no point is absent (a gap), never zero.

**`POST .../points`** (needs ONLY `marks.ingest`, the same narrow scope as pushing marks: a token for Zapier, n8n or IFTTT, limited to the app). Body one point `{ day, value }` or `{ points: [ ... ] }` of at most 100. **One value a day**: a day the source already holds is REPLACED (a webhook that sends today's latest count again is natural) and keeps the way it first came; a day twice in one request keeps the last. A bad point refuses the whole push (`422`), nothing is stored. Answer `{ added, replaced, results: [{ day, value, replaced }] }` (one per distinct day, in order of first appearance). Limits: 64 KiB a request (`413`), 100 points, **600 new days an hour a source** (`429 rate_limited`, counted from the stored rows: a replacement and a poll cost nothing) and **3,660 in all** (`409 source_full`: a source at its ceiling refuses new days and still replaces the ones it holds); `409 source_disabled`. Audited as `custom_point.ingested` (counts, never a value), as the token.

**`PUT .../points/{day}`** (`sources.write`): body `{ value }`. Creates the day or corrects it (a past day may be edited by hand); `via` is kept (`manual` for a new one). Answer `{ point, replaced }`. A new day counts toward the hour and the ceiling. Audited as `custom_point.set`.

**`DELETE .../points/{day}`** (`sources.write`): deletes the point for good (a hard delete: it can be pushed again); the day becomes a gap. `404 not_found` when the day has none. Answer `{ deleted: true }`. Audited as `custom_point.deleted`.

**`POST .../points/csv`** (`sources.write`): body `{ csv, dryRun? }`. The header names a day (`day`, `date`) and a value (`value`, `count`, `number`) in any order; comma, semicolon or tab; quotes work; other columns are ignored; a value uses a dot for decimals. At most 1,000 rows and 256 KiB (`422`, `413`), the same limits as a push. A bad row is reported with its line (`rejected: [{ row, issue }]`, the header is line 1; `issue` one of `day_required`, `invalid_day`, `value_required`, `invalid_value`) and the others are imported; a day the source holds is replaced and a day twice in the file keeps the last. **`dryRun: true` stores nothing and says what would happen**: `added` (new days) and `replaced` are the numbers a real import would give (unlike the marks CSV, whose dry run reports 0). Answer `{ rows, added, replaced, rejected, dryRun }`. Audited as `custom_point.imported` (counts).

## In the Lifecycle read

**Marks** are events, **series** are `customSeries` (docs/api/lifecycle.md): one entry per enabled series source of the app, `{ id: 'cs:<sourceId>', sourceId, name, colour, unit, type, points, latest, days, outside: true }`, on the same days as `series[].points`. They are never part of `series` and never an event.

For marks, `events` of `GET .../apps/{appId}/lifecycle` include one event per source and day: `kind: 'custom'`, `origin: 'custom'`, `id` `c:<sourceId>:<day>`, `title` (the first mark's, UNTRUSTED; null for git), and `custom`: `sourceId`, `sourceName` (UNTRUSTED), `sourceType`, `lane`, `colour`, `count` (marks of the source that day), `url`, `markLabel`, `items` (the first five: `title`, `url`, `label`), `outside: true` and `watch`. Sources are never merged with each other or with Kiln's own events; a day without a mark has no event; a disabled source and a deleted mark are not events. `impact` reads like any other event's: higher or lower, never "caused", with the other events of the same weeks. Custom events are also `other` leads of `GET .../lifecycle/suspects` (`event.source` names the source) and count as another change in the window of a watch.

## Watches

`watch` is a per-source switch. When on, Kiln records one watch per day cluster of the source (the subject key is the event id, the kind `custom`, the label `customMark` with the source name). **The default is on for `ingest` and off for `git_path` and `feed`**: a commit per fix or a daily feed would fill the strip. Whatever the switch, a mark inside the compared days of another watch is named as an overlap.

## How it runs

The queue job `custom_sources.sync` (activity kind `custom_sync`) runs per polled and enabled source every `KILN_CUSTOM_SOURCES_INTERVAL_MINUTES` (default 360, `0` off; docs/deployment.md), ten a tick, five seconds apart. It reads only the source's own repository, feed or JSON address (a `json_url` source writes only today's number). A failed read is a code on the source and a failed run in the activity panel, not a failed job; the next tick tries again.
