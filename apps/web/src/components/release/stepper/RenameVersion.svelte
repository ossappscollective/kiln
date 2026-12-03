<!--
  RenameVersion: "This version is named 2.0.0, but the build you chose is 2.0.1" and one button, "Rename the version to 2.0.1". For an
  App Store version that can still be edited: the number of a draft made by mistake is changed in place instead of left behind with a
  build of another number. A REVERSIBLE draft write (it can be renamed again), so there is no typed phrase: a click previews (a store
  read), then renames once with the preview's hash, inside `confirmed(...)` so a workspace that covers the action with a step-up asks for
  the person's confirmation. Never retried by this app. Drawn for admin and up (`store.push_draft`) while the server's draft-write switch
  is on; otherwise nothing is drawn (the mismatch is not an error). docs/api/store-version.md, docs/adr/0031-create-app-store-version.md.
  Props: api, workspaceId, role, app ({ id, platform }), current (the name of the version now), wanted (the version of the build),
  onread (read the stepper's store state again after a rename).
-->
<script lang="ts">
  import { can, type Role } from '@kiln/core';
  import { announcePublished } from '../../../lib/app-page.ts';
  import type { Api } from '../../../lib/api.ts';
  import { appStateStore } from '../../../lib/app-state/app-state-store.svelte.ts';
  import { stagedStore } from '../../../lib/app-state/pending-facade.ts';
  import { invalidate } from '../../../lib/facts/invalidate.ts';
  import { t } from '../../../lib/i18n/t.ts';
  import { confirmed } from '../../../lib/step-up-prompt.svelte.ts';
  import { blockingText, classifyRenameFailure } from '../../../lib/store-version.ts';
  import type { AppSummary } from '../../../lib/types.ts';
  import { toast } from '../../../lib/toast.svelte.ts';
  import Button from '../../ui/Button.svelte';
  import PublishingNote from '../../publish/PublishingNote.svelte';

  let {
    api,
    workspaceId,
    role,
    app,
    current,
    wanted,
    onread,
  }: {
    api: Api;
    workspaceId: string;
    role: Role;
    app: AppSummary;
    current: string;
    wanted: string;
    onread: () => void;
  } = $props();

  const mayRename = $derived(can(role, 'store.push_draft'));
  const config = $derived(stagedStore.config(workspaceId));
  const off = $derived(config !== null && !config.enabled);
  const verdict = $derived(appStateStore.verdict(workspaceId, role, app, 'create_version'));

  let busy = $state(false);
  let problem = $state('');
  let announcement = $state('');

  $effect(() => {
    void stagedStore.loadConfig(api, workspaceId);
  });

  async function rename() {
    if (busy || !verdict.enabled) return;
    const name = wanted;
    busy = true;
    problem = '';
    announcement = '';
    try {
      const looked = await api.previewRenameStoreVersion(workspaceId, app.id, { versionString: name });
      const preview = looked.preview;
      if (!preview.checks.canRename || preview.confirmHash === null) {
        problem = t('release-store:rename.nothingChanged', { message: blockingText(preview.checks.blocking) });
        return;
      }
      const body = { versionString: name, confirmHash: preview.confirmHash };
      // The only call that writes to the store. Sent once per click, with the hash of the preview.
      const done = await confirmed((grant) => api.renameStoreVersion(workspaceId, app.id, body, grant), body.confirmHash);
      const text = t('release-stepper:rv.renamed', { version: done.result.version.versionString });
      announcement = text;
      toast.success(text);
      // The app reads its store again (the same announcement a publish makes) and the stepper looks for the version.
      void invalidate('release_created', { workspaceId, appId: app.id });
      announcePublished(app.id);
      onread();
    } catch (e) {
      const failure = classifyRenameFailure(e);
      if (failure.kind === 'disabled') stagedStore.markDisabled(workspaceId);
      problem = failure.message;
      announcement = failure.message;
    } finally {
      busy = false;
    }
  }
</script>

{#if mayRename && !off}
  <div class="rename" data-testid="rename-version">
    <p class="small">{t('release-stepper:rv.mismatch', { version: current, build: wanted })}</p>
    <div class="row">
      <Button size="sm" loading={busy} disabled={!verdict.enabled} title={!verdict.enabled ? (verdict.reason ?? undefined) : undefined} onclick={() => void rename()}>
        {t('release-stepper:rv.rename', { build: wanted })}
      </Button>
    </div>
    <PublishingNote {verdict} appId={app.id} />
    <p class="small muted">{t('release-stepper:rv.note')}</p>
    {#if problem !== ''}<p class="small bad" role="alert">{problem}</p>{/if}
    <p class="visually-hidden" role="status">{announcement}</p>
  </div>
{/if}

<style>
  .rename {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: var(--space-2) 0;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .muted {
    color: var(--muted);
  }

  .bad {
    color: var(--bad-ink);
  }
</style>
