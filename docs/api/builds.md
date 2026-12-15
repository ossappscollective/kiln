# API: builds to test

Everything is under `/api/workspaces/:workspaceId`, needs a session or an API token, and follows the usual error rules
([ci.md](ci.md)). Built and tested against fakes only (fixtures written from GitHub's "Artifacts" REST documentation); never
run against live GitHub. See [../research/test-builds.md](../research/test-builds.md) for what is verified and what is not.

| Route                                                 | Right                            | Notes                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /apps/:id/builds/artifacts`                      | `builds.read` (member and above) | CI artifacts of the runs that count for the app, the store builds of the last sync, and (iOS and macOS) the TestFlight public links (a read-only App Store Connect call). Optional `sources`, `window`, `hideExpired`, `hideOther`, `limit`, `offset` (below). Kept 30 s, ETag read, shared between callers; 60 a minute per workspace |
| `GET /apps/:id/builds/artifacts/:artifactId/download` | `builds.download`                | Streams the zip through the server. `409 builds_download_disabled` unless `KILN_BUILDS_DOWNLOAD_ENABLED=true`                                                                                                                                                                                                                          |
| `POST /apps/:id/builds/artifacts/:artifactId/inspect` | `builds.download`                | Reads the real build number out of the artifact (once; kept). `{ artifact }`. Same switch and limits as a download                                                                                                                                                                                                                     |
| `POST /apps/:id/builds/artifacts/:artifactId/link`    | `builds.download`                | `{ path, expiresAt, filename }`: `/api/builds/dl/<token>`                                                                                                                                                                                                                                                                              |
| `GET /api/builds/dl/:token`                           | none (the token)                 | Public, for a phone. Single use, 10 minutes                                                                                                                                                                                                                                                                                            |

`builds.read` and `builds.download` are member rights (a viewer sees releases, not binaries). `builds.download` is explicit-only
for API tokens: a token with no list of actions never holds it. A token limited to some apps may call all four for those apps only.

## The list

### The window and the page (all optional; without them the answer is what it always was)

`GET /apps/:id/builds/artifacts` takes these query parameters (a value it does not understand is `400 invalid_request` naming the
parameter; docs/adr/0080-stale-builds.md):

| Parameter                  | Values                                       | Effect                                                                                                                                                                                                                                                                                                               |
| -------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sources`                  | `ci`, `store`, `testflight`, comma separated | What is read. Default: all three. `sources=store` answers from the last sync and reads neither GitHub nor App Store Connect (`artifacts: []`, `testflight: null`, `problem: null`); the Overview asks this way.                                                                                                      |
| `window`                   | `release`, `all`                             | `release` leaves out the builds and files **older than the latest release** and counts them in `page.olderHidden`. Default `all`.                                                                                                                                                                                    |
| `hideExpired`, `hideOther` | `1`, `0`                                     | The Test builds page's filters, on the server: expired builds and files; test reports, logs and other artifacts that do not look like a build. They count in `page.hiddenByFilters`.                                                                                                                                 |
| `limit`, `offset`          | integers, `limit` 0 to 500                   | A page of the rows (CI files and store builds together). One stable order: the row's time, newest first (a CI file: when GitHub made it; a store build: its upload time), then its key; a row with no time goes last. `limit=0` returns the counts only. Default: every row, at most 500 (the list never held more). |

**Older than the latest release** (`isOlderThanRelease` of `@kiln/core`, one rule for the Overview, the Test builds page and the release
pipeline). The latest release is what is live (`liveOf`, the same answer as "On the store" on the Overview). Apple: a build or file made
no later than the build of the live release, by the store's time; with no time on either side, the version then the build number (a
version that cannot be read is never judged). Google Play: a version code not above the production track's. **Never by the version
string alone**: `115.1` is a higher number than `2.0.2`, and an older build. A build that a release on its way holds (a draft, in review,
approved, a testing track) is never older. When nothing is live, nothing is older. Google Play gives no upload time, and a CI file whose
build number was not read yet has no code: such a file is never hidden as old.

`page {all, olderHidden, hiddenByFilters, total, offset, limit, returned, hasMore, latestRelease}`, always present: `all` is the rows of
the sources asked for, before the window and the filters; `total` is what passes both (what the pages run over); `hasMore` says a
next page starts at `offset + returned`; `latestRelease {version, builtAt}` is what the window is relative to (null when nothing is
live). "132 hidden by the filters" stays true because the filters run here, not on the rows a page happens to hold.

`artifacts[]`: `id, name, kind (ipa|apk|aab|app|dmg|pkg|zip|other), guessed, platform, sizeBytes, expired, createdAt, expiresAt,
downloadable, tooLarge, run{id, number, workflow, title, branch, shortSha, status, conclusion, url}`. **`kind` and `platform` are
guesses from the artifact name** (an artifact is always a zip; the list never opens it). `build {number, version, packageId, format (apk|aab|ipa)}` and `buildRead (read|unreadable|null)` come from what an earlier `inspect` kept (see below); `null` and `null` until then. Only artifacts of stored runs that count for
the app (`appIds`, or no app) and of its platform are listed; the rest are counted in `hiddenArtifacts`. At most the 200 newest
artifacts of the repository are read (`truncated`) and runs are the 100 newest stored.
**Runs linked to several apps (a monorepo).** An artifact of such a run is shown for the app it belongs to, read from its name only: the one app whose name, bundle id or package name (whole or last part) or own tag prefix (the per-app convention) the artifact name contains, ignoring case and punctuation; with several matches the strictly longest wins. An artifact that names another app is not listed here and is counted in `hiddenArtifacts`. When the name does not say (no match, or a tie), it is listed under every linked app with `sharedWith` set to the names of those apps (the screen shows "From a run shared by Demo Notes, Demo Weather"); `sharedWith` is `null` otherwise. Runs for one app, or for no app, are unchanged.
`store[]`: from `app_builds` and `app_releases`: `channel (testflight|play)`, `state`, `expired`, `uploadedAt`, `expiresAt`
(TestFlight: upload + 90 days, `expiresAtEstimated: true`), `tracks`, `optInUrl` (Play, closed or open tracks only), and `origin`:
where the build came from, ONE join on the server (`joinBuildOrigin` of `@kiln/core`, the same join the release candidates use), so
the Test builds page, the Publish summary, the next release's train and the build picker show the same version name, DATE and origin.
`origin {version, builtAt, origin (ci|store|release), builtFrom (ci|store), builtGap, ciExpiredAt, matchedBy, firstSeenAt, ci}`: the
version name comes from the CI file read for the build, else the store row; the date is the date GitHub made the CI artifact (read
from the build's own file, or from the artifact of the run the build is linked to), else the store's upload time (TestFlight; Google
Play gives none). `firstSeenAt` (when this server first saw the build) is never a build date. When `builtAt` is null, `builtGap` says
why: `not_read` (no CI file was read for it yet), `reads_disabled` (this server does not read builds: set
`KILN_BUILDS_DOWNLOAD_ENABLED=true`), `file_gone` (GitHub no longer has the file and no date was kept), `github_unreachable`,
`github_no_access`, `no_repository`.
**Lazy fill.** Listing the builds of an app also starts, in the background and after the answer is built, the read of the build
number inside the newest unread CI artifacts (at most 3, one batch per app every 5 minutes; the same guarded path as "Read build
info from CI"), so a build has its version name and date without anybody pressing the button. With downloads off nothing is read.
`testflight` (iOS and macOS apps with synced builds; `null` otherwise): a READ of the app's external TestFlight groups that
have a public link: `groups[] {id, name, publicLink, enabled, limit}` (`limit` null = no limit), `withoutLink` (external groups
without a link, not listed), `readAt`, `cached`, and `problem {reason, needs}` with a fixed reason (`no_access` for a 401 or 403 from
Apple, with `needs` naming the App Manager role (UNVERIFIED as the least role), `rate_limited`, `unavailable`, `not_synced` for an
app without an App Store id), never Apple's text; the list still answers `200`. Each `store[]` item then carries
`testflightGroupIds` (the groups the build is in; `null` when not read, so nothing is claimed). One App Store Connect call for the
groups plus one per group that has a link (at most 20), all GET: `GET /v1/betaGroups?filter[app]&filter[isInternalGroup]=false` and
`GET /v1/betaGroups/{id}/builds` (the filter value and several details are UNVERIFIED, see
[../research/test-builds.md](../research/test-builds.md#testflight-public-links-read-only)). Cached 30 s (a failure 60 s) in the same
read cache; the credential use is audited as `credential.use` with purpose `builds.testflight`. This app never creates, enables or
changes a group or a link.
`problem` replaces a GitHub failure with a fixed reason (`no_access` with `needs: "actions: read"`, `rate_limited`, `unavailable`,
`unsupported`, `no_repository`) and a `200`; a refused repository is left alone for a minute. `downloadEnabled`, `maxDownloadBytes`,
`canDownload` tell a client whether to draw a download button.

## Download and link

- The GitHub token never leaves the server. The `302` of `GET /actions/artifacts/:id/zip` is followed here, without the token, over
  https to a public host only (no address literal, `localhost`, `.internal`, no dot), at most three hops.
- Limits: `KILN_BUILDS_DOWNLOAD_MAX_MB` (default 500; refused with `413` before any byte moves, and enforced while streaming), 20 a
  minute per workspace, 3 at a time (`429`), 10 minutes of transfer. `410 artifact_expired`, `404` for an artifact that is not one
  of this app's.
- Headers: `application/zip`, `Content-Disposition: attachment` with a sanitised `.zip` name, `no-store`, `nosniff`.
- Audit: `build.download` and `build.link_created`, ids and a size only (artifact, run, repository, via `session` or `link`).
  The GitHub credential use is audited as `credential.use` with purposes `builds.list` and `builds.download`.
- The link token is `<12 random bytes + expiry>.<HMAC-SHA256, 16 bytes>` (about 47 characters, so the QR code stays small). What it
  opens is kept in memory under that id: a restart forgets links. It is checked again on use (the person who made it must still be a
  member with `builds.download`), works once, and is released again if the artifact could not be opened.
- **Why downloads are off by default.** An unreleased build is the product. The same pattern as the store switches: a server
  switch the administrator turns on, a role, rate limits and an audit row.

## The build number inside a CI artifact

A CI row is named after the artifact (`com.acme.app.android.2.00.1`), which says nothing of the number the stores show. `POST
/apps/:id/builds/artifacts/:artifactId/inspect` reads it from inside the file: the Android `versionCode` (APK: binary XML manifest;
AAB: `base/manifest/AndroidManifest.xml`, aapt2's protobuf XML) or the iOS `CFBundleVersion` (IPA, `.xcarchive` or an unpacked
`Payload/*.app`: `Info.plist`, binary or XML), with the version (`versionName`, `CFBundleShortVersionString`) and the package or
bundle id. The artifact may hold the build file (one level, several files allowed: the first readable one answers) or be the app
itself. Code: `apps/server/src/modules/builds/artifact-meta/` (a small zip reader that works by position on a file, the AXML,
protobuf and plist readers; no dependency).

- The zip is downloaded ONCE through the same guarded path as a download (switch `KILN_BUILDS_DOWNLOAD_ENABLED`, role
  `builds.download`, the download size limit, the rate limit of 20 a minute, the GitHub credential never leaves the server) into a
  temporary file in the data folder, read by position, and deleted before the answer. A build file deflated inside the artifact is
  inflated to memory up to 64 MB, and to a second temporary file (deleted too) up to the download limit above that. Entries over
  the cap, with a declared size far above their compressed size (200 times, from 1 MB) or that inflate to more than they declare
  are refused: the answer is `unreadable`, not an error. A file that is not a zip, or has no recognisable build, is `unreadable`.
- The answer is kept in `ci_artifact_meta` (migration 70) per app and artifact, `unreadable` included, so a file is opened once.
  A failed download (`502 download_failed`, `413`, `410`, `429`) is not kept. Rows are removed with the app and after 120 days.
- One read at a time per app (the others wait); an artifact already read answers from the store with no download.
- Not audited as `build.download` (nothing is handed to the caller); the credential use is audited as `credential.use` (purpose
  `builds.download`).
- The Test builds page asks for the rows it shows, one after another, at most eight per page view, and shows "Reading the build
  number…" and "Build number not found in this file".
- **Not verified against real files.** The readers were written from the documented layouts (`ResXMLTree`, aapt2 `Resources.proto`,
  CFBinaryPList, the plist DTD) and tested with files assembled by hand. No real APK, AAB or IPA was available. macOS apps and
  disk images are not read.

## Not built

itms-services over-the-air install (needs a public trusted HTTPS origin, a manifest, the bundle id read out of the IPA), creating or enabling TestFlight groups and links (a store write: only read), and reading the zip's
central directory over a ranged request. All described in the research note.

## Share to a device (Android)

A gated store write, off by default: upload the `.aab` or `.apk` inside an artifact to Google Play internal app sharing and get an install link
([internal-sharing](internal-sharing.md), [ADR 0020](../adr/0020-play-internal-sharing.md)).
