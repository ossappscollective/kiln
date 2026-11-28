import type {
  AssetKind,
  AssetProblem,
  AssetSet,
  AssetStore,
  ChangeSetStatus,
  ChecklistTemplateItem,
  DueFlags,
  InvitableRole,
  Listing,
  ListingProblem,
  ListingSectionName,
  ListingSections,
  ListingStore,
  PlanPlatform,
  Platform,
  Readiness,
  ReleaseState,
  Role,
  RolloutComparison,
  RolloutDoneSource,
  RolloutKind,
  RolloutStepStatus,
  RolloutSummary,
  SectionCompare,
  StoreRollout,
  StoreSide,
} from '@kiln/core';
import type { RevenueCatStep } from './revenuecat/revenuecat.ts';

/** `locale`: the language of emails sent without a request (en, fr, es, de), or null for none; set with `api.setMyLocale`. */
export type User = { id: string; email: string; displayName: string; locale?: string | null };
export type WorkspaceSummary = { id: string; name: string; role: Role };
export type AuthStatus = {
  /** Sent only by a single-user server (the desktop app). Missing means a multi-user server. */
  mode?: 'multi' | 'single_user';
  setupRequired: boolean;
  user: User | null;
};
export type Me = { user: User; workspaces: WorkspaceSummary[] };

export type CredentialSummary = {
  id: string;
  kind: string;
  label: string;
  createdAt: number;
  rotatedAt: number | null;
  /** The most recent connection test of the saved secret. Null when it was never tested. */
  lastTest?: LastTest | null;
  /** Non-secret identifiers of the credential (issuer, key id, service account...). Never a secret. */
  identifiers?: CredentialIdentifier[];
};

export type CredentialIdentifier = { key: string; label: string; value: string; copyable: boolean };

export type LastTest = { at: number; ok: boolean; message: string };

/** The outcome of trying a credential against its provider. `details` lists what was checked. */
export type TestResult = { ok: boolean; message: string; details?: string[] };

export type AuditEvent = {
  id: string;
  actorType: string;
  actorId: string;
  actorName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown> | null;
  at: number;
};

export type Health = {
  status: 'ok' | 'degraded';
  version: string;
  database: { dialect: string; ok: boolean };
};

export type Member = { userId: string; email: string; displayName: string; role: Role };

export type Invitation = {
  id: string;
  email: string;
  role: InvitableRole;
  createdAt: number;
  expiresAt: number;
  createdByName: string | null;
};

/** The token is in the response to creating an invitation and nowhere else. */
export type CreatedInvitation = { invitation: Invitation; token: string };

export type InvitationPreview = {
  workspaceName: string;
  email: string;
  role: InvitableRole;
  valid: boolean;
};

export type AcceptedInvitation = { user: User; workspaceId: string; role: Role };

export type ProjectKind = 'fastlane' | 'expo' | 'both' | 'unknown';

/** Whether a repository's local folder can be read now (docs/adr/0005-local-clone-reads.md). */
export type LocalStatus =
  | 'ok'
  | 'not_enabled'
  | 'reads_api'
  | 'git_missing'
  | 'invalid_path'
  | 'not_found'
  | 'not_accessible'
  | 'not_directory'
  | 'outside_roots'
  | 'data_folder'
  | 'bare_repository'
  | 'not_a_repository';

export type LocalCheckoutSummary = {
  /** The real path (symbolic links resolved) when it was attached. */
  path: string;
  /** The local branch whose committed tip is read. */
  branch: string;
  name: string;
  /** The commit the last read used. */
  headSha: string | null;
  lastReadAt: number | null;
  status: LocalStatus;
  statusMessage?: string;
};

export type RepositorySummary = {
  id: string;
  /** Null for a local-only repository (a folder, no GitHub). */
  credentialId: string | null;
  owner: string | null;
  repo: string | null;
  /** `owner/repo`, or the folder name of a local-only repository. */
  name: string;
  defaultBranch: string;
  /** Null until the repository is first scanned. */
  projectKind: ProjectKind | null;
  detectedAt: number | null;
  createdAt: number;
  /** No GitHub connection: read from the local folder. A change set is applied as a commit on a new branch of it. */
  localOnly: boolean;
  local: LocalCheckoutSummary | null;
};

/** Whether local clones are on (KILN_LOCAL_REPO_ROOTS). `roots` only for people who may attach one. */
export type LocalConfig = {
  enabled: boolean;
  envName: string;
  reason?: string;
  message?: string;
  roots?: string[];
  /** Whether a change set may be committed to a new branch of a local clone (KILN_LOCAL_REPO_WRITE), and if not, why not. */
  write: LocalWriteConfig;
  /** Absent from an older server. */
  signing?: LocalSigningConfig;
};

export type LocalWriteConfig = { enabled: boolean; envName: string; message?: string };

/** Whether the server signs the commits it makes in a local clone (KILN_GIT_SIGN), and how. Never the key or where it is. */
export type LocalSigningConfig = { enabled: boolean; format?: 'ssh' | 'gpg' };

/** What `POST /repositories/local/check` found in a folder. */
export type LocalCheck = {
  realPath: string;
  folderName: string;
  worktree: boolean;
  checkedOutBranch: string | null;
  /** The branch that would be read. Null when HEAD is detached and none was chosen. */
  branch: string | null;
  branches: string[];
  headSha: string;
  branchSha: string | null;
  remote: { host: string; owner: string; repo: string; github: boolean } | null;
  /** Files with uncommitted changes, null when they could not be counted. */
  dirtyCount: number | null;
  match: { id: string; name: string; owner: string; repo: string; localPath: string | null } | null;
  existing: { id: string; name: string; localOnly: boolean } | null;
  warnings: string[];
};

export type DetectionEvidence = {
  fact: string;
  path: string;
  /** `definite`: a file says so. `inferred`: a reasonable reading, but a guess. */
  strength: 'definite' | 'inferred';
  platform?: Platform;
};

/** The result of scanning a repository (the `ProjectDetection` of `@kiln/connectors`). */
export type ProjectDetection = {
  kind: ProjectKind;
  platforms: Platform[];
  platformsInferred: Platform[];
  locales: { ios: string[]; android: string[] };
  paths: {
    fastlaneDirs: string[];
    fastfiles: string[];
    iosMetadata?: string;
    androidMetadata?: string;
    iosScreenshots?: string;
    androidImages?: string;
    appJson?: string;
    appConfig?: string;
    easJson?: string;
    packageJson?: string;
  };
  /** Every folder that looks like a listing root and the apps they belong to. Absent in old scans. */
  listing?: { candidates: ListingCandidate[]; targets: DetectedTarget[] };
  expo?: {
    configPath?: string;
    dynamicConfig: boolean;
    name?: string;
    slug?: string;
    version?: string;
    iosBundleIdentifier?: string;
    androidPackage?: string;
    buildProfiles: string[];
    submitProfiles: string[];
    storeConfigs: Array<{ path: string; profile?: string; dynamic: boolean }>;
  };
  evidence: DetectionEvidence[];
  warnings: string[];
};

export type RepositoryDetail = {
  repository: RepositorySummary;
  detection: ProjectDetection | null;
};

/** Where a store's listing is read from: the Expo store.config.json, or the fastlane folders. */
export type ListingSourceKind = 'expo-store-config' | 'fastlane';

export type StoreSource = {
  source: ListingSourceKind;
  /** The store config file, or the fastlane metadata folder. */
  path: string;
  found: boolean;
  /** The source exists but cannot be read (for example invalid JSON). */
  error?: string;
  /** What the connector noticed in this source (Expo: uncovered and unknown keys). */
  warnings: string[];
  uncovered: string[];
  unknown: string[];
};

/** A folder that looks like a store listing: one store, one place, one app. */
export type ListingCandidate = {
  store: ListingStore;
  root: string;
  app?: string;
  platform: 'ios' | 'android';
  origin: 'convention' | 'hint';
  locales: string[];
  files: number;
  label: string;
};

/** One app (or folder) with the folders of its two stores. A null root: no folder for that store. */
export type DetectedTarget = {
  key: string;
  label: string;
  app?: string;
  roots: { appStore: string | null; googlePlay: string | null };
};

/** A place the listing can be read from: found by the scan (`auto:<key>`), or saved by a person. */
export type ListingTargetView = {
  id: string;
  origin: 'detected' | 'custom';
  label: string;
  app: string | null;
  roots: { appStore: string | null; googlePlay: string | null };
  createdAt?: number;
  updatedAt?: number;
};

/** A listing target a person saved for a repository. */
export type SavedListingTarget = {
  id: string;
  repositoryId: string;
  name: string;
  appId: string | null;
  appStoreRoot: string | null;
  googlePlayRoot: string | null;
  createdAt: number;
  updatedAt: number;
};

/** What to read: a target (`auto:<key>` or a saved id) and/or folders, which win. '' = not read. */
export type ListingSelection = {
  target?: string;
  roots?: { appStore?: string; googlePlay?: string };
};

/** What to send to create or change a saved target. A null or empty folder: none for that store. */
export type ListingTargetInput = {
  name: string;
  appId?: string | null;
  appStoreRoot?: string | null;
  googlePlayRoot?: string | null;
};

export type UnusedFolder = { path: string; store: ListingStore | null; reason: string };

export type StoreDiagnostic = {
  root: string;
  explicit: boolean;
  state: 'found' | 'missing' | 'no_listing_files' | 'not_used';
  entries: string[];
  message: string;
  searched: string[];
  unused: UnusedFolder[];
};

/** The listing files of a repository, as the API reads them at the default branch. */
export type RepositoryListing = {
  listing: Listing;
  found: { appStore: boolean; googlePlay: boolean };
  roots: { appStore: string; googlePlay: string };
  warnings: string[];
  problems: ListingProblem[];
  sources: { appStore: StoreSource; googlePlay: StoreSource };
  /** Every place the listing can be read from, detected and saved. Absent from an older server. */
  targets?: ListingTargetView[];
  /** Which of them was read. */
  selected?: {
    id: string | null;
    origin: 'custom' | 'detected' | 'folders' | 'default';
    label: string;
  };
  candidates?: ListingCandidate[];
  diagnostics?: { appStore: StoreDiagnostic; googlePlay: StoreDiagnostic };
};

export type ChangeSetFile = {
  path: string;
  change: 'added' | 'modified' | 'deleted';
  /** Both sides are only in the detail response, not in lists. */
  before?: string;
  after?: string;
};

/**
 * How a change set was applied as a commit in the local clone, step by step. A failed push or pull
 * request does not undo the commit; it is recorded here and can be retried.
 */
export type LocalOutcome = {
  mode: 'local_branch';
  base: { branch: string; commit: string };
  commit: { branch: string; sha: string; at: number };
  requested: { push: boolean; openPr: boolean };
  /** Present when the commit was signed with the server's key. Signed, not verified. */
  signature?: { status: 'signed'; format: 'ssh' | 'gpg' };
  /** `behind`: a fix up added a commit after the branch was pushed, so the remote is behind the local branch. */
  push: {
    status: 'not_requested' | 'pushed' | 'failed' | 'behind';
    at?: number;
    code?: string;
    error?: string;
  };
  pr: {
    status: 'not_requested' | 'opened' | 'failed' | 'skipped';
    at?: number;
    url?: string;
    number?: number;
    code?: string;
    error?: string;
  };
};

/** One fix up: a commit added on top of the branch of a change set (docs/adr/0005, "Fixing up a branch"). */
export type FixupRecord = {
  at: number;
  commit: string;
  parent: string;
  files: number;
  pushed: boolean;
  signature?: { status: 'signed'; format: 'ssh' | 'gpg' };
};

/** Where a change set came from, when that is known (only a store pull can be recomputed). */
export type ChangeSetOrigin = { source: string; appId?: string; channel?: string };

export type ChangeSetView = {
  id: string;
  repositoryId: string;
  summary: string;
  status: ChangeSetStatus;
  createdBy: { type: string; id: string };
  branch: string | null;
  prUrl: string | null;
  prNumber: number | null;
  commitSha: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  approvedBy: string | null;
  approvedAt: number | null;
  appliedAt: number | null;
  /** Null for a pull request apply; the steps of a commit in the local clone otherwise. */
  outcome: LocalOutcome | null;
  /** The commits added to the branch by a fix up, oldest first. */
  fixups?: FixupRecord[];
  /** `store_pull` for a change set made by pulling the live store listing; null for the others. */
  origin?: ChangeSetOrigin | null;
  filesChanged: number;
  files: ChangeSetFile[];
};

/** One store listing (an iOS or Android app) bound to a credential. Times are epoch milliseconds. */
export type AppSummary = {
  id: string;
  name: string;
  platform: Platform;
  /** The bundle id (iOS) or the package name (Android). Show this one, not `storeAppId`. */
  identifier: string;
  storeAppId: string | null;
  credentialId: string;
  /** The linked repository, or null (also when that repository was disconnected later). */
  repositoryId: string | null;
  createdAt: number;
  /** The last successful sync. Null means never. */
  lastSyncedAt: number | null;
  lastSyncAttemptAt: number | null;
  /** A short message for a person, set when the last attempt failed and cleared by the next success. */
  lastSyncError: string | null;
  /** The stable code of that message (docs/i18n-server.md) and its params; `noteText()` in error-text.ts shows it in the person's language. */
  lastSyncErrorCode?: string | null;
  lastSyncErrorParams?: Record<string, string | number | boolean | null> | null;
  /** Whether the server holds an icon for the app right now. A hint: `iconUrl` is what to load. */
  hasIcon?: boolean;
  /** Where to load the icon from (same origin), or null when the last look found none. */
  iconUrl?: string | null;
};

/** A snapshot of one version (and track, on Android) as the store last reported it. */
export type ReleaseSummary = {
  id: string;
  appId: string;
  platform: Platform;
  version: string;
  /** The Play track. Null on iOS. */
  track: string | null;
  build: string | null;
  /** The normalized lifecycle state, or null when the store's state has no mapping. */
  status: ReleaseState | null;
  /** The store's own state name, verbatim. */
  rawState: string;
  /** The share of users eligible in a staged rollout (0 to 1), or null. */
  rolloutFraction: number | null;
  versionCodes: string[] | null;
  storeUpdatedAt: number | null;
  /** When the server first saw the release in its current state: when a sync noticed it, not when it went out. Absent from older servers. */
  statusSince?: number | null;
  /** A real release date the store API gave (App Store phased release start, public lookup of the current version); null when it gave none. Absent from older servers. */
  releasedAt?: number | null;
  /** The day the release went out and where the day came from (store, git tag, or first seen: approximate); null for a release that is not out. Absent from older servers. */
  date?: { day: string; source: 'store' | 'tag' | 'first_seen'; approximate: boolean } | null;
  /** Google Play: when this app sent the release to Google (last 7 days). The review state itself is not reported by Google. */
  sentForReviewAt?: number | null;
  syncedAt: number;
};

export type AppDetail = { app: AppSummary; releases: ReleaseSummary[] };

export type SyncSummary = {
  at: number;
  found: number;
  added: number;
  updated: number;
  removed: number;
  unmapped: number;
};

export type SyncResult = { app: AppSummary; releases: ReleaseSummary[]; sync: SyncSummary };

export type NewApp = {
  platform: Platform;
  identifier: string;
  credentialId: string;
  name?: string;
  repositoryId?: string;
};

/** An app the store knows, as found by discovery with a credential. */
export type DiscoverCandidate = {
  platform: Platform;
  /** The store's own id: Apple's numeric app id, or the package name. */
  storeId: string;
  /** The bundle id (iOS) or the package name (Android). */
  identifier: string;
  name: string;
  alreadyAdded: boolean;
  /** The app in this workspace, when `alreadyAdded`. */
  appId?: string;
};

/** A Google Play package that could not be verified. `error` is a code of the apps API. */
export type DiscoverFailure = { identifier: string; error: string; message: string };

export type DiscoverResult = {
  credentialId: string;
  kind: 'app_store_connect' | 'google_play';
  candidates: DiscoverCandidate[];
  failures: DiscoverFailure[];
};

export type ImportItem = {
  platform: Platform;
  identifier: string;
  storeAppId?: string;
  name?: string;
  repositoryId?: string;
};

export type ImportItemResult = {
  platform: Platform;
  identifier: string;
  status: 'created' | 'skipped' | 'failed';
  /** The new app, or the one that already exists (skipped). */
  app?: AppSummary;
  error?: string;
  message?: string;
};

export type ImportSummary = { created: number; skipped: number; failed: number };

export type ImportResult = { results: ImportItemResult[]; summary: ImportSummary };

// ---------------------------------------------------------------------------------------------
// Release planning (docs/api/plans.md). Our own data; nothing here comes from a store.

export type PlanItem = {
  id: string;
  position: number;
  text: string;
  required: boolean;
  done: boolean;
  doneBy: { id: string; name: string | null } | null;
  doneAt: number | null;
};

export type PlanNote = { locale: string; text: string; length: number; updatedAt: number };

export type PlanSummary = {
  id: string;
  appId: string;
  appName: string;
  appPlatform: Platform;
  appIdentifier: string;
  version: string;
  /** Null: the plan covers both platforms. */
  platform: PlanPlatform;
  /** A calendar day, YYYY-MM-DD, compared in UTC. */
  targetDate: string | null;
  blocked: boolean;
  blockedReason: string | null;
  notes: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** The last sync saw this version live. */
  released: boolean;
  due: DueFlags;
  readiness: Readiness;
  checklist: { total: number; done: number };
  /** The staged rollout plan in short; null when the plan has none. Planning data only. */
  rollout: RolloutSummary | null;
};

export type PlanDetail = PlanSummary & { items: PlanItem[]; releaseNotes: PlanNote[] };

export type RolloutStep = {
  id: string;
  /** 1-based. */
  position: number;
  percent: number;
  /** Epoch milliseconds. */
  plannedAt: number | null;
  note: string | null;
  status: RolloutStepStatus;
  doneAt: number | null;
  doneBy: { id: string; name: string | null } | null;
  doneSource: RolloutDoneSource | null;
  /** Open, and its planned time has passed. */
  due: boolean;
};

/** `GET .../plans/:id/rollout` (docs/api/plans.md): planning data, with what the store last reported beside it. */
export type RolloutView = {
  planningOnly: true;
  kind: RolloutKind | null;
  template: string | null;
  steps: RolloutStep[];
  apple: {
    startsAt: number | null;
    schedule: { day: number; percent: number; date: string | null }[];
    note: string;
  } | null;
  summary: RolloutSummary | null;
  store: StoreRollout | null;
  comparison: RolloutComparison | null;
};

/** What `PUT .../rollout` takes. Times are epoch milliseconds or ISO 8601 strings. */
export type RolloutBody =
  | {
      kind: 'steps';
      template?: string;
      steps: { id?: string; percent: number; plannedAt?: number | null; note?: string | null }[];
    }
  | { kind: 'apple_phased'; template?: string; startsAt?: number | null };

export type ChecklistTemplate = {
  id: string;
  name: string;
  description: string | null;
  items: ChecklistTemplateItem[];
  /** Ships with the product; cannot be changed or deleted. */
  builtin: boolean;
  createdAt: number | null;
  updatedAt: number | null;
};

export type NewPlan = {
  version: string;
  platform?: PlanPlatform;
  targetDate?: string | null;
  notes?: string;
  templateId?: string;
};

export type PlanChanges = {
  targetDate?: string | null;
  blocked?: boolean;
  blockedReason?: string | null;
  notes?: string;
};

// ---------------------------------------------------------------------------------------------
// Store listing: live values, drift and history (docs/api/listing.md). Read-only toward the stores.

export type DriftStatus =
  | 'identical'
  | 'repo-ahead'
  | 'store-ahead'
  | 'diverged'
  | 'missing-in-one';

export type ListingValueSource = 'store' | 'repo' | 'change_set';

/** One side of a field: its value now, and when it was first seen. */
export type DriftSide = {
  value: string | null;
  observedAt: number | null;
  /** A store version, a commit sha or a change set id. */
  sourceRef: string | null;
  source: ListingValueSource | null;
};

export type SideProblem = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  limit?: number;
  actual?: number;
  unit?: 'characters' | 'bytes';
};

export type DriftField = {
  locale: string;
  field: string;
  label: string;
  limit: number | null;
  unit: 'characters' | 'bytes';
  status: DriftStatus;
  missingIn?: 'repo' | 'store';
  repo: DriftSide;
  /** What the tool last knew: the newest store snapshot or applied change set. */
  db: DriftSide;
  live: DriftSide;
  problems: { repo: SideProblem[]; live: SideProblem[] };
};

export type DriftLocale = {
  locale: string;
  fields: DriftField[];
  /** Where the store holds this localization: `live`, `editable` (the draft), both, or neither (a repository-only locale). Absent from an older server. */
  stores?: ('live' | 'editable')[];
  /** The store copy the values of `fields` were read from. */
  valuesFrom?: 'live' | 'editable';
  /** Required texts a person can fill that the store copy leaves empty (`description`, `keywords`, `support_url`). */
  emptyRequired?: string[];
};

/** Per app: compare the repository with the store (texts) and its graphics with the store's. Both default to false. */
export type AppListingSettings = { compareRepo: boolean; compareMedia: boolean };

export type ListingDrift = {
  appId: string;
  platform: Platform;
  /** Which store copy the live column shows. Null: nothing was read from the store yet. */
  channel: 'live' | 'editable' | null;
  /** What this answer compared. Absent from a server that predates the setting (read as: compared). */
  compare?: { repo: boolean; media: boolean };
  store: { readAt: number | null; error: string | null };
  repo: { readAt: number | null; ref: string | null; error: string | null };
  summary: Record<DriftStatus, number>;
  locales: DriftLocale[];
  /**
   * Categories, age rating, privacy choices URL, app details and media counts against the
   * repository (read-only, never pulled). Optional: a server from before sections does not send it.
   */
  sections?: SectionDrift[];
};

/** One section of the listing beyond the texts, as the store has it and as the repository can say it. */
export type SectionDrift = {
  name: ListingSectionName;
  /** The store's section; null: not read. */
  store: ListingSections[ListingSectionName] | null;
  storeObservedAt: number | null;
  /** The repository's section; null: not read, or its source cannot hold it. */
  repo: ListingSections[ListingSectionName] | null;
  repoObservedAt: number | null;
  compare: SectionCompare;
};

export type ListingHistoryEntry = {
  id: string;
  locale: string;
  field: string;
  channel: string;
  /** Null: the field was removed (or is absent). */
  value: string | null;
  source: ListingValueSource;
  sourceRef: string | null;
  observedAt: number;
  actor: { type: string; id: string } | null;
};

export type ListingHistoryPage = { items: ListingHistoryEntry[]; nextCursor: string | null };

export type LiveListingChannel = {
  channel: 'live' | 'editable';
  sourceRef: string | null;
  observedAt: number | null;
  locales: Record<string, Record<string, string>>;
  /** What the last read had beyond the texts. A section that is missing was not read. */
  sections?: ListingSections;
};

/** The scheduled listing read (KILN_LISTING_INTERVAL_MINUTES). */
export type ListingSchedule = {
  enabled: boolean;
  intervalMinutes: number;
  lastAttemptAt: number | null;
  /** Failed reads in a row. */
  failures: number;
  /** When the scheduler will read it next at the earliest; null: at its next pass (or off). */
  nextReadAt: number | null;
};

export type LiveListing = {
  appId: string;
  platform: Platform;
  readAt: number | null;
  error: string | null;
  /** What the connector noticed in the last read (a section it could not read, a limit it hit). */
  warnings?: string[];
  schedule?: ListingSchedule;
  channels: LiveListingChannel[];
};

/** One copy of the store listing for an intent (`StoreCopyView` of `@kiln/core`, as `GET .../listing/store` sends it). */
export type StoreCopyViewJson = {
  intent: 'shown' | 'editable' | 'live';
  codes: string[];
  channels: { live: boolean; editable: boolean };
  locales: {
    locale: string;
    from: 'live' | 'editable';
    held: ('live' | 'editable')[];
    fields: Record<string, string>;
  }[];
};

/** The app's base language and how it was decided (`defaultLocale` of `GET .../listing/store`). */
export type StoreDefaultLocale = {
  locale: string | null;
  /** What the store says (Google Play default language, the App Store primary locale); null: it does not say, or could not be read. */
  declared: string | null;
  source: 'declared' | 'english' | 'first' | null;
  reason: 'declared' | 'not_declared' | 'no_locales';
};

/** `GET /apps/:id/listing/store`: THE read of the store side of a listing (docs/api/listing.md). */
export type StoreListingView = {
  appId: string;
  platform: Platform;
  readAt: number | null;
  error: string | null;
  warnings: string[];
  schedule: ListingSchedule;
  channels: LiveListingChannel[];
  locales: string[];
  copies: { shown: StoreCopyViewJson; editable: StoreCopyViewJson; live: StoreCopyViewJson };
  defaultLocale: StoreDefaultLocale;
  drift: ListingDrift | null;
};

export type RepoRefreshResult = {
  ref: string;
  found: boolean;
  changed: number;
  removed: number;
  unchanged: number;
};

// ----- CI: workflows, runs and builds (docs/api/ci.md) ---------------------------------------

export type CiWorkflow = {
  id: string;
  name: string;
  /** The workflow file, for example `.github/workflows/ios.yml`. */
  path: string;
  /** GitHub's word: `active`, `disabled_manually`, ... Only `active` workflows can be dispatched. */
  state: string;
};

export type WorkflowInputSpec = {
  name: string;
  description?: string;
  required: boolean;
  /** Always text, as GitHub sends inputs. */
  default?: string;
  type: 'string' | 'boolean' | 'choice' | 'number' | 'environment';
  options?: string[];
};

export type WorkflowInputs = {
  workflow: CiWorkflow;
  ref: string;
  /** True when the file has a `workflow_dispatch` trigger, false when not, null when unknown. */
  dispatchable: boolean | null;
  /** False when the file could not be read: `inputs` is then empty and means nothing. */
  parsed: boolean;
  inputs: WorkflowInputSpec[];
  cached: boolean;
};

export type WorkflowRun = {
  /** GitHub's run id; `pending-...` for a dispatch whose run GitHub has not named yet. */
  id: string;
  repositoryId: string;
  appId: string | null;
  /** Every app this run builds (sorted; empty for none). Older servers send only `appId`. */
  appIds?: string[];
  workflow: string;
  workflowPath: string | null;
  title: string | null;
  /** GitHub's status verbatim (`queued`, `in_progress`, `completed`, ...) or `pending`; another provider's is put into these words. */
  status: string;
  conclusion: string | null;
  /** The CI provider (`github`, `eas-workflows`; `ciProviderMeta` in `@kiln/core`). Absent from older servers: GitHub. */
  provider?: string | undefined;
  /** True while the run is not finished. */
  active: boolean;
  headSha: string | null;
  /** First line of the commit message. */
  commitMessage: string | null;
  branch: string | null;
  event: string | null;
  runNumber: number | null;
  url: string | null;
  inputs: Record<string, string> | null;
  dispatchedBy: string | null;
  startedAt: number;
  updatedAt: number;
  syncedAt: number;
};

export type WorkflowRuns = {
  runs: WorkflowRun[];
  /** How many runs of this repository are not finished. */
  active: number;
  refreshed: boolean;
  refreshedAt: number | null;
};

export type DispatchResult = { dispatched: boolean; runKnown: boolean; run: WorkflowRun };

/** Where a run in progress is, read from its jobs. Null on a run that has not started or whose jobs were not read. */
export type RunProgress = {
  jobsTotal: number;
  jobsDone: number;
  job: string | null;
  step: string | null;
  stepsDone: number;
  stepsTotal: number;
  /** 0 to 1 over all the jobs. */
  fraction: number;
  readAt: number;
};

/** A run of the "running now" list: the run, where it is, who started it and how far it has got. */
export type ActiveRun = WorkflowRun & {
  repository: { id: string; owner: string; repo: string };
  actor: string | null;
  progress: RunProgress | null;
};

/** Why GitHub could not be read for a repository: a short fixed reason, never GitHub's text. */
export type ActiveRunsProblem = {
  repositoryId: string;
  reason: 'no_access' | 'rate_limited' | 'unavailable' | 'unsupported';
};

export type ActiveRuns = {
  runs: ActiveRun[];
  /** Finished in the last 24 hours, failed first. */
  recent: ActiveRun[];
  repositories: { id: string; owner: string; repo: string }[];
  problems: ActiveRunsProblem[];
  refreshedAt: number | null;
  /** False for a viewer: the stored runs, not read from GitHub just now. */
  live: boolean;
  cached: boolean;
};

export type RunJobStep = {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: number | null;
  completedAt: number | null;
};

export type RunJob = {
  id: string;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: number | null;
  completedAt: number | null;
  url: string | null;
  steps: RunJobStep[];
};

export type RunJobs = {
  runId: string;
  jobs: RunJob[];
  truncated: boolean;
  readAt: number | null;
  cached: boolean;
  /** False for a viewer: only what a member read lately. */
  live: boolean;
};

/** How sure a link is. A manual link and an exact matcher are `high`. */
export type LinkConfidence = 'high' | 'medium' | 'low';

/** What a tag or release link rests on: the name, the pattern, the commit and the reasoning. */
export type BuildLinkEvidence = {
  kind: 'tag' | 'release';
  tag: string;
  releaseName: string | null;
  pattern: string;
  /** The tag's commit (the version bump), not the run's head. */
  sha: string;
  parents: string[];
  committedAt: number | null;
  message: string | null;
  /** Whether the version in the name is the build's version; null when the name has no version. */
  versionMatch: boolean | null;
  runId: string | null;
  noRunReason: string | null;
  reason: string;
  confidence: LinkConfidence;
};

export type BuildLink = {
  /** `linked`: a run is known (or was). `tag`: a tag or release carries the number and no run was found. */
  state: 'linked' | 'tag';
  /** `manual`, the matcher (`dispatch_input`, `run_title`, ...), or `tag` / `release`. */
  source: string;
  confidence: LinkConfidence;
  evidence: BuildLinkEvidence | null;
  manual: boolean;
  reason: string;
  candidates: number;
  linkedAt: number | null;
  linkedBy: string | null;
  run: {
    id: string;
    workflow: string;
    title: string | null;
    status: string;
    conclusion: string | null;
    active: boolean;
    url: string | null;
    branch: string | null;
    startedAt: number;
    updatedAt: number;
  } | null;
  commit: { sha: string; shortSha: string; message: string | null; url: string | null } | null;
};

export type AppBuild = {
  platform: Platform;
  buildNumber: string;
  version: string;
  /** Play tracks that carry the build; empty on iOS. */
  tracks: string[];
  status: ReleaseState | null;
  rawState: string;
  uploadedAt: number | null;
  syncedAt: number;
  /** `tag`: a tag or release carries the number, but no run was found ("Tag found"). */
  linkState: 'linked' | 'tag' | 'unlinked';
  link: BuildLink | null;
  /** For an unlinked build: why the last search found nothing. */
  diagnostic: BuildDiagnostic | null;
};

export type BuildDiagnostic = { code: string; message: string };

/** What the last search of tags and releases saw: why a build may be unlinked. */
export type BuildDiagnostics = {
  /** When tags were last searched for this repository; null when never. */
  scannedAt: number | null;
  scanOk: boolean | null;
  scanError: string | null;
  patterns: {
    tags: string[];
    releases: string[];
    prefix: string;
    workflow: string | null;
    usingDefaults: boolean;
    source: 'app' | 'repository' | 'defaults';
  };
  tags: { seen: number; truncated: boolean; sample: string[]; targeted: string[] } | null;
  releases: { seen: number; truncated: boolean; error: string | null } | null;
  newestRelease: { name: string | null; tag: string; at: number | null } | null;
  /** Names that fit a pattern, and the one with the highest number for this app's platform. */
  fitting: number;
  newestFit: { name: string; buildNumber: string } | null;
  runs: { stored: number; newestAt: number | null };
  canReadTags: boolean;
};

export type AppBuilds = {
  repository: { id: string; owner: string; repo: string } | null;
  matchers: { id: string; description: string }[];
  builds: AppBuild[];
  /** Null for an app without a repository. */
  diagnostics: BuildDiagnostics | null;
};

/** The answer of "Re-run matching": the builds again, and what the search did. */
export type RematchedBuilds = AppBuilds & {
  rematch: { scanned: boolean; written: number; error: string | null };
};

/** How a team's tags and releases carry the build number (docs/api/ci.md). */
export type BuildConventionValues = {
  tagPatterns: string[];
  releasePatterns: string[];
  prefix: string;
  workflow: string | null;
};

export type StoredBuildConventions = BuildConventionValues & {
  /** The app this row is for, or null for the whole repository. */
  appId: string | null;
  updatedBy: string;
  updatedAt: number;
};

export type BuildConventionsView = {
  repositoryId: string;
  appId: string | null;
  /** What is stored for this scope; null when nothing is (the defaults or the repository's apply). */
  stored: StoredBuildConventions | null;
  /** The repository-wide convention that is stored, when the view is for an app. */
  repository: StoredBuildConventions | null;
  /** What matching really uses: the stored values with the defaults filled in. */
  effective: BuildConventionValues & {
    usingDefaultTags: boolean;
    usingDefaultReleases: boolean;
    source: 'app' | 'repository' | 'defaults';
  };
  defaults: { tagPatterns: string[]; releasePatterns: string[] };
};

/** The tag and release names of a repository, as read from GitHub now (for the pattern preview). */
export type RepositoryTags = {
  tags: { name: string; sha: string }[];
  releases: { name: string | null; tagName: string; draft: boolean; publishedAt: number | null }[];
  tagsTruncated: boolean;
  releasesTruncated: boolean;
  releasesError: string | null;
  readAt: number;
};

export type ChangedCommit = {
  sha: string;
  shortSha: string;
  title: string;
  message: string;
  author: string | null;
  date: number | null;
  url: string | null;
};

export type BuildChanges = {
  platform: Platform;
  base: { buildNumber: string; version: string; sha: string; shortSha: string };
  head: { buildNumber: string; version: string; sha: string; shortSha: string };
  status: string;
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  /** More commits than `commits` holds: the oldest were left out. */
  truncated: boolean;
  url: string | null;
  /** Newest first. */
  commits: ChangedCommit[];
};

// ----- API tokens, events and webhooks -------------------------------------------------------------

export type ApiTokenStatus = 'active' | 'revoked' | 'expired';

/** A token as listed. The token itself is shown once, when it is made, and never again. */
export type ApiToken = {
  id: string;
  name: string;
  /** `kiln_` and six more characters, to recognise it. */
  prefix: string;
  role: 'viewer' | 'member' | 'admin';
  /** Null: all apps. */
  appIds: string[] | null;
  /** Null: everything the role allows. */
  actions: string[] | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  revokedAt: number | null;
  createdAt: number;
  createdBy: { id: string; name: string | null };
  status: ApiTokenStatus;
};

export type CreatedApiToken = { token: string; summary: ApiToken };

export type WebhookEndpoint = {
  id: string;
  url: string;
  description: string | null;
  /** Event types, or `*` for all of them. */
  eventTypes: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastDelivery: { status: string; at: number; responseCode: number | null } | null;
};

/** The secret is in the response to creating a webhook or rotating its secret, and nowhere else. */
export type CreatedWebhook = { webhook: WebhookEndpoint; secret: string };

export type WebhookDeliveryStatus = 'pending' | 'retrying' | 'success' | 'failed';

export type WebhookDelivery = {
  id: string;
  endpointId: string;
  /** Null for a test. */
  eventId: number | null;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  responseCode: number | null;
  responseBody: string | null;
  error: string | null;
  /** The first delivery this one sends again. */
  redeliveryOf: string | null;
  createdAt: number;
  deliveredAt: number | null;
};

// ---------------------------------------------------------------------------------------------
// Pulling the live store listing into the repository as a draft change set (docs/api/listing.md).
// The store is only read; the draft is reviewed, approved and applied like any change set.

/** Why a field is pulled. The last two are fields the repository does not have yet. */
export type PullStatus = 'store-ahead' | 'diverged' | 'missing-in-repo' | 'new-locale';

export type PullChange = {
  /** The locale as the store has it. */
  locale: string;
  /** The folder (or Expo key) it is written to. */
  repoLocale: string;
  field: string;
  label: string;
  status: PullStatus;
  /** The repository's value now, or null. */
  before: string | null;
  after: string;
  /** The locale folder does not exist yet and is created. */
  newLocale: boolean;
};

export type PullSkipReason =
  | 'repo_ahead'
  | 'missing_in_store'
  | 'identical'
  | 'over_limit'
  | 'locale_not_in_repo'
  | 'locale_ambiguous'
  | 'locale_invalid'
  | 'locale_unsupported'
  | 'locale_conflict';

export type PullSkip = {
  locale: string;
  repoLocale?: string;
  /** Absent: the whole locale was skipped. */
  field?: string;
  reason: PullSkipReason;
  message: string;
};

export type PullLocaleMapping = {
  locale: string;
  repoLocale: string;
  how: 'exact' | 'normalized' | 'equivalent' | 'new';
};

export type PullTarget = {
  repositoryId: string;
  /** `owner/repo`. */
  repository: string;
  branch: string;
  source: ListingSourceKind;
  /** The Expo store config file, or the fastlane metadata folder. */
  path: string;
  selected: {
    id: string | null;
    origin: 'custom' | 'detected' | 'folders' | 'default';
    label: string;
  };
};

export type PullResult = {
  /** Null when nothing differs in a way that can be pulled. */
  changeSet: ChangeSetView | null;
  channel: 'live' | 'editable';
  store: { readAt: number | null; error: string | null; refreshed: boolean };
  target: PullTarget;
  changes: PullChange[];
  skipped: PullSkip[];
  problems: ListingProblem[];
  locales: PullLocaleMapping[];
  warnings: string[];
  /** Why there is no change set. */
  explanation?: string;
};

/** What to send. `items` are exact locale and field pairs; without them every field that can be pulled is. */
export type PullRequestBody = {
  channel?: 'live' | 'editable';
  locales?: string[];
  fields?: string[];
  items?: { locale: string; field: string }[];
  addLocales?: boolean;
  summary?: string;
  refresh?: boolean;
} & ListingSelection;

/** A place the listing could be, as `target_required` lists them. */
export type PullCandidate = {
  id: string;
  origin: 'detected' | 'custom';
  label: string;
  app: string | null;
  roots: { appStore: string | null; googlePlay: string | null };
};

// ---------------------------------------------------------------------------------------------
// Store assets of a repository (docs/api/assets.md). Read-only.

export type AssetSourceKind = 'local_clone' | 'github_clone' | 'github_api';
export type AssetReadState = 'read' | 'not_read' | 'too_large' | 'unreadable';

export type AssetItem = {
  path: string;
  /** A locale folder name, `default`, or an empty string for the icon of the project. */
  locale: string;
  kind: AssetKind;
  /** A display id or a Play device id; null when it could not be told. */
  device: string | null;
  deviceLabel: string;
  /** 1-based, by file name, within the same locale, kind and device. */
  order: number;
  bytes: number | null;
  width: number | null;
  height: number | null;
  format: 'png' | 'jpeg' | 'webp' | 'gif' | 'video' | null;
  hasAlpha: boolean | null;
  /** The git blob id: identity of the bytes. */
  oid: string | null;
  read: AssetReadState;
  origin: 'store' | 'project';
};

export type AssetIndex = {
  appId: string;
  platform: Platform;
  store: AssetStore;
  repository: { id: string; name: string } | null;
  /** `no_repository`: nothing is linked. `ok`: the repository was read (it may hold no media). */
  status: 'ok' | 'no_repository';
  source: { kind: AssetSourceKind; label: string; fast: boolean } | null;
  /** The commit that was read; the file URLs carry it. */
  commit: string | null;
  readAt: number | null;
  target: {
    id: string | null;
    label: string;
    roots: { appStore: string | null; googlePlay: string | null };
  } | null;
  folders: { screenshots: string[]; previews: string[]; androidImages: string | null };
  limits: {
    maxFiles: number;
    maxTransferBytes: number;
    headBytes: number;
    maxFileBytes: number;
    maxServedBytes: number;
  };
  partial: { partial: boolean; reasons: string[]; skipped: number };
  totals: {
    assets: number;
    read: number;
    bytes: number;
    errors: number;
    warnings: number;
    infos: number;
    locales: number;
  };
  locales: string[];
  devices: { id: string; label: string }[];
  sets: AssetSet[];
  assets: AssetItem[];
  problems: AssetProblem[];
  notes: string[];
  specs: {
    basis: string;
    sources: Record<string, string>;
    unverified: { id: string; text: string }[];
  };
  /** Reserved, always null: the store's counts come from the store view (`storeSideOf` of `@kiln/core`, in the web store of the store's images). */
  storeSide: StoreSide | null;
  /** The index came from the cache of the server. */
  cached?: boolean;
};

// ---------------------------------------------------------------------------------------------
// The EAS configuration (eas.json) of an app's repository: `GET /apps/{appId}/eas-config` (docs/api/eas-config.md, lib/eas/eas-config.ts).

export type EasSeverity = 'error' | 'warning' | 'info';

export type EasFinding = {
  /** A stable code such as `extends_cycle`. */
  code: string;
  severity: EasSeverity;
  scope: 'file' | 'cli' | 'build' | 'submit' | 'app';
  /** One sentence. Names keys and profiles, never a value of `env`. */
  message: string;
  profile?: string | undefined;
  key?: string | undefined;
};

/** The build options of a profile, or of its `ios` / `android` section with the profile's own values under it. */
export type EasBuildTarget = {
  distribution: string | null;
  channel: string | null;
  developmentClient: boolean | null;
  autoIncrement: boolean | string | null;
  resourceClass: string | null;
  image: string | null;
  buildType: string | null;
  gradleCommand: string | null;
  simulator: boolean | null;
  buildConfiguration: string | null;
  scheme: string | null;
};

export type EasBuildProfile = EasBuildTarget & {
  name: string;
  extends: string | null;
  /** This profile, then each profile it extends. */
  extendsChain: string[];
  node: string | null;
  environment: string | null;
  credentialsSource: string | null;
  releaseChannel: string | null;
  /** Names only, never the values. */
  envNames: string[];
  ios: EasBuildTarget | null;
  android: EasBuildTarget | null;
  unknownKeys: string[];
};

export type EasSubmitIos = {
  ascAppId: string | null;
  appleTeamId: string | null;
  sku: string | null;
  language: string | null;
  companyName: string | null;
  appName: string | null;
  bundleIdentifier: string | null;
  ascApiKeyPath: string | null;
  ascApiKeyId: string | null;
  ascApiKeyIssuerId: string | null;
  hasAppleId: boolean;
  metadataPath: string | null;
  groups: string[];
};

export type EasSubmitAndroid = {
  track: string | null;
  releaseStatus: string | null;
  rollout: number | null;
  changesNotSentForReview: boolean | null;
  serviceAccountKeyPath: string | null;
  applicationId: string | null;
};

export type EasSubmitProfile = {
  name: string;
  extends: string | null;
  extendsChain: string[];
  ios: EasSubmitIos | null;
  android: EasSubmitAndroid | null;
  unknownKeys: string[];
};

export type EasConfig = {
  cli: {
    version: string | null;
    requireCommit: boolean | null;
    appVersionSource: 'local' | 'remote' | null;
    appVersionSourceEffective: 'local' | 'remote';
  };
  build: EasBuildProfile[];
  submit: EasSubmitProfile[];
  unknownKeys: string[];
  truncated: boolean;
};

export type EasRuntimeVersion =
  | { kind: 'string'; value: string }
  | { kind: 'policy'; policy: string };

export type ExpoAppSummary = {
  path: string | null;
  dynamicPath: string | null;
  unreadable: boolean;
  version: string | null;
  runtimeVersion: EasRuntimeVersion | null;
  iosRuntimeVersion: EasRuntimeVersion | null;
  androidRuntimeVersion: EasRuntimeVersion | null;
  updatesUrl: string | null;
  updatesEnabled: boolean | null;
  easProjectId: string | null;
  iosBundleIdentifier: string | null;
  androidPackage: string | null;
  iosBuildNumber: string | null;
  androidVersionCode: number | null;
  /** Whether expo-updates is configured as far as the JSON says; null when that cannot be told. */
  updatesConfigured: boolean | null;
};

export type EasConfigView = {
  app: { id: string; name: string; platform: Platform; identifier: string };
  repository: { id: string; owner: string; repo: string; localOnly: boolean } | null;
  branch: string | null;
  /** The commit that was read; null when only the branch could be named. */
  commit: string | null;
  readAt: number;
  found: boolean;
  /** Why there is nothing to show: not an error. */
  reason: { code: 'no_repository' | 'no_eas_json' | 'unreadable'; message: string } | null;
  nested: string[];
  path: string | null;
  /** Null when there is no eas.json, or it is not valid JSON (see `findings`). */
  config: EasConfig | null;
  expoApp: ExpoAppSummary | null;
  findings: EasFinding[];
};

// ----- In-app purchases and subscriptions (docs/api/products.md, docs/adr/0034-in-app-products.md) -----------------

export type ProductKind = 'consumable' | 'non_consumable' | 'subscription';
export type ProductState =
  | 'draft'
  | 'in_review'
  | 'action_needed'
  | 'active'
  | 'inactive'
  | 'removed'
  | 'unknown';

/** A price as the store has it. `amount` is in minor units, as a string of digits (`"499"` is 4.99 USD); `display` is for a person. */
export type ProductPrice = {
  /** Google Play: the base plan or purchase option. Apple: null. */
  planId: string | null;
  territory: string;
  currency: string;
  amount: string;
  display: string;
};

export type ProductSummary = {
  productId: string;
  kind: ProductKind;
  referenceName: string;
  state: ProductState;
  /** The store's own state, verbatim. */
  rawState: string | null;
  group: string | null;
  period: string | null;
  /** The display name of one locale (`en-US` when there is one). */
  name: string | null;
  locales: string[];
  price: ProductPrice | null;
  territoryCount: number;
  syncedAt: number;
};

export type ProductDetail = ProductSummary & {
  baseTerritory: string | null;
  localizations: { locale: string; name: string; description: string }[];
  prices: ProductPrice[];
  availability: { territories: string[]; availableInNewTerritories: boolean | null } | null;
  plans: { id: string; state: string; period: string | null }[];
  offers: { id: string; planId: string; state: string }[];
};

export type ProductSyncStatus = {
  lastAttemptAt: number | null;
  lastSyncedAt: number | null;
  lastError: string | null;
  failures: number;
  productCount: number;
  /** False when the last sync stopped at a cap: the list may not be everything the store has. */
  complete: boolean;
  warnings: string[];
};

export type ProductAppRef = { id: string; name: string; platform: Platform; store: string };

export type ProductsView = {
  app: ProductAppRef;
  supported: boolean;
  products: ProductSummary[];
  /** Null before the first sync. */
  sync: ProductSyncStatus | null;
  write: { enabled: boolean; envName: string };
  /** Price changes (docs/adr/0062-price-writes.md): both switches, the guard rails and what is staged for the app. */
  priceWrite: PriceWriteView;
};

export type PriceSubscriberRule = 'preserve' | 'apply' | 'opt_in' | 'opt_out' | 'not_applicable';
export type PriceAck = 'large_change' | 'large_absolute' | 'existing_subscribers';

/** One staged price change as the server shows it: amounts are minor units as text; currencies are never added together. */
export type StagedPriceChange = {
  id: string;
  productId: string;
  planId: string | null;
  store: string;
  kind: ProductKind;
  effectiveDate: string | null;
  existingSubscribers: PriceSubscriberRule;
  acknowledgements: PriceAck[];
  lines: {
    territory: string;
    currency: string;
    before: string;
    after: string;
    percentBp: number | null;
    direction: 'increase' | 'decrease' | 'same';
    pricePointId: string | null;
  }[];
  currencies: string[];
  largestBp: number;
  createdAt: number;
  createdBy: string;
  version: string;
};

export type PriceWriteView = {
  /** Both the server switch and the workspace setting are on. */
  enabled: boolean;
  envName: string;
  workspaceEnabled: boolean;
  reason: 'server_switch' | 'workspace_setting' | null;
  limits: { relativeChangePercent: number; absoluteChangeMajor: number; maxTerritories: number };
  staged: StagedPriceChange[];
};

export type PricePointOption = { id: string; territory: string; currency: string; amount: string };
export type PriceIssueView = {
  code: string;
  territory?: string;
  detail?: { acks?: PriceAck[]; nearest?: PricePointOption[]; expected?: string; actual?: string };
};
export type ConvertedPrice = {
  territory: string;
  currency: string;
  amount: string;
  current: string | null;
};

export type PriceStageRequest = {
  planId: string | null;
  lines: { territory: string; newAmount: string; pricePointId?: string }[];
  effectiveDate: string | null;
  existingSubscribers: PriceSubscriberRule;
  acknowledgements: PriceAck[];
  seenSyncedAt: number;
};

export type PriceDryRunItem = {
  id: string;
  productId: string;
  summary: { currencies: string[]; largestBp: number; increases: number; decreases: number };
  issues: PriceIssueView[];
  preview: {
    mode: 'store' | 'local';
    lines: { territory: string; changeType?: string; note?: string }[];
    requests: { method: string; path: string; summary: string }[];
  } | null;
  error: { code: string; message: string } | null;
};

export type ProductDetailView = {
  app: ProductAppRef;
  product: ProductDetail;
  sync: ProductSyncStatus | null;
};

export type ProductSyncResult = {
  sync: {
    app: ProductAppRef;
    products: number;
    complete: boolean;
    warnings: string[];
    syncedAt: number;
  };
  /** The second step of the sync, the RevenueCat read: null when the app has no RevenueCat link. A failure of it never fails the store step. */
  revenuecat?: RevenueCatStep | null | undefined;
};

export type ProductTexts = { name: string; description: string };

export type ProductLocalizationPreview = {
  app: ProductAppRef;
  product: { productId: string; kind: ProductKind; referenceName: string };
  locale: string;
  current: ProductTexts;
  proposed: ProductTexts;
  changes: { name: boolean; description: boolean };
  unchanged: boolean;
  previewHash: string;
  warnings: string[];
  readAt: number;
};

export type ProductLocalizationResult = {
  app: ProductAppRef;
  product: { productId: string; kind: ProductKind; referenceName: string };
  locale: string;
  before: ProductTexts;
  after: ProductTexts;
  changes: { name: boolean; description: boolean };
  confirmedByReread: boolean;
  appliedAt: number;
  note: string;
};

/** Reviews of followed App Store competitors (docs/api/competitor-reviews.md). Apple only; no author is kept. */
export type CompetitorReviewStats = {
  competitorId: string;
  name: string;
  store: 'app_store' | 'google_play';
  country: string;
  state: 'ok' | 'unavailable';
  reason?: 'play_has_no_review_api';
  checkedAt: number | null;
  count: number;
  average: number | null;
  trend: { earlier: number | null; recent: number | null };
  stars: number[];
  latest: {
    id: string;
    rating: number;
    title: string;
    text: string;
    version: string | null;
    at: number;
  }[];
};

export type CompetitorReviewsView = {
  days: number;
  competitors: CompetitorReviewStats[];
  own: {
    count: number;
    average: number | null;
    trend: { earlier: number | null; recent: number | null };
  } | null;
  retentionDays: number;
  source: string;
  notice: string;
};

export type CompetitorReviewsRefresh = {
  competitorId: string;
  state: 'read' | 'recent';
  fetched: number;
  stored: number;
  checkedAt: number;
};
