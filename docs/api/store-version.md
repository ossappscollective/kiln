# Create the next App Store version (a reversible store write, off by default)

The release stepper needs an editable App Store version to attach a build to. When there is none, a person can create the
next one here instead of going to App Store Connect. Design and the arguments: [ADR 0031](../adr/0031-create-app-store-version.md).

**App Store Connect only** (iOS and macOS records). Google Play has no such thing: a version there is a release, made in the
release steps. A Google Play app gets `422 not_supported`.

**Not run against a real account**: the request body follows Apple's documented API and is only tested against a fake. See
[UNVERIFIED](#unverified-check-with-a-real-account).

Routes are under `/api/workspaces/{workspaceId}`. A non-member gets 404, a member without the right gets 403.

## The gate

- **Switch**: the same one as the draft push, `KILN_STORE_DRAFT_WRITE_ENABLED=true` (default `false`). While it is off both routes
  answer `409 store_draft_disabled` after the rights check, and no store is contacted. There is no new variable.
- **Right**: `store.push_draft` (owner and admin; a token only when its actions name it).
- **Step-up**: the create is the `store.push_draft` action of [step-up](step-up.md). A workspace that covers it asks for the
  person's confirmation (a grant in the `x-step-up-grant` header, bound to the app and the `confirmHash`); the preview stays free.
  There is no typed phrase: the version can be deleted in App Store Connect while it is in Prepare for Submission.

## `POST /apps/{id}/store-version/preview`

Body: `{ versionString, releaseType? }`. `versionString` is one to three numbers separated by periods (`3.1.2`).
`releaseType` is `MANUAL` or `AFTER_APPROVAL` and is left out by the web app (the store's default applies).

READS the versions of the record's platform (the macOS record reads the macOS versions) and writes nothing. A successful read
also settles an earlier unknown outcome of a create. Returns `{ preview }`:

| Field                          | Meaning                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`, `request`               | What is asked, for which record.                                                                                                                                |
| `live`                         | The bar: the newest version the store lists that cannot be edited and is **not older history** (`null` when none). Named `live` since 0031; see below.          |
| `suggested`                    | The next patch of `live`, moved up past a number the store already has (`3.1.1` is `3.1.2`, `3.1` is `3.1.1`, `2` is `2.0.1`; `1.0` when no version is listed). |
| `ignored[]`                    | The versions that cannot be edited and were left out of `live`: the store made them before the live release (`115.1` beside `2.0.1`).                           |
| `versions[]`                   | `{ versionString, state, editable }` of every version of the platform.                                                                                          |
| `checks.blocking` / `warnings` | `{ code, message }`. A blocking check stops the create.                                                                                                         |
| `reviewInformation`            | What the new version would get from the previous version's App Review Information, masked ([review-information](review-information.md)).                        |
| `confirmHash`                  | A SHA-256 over the app, the request and the versions as read. `null` while anything blocks.                                                                     |
| `reversible`, `note`           | Always `true`; and the sentence "Creates an editable draft version... Nothing is submitted."                                                                    |

**The bar** (`versionBarOf` of `@kiln/core`, [ADR 0081](../adr/0081-version-bar.md)). `live` is the newest readable version that cannot be edited and is not older
history. It counts the live release (the serving release the store made last, by its time) and every version that is not older than it, and a version **on
its way** (in review, approved, processing, waiting for release) always counts. It leaves out a non-editable version, neither live nor on its way, that the
store made **before** the live release (a time below the live release's: a replaced, removed or stale old version such as `115.1` beside `2.0.1`). The times
are the stored ones (`app_releases.store_updated_at`, `released_at`: when it went out, else when its build was uploaded) of the same version; the states and
the editable flags are the fresh ones of this read. When the live release or the version has no time, nothing is left out and the newest by number is the bar
(as before). Apple's own rule is not verified by us: if it refuses a version this check allowed, the answer is `422 store_rejected` with Apple's message.
The web asks the same function (`createVerdictOf` per build, `suggestedVersion`) over the stored releases. Google Play has none of this.

Blocking checks: `invalid_version`, `version_exists` (the string exists in any state), `not_higher` (not higher than `live`, the bar above),
`editable_version_exists` (a version in Prepare for Submission or a rejected state already exists: attach the build to it).
Warning: `version_in_progress` (another version is in review or waiting for release; Apple may refuse).

## `POST /apps/{id}/store-version`

Body: `{ versionString, releaseType?, confirmHash }`. Needs the switch, the right and, when covered, the step-up grant.

1. The versions are **read again** right before the write. A different list is `409 state_changed` with a new `preview`; a
   blocking check is `409 blocked` with `checks`. Nothing is written in either case.
2. One `POST /v1/appStoreVersions` with `platform` (`IOS` or `MAC_OS`, the record's), `versionString`, `releaseType` when given, and the
   app. Then the **App Review Information of the previous version is carried over** onto it (blank attributes only; a failure is a warning, the
   version stays created: [review-information](review-information.md)). No text, no build, no submission, no release.
3. **One write in flight** per app and platform, in the claim table of the draft push, so a push and a create exclude each
   other (`409 write_in_progress`).
4. **Never retried.** After a timeout or a 5xx the versions are read back: the version shows (`200` with
   `confirmedByReread: true`), or the answer is `409 outcome_unknown`: look at the app in App Store Connect, then preview again.
   Nothing is created until a new preview is confirmed.
5. Apple's refusals (a 409 for a version that is not allowed, a 403 for a key without the right role) are `422` with Apple's own
   reasons in `details[]` (`code`, `title`, `detail`, `pointer`).

Returns `{ result }`: `app`, `version { id, versionString, state }`, `reversible: true`, `confirmedByReread`, `warnings[]`,
`reviewInformation { outcome, from, fieldsCopied, summary }` (a count and a masked summary), `createdAt`, `note`. After it, sync the app and the stepper finds the version.

**Audit**: `store.version_created` and `store.version_create_failed`: ids, the version string, hashes and outcomes, and for the review
information an outcome, the version it came from and a count. Never a credential, a token, a store response body, or a contact name, phone
number, email address, demo account or note. No event is emitted. For a version that already exists, the same copy is
[`POST /apps/{id}/review-information`](review-information.md#3-the-repair-copy-the-information-to-a-version-that-already-exists).

## Rename the editable version

A version made with the wrong number no longer matches its build, and App Store Connect offers no way to say so from the build. The same
gate (`store.push_draft`, `KILN_STORE_DRAFT_WRITE_ENABLED`, a step-up when the workspace covers the action) and the same shape: a preview,
then a rename with the preview's hash. Reversible: a version that can be edited can be renamed again.

### `POST /apps/{id}/store-version/rename/preview`

Body `{ versionString }`. READS the versions of the app's platform and writes nothing; a successful read settles an earlier unknown outcome
of a create or a rename. Returns `{ preview }`: `app`, `request`, `version { versionString, state }` (the version that would be renamed, or
`null`), `versions[]`, `checks { blocking[], warnings[], canRename }`, `confirmHash` (`null` while a check blocks), `reversible: true`, `note`.

`checks.blocking`: `no_editable_version`, `several_editable_versions` (rename is for one), `invalid_version` (one to three dotted numbers),
`unchanged` (it is already named so), `version_exists` (another version has the name), `not_higher` (not higher than the bar of the create).
The string is judged by the rule of the create (the same bar), against every version except the one renamed.

### `POST /apps/{id}/store-version/rename`

Body `{ versionString, confirmHash }`.

1. The right, the switch and the step-up as above; `409 publish_in_progress` while a batch publish of the app runs.
2. One write in flight per app and platform: the claim of the draft push (`409 write_in_progress`).
3. The versions are READ AGAIN right before the write. A different list is `409 state_changed` with a new `preview`; a blocking check is
   `409 blocked` with `checks`.
4. `PATCH /v1/appStoreVersions/{id}` with `attributes.versionString` only: not the build, the text or the release type. Never retried. A lost
   answer or a 5xx: the versions are read back (`200` with `confirmedByReread: true`) or `409 outcome_unknown`.
5. Apple's refusals are `422 store_rejected` with Apple's reasons in `details[]`.

Returns `{ result }`: `app`, `version { id, versionString, state, was }`, `reversible: true`, `confirmedByReread`, `renamedAt`, `note`.
After it, sync the app. **Audit**: `store.version_renamed` and `store.version_rename_failed` (ids, the old and the new string, hashes, outcomes).

## UNVERIFIED: check with a real account

- Rename: checked by hand against a real account (2026-12-03): `PATCH /v1/appStoreVersions/{id}` accepts `versionString`. Not checked: the
  other editable states (`REJECTED`, ...) and which key roles may do it. Any 2xx counts as renamed.

- The request body (`type: appStoreVersions`, `attributes { platform, versionString, releaseType? }`, `relationships.app`) is from
  Apple's documentation, never sent to Apple. Any 2xx counts as created.
- That the states `PREPARE_FOR_SUBMISSION`, `DEVELOPER_REJECTED`, `REJECTED`, `METADATA_REJECTED` and `INVALID_BINARY` are the editable ones
  (the draft push's list), and the state names read from `appVersionState` / `appStoreState`.
- Which role the key needs to create a version (an App Manager or Admin key is assumed).
- Whether Apple allows a new version while another is in review: the warning `version_in_progress` only says it may refuse.
