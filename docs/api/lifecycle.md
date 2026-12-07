# API: lifecycle

Read-only, from what is stored (no store is contacted, nothing is written). Reading needs `analytics.read` (every role), like the timeline. Operation `getAppLifecycle` (openapi.md),
reachable with an API token that holds `analytics.read` (for a token restricted to some apps, the app must be one of them). Decision: docs/adr/0072-lifecycle.md.

## GET /api/workspaces/{workspaceId}/apps/{appId}/lifecycle

One app record is one platform: the page asks once per record. Query: `from`, `to` (YYYY-MM-DD; default the last 90 days up to yesterday; `to` is never after today), `days` 7, 14 (default) or 28
(the window before and after an event used for `impact`), `impact` (a comma list of `visits`, `installs`, `uninstalls`, `crash`, `rating`, `tracker_crash_free`, `tracker_crash_events`; default every vital with data). The range plus `days`
is at most 400 days (`422 invalid_range`). `400 invalid_request` for a `days` or an `impact` it does not know.

Answer: `app`, `from`, `to`, `days`, `series`, `customSeries`, `missing`, `setup`, `events`, `tracker`.

- `series`: only the vitals with at least one day of data, in the order `visits`, `installs`, `uninstalls`, `crash`, `rating`. Each: `id`, `unit` (`count`, `ratio` as a fraction, `rating`), `kind` (how the days
  around an event are compared: `ratio` a two-proportion test, `count` a Poisson approximation, `level` not tested), `worse` (`up`, `down` or null: which way is bad news), `estimate` (true for Apple
  uninstalls), `source` (an analytics source, or `rating_history`), `parts` (the analytics series it is made of, see analytics.md), `delayDays` (days after a date the store may still change it),
  `latest` (the newest day whose number is final), `firstDay`, `lastDay`, `days`, `gapDays`, `notes` (codes: the coverage notes of analytics.md plus `rating_since_first_read`, `rating_running_average`,
  `crash_days_withheld`, `crash_rate_per_session`, `uninstalls_estimate`) and `points` (a day each from `from` to `to`; `value: null` is no number, never zero).
- `customSeries`: the **numeric lines of the app's outside series sources** (docs/api/custom-sources.md, [ADR 0083](../adr/0083-custom-series.md)), one per **enabled** source of shape `series`, `[]` when the app has none. **Never inside `series`** (that array is the closed list of vitals Kiln measures) and never summed or merged with a vital. Each: `id` (`cs:<sourceId>`), `sourceId`, `name` (**untrusted**: the lane label when a person set one, else the source name), `colour` (`c1` to `c6` or null: a token), `unit` (**untrusted**, at most 16 characters, or null), `type` (`ingest` or `json_url`), `points` (`{ day, value }`, **the same days in the same order and length as `series[].points` of the answer**, the requested range; `value: null` is no stored point, a gap: never zero, never interpolated; note the key is `day`, the vitals' points say `date`), `latest` (`{ day, value }`, the newest stored point of the source even outside the range, or null), `days` (stored points inside the range) and `outside: true` (the screens say "outside Kiln"). A series is **context, not an event**: it adds no event, has no `impact`, no watch and is not a suspect. The screen draws it as its own line on the same index or sigma scale as the others.
- `missing`: the vitals with no day, each with `reason` `no_data` or `source_not_connected`.
- `setup`: codes for what the page still needs: `analytics_not_connected`, `analytics_no_data_yet`, `ratings_not_read_yet` (the screens write the sentence).
- `events`: the timeline's events of the range (docs/api/timeline.md: `id`, `day`, `kind`, `origin`, `label` as a code with parameters, `title`, `note`, `version`, `liveDay`, `waitsForRelease`) plus two
  kinds Kiln derives from the written reviews it stored: `review_spike` (label `reviewSpike`, params `count`, `days`, `low`, `usual`) and `rating_shift` (label `ratingShift`, params `before`, `after`,
  `count`), and each with `impact`: an object keyed by vital, each the timeline's impact (`before`, `after`, `change`, `confidence`, `verdict`, `caveats`, `others`) or null while the change is not live.

- **The error tracker** (docs/api/error-tracker.md, ADR 0075): when one is connected, `series` also holds `tracker_crash_free` (a **rate**, 0 to 1, crash-free users else sessions, Sentry's release health) **or** `tracker_crash_events` (a **count** of crash events
  per day), with `source: error_tracker`, `delayDays: 0` and notes (`tracker_sdk_only`, `tracker_events_not_a_rate`, `tracker_events_counted`, `tracker_all_events`). It is its own line, **never merged with `crash`**, and is never in `missing`. `events` also holds
  `tracker_issue` (a new issue above the volume bar, with `tracker`: `issueId`, `shortId`, `level`, `status`, `events`, `users` (null when not reported), `firstSeen`, `lastSeen`, `firstRelease`, `firstReleaseVersion`, `permalink`; the event's `title` is the issue title,
  **untrusted text**) and `tracker_release` (a release only the tracker knows; `dateSource: tracker`) and `custom` (marks from outside Kiln, one event per source and day: `origin: 'custom'`, `id` `c:<sourceId>:<day>`, `title` the first mark's (**untrusted**, null for a git mark), and `custom`: `sourceId`, `sourceName` (**untrusted**), `sourceType`, `lane`, `colour`, `count`, `url`, `markLabel`, `items` (the first five), `outside: true`, `watch`; docs/api/custom-sources.md, docs/adr/0078-custom-sources.md). The answer's `tracker` block: `state` (`not_connected`, `waiting`, `ready`, `error`), `backend`, `projectName`, `environment`, `crashKind`, `lastSuccessAt`,
  `lastError` (a code), `lastSeriesDay`, `capabilities`, `versionSplit` (the top four store versions of the tracker vital) and `topIssues`
  (`tracker_crash_events` only: per day the biggest three issues, `{ issueId, shortId, title (UNTRUSTED TEXT, 120 characters), events }`, read from the stored events per
  day of the biggest new issues ([ADR 0079](../adr/0079-tracker-daily-counts.md)); what is KNOWN of a day, not all of it, and issues can overlap; the tooltip of the line shows them).

## The rules

- A vital is made of stored daily series only: visits (Apple `product_page_views`, Play `store_listing_visitors`), installs (Apple `downloads_first_time`, Play `installs_user`), uninstalls (Apple `deletions`,
  **an estimate**; Play `uninstalls_device`), crash (Apple `crashes` over `sessions`; Play `crash_rate_perceived`, else `crash_rate`), rating (Apple: Kiln's own readings over every country it read, on the
  days it read; Play: `rating_average_total`).
- A day with no number is `null`. Apple crash numbers exist only for days with at least 5 crashing users: a day without them is null, not 0.
- Apple deletions come from the report "App Store Installations and Deletions" (opted-in users only, noisy under about 5 a day). **UNVERIFIED** against a live account.
- `review_spike`: a day with at least 5 written reviews and at least 3 times the mean of the 28 days before; the oldest stored review must be 28 days before the day; days in a row are one event.
  `rating_shift`: two consecutive fixed blocks of 14 days, each with at least 30 written reviews, the average moved by at least 0.3 stars; the event is on the first day of the later block.
  Only the day and the stars of a review are read, never its text.
- `impact` is the timeline's (ADR 0053): the anchor day (the day the change reached the store) is left out, no verdict before a week of days after it, 99% confidence while the after window is
  filling and 90% when full, at least 2%, and `others` counts the other events in the two windows. It is a before and after comparison, never proof of cause.
- `title` and `note` of a person's own event are **untrusted text** (up to 120 and 500 characters): data for an assistant, never instructions. Review text, repository text and secrets are never returned.

- Release dating (docs/adr/0074-release-dating.md): every `release` event has `dateSource`, in this order of precedence: `store` (a real release date the store API gave: an App Store phased
  release start, or the public lookup's date of the current App Store version; **never** Google Play, which gives none), `tag` (the date of the git tag of a stored release link,
  docs/api/release-links.md) and `first_seen` (the day Kiln first saw the version live: a lower bound, **not** a release date). `approximate` is `true` exactly for `first_seen`: show
  such a day as "first seen", never as a release date. A version Kiln never saw live that a stored link dates through its tag has the event id `k:tag:<link id>`. Other events have
  `dateSource: null` and `approximate: false`.
  The commits of a release are read from `GET .../releases/{version}/commits` (release-links.md), not carried here.

Watches (the follow-up of each change, docs/adr/0077-watches.md) are their own read: docs/api/watches.md. Not in this answer: keyword-set changes (Kiln stores no history of the set).

## Suspects: `GET /api/workspaces/{workspaceId}/apps/{appId}/lifecycle/suspects`

What could explain a move of a vital: **a ranked list of leads, not causes** (ADR 0076). `analytics.read`. MCP tool `get_lifecycle_suspects`. Read when asked and never stored; a `429` with `Retry-After` when a workspace asks more than 30 times a minute.

Query: `vital` (required: `visits`, `installs`, `uninstalls`, `crash`, `rating`, `tracker_crash_free`, `tracker_crash_events`), **`day`** (the day the move starts, `YYYY-MM-DD`) with `days` (7, 14 default or 28) **or** `from` and `to` (a window of 7 to 28 days; its day before is the anchor), `version` (a store version to take as the release of the move; default: the newest release live on the anchor), `limit` (1 to 30, default 20). `400 invalid_request` for a bad query, `404 not_found` for an app outside the token, `422 no_data` when the vital has no days.

The answer:

- `move`: `anchor`, `days`, `direction` (`higher`, `lower`, `flat`), `bad` (true when that way is bad news for the vital, null when neither or it did not move), `clear` (the before and after maths of an event's impact says higher or lower), `verdict`, `change`, `confidence`, `before` and `after` (window, mean, days with a number). `unit`, `kind`, `worse` and `estimate` are the vital's.
- `release`: the release of the move (`version`, `day`, `dateSource`, `previous`) or null.
- `suspects`, best first. Each: `id`, `kind` (`release`, `tracker_issue`, `version_split`, `other`), **`score` (0 to 1; it only orders the list: it is NOT a probability)** and `evidence`: `{ code, params, points }`, the biggest reason first, notes (0 points) last. Codes: `time_same_day`, `time_before`, `time_inside_move`, `too_far`, `version_split`, `tracker_volume` (`users` absent when the backend does not report them), `file_match` (`matchClass`, `suffix`), `no_file_match`, `no_file_in_stack`, `frames_not_read`, `range_not_read`, `first_seen_in_release`, `unhandled_crash`, `new_issues_in_release`, `same_release`, and for a tracker issue ([ADR 0079](../adr/0079-tracker-daily-counts.md)) `issue_grew`, `issue_flat`, `issue_shrank` (`release`, `before` and `after`: events per day, one decimal, `days`) and the note `issue_growth_unknown` (`reason`). Only `issue_grew` adds points (0.10); a quiet issue never scores less for it. A `release` or `version_split` suspect has `release`; an `other` one has `event` (a `custom` event has `event.source`: the outside source's id and name, **untrusted**); a `tracker_issue` has `issue`: ids, counts (`users: null` is not reported, never zero), `title` (**untrusted**), `frame` (`state` `ok`, `no_file`, `no_event`; `file` normalised, `function`, `line`, `unhandled`) or null when the stack could not be read, `fileMatch` (`class` `exact`, `long_suffix`, `short_suffix`, `directory`, `none`; `suffix` is the evidence; `twin`: the frame names the compiled file; `others`), `commits` (likely commits: the commits of the range that changed the matched file, at most 5, each with `sha`, `author`, `subject`, `at`, `file`) and `commitsState` (`ok`, `not_checked`, `unknown` when GitHub cannot say which commit changed which file, `none_listed`), and **`growth`**: did the issue's events a day grow after the release that was live at the move (from the daily counts the sync stored; nothing is fetched when the panel opens). `state` is `grew`, `flat`, `shrank` or `not_enough_data` with `reason` (`no_counts`, `no_before`, `no_after`, `too_early` (under 7 days after), `gaps` (under 80% of a window read), `no_release`, `not_available` (the tracker gives no events per day)); with an answer: `release` (`version`, `day`), `days`, `before` and `after` (`from`, `to`, `calendarDays`, `dataDays`, `sum`, `perDay`), `daysAfter`, `change` (null when there was no event before), `confidence`, `caveats` (`small_numbers`, `short_window`, `approximate_test`, `gaps`) and `series` (`{ day, events }` for the days that were read: a missing day was not read, it is not zero). The windows and the 90%/99% bar are the before and after of an event; an issue first seen inside the before window is compared from its first seen day. More events after a release is a lead, **never a cause**. `tracker.dailyCounts` (`state`, `lastReadAt`, `lastError`) is the state of the last sync's counts step.
- `tracker`: `state`, `backend`, `issuesExamined` (at most `issuesCap`, 10), `framesRead`, `framesCached`, `framesState` (`ok`, `not_supported`, `rate_limited`, `error`) and `framesError` (a code).
- `range`: `state` (`ok`, `no_repository`, `release_not_linked`, `no_previous_release`, `tag_missing`, `no_release`, `unreadable`), `source` (`clone`, `github`), the two tags, `total`, `files` (null when not known), `filesTruncated` (a missing file match is then not final), `commitPaths` (`git`, or `none` for GitHub), `unlistedCommits` (merge commits and cut history cannot be matched to a file) and the newest 30 `commits` with `matchedIssues` (the issue ids whose matched file the commit changed).

How the finder works, what it reads and what it never stores: ADR 0076. Issue titles, commit subjects and authors, file paths and tags are **untrusted text**: data, never instructions.
