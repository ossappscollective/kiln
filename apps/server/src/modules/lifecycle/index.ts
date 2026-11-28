import type { ServerModule } from '../module.ts';
import { lifecycleRoutes } from './routes.ts';

/**
 * Lifecycle (docs/adr/0070-lifecycle.md): the store vitals of an app (visits, installs, uninstalls, crashes, rating) on one time axis, with the
 * events of the timeline and what happened around each. Read from what is stored; the maths is the timeline's. No seams: nothing here reaches a
 * store or a provider, and nothing writes.
 */
export const lifecycleModule: ServerModule<undefined> = {
  id: 'lifecycle',
  mount(app, services) {
    app.route('/api/workspaces', lifecycleRoutes({ db: services.db, now: services.now }));
  },
};
