import { activityOperations } from '../modules/activity/operations.ts';
import { adsOperations } from '../modules/ads/operations.ts';
import { aiOperations } from '../modules/ai/operations.ts';
import { alertOperations } from '../modules/alerts/operations.ts';
import { analyticsOperations } from '../modules/analytics/operations.ts';
import { estimateOperations } from '../modules/aso/estimates-operations.ts';
import { asoOperations } from '../modules/aso/operations.ts';
import { searchTermsOperations } from '../modules/aso/search-terms-operations.ts';
import { buildsOperations } from '../modules/builds/operations.ts';
import { chatOperations } from '../modules/chat/operations.ts';
import { ciOperations } from '../modules/ci/operations.ts';
import { customSourceOperations } from '../modules/custom-sources/operations.ts';
import { easOperations } from '../modules/eas/operations.ts';
import { errorTrackerOperations } from '../modules/error-tracker/operations.ts';
import { experimentsOperations } from '../modules/experiments/operations.ts';
import { insightsOperations } from '../modules/insights/operations.ts';
import { lifecycleOperations } from '../modules/lifecycle/operations.ts';
import { listingOperations } from '../modules/listing/operations.ts';
import { monetizationOperations } from '../modules/monetization/operations.ts';
import { planningOperations } from '../modules/planning/operations.ts';
import { publishOperations } from '../modules/publish/operations.ts';
import { ratingsOperations } from '../modules/ratings/operations.ts';
import { releaseLinksOperations } from '../modules/release-links/operations.ts';
import { revenueCatOperations } from '../modules/revenuecat/operations.ts';
import { reviewsOperations } from '../modules/reviews/operations.ts';
import { testflightOperations } from '../modules/testflight/operations.ts';
import { timelineOperations } from '../modules/timeline/operations.ts';
import { watchOperations } from '../modules/watches/operations.ts';
import { mcpOperations } from './mcp.ts';
import { meOperations } from './me.ts';
import type { Operation } from './openapi.ts';
import { releasesOperations } from './releases.ts';
import { repositoriesOperations } from './repositories.ts';
import type { Draft } from './shared.ts';
import { stepUpOperations } from './step-up.ts';
import { twoFactorOperations } from './two-factor.ts';
import { workspaceOperations } from './workspace.ts';

/**
 * The registry: every operation of the API that is documented, with the permission it needs and
 * the risk it carries. It feeds `GET /api/openapi.json` and decides which routes an API token may
 * call (bearer.ts): a route that is not listed here is reachable with a session cookie only.
 *
 * Request bodies for the routes that existed before this file mirror the schemas in their route
 * files (they are not exported). Where a route's body or answer is large or still moving, the
 * operation says `partial` and describes only what is stable. Each feature keeps its operations next to its routes
 * (`modules/<id>/operations.ts`); the rest are in `services/operations/`. The tests check that every listed
 * operation exists in the app and that the permission listed here is the one the route enforces.
 */

const drafts: Draft[] = [
  ...workspaceOperations,
  ...repositoriesOperations,
  ...ciOperations,
  ...planningOperations,
  ...reviewsOperations,
  ...asoOperations,
  ...searchTermsOperations,
  ...estimateOperations,
  ...listingOperations,
  ...easOperations,
  ...monetizationOperations,
  ...experimentsOperations,
  ...timelineOperations,
  ...lifecycleOperations,
  ...watchOperations,
  ...customSourceOperations,
  ...releaseLinksOperations,
  ...errorTrackerOperations,
  ...testflightOperations,
  ...insightsOperations,
  ...ratingsOperations,
  ...revenueCatOperations,
  ...adsOperations,
  ...publishOperations,
  ...releasesOperations,
  ...buildsOperations,
  ...aiOperations,
  ...analyticsOperations,
  ...alertOperations,
  ...activityOperations,
  ...chatOperations,
  ...stepUpOperations,
  ...twoFactorOperations,
  ...mcpOperations,
  ...meOperations,
];

export const operations: readonly Operation[] = drafts.map((d) => ({ ...d, tags: d.tags ?? [] }));
