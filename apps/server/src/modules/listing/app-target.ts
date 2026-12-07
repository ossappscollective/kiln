import type { Sql } from '@kiln/db';
import { getDetection } from '../../services/repositories.ts';
import { type ListingSelection, type ListingTarget, listListingTargets } from './targets.ts';

/**
 * Which folders of a repository hold the listing of ONE app. The one rule for every read of an app's listing (the pull, the compare, the
 * texts of a release's assets step): a saved target that names the app, else a detected `metadata/<app id>/<platform>` target whose app id is
 * the app's identifier (the case does not matter), else nothing, which leaves the repository's default folders. A repository with two apps
 * has two such folders and its default is one of them, so a read that skips this step reads the other app's texts.
 */
export type AppTarget = {
  /** What to hand to `readRepositoryListing`; undefined when the repository's default applies. */
  selection: ListingSelection | undefined;
  /** The saved targets that name the app. More than one is ambiguous: the first is read, a caller that writes should refuse. */
  saved: ListingTarget[];
};

export async function targetOfApp(
  sql: Sql,
  workspaceId: string,
  repositoryId: string,
  app: { id: string; identifier: string },
): Promise<AppTarget> {
  const saved = (await listListingTargets(sql, workspaceId, repositoryId)).filter(
    (t) => t.appId === app.id,
  );
  const first = saved[0];
  if (first) return { selection: { target: first.id }, saved };
  const detection = await getDetection(sql, workspaceId, repositoryId);
  const wanted = app.identifier.toLowerCase();
  const auto = detection?.listing?.targets.find(
    (t) => t.app !== undefined && t.app.toLowerCase() === wanted,
  );
  return { selection: auto ? { target: `auto:${auto.key}` } : undefined, saved };
}
