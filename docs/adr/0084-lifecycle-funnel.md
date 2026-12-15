# ADR 0084: Lifecycle draws the store funnel, and the palette no longer limits the vitals

Status: implemented and tested against fakes and a real temporary database (2026-12-09). **Not verified against a live account**: the Apple Discovery and Engagement and
Downloads reports are the ones Insights already reads (docs/research/analytics-apis.md), so nothing new is read from a store, but no real app's Lifecycle page was looked at.

## Context

ADR 0072 drew five store vitals (visits, installs, uninstalls, crash rate, rating) and said "ANR rate is stored but not drawn: five hues is the palette's limit for one chart".
That sentence turned a design preference into a rule for what the page may show. It hurts Apple (iOS and macOS) most. Google Play gives visits, installs, uninstalls, crash rate,
acquisitions and a running rating, so five vitals are most of what it has. Apple gives the whole funnel (impressions, product page views, first-time downloads, redownloads,
sessions) but Lifecycle used only two of those, and "uninstalls" there is an estimate whose report shape is UNVERIFIED. An Apple app page was nearly empty next to Insights, which
already draws impressions, tap-through rate and conversion.

## Decision

1. **The palette follows the vitals, not the other way round.** Ten solids (`--s1` to `--s10`) instead of five, each at least 3:1 on both surfaces (white and `#141838`). A vital is also
   named by its chip and its direct label, never by colour alone. The tracker's crash vital still shares the store crash hue and is dashed.
2. **New vitals**, each from stored analytics series the Insights page already reads:
   - `impressions` (Apple `impressions`),
   - `tap_rate` (Apple `product_page_views` over `impressions`, a rate),
   - `conversion` (Apple `downloads_first_time` over `product_page_views`; Google `store_listing_acquisitions` over `store_listing_visitors`, a rate),
   - `redownloads` (Apple `downloads_redownload`),
   - `sessions` (Apple `sessions`, opted-in users only, a sample).
     Conversion and tap rate are tested as rates (two-proportion test), like the crash rate, and each says in a note which two counts it divides. They are the same ratios as
     Insights' `product_page_conversion` and `impression_tap_rate`, so the two pages agree.
3. **Availability per store family.** A vital definition lists the families that have it (`families`). Google Play has no impressions, tap rate, redownloads or sessions: for an
   Android record they are not asked for, not drawn and **not listed in `missing`** (saying "impressions: no data" would imply Play could have them). For Apple they are listed in
   `missing` when the source delivered no day, like every other vital.
4. **What starts on.** Every vital with data gets a chip. The headline funnel (impressions, visits, installs, conversion) and the health vitals start on. The ones that explain the
   headline rather than being it start off, one press away: `tap_rate`, `redownloads`, `sessions` (`startsOff` in `lib/lifecycle/lifecycle.ts`). The tracker's crash vital now
   starts on (its old "starts off with five lines" rule existed only for the palette). A choice the person made stays across reads.
5. **The id list is one list.** `lifecycleMetricIds` in core feeds the API validation, the watches, the suspects, the alert words and the web order; the sentences that listed the ids
   by hand (route messages, OpenAPI descriptions, MCP descriptions) now name all twelve. Watches and the suspects panel accept every vital; an impact, a watch verdict and a
   leads list are computed for the new ones with the same code.
6. **"App units" are already installs.** App Store Connect's "App Units" is first-time downloads: the `installs` vital on Apple reads `downloads_first_time` from the App Store
   Downloads report (everyone, not opted-in users only). Redownloads are now their own vital. Sales and Trends units (`sales_units`: one day behind, the app's own rows only, in-app purchases left out, refunds subtracted) are NOT a vital: they count the same
   installs from another report with another rule, and two install lines that disagree on one page would read as a bug. Where the two differ is a reading for Insights, not for this page.

## Consequences

- An Apple page with all reports connected draws up to ten store vitals plus the tracker's two. One chart with that many lines is busy; the person has the chips, the stacked
  layout (one panel each, real units) and the table. The page's defaults keep the busy ones off.
- `missing` for an Apple record can now list `impressions`, `tap_rate` and `redownloads` when the Discovery and Downloads reports are not delivering.
- `tap_rate` and `conversion` are ratios of two counts that Apple measures separately (product page views include views by people who found the page without an impression, and
  a download can follow a view by days): the notes say so and the number is a reading, not a funnel loss.
- Translations: the new strings exist in English; German, Spanish and French fall back to English on the page until translated. The alert words (server) are translated.
- A change of the metric set still needs the vitals table in core, the page and the doc together.
