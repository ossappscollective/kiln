import type { ServerModule } from '../module.ts';
import { releaseLinksRoutes } from './routes.ts';

/**
 * Release identity and git (docs/adr/0073-release-identity.md): which store version, build, git tag and commit are one release, proposed by naming
 * rules and confirmed by a person, and the commits of a release read from the local clone (GitHub as the fall back) when asked. The one seam is the
 * repository context (clone reads, connector factory); nothing here writes to a store or to git, and no commit text is stored.
 */
export const releaseLinksModule: ServerModule<undefined> = {
  id: 'release-links',
  mount(app, services, _deps, shared) {
    app.route(
      '/api/workspaces',
      releaseLinksRoutes({ db: services.db, now: services.now, repo: shared.repo }),
    );
  },
};
