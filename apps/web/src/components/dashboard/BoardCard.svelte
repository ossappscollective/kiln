<!--
  BoardCard: one app (one platform) and its newest version on the board: where it is in the
  lifecycle, a blocked flag with its reason, the deadline, what to do next and when it was synced.
  Everything on it is read from the stores or from our own plan; it has no control that changes a store.
  One status pill (the release status; a planned version says "Planned"), then the "N pending" badge of the app when something waits for
  review. The deadline and the rollout plan are quiet text, not extra pills, unless something is late or due.
  Props: card (from buildBoard), now (epoch ms, so relative times update), pending? (the app's pending line, from the app-state store's lineOf).
-->
<script lang="ts">
  import { isProductionTrack } from '@kiln/core';
  import T from '../ui/T.svelte';
  import { t } from '../../lib/i18n/t.ts';
  import type { BoardCard } from '../../lib/dashboard.ts';
  import { fullTime, timeAgo } from '../../lib/format.ts';
  import type { PendingLine } from '../../lib/pending.ts';
  import { testingTrackOf } from '../../lib/play-live.ts';
  import { appAddress } from '../../lib/app-scope.ts';
  import { appHref, trackLabel } from '../../lib/portfolio.ts';
  import { dueText, rolloutBadge } from '../../lib/release.ts';
  import { toneIcon } from '../../lib/status-icons.ts';
  import PlatformBadge from '../portfolio/PlatformBadge.svelte';
  import ReleaseStatus from '../portfolio/ReleaseStatus.svelte';
  import AppIcon from '../ui/AppIcon.svelte';
  import Badge from '../ui/Badge.svelte';
  import Icon from '../ui/Icon.svelte';
  import PendingChip from '../publish/PendingChip.svelte';

  let { card, now, pending = null }: { card: BoardCard; now: number; pending?: (PendingLine & { failed?: boolean }) | null | undefined } = $props();

  const uid = $props.id();
  const due = $derived(card.due ? dueText(card.due) : null);
  const rollout = $derived(rolloutBadge(card.rollout));
  const testingTrack = $derived(testingTrackOf(card));
  const showTrack = $derived(card.track !== null && !isProductionTrack(card.track) && testingTrack === null);
</script>

<article class="card-box" class:blocked={card.blocked !== null} aria-labelledby="{uid}-name">
  <div class="top">
    <div class="ident">
      <AppIcon name={card.appName} url={card.iconUrl} platform={card.platform} seed={card.appId} size="md" />
      <h3 id="{uid}-name" class="name"><a href={card.href}>{card.appName}</a></h3>
    </div>
    <PlatformBadge platform={card.platform} />
  </div>

  <div class="version">
    <strong>{card.version}</strong>
    {#if card.build}<span class="muted small">{t('app:board.build', { build: card.build })}</span>{/if}
    {#if showTrack}<span class="muted small">{trackLabel(card.track)}</span>{/if}
    {#if card.planned}
      <Badge icon={toneIcon('neutral')}>{t('app:board.planned')}</Badge>
    {:else}
      <ReleaseStatus status={card.status} rawState={card.rawState ?? undefined} rolloutFraction={card.rolloutFraction} {testingTrack} />
    {/if}
    <PendingChip line={pending} href={appAddress(card.appId, 'pending')} />
  </div>

  {#if card.blocked}
    <p class="flag">
      <Icon name="alert-triangle" size={16} />
      <span><T key="app:board.blocked" params={{ reason: card.blocked.reason }} /></span>
    </p>
  {/if}

  {#if due || rollout}
    <p class="due">
      {#if due}
        {#if due.tone === 'warn' || due.tone === 'bad'}
          <Badge tone={due.tone} icon={toneIcon(due.tone)}>{due.text}</Badge>
        {:else}
          <span class="muted small">{due.text}</span>
        {/if}
      {/if}
      {#if rollout}
        {#if rollout.tone === 'warn'}
          <Badge tone={rollout.tone} icon={toneIcon(rollout.tone)}>{rollout.label}</Badge>
        {:else}
          <span class="muted small">{rollout.label}</span>
        {/if}
      {/if}
    </p>
  {/if}

  <p class="next">
    <span class="eyebrow">{t('app:board.next')}</span>
    <span>{card.next.text}</span>
  </p>

  <p class="meta muted small">
    {#if card.syncError}
      <span class="sync-error"><Icon name="alert" size={14} /> {t('app:board.syncFailed')}</span>
    {/if}
    {#if card.lastSyncedAt !== null}
      <time datetime={new Date(card.lastSyncedAt).toISOString()} title={fullTime(card.lastSyncedAt)}>{t('portfolio:sync.synced', { when: timeAgo(card.lastSyncedAt, now) })}</time>
    {:else}
      {t('portfolio:sync.never')}
    {/if}
    <span aria-hidden="true">·</span>
    <a href={appHref(card.appId)} aria-label={t('app:board.detailsFor', { name: card.appName })}>{t('app:board.details')}</a>
  </p>
</article>

<style>
  .card-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-3) var(--space-4);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-xs);
  }

  /* Blocked is said in words and by a thicker edge, not by color alone. */
  .card-box.blocked {
    border-color: var(--bad-line);
    border-left: 4px solid var(--bad);
  }

  .top {
    display: flex;
    gap: var(--space-2);
    align-items: flex-start;
    justify-content: space-between;
  }

  .ident {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }

  .name {
    min-width: 0;
    margin: 0;
    font-size: var(--text-base);
    font-weight: var(--weight-semibold);
    overflow-wrap: anywhere;
  }

  .version {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    align-items: center;
  }

  .small {
    font-size: var(--text-sm);
  }

  .flag {
    display: flex;
    gap: var(--space-2);
    align-items: flex-start;
    padding: var(--space-2) var(--space-3);
    margin: 0;
    font-size: var(--text-sm);
    color: var(--bad-ink);
    background: var(--bad-bg);
    border: 1px solid var(--bad-line);
    border-radius: var(--radius-md);
  }

  .flag :global(.icon) {
    flex: none;
    margin-top: 1px;
  }

  .due {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    margin: 0;
  }

  .next {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    font-size: var(--text-sm);
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    align-items: center;
    margin: 0;
  }

  .sync-error {
    display: inline-flex;
    gap: var(--space-1);
    align-items: center;
    color: var(--bad-ink);
  }
</style>
