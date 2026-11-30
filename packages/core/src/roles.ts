/**
 * Workspace roles and what each may do. One table, so the API, the UI and the V2 assistant's
 * scoped tokens all ask the same question.
 */
export const roles = ['owner', 'admin', 'member', 'viewer'] as const;
export type Role = (typeof roles)[number];

export const actions = [
  'workspace.read',
  'audit.read',
  'credentials.read',
  'credentials.write',
  'members.read',
  'members.manage',
  'repositories.read',
  'repositories.write',
  'repositories.scan',
  'changesets.write',
  'changesets.approve',
  'apps.read',
  'apps.write',
  'apps.sync',
  'listing.read',
  'ci.dispatch',
  'builds.read',
  'builds.download',
  'builds.share',
  'plans.read',
  'plans.write',
  'releases.rollout',
  'store.push_draft',
  'store.submit',
  'store.release',
  'store.publish',
  'reviews.read',
  'reviews.sync',
  'reviews.triage',
  'reviews.reply',
  'reviews.translate',
  'settings.read',
  'settings.write',
  'tokens.read',
  'tokens.manage',
  'webhooks.read',
  'webhooks.manage',
  // Chat integrations (docs/adr/0047-chat-integrations.md): the Slack and Teams destinations hold a secret URL, so owner and admin only, never a token.
  'chat.read',
  'chat.manage',
  'events.read',
  'aso.read',
  'aso.write',
  'aso.manage',
  'ai.use',
  'ai.manage',
  'analytics.read',
  'analytics.manage',
  // Alerts (docs/alerts.md): read your own inbox and the catalog; change your own preferences; set the workspace defaults.
  'alerts.read',
  'alerts.write',
  'alerts.manage',
  // Custom sources of an app's Lifecycle (docs/adr/0078-custom-sources.md): `sources.write` makes, changes and removes them and edits their marks by hand;
  // `marks.ingest` ONLY pushes marks into a source that takes them (a webhook, Zapier, n8n): the narrow scope a token can be given for that and nothing else.
  'sources.write',
  'marks.ingest',
  // In-app purchases and subscriptions (docs/adr/0034-in-app-products.md): reading them needs `apps.read`, syncing `apps.sync`;
  // editing a localized display name or description in the store needs this (owner and admin, explicit-only for tokens).
  'monetization.write',
  // Changing the PRICE of an in-app purchase or subscription (docs/adr/0062-price-writes.md): stage and send. Separate from `monetization.write`
  // so a text editor is never a price editor; owner and admin, explicit-only for tokens.
  'monetization.price',
] as const;
export type Action = (typeof actions)[number];

const allowed: Record<Role, readonly Action[]> = {
  owner: actions,
  admin: actions,
  member: [
    'workspace.read',
    'audit.read',
    'credentials.read',
    'members.read',
    'repositories.read',
    'repositories.scan',
    'changesets.write',
    'apps.read',
    'apps.sync',
    'listing.read',
    'ci.dispatch',
    'builds.read',
    'builds.download',
    'plans.read',
    'plans.write',
    'reviews.read',
    'reviews.sync',
    'reviews.triage',
    'reviews.translate',
    'settings.read',
    'events.read',
    'aso.read',
    'aso.write',
    'ai.use',
    'analytics.read',
    'alerts.read',
    'alerts.write',
    'sources.write',
    'marks.ingest',
  ],
  viewer: [
    'workspace.read',
    'repositories.read',
    'apps.read',
    'listing.read',
    'plans.read',
    'reviews.read',
    'events.read',
    'aso.read',
    'analytics.read',
    'alerts.read',
  ],
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (roles as readonly string[]).includes(value);
}

export function can(role: Role, action: Action): boolean {
  return allowed[role].includes(action);
}

// ---------------------------------------------------------------------------------------------
// API tokens
//
// A token acts for the person who made it, so it can never do more than they can. On top of the
// role it adds three limits: a role ceiling that is never `owner`, an optional list of actions,
// and a list of things tokens may not do at all however they are made.

/** The ceilings a token can have, lowest first. Never `owner`. */
export const tokenRoles = ['viewer', 'member', 'admin'] as const;
export type TokenRole = (typeof tokenRoles)[number];

/** What no token can do: manage tokens, people or credential values, or read or change webhooks. */
export const tokenForbiddenActions: readonly Action[] = [
  'tokens.read',
  'tokens.manage',
  'members.manage',
  'credentials.write',
  'webhooks.read',
  'webhooks.manage',
  'chat.read',
  'chat.manage',
];

/** The actions a token may be given, in the order of `actions`. */
export const tokenActions: readonly Action[] = actions.filter(
  (a) => !tokenForbiddenActions.includes(a),
);

/**
 * Actions that change what a store shows to customers, in the organisation's name: publish a reply
 * (`reviews.reply`) or change a live rollout (`releases.rollout`: staged rollout share, halt, resume,
 * release to everyone) or write listing text and graphics into a store as a draft
 * (`store.push_draft`, docs/adr/0009-staged-store-drafts.md) or submit the editable version for store review
 * (`store.submit`, docs/adr/0010-store-submit.md) or RELEASE an approved version to users / start a Google Play release
 * (`store.release`, docs/adr/0014-release-management.md) or run several of those steps in ONE confirmed batch
 * (`store.publish`, docs/adr/0015-pending-and-batch-publish.md; it never replaces the right of any step in the batch)
 * or hand a build to Google Play's internal app sharing (`builds.share`, docs/adr/0020-play-internal-sharing.md: uploads the binary to
 * Google and returns an install link)
 * or SEND the text of a workspace's data to an AI provider and spend its token budget (`ai.use`) or change which provider
 * gets it (`ai.manage`, docs/adr/0016-ai-foundation.md) or change the localized display name or description of an in-app purchase
 * or subscription in a store (`monetization.write`, docs/adr/0034-in-app-products.md). A token gets one only when its list of actions names it: a token with no list
 * ("everything the ceiling allows") never does, so widening an old token's role cannot start
 * answering customers or moving a rollout.
 */
export const tokenExplicitOnlyActions: readonly Action[] = [
  'reviews.reply',
  'releases.rollout',
  'store.push_draft',
  'store.submit',
  'store.release',
  'store.publish',
  'ai.use',
  'ai.manage',
  'analytics.manage',
  'builds.download',
  'builds.share',
  'alerts.manage',
  'monetization.write',
  'monetization.price',
  // Adds data to an app's Lifecycle from outside: a token gets it only when its list names it.
  'marks.ingest',
];

export function isTokenRole(value: unknown): value is TokenRole {
  return typeof value === 'string' && (tokenRoles as readonly string[]).includes(value);
}

const rank: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** The lower of two roles: what a token with ceiling `a` held by a person with role `b` may do. */
export function lowerRole(a: Role, b: Role): Role {
  return rank[a] <= rank[b] ? a : b;
}

/**
 * Whether a token may do `action`: the role ceiling allows it (`can`), no token may ever do it
 * (`tokenForbiddenActions`), and when the token has a list of actions, it is on the list.
 * `allowlist` null means "everything the ceiling allows".
 */
export function canToken(
  ceiling: Role,
  allowlist: readonly Action[] | null,
  action: Action,
): boolean {
  if (tokenForbiddenActions.includes(action)) return false;
  if (!can(ceiling, action)) return false;
  if (allowlist === null) return !tokenExplicitOnlyActions.includes(action);
  return allowlist.includes(action);
}
