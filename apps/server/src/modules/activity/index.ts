import type { ServerModule } from '../module.ts';
import { activityRoutes } from './routes.ts';

/**
 * What the server is doing in the background for a workspace: the runs in progress with their steps, what waits in the queue, and the last that
 * ended (docs/adr/0070-job-progress.md, docs/api/activity.md). Reads the job progress record (`services/job-progress.ts`) and the queue table;
 * it starts and changes nothing.
 */
export const activityModule: ServerModule<undefined> = {
  id: 'activity',
  mount(app, services) {
    app.route('/api/workspaces', activityRoutes({ db: services.db, now: services.now }));
  },
};
