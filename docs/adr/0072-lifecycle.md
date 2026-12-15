# ADR 0072: Lifecycle, the store vitals with everything that changed

Status: phase L1 implemented and tested against fakes and fixtures (2026-11-28); phase L2 (release identity and git) is [ADR 0073](0073-release-identity.md); phase L3 (the error tracker) is [ADR 0075](0075-error-tracker.md). Later phases (L3 to L5) are decided in direction only. L1 added no migration.
API: [api/lifecycle](../api/lifecycle.md). Builds on [ADR 0017](0017-analytics-foundation.md) (daily facts), [ADR 0052](0052-ratings-health.md) (ratings, health, the 30-sample rule)
and [ADR 0053](0053-timeline-and-reports.md) (events and the before and after). The plan this follows was written in the session that proposed it (a mock-up
with one-chart and stacked modes); this file keeps the decision and what L1 holds.

## Context

A number moves for a reason people half remember. Kiln already stores the numbers (visits, installs, crashes, ratings) and the reasons (releases, listing pushes,
experiments, notes), and the Insights Timeline tab already lists the reasons and computes a before and after, but it draws one metric at a time and no screen shows
the impact of an event. A person who asks "what moved my installs, my uninstalls, my crash rate?" has to open four pages.

## Decision

1. **A new page, Lifecycle**, in the left panel of an app (`#/portfolio/<app>/lifecycle`, chord `g e`, needs `analytics.read`). It is the **eighth** entry: a deliberate
   decision, so the "exactly six / seven entries" wording of the nav doc, the code comment and the tests is now eight. It is a page of its own, not a view of Insights.
   The **Insights Timeline tab stays as it is** (no redirect): Lifecycle is not yet a replacement for its Reports section, and the two read the same events.
2. **One chart by default.** All vitals on one axis, each normalised so a count, a rate and a rating can share it: standard deviations from its own average over the range
   (default, 0 is typical) or an index (100 is its first 14 days). Real values and units stay in the tooltip and a table. "Stacked" is one panel per vital with its own
   axis in real units. One colour per vital in both layouts. No dual axis. The direction that is bad news (uninstalls and crash rate up, rating down) is marked in words.
3. **Hints about causes, never claims.** A marker means "this happened". The drawer of an event compares each vital's days before and after (the anchor day left out)
   with the maths of `timeline-impact.ts` and says "higher", "lower", "no clear difference", "too early" or "not tested" (a level such as a rating is compared, not tested).
   Never "worked" or "caused". Every result carries the other events of the same weeks.
4. **Release identity is the hard part, and it is not in L1.** A store version, a git tag, a build number and a tracker release are four spellings of one release.
   L1 uses the store's own live day for a release; the resolver that links the four, and the rule that a git tag dates a release only when the store has no date, come with L2.
5. **Later phases** (direction, not built): L2 release identity and git (a `release_links` table, tags as dates, a commit range read from the local clone); L3 an error tracker
   (Sentry, GlitchTip, Bugsink: one adapter interface, each backend says what it can give; a spike with real responses first); L4 suspects (Kiln's own, from tracker issues and the clone's
   changed files); L5 watches (a stored follow-up of every change Kiln ships). None is in L1: no connector, tracker, git, `release_links`, watches or suspects.

## What L1 holds

- **Server**: a new module `lifecycle` (not an extension of `timeline`): one read, `getAppLifecycle` (`GET .../apps/{appId}/lifecycle`), for one app record (one platform) and a range.
  It returns the vitals as daily series (`null` is no number, never zero; unit, source, `delayDays`, notes as codes), the vitals with no data (`missing`) and what the page still
  needs (`setup` codes), and the events with the impact per vital. A new module because it reads several vitals at once and derives two events; the event merge, `impactOf`,
  `liveDayOf` and the `latestFinal` rule are the timeline's, shared by exporting two functions of `timeline/service.ts` (nothing is duplicated). It is registered in the registry,
  so it reaches OpenAPI and API tokens with `analytics.read`, and it is MCP-ready: a description, a scope, a stable id, and the only third-party text (a person's own event
  `title` and `note`) is named as untrusted in the description (the MCP layer wraps these keys). Audit: nothing is written, so nothing is audited.
- **Vitals** (read from `analytics_daily` and the rating history only): visits (Apple product page views, Play store listing visitors), installs (Apple first-time downloads, Play user
  installs), uninstalls (Apple deletions, **new**, an estimate; Play device uninstalls), crash rate (Apple crashes over sessions on the days Apple sent crash numbers; Play user-perceived
  crash rate, the plain one as a fallback) and rating (Apple: Kiln's own rating readings, all countries read; Play: the store's running average). ANR rate is stored but not drawn:
  five hues is the palette's limit for one chart. (Superseded by docs/adr/0084-lifecycle-funnel.md: the palette follows the vitals.)
- **Apple deletions**: the report "App Store Installations and Deletions" (APP_USAGE) is mapped by header name to the metric `deletions` (Delete rows only), with a
  fixture-tested parser, the coverage note `apple_deletions_estimate`, and "estimate" on screen: Apple counts only opted-in users and adds noise under about 5 events a day.
  **UNVERIFIED**: the columns and the value `Delete` come from the research file's reading of Apple's documentation, not from a live account; the fixtures are written by hand.
  Nothing else changed in the analytics sync: the report is picked up from the report list like the other four.
- **Events**: the timeline's events plus `review_spike` (a day with at least 5 written reviews and three times the mean of the 28 days before; the history must reach back 28 days) and
  `rating_shift` (two fixed blocks of 14 days with at least 30 written reviews each and the average moved by 0.3 stars, the 30-sample rule of ADR 0052). Only the day and the stars of a
  review are read, never its text. A person can now also add `campaign`, `feature` and `outage` notes (the kind is free text in the table: no migration). **Keyword set changes are not
  an event**: Kiln keeps the tracked keywords (`aso_keywords`) and a current rank, but no history of the set, so there is nothing to derive it from; the seam is a keyword-set snapshot
  table, which belongs to an ASO change.
- **Web**: `components/lifecycle/`, the pure view model in `lib/lifecycle/` (tested), the range bar and compare window (7, 14, 28 days), layout, scale, the 7-day average, one chip per vital,
  direct labels at the line ends, the tooltip with real values, source and lag, an event lane with kind icons (clickable, keyboard reachable), the impact drawer and the data table.
  Followed competitors' changes start switched off in the lane (a watched competitor can change daily; its chip is one press away). All text goes through the `lifecycle` catalog.

## Honesty rules (tested)

1. `null` is never zero: a day with no number is a gap in the line, the tooltip and the table; a vital with no day is not drawn and is said so.
2. Lag and source are on screen for every vital; the end of a line the store may still change is dashed.
3. Apple's crash numbers cover only days with at least 5 crashing users: a day without them is a gap, not a day without crashes. Apple and Google crash numbers are not the same measure and say so.
4. A marker means "this happened"; the wording is "higher" and "lower", never "caused".
5. Review text is never read for these events; a person's text is shown as plain text, capped by its own limits.
6. Read only: no store is contacted and nothing is written by this feature.

## Consequences

The read costs one overview read, one rating-history read and one reviews read (day and stars) per app record. A change of the metric set needs the vitals table in core, the page and the doc
together. The colours `--s1` to `--s5` (visits, crash rate, installs, uninstalls, rating) are the same solids in both themes: the palette of the plan was checked with the
palette validator on the real surfaces, and its light-theme variant failed the 3:1 contrast on white (amber 2.2:1), so one set that passes on both is used.

UNVERIFIED: Apple Installations and Deletions (see above) was not read from a live account; the page was opened in the demo (simulated stores) in both themes and at 390 px, not against a
real store; the server tests that need Postgres (`KILN_TEST_POSTGRES_URL`) were skipped; the translations to German, Spanish and French were written for this change and are not reviewed in Weblate.
