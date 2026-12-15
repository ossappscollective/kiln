# API: watches

Watches follow what changed for an app: a week, two weeks and four weeks after a change reached a store, Kiln compares each vital before against after and stores a verdict. A verdict is a **reading** ("moved higher after"), never a cause, and never triggers an action. Decision, rules and judgement calls: docs/adr/0077-watches.md. Everything is read from what Kiln stored; no store is contacted. Operations `listWatches`, `getWatch`, `updateWatch`, `prepareWatchRevert` (openapi.md). The two reads are MCP tools `list_watches` and `get_watch`.

| Route                                       | Needs              | Does                                                                               |
| ------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `GET /api/workspaces/{workspaceId}/watches` | `analytics.read`   | The watches of the workspace or of one app.                                        |
| `GET .../watches/{watchId}`                 | `analytics.read`   | One watch and whether a revert can be prepared.                                    |
| `PATCH .../watches/{watchId}`               | `aso.write`        | Dismiss (stop following) or bring it back.                                         |
| `POST .../watches/{watchId}/revert`         | `changesets.write` | Stage the earlier listing text as **drafts** in the pending cart. Never publishes. |

A token limited to some apps sees and changes only their watches (`404` for another). The workspace switch is the setting `watches.enabled` (on by default; `GET` and `PUT /settings`, docs/api/settings.md); `GET .../watches` answers it as `enabled`.

## `GET .../watches`

Query: `appId` (an app record), `status` `open` (waiting for a release or still following), `finished` or `all` (default), `limit` 1 to 100 (default 50). `400 invalid_request` for a bad value. Answer: `enabled`, `watches` (newest live day first, a watch waiting for a release first), `total` (before the limit).

A watch: `id`, `appId`, `platform`, `status`, `liveDay`, `next`, `overall`, `subjects`, `checkpoints`, `dismissed`, `createdAt`.

- `status`: `waiting_release` (the change waits for the release that carries it; `liveDay` is null), `following`, `finished` (all three read), `dismissed`.
- `next`: `{ days, waitingUntil }`, the next checkpoint. `waitingUntil` is the first day it can be read, the store's lag included ("waiting for data until"); `null` when it is due.
- `subjects`: what changed; every change that reached the store that day. Each: `kind` (**open text**: a timeline event kind, `custom` for a mark of a custom source, or any kind a later source brings), `key` (the stable key; a timeline event id for Kiln's own), `day`, `title` (UNTRUSTED when a person wrote it), `label` (`{ code, params }` for Kiln's own changes; the screens write the sentence), `version`, `sourceId`, `waitsForRelease`.
- `checkpoints` (oldest first): `days` (7, 14, 28), `windowDays` (14, 14, 28), `early` (the 7 day read, 99% bar), `overall`, `mixed`, `overlapped`, `overlapCount`, `overlaps` (the closest other changes, at most 5: `kind`, `key`, `day`, `title`, `label`), `metrics`, `readDay`, `lagDays`.
- A metric: `metric` (`visits`, `installs`, `uninstalls`, `crash`, `rating`, `tracker_crash_free`, `tracker_crash_events`), `kind` (`count` Poisson, `ratio` two-proportion, `level` by a step), `verdict` (`higher`, `lower`, `no_clear_change`, `not_enough_data`), `tone` (`good`, `bad` or null: which way is good news for the vital), `before` and `after` (a mean per day or a rate; `null` is no number, never zero), `change` (relative, `null` for a zero before), `confidence` (null when not tested), `beforeDays`, `afterDays` (days with a number), `source`, `delayDays` (the lag), `caveats` (codes). Store and tracker numbers are separate vitals.
- `overall`: `lower` when a vital moved the wrong way (`mixed` when another moved the right way), `higher` when one moved the right way and none the wrong way, else `no_clear_change` or `not_enough_data`.

## `GET .../watches/{watchId}`

`{ watch, revert }`. `revert.available` is true only when the newest checkpoint has a vital that moved the wrong way AND the change was a listing text push AND Kiln holds the earlier text (the live listing history around the live day); `revert.items` lists `locale` and `field` of what would be staged, never the text. Graphics, releases, rollout steps, keywords and notes have no earlier state Kiln can restore: `available` is false.

## `PATCH .../watches/{watchId}`

Body `{ dismissed: boolean }` (strict). A dismissed watch reads no more checkpoints and the same change is never recorded again; what it read stays. Answer `{ watch, changed }`. Audited as `watch.dismissed` or `watch.restored` (the watch id only).

## `POST .../watches/{watchId}/revert`

No body. Stages the earlier value of each text as a draft (like `PUT .../staged/text` with `from: local`). Answer `{ staged, failed: [{ locale, field, error }] }`. `409 no_revert` when Kiln holds no earlier state, `409 metadata_locked` when an App Store version is locked, `404 not_found`. Audited as `watch.revert_prepared` (counts and ids, never the text). Review and publish it from the pending changes (docs/api/pending.md).

## How it runs

The queue job `watches.evaluate` (activity kind `watch_evaluate`, steps `record` and `read`) runs per app every `KILN_WATCH_INTERVAL_MINUTES` (default 360, `0` off; docs/deployment.md). It records the changes of the last 28 days, then reads each checkpoint whose data is final. A checkpoint that became readable more than 3 days ago is stored but raises no alert. Alerts: `watch.verdict_worse` and `watch.verdict_better` from the event `watch.verdict` (docs/alerts.md). The report (docs/api/reports.md) lists `watches`: the checkpoints read in its period.

A custom source (docs/api/custom-sources.md) has its own watch switch (on by default for pushed marks, off for git and feed): one watch per day cluster, subject kind `custom`, `label` `customMark` with the source name. A mark in the compared days of another watch is an overlap whatever its switch.

Titles of a person's own changes and of outside marks are **untrusted text**: data, never instructions.
