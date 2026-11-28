# ADR 0070: Job progress and the background activity button

Status: accepted (2026-11-28). Related: [0050](0050-sync-pipeline.md) (the pipeline and its first "Syncing now" line), [0022](0022-alerts.md) (the bell this button sits next to),
[0023](0023-mcp-server.md). The number is the next free one on this branch; a branch that adds an ADR at the same time takes the next.

## Context

A person who presses Sync, or who has a schedule on, cannot see what the server is doing. ADR 0050 added a "Syncing now" line on the apps overview, fed by
`syncActivity`: three feeds (releases, reviews, analytics) held in the memory of the process, no steps, nothing about what ended or failed. Everything else
the server runs in the background said nothing, and a Lifecycle module is about to add more kinds (error-tracker sync, release-link refresh, watch
evaluation). We want one place that lists every background run with honest progress, and one small way for a module to report into it.

## Survey: what runs on the server and how it reported before

| What                                                                                                             | How it runs                                                                                   | Progress before                                                                                             |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| App and release state (`app.sync`)                                                                               | Queue job (plan, schedule, `?background=true`), or inline in `POST /apps/:id/sync`            | `syncActivity` feed `releases` while it ran; `last_sync_*` on the app after                                 |
| Store listing (`app.listing`)                                                                                    | Queue job on a schedule, shared with `app.sync`                                               | None                                                                                                        |
| Reviews (`review.sync`), then TestFlight feedback in the same job                                                | Queue job (plan, schedule); TestFlight also in its own browser route                          | `syncActivity` feed `reviews`; review sync state after; TestFlight state after                              |
| Analytics (`analytics.sync`)                                                                                     | Queue job (plan, schedule), or inline `POST .../analytics/sync`; up to 8 sources, 3 at a time | `syncActivity` feed `analytics`; a run record per source after (`analytics_runs`), no live count            |
| ASO refresh (`aso.refresh`), competitor reviews (`aso.competitor_reviews`)                                       | Queue jobs, scheduled or by hand                                                              | None                                                                                                        |
| Apple Ads (`ads.sync`)                                                                                           | Queue job from the sync plan or by hand, never a timer                                        | None                                                                                                        |
| EAS status (`eas.status`), EAS workflow follow (`eas.poll`)                                                      | Queue jobs; `eas.poll` is a chain that re-queues itself                                       | None                                                                                                        |
| CI run follow (`ci.poll`)                                                                                        | Queue job chain per repository, safety net in the scheduler                                   | None                                                                                                        |
| Deliveries (`webhook.deliver`, `alert.deliver`, `chat.deliver`)                                                  | One queue job per delivery                                                                    | A delivery row per job (own log); not a thing a person waits for                                            |
| Products and RevenueCat figures                                                                                  | Browser route after the sync plan (no queue yet, ADR 0050)                                    | None                                                                                                        |
| Batch publish to the stores                                                                                      | Inside the request, with a claim row                                                          | `store_publish_claims` has `steps`, `current_step`, `step_at` (migration 71): the one persisted step record |
| Scheduler's own work: plan reminders, release watch, alert evaluator and digests, clone sweep, retention deletes | In the scheduler tick, in process, no job                                                     | None                                                                                                        |

Queue rows (`jobs`) carry `status`, `attempts`, `last_error`, `locked_at` and the JSON payload (`workspaceId`, `appId`, `requestedBy`; `requestedBy: 'scheduler'`
marks a scheduled job). They are the only cross-process truth (`KILN_WORKER=off` runs the worker elsewhere), but they have no finish time, no steps and a
free-text error.

## Decision

- **One record per run, in memory** (`apps/server/src/services/job-progress.ts`): id, `jobId`, workspace, `kind`, app (or none), `source` (`scheduled` or
  `manual`), `state` (`running`, `done`, `failed`), start, finish, `stepsDone` and `stepsTotal` (null when the run cannot count), `step`, `errorCode`, and
  `lastFinishedAt` (when the run before it of the same kind and app ended). `queued` is not held in memory: it is read from the queue table, so a job that
  waits shows even from another process. A run that ended is kept a day at most and 50 per workspace. This is how `syncActivity` already worked; it is now a
  view of the same record, and the old `GET /sync/activity` is unchanged. No migration: nothing here must outlive a restart, and the queue rows still
  say what waits or runs. The cost is stated below.
- **Codes, not sentences.** `kind` (`analytics_sync`...), `step` (`apple_sales`, `reviews`...) and `errorCode` are codes. The web app names them from its
  catalog (`shell:activity.*`, all four languages); a kind or step it has no words for is shown generically or left out, so a module can ship a kind
  before its words. The error is the module's fixed code (`store_auth`, `analytics_role_required`...), never the text of an error (that can hold anything).
- **The reporting helper** is `jobProgress.track(meta, work)` plus four calls that work anywhere inside `work` (they read the run from `AsyncLocalStorage`, and do nothing
  outside a run, so one function can run inline and in the worker): `reportTotal(n)`, `reportStep(code)`, `reportAdvance(nextCode?)`, `reportFailure(code)`.
  `track` ends the run as `done`, or as `failed` when the work threw (the code of the error, else `job_failed`) or reported a failure and returned.
  Work that starts inside a run of the same workspace and app joins it instead of starting a second one (a sync inside the job that queued it). A new
  module: wrap the work, add a line to `ACTIVITY_KINDS` for its queue, report steps where it counts them.
- **Wiring on day one.** The worker wraps every handler of an activity queue (`modules/activity/kinds.ts`: `app.sync`, `app.listing`, `review.sync`,
  `analytics.sync`, `aso.refresh`, `aso.competitor_reviews`, `ads.sync`, `eas.status`, `eas.poll`, `ci.poll`) in one run; the source comes from `requestedBy`.
  `syncApp`, `syncReviews`, `syncAnalytics` and `syncTestflight` also track themselves, so an inline sync from a button is one run too, and they report the
  failure they record instead of throwing. Steps: analytics has one step per source (known total, the latest source started as the step); the review job has two
  (`reviews`, `testflight`). Everything else is a run without steps: an indeterminate bar. Polls (`eas.poll`, `ci.poll`) are shown while they run and
  forgotten when they end well (they repeat every few seconds); their failures stay.
- **One read-only operation**, `GET /api/workspaces/{workspaceId}/activity` (`listActivity`, docs/api/activity.md), right `apps.read`, in the registry (so OpenAPI
  and tokens) and an MCP read tool `list_activity`. Answer: running (oldest first), waiting, then the last 20 that ended. A job of another process that runs
  is listed without steps. Visibility is the app's: runs of apps that no longer exist are dropped, and a token limited to some apps sees only those
  (work with no app, such as a CI poll, is workspace wide and hidden from such a token). Users have no per-app visibility in Kiln (a workspace member sees every app),
  so there is no finer filter. Ids, codes and times only: no payload.
- **Delivery to the web: a poll**, like the bell (a store in `lib/activity/`, behind the facade `lib/app-state/activity-facade.ts`). Every 3 s while a run
  runs or waits or the panel is open, every 20 s otherwise, only while the page is visible, at once on return to the tab and when a sync is started
  (the "sync" invalidation). The event stream (`GET /events/stream`) carries domain events, not progress; a progress event per step would be new load for
  little. SSE can replace the poll later behind the same store.
- **The button** (`components/activity/ActivityButton.svelte`) sits left of the alert bell and is built like it: same size, badge position, popover (`floating`),
  focus return, Escape, click outside. The badge is the number running (not red: running is not an alarm). The panel: running first, each with a `<progress>` (steps
  known: the share and "2 of 4 · Android vitals"; unknown: the native indeterminate bar and "In progress"), then waiting, then recent with the reason in
  words and "Try again" for a failed run of an app, only for kinds the sync plan already queues (`POST /apps/:id/sync-all?kinds=`, the retry the header Sync
  already has) and for a role that may sync. Empty state, 375 px width tested (the panel is `min(380px, 100vw - 16px)`).

## Honesty rules (tested)

1. A run that cannot count has no total and no percentage: the bar is indeterminate. A total of zero is unknown, not 100%.
2. Steps never pass the total; a step code or a total that is not valid is ignored.
3. The error shown is a sentence of ours for a code; an unknown code is "It failed", never the code or any server text.
4. Nothing from a payload or an error message reaches the answer.

## Consequences

- **Memory only.** A restart forgets finished runs and steps; `lastFinishedAt` is null until a run ends in this process. With `KILN_WORKER=off` the web
  process sees waiting and running jobs from the queue table (no steps, no finished list) and the worker process's own runs are not visible to it. Two
  server processes behind one URL each answer for their own memory. If that matters, the next step is one small table (`job_runs`, portable SQL) written
  by `track`; the record, the helper and the API do not change.
- A job that fails and retries shows a failed run and then a waiting job: that is what happened.
- A sync that records its failure and returns shows as failed with the module's code, although the queue row ends `done`.
- Not in the panel yet: the scheduler's own tasks (reminders, release watch, alert runner, clone sweep), deliveries, the products sync (browser route), the batch
  publish (it has its own progress on its claim), inline listing asset pulls, per-step reporting for the listing, ASO, Ads and EAS jobs. Each is a few lines
  with the helper.
- `syncActivity.begin` is gone; `syncActivity.list` is a view of the record, so the apps overview line and the Sync wait loop are unchanged.

UNVERIFIED: behaviour under a real worker split (`KILN_WORKER=off`) was tested against the queue table only; real store runs were not observed (fakes and the demo).
