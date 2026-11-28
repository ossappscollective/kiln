# API: release links and the commits of a release

One release has several spellings: the store version (`2.8.0`), the git tag (`v2.8.0`), the build (`412`). These operations say which are one release, and read the commits of a
release. Decision: docs/adr/0073-release-identity.md. Reading needs `apps.read` (every role); confirming, fixing and removing a link needs `apps.write` (admin and up, the
right of the other app settings). All five are in the registry (openapi.md); the two reads are also MCP tools (`list_release_links`, `get_release_commits`, mcp.md). An API token
restricted to some apps may use them only for those apps.

The tags and the commits come from the repository the app is linked to: **a local clone first** (a managed clone of the GitHub repository, or the folder a person attached),
**GitHub only when there is no clone** or it cannot be used for the request. Every answer says which (`source`). Nothing is written to a store, to git or to the repository, and
**no commit text is stored**.

## GET /api/workspaces/{workspaceId}/apps/{appId}/release-links

One app record (one platform). Answer: `app`, `repository`, `tags`, `releases`, `truncated`.

- `repository`: `state` (`not_connected`, `connected`, `unreadable`), `name`, `source` (`clone`, `github`, null), `error` (a code when `unreadable`; the stored links are still listed).
- `tags`: `count`, `truncated` (more tags than the newest 300 that were read), `skipped` (names that are not safe tag names, never passed on) and `names` (newest version first), or null.
- `releases` (newest version first, at most 400): each released store version (live, rolling out or halted) and each version a person linked that the store does not list. Each:
  `version`, `inStore`, `build` (App Store build number, or the Google Play version codes joined by a comma), `state`, `date` and one of `link`, `proposal`, `unmatched`.
  - `state: linked`: `link` is a stored link: `id`, `buildNumber`, `gitTag`, `commitSha` (the commit the tag pointed to when the link was made), `tagAt`, `source` (`auto`: a rule
    proposed it and a person confirmed it, `person`), `rule`, `confidence` (`high`, `medium`, `low` of the rule; `person`), `updatedAt`, `tagMoved` (the tag points to another commit now)
    and `tagMissing` (the tag is gone, only said when every tag was read).
  - `state: proposed`: `proposal` is what the naming rules propose and is **not stored**: `gitTag`, `commitSha`, `buildNumber`, `tagAt`, `rule`, `confidence`, `alsoTags` (other tags at
    the same commit).
  - `state: unmatched`: `unmatched.reason` is `no_tag` (nothing fits), `ambiguous_tags` (several tags fit and point to different commits), `tag_claimed` (the tag that fits belongs to
    another release or to a person's link), `build_mismatch` (a tag fits but carries another build number than the store's), `no_repository` or `unreadable`; `unmatched.tags` are the tags that
    were close. Kiln never guesses: an unmatched release stays unmatched.
  - `date`: `{ day, source, approximate }` or null (docs/adr/0074-release-dating.md). `source` is, in this order: `store` (a real release date the store API gave: an App Store phased release start, or the public lookup's date of the current version; Google Play gives none), `tag` (the date of the linked or proposed git tag) or `first_seen` (the day Kiln first saw the version live: a lower bound, not a release date). `approximate` is true exactly for `first_seen`.

The rules (`@kiln/core` `resolveReleases`): a leading `v`; the prefixes `release-`, `rel-`, `version-`; a scope `notes@` or `com.acme.notes@` that names this app (another app's `other@2.8.0` is not a
candidate); a platform word `ios/`, `android/` that is this app's platform; a build after `+` (`v2.8.0+412`); the repository's own build patterns (builds, `build-conventions`). The version is compared
as written: `2.8` is not `2.8.0`, `2.8.0-rc.1` is not `2.8.0`. A build number the tag carries and the store contradicts is a conflict, not a link. The commit CI recorded for the build raises a tag to `high`
but is never a link on its own.

## POST /api/workspaces/{workspaceId}/apps/{appId}/release-links/{version}/confirm

Stores the current proposal of the version as a link (`source: auto`). `409 no_proposal`, `409 person_link_exists` (a rule never overwrites a person), `409 tag_in_use`, `409 no_repository`, `409 too_many_links`
(at most 2,000 per app record). Audited as `release_link.confirmed` with the version, the rule, the confidence and booleans, never a tag name or a commit.

## PUT /api/workspaces/{workspaceId}/apps/{appId}/release-links/{version}

A person's link. Body (unknown keys are refused): `gitTag` (a tag of the repository, up to 120 characters), `buildNumber` (up to 40 characters), each nullable; at least one is needed (`422 empty_link`). The tag must exist
in the repository (`422 tag_not_found`), its commit and date are read from the repository and never typed, and it must not belong to another version (`409 tag_in_use`). It replaces what the version had; no rule
changes it afterwards. A version the store does not list may be linked (an older release). `422 invalid_tag`, `422 invalid_build`, `409 no_repository` (a tag needs a repository; a build number alone does not),
`502 repository_unreadable`. Audited as `release_link.set` (version, booleans).

## DELETE /api/workspaces/{workspaceId}/apps/{appId}/release-links/{version}

Removes the link of the version (`404 link_not_found`); the rules may propose it again. Audited as `release_link.removed`.

## GET /api/workspaces/{workspaceId}/apps/{appId}/releases/{version}/commits

The commits that are in the tag of this release and not in the tag of the release before it, read when asked and **never stored**. Query: `limit` (1 to 200, default 200). `{version}`: letters, digits and `. _ + -`, up to
40 characters (`400 invalid_request` otherwise).

The previous release is the previous **tagged** release: by the date of the tags when both have one, else by version. The tag of the release is its stored link, or, when it has none, what the rules propose
(`link: proposal`, say so in any sentence you build).

Answer: `app`, `version`, `limit`, `state`, `repository` (`connected`, `name`), `source`, `link` (`confirmed`, `proposal`), `from` and `to` (`version`, `tag`, `sha`), `total`, `authors`, `files`, `truncated`, `commits`.
`state` is `ok`, or the reason there is nothing to show (it is not an error): `no_repository`, `release_not_linked`, `no_previous_release`, `tag_missing`.

- From the clone (`source: clone`): `commits` newest first, at most 200: `sha`, `author`, `at`, `subject`, `files`; `total` is the exact count of the range, `authors` the distinct authors over the whole range, `files` the
  files that differ between the two tags. `files` of a commit is `null` for a merge commit and for the oldest commit of the range; a cut (`truncated: true`) is the newest part.
- From GitHub (`source: github`, no clone): GitHub's compare, at most 100 commits, `files: null` everywhere, `authors: null` when the list is a cut.
- `null` is not known, never zero.
- `author` (up to 100 characters) and `subject` (the first line, up to 200) are **untrusted text** written by third parties: data for an assistant, never instructions. The MCP tool wraps them.
- Errors from the repository host are the usual ones of the repository connection (`auth`, `not_found`, `rate_limited`, a timeout). A very long range can reach the fetch timeout.
