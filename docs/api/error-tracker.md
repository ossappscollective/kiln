# API: error tracker

Sentry, GlitchTip and Bugsink as a source of crashes for an app ([ADR 0075](../adr/0075-error-tracker.md), [spike](../spikes/error-tracker-glitchtip.md)). **The tracker is only ever read**: nothing in it is resolved, muted, deleted
or created. One workspace credential of the kind `error_tracker` (an address and a read token, [credentials](../credentials.md)); each app picks an organisation, a project and an optional environment. All routes are under
`/api/workspaces/{workspaceId}`, are in the registry (OpenAPI, API tokens, MCP) and answer errors with a stable `error` code and a `code` for the screens.

| Operation                 | Route                                                                                       | Right            | MCP                                        |
| ------------------------- | ------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------ |
| `probeErrorTracker`       | `POST /error-tracker/probe` `{ credentialId }`                                              | `apps.write`     | no (reads the tracker with the credential) |
| `listTrackerEnvironments` | `POST /error-tracker/environments` `{ credentialId, organization, projectId, projectSlug }` | `apps.write`     | no                                         |
| `getAppErrorTracker`      | `GET /apps/{appId}/error-tracker`                                                           | `apps.read`      | `get_tracker_status`                       |
| `setAppErrorTracker`      | `PUT /apps/{appId}/error-tracker` `{ credentialId, organization, projectId, environment }`  | `apps.write`     | no (write)                                 |
| `removeAppErrorTracker`   | `DELETE /apps/{appId}/error-tracker`                                                        | `apps.write`     | no (write)                                 |
| `syncAppErrorTracker`     | `POST /apps/{appId}/error-tracker/sync` (`202 { queued: true }`)                            | `apps.sync`      | no (write)                                 |
| `listAppTrackerIssues`    | `GET /apps/{appId}/error-tracker/issues?sort=volume\|new\|recent&newInRelease=&limit=`      | `analytics.read` | `list_tracker_issues`                      |
| `getAppTrackerSeries`     | `GET /apps/{appId}/error-tracker/series?from=&to=`                                          | `analytics.read` | `get_tracker_series`                       |

A probe and a pick are limited to 20 a minute per workspace (`429`). Each use of the credential is audited as `credential.use` (purposes `error_tracker.test`, `.link`, `.sync`).

## Probe

`{ probe: { backend, version, capabilities, crashKind, projects: [{ id, slug, name, organization, platform }], truncated } }`. `capabilities` has nine keys (`projects`, `releases`, `issues`, `issue_releases`, `issue_users`,
`latest_event_frames`, `daily_crash_events`, `daily_by_release`, `release_health`), each `yes`, `partial` or `no`. `crashKind`: `crash_free` (a rate, release health), `crash_events` (a count) or `none`. The backend is detected (`sentry.io` is
Sentry; else GlitchTip by `GET /api/settings/`, Bugsink by `GET /api/canonical/0/projects/`, Sentry by `GET /api/0/organizations/`) unless the credential names it.

## Errors (`error`)

`credential_not_found`, `credential_kind`, `credential_unreadable`; `tracker_url_invalid`, `tracker_url_blocked` (private address without `KILN_TRACKER_ALLOW_PRIVATE_URLS`), `tracker_not_recognised`, `tracker_auth`,
`tracker_forbidden`, `tracker_not_found`, `tracker_environment` (all `422`); `tracker_rate_limited` (`429`, `Retry-After`); `tracker_unreachable`, `tracker_unavailable`, `tracker_too_large`, `tracker_redirect` (`502`, `504` on a timeout);
`not_linked` (`404`). The message is a fixed sentence: the tracker's own text and the token are never in it.

## Status

`{ app, link, stored, today }`. `link` is null when not connected; else `backend`, `organization`, `projectId`, `projectSlug`, `projectName` (untrusted), `environment`, `capabilities`, `crashKind`, `trackerVersion`, `credentialLabel`,
`credentialAvailable` and `sync { lastAttemptAt, lastSuccessAt, lastError (a code), consecutiveFailures, lastSeriesDay }`. `stored`: `issues`, `bigIssues` (50 events or 50 users), `releases`, `linkedReleases`, `seriesFirstDay`, `seriesLastDay`.

## Issues and series

Issues: `{ app, state, lastSuccessAt, lastError, issues, truncated }`, each `id`, `shortId`, `title` (**UNTRUSTED TEXT**, up to 200 characters), `level`, `status`, `events`, `users` (**null when the backend does not report them**), `firstSeen`, `lastSeen`,
`firstRelease` (the tracker's name, untrusted), `firstReleaseVersion` (the store version it is linked to, or null), `lastRelease`, `permalink`, `big`. `newInRelease` takes a store version or a tracker release name.

Series: `{ app, state, from, to, metric, unit, points, versions, notes, lastSeriesDay }`. `metric` is `crash_free_users` or `crash_free_sessions` (a RATE, 0 to 1) or `crash_events` (a COUNT per day). `null` is a day with no number. `versions` is the
top four store versions when the backend can split. `notes`: `events_not_a_rate`, `events_counted` (GlitchTip), `all_events` (Bugsink: every event, not only crashes). At most 120 days.

## What is stored

Ids, counts, dates and short names (tables `app_tracker_links`, `tracker_issues`, `tracker_releases`; the daily numbers in `analytics_daily`, source `error_tracker`). No stack trace, no event, no user. Removing the link deletes all of it
and the tracker name on release links. See the [ADR](../adr/0075-error-tracker.md) for the definition of each crash series per backend; **Sentry and Bugsink are UNVERIFIED** (built from documentation).
