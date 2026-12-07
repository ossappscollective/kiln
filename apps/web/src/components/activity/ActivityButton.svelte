<!--
  ActivityButton: what the server is doing in the background, in the top bar next to the alert bell (docs/adr/0070-job-progress.md). A button with
  the number of runs running now (the text says it, not only the colour) opens a short panel: the running syncs with a bar each (a bar of steps
  when the run counts them, an indeterminate one when it cannot: never a made-up percentage), what waits, and the last runs that ended, with a
  "Try again" where the product already has one. The list comes from activityStore (lib/activity/store.svelte.ts).
  Props: api, workspaceId, apps (names for the ids the server sends), canRetry (the role may run a sync).
-->
<script lang="ts">
  import type { Platform } from '@kiln/core';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type ActivityItem,
    badgeText,
    errorLabel,
    groupsOf,
    kindLabel,
    progressOf,
    retryOf,
    stepLabel,
  } from '../../lib/activity/activity.ts';
  import { activityStore } from '../../lib/app-state/activity-facade.ts';
  import { invalidate } from '../../lib/facts/invalidate.ts';
  import { floating } from '../../lib/floating.ts';
  import { timeAgo } from '../../lib/format.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { appLabel } from '../../lib/portfolio.ts';
  import Icon from '../ui/Icon.svelte';

  let {
    api,
    workspaceId,
    apps,
    canRetry,
  }: {
    api: Pick<Api, 'activity' | 'syncAppAll'>;
    workspaceId: string;
    apps: readonly { id: string; name: string; platform: Platform }[];
    canRetry: boolean;
  } = $props();

  let open = $state(false);
  let host = $state<HTMLElement>();
  let button = $state<HTMLButtonElement>();
  let error = $state('');
  let retrying = $state<string | null>(null);

  const running = $derived(activityStore.running);
  const groups = $derived(groupsOf(activityStore.list));
  const label = $derived(running > 0 ? t('shell:activity.button.labelRunning', { count: running }) : t('shell:activity.button.label'));
  const summary = $derived(
    [
      running > 0 ? t('shell:activity.summary.running', { count: running }) : '',
      activityStore.list.queued > 0 ? t('shell:activity.summary.waiting', { count: activityStore.list.queued }) : '',
    ]
      .filter(Boolean)
      .join(', '),
  );
  const nothing = $derived(activityStore.list.activities.length === 0);

  /** "Analytics sync for Acme (iOS)", or the kind alone for work that belongs to no app. */
  function nameOf(item: ActivityItem): string {
    const what = kindLabel(item.kind);
    if (item.appId === null) return what;
    const app = apps.find((a) => a.id === item.appId);
    return t('shell:activity.item', { what, app: app ? appLabel(app) : t('shell:activity.unknownApp') });
  }

  function metaOf(item: ActivityItem): string {
    const parts: string[] = [];
    if (item.state === 'running' && item.startedAt !== null) parts.push(t('shell:activity.meta.started', { when: timeAgo(item.startedAt) }));
    if (item.state === 'queued') parts.push(t('shell:activity.meta.waiting'));
    if (item.state === 'done' && item.finishedAt !== null) parts.push(t('shell:activity.meta.finished', { when: timeAgo(item.finishedAt) }));
    if (item.state === 'failed' && item.finishedAt !== null) parts.push(t('shell:activity.meta.failed', { when: timeAgo(item.finishedAt) }));
    parts.push(item.source === 'scheduled' ? t('shell:activity.source.scheduled') : t('shell:activity.source.manual'));
    if ((item.state === 'running' || item.state === 'queued') && item.lastFinishedAt !== null) parts.push(t('shell:activity.meta.lastFinished', { when: timeAgo(item.lastFinishedAt) }));
    return parts.join(' · ');
  }

  function close(refocus: boolean) {
    open = false;
    activityStore.setPanelOpen(false);
    if (refocus) button?.focus();
  }

  function toggle() {
    open = !open;
    activityStore.setPanelOpen(open);
  }

  function onfocusout(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (open && next && host && !host.contains(next)) close(false);
  }

  // A click or tap anywhere outside the button and its panel closes it (clicking empty page gives no focus change).
  $effect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (host && event.target instanceof Node && !host.contains(event.target)) close(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  });

  function onkeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      close(true);
    }
  }

  async function retry(item: ActivityItem) {
    const again = retryOf(item);
    if (!again) return;
    error = '';
    retrying = item.id;
    try {
      await api.syncAppAll(workspaceId, again.appId, { kinds: [again.kind] });
      void invalidate('sync', { workspaceId, appId: again.appId });
      await activityStore.refresh(api, workspaceId);
    } catch (e) {
      error = e instanceof ApiError ? e.message : t('shell:activity.retryFailed');
    } finally {
      retrying = null;
    }
  }
</script>

{#snippet bar(item: ActivityItem)}
  {@const progress = progressOf(item)}
  {@const step = stepLabel(item.step, item.kind)}
  {#if progress.mode === 'steps'}
    <progress max={progress.total} value={progress.done} aria-label={t('shell:activity.progress.label', { name: nameOf(item) })}></progress>
    <p class="detail muted">{t('shell:activity.steps', { done: progress.done, total: progress.total })}{step ? ` · ${step}` : ''}</p>
  {:else}
    <progress aria-label={t('shell:activity.progress.labelUnknown', { name: nameOf(item) })}></progress>
    <p class="detail muted">{t('shell:activity.inProgress')}{step ? ` · ${step}` : ''}</p>
  {/if}
{/snippet}

<div class="activity" bind:this={host} {onfocusout} {onkeydown} role="presentation">
  <button
    bind:this={button}
    type="button"
    class="bare activity-button"
    aria-label={label}
    aria-haspopup="true"
    aria-expanded={open}
    aria-controls="activity-menu"
    onclick={toggle}
  >
    <Icon name="activity" size={18} />
    {#if running > 0}<span class="count" aria-hidden="true">{badgeText(running)}</span>{/if}
  </button>

  {#if open}
    <div id="activity-menu" class="panel" role="group" aria-label={t('shell:activity.panel')} use:floating={{ anchor: button ?? null, align: 'end', gap: 8 }}>
      <div class="head">
        <strong>{t('shell:activity.title')}</strong>
        <span class="muted summary" role="status">{summary}</span>
      </div>
      {#if error}<p class="problem" role="alert">{error}</p>{/if}
      {#if nothing}
        <p class="empty">{activityStore.loaded ? t('shell:activity.empty') : t('shell:activity.loading')}</p>
        {#if activityStore.loaded}<p class="muted hint">{t('shell:activity.emptyHint')}</p>{/if}
      {/if}

      {#if groups.running.length > 0}
        <h3>{t('shell:activity.section.running')}</h3>
        <ul>
          {#each groups.running as item (item.id)}
            <li>
              <p class="title">{nameOf(item)}</p>
              {@render bar(item)}
              <p class="meta muted">{metaOf(item)}</p>
            </li>
          {/each}
        </ul>
      {/if}

      {#if groups.queued.length > 0}
        <h3>{t('shell:activity.section.waiting')}</h3>
        <ul>
          {#each groups.queued as item (item.id)}
            <li>
              <p class="title">{nameOf(item)}</p>
              <p class="meta muted">{metaOf(item)}</p>
            </li>
          {/each}
        </ul>
      {/if}

      {#if groups.recent.length > 0}
        <h3>{t('shell:activity.section.recent')}</h3>
        <ul>
          {#each groups.recent as item (item.id)}
            <li class:failed={item.state === 'failed'}>
              <p class="title">
                <span class="mark" aria-hidden="true"><Icon name={item.state === 'failed' ? 'x-circle' : 'check-circle'} size={14} /></span>
                {nameOf(item)}
              </p>
              <p class="meta muted">{metaOf(item)}</p>
              {#if item.state === 'failed'}
                <p class="reason">{errorLabel(item.errorCode)}</p>
                {#if canRetry && retryOf(item)}
                  <button type="button" class="link" disabled={retrying === item.id} aria-label={t('shell:activity.retryLabel', { name: nameOf(item) })} onclick={() => retry(item)}>{t('shell:activity.retry')}</button>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .activity {
    position: relative;
    display: flex;
  }
  .activity-button {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--space-10);
    height: var(--space-10);
    border-radius: var(--radius-md);
    color: var(--muted);
  }
  .activity-button:hover {
    color: var(--ink);
    background: var(--surface-hover);
  }
  .count {
    position: absolute;
    top: 2px;
    right: 0;
    min-width: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 11px;
    font-weight: var(--weight-semibold);
    line-height: 16px;
    text-align: center;
  }
  .panel {
    inset: auto;
    width: min(380px, calc(100vw - var(--space-4)));
    max-height: 70vh;
    overflow: auto;
    margin: 0;
    padding: var(--space-3);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow-lg);
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
    margin-bottom: var(--space-2);
  }
  .summary {
    font-size: var(--text-sm);
  }
  h3 {
    margin: var(--space-3) 0 var(--space-1);
    color: var(--muted);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    padding: var(--space-2) 0;
    border-top: 1px solid var(--line);
  }
  .title,
  .meta,
  .detail,
  .reason,
  .empty,
  .hint {
    margin: 0;
  }
  .title {
    font-weight: var(--weight-semibold);
    overflow-wrap: anywhere;
  }
  .meta,
  .detail,
  .hint {
    font-size: var(--text-sm);
  }
  .detail {
    margin-top: var(--space-1);
  }
  .mark {
    display: inline-flex;
    margin-right: var(--space-1);
    vertical-align: -2px;
    color: var(--ok-ink);
  }
  li.failed .mark {
    color: var(--bad-ink);
  }
  .reason {
    margin-top: var(--space-1);
    color: var(--bad-ink);
    font-size: var(--text-sm);
  }
  progress {
    display: block;
    width: 100%;
    height: var(--space-2);
    margin-top: var(--space-1);
    accent-color: var(--accent);
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    margin-top: var(--space-1);
    color: var(--accent);
    cursor: pointer;
    font-size: var(--text-sm);
  }
  .link:disabled {
    color: var(--muted);
    cursor: default;
  }
  .problem {
    margin: 0 0 var(--space-2);
    color: var(--danger-solid);
    font-size: var(--text-sm);
  }
  .empty {
    margin: var(--space-2) 0 var(--space-1);
  }
</style>
