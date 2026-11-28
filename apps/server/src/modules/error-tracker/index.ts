import { createTestLimiter } from '../../services/credential-tests.ts';
import type { ServerModule } from '../module.ts';
import type { TrackerNet } from './net.ts';
import { errorTrackerRoutes } from './routes.ts';

export type { TrackerNet } from './net.ts';
export {
  createTrackerSyncHandler,
  queueTrackerSyncs,
  TRACKER_SYNC_QUEUE,
  trackerIntervalMs,
} from './sync.ts';

/**
 * The error tracker (docs/adr/0075-error-tracker.md, Lifecycle phase L3): one workspace credential (the address and a read token of Sentry, GlitchTip or Bugsink), a
 * project per app, a daily sync of the crash numbers, the releases and the issues, and the reads of them. The one seam is the network (`net`): tests replace it and the
 * server's switch KILN_TRACKER_ALLOW_PRIVATE_URLS lets it reach a private address. Nothing here writes to a tracker, a store or git.
 */
export type ErrorTrackerDeps = { net?: TrackerNet | undefined };

export const errorTrackerModule: ServerModule<ErrorTrackerDeps> = {
  id: 'error-tracker',
  mount(app, services, deps) {
    app.route(
      '/api/workspaces',
      errorTrackerRoutes({
        db: services.db,
        masterKey: services.masterKey,
        now: services.now,
        net: deps?.net,
        limiter: createTestLimiter({ limit: 20, now: services.now }),
      }),
    );
  },
};
