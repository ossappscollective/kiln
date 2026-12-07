import type { ServerModule } from '../module.ts';
import type { FeedNet } from './read.ts';
import { customSourceRoutes } from './routes.ts';

export {
  customSourcesIntervalMs,
  queueCustomSourceSyncs,
} from './schedule.ts';
export { customLifecycleEvents, customLifecycleSeries } from './service.ts';
export { CUSTOM_SYNC_QUEUE, createCustomSyncHandler } from './sync.ts';

/**
 * Custom sources (docs/adr/0078-custom-sources.md, Lifecycle phase L6): outside events an app's Lifecycle shows next to the store vitals: a website followed
 * through git history, marks pushed in (a webhook, a person, a CSV file), an RSS or Atom feed. The sync is a job (`custom_sources.sync`, sync.ts) that reads only
 * the trailing window of a source; the routes make and change sources and marks; the Lifecycle read merges the stored marks as `custom` events (service.ts).
 */
export type CustomSourceDeps = { feedNet?: FeedNet | undefined };

export const customSourcesModule: ServerModule<CustomSourceDeps> = {
  id: 'custom-sources',
  mount(app, services, deps, shared) {
    app.route(
      '/api/workspaces',
      customSourceRoutes({
        db: services.db,
        now: services.now,
        repo: shared.repo,
        feedNet: deps?.feedNet,
      }),
    );
  },
};
