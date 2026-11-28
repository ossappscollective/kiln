import { z } from 'zod';
import { type Draft, timestamp, W } from '../../operations/shared.ts';

/** The operations of the activity panel (docs/api/activity.md). The registry (operations/registry.ts) lists them. */

const activity = z.object({
  id: z
    .string()
    .describe('Opaque; stable while the run lasts, not across a restart of the server.'),
  kind: z
    .string()
    .describe(
      'What runs, as a code: `app_sync`, `listing_read`, `review_sync`, `testflight_sync`, `analytics_sync`, `aso_refresh`, `competitor_reviews`, `ads_sync`, `eas_status`, `error_tracker_sync`, `eas_poll`, `ci_poll`. New kinds can appear.',
    ),
  appId: z.string().nullable().describe('Null for work that belongs to the workspace (a CI poll).'),
  platform: z.enum(['ios', 'android', 'macos']).nullable(),
  source: z
    .enum(['scheduled', 'manual'])
    .describe(
      '`scheduled` is the server’s own timer; `manual` is a person, a token or a sync plan.',
    ),
  state: z.enum(['queued', 'running', 'done', 'failed']),
  startedAt: timestamp.nullable().describe('Null while it waits in the queue.'),
  finishedAt: timestamp.nullable(),
  stepsDone: z.number().int().nullable(),
  stepsTotal: z
    .number()
    .int()
    .nullable()
    .describe(
      'Null when the run does not know how many steps it has: show no percentage then, never a guess.',
    ),
  step: z
    .string()
    .nullable()
    .describe(
      'The step that runs now, as a code (`apple_sales`, `reviews`, `testflight`); never a sentence.',
    ),
  errorCode: z
    .string()
    .nullable()
    .describe(
      'A code from the module that ran it (`rate_limited`, `credential_not_found`...), never the text of an error.',
    ),
  lastFinishedAt: timestamp
    .nullable()
    .describe(
      'When the run before this one of the same kind and app ended, as far as this process remembers (null after a restart).',
    ),
});

export const activityOperations: Draft[] = [
  {
    id: 'listActivity',
    method: 'get',
    path: `${W}/activity`,
    tags: ['apps'],
    summary:
      'What the server is doing in the background: running, waiting, and the last runs that ended',
    description:
      'Syncs and polls of the workspace (store reads, reviews, analytics, ASO, EAS, CI) as one list: running first (oldest first, with steps when the run counts them), then waiting, then the last 20 that ended. Steps and finished runs are the memory of the server process: a restart forgets them, and a job that runs in another worker process is listed without steps. Read only; nothing is started. A token limited to some apps sees only those apps; work with no app (a CI poll) is workspace wide and is left out for such a token.',
    risk: 'read',
    access: { action: 'apps.read' },
    appScope: { kind: 'list' },
    responses: {
      '200': {
        description: 'The runs and the counts of the running and the waiting ones.',
        schema: z.object({
          activities: z.array(activity),
          running: z.number().int(),
          queued: z.number().int(),
        }),
      },
    },
  },
];
