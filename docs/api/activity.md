# Activity API

What the server is doing in the background for a workspace. Design and reasons: [ADR 0070](../adr/0070-job-progress.md). In the operation registry
(`listActivity`), so it is in the OpenAPI document and a token can call it; the MCP tool is `list_activity`.

| Route                               | Right       | What it returns                                                                                 |
| ----------------------------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `GET /api/workspaces/{ws}/activity` | `apps.read` | `{ activities, running, queued }`: running (oldest first), waiting, then the last 20 that ended |

Read only: nothing is started. `Cache-Control: no-store`. A token limited to some apps sees only the runs of those apps; work with no app (`appId: null`,
a CI poll) is workspace wide and is left out for it.

## An activity

| Field                     | Meaning                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                      | Opaque. Stable while the run lasts, not across a restart.                                                                                                                                                                                                                                                                                                                                        |
| `kind`                    | A code: `app_sync`, `listing_read`, `review_sync`, `testflight_sync`, `analytics_sync`, `aso_refresh`, `competitor_reviews`, `ads_sync`, `eas_status`, `error_tracker_sync` (steps `projects`, `releases`, `series`, `issues`), `watch_evaluate` (steps `record`, `read`), `custom_sync` (steps `read`, `store`), `eas_poll`, `ci_poll`. New kinds can appear: treat an unknown one generically. |
| `appId`, `platform`       | The app (null for workspace work) and its platform.                                                                                                                                                                                                                                                                                                                                              |
| `source`                  | `scheduled` (the server's own timer) or `manual` (a person, a token, a sync plan).                                                                                                                                                                                                                                                                                                               |
| `state`                   | `queued`, `running`, `done` or `failed`.                                                                                                                                                                                                                                                                                                                                                         |
| `startedAt`               | Epoch ms; null while queued. `finishedAt` is set when it ended.                                                                                                                                                                                                                                                                                                                                  |
| `stepsDone`, `stepsTotal` | Null when the run cannot count its steps: show an indeterminate bar, never a percentage.                                                                                                                                                                                                                                                                                                         |
| `step`                    | The step that runs now, a code (`reviews`, `testflight`, `apple_sales`, `play_vitals`...). Never a sentence.                                                                                                                                                                                                                                                                                     |
| `errorCode`               | The module's fixed code on `failed` (`store_auth`, `rate_limited`, `analytics_role_required`...). Never the text of an error.                                                                                                                                                                                                                                                                    |
| `lastFinishedAt`          | When the run before this one of the same kind and app ended, as far as the process remembers (null after a restart).                                                                                                                                                                                                                                                                             |

## What it is made from

Runs in the memory of the server process (running, and the last ended: a day at most, 50 per workspace) and the queue table (`jobs`): a job that waits (due)
or that runs in another worker process is listed without steps. A restart forgets finished runs. A sync that recorded its failure and returned is `failed`
here although its queue row ends `done`.

UNVERIFIED: not observed against real store runs.
