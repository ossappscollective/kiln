import type { ServerModule } from '../module.ts';
import { watchRoutes } from './routes.ts';

export { createWatchHandler, queueWatchPasses, WATCH_QUEUE, watchIntervalMs } from './schedule.ts';

/**
 * Watches (docs/adr/0077-watches.md, Lifecycle phase L5): a stored follow-up of every change that reaches a store, read a week, two and four weeks later with
 * the maths of the timeline's impact. Reads stored data only; writes its own tables, events for the alerts and, when a person asks for a revert, drafts in the
 * pending cart. The pass is a job (`watches.evaluate`, schedule.ts); the routes read it and dismiss a watch.
 */
export const watchesModule: ServerModule<undefined> = {
  id: 'watches',
  mount(app, services, _deps, shared) {
    app.route(
      '/api/workspaces',
      watchRoutes({ db: services.db, now: services.now, repo: shared.repo }),
    );
  },
};
