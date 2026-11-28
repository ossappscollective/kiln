# Spike: error trackers (GlitchTip read for real; Sentry and Bugsink from docs)

Date: 2026-11-28. Feeds [ADR 0075](../adr/0075-error-tracker.md) (Lifecycle phase L3) and [api/error-tracker](../api/error-tracker.md).

**What was read for real:** one self-hosted **GlitchTip 7.0.0** (`GET /api/settings/` says `version: "7.0.0"`, `enabledFeatures: [logs, uptime, mcp, email]`), with a
read token, project id 3 (a React Native scanner app) of one organisation. About 60 `GET` requests, one at a time, no write, no resolve, no delete. The token and the host
name were read from local files inside each command and are in no file of this repository: the host in the fixtures is `tracker.example`, the organisation and the
app names are renamed (`acme`, `scanner`, `wallet`), emails, IP addresses, user ids, device names and install paths are replaced by `redacted`, stack frames are
cut to the last six and the source lines around a frame are dropped.

**What was NOT read:** Sentry (no account, no token) and Bugsink (no instance). Everything about them below is from their documentation and is **UNVERIFIED**; their
adapters are built on documented shapes with hand-written fixtures that say so.

Sanitised responses: [`error-tracker-fixtures/glitchtip/`](error-tracker-fixtures/glitchtip). The adapters' tests read these files.

## What GlitchTip 7.0.0 really returned

| Request (all `GET`, `Authorization: Bearer`)                                       | Answer |
| ---------------------------------------------------------------------------------- | ------ |
| `/api/0/` | `200` `{version, user: {...}}`: a cheap "does the token work" check. |
| `/api/0/organizations/` | `200` a list: `id` (string), `name`, `slug`, `status`, `dateCreated`. |
| `/api/0/projects/` | `200` every project the token sees, each with `id` (string), `slug`, `name`, `platform` (`react-native`), `firstEvent`, `organization: {slug, name, id}`. No org in the path. |
| `/api/0/projects/{org}/{project}/releases/` | `200` releases of that project: `version`, `shortVersion`, `dateCreated`, `dateReleased` (null or a date), `projects: [{slug}]`, `commitCount: 0`, `deployCount: 0`, `ref`, `url`, `repository`. |
| `/api/0/organizations/{org}/releases/?project=3` | `200`, **but the `project` filter is ignored**: releases of every project come back. `query=` is ignored too. Use the project path above. |
| `/api/0/organizations/{org}/releases/{version}/?health=true` | `200`, the same body as without `health`: **no `healthData`**. |
| `/api/0/organizations/{org}/releases/{version}/commits/` | `200 []` (the route exists; this project sent no commits). |
| `/api/0/organizations/{org}/issues/?project=3&limit=25` (also `/api/0/projects/{org}/{project}/issues/`) | `200` issues: `id`, `shortId`, `title`, `culprit` (often `""`), `type`, `level` (`error`, `fatal`), `status`, `count` (**string**), `userCount` (**`0` on every issue**, although the events carry user ids: do not rely on it), `firstSeen`, `lastSeen`, `permalink`, `metadata {type, value, filename, function}`, **`firstRelease` and `lastRelease` on the list** (`{version, shortVersion, dateCreated, dateReleased}`), `stats: {"24h": []}` (always empty). |
| the same with `sort=freq`, `sort=new`, `sort=user` | **`422`** `{"detail":[{"type":"literal_error","loc":["query","sort"],"msg":"Input should be 'last_seen', 'first_seen', 'count', 'priority', '-last_seen', '-first_seen', '-count' or '-priority'"}]}`. GlitchTip's sort values are its own. |
| `...&sort=-count`, `&sort=-first_seen`, `&start=...&end=...`, `&environment=production`, `&statsPeriod=14d`, `&groupStatsPeriod=1d` | `200`. `start`/`end` narrow by date. `statsPeriod` and `groupStatsPeriod` are accepted and change nothing (`count` stays the total over all time). |
| `...&query=is:unresolved level:fatal`; `query=release:<url-encoded name>` | `200`, filtered (the `@` and `+` of a release name must be percent-encoded, `+` is a space otherwise). |
| `/api/0/issues/{id}/` and `/api/0/organizations/{org}/issues/{id}/` | `200`, the list item plus `userReportCount`. |
| `/api/0/issues/{id}/events/latest/` and `/api/0/organizations/{org}/issues/{id}/events/latest/` | `200` one event (about 35 KB): `eventID`, `dateCreated`, `platform`, `tags[]` (`release`, `environment`), `metadata`, `entries[]`. |
| `/api/0/issues/{id}/events/?limit=2` | `200` events **in snake_case** (`event_id`, `date_created`, `group_id`) while `latest` is camelCase. |
| `/api/0/projects/{org}/{project}/events/?limit=100&start=&end=` | `200`, **100 events are 4.6 MB**. Newest first, `Link` pagination. This is the only way found to count events per day. |
| `/api/0/projects/{org}/{project}/environments/` | `200` `[{"name":"production","id":4,"isHidden":false}, ...]`. |
| `/api/0/organizations/{org}/sessions/?field=crash_free_rate(user)&...` | **`404`** `{"detail":"Not found"}`. No release health. |
| `/api/0/organizations/{org}/stats-v2/`, `/stats/`, `/events-stats/`, `/events/`, `/projects/{org}/{p}/stats/` | **`404`**. No events-per-day statistics endpoint. |
| `/api/0/issues/{id}/hashes/`, `/api/0/issues/{id}/tags/release/` | `404`. |
| `/openapi.json`, `/api/openapi.json`, `/api/docs`, `/api/schema.json`, `/api/0/docs` | `404` (the first ones answer the single-page app's HTML with a `404`). **This deployment exposes no OpenAPI**: the endpoints above were found by trying the Sentry-shaped paths. |

### Stack frames (what L4 needs)

`events/latest` has `entries[]`; the entry with `type: "exception"` holds `data.values[]` (`type`, `value`, `mechanism {type, handled}`, `stacktrace.frames[]`).
Frames are **oldest first, the top frame is the last** (as Sentry). A symbolicated JavaScript frame: `filename` (`/./app/models/OCRDocument.ts`), `function`,
`lineNo`, `colNo`, `absPath`, **`inApp: true`**. A native Android crash and an iOS app hang had frames **without a file name** (`package`, `image_addr`,
`instruction_addr`, `inApp: false`), because no debug files were uploaded: the in-app top frame file is **not always available**, and L4 must say "no file" then. The
`raw_stacktrace` (minified `~/bundle.js` lines) sits next to the symbolicated one on JavaScript events.

`mechanism.handled` is `false` for a signal handler or an app hang, but `true` even for an "Unhandled promise rejection" reported by the JS SDK: **it is a hint, not a proof**
of a crash. The events list has no `level` field; the issue has.

### Pagination, limits, errors

- `Link` is **malformed**: the whole value is wrapped as a Python set, `{'<https://...>; rel="previous"; results="false", <https://...?cursor=...>; rel="next"; results="true"; cursor="..."'}`
  (see `glitchtip/link-header.txt`). A parser must strip the leading `{'` and trailing `'}`, split on `, <`, and stop when `rel="next"` says `results="false"`. The URL host is the
  server's own public name: **the adapter must not follow a `Link` URL to another host** (it keeps its own base and takes only the path and query).
- `x-max-hits: 1000` and `x-hits: 1000` on lists: the server counts up to 1000. Page size is the `limit` asked (25, 50 and 100 worked; 100 events is large, see above).
- **No rate-limit headers** on any answer (`X-Sentry-Rate-Limit-*`, `Retry-After`, `X-RateLimit-*` absent). A `429` was not provoked.
- `401` `{"detail":"Unauthorized"}` (a wrong token); `404` `{"detail":"Organization not found."}`, `{"detail":"Not found"}`, `{"detail":"Not Found"}`; `422` the validation shape above.
  `403` was not seen (the token had full access to its organisation).

### Release names (what the resolver must read)

`com.acme.scanner@android.playstore@2.00.1+167`, `com.acme.scanner@ios@2.00.1+92`, and older ones `com.acme.scanner@1.12.5+62`. So the name is
**`bundleId@variant@version+build`**, the variant (`ios`, `android.playstore`) is optional and sits between the bundle id and the version. **One project held the
releases of two apps** (`scanner` and `wallet` bundle ids): a project is not an app, the bundle id of the app has to filter. The store version of that app is
written with a zero padded minor (`2.00.1`): versions are compared as written.

## Capability table (filled from facts)

`V` verified by a real call in this spike. `D` documented, not verified. `N` real call answered "no" (404/422). `-` no documentation found. Sentry and Bugsink columns are **UNVERIFIED**.

| Capability | Sentry (D, UNVERIFIED) | GlitchTip 7.0.0 | Bugsink (D, UNVERIFIED) | What Kiln does |
| --- | --- | --- | --- | --- |
| Auth | Bearer token (`org:read`, `project:read`, `event:read`) | **V** Bearer | Bearer token (capabilities chosen at creation; a missing one is `403`) | one workspace credential: base URL + token |
| Backend detection | `/api/0/organizations/` | **V** `GET /api/settings/` has `iPaidForGlitchTip` and `version` | `/api/canonical/0/projects/` answers with `results` | probe, or the person names the backend |
| Organisations | D `/api/0/organizations/` | **V** `/api/0/organizations/` | none (teams: `/api/canonical/0/teams/`) | Bugsink: the organisation step is "team" or skipped |
| Projects | D `/api/0/organizations/{org}/projects/` | **V** `/api/0/projects/` (org nested in each) | D `/api/canonical/0/projects/` (`id` integer, `slug`, `name`, `team`) | picker |
| Releases | D `/api/0/organizations/{org}/releases/` with `project=` | **V** project path only; the org route ignores `project` | D `/releases/?project=<int>` (`version`, `date_released`) | project path, bundle id filter on the client |
| Environments | D project/org environments | **V** `/api/0/projects/{org}/{p}/environments/` | - | optional picker |
| Issues by volume | D `sort=freq\|user\|new\|trends`, `query`, `statsPeriod`, `limit<=100` | **V** `sort=-count\|-first_seen\|-last_seen\|-priority`, `query` (`release:`, `level:`, `is:`) | D `/issues/?project=&sort=digested_event_count\|last_seen&order=&state=&q=` | per-backend sort map |
| First and last release of an issue | D `firstRelease` on the single issue read | **V** `firstRelease` and `lastRelease` on the **list** | - (no release field; `first_seen` only) | first release from the list when given |
| Users per issue | D `userCount` | **V field present, always `0`: unreliable** | - | store events; show users only when non-zero |
| Latest event, stack frames | D event read, `entries[].data.values[].stacktrace.frames[]` | **V** `events/latest`, `inApp`, `filename`; native frames may have no file | D `/events/{id}/` returns `data` (shape not documented) and `stacktrace_md` | file of the top in-app frame when present |
| Events per day | D via sessions or issue stats | **N** no stats endpoint; only counting the events list (4.6 MB per 100 events) | D `/projects/{id}/event-counts/` hourly buckets, 90 days | Bugsink: exact; GlitchTip: counted, bounded, partial days dropped; Sentry: sessions when present |
| Events per day split by release | D sessions `groupBy=release` | counted from event tags (`release`) | **-** (counts are per project or issue) | `app_version` dimension where the backend can |
| Release health (crash-free users/sessions) | D `/organizations/{org}/sessions/?field=crash_free_rate(user)&groupBy=release&interval=1d` and `healthData` on release read | **N** `404`; `healthData` absent | **-** not documented | only Sentry draws a crash-free rate |
| Commits of a release | D `/releases/{version}/commits/` | **V route exists, `[]`** | **-** | not used (Kiln reads its clone) |
| Suspect commit | **-** no public route | **-** | **-** | never relied on (L4 finds suspects itself) |
| Pagination | `Link` header, `results="false"` | **V** `Link`, malformed wrapper, `x-hits` | body `next` / `previous` URLs | one parser each, same-host only |
| Rate-limit headers | D `X-Sentry-Rate-Limit-*`, `Retry-After` | **V none seen** | - | back off on `429` and `Retry-After`, otherwise pace |
| Error body | `{"detail": "..."}` | **V** `{"detail": "..."}` and `{"detail": [ ... ]}` for `422` | D `{message, detail, error}` on the Sentry layer only | status decides, the body is never shown |

## What the table means for the build

1. The adapter interface is small and every backend says which of its parts it has (`capabilities`).
2. Crash series: Sentry has release health (crash-free users and sessions per day and release). GlitchTip has none: **crash events per day**, counted from the events list under a cap.
   Bugsink: events per day from the hourly buckets of the project (all events, not only crashes, and not split by release): labelled as such, see the ADR.
3. Sort and query vocabularies differ per backend: the adapter owns the mapping, the module speaks one vocabulary.
4. The release name of GlitchTip carries a variant: the resolver reads `bundleId@variant@version+build`.
5. The Link parser and the "same host only" rule are required, not optional.

## Not verified here

Sentry's endpoints, field names and rate-limit behaviour; Bugsink's whole API (its `data` payload of an event is not documented, so its stack frames are a seam);
GlitchTip's `403`, `429` and a token with fewer rights; a GlitchTip with release data that has `commitCount > 0`.
