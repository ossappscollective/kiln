# ADR 0073: Release identity and git: one release, four spellings

Status: phase L2 of Lifecycle implemented and tested against fakes and a real local git repository (2026-11-28). Migration 75 (`release_links`).
API: [api/release-links](../api/release-links.md), and `dateSource` on the events of [api/lifecycle](../api/lifecycle.md). Builds on [ADR 0072](0072-lifecycle.md)
(Lifecycle, phase L1), [ADR 0005](0005-local-clone-reads.md) (the local clone), [ADR 0071](0071-mcp-full-read-coverage.md) (MCP ready by the registry).

## Context

One release has several spellings: the store version (`2.8.0`), the git tag (`v2.8.0`), the build (`412`) and, in phase L3, the release name of an error tracker
(`com.acme.notes@2.8.0+412`). Lifecycle needs to say "this release" across them to date a release the store has no date for, to bound the commits of a release,
and later to join a tracker release to a commit. A **wrong link is worse than a missing one**: a crash blamed on the wrong release sends a person to the wrong commits.

## Decision

1. **`release_links` stores which spellings are one release**, per app record (one platform): store version, build number, git tag, commit sha, the date of the tag
   (epoch milliseconds, so a release can be dated without reading git on every page), a tracker release name (unused until L3), the `source` of the link
   (`auto`: a naming rule proposed it and a person confirmed it; `person`: a person typed or fixed it), the `rule` that proposed it and a `confidence` (`high`,
   `medium`, `low`; `person` for a person). **Ids, names and shas only.** One link per version and one version per tag (unique indexes). Migration 75 is portable SQL,
   tested on SQLite and on Postgres.
2. **The rules propose, a person confirms.** A pure resolver in `@kiln/core` (`release/release-identity.ts`) reads tag names for one app: a leading `v`, the prefixes
   `release-`, `rel-`, `version-`, a scope `notes@` or `com.acme.notes@` (only when it names this app: another app's `other@2.8.0` is not a candidate), a platform word
   (`ios/`, `android/`: only this app's platform), a build after `+`, and the repository's own build patterns (`build_conventions`). It proposes
   a link with the rule that matched and a confidence. Stored links are read from the database; **nothing is stored by a rule on its own**.
3. **Unmatched stays unmatched.** A candidate is proposed only when exactly one tag fits a release and that tag fits no other release. Several tags that point to
   different commits (`ambiguous_tags`), a tag that two releases claim or that a person's link holds (`tag_claimed`), a tag that carries a build number the store
   contradicts (`build_mismatch`) and a version nothing names (`no_tag`) produce **no link**, and the answer says which of the four it is, with the tags that were close.
   `2.8` is not `2.8.0`, and `2.8.0-rc.1` is not `2.8.0`. Several tags that point to the **same** commit are one choice (the plainer name wins, the others are listed). The
   commit CI recorded for a build (`build_links.head_sha`) is **corroboration** (it raises a tag to `high`), never a link on its own: it is the commit before the version
   bump on a lane that bumps inside the run, so equality with a tag is a proof and inequality is not a contradiction.
4. **A person's link always wins and is never overwritten by a rule.** Confirming over a person's link is `409 person_link_exists`; a person's version is not proposed again
   and their tag is not offered to another version. A stored link whose tag moved to another commit is **flagged** (`tagMoved`), never silently followed; a tag that is gone
   is flagged `tagMissing`. Removing a link makes the rules propose again (a proposal is not stored, so there is nothing to suppress).
5. **No commit text is stored.** The commits of a release are read from the local clone when someone asks for them (`GET .../releases/{version}/commits`) and returned;
   the audit holds ids, rules and booleans (not even a tag name or a sha). Author names and subjects are untrusted text: cut to 100 and 200 characters, drawn as plain text
   by the web app, wrapped as untrusted data by MCP.
6. **The clone before GitHub.** A repository that has both a clone and GitHub is read from the clone (ADR 0005); GitHub answers only when there is no clone or it cannot be
   used for the request (the existing `withCloneReads` fall back, one source per request), and the answer says which (`source: clone | github`). The GitHub path is less exact
   and says so: at most 100 commits, no file counts, authors only when the whole range was seen, a date for the newest 40 tags only.
7. **The release dating rule (amended by [ADR 0074](0074-release-dating.md)).** `releaseDate` (core) is the one place. This ADR first said "the store's date wins; a git tag dates a release only
   when the store has none", with "the store's date" being the day Kiln first saw the version live. That was wrong for an app with a long history (a tag from last month lost to a version
   first seen today). The rule is now: a **real store release date** (phased release start, the public lookup's date of the current version), else the **git tag date**, else the
   **first-seen day**, labelled `first_seen` and approximate. `dateSource` is `store`, `tag` or `first_seen` (it was `store` or `git_tag`). Google Play gives no release date, so for it
   the rule is tag, then first seen. A version Kiln never saw live (an old release, a version from before Kiln was connected) that a stored link dates through its tag keeps its event
   `k:tag:<link id>`.

## How git is read (ADR 0005 extended)

The managed clone is shallow (depth 1) and has no tags, so history needed two new reads in `GitCloneReader`, both read only and bounded:

- **`listDatedTags`**: `git ls-remote --tags` names the tags (an annotated tag is followed to its commit through the peeled line); the newest 300 by natural version order are
  fetched at depth 1 into `refs/kiln/tags/` (the same refs and flags as reading one tag; only what changed is fetched), and the date is the tagger date of an annotated tag, else
  the commit date.
- **`readCommitRange(from, to)`**: in a **throwaway bare repository** (`<clones>/.history-*`, removed at the end, swept when older than an hour), `from` is fetched at depth 1 and
  `to` with `--shallow-exclude=refs/tags/<from>`, so only the commits of the range come over (with trees, no file content, like the clone's own filter), and the managed clone and
  its shallow state are not touched. Then `rev-list --count` (exact total), `log` (the newest 200: sha, author, time, subject, files changed), `log --format=%an` (authors over
  the whole range, capped at 20,000) and `diff --name-only` (files that differ between the tags). The file count of a commit is `null` for a merge and for the oldest commit
  of the range (its parent is not read): null is not zero.
- Safety: tag names pass a strict pattern before any argument is built (letters, digits and `. _ / @ + -`, no leading dash or dot, no `..`, no control character, at most 200),
  git is started without a shell, with the clone's hardening (no hooks, no LFS filters, no system config, offline unless the call needs the network), a timeout per process, an
  output cap per command (a cut is dropped to whole records and flagged), and a token only in the environment of the one process that talks to the host.
- A very long range can reach the fetch timeout: that is an error and not a short answer. In memory, tags are kept a minute and a range (keyed by the two commits) ten.

## API, MCP, web

- `listReleaseLinks` (`apps.read`, MCP `list_release_links`), `getReleaseCommits` (`apps.read`, MCP `get_release_commits`), `confirmReleaseLink`, `setReleaseLink`,
  `deleteReleaseLink` (`apps.write`, the right of the other app settings; not tools). Audited as `release_link.confirmed|set|removed`.
- Web: a **Release links** section in the app Settings (release group) with the table (version, build, tag, date and where it came from, source, confidence; proposals marked;
  Confirm, Fix, Remove; an honest "no repository connected" and "could not be read" state); **Commits** under a release on the Releases page, opened on demand; and the Lifecycle
  drawer shows the commits of a release event and says when its day came from a tag. All text goes through the `release-links` catalog in English, French, Spanish and German;
  the server sends codes.

## Honesty rules (tested)

1. Unmatched stays unmatched, with the reason; ambiguous and conflicting candidates are never linked.
2. A rule never overwrites a person's link; a moved or deleted tag is flagged, not followed.
3. A real store date wins, then the tag's date, then the first-seen day (approximate); every date says where it came from (ADR 0074).
4. `null` is not known, never zero (file counts, authors on the GitHub path, a tag with no date).
5. Nothing about commits is stored or audited; commit text is capped, escaped and wrapped as untrusted.
6. Read only toward stores and git: no push, no checkout; the only fetches are the clone's own, into refs Kiln owns and a throwaway repository.

## Consequences and what is left

- Dating needs a stored link: until a person confirms a proposal, a version with no store date has no date in Lifecycle. A "confirm all proposals" button (medium and high) is the
  quick way; low-confidence proposals are confirmed one at a time.
- A link for a version the store does not list can be made through the API (an older release); the web table lists such links but has no "add a version" form yet.
- The "previous release" of a range is the previous **tagged** release (by the date of the tags when both have one, else by version), so a skipped tag widens a range.
- L3 reads the tracker release name into `tracker_release`; L4 matches a tracker's top frame file against the files of the range from the same clone.

UNVERIFIED: the GitHub path (`compare`, `tags`, `commits`) was exercised against a fake with the documented shapes, not a live GitHub; `--shallow-exclude` against GitHub itself
(it needs the server to support `deepen-not`, which GitHub and a plain `file://` upload-pack do; the tests use `file://`); Postgres was run against a local PostgreSQL 18 (the
migration, the drift test and the server tests), CI's `KILN_TEST_POSTGRES_URL` job was not; the translations to German, Spanish and French were written for this change and are
not reviewed in Weblate.
