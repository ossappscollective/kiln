import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tools } from './mcp/tool-defs.ts';
import { tokenAllowedFor } from './operations/openapi.ts';
import { operations } from './operations/registry.ts';

/**
 * The audit of docs/adr/0071-mcp-full-read-coverage.md, as a tripwire: every read operation that an API token may call is either a tool
 * (tagged with `mcp` in the registry, or curated in mcp/tool-defs.ts) or listed here with the reason it is not. A module that adds read
 * operations (Lifecycle, ...) fails this test until each one is tagged or given a reason below, so a read can never be left out by accident.
 */
const NOT_EXPOSED: Record<string, string[]> = {
  'never exposed (ADR 0023): credentials, members, audit, settings': [
    'listCredentials',
    'listAudit',
    'listMembers',
    'getWorkspaceSettings',
  ],
  'a stream, not a request': ['streamEvents'],
  'configuration, switches and plumbing; what an assistant needs is in whoami and the status tools':
    [
      'getAppAppearances',
      'getSyncActivity',
      'getAppListingSettings',
      'getAppReleaseSettings',
      'getAsoConfig',
      'getAiConfig',
      'getReviewReplyConfig',
      'getLocalCloneConfig',
      'getStoreDraftConfig',
      'getStoreSubmitConfig',
      'getRolloutConfig',
      'getStorePublishConfig',
      'getStoreReleaseConfig',
      'getInternalSharingConfig',
      'getAppIcon',
      'getAppInsightsCount',
      'getAlertUnreadCount',
      'listAlertCatalog',
      'listAlertDeliveries',
      'getAsoCompetitorReviewSchedule',
      'getAppPlayBucket',
      'listIntegrationLinks',
      'getExpoLink',
      'getRevenueCatLink',
      'getAdsLink',
    ],
  'release engineering (repositories, CI, EAS, change sets), not ASO: the Lifecycle module brings commits, builds and releases':
    [
      'listRepositories',
      'getRepository',
      'getRepositoryListing',
      'listListingTargets',
      'listChangeSets',
      'getChangeSet',
      'listClones',
      'getRepositoryClone',
      'getChangeSetStaleness',
      'listWorkflows',
      'listWorkflowRuns',
      'getWorkflowRun',
      'listActiveWorkflowRuns',
      'listWorkflowRunJobs',
      'getWorkflowInputs',
      'getBuildChanges',
      'getBuildConventions',
      'listBuildConventionTags',
      'getEasConfig',
      'listEasWorkflowRuns',
      'getEasWorkflowRun',
      'getExpoUpdates',
      'getExpoUpdateInsights',
      'getEasStatus',
    ],
  'asks a third party, or needs a write right, to read': [
    'detectExpoProject',
    'detectRevenueCat',
    'planRevenueCatLinks',
    'listAdsAccounts',
    'searchAsoCompetitors',
    'getAsoCompetitorSearchImage',
    'previewAppleAnalyticsEnable',
  ],
  'a download link or an original file: tools return no link and capped pictures only': [
    'downloadBuildArtifact',
    'getInternalShareLink',
    'getStoreImageFile',
  ],
  'in-flight bookkeeping that reads the store behind a server switch; get_publishing_status and get_pending_changes cover it':
    ['getRolloutState', 'getStoreSubmitState', 'getStoreReleaseState'],
  'monetization and release plans: outside the ASO scope of the ADR (tag them when wanted)': [
    'listAppProducts',
    'getAppProduct',
    'listProductPricePoints',
    'getAppRevenueCatProducts',
    'listPlans',
    'getPlan',
    'getPlanRollout',
    'listChecklistTemplates',
  ],
  "Kiln's own advice, drafts and settings for AI: not evidence about the app (tag them when wanted)":
    [
      'listAiTasks',
      'listAppAiSuggestions',
      'getAiSuggestion',
      'getAppAiContext',
      'getAppAiReviewPrivacy',
      'listReviewAiTags',
      'listReviewReplyTemplates',
    ],
  'a detail or summary of something a tool already lists': [
    'getAsoKeywordEstimate',
    'getReleaseAssetProposalSummary',
    'getListingFixes',
    'getTestflightItem',
    'getTestflightScreenshots',
  ],
  'custom sources: list_custom_sources has the sources (a line’s count and latest point), the marks travel in get_app_lifecycle as `custom` events and the lines as its `customSeries`; the full mark and point lists and the git titles are for the screens':
    ['getCustomSource', 'listCustomMarks', 'listCustomPoints'],
};

const reviewed = new Map<string, string>(
  Object.entries(NOT_EXPOSED).flatMap(([why, ids]) => ids.map((id) => [id, why] as const)),
);
const exposed = new Set(tools.map((t) => t.op));
const tokenReads = operations.filter(
  (o) =>
    o.method === 'get' && o.risk === 'read' && typeof o.access === 'object' && tokenAllowedFor(o),
);

test('every read an API token may call is a tool or has a reason it is not (a new module must decide)', () => {
  const undecided = tokenReads.filter((o) => !exposed.has(o.id) && !reviewed.has(o.id));
  assert.deepEqual(
    undecided.map((o) => o.id),
    [],
    'Tag each of these operations with `mcp: { tool, description, ... }` in its operations file, or list it in NOT_EXPOSED with the reason (docs/adr/0071-mcp-full-read-coverage.md, checklist).',
  );
});

test('the list of reasons holds only operations that exist, are reads, and are not tools', () => {
  const byId = new Map(operations.map((o) => [o.id, o]));
  for (const [id, why] of reviewed) {
    const op = byId.get(id);
    assert.ok(op, `${id} (${why}) is not in the registry any more`);
    assert.ok(tokenReads.includes(op), `${id} is not a read an API token may call`);
    assert.ok(!exposed.has(id), `${id} is a tool now: remove it from NOT_EXPOSED`);
  }
});

test('what the web app shows an assistant can read: ASO, graphics, reviews and impact all have tools', () => {
  const names = new Set(tools.map((t) => t.name));
  for (const name of [
    // timeline and impact
    'get_app_timeline',
    'get_graphics_impact',
    'get_app_report',
    // ratings, health, insights
    'get_ratings',
    'get_app_health',
    'get_insight_cards',
    'get_download_countries',
    'get_listing_checks',
    // keywords, competitors
    'list_aso_keywords',
    'get_aso_keyword_history',
    'get_aso_fit',
    'get_aso_gaps',
    'get_aso_markets',
    'get_aso_rank_vs_downloads',
    'list_aso_keyword_estimates',
    'list_competitor_changes',
    'get_competitor_history',
    // graphics, screenshots and the pictures
    'get_store_graphics',
    'get_store_graphic_image',
    'get_repo_graphics',
    'get_repo_graphic_image',
    'get_graphics_diff',
    'get_competitor_graphic_image',
    'get_staged_graphic_image',
    // listing, experiments, releases, pending
    'get_listing',
    'get_listing_history',
    'get_listing_drift',
    'list_experiments',
    'get_app_status',
    'get_pending_cart',
    'get_pending_cart_item',
    'list_publish_runs',
    // reviews
    'list_reviews',
    'get_reviews_summary',
    'list_testflight_feedback',
    'get_testflight_crash_groups',
    // analytics
    'get_analytics_overview',
  ])
    assert.ok(names.has(name), `${name} is a tool`);
});
