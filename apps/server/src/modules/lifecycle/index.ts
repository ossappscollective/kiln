import type { TrackerNet } from '../error-tracker/net.ts';
import type { ServerModule } from '../module.ts';
import { lifecycleRoutes } from './routes.ts';

/**
 * Lifecycle (docs/adr/0072-lifecycle.md): the store vitals of an app (visits, installs, uninstalls, crashes, rating) on one time axis, with the
 * events of the timeline and what happened around each. Read from what is stored; the maths is the timeline's. The suspects read (docs/adr/0076-suspects.md)
 * also asks the error tracker for the latest event of a few issues and the repository for the files a release changed, on demand; its seams are the tracker's
 * network and the repository context. Nothing here writes.
 */
export type LifecycleDeps = { trackerNet?: TrackerNet | undefined };

export const lifecycleModule: ServerModule<LifecycleDeps> = {
  id: 'lifecycle',
  mount(app, services, deps, shared) {
    app.route(
      '/api/workspaces',
      lifecycleRoutes({
        db: services.db,
        now: services.now,
        masterKey: services.masterKey,
        repo: shared.repo,
        net: deps?.trackerNet,
      }),
    );
  },
};
