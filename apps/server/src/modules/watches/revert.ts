import { addDays, dayToMs, offersRevert, REVERTABLE_KINDS, SECTION_LOCALE } from '@kiln/core';
import type { Database } from '@kiln/db';
import { getApp } from '../../services/apps.ts';
import { recordAudit } from '../../services/audit.ts';
import { type Failure, failure } from '../../services/repositories.ts';
import { type StagedContext, stageText } from '../publish/staged-changes.ts';
import { type LoadedWatch, loadWatches } from './store.ts';

/**
 * "Prepare a revert" (docs/adr/0077-watches.md): for a watch whose vitals moved the wrong way after a change that Kiln holds an earlier text of, the listing texts
 * that the live listing changed to around the live day are put back into the pending cart as DRAFTS of their earlier value (the value Kiln itself saw live
 * before). Nothing is published: the cart's own review, switches, step-up and publish apply, and a person can discard it. Only listing text has such a state: graphics
 * (Kiln keeps files by reference to a repository commit, not the earlier set that was live), releases, rollout steps and notes have none, so they get no button.
 */

/** From a day before the live day to three days after it: the live listing is read by a sync, so the change is seen a little after it happened. */
const BEFORE_DAYS = 1;
const AFTER_DAYS = 3;
export const MAX_REVERT_ITEMS = 40;

export type RevertItem = { locale: string; field: string; value: string };

/**
 * The texts whose live value changed in the window around the live day, with the value they had before (never empty: an empty text is not staged). Read from the
 * listing history Kiln already keeps (a snapshot is stored only when the live value changed).
 */
export async function revertCandidates(
  db: Database,
  watch: Pick<LoadedWatch, 'workspaceId' | 'appId' | 'liveDay' | 'subjects'>,
): Promise<RevertItem[]> {
  if (
    watch.liveDay === null ||
    !watch.subjects.some((s) => REVERTABLE_KINDS.indexOf(s.kind) !== -1)
  )
    return [];
  const from = dayToMs(addDays(watch.liveDay, -BEFORE_DAYS));
  const to = dayToMs(addDays(watch.liveDay, AFTER_DAYS + 1));
  const rows = await db.query(
    `SELECT locale, field, value, observed_at FROM listing_snapshots
      WHERE workspace_id = ? AND app_id = ? AND channel = 'live' AND source = 'store' AND locale <> ? AND observed_at < ?
      ORDER BY locale, field, observed_at LIMIT 5000`,
    [watch.workspaceId, watch.appId, SECTION_LOCALE, to],
  );
  const last = new Map<string, { value: string | null; at: number }>();
  const out: RevertItem[] = [];
  const done = new Set<string>();
  for (const r of rows) {
    const key = `${String(r.locale)}\u0000${String(r.field)}`;
    const at = Number(r.observed_at);
    const before = last.get(key);
    if (
      before &&
      at >= from &&
      !done.has(key) &&
      before.value !== null &&
      before.value.trim() !== ''
    ) {
      out.push({ locale: String(r.locale), field: String(r.field), value: before.value });
      done.add(key);
    }
    last.set(key, { value: r.value === null ? null : String(r.value), at });
  }
  return out.slice(0, MAX_REVERT_ITEMS);
}

/** What the screen may say before the button is pressed: which locales and fields would be staged (no text). Empty: no button. */
export async function revertPreview(db: Database, watch: LoadedWatch) {
  const last = watch.checkpoints[watch.checkpoints.length - 1];
  if (
    !last ||
    !offersRevert(
      { metrics: last.metrics },
      watch.subjects.map((s) => s.kind),
    )
  )
    return { available: false as const, items: [] as { locale: string; field: string }[] };
  const items = await revertCandidates(db, watch);
  return {
    available: items.length > 0,
    items: items.map((i) => ({ locale: i.locale, field: i.field })),
  };
}

export type RevertResult =
  | {
      ok: true;
      staged: number;
      failed: { locale: string; field: string; error: string }[];
    }
  | Failure;

/** Stages the earlier texts as drafts in the pending cart. Never publishes. A text that cannot be staged (a field a push cannot write, a locked version) is reported. */
export async function prepareRevert(
  ctx: StagedContext,
  input: {
    workspaceId: string;
    id: string;
    actor: { type: 'user'; id: string };
    appIds?: readonly string[] | null | undefined;
  },
): Promise<RevertResult> {
  const [watch] = await loadWatches(ctx.db, input.workspaceId, { id: input.id });
  if (!watch || (input.appIds && input.appIds.indexOf(watch.appId) === -1))
    return failure(404, 'not_found');
  const app = await getApp(ctx.db, input.workspaceId, watch.appId);
  if (!app) return failure(404, 'not_found');
  const preview = await revertPreview(ctx.db, watch);
  if (!preview.available)
    return failure(
      409,
      'no_revert',
      'Kiln holds no earlier state it could restore for this change.',
      {
        code: 'watches.noRevert',
      },
    );
  const items = await revertCandidates(ctx.db, watch);
  let staged = 0;
  let locked: Failure | null = null;
  const failed: { locale: string; field: string; error: string }[] = [];
  for (const item of items) {
    const done = await stageText(ctx, {
      workspaceId: input.workspaceId,
      appId: watch.appId,
      locale: item.locale,
      field: item.field,
      from: 'local',
      value: item.value,
      actor: input.actor,
    });
    if (done.ok) staged += 1;
    else {
      if (done.body.error === 'metadata_locked') locked = done;
      failed.push({
        locale: item.locale,
        field: item.field,
        error: String(done.body.error ?? 'failed'),
      });
    }
  }
  // Every text refused because the version is locked: say so as the answer (the same 409 staging gives), nothing was staged.
  if (staged === 0 && locked) return locked;
  await recordAudit(ctx.db, {
    workspaceId: input.workspaceId,
    actor: input.actor,
    action: 'watch.revert_prepared',
    target: { type: 'app', id: watch.appId },
    detail: { watchId: watch.id, staged, failed: failed.length },
    at: ctx.now(),
  });
  return { ok: true, staged, failed };
}
