import {
  bigint,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/**
 * Portable on purpose, so the same model runs on Postgres and SQLite:
 * ids are application-generated text, times are epoch milliseconds, JSON is text.
 * Keep this file and schema.sqlite.ts in step; see docs/spikes/dual-dialect.md.
 */

const epochMs = (name: string) => bigint(name, { mode: 'number' });

export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: epochMs('created_at').notNull(),
});

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  createdAt: epochMs('created_at').notNull(),
  passwordHash: text('password_hash'),
  locale: text('locale'),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

export const credentials = pgTable('credentials', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  /** app_store_connect, google_play, github_app or llm. */
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  /** Output of @kiln/vault encryptSecret. Never plain text. */
  ciphertext: text('ciphertext').notNull(),
  createdAt: epochMs('created_at').notNull(),
  rotatedAt: epochMs('rotated_at'),
  /** The last "test connection": when, whether it passed (0 or 1), and a sentence for people. */
  lastTestAt: epochMs('last_test_at'),
  lastTestOk: integer('last_test_ok'),
  lastTestMessage: text('last_test_message'),
});

export const auditEvents = pgTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** user, token, assistant or system. */
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    detail: text('detail'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [index('audit_events_workspace_idx').on(t.workspaceId, t.createdAt)],
);

export const jobs = pgTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    queue: text('queue').notNull(),
    payload: text('payload').notNull(),
    /** queued, running, done or failed. */
    status: text('status').notNull(),
    runAt: epochMs('run_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lockedAt: epochMs('locked_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [index('jobs_ready_idx').on(t.status, t.runAt)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const invitations = pgTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    acceptedAt: epochMs('accepted_at'),
    acceptedBy: text('accepted_by').references(() => users.id),
    revokedAt: epochMs('revoked_at'),
  },
  (t) => [index('invitations_workspace_idx').on(t.workspaceId)],
);

export const repositories = pgTable(
  'repositories',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: a credential can be deleted while a repository still names it. NULL for a local-only repository. */
    credentialId: text('credential_id'),
    /** NULL for a local-only repository (a folder on this machine, no GitHub). */
    owner: text('owner'),
    repo: text('repo'),
    defaultBranch: text('default_branch').notNull(),
    projectKind: text('project_kind'),
    detectedAt: epochMs('detected_at'),
    /** The last ProjectDetection as JSON. */
    detectionJson: text('detection_json'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [uniqueIndex('repositories_workspace_repo_idx').on(t.workspaceId, t.owner, t.repo)],
);

export const changeSets = pgTable(
  'change_sets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    repositoryId: text('repository_id')
      .notNull()
      .references(() => repositories.id),
    summary: text('summary').notNull(),
    /** draft, approved, applying, applied, discarded or failed. */
    status: text('status').notNull(),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    /** The file changes as JSON: path, before, after. */
    filesJson: text('files_json').notNull(),
    branch: text('branch'),
    prUrl: text('pr_url'),
    prNumber: integer('pr_number'),
    commitSha: text('commit_sha'),
    error: text('error'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    approvedBy: text('approved_by'),
    approvedAt: epochMs('approved_at'),
    appliedAt: epochMs('applied_at'),
    /** What a local commit did (commit, push, pull request) as JSON; null for the GitHub API apply. */
    outcomeJson: text('outcome_json'),
    /** Set while a push or pull request of a local commit is being made. */
    publishClaimAt: epochMs('publish_claim_at'),
    /** What the change set was made from (the store pull's request) as JSON, so it can be recomputed; null otherwise. */
    originJson: text('origin_json'),
  },
  (t) => [
    index('change_sets_workspace_idx').on(t.workspaceId, t.createdAt),
    index('change_sets_repository_idx').on(t.repositoryId),
  ],
);

export const apps = pgTable(
  'apps',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    /** ios or android. */
    platform: text('platform').notNull(),
    /** The bundle id (iOS) or package name (Android). */
    identifier: text('identifier').notNull(),
    /** The store's own id (Apple's numeric app id), filled by the first sync. */
    storeAppId: text('store_app_id'),
    /** No foreign key: a credential can be deleted while an app still names it. */
    credentialId: text('credential_id').notNull(),
    /** No foreign key: a repository can be disconnected while an app still names it. */
    repositoryId: text('repository_id'),
    lastSyncedAt: epochMs('last_synced_at'),
    lastSyncAttemptAt: epochMs('last_sync_attempt_at'),
    lastSyncError: text('last_sync_error'),
    /** The stable code of the note and its parameters as JSON, for translation (migration 50). Null for notes written before it. */
    lastSyncErrorCode: text('last_sync_error_code'),
    lastSyncErrorParams: text('last_sync_error_params'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [uniqueIndex('apps_workspace_identifier_idx').on(t.workspaceId, t.platform, t.identifier)],
);

export const appReleases = pgTable(
  'app_releases',
  {
    id: text('id').primaryKey(),
    appId: text('app_id')
      .notNull()
      .references(() => apps.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    platform: text('platform').notNull(),
    version: text('version').notNull(),
    /** The Play track; empty on iOS. */
    track: text('track').notNull().default(''),
    build: text('build'),
    /** The normalized lifecycle state, or null when the store's state is not mapped. */
    status: text('status'),
    /** The store's own state name, verbatim. */
    rawState: text('raw_state').notNull(),
    /** Version codes and rollout fraction as JSON. */
    detailsJson: text('details_json'),
    storeUpdatedAt: epochMs('store_updated_at'),
    /** When the sync first saw the version (or track release) in its current state, state name or build (migration 28). */
    statusSince: epochMs('status_since'),
    /** A real release date the store API gave (migration 76); null when it gave none. */
    releasedAt: epochMs('released_at'),
    syncedAt: epochMs('synced_at').notNull(),
  },
  (t) => [
    uniqueIndex('app_releases_app_version_idx').on(t.appId, t.platform, t.version, t.track),
    index('app_releases_workspace_idx').on(t.workspaceId),
  ],
);

export const repositoryListingTargets = pgTable(
  'repository_listing_targets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    repositoryId: text('repository_id')
      .notNull()
      .references(() => repositories.id),
    name: text('name').notNull(),
    /** The app id of a monorepo app (informational). */
    appId: text('app_id'),
    /** A repository relative folder, or null when the target has none for this store. */
    appStoreRoot: text('app_store_root'),
    googlePlayRoot: text('google_play_root'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [uniqueIndex('repository_listing_targets_name_idx').on(t.repositoryId, t.name)],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    createdBy: text('created_by').notNull(),
    name: text('name').notNull(),
    /** SHA-256 of the token. The token itself is never stored. */
    tokenHash: text('token_hash').notNull(),
    prefix: text('prefix').notNull(),
    /** The role ceiling: admin, member or viewer. Never owner. */
    role: text('role').notNull(),
    /** JSON array of app ids, or null for all apps. */
    appIds: text('app_ids'),
    /** JSON array of actions, or null for everything the role ceiling allows. */
    actions: text('actions'),
    expiresAt: epochMs('expires_at'),
    lastUsedAt: epochMs('last_used_at'),
    revokedAt: epochMs('revoked_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('api_tokens_hash_idx').on(t.tokenHash),
    index('api_tokens_workspace_idx').on(t.workspaceId),
  ],
);

export const events = pgTable(
  'events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    type: text('type').notNull(),
    appId: text('app_id'),
    repositoryId: text('repository_id'),
    releaseId: text('release_id'),
    /** JSON. Never holds a secret. */
    payload: text('payload').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [index('events_workspace_idx').on(t.workspaceId, t.id)],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    url: text('url').notNull(),
    description: text('description'),
    /** The signing secret, encrypted with the vault. */
    ciphertext: text('ciphertext').notNull(),
    /** JSON array of event types, or ["*"]. */
    eventTypes: text('event_types').notNull(),
    enabled: integer('enabled').notNull().default(1),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('webhook_endpoints_workspace_idx').on(t.workspaceId)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id),
    eventId: epochMs('event_id'),
    eventType: text('event_type').notNull(),
    /** The exact JSON that is signed and sent. Never holds a secret. */
    body: text('body').notNull(),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    responseCode: integer('response_code'),
    responseBody: text('response_body'),
    error: text('error'),
    redeliveryOf: text('redelivery_of'),
    createdAt: epochMs('created_at').notNull(),
    deliveredAt: epochMs('delivered_at'),
  },
  (t) => [index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt)],
);

export const listingSnapshots = pgTable(
  'listing_snapshots',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: deleting an app removes its rows in code. */
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    locale: text('locale').notNull(),
    field: text('field').notNull(),
    /** `live` or `editable` for the store; `default` for repo and change_set. */
    channel: text('channel').notNull().default('live'),
    /** Null when the field is absent. */
    value: text('value'),
    valueHash: text('value_hash').notNull(),
    /** `store`, `repo` or `change_set`. */
    source: text('source').notNull(),
    /** A store version, a commit sha or a change set id. */
    sourceRef: text('source_ref'),
    observedAt: epochMs('observed_at').notNull(),
    actorType: text('actor_type'),
    actorId: text('actor_id'),
  },
  (t) => [
    index('listing_snapshots_field_idx').on(t.appId, t.locale, t.field, t.observedAt),
    index('listing_snapshots_ref_idx').on(t.appId, t.source, t.sourceRef),
    index('listing_snapshots_workspace_idx').on(t.workspaceId),
  ],
);

export const appListingStatus = pgTable('app_listing_status', {
  appId: text('app_id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  listingReadAt: epochMs('listing_read_at'),
  listingError: text('listing_error'),
  /** When the last listing read was tried (any path, success or not). */
  listingAttemptAt: epochMs('listing_attempt_at'),
  /** Failed reads in a row; 0 after a success. */
  listingFailures: integer('listing_failures').notNull().default(0),
  /** The connector's warnings of the last successful read, a JSON array of sentences. */
  listingWarnings: text('listing_warnings'),
  repoReadAt: epochMs('repo_read_at'),
  repoRef: text('repo_ref'),
  repoError: text('repo_error'),
});

export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: a repository can be disconnected while rows remain; the services purge them. */
    repositoryId: text('repository_id').notNull(),
    /** The app the run was dispatched for, when it was started from this tool for one. */
    appId: text('app_id'),
    /** GitHub's run id, or `pending-<uuid>` for a dispatch whose run is not known yet. */
    runId: text('run_id').notNull(),
    workflow: text('workflow').notNull(),
    workflowPath: text('workflow_path'),
    /** The run title (`run-name`, or GitHub's default). */
    title: text('title'),
    /** GitHub's own status and conclusion, verbatim; `pending` for a placeholder. */
    status: text('status').notNull(),
    /** Migration 46: `github` or `eas-workflows` (packages/core/src/ci-providers.ts). */
    provider: text('provider').notNull().default('github'),
    conclusion: text('conclusion'),
    headSha: text('head_sha'),
    commitMessage: text('commit_message'),
    branch: text('branch'),
    event: text('event'),
    runNumber: integer('run_number'),
    url: text('url'),
    /** The inputs this tool dispatched with, as JSON. */
    inputsJson: text('inputs_json'),
    dispatchedBy: text('dispatched_by'),
    startedAt: epochMs('started_at').notNull(),
    runUpdatedAt: epochMs('run_updated_at').notNull(),
    syncedAt: epochMs('synced_at').notNull(),
  },
  (t) => [
    uniqueIndex('workflow_runs_repository_run_idx').on(t.repositoryId, t.runId),
    index('workflow_runs_repository_started_idx').on(t.repositoryId, t.startedAt),
    index('workflow_runs_workspace_idx').on(t.workspaceId),
  ],
);

export const buildLinks = pgTable(
  'build_links',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: deleting an app must stay possible; the services purge orphans. */
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    buildNumber: text('build_number').notNull(),
    repositoryId: text('repository_id').notNull(),
    runId: text('run_id').notNull(),
    headSha: text('head_sha').notNull(),
    runUrl: text('run_url'),
    workflow: text('workflow'),
    /** `manual`, or the id of the matcher that found the link. */
    source: text('source').notNull(),
    reason: text('reason'),
    linkedBy: text('linked_by'),
    /** Why a tag-based link was made, as JSON (tag, pattern, commit, reason, confidence). */
    evidenceJson: text('evidence_json'),
    linkedAt: epochMs('linked_at').notNull(),
  },
  (t) => [
    uniqueIndex('build_links_app_build_idx').on(t.appId, t.platform, t.buildNumber),
    index('build_links_workspace_idx').on(t.workspaceId),
  ],
);

export const buildConventions = pgTable(
  'build_conventions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: a repository can be disconnected while rows remain; the services purge them. */
    repositoryId: text('repository_id').notNull(),
    /** An app's own convention, or '' for the whole repository. */
    appId: text('app_id').notNull(),
    /** JSON array of tag patterns; empty means the built-in defaults. */
    tagPatternsJson: text('tag_patterns_json').notNull(),
    /** JSON array of release-name patterns; empty means the built-in defaults. */
    releasePatternsJson: text('release_patterns_json').notNull(),
    /** The literal that fills {prefix} in a pattern. */
    tagPrefix: text('tag_prefix').notNull(),
    /** The release workflow (file name or name) for matching a tag to a run by time. */
    workflow: text('workflow'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('build_conventions_scope_idx').on(t.repositoryId, t.appId),
    index('build_conventions_workspace_idx').on(t.workspaceId),
  ],
);

export const buildScans = pgTable(
  'build_scans',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key, like workflow_runs. One row per repository. */
    repositoryId: text('repository_id').notNull(),
    scannedAt: epochMs('scanned_at').notNull(),
    /** 0 or 1: did the last read of tags and releases work. */
    ok: integer('ok').notNull(),
    error: text('error'),
    /** What the scan saw and why builds did not match, as JSON. */
    summaryJson: text('summary_json').notNull(),
  },
  (t) => [
    uniqueIndex('build_scans_repository_idx').on(t.repositoryId),
    index('build_scans_workspace_idx').on(t.workspaceId),
  ],
);

export const releasePlans = pgTable(
  'release_plans',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: deleting an app must stay possible; plans of a deleted app are not shown. */
    appId: text('app_id').notNull(),
    version: text('version').notNull(),
    /** ios, android, or null for a plan that covers both. */
    platform: text('platform'),
    /** A calendar day, YYYY-MM-DD, compared in UTC. */
    targetDate: text('target_date'),
    /** 0 or 1. */
    blocked: integer('blocked').notNull().default(0),
    blockedReason: text('blocked_reason'),
    notes: text('notes').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    /** Null: no rollout plan. steps (our own percentages) or apple_phased (Apple's fixed schedule, informational). */
    rolloutKind: text('rollout_kind'),
    /** The built-in rollout template the plan started from, if any. */
    rolloutTemplate: text('rollout_template'),
    /** Epoch milliseconds of the expected day 1 of an Apple phased release. */
    rolloutStartAt: epochMs('rollout_start_at'),
  },
  (t) => [
    uniqueIndex('release_plans_app_version_idx').on(t.appId, t.version),
    index('release_plans_workspace_idx').on(t.workspaceId),
  ],
);

export const checklistItems = pgTable(
  'checklist_items',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    planId: text('plan_id')
      .notNull()
      .references(() => releasePlans.id),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    /** 0 or 1. */
    required: integer('required').notNull().default(0),
    /** 0 or 1. */
    done: integer('done').notNull().default(0),
    /** The user who ticked it. No foreign key, so a later kind of actor can be stored. */
    doneBy: text('done_by'),
    doneAt: epochMs('done_at'),
  },
  (t) => [
    index('checklist_items_plan_idx').on(t.planId, t.position),
    index('checklist_items_workspace_idx').on(t.workspaceId),
  ],
);

export const releaseNotes = pgTable(
  'release_notes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    planId: text('plan_id')
      .notNull()
      .references(() => releasePlans.id),
    locale: text('locale').notNull(),
    /** May be empty: an expected locale that is not written yet. */
    text: text('text').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('release_notes_plan_locale_idx').on(t.planId, t.locale),
    index('release_notes_workspace_idx').on(t.workspaceId),
  ],
);

export const checklistTemplates = pgTable(
  'checklist_templates',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    /** A JSON array of { text, required }. */
    itemsJson: text('items_json').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [uniqueIndex('checklist_templates_name_idx').on(t.workspaceId, t.name)],
);

/**
 * Where a repository's local clone is (docs/adr/0005-local-clone-reads.md). One row per
 * repository: the optional local copy reads come from for a GitHub repository, or the repository
 * itself when it has no GitHub connection (then credentialId, owner and repo are NULL).
 */
export const repositoryLocalCheckouts = pgTable(
  'repository_local_checkouts',
  {
    repositoryId: text('repository_id')
      .primaryKey()
      .references(() => repositories.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** The real path (symbolic links resolved) when it was attached, inside an allowed root. */
    path: text('path').notNull(),
    /** The branch whose tip is read. */
    branch: text('branch').notNull(),
    /** What a local-only repository is called: the folder's name unless a person chose one. */
    name: text('name').notNull(),
    /** The commit the last read used, for the UI. */
    lastCommit: text('last_commit'),
    lastReadAt: epochMs('last_read_at'),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [uniqueIndex('repository_local_checkouts_path_idx').on(t.workspaceId, t.path)],
);

export const planRolloutSteps = pgTable(
  'plan_rollout_steps',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    planId: text('plan_id')
      .notNull()
      .references(() => releasePlans.id),
    position: integer('position').notNull(),
    /** A whole number, 1 to 100. */
    percent: integer('percent').notNull(),
    plannedAt: epochMs('planned_at'),
    note: text('note'),
    /** planned, done or skipped. */
    status: text('status').notNull().default('planned'),
    doneAt: epochMs('done_at'),
    doneBy: text('done_by'),
    /** manual, or store when a person confirmed the step against the share a sync saw. */
    doneSource: text('done_source'),
  },
  (t) => [
    index('plan_rollout_steps_plan_idx').on(t.planId, t.position),
    index('plan_rollout_steps_due_idx').on(t.status, t.plannedAt),
  ],
);

export const planReminders = pgTable(
  'plan_reminders',
  {
    planId: text('plan_id')
      .notNull()
      .references(() => releasePlans.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** target_date for the plan's deadline, or a rollout step id. */
    itemId: text('item_id').notNull(),
    /** due_soon, overdue or rollout_step_due. */
    kind: text('kind').notNull(),
    /** The due date (YYYY-MM-DD) or the planned time of the step: a new date is a new key. */
    dueKey: text('due_key').notNull(),
    sentAt: epochMs('sent_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.itemId, t.kind, t.dueKey] }),
    index('plan_reminders_workspace_idx').on(t.workspaceId),
  ],
);

/** Customer reviews read from a store (read only). See migration 19 for what each column means. */
export const appReviews = pgTable(
  'app_reviews',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: deleting an app removes its rows in code. */
    appId: text('app_id').notNull(),
    /** appstoreconnect or googleplay. */
    store: text('store').notNull(),
    storeReviewId: text('store_review_id').notNull(),
    rating: integer('rating').notNull(),
    title: text('title'),
    body: text('body').notNull(),
    authorName: text('author_name'),
    territory: text('territory'),
    language: text('language'),
    appVersion: text('app_version'),
    buildNumber: text('build_number'),
    device: text('device'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    firstSeenAt: epochMs('first_seen_at').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
    /** JSON { body, at?, state? } or null. */
    developerResponse: text('developer_response'),
    /** Our own triage state: new, triaged, replied_in_console or ignored. Never sent to a store. */
    status: text('status').notNull().default('new'),
    assigneeUserId: text('assignee_user_id'),
    internalNote: text('internal_note'),
    statusChangedAt: epochMs('status_changed_at'),
    statusChangedBy: text('status_changed_by'),
    lowRatingNotifiedAt: epochMs('low_rating_notified_at'),
  },
  (t) => [
    uniqueIndex('app_reviews_store_id_idx').on(t.appId, t.storeReviewId),
    index('app_reviews_app_created_idx').on(t.appId, t.createdAt),
    index('app_reviews_app_rating_idx').on(t.appId, t.rating),
    index('app_reviews_app_status_idx').on(t.appId, t.status),
    index('app_reviews_workspace_idx').on(t.workspaceId),
    index('app_reviews_ws_created_idx').on(t.workspaceId, t.createdAt, t.id),
    index('app_reviews_ws_updated_idx').on(t.workspaceId, t.updatedAt, t.id),
    index('app_reviews_ws_rating_idx').on(t.workspaceId, t.rating, t.createdAt, t.id),
  ],
);

export const reviewSyncState = pgTable(
  'review_sync_state',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** Where an unfinished read continues (App Store). */
    cursor: text('cursor'),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSuccessAt: epochMs('last_success_at'),
    lastError: text('last_error'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    backoffUntil: epochMs('backoff_until'),
    failureNotifiedAt: epochMs('failure_notified_at'),
    lastGapAt: epochMs('last_gap_at'),
    /** JSON of the last result: counts and warnings. */
    lastResult: text('last_result'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store] }),
    index('review_sync_state_workspace_idx').on(t.workspaceId),
  ],
);

/** The store-wide rating per territory, a row only when a value changed. Averages are thousandths. */
export const appRatingSummaries = pgTable(
  'app_rating_summaries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    territory: text('territory').notNull(),
    averageMilli: integer('average_milli'),
    ratingCount: integer('rating_count'),
    currentAverageMilli: integer('current_average_milli'),
    currentCount: integer('current_count'),
    observedAt: epochMs('observed_at').notNull(),
  },
  (t) => [
    index('app_rating_summaries_app_idx').on(t.appId, t.store, t.territory, t.observedAt),
    index('app_rating_summaries_workspace_idx').on(t.workspaceId),
  ],
);

/** The resolved icon of an app (services/app-icons.ts): the image as base64 text, or only the state of a failed look. */
export const appIcons = pgTable(
  'app_icons',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** repository, app_store or google_play. */
    source: text('source'),
    /** The git blob id of the file, or the host of the image URL. */
    sourceId: text('source_id'),
    mediaType: text('media_type'),
    /** The image bytes in base64 (at most 256 KB of image). */
    data: text('data'),
    size: integer('size'),
    width: integer('width'),
    height: integer('height'),
    etag: text('etag'),
    fetchedAt: epochMs('fetched_at'),
    checkedAt: epochMs('checked_at').notNull(),
    failures: integer('failures').notNull().default(0),
    backoffUntil: epochMs('backoff_until'),
    lastError: text('last_error'),
  },
  (t) => [index('app_icons_workspace_idx').on(t.workspaceId)],
);

/** One row per workspace and setting key; the known keys and their defaults live in code. Never a secret. */
export const workspaceSettings = pgTable(
  'workspace_settings',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    key: text('key').notNull(),
    /** JSON of the value. */
    valueJson: text('value_json').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    updatedBy: text('updated_by'),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.key] })],
);

/** A translation of one field of a review, reused until the review text (its hash) changes. */
export const reviewTranslations = pgTable(
  'review_translations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    reviewId: text('review_id').notNull(),
    /** title or body. */
    field: text('field').notNull(),
    targetLang: text('target_lang').notNull(),
    provider: text('provider').notNull(),
    /** SHA-256 of the source text. */
    sourceHash: text('source_hash').notNull(),
    translatedText: text('translated_text').notNull(),
    detectedSource: text('detected_source'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('review_translations_key_idx').on(
      t.reviewId,
      t.field,
      t.targetLang,
      t.provider,
      t.sourceHash,
    ),
    index('review_translations_app_idx').on(t.appId),
    index('review_translations_workspace_idx').on(t.workspaceId),
  ],
);

/** Characters sent to a translation provider per workspace and UTC day (YYYY-MM-DD). */
export const translationUsage = pgTable(
  'translation_usage',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    day: text('day').notNull(),
    chars: integer('chars').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.day] })],
);

/**
 * The reply being prepared for a review, and once sent the record of the last reply this server
 * published: one row per review (see migration 21). The text is plain text and never goes to the
 * audit log, an event or a log line.
 */
export const reviewReplyDrafts = pgTable(
  'review_reply_drafts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    reviewId: text('review_id')
      .notNull()
      .references(() => appReviews.id, { onDelete: 'cascade' }),
    store: text('store').notNull(),
    text: text('text').notNull(),
    /** SHA-256 hex of the text: what a person confirms before it is sent. */
    textHash: text('text_hash').notNull(),
    /** draft, sending, sent, failed or unknown. */
    status: text('status').notNull().default('draft'),
    errorCode: text('error_code'),
    /** JSON about how an unknown outcome was settled. Never the text. */
    evidence: text('evidence'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    sentAt: epochMs('sent_at'),
    sentBy: text('sent_by'),
    /** When the send in flight started; the claim expires after a TTL. */
    claimAt: epochMs('claim_at'),
    storeResponseId: text('store_response_id'),
  },
  (t) => [
    uniqueIndex('review_reply_drafts_review_idx').on(t.reviewId),
    index('review_reply_drafts_workspace_idx').on(t.workspaceId, t.status),
    index('review_reply_drafts_app_idx').on(t.appId),
  ],
);

/** Workspace-wide reply templates with {author} and {app} placeholders. */
export const reviewReplyTemplates = pgTable(
  'review_reply_templates',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    body: text('body').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('review_reply_templates_workspace_idx').on(t.workspaceId)],
);

/**
 * The claim a gated store rollout write holds while it runs, one row per app and platform (see
 * migration 22 and docs/adr/0008-store-rollout-writes.md). Deleted when the write settles.
 */
export const storeRolloutClaims = pgTable(
  'store_rollout_claims',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    action: text('action').notNull(),
    /** writing (in flight, expires after a TTL) or unknown (outcome not told; a re-read clears it). */
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_rollout_claims_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * Listing texts and graphics collected per app to be written into a store as a draft (see migration
 * 23 and docs/adr/0009-staged-store-drafts.md). A row is one text, or one file of a set of graphics.
 */
export const stagedChanges = pgTable(
  'staged_changes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    /** listing_text or asset. */
    kind: text('kind').notNull(),
    locale: text('locale').notNull(),
    /** The listing field, or the slot of a set of graphics (`screenshot:iphone_6_5`, `icon`). */
    target: text('target').notNull(),
    ordinal: integer('ordinal').notNull().default(0),
    /** repo, local or store. */
    source: text('source').notNull(),
    valueText: text('value_text'),
    /** SHA-256 of the normalized text, or the git blob id of the file. */
    valueHash: text('value_hash').notNull(),
    assetPath: text('asset_path'),
    assetCommit: text('asset_commit'),
    assetBytes: integer('asset_bytes'),
    assetWidth: integer('asset_width'),
    assetHeight: integer('asset_height'),
    assetFormat: text('asset_format'),
    assetAlpha: integer('asset_alpha'),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    pushedAt: epochMs('pushed_at'),
    pushedHash: text('pushed_hash'),
  },
  (t) => [
    uniqueIndex('staged_changes_slot_idx').on(t.appId, t.kind, t.locale, t.target, t.ordinal),
    index('staged_changes_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

/**
 * The claim a gated store draft write holds while it runs, one row per app and platform (see
 * migration 23). Deleted when the write settles.
 */
export const storeDraftClaims = pgTable(
  'store_draft_claims',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    action: text('action').notNull(),
    /** writing (in flight, expires after a TTL) or unknown (outcome not told; a re-read clears it). */
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_draft_claims_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * What the last successful draft pushes of an app and platform wrote to the store's draft: the
 * record a submit for review checks the store against (see migration 24). Hashes and ids only.
 */
export const storeDraftPushes = pgTable(
  'store_draft_pushes',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    versionId: text('version_id'),
    versionString: text('version_string'),
    confirmHash: text('confirm_hash').notNull(),
    /** JSON: pushed texts (locale, field, SHA-256) and sets (locale, slot, size, per file MD5 and SHA-256). */
    items: text('items').notNull(),
    pushedBy: text('pushed_by').notNull(),
    pushedAt: epochMs('pushed_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_draft_pushes_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The claim a gated submit for review holds while it runs, one row per app and platform (see
 * migration 24). Deleted when the submit settles.
 */
export const storeSubmitClaims = pgTable(
  'store_submit_claims',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    action: text('action').notNull(),
    /** writing (in flight, expires after a TTL) or unknown (outcome not told; a re-read clears it). */
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_submit_claims_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The claim a store RELEASE takes before it touches a store (see migration 27 and docs/adr/0014-release-management.md): one row
 * per app and platform. Same semantics as `store_submit_claims`.
 */
export const storeReleaseClaims = pgTable(
  'store_release_claims',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    action: text('action').notNull(),
    /** writing (in flight, expires after a TTL) or unknown (outcome not told; a re-read clears it). */
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_release_claims_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * App Store Optimization (see migration 25 and docs/adr/0011-aso-keywords-competitors.md): tracked
 * search terms, their rank checks, followed competitors and their public snapshots. Public store
 * data only; nothing is ever written to a store.
 */
export const asoKeywords = pgTable(
  'aso_keywords',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    /** Two letter storefront, lower case. */
    country: text('country').notNull(),
    locale: text('locale').notNull(),
    term: text('term').notNull(),
    /** The normalized term: two spellings of one keyword share it. */
    termKey: text('term_key').notNull(),
    tag: text('tag'),
    notes: text('notes'),
    /** 1 low, 2 normal, 3 high. */
    priority: integer('priority').notNull().default(2),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    lastCheckedAt: epochMs('last_checked_at'),
    /** ranked, not_ranked or unavailable. */
    lastState: text('last_state'),
    lastRankPos: integer('last_rank_pos'),
    lastTotal: integer('last_total'),
    prevState: text('prev_state'),
    prevRankPos: integer('prev_rank_pos'),
    lastError: text('last_error'),
  },
  (t) => [
    uniqueIndex('aso_keywords_unique_idx').on(t.appId, t.country, t.locale, t.termKey),
    index('aso_keywords_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

export const asoRankChecks = pgTable(
  'aso_rank_checks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    keywordId: text('keyword_id')
      .notNull()
      .references(() => asoKeywords.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    checkedAt: epochMs('checked_at').notNull(),
    /** 1-based position in the source's results; null: not among the first `total`. */
    rankPos: integer('rank_pos'),
    total: integer('total').notNull(),
    /** apple_search or play_public. */
    source: text('source').notNull(),
    /** JSON [{id, name}]: the first results (public), for competitor suggestions. */
    topResults: text('top_results'),
  },
  (t) => [
    index('aso_rank_checks_keyword_idx').on(t.keywordId, t.checkedAt),
    index('aso_rank_checks_workspace_idx').on(t.workspaceId, t.checkedAt),
  ],
);

export const asoCompetitors = pgTable(
  'aso_competitors',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    /** app_store or google_play. */
    store: text('store').notNull(),
    /** The numeric App Store id, or the Android package name. */
    externalId: text('external_id').notNull(),
    country: text('country').notNull(),
    name: text('name').notNull(),
    addedBy: text('added_by').notNull(),
    addedAt: epochMs('added_at').notNull(),
    lastCheckedAt: epochMs('last_checked_at'),
    /** ok, not_found or unavailable. */
    lastState: text('last_state'),
    lastError: text('last_error'),
    /** When the reviews of this competitor were last read (migration 59); null: never. */
    reviewsCheckedAt: epochMs('reviews_checked_at'),
    /** JSON: the last compared state of the listing (migration 60, docs/adr/0056-competitor-listing-watch.md). */
    listingState: text('listing_state'),
    /** The competitor's own schedule for reading its reviews (migration 68): off, daily, weekly; null follows the app. */
    reviewSchedule: text('review_schedule'),
    reviewWeekday: integer('review_weekday'),
    reviewScheduleAt: epochMs('review_schedule_at'),
    /** The store id of the newest review seen by the last read, how many reads' reviews were new, failures in a row, backoff, coded error, last scheduled attempt. */
    reviewsLastSeenId: text('reviews_last_seen_id'),
    reviewsNewCount: integer('reviews_new_count').notNull().default(0),
    reviewsFailures: integer('reviews_failures').notNull().default(0),
    reviewsBackoffUntil: epochMs('reviews_backoff_until'),
    reviewsLastError: text('reviews_last_error'),
    reviewsAttemptAt: epochMs('reviews_attempt_at'),
  },
  (t) => [
    uniqueIndex('aso_competitors_unique_idx').on(t.appId, t.store, t.externalId, t.country),
    index('aso_competitors_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

export const asoCompetitorSnapshots = pgTable(
  'aso_competitor_snapshots',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    competitorId: text('competitor_id')
      .notNull()
      .references(() => asoCompetitors.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    checkedAt: epochMs('checked_at').notNull(),
    /** first, change or heartbeat. */
    kind: text('kind').notNull(),
    version: text('version'),
    ratingMilli: integer('rating_milli'),
    ratingCount: integer('rating_count'),
    price: text('price'),
    currency: text('currency'),
    title: text('title'),
    subtitle: text('subtitle'),
    descriptionExcerpt: text('description_excerpt'),
    textHash: text('text_hash').notNull(),
    descriptionHash: text('description_hash'),
    screenshotCount: integer('screenshot_count'),
    mediaHash: text('media_hash'),
    /** JSON: the fields that differ from the previous snapshot. */
    changes: text('changes'),
  },
  (t) => [
    index('aso_competitor_snapshots_competitor_idx').on(t.competitorId, t.checkedAt),
    index('aso_competitor_snapshots_workspace_idx').on(t.workspaceId, t.checkedAt),
  ],
);

/** Reviews of followed Apple competitors, from the public customer-reviews feed (migration 59, docs/adr/0055-review-summary-and-competitor-reviews.md). No author is kept. */
export const asoCompetitorReviews = pgTable(
  'aso_competitor_reviews',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    competitorId: text('competitor_id')
      .notNull()
      .references(() => asoCompetitors.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    country: text('country').notNull(),
    /** The id the feed gives the review. */
    storeReviewId: text('store_review_id').notNull(),
    rating: integer('rating').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    appVersion: text('app_version'),
    reviewedAt: epochMs('reviewed_at').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    uniqueIndex('aso_competitor_reviews_unique_idx').on(t.competitorId, t.storeReviewId),
    index('aso_competitor_reviews_competitor_idx').on(t.competitorId, t.reviewedAt),
  ],
);

/** The changes found on followed App Store competitors: kinds and the changes with before and after (migration 60, docs/adr/0056-competitor-listing-watch.md). */
export const asoCompetitorChanges = pgTable(
  'aso_competitor_changes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    competitorId: text('competitor_id')
      .notNull()
      .references(() => asoCompetitors.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    detectedAt: epochMs('detected_at').notNull(),
    /** Comma separated kinds, in a fixed order. */
    kinds: text('kinds').notNull(),
    /** JSON: the changes (`ListingChange[]` of @kiln/core). */
    changes: text('changes').notNull(),
  },
  (t) => [
    index('aso_competitor_changes_competitor_idx').on(t.competitorId, t.detectedAt),
    index('aso_competitor_changes_app_idx').on(t.workspaceId, t.appId, t.detectedAt),
  ],
);

/** The public signals read per term, storefront and day for the keyword estimates (migration 61, docs/adr/0057-keyword-estimates.md). */
export const asoKeywordSignals = pgTable(
  'aso_keyword_signals',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** app_store or google_play. */
    store: text('store').notNull(),
    country: text('country').notNull(),
    termKey: text('term_key').notNull(),
    /** UTC day, YYYY-MM-DD. */
    day: text('day').notNull(),
    term: text('term').notNull(),
    /** JSON: `{ hints?, results? }` (`KeywordSignals` of @kiln/core, without the own data). */
    signals: text('signals').notNull(),
    /** The estimate model version current when the row was written (informational: estimates are recomputed on read). */
    model: text('model').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.store, t.country, t.termKey, t.day] }),
    index('aso_keyword_signals_fetched_idx').on(t.workspaceId, t.fetchedAt),
  ],
);

/** The run state of the ASO refresh per app: last run, failure streak, backoff and the claim. */
export const asoAppState = pgTable(
  'aso_app_state',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSuccessAt: epochMs('last_success_at'),
    lastError: text('last_error'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    backoffUntil: epochMs('backoff_until'),
    claimedAt: epochMs('claimed_at'),
    claimedBy: text('claimed_by'),
    lastResult: text('last_result'),
  },
  (t) => [index('aso_app_state_workspace_idx').on(t.workspaceId)],
);

/**
 * The bytes of an image uploaded or fixed in the app for a staged set of graphics (see migration 26 and
 * docs/adr/0012-assets-two-way-sync.md). base64 text; the staged row refers to it by (app_id, oid).
 */
export const stagedAssetBlobs = pgTable(
  'staged_asset_blobs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    /** The git blob id of the bytes: the `value_hash` of the staged rows that use it. */
    oid: text('oid').notNull(),
    sha256: text('sha256').notNull(),
    size: integer('size').notNull(),
    mediaType: text('media_type').notNull(),
    /** The image bytes in base64 (at most 8 MiB of image). */
    data: text('data').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('staged_asset_blobs_oid_idx').on(t.appId, t.oid),
    index('staged_asset_blobs_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

/**
 * The apps a CI run builds (migration 28): a run links to a SET of apps. A run with no row counts for every app of its
 * repository. `workflow_runs.app_id` stays and holds the first app of the set.
 */
export const ciRunApps = pgTable(
  'ci_run_apps',
  {
    /** workflow_runs.id; the row goes with its run. */
    runRef: text('run_ref')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runRef, t.appId] }),
    index('ci_run_apps_app_idx').on(t.workspaceId, t.appId),
  ],
);

/** The builds the last store sync saw (iOS and macOS: App Store Connect builds; Android: version codes of track releases). Migration 28. */
export const appBuilds = pgTable(
  'app_builds',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    buildNumber: text('build_number').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    storeId: text('store_id'),
    version: text('version'),
    /** processing, processed, invalid or unknown. */
    processingState: text('processing_state').notNull(),
    /** The store's own processing state, verbatim. */
    rawState: text('raw_state'),
    /** 0 or 1; null when the store did not say. */
    expired: integer('expired'),
    /** The store's upload time; null on Android (Google does not say). */
    uploadedAt: epochMs('uploaded_at'),
    firstSeenAt: epochMs('first_seen_at').notNull(),
    lastSeenAt: epochMs('last_seen_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform, t.buildNumber] }),
    index('app_builds_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

/** The reminder about a stalled release that was sent, one row per app and platform while the stall lasts (migration 28). */
export const releaseStallReminders = pgTable(
  'release_stall_reminders',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** What is stuck, as `step:anchor` (a new one is a new episode). */
    episodeKey: text('episode_key').notNull(),
    step: text('step').notNull(),
    firstSentAt: epochMs('first_sent_at').notNull(),
    lastSentAt: epochMs('last_sent_at').notNull(),
    sentCount: integer('sent_count').notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('release_stall_reminders_workspace_idx').on(t.workspaceId),
  ],
);

/** The last digest of unanswered reviews that was sent, one row per workspace (migration 28). */
export const reviewUnansweredReminders = pgTable('review_unanswered_reminders', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => workspaces.id),
  lastSentAt: epochMs('last_sent_at').notNull(),
  lastCount: integer('last_count').notNull(),
  lastOldestAt: epochMs('last_oldest_at'),
});

/**
 * The claim a BATCH PUBLISH takes before it runs its steps (see migration 29 and docs/adr/0015-pending-and-batch-publish.md): one row
 * per app and platform. Same shape as `store_release_claims`; only `writing` is used.
 */
export const storePublishClaims = pgTable(
  'store_publish_claims',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    action: text('action').notNull(),
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
    /** Migration 71: the step types the batch runs (a JSON array of words), the step running now and the heartbeat. */
    steps: text('steps'),
    currentStep: text('current_step'),
    stepAt: epochMs('step_at'),
    /** Migration 74: the owning process, a heartbeat, what the running step is doing, how many steps ended applied. */
    instanceId: text('instance_id'),
    heartbeatAt: epochMs('heartbeat_at'),
    detail: text('detail'),
    detailAt: epochMs('detail_at'),
    stepsDone: integer('steps_done'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform] }),
    index('store_publish_claims_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The last batch publishes of an app, newest five kept (migration 72): when, who, the steps it ran and one result per step (status, error
 * code, HTTP status, outcome, a sanitised store message). `dismissedAt` hides a failure until a newer run. Never a token or an upload.
 */
export const storePublishRuns = pgTable(
  'store_publish_runs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    startedAt: epochMs('started_at').notNull(),
    finishedAt: epochMs('finished_at').notNull(),
    outcome: text('outcome').notNull(),
    steps: text('steps').notNull(),
    results: text('results').notNull(),
    byUser: text('by_user'),
    dismissedAt: epochMs('dismissed_at'),
    dismissedBy: text('dismissed_by'),
  },
  (t) => [
    index('store_publish_runs_app_idx').on(t.appId, t.finishedAt),
    index('store_publish_runs_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * One row per AI run (migration 30, docs/adr/0016-ai-foundation.md): the tokens reserved before the provider is called and
 * the tokens it reported. No text of any kind. The monthly budget is the sum of these rows since the start of the UTC month.
 */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id'),
    task: text('task').notNull(),
    taskVersion: integer('task_version').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** reserved, ok or failed. */
    status: text('status').notNull().default('reserved'),
    errorCode: text('error_code'),
    reservedTokens: integer('reserved_tokens').notNull().default(0),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    finishedAt: epochMs('finished_at'),
  },
  (t) => [index('ai_usage_workspace_idx').on(t.workspaceId, t.createdAt)],
);

/**
 * What an AI task proposed (migration 30): validated, post-processed output that a person accepts or dismisses. Accepting hands
 * it to an existing mechanism (keywords, staged text, reply draft); nothing here is ever sent to a store.
 */
export const aiSuggestions = pgTable(
  'ai_suggestions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: deleting an app removes its rows in code. */
    appId: text('app_id').notNull(),
    task: text('task').notNull(),
    taskVersion: integer('task_version').notNull(),
    /** keywords, listing_text or reply_draft. */
    kind: text('kind').notNull(),
    /** proposed, accepted or dismissed. */
    status: text('status').notNull().default('proposed'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** JSON: ids and options of the run. Never text. */
    scope: text('scope').notNull(),
    /** JSON: the validated proposal. */
    proposal: text('proposal').notNull(),
    /** SHA-256 of the data sent. */
    inputHash: text('input_hash').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    decidedBy: text('decided_by'),
    decidedAt: epochMs('decided_at'),
    /** JSON: ids of what accepting created. */
    accepted: text('accepted'),
  },
  (t) => [
    index('ai_suggestions_app_idx').on(t.workspaceId, t.appId, t.createdAt),
    index('ai_suggestions_created_idx').on(t.createdAt),
  ],
);

/** The normalised daily metrics every analytics source writes (docs/adr/0017-analytics-foundation.md). Migration 31. */
export const analyticsDaily = pgTable(
  'analytics_daily',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    source: text('source').notNull(),
    metric: text('metric').notNull(),
    /** YYYY-MM-DD. */
    day: text('day').notNull(),
    /** Empty for a total. */
    dimType: text('dim_type').notNull().default(''),
    dimValue: text('dim_value').notNull().default(''),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** The value times 1,000,000 as an integer. */
    valueMicro: epochMs('value_micro').notNull(),
    /** The day the store produced the number; a later one replaces an earlier one. */
    processingDate: text('processing_date').notNull().default(''),
    /** sync or import. */
    origin: text('origin').notNull().default('sync'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.appId, t.platform, t.source, t.metric, t.day, t.dimType, t.dimValue],
    }),
    index('analytics_daily_workspace_idx').on(t.workspaceId, t.appId, t.day),
    index('analytics_daily_day_idx').on(t.day),
  ],
);

/** One row per sync of one app and source: counts and a fixed error code, nothing else. Migration 31. */
export const analyticsSyncRuns = pgTable(
  'analytics_sync_runs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    source: text('source').notNull(),
    /** schedule, manual, enable or import. */
    triggerKind: text('trigger_kind').notNull(),
    /** running, ok, partial or failed. */
    status: text('status').notNull(),
    errorCode: text('error_code'),
    pointsWritten: integer('points_written').notNull().default(0),
    reportsRead: integer('reports_read').notNull().default(0),
    dayFrom: text('day_from'),
    dayTo: text('day_to'),
    startedBy: text('started_by'),
    startedAt: epochMs('started_at').notNull(),
    finishedAt: epochMs('finished_at'),
  },
  (t) => [
    index('analytics_sync_runs_app_idx').on(t.workspaceId, t.appId, t.startedAt),
    index('analytics_sync_runs_started_idx').on(t.startedAt),
  ],
);

/** The Apple analytics report request an explicit "enable analytics" created or found. Migration 31. */
export const analyticsReportRequests = pgTable(
  'analytics_report_requests',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    appleRequestId: text('apple_request_id').notNull(),
    accessType: text('access_type').notNull(),
    /** active or stopped. */
    status: text('status').notNull().default('active'),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    lastCheckedAt: epochMs('last_checked_at'),
    lastErrorCode: text('last_error_code'),
  },
  (t) => [
    uniqueIndex('analytics_report_requests_app_idx').on(t.appId, t.accessType),
    index('analytics_report_requests_workspace_idx').on(t.workspaceId),
  ],
);

/** The Apple report instances already read, so a sync reads each processed instance once. Migration 31. */
export const analyticsInstances = pgTable(
  'analytics_instances',
  {
    appId: text('app_id').notNull(),
    appleInstanceId: text('apple_instance_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appleReportId: text('apple_report_id').notNull(),
    reportKind: text('report_kind').notNull(),
    processingDate: text('processing_date').notNull().default(''),
    /** read or failed. */
    status: text('status').notNull(),
    errorCode: text('error_code'),
    segments: integer('segments').notNull().default(0),
    points: integer('points').notNull().default(0),
    readAt: epochMs('read_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.appleInstanceId] }),
    index('analytics_instances_workspace_idx').on(t.workspaceId, t.appId, t.readAt),
  ],
);

/** Per-app analytics switches. Migration 31. */
export const analyticsAppConfig = pgTable(
  'analytics_app_config',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** off, ongoing or import. */
    appleMode: text('apple_mode').notNull().default('off'),
    /** An optional bucket id that overrides the workspace setting. */
    playBucketId: text('play_bucket_id'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('analytics_app_config_workspace_idx').on(t.workspaceId)],
);

/** The Google Play reports bucket of a Play developer account, shared by its Android apps (migration 42). Not a secret. */
export const analyticsCredentialConfig = pgTable(
  'analytics_credential_config',
  {
    credentialId: text('credential_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    playBucketId: text('play_bucket_id'),
    /** The Apple vendor number of an App Store Connect credential (migration 58). */
    appleVendorNumber: text('apple_vendor_number'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('analytics_credential_config_workspace_idx').on(t.workspaceId)],
);

/** The last result per app, platform and source; the status endpoint reads it. Migration 31. */
export const analyticsSourceState = pgTable(
  'analytics_source_state',
  {
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    source: text('source').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    setupCode: text('setup_code'),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastOkAt: epochMs('last_ok_at'),
    lastErrorCode: text('last_error_code'),
    /** The short detail of the failure (HTTP status, the code the store named). Migration 82. */
    lastErrorDetail: text('last_error_detail'),
    oldestDay: text('oldest_day'),
    newestDay: text('newest_day'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.platform, t.source] }),
    index('analytics_source_state_workspace_idx').on(t.workspaceId),
  ],
);

/** Google Play search terms per app, storefront and period, from a file the developer exports from Play Console. Migration 32. */
export const playSearchTerms = pgTable(
  'play_search_terms',
  {
    appId: text('app_id').notNull(),
    /** Two letters, lower case; '' when the file is not split by country. */
    country: text('country').notNull().default(''),
    periodFrom: text('period_from').notNull(),
    periodTo: text('period_to').notNull(),
    /** Folded words of the term; '' is the "Other" line Google groups small terms into. */
    termKey: text('term_key').notNull().default(''),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    term: text('term').notNull().default(''),
    visitors: epochMs('visitors'),
    installs: epochMs('installs'),
    conversionMicro: epochMs('conversion_micro'),
    importedAt: epochMs('imported_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.country, t.periodFrom, t.periodTo, t.termKey] }),
    index('play_search_terms_workspace_idx').on(t.workspaceId, t.appId, t.periodTo),
  ],
);

/** The latest search terms import per app (the freshness line). Migration 32. */
export const playSearchTermImports = pgTable(
  'play_search_term_imports',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lastImportAt: epochMs('last_import_at').notNull(),
    lastPeriodFrom: text('last_period_from'),
    lastPeriodTo: text('last_period_to'),
    imports: integer('imports').notNull().default(0),
    updatedBy: text('updated_by').notNull(),
  },
  (t) => [index('play_search_term_imports_workspace_idx').on(t.workspaceId)],
);

/** A passkey (WebAuthn credential) of a person, used to confirm hard actions. Migration 33. Never a private key. */
export const stepUpCredentials = pgTable(
  'step_up_credentials',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    credentialId: text('credential_id').notNull().unique(),
    /** SPKI DER, base64url. */
    publicKey: text('public_key').notNull(),
    /** COSE algorithm: -7 (ES256) or -8 (EdDSA). */
    alg: integer('alg').notNull(),
    signCount: epochMs('sign_count').notNull().default(0),
    name: text('name').notNull(),
    transports: text('transports'),
    createdAt: epochMs('created_at').notNull(),
    lastUsedAt: epochMs('last_used_at'),
  },
  (t) => [index('step_up_credentials_user_idx').on(t.userId)],
);

/** A one-time challenge for a passkey registration or assertion; deleted when used. Migration 33. */
export const stepUpChallenges = pgTable(
  'step_up_challenges',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    sessionId: text('session_id').notNull(),
    purpose: text('purpose').notNull(),
    challenge: text('challenge').notNull(),
    workspaceId: text('workspace_id'),
    action: text('action'),
    targetId: text('target_id'),
    targetHash: text('target_hash'),
    expiresAt: epochMs('expires_at').notNull(),
  },
  (t) => [index('step_up_challenges_expires_idx').on(t.expiresAt)],
);

/** A passed confirmation: single use, bound to session, user, action and target. Keyed by the SHA-256 of the grant. Migration 33. */
export const stepUpGrants = pgTable(
  'step_up_grants',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    sessionId: text('session_id').notNull(),
    action: text('action').notNull(),
    targetId: text('target_id'),
    targetHash: text('target_hash'),
    factor: text('factor').notNull(),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    usedAt: epochMs('used_at'),
  },
  (t) => [index('step_up_grants_expires_idx').on(t.expiresAt)],
);

/** The optional confirmation password of a person and the failure counter with its lockout. Migration 33. */
export const stepUpUsers = pgTable('step_up_users', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  confirmationHash: text('confirmation_hash'),
  failedCount: integer('failed_count').notNull().default(0),
  lockedUntil: epochMs('locked_until'),
  updatedAt: epochMs('updated_at').notNull(),
});

/** One one-time recovery code of a person, as a salted SHA-256. Migration 34. */
export const stepUpRecoveryCodes = pgTable(
  'step_up_recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    codeHash: text('code_hash').notNull(),
    createdAt: epochMs('created_at').notNull(),
    usedAt: epochMs('used_at'),
  },
  (t) => [index('step_up_recovery_codes_user_idx').on(t.userId)],
);

/** A build handed to Google Play internal app sharing. The link is encrypted and cleared after 24 hours. Migration 34. */
export const playInternalShares = pgTable(
  'play_internal_shares',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    artifactId: text('artifact_id').notNull(),
    runId: text('run_id'),
    packageName: text('package_name').notNull(),
    fileKind: text('file_kind').notNull(),
    fileName: text('file_name'),
    sizeBytes: epochMs('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    certificateFingerprint: text('certificate_fingerprint'),
    urlSecret: text('url_secret'),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
  },
  (t) => [index('play_internal_shares_app_idx').on(t.workspaceId, t.appId, t.createdAt)],
);

/** One upload in flight per app (writing), or one whose outcome is not known (unknown). Migration 34. */
export const playInternalShareClaims = pgTable('play_internal_share_claims', {
  appId: text('app_id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  status: text('status').notNull(),
  claimedBy: text('claimed_by').notNull(),
  claimAt: epochMs('claim_at').notNull(),
});

/** What a person told the assistant about an app (migration 40, docs/adr/0024-ai-features.md). Sent with every AI task of the app. */
export const aiAppReviewPolicy = pgTable(
  'ai_app_review_policy',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** on, off or null (follow the workspace). Migration 67. */
    ownReviews: text('own_reviews'),
    competitorReviews: text('competitor_reviews'),
    /** full, text or ratings. */
    detail: text('detail').notNull().default('text'),
    redact: integer('redact').notNull().default(1),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('ai_app_review_policy_workspace_idx').on(t.workspaceId)],
);

export const competitorReviewSchedules = pgTable(
  'competitor_review_schedules',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** off, daily or weekly. Migration 68. */
    mode: text('mode').notNull().default('off'),
    weekday: integer('weekday'),
    timezone: text('timezone'),
    paused: integer('paused').notNull().default(0),
    maxCompetitors: integer('max_competitors').notNull().default(5),
    maxReviews: integer('max_reviews').notNull().default(20),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('competitor_review_schedules_workspace_idx').on(t.workspaceId)],
);

export const aiAppContext = pgTable(
  'ai_app_context',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** JSON: about, audience, tone, brandVoice, bannedWords, brandTerms, doList, dontList. */
    context: text('context').notNull(),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('ai_app_context_workspace_idx').on(t.workspaceId)],
);

/** The tags the assistant gave a review, a cache so a review is tagged once (migration 41). Holds a hash of the text, never the text. */
export const reviewClassifications = pgTable(
  'review_classifications',
  {
    reviewId: text('review_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    taskVersion: integer('task_version').notNull(),
    textHash: text('text_hash').notNull(),
    /** JSON list from a fixed vocabulary. */
    topics: text('topics').notNull(),
    sentiment: text('sentiment').notNull(),
    severity: text('severity').notNull(),
    language: text('language'),
    needsReply: integer('needs_reply').notNull().default(0),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [index('review_classifications_app_idx').on(t.workspaceId, t.appId)],
);

/** One setting of the whole server, encrypted (the SMTP settings). Migration 35. */
export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  valueEnc: text('value_enc').notNull(),
  updatedAt: epochMs('updated_at').notNull(),
  updatedBy: text('updated_by'),
});

/** The address a person verified for email codes. Migration 35. */
export const userMail = pgTable('user_mail', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  email: text('email').notNull(),
  verifiedAt: epochMs('verified_at'),
  createdAt: epochMs('created_at').notNull(),
});

/** One mailed six digit code (an HMAC, never the code). Migration 35. */
export const mailCodes = pgTable(
  'mail_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    purpose: text('purpose').notNull(),
    workspaceId: text('workspace_id'),
    binding: text('binding'),
    action: text('action'),
    targetId: text('target_id'),
    targetHash: text('target_hash'),
    email: text('email').notNull(),
    codeMac: text('code_mac').notNull(),
    attempts: integer('attempts').notNull().default(0),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
    usedAt: epochMs('used_at'),
  },
  (t) => [
    index('mail_codes_user_idx').on(t.userId, t.createdAt),
    index('mail_codes_workspace_idx').on(t.workspaceId, t.createdAt),
  ],
);

/** The TOTP secret of a person, encrypted. Migration 36. */
export const userTotp = pgTable('user_totp', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  secretEnc: text('secret_enc').notNull(),
  confirmedAt: epochMs('confirmed_at'),
  lastStep: epochMs('last_step'),
  createdAt: epochMs('created_at').notNull(),
});

/** Between a right password and the second factor. Migration 36. */
export const loginChallenges = pgTable(
  'login_challenges',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    attempts: integer('attempts').notNull().default(0),
    createdAt: epochMs('created_at').notNull(),
    expiresAt: epochMs('expires_at').notNull(),
  },
  (t) => [index('login_challenges_expires_idx').on(t.expiresAt)],
);

/** What an admin decided for one alert type of a workspace (docs/alerts.md). Migration 37. */
export const alertWorkspaceRules = pgTable(
  'alert_workspace_rules',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    alertType: text('alert_type').notNull(),
    enabled: integer('enabled').notNull().default(1),
    channels: text('channels').notNull(),
    maxPerHour: integer('max_per_hour'),
    params: text('params'),
    updatedBy: text('updated_by').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.alertType] })],
);

/** A person's alert settings in a workspace: lowest severity, quiet hours, digest. Migration 37. */
export const alertUserSettings = pgTable(
  'alert_user_settings',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    minSeverity: text('min_severity').notNull().default('info'),
    quietStart: integer('quiet_start'),
    quietEnd: integer('quiet_end'),
    timezone: text('timezone'),
    digest: text('digest').notNull().default('off'),
    digestHour: integer('digest_hour').notNull().default(8),
    lastDigestAt: epochMs('last_digest_at'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** A person's own channels for one alert type, for all apps (app_id '') or one. Migration 37. */
export const alertPreferences = pgTable(
  'alert_preferences',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    alertType: text('alert_type').notNull(),
    appId: text('app_id').notNull().default(''),
    channels: text('channels').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.alertType, t.appId] })],
);

/** A snooze (until set) or a mute (until null) of an app, an alert type or both (null = all). Migration 37. */
export const alertMutes = pgTable(
  'alert_mutes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    appId: text('app_id'),
    alertType: text('alert_type'),
    until: epochMs('until'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [index('alert_mutes_user_idx').on(t.workspaceId, t.userId)],
);

/** One alert after repeats collapsed (count). Migration 38. */
export const alerts = pgTable(
  'alerts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    type: text('type').notNull(),
    severity: text('severity').notNull(),
    appId: text('app_id'),
    dedupeKey: text('dedupe_key').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    data: text('data').notNull(),
    count: integer('count').notNull().default(1),
    firstAt: epochMs('first_at').notNull(),
    lastAt: epochMs('last_at').notNull(),
    resolvedAt: epochMs('resolved_at'),
    isTest: integer('is_test').notNull().default(0),
  },
  (t) => [
    index('alerts_key_idx').on(t.workspaceId, t.dedupeKey, t.lastAt),
    index('alerts_workspace_idx').on(t.workspaceId, t.lastAt),
    index('alerts_type_idx').on(t.workspaceId, t.type, t.firstAt),
  ],
);

/** The in-app channel: one row per person and alert. Migration 38. */
export const alertInbox = pgTable(
  'alert_inbox',
  {
    alertId: text('alert_id')
      .notNull()
      .references(() => alerts.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    desktop: integer('desktop').notNull().default(0),
    readAt: epochMs('read_at'),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.alertId, t.userId] }),
    index('alert_inbox_user_idx').on(t.workspaceId, t.userId, t.readAt),
  ],
);

/** The alert delivery log: one row per channel attempt, outcome from a fixed vocabulary. Migration 38. */
export const alertDeliveries = pgTable(
  'alert_deliveries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    alertId: text('alert_id'),
    userId: text('user_id'),
    channel: text('channel').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    outcome: text('outcome').notNull(),
    attempts: integer('attempts').notNull().default(0),
    subject: text('subject'),
    body: text('body'),
    html: text('html'),
    eventId: epochMs('event_id'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    deliveredAt: epochMs('delivered_at'),
  },
  (t) => [
    index('alert_deliveries_workspace_idx').on(t.workspaceId, t.createdAt),
    index('alert_deliveries_alert_idx').on(t.alertId),
  ],
);

/** What the alert evaluator last saw for a state condition. Migration 38. */
export const alertConditions = pgTable(
  'alert_conditions',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    dedupeKey: text('dedupe_key').notNull(),
    type: text('type').notNull(),
    appId: text('app_id'),
    firstSeenAt: epochMs('first_seen_at').notNull(),
    lastSeenAt: epochMs('last_seen_at').notNull(),
    raisedAt: epochMs('raised_at').notNull(),
    active: integer('active').notNull().default(1),
    alertId: text('alert_id'),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.dedupeKey] }),
    index('alert_conditions_active_idx').on(t.workspaceId, t.active),
  ],
);

/** The link between an app and its Expo (EAS) project (migration 44). Not a secret: the token stays in `credentials`. */
export const appExpoLinks = pgTable(
  'app_expo_links',
  {
    /** No foreign key: deleteApp removes the row. */
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: a credential can be deleted while a link still names it. */
    credentialId: text('credential_id').notNull(),
    /** The EAS project id (a UUID). */
    projectId: text('project_id').notNull(),
    accountName: text('account_name').notNull(),
    slug: text('slug').notNull(),
    projectName: text('project_name').notNull(),
    /** When Expo last confirmed the project with the credential. */
    verifiedAt: epochMs('verified_at').notNull(),
    linkedBy: text('linked_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('app_expo_links_workspace_idx').on(t.workspaceId),
    index('app_expo_links_project_idx').on(t.projectId),
    index('app_expo_links_credential_idx').on(t.credentialId),
  ],
);

/**
 * In-app purchases and subscriptions read from the stores (migration 45, docs/adr/0034-in-app-products.md): one row per product of an app
 * record. No foreign key to apps: deleteApp removes the rows.
 */
export const storeProducts = pgTable(
  'store_products',
  {
    appId: text('app_id').notNull(),
    productId: text('product_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** Apple's resource id; null for Google Play. */
    storeRef: text('store_ref'),
    /** consumable, non_consumable or subscription. */
    kind: text('kind').notNull(),
    referenceName: text('reference_name').notNull(),
    /** The normalized state (draft, in_review, action_needed, active, inactive, removed, unknown). */
    state: text('state').notNull(),
    rawState: text('raw_state'),
    groupName: text('group_name'),
    period: text('period'),
    baseTerritory: text('base_territory'),
    /** JSON: { territories, availableInNewTerritories }, or null when the store gave none. */
    availabilityJson: text('availability_json'),
    /** JSON: the plans and offers. */
    detailJson: text('detail_json').notNull().default('{}'),
    rawHash: text('raw_hash').notNull(),
    syncedAt: epochMs('synced_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.productId] }),
    index('store_products_workspace_idx').on(t.workspaceId),
  ],
);

/** The display name and description of a product per locale (migration 45). */
export const storeProductLocalizations = pgTable(
  'store_product_localizations',
  {
    appId: text('app_id').notNull(),
    productId: text('product_id').notNull(),
    locale: text('locale').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    description: text('description').notNull(),
    /** Apple's id of the localization; null for Google Play. */
    storeRef: text('store_ref'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.productId, t.locale] }),
    index('store_product_localizations_workspace_idx').on(t.workspaceId),
  ],
);

/** The price of a product per territory in minor units, as a string (migration 45). `planId` is '' when there is no plan. */
export const storeProductPrices = pgTable(
  'store_product_prices',
  {
    appId: text('app_id').notNull(),
    productId: text('product_id').notNull(),
    planId: text('plan_id').notNull().default(''),
    territory: text('territory').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    currency: text('currency').notNull(),
    amount: text('amount').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.productId, t.planId, t.territory] }),
    index('store_product_prices_workspace_idx').on(t.workspaceId),
  ],
);

/** The state of the last product sync of an app (migration 45). A failed sync keeps the last good snapshot. */
export const storeProductSync = pgTable(
  'store_product_sync',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSyncedAt: epochMs('last_synced_at'),
    lastError: text('last_error'),
    failures: integer('failures').notNull().default(0),
    productCount: integer('product_count').notNull().default(0),
    complete: integer('complete').notNull().default(1),
    warningsJson: text('warnings_json').notNull().default('[]'),
  },
  (t) => [index('store_product_sync_workspace_idx').on(t.workspaceId)],
);

/** One localization write in flight per app (migration 45). `unknown`: the outcome of the last write is not known. */
export const storeProductClaims = pgTable(
  'store_product_claims',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    productId: text('product_id').notNull(),
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [index('store_product_claims_workspace_idx').on(t.workspaceId)],
);

/**
 * Prepared and not yet sent price changes of in-app products (migration 66, docs/adr/0062-price-writes.md). Its own table so the push of staged
 * changes can never reach a price. `payloadJson` is the validated change in MINOR units; `syncedAt` is the snapshot the person saw.
 */
export const stagedPriceChanges = pgTable(
  'staged_price_changes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    productId: text('product_id').notNull(),
    planId: text('plan_id').notNull().default(''),
    store: text('store').notNull(),
    payloadJson: text('payload_json').notNull(),
    valueHash: text('value_hash').notNull(),
    syncedAt: epochMs('synced_at').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('staged_price_changes_slot_idx').on(t.appId, t.productId, t.planId),
    index('staged_price_changes_workspace_idx').on(t.workspaceId, t.appId),
  ],
);

/** One price write in flight per app (migration 66). `unknown`: the outcome of the last write is not known. */
export const storePriceClaims = pgTable(
  'store_price_claims',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    status: text('status').notNull().default('writing'),
    claimedBy: text('claimed_by').notNull(),
    claimAt: epochMs('claim_at').notNull(),
  },
  (t) => [index('store_price_claims_workspace_idx').on(t.workspaceId)],
);

/**
 * Apple's Product Page Optimization experiments and custom product pages as the last sync read them (migration 53,
 * docs/adr/0048-store-experiments.md): one row per experiment (`kind` experiment) or page (`kind` custom_page). `detailJson` holds the
 * treatments, versions and locales. No foreign key to apps: deleteApp removes the rows.
 */
export const storeExperiments = pgTable(
  'store_experiments',
  {
    appId: text('app_id').notNull(),
    kind: text('kind').notNull(),
    itemId: text('item_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    /** The normalized state (draft, in_review, approved, rejected, completed, stopped, replaced, unknown). */
    state: text('state').notNull(),
    rawState: text('raw_state'),
    startsAt: epochMs('starts_at'),
    endsAt: epochMs('ends_at'),
    url: text('url'),
    detailJson: text('detail_json').notNull().default('{}'),
    syncedAt: epochMs('synced_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.kind, t.itemId] }),
    index('store_experiments_workspace_idx').on(t.workspaceId),
  ],
);

/** The state of the last experiments sync of an app (migration 53). A failed sync keeps the last good snapshot. */
export const storeExperimentsSync = pgTable(
  'store_experiments_sync',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSyncedAt: epochMs('last_synced_at'),
    lastError: text('last_error'),
    failures: integer('failures').notNull().default(0),
    experimentCount: integer('experiment_count').notNull().default(0),
    pageCount: integer('page_count').notNull().default(0),
    complete: integer('complete').notNull().default(1),
    warningsJson: text('warnings_json').notNull().default('[]'),
  },
  (t) => [index('store_experiments_sync_workspace_idx').on(t.workspaceId)],
);

/** The manual tracker of experiments and custom pages (migration 53): what a person writes down, for Google Play and for anything else. */
export const storeExperimentNotes = pgTable(
  'store_experiment_notes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    /** experiment or custom_page. */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    /** planned, running, finished or stopped. */
    status: text('status').notNull(),
    /** YYYY-MM-DD, or null. */
    startedOn: text('started_on'),
    endedOn: text('ended_on'),
    url: text('url'),
    /** The Google Play custom store listing parameter, or null. */
    listing: text('listing'),
    note: text('note').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('store_experiment_notes_workspace_idx').on(t.workspaceId),
    index('store_experiment_notes_app_idx').on(t.appId),
  ],
);

/**
 * The cached status of the EAS builds of an app record's Expo project (migration 47, docs/adr/0036-eas-build-submit-status.md). Read
 * from Expo by the status sync, never written back. No foreign key to apps: deleteApp removes the rows. The address of a build file is
 * deliberately not stored.
 */
export const easBuilds = pgTable(
  'eas_builds',
  {
    appId: text('app_id').notNull(),
    buildId: text('build_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** Expo's platform: ios or android. */
    platform: text('platform').notNull(),
    /** new, in_queue, in_progress, pending_cancel, finished, errored, canceled or unknown. */
    status: text('status').notNull(),
    /** Expo's own status, verbatim. */
    rawStatus: text('raw_status'),
    buildProfile: text('build_profile'),
    channel: text('channel'),
    appVersion: text('app_version'),
    appBuildVersion: text('app_build_version'),
    sdkVersion: text('sdk_version'),
    runtimeVersion: text('runtime_version'),
    /** store, internal, simulator or unknown. */
    distribution: text('distribution'),
    /** 0 or 1; null when Expo did not say. */
    simulator: integer('simulator'),
    appIdentifier: text('app_identifier'),
    gitCommitHash: text('git_commit_hash'),
    /** The first line, at most 200 characters. */
    gitCommitMessage: text('git_commit_message'),
    errorCode: text('error_code'),
    /** Expo's text, at most 500 characters. */
    errorMessage: text('error_message'),
    /** 0 or 1: Expo holds a build file. */
    hasArtifact: integer('has_artifact').notNull().default(0),
    /** Expo's address of the build file (null when none or not read yet). Never logged or audited. */
    artifactUrl: text('artifact_url'),
    createdAt: epochMs('created_at'),
    updatedAt: epochMs('updated_at'),
    completedAt: epochMs('completed_at'),
    /** When Expo deletes the build file. */
    expiresAt: epochMs('expires_at'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.buildId] }),
    index('eas_builds_app_idx').on(t.appId, t.createdAt),
    index('eas_builds_workspace_idx').on(t.workspaceId),
  ],
);

/** The cached EAS submissions of an app record's Expo project (migration 47). */
export const easSubmissions = pgTable(
  'eas_submissions',
  {
    appId: text('app_id').notNull(),
    submissionId: text('submission_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    platform: text('platform').notNull(),
    /** awaiting_build, in_queue, in_progress, finished, errored, canceled or unknown. */
    status: text('status').notNull(),
    rawStatus: text('raw_status'),
    /** The EAS build that was submitted. */
    buildId: text('build_id'),
    /** The bundle id or package name Expo reports for the submission. */
    targetIdentifier: text('target_identifier'),
    /** Google Play's track, from the submission config. */
    track: text('track'),
    releaseStatus: text('release_status'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: epochMs('created_at'),
    completedAt: epochMs('completed_at'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.submissionId] }),
    index('eas_submissions_app_idx').on(t.appId, t.createdAt),
    index('eas_submissions_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The stored EAS Updates (OTA) of an app record (migration 64, docs/adr/0060-eas-update-state.md): the current update of each channel and
 * the updates that are mid-rollout, read by the status sync.
 */
export const easUpdates = pgTable(
  'eas_updates',
  {
    appId: text('app_id').notNull(),
    updateId: text('update_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** Expo's platform: ios or android. */
    platform: text('platform').notNull(),
    channel: text('channel').notNull(),
    branch: text('branch'),
    /** The update group id: updates published together share it. */
    groupId: text('group_id').notNull(),
    runtimeVersion: text('runtime_version'),
    /** The publisher's text, cut at 200 characters: shown to people, never in an alert or an event. */
    message: text('message'),
    createdAt: epochMs('created_at'),
    /** Expo's per-update rollout, 1 to 99; null when not mid-rollout. */
    rolloutPercentage: integer('rollout_percentage'),
    /** When this server first read this percentage (the clock of the stuck-rollout alert). */
    rolloutSince: epochMs('rollout_since'),
    /** When the stuck-rollout event was raised for this update (once). */
    stuckEventAt: epochMs('stuck_event_at'),
    isCurrent: integer('is_current').notNull().default(0),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.channel, t.updateId] }),
    index('eas_updates_app_idx').on(t.appId, t.channel),
    index('eas_updates_workspace_idx').on(t.workspaceId),
  ],
);

/** The state of the status sync of one app record (migration 47): attempts, the failure streak and the backoff. */
export const easStatusSync = pgTable(
  'eas_status_sync',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** The project and credential the snapshot was read with: a changed link starts again. */
    projectId: text('project_id'),
    credentialId: text('credential_id'),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSuccessAt: epochMs('last_success_at'),
    /** A short code (never Expo's text). */
    lastError: text('last_error'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    backoffUntil: epochMs('backoff_until'),
    buildsTruncated: integer('builds_truncated').notNull().default(0),
    submissionsTruncated: integer('submissions_truncated').notNull().default(0),
    /** Last successful read of the updates (migration 64) and its last failure as a short code. */
    updatesReadAt: epochMs('updates_read_at'),
    updatesError: text('updates_error'),
  },
  (t) => [index('eas_status_sync_workspace_idx').on(t.workspaceId)],
);

/**
 * RevenueCat next to the store products (migration 48, docs/adr/0039-revenuecat.md): the link between an app record and a RevenueCat
 * project and app. Not a secret: the key stays in `credentials`. No foreign keys to apps or credentials: deleteApp removes the rows.
 */
export const appRevenuecatLinks = pgTable(
  'app_revenuecat_links',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** No foreign key: a credential can be deleted while a link still names it. */
    credentialId: text('credential_id').notNull(),
    projectId: text('project_id').notNull(),
    projectName: text('project_name').notNull(),
    rcAppId: text('rc_app_id').notNull(),
    rcAppName: text('rc_app_name').notNull(),
    /** app_store, mac_app_store or play_store. */
    rcAppType: text('rc_app_type').notNull(),
    /** The bundle id or package name RevenueCat holds for the app. */
    rcIdentifier: text('rc_identifier'),
    verifiedAt: epochMs('verified_at').notNull(),
    linkedBy: text('linked_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('app_revenuecat_links_workspace_idx').on(t.workspaceId),
    index('app_revenuecat_links_credential_idx').on(t.credentialId),
  ],
);

/** The products of the linked RevenueCat app, as last read (migration 48). */
export const revenuecatProducts = pgTable(
  'revenuecat_products',
  {
    appId: text('app_id').notNull(),
    rcProductId: text('rc_product_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    /** The store product id, or `subscription_id:base_plan_id` on Google Play. */
    storeIdentifier: text('store_identifier').notNull(),
    /** RevenueCat's type, kept as text so a new one still shows. */
    productType: text('product_type').notNull(),
    /** active, archived or unknown. */
    state: text('state').notNull(),
    rawState: text('raw_state'),
    displayName: text('display_name'),
    duration: text('duration'),
    gracePeriod: text('grace_period'),
    trialDuration: text('trial_duration'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.rcProductId] }),
    index('revenuecat_products_workspace_idx').on(t.workspaceId),
  ],
);

/** The entitlements of the project that hold a product of the linked app, or none (migration 48). */
export const revenuecatEntitlements = pgTable(
  'revenuecat_entitlements',
  {
    appId: text('app_id').notNull(),
    entitlementId: text('entitlement_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lookupKey: text('lookup_key').notNull(),
    displayName: text('display_name'),
    state: text('state').notNull(),
    rawState: text('raw_state'),
    /** JSON: the RevenueCat product ids of this app attached to the entitlement. */
    productIdsJson: text('product_ids_json').notNull().default('[]'),
    /** Every product attached in the project, of any app. */
    projectProductCount: integer('project_product_count').notNull().default(0),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.entitlementId] }),
    index('revenuecat_entitlements_workspace_idx').on(t.workspaceId),
  ],
);

/** The offerings of the project with the packages that hold a product of the linked app (migration 48). */
export const revenuecatOfferings = pgTable(
  'revenuecat_offerings',
  {
    appId: text('app_id').notNull(),
    offeringId: text('offering_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lookupKey: text('lookup_key').notNull(),
    displayName: text('display_name'),
    isCurrent: integer('is_current').notNull().default(0),
    state: text('state').notNull(),
    rawState: text('raw_state'),
    /** JSON: the packages (lookup key, position, product ids with eligibility). */
    packagesJson: text('packages_json').notNull().default('[]'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.offeringId] }),
    index('revenuecat_offerings_workspace_idx').on(t.workspaceId),
  ],
);

/** The state of the last RevenueCat read of one app record (migration 48). */
export const revenuecatSync = pgTable(
  'revenuecat_sync',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: text('project_id'),
    credentialId: text('credential_id'),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSyncedAt: epochMs('last_synced_at'),
    /** A fixed sentence (never RevenueCat's text). */
    lastError: text('last_error'),
    failures: integer('failures').notNull().default(0),
    productCount: integer('product_count').notNull().default(0),
    otherAppProductCount: integer('other_app_product_count').notNull().default(0),
    complete: integer('complete').notNull().default(1),
    warningsJson: text('warnings_json').notNull().default('[]'),
  },
  (t) => [index('revenuecat_sync_workspace_idx').on(t.workspaceId)],
);

/**
 * The last good read of the RevenueCat metrics overview of the project an app record is linked to (migration 49,
 * docs/adr/0043-revenuecat-metrics.md), and how the last attempt went. The figures cover the whole project, not one app.
 */
export const revenuecatMetrics = pgTable(
  'revenuecat_metrics',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: text('project_id').notNull(),
    /** The currency RevenueCat reported for its money figures; null when it said none. */
    currency: text('currency'),
    /** JSON: the metrics as read (id, name, unit, period, value, last_updated_at). */
    metricsJson: text('metrics_json').notNull().default('[]'),
    fetchedAt: epochMs('fetched_at'),
    lastAttemptAt: epochMs('last_attempt_at'),
    /** A fixed sentence (never RevenueCat's text). */
    lastError: text('last_error'),
    failures: integer('failures').notNull().default(0),
  },
  (t) => [index('revenuecat_metrics_workspace_idx').on(t.workspaceId)],
);

/** Chat integrations (migration 52, docs/adr/0047-chat-integrations.md): a Slack or Teams incoming webhook. The URL is a secret, kept encrypted. */
export const chatDestinations = pgTable(
  'chat_destinations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    provider: text('provider').notNull(),
    name: text('name').notNull(),
    /** The webhook URL, encrypted with the vault. */
    ciphertext: text('ciphertext').notNull(),
    /** The last four characters of the URL: the only part ever shown. */
    urlHint: text('url_hint').notNull(),
    locale: text('locale').notNull().default('en'),
    enabled: integer('enabled').notNull().default(1),
    allowAnyHost: integer('allow_any_host').notNull().default(0),
    digest: text('digest').notNull().default('off'),
    digestHour: integer('digest_hour').notNull().default(8),
    timezone: text('timezone').notNull().default('UTC'),
    lastDigestAt: epochMs('last_digest_at'),
    lastSentAt: epochMs('last_sent_at'),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('chat_destinations_workspace_idx').on(t.workspaceId)],
);

/** Which alerts go to a chat destination (migration 52). */
export const chatRoutes = pgTable(
  'chat_routes',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    destinationId: text('destination_id')
      .notNull()
      .references(() => chatDestinations.id),
    /** JSON array of alert types, or ["*"]. */
    alertTypes: text('alert_types').notNull(),
    minSeverity: text('min_severity').notNull().default('info'),
    /** JSON array of app ids; null means all apps. */
    appIds: text('app_ids'),
    /** JSON array of platforms; null means all. */
    platforms: text('platforms'),
    enabled: integer('enabled').notNull().default(1),
    position: integer('position').notNull().default(0),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('chat_routes_destination_idx').on(t.destinationId)],
);

/** One message to a chat destination: status, an outcome from a fixed vocabulary, the rendered body (migration 52). */
export const chatDeliveries = pgTable(
  'chat_deliveries',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    destinationId: text('destination_id')
      .notNull()
      .references(() => chatDestinations.id),
    alertId: text('alert_id'),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    outcome: text('outcome').notNull(),
    httpStatus: integer('http_status'),
    attempts: integer('attempts').notNull().default(0),
    /** The JSON that is sent. Titles, names and links only. */
    payload: text('payload'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    deliveredAt: epochMs('delivered_at'),
  },
  (t) => [
    index('chat_deliveries_destination_idx').on(t.destinationId, t.createdAt),
    index('chat_deliveries_workspace_idx').on(t.workspaceId, t.createdAt),
  ],
);

/**
 * TestFlight beta feedback and crash submissions of an app record as the syncs read them (migration 54, docs/adr/0049-testflight-feedback.md):
 * `kind` is feedback (a screenshot feedback) or crash. The tester email is personal data (administrators only); screenshot LINKS are never stored,
 * only their sizes; `status`, `assigneeUserId` and `internalNote` are Kiln's own triage and never sent to Apple. No foreign key to apps: deleteApp
 * removes the rows.
 */
export const testflightFeedback = pgTable(
  'testflight_feedback',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    appleId: text('apple_id').notNull(),
    /** feedback or crash. */
    kind: text('kind').notNull(),
    createdAt: epochMs('created_at').notNull(),
    buildId: text('build_id'),
    buildNumber: text('build_number'),
    version: text('version'),
    platform: text('platform'),
    bundleId: text('bundle_id'),
    testerKey: text('tester_key'),
    testerEmail: text('tester_email'),
    deviceModel: text('device_model'),
    deviceFamily: text('device_family'),
    osVersion: text('os_version'),
    locale: text('locale'),
    timeZone: text('time_zone'),
    architecture: text('architecture'),
    connectionType: text('connection_type'),
    pairedWatch: text('paired_watch'),
    appUptimeMs: epochMs('app_uptime_ms'),
    diskFreeBytes: epochMs('disk_free_bytes'),
    diskTotalBytes: epochMs('disk_total_bytes'),
    batteryPercent: integer('battery_percent'),
    screenWidth: integer('screen_width'),
    screenHeight: integer('screen_height'),
    comment: text('comment').notNull().default(''),
    /** JSON array of { width, height }: sizes only, never a link. */
    screenshotsJson: text('screenshots_json').notNull().default('[]'),
    crashLog: text('crash_log'),
    crashLogTruncated: integer('crash_log_truncated').notNull().default(0),
    /** none, stored or missing. */
    crashLogState: text('crash_log_state').notNull().default('none'),
    signature: text('signature'),
    symbolicated: integer('symbolicated'),
    /** Our own triage state: new, seen, in_progress, resolved or ignored. */
    status: text('status').notNull().default('new'),
    assigneeUserId: text('assignee_user_id'),
    internalNote: text('internal_note'),
    statusChangedAt: epochMs('status_changed_at'),
    statusChangedBy: text('status_changed_by'),
    firstSeenAt: epochMs('first_seen_at').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    uniqueIndex('testflight_feedback_apple_idx').on(t.appId, t.appleId),
    index('testflight_feedback_app_kind_idx').on(t.appId, t.kind, t.createdAt),
    index('testflight_feedback_app_build_idx').on(t.appId, t.buildNumber),
    index('testflight_feedback_app_status_idx').on(t.appId, t.status),
    index('testflight_feedback_workspace_idx').on(t.workspaceId),
  ],
);

/** The state of the last TestFlight sync of an app (migration 54). A failed sync keeps what was stored. */
export const testflightSync = pgTable(
  'testflight_sync',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSyncedAt: epochMs('last_synced_at'),
    lastError: text('last_error'),
    failures: integer('failures').notNull().default(0),
    feedbackCount: integer('feedback_count').notNull().default(0),
    crashCount: integer('crash_count').notNull().default(0),
    complete: integer('complete').notNull().default(1),
    warningsJson: text('warnings_json').notNull().default('[]'),
  },
  (t) => [index('testflight_sync_workspace_idx').on(t.workspaceId)],
);

/** Kiln's own daily record of an app's rating per store and country (migration 56): what a read saw that day. Averages are thousandths. */
export const appRatingDays = pgTable(
  'app_rating_days',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    territory: text('territory').notNull(),
    /** YYYY-MM-DD, UTC. */
    day: text('day').notNull(),
    averageMilli: integer('average_milli').notNull(),
    ratingCount: epochMs('rating_count'),
    star1: epochMs('star1'),
    star2: epochMs('star2'),
    star3: epochMs('star3'),
    star4: epochMs('star4'),
    star5: epochMs('star5'),
    version: text('version'),
    observedAt: epochMs('observed_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store, t.territory, t.day] }),
    index('app_rating_days_workspace_idx').on(t.workspaceId, t.appId, t.day),
  ],
);

/**
 * The events a person adds to the timeline of an app (migration 57, docs/adr/0053-timeline-and-reports.md). `title` and `note` are free
 * text: never logged or audited. Events Kiln derives itself are not stored here.
 */
export const timelineEvents = pgTable(
  'timeline_events',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    /** ad_campaign, price_change, press or other. */
    kind: text('kind').notNull(),
    /** YYYY-MM-DD (UTC). */
    day: text('day').notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('timeline_events_app_idx').on(t.appId, t.day),
    index('timeline_events_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * Which store version, build, git tag and commit are one release (migration 75, docs/adr/0073-release-identity.md). Ids, names and shas only:
 * never a commit message, an author or a diff. `source` is `auto` (a rule proposed it, a person confirmed it) or `person`; `confidence` is
 * `high`, `medium`, `low` or `person`. `tagAt` is when the tag was made (epoch milliseconds), so a release the store has no date for can be dated.
 */
export const releaseLinks = pgTable(
  'release_links',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    /** The store version, as the store writes it. */
    version: text('version').notNull(),
    buildNumber: text('build_number'),
    gitTag: text('git_tag'),
    /** The commit the tag points to (a full sha). */
    commitSha: text('commit_sha'),
    tagAt: epochMs('tag_at'),
    /** The release name of an error tracker; unused until that phase. */
    trackerRelease: text('tracker_release'),
    source: text('source').notNull(),
    /** The id of the naming rule that proposed the link; null for a person. */
    rule: text('rule'),
    confidence: text('confidence').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('release_links_app_version_idx').on(t.appId, t.platform, t.version),
    uniqueIndex('release_links_app_tag_idx').on(t.appId, t.platform, t.gitTag),
    index('release_links_workspace_idx').on(t.workspaceId),
  ],
);

/** Insights cards a person dismissed for an app (migration 55, docs/adr/0051-insights.md): the card stays hidden while its fingerprint is the dismissed one. */
export const insightDismissals = pgTable(
  'insight_dismissals',
  {
    appId: text('app_id').notNull(),
    cardId: text('card_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    fingerprint: text('fingerprint').notNull(),
    dismissedAt: epochMs('dismissed_at').notNull(),
    dismissedBy: text('dismissed_by'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.cardId] }),
    index('insight_dismissals_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * Apple Ads, read only (migrations 62 and 63, docs/adr/0058-apple-ads.md): the link of an app record to an ad account and the app it
 * promotes. Not a secret: the key stays in `credentials`. No foreign keys to apps or credentials: deleteApp removes the rows.
 */
export const appAdsLinks = pgTable(
  'app_ads_links',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    credentialId: text('credential_id').notNull(),
    adAccountId: text('ad_account_id').notNull(),
    adAccountName: text('ad_account_name').notNull(),
    orgId: text('org_id'),
    currency: text('currency'),
    timezone: text('timezone'),
    /** The Apple id of the promoted app (`promotedObjectId` of its campaigns). */
    adamId: text('adam_id').notNull(),
    verifiedAt: epochMs('verified_at').notNull(),
    linkedBy: text('linked_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('app_ads_links_workspace_idx').on(t.workspaceId),
    index('app_ads_links_credential_idx').on(t.credentialId),
  ],
);

/** The state of the last Apple Ads read of an app record (migration 62). */
export const adsSync = pgTable('ads_sync', {
  appId: text('app_id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  lastAttemptAt: epochMs('last_attempt_at'),
  lastSuccessAt: epochMs('last_success_at'),
  lastError: text('last_error'),
  lastErrorCode: text('last_error_code'),
  lastErrorParams: text('last_error_params'),
  failureStreak: integer('failure_streak').notNull().default(0),
  rangeStart: text('range_start'),
  rangeEnd: text('range_end'),
  campaigns: integer('campaigns').notNull().default(0),
  complete: integer('complete').notNull().default(1),
  skipped: integer('skipped').notNull().default(0),
  warnings: text('warnings'),
});

/** Campaign metrics per app, campaign and day (migration 63). */
export const adsCampaignDaily = pgTable(
  'ads_campaign_daily',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    campaignId: text('campaign_id').notNull(),
    /** YYYY-MM-DD in the ad account's reporting time zone. */
    day: text('day').notNull(),
    name: text('name').notNull(),
    status: text('status'),
    impressions: integer('impressions').notNull().default(0),
    taps: integer('taps').notNull().default(0),
    installs: integer('installs').notNull().default(0),
    tapInstalls: integer('tap_installs').notNull().default(0),
    /** Millionths of the currency. */
    spendMicros: epochMs('spend_micros').notNull().default(0),
    currency: text('currency'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.campaignId, t.day] }),
    index('ads_campaign_daily_day_idx').on(t.appId, t.day),
  ],
);

/** Search term (`term`) and bid keyword (`keyword`) metrics per app, campaign, storefront and day (migration 63). */
export const adsTermDaily = pgTable(
  'ads_term_daily',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    campaignId: text('campaign_id').notNull(),
    kind: text('kind').notNull(),
    /** The normalised text of a search term, or Apple's keyword id. */
    termKey: text('term_key').notNull(),
    /** Lower-case storefront code, or empty when Apple did not say. */
    country: text('country').notNull(),
    day: text('day').notNull(),
    term: text('term').notNull(),
    matchType: text('match_type'),
    source: text('source'),
    keywordText: text('keyword_text'),
    impressions: integer('impressions').notNull().default(0),
    taps: integer('taps').notNull().default(0),
    installs: integer('installs').notNull().default(0),
    tapInstalls: integer('tap_installs').notNull().default(0),
    /** Millionths of the currency. */
    spendMicros: epochMs('spend_micros').notNull().default(0),
    currency: text('currency'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.campaignId, t.kind, t.termKey, t.country, t.day] }),
    index('ads_term_daily_day_idx').on(t.appId, t.kind, t.day),
    index('ads_term_daily_term_idx').on(t.workspaceId, t.kind, t.country, t.termKey),
  ],
);

/** Apple's own popularity of a tracked term, per storefront and genre, as last read (migration 63). Never merged into an estimate. */
export const adsTermPopularity = pgTable(
  'ads_term_popularity',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    country: text('country').notNull(),
    termKey: text('term_key').notNull(),
    /** Apple's genre name, or empty. */
    genre: text('genre').notNull(),
    term: text('term').notNull(),
    period: text('period'),
    popularity100: integer('popularity_100'),
    popularity5: integer('popularity_5'),
    rankInGenre: integer('rank_in_genre'),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.country, t.termKey, t.genre] })],
);

/**
 * What was read from inside a CI artifact: the build number of an APK, AAB or IPA, per app and GitHub artifact id (migration 70). `status`
 * is read (the other columns are set) or unreadable (the file held no build number; they are null). Nothing of the file is kept.
 */
export const ciArtifactMeta = pgTable(
  'ci_artifact_meta',
  {
    appId: text('app_id').notNull(),
    artifactId: text('artifact_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    status: text('status').notNull(),
    buildNumber: text('build_number'),
    version: text('version'),
    packageId: text('package_id'),
    format: text('format'),
    readAt: epochMs('read_at').notNull(),
    /** Migration 73: the artifact's name, when GitHub made it (epoch ms), when it expires, and the run it came from; all nullable. */
    artifactName: text('artifact_name'),
    artifactCreatedAt: epochMs('artifact_created_at'),
    artifactExpiresAt: epochMs('artifact_expires_at'),
    runId: text('run_id'),
    runNumber: epochMs('run_number'),
    branch: text('branch'),
    headSha: text('head_sha'),
    runUrl: text('run_url'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.artifactId] }),
    index('ci_artifact_meta_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The error tracker (migration 77, docs/adr/0075-error-tracker.md): which project of the workspace's tracker an app record reads, and what Kiln keeps of it. Ids,
 * counts, dates and short names only: never a stack trace, an event payload or a user. The token is the credential, not a column.
 */
export const appTrackerLinks = pgTable(
  'app_tracker_links',
  {
    appId: text('app_id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    credentialId: text('credential_id').notNull(),
    /** sentry, glitchtip or bugsink. */
    backend: text('backend').notNull(),
    /** Null for a backend without organisations (Bugsink). */
    organization: text('organization'),
    projectId: text('project_id').notNull(),
    projectSlug: text('project_slug').notNull(),
    projectName: text('project_name').notNull(),
    environment: text('environment'),
    /** JSON of capability to yes, partial or no, as the probe reported it. */
    capabilities: text('capabilities').notNull(),
    trackerVersion: text('tracker_version'),
    verifiedAt: epochMs('verified_at').notNull(),
    linkedBy: text('linked_by').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
    lastAttemptAt: epochMs('last_attempt_at'),
    lastSuccessAt: epochMs('last_success_at'),
    /** A code (never the tracker's text). */
    lastError: text('last_error'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /** The newest day the daily series was read for. */
    lastSeriesDay: text('last_series_day'),
    /** crash_free, crash_events or none. */
    seriesKind: text('series_kind'),
    /** The state of the daily counts step of the sync (migration 80): ok, not_available or failed. */
    dailyCountsState: text('daily_counts_state'),
    dailyCountsAt: epochMs('daily_counts_at'),
    /** A code (never the tracker's text). */
    dailyCountsError: text('daily_counts_error'),
  },
  (t) => [index('app_tracker_links_workspace_idx').on(t.workspaceId)],
);

/** The issues kept per app record (migration 77). `title` is untrusted text, capped at 200 characters before it is stored. */
export const trackerIssues = pgTable(
  'tracker_issues',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    trackerIssueId: text('tracker_issue_id').notNull(),
    shortId: text('short_id'),
    title: text('title').notNull(),
    firstRelease: text('first_release'),
    lastRelease: text('last_release'),
    firstSeen: epochMs('first_seen'),
    lastSeen: epochMs('last_seen'),
    /** Null when the backend does not report users. */
    users: integer('users'),
    events: integer('events').notNull(),
    level: text('level').notNull(),
    status: text('status').notNull(),
    permalink: text('permalink'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('tracker_issues_app_issue_idx').on(t.appId, t.trackerIssueId),
    index('tracker_issues_first_seen_idx').on(t.appId, t.firstSeen),
    index('tracker_issues_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The events per day of a tracker issue (migration 80, docs/adr/0079-tracker-daily-counts.md): one row per issue and UTC day with the count and the moment it was
 * fetched. A day with no row was not read, it is not zero. Ids, days and numbers only.
 */
export const trackerIssueDays = pgTable(
  'tracker_issue_days',
  {
    appId: text('app_id').notNull(),
    trackerIssueId: text('tracker_issue_id').notNull(),
    day: text('day').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    events: integer('events').notNull(),
    fetchedAt: epochMs('fetched_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.trackerIssueId, t.day] }),
    index('tracker_issue_days_workspace_idx').on(t.workspaceId),
  ],
);

/** The release names the tracker lists for the project and the store version each is linked to (migration 77); null when none fits. */
export const trackerReleases = pgTable(
  'tracker_releases',
  {
    appId: text('app_id').notNull(),
    name: text('name').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    createdAt: epochMs('created_at'),
    releasedAt: epochMs('released_at'),
    storeVersion: text('store_version'),
    /** high, medium or low: how sure the naming rule was. */
    confidence: text('confidence'),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.name] }),
    index('tracker_releases_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * What changed for an app and the follow-up of it (migration 78, docs/adr/0077-watches.md): one row per group of changes that reached the store on the same day.
 * `liveDay` is null while a change waits for a release. `nextDays` and `nextReadyDay` are the next checkpoint and the first day it can be read (the store's lag
 * included). Ids, days, numbers and verdicts: never commit text.
 */
export const watches = pgTable(
  'watches',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    platform: text('platform').notNull(),
    liveDay: text('live_day'),
    nextDays: integer('next_days'),
    nextReadyDay: text('next_ready_day'),
    lagDays: integer('lag_days').notNull().default(0),
    dismissedAt: epochMs('dismissed_at'),
    dismissedBy: text('dismissed_by'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    index('watches_app_idx').on(t.appId, t.liveDay),
    index('watches_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * What a watch is about, by an OPEN reference: the event kind as text, the stable event key, a day, a display title and an optional source id. No foreign key
 * to a release or a listing table, so a new kind of event is a new `kind` value (migration 78). One watch per subject.
 */
export const watchSubjects = pgTable(
  'watch_subjects',
  {
    watchId: text('watch_id')
      .notNull()
      .references(() => watches.id),
    subjectKey: text('subject_key').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    kind: text('kind').notNull(),
    day: text('day').notNull(),
    title: text('title'),
    labelCode: text('label_code'),
    /** JSON of the label's parameters. */
    labelParams: text('label_params'),
    version: text('version'),
    sourceId: text('source_id'),
    waitsForRelease: integer('waits_for_release').notNull().default(0),
    createdAt: epochMs('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.watchId, t.subjectKey] }),
    uniqueIndex('watch_subjects_app_key_idx').on(t.appId, t.subjectKey),
    index('watch_subjects_workspace_idx').on(t.workspaceId),
  ],
);

/** One checkpoint read (7, 14 or 28 days after the live day): the overall verdict and the changes that overlapped the windows (a JSON of ids, days and titles). */
export const watchCheckpoints = pgTable(
  'watch_checkpoints',
  {
    watchId: text('watch_id')
      .notNull()
      .references(() => watches.id),
    days: integer('days').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    windowDays: integer('window_days').notNull(),
    early: integer('early').notNull().default(0),
    overall: text('overall').notNull(),
    mixed: integer('mixed').notNull().default(0),
    overlapCount: integer('overlap_count').notNull().default(0),
    overlaps: text('overlaps'),
    lagDays: integer('lag_days').notNull().default(0),
    /** YYYY-MM-DD (UTC) the checkpoint was read. */
    readDay: text('read_day').notNull(),
    readAt: epochMs('read_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.watchId, t.days] }),
    index('watch_checkpoints_app_idx').on(t.appId, t.readDay),
    index('watch_checkpoints_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * The verdict of one vital at a checkpoint, with its numbers (migration 78). Means and rates times 1,000,000,000 (`*Nano`), a relative change and a confidence times
 * 10,000 (`*Bp`). Null is no number, never zero.
 */
export const watchCheckpointMetrics = pgTable(
  'watch_checkpoint_metrics',
  {
    watchId: text('watch_id')
      .notNull()
      .references(() => watches.id),
    days: integer('days').notNull(),
    metric: text('metric').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    kind: text('kind').notNull(),
    verdict: text('verdict').notNull(),
    tone: text('tone'),
    beforeNano: epochMs('before_nano'),
    afterNano: epochMs('after_nano'),
    changeBp: integer('change_bp'),
    confidenceBp: integer('confidence_bp'),
    beforeDays: integer('before_days').notNull().default(0),
    afterDays: integer('after_days').notNull().default(0),
    source: text('source'),
    delayDays: integer('delay_days').notNull().default(0),
    /** A comma list of caveat codes. */
    caveats: text('caveats'),
  },
  (t) => [
    primaryKey({ columns: [t.watchId, t.days, t.metric] }),
    index('watch_checkpoint_metrics_workspace_idx').on(t.workspaceId),
  ],
);

/**
 * A source of outside events for an app's Lifecycle (migration 79, docs/adr/0078-custom-sources.md): a git path (a website followed through history), an ingest
 * (marks pushed in) or a feed (RSS or Atom). `config` is JSON without secrets. `shape` is `marks` or `series` (a numeric line, phase L7: its values are `custom_points`). `windowDays` is the trailing
 * window: only that many days back are read again on a sync.
 */
export const customSources = pgTable(
  'custom_sources',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    shape: text('shape').notNull().default('marks'),
    config: text('config').notNull().default('{}'),
    watch: integer('watch').notNull().default(0),
    colour: text('colour'),
    lane: text('lane'),
    enabled: integer('enabled').notNull().default(1),
    windowDays: integer('window_days').notNull().default(0),
    lastSyncAt: epochMs('last_sync_at'),
    lastErrorCode: text('last_error_code'),
    truncated: integer('truncated').notNull().default(0),
    syncState: text('sync_state'),
    /** The short unit of a series (migration 81). */
    unit: text('unit'),
    createdBy: text('created_by'),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [index('custom_sources_app_idx').on(t.workspaceId, t.appId)],
);

/**
 * A dated point of a custom source (migration 79). `ref` is the commit sha, the feed item's guid or the externalId a webhook sent (unique per source when set);
 * `title` is NULL for a git mark (Kiln never stores commit text) and untrusted text for the others. `deletedAt` is a soft delete.
 */
export const customMarks = pgTable(
  'custom_marks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => customSources.id),
    day: text('day').notNull(),
    at: epochMs('at'),
    ref: text('ref'),
    title: text('title'),
    url: text('url'),
    label: text('label'),
    via: text('via').notNull(),
    deletedAt: epochMs('deleted_at'),
    deletedBy: text('deleted_by'),
    fetchedAt: epochMs('fetched_at').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('custom_marks_source_ref_idx').on(t.sourceId, t.ref),
    index('custom_marks_source_day_idx').on(t.sourceId, t.day),
    index('custom_marks_app_day_idx').on(t.workspaceId, t.appId, t.day),
  ],
);

/** One value a day of a series source (migration 81, docs/adr/0083-custom-series.md). A day with no row is a gap, not zero; `via` is `ingest`, `manual`, `csv` or `poll`. */
export const customPoints = pgTable(
  'custom_points',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    appId: text('app_id').notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => customSources.id),
    day: text('day').notNull(),
    value: doublePrecision('value').notNull(),
    via: text('via').notNull(),
    createdAt: epochMs('created_at').notNull(),
    updatedAt: epochMs('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('custom_points_source_day_idx').on(t.sourceId, t.day),
    index('custom_points_app_idx').on(t.workspaceId, t.appId),
  ],
);
