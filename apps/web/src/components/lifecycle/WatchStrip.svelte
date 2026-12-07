<!--
  WatchStrip: the compact "Watching" strip (docs/adr/0077-watches.md): the changes Kiln follows, with where each stands and a verdict chip per checkpoint read
  (a week, two weeks, four weeks after the change reached the store). Used on the Lifecycle page of an app and on the app dashboard. A verdict is a reading of the
  numbers, never a cause: the chips say Better, Worse, No clear change or Not enough data, the vitals under them say higher or lower, and another change in the same
  days is flagged "Overlapped". A watch still waiting for the store's data says until when.
  Behaviour: with `onopen` each row is a button that opens that change in the drawer of the Lifecycle page; without it each row is a link to the Lifecycle page with the
  watch open (`?watch=<id>`). A change that only waits for the store's data (no checkpoint read yet) is folded into one line ("3 changes are waiting for the store's data") that opens the rows; with none read the strip is that line alone, not a card. It draws NOTHING when there is nothing to show and watches are on (a quiet page stays quiet); with watches off and none stored it says so once.
  Props: watches (every watch of the app records in scope), enabled (the workspace switch), limit? (rows; the dashboard shows three), onopen?, apps? (names, when several records).
-->
<script lang="ts">
  import { appAddress } from '../../lib/app-scope.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { platformLabel } from '../../lib/portfolio.ts';
  import {
    type WatchApi,
    checkpointLabel,
    checkpointsLine,
    latestCheckpoint,
    liveText,
    overallText,
    overallTone,
    statusText,
    stripSplit,
    waitingText,
    watchHref,
    watchTitle,
  } from '../../lib/watches/watches.ts';
  import Badge from '../ui/Badge.svelte';
  import Icon from '../ui/Icon.svelte';

  let {
    watches,
    enabled,
    limit,
    onopen,
    activeId = null,
    lifecycleAppId = null,
    showPlatform = false,
  }: {
    watches: readonly WatchApi[];
    enabled: boolean;
    limit?: number | undefined;
    onopen?: ((w: WatchApi) => void) | undefined;
    /** The watch whose change is selected now. */
    activeId?: string | null | undefined;
    /** The app record whose Lifecycle page the heading links to (the dashboard). */
    lifecycleAppId?: string | null | undefined;
    /** Name the platform of each watch (several records of one app are listed together). */
    showPlatform?: boolean | undefined;
  } = $props();

  const split = $derived(stripSplit(watches));
  const ordered = $derived([...split.read, ...split.waiting]);
  const shown = $derived(limit === undefined ? split.read : split.read.slice(0, limit));
  const waiting = $derived(limit === undefined ? split.waiting : split.waiting.slice(0, Math.max(0, limit - shown.length)));
  const rest = $derived(ordered.length - shown.length - waiting.length);
</script>

{#snippet item(w: WatchApi)}
  {@const last = latestCheckpoint(w)}
  {@const title = watchTitle(w)}
  <li class:active={activeId === w.id}>
    {#snippet row()}
      <span class="what">
        <strong class="title">{title}</strong>
        <span class="meta muted">{[showPlatform ? platformLabel(w.platform) : '', liveText(w), w.checkpoints.length > 0 ? statusText(w) : ''].filter((x) => x !== '').join(' · ')}</span>
      </span>
      <span class="chips" title={checkpointsLine(w)}>
        {#each w.checkpoints as c (c.days)}
          <Badge tone={overallTone(c.overall, c.mixed)}><span class="visually-hidden">{checkpointLabel(c)}: </span><span aria-hidden="true">{t('watches:checkpoint.short', { days: c.days })}</span> {overallText(c.overall)}</Badge>
        {/each}
        {#if w.checkpoints.length === 0}<Badge tone="neutral">{statusText(w)}</Badge>{/if}
        {#if last?.overlapped}<Badge tone="warn" icon="alert-triangle">{t('watches:overlap.badge')}</Badge>{/if}
      </span>
    {/snippet}
    {#if onopen}
      <button type="button" class="bare row" aria-pressed={activeId === w.id} aria-label={t('watches:strip.open', { title })} onclick={() => onopen?.(w)}>{@render row()}</button>
    {:else}
      <a class="row" href={watchHref(w.appId, w.id)} aria-label={t('watches:strip.open', { title })}>{@render row()}</a>
    {/if}
  </li>
{/snippet}

{#snippet fold()}
  <details class="waiting" data-testid="watch-strip-waiting" open={waiting.some((w) => w.id === activeId)}>
    <summary>{waitingText(split.waiting)}</summary>
    <ul class="rows">
      {#each waiting as w (w.id)}{@render item(w)}{/each}
    </ul>
  </details>
{/snippet}

{#if shown.length > 0}
  <section class="strip card" aria-label={t('watches:strip.title')} data-testid="watch-strip">
    <div class="head">
      <h2>{t('watches:strip.title')}</h2>
      <p class="muted hint">{t('watches:strip.hint')}</p>
      {#if lifecycleAppId}<a href="{appAddress(lifecycleAppId, 'lifecycle', null)}">{t('watches:strip.link')}<Icon name="chevron-right" size={14} /></a>{/if}
    </div>
    <ul class="rows">
      {#each shown as w (w.id)}{@render item(w)}{/each}
    </ul>
    {#if split.waiting.length > 0}{@render fold()}{/if}
    {#if rest > 0}
      <p class="muted more">{#if lifecycleAppId}<a href={appAddress(lifecycleAppId, 'lifecycle', null)}>{t('watches:strip.more', { count: rest })}</a>{:else}{t('watches:strip.more', { count: rest })}{/if}</p>
    {/if}
  </section>
{:else if split.waiting.length > 0}
  <!-- Nothing read yet: one quiet line, the rows a click away. The strip is a card only when it has a reading to show. -->
  <section class="quiet" aria-label={t('watches:strip.title')} data-testid="watch-strip">
    {@render fold()}
    {#if rest > 0}
      <p class="muted more">{#if lifecycleAppId}<a href={appAddress(lifecycleAppId, 'lifecycle', null)}>{t('watches:strip.more', { count: rest })}</a>{:else}{t('watches:strip.more', { count: rest })}{/if}</p>
    {/if}
  </section>
{:else if !enabled}
  <p class="muted off" data-testid="watch-strip-off">{t('watches:strip.off')} <a href="#/settings">{t('watches:strip.offLink')}</a></p>
{/if}

<style>
  .strip {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    align-items: baseline;
  }

  h2 {
    margin: 0;
    font-size: var(--text-md);
  }

  .hint {
    flex: 1 1 18rem;
    margin: 0;
    font-size: var(--text-sm);
  }

  .rows {
    display: grid;
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .rows li {
    border-top: 1px solid var(--line);
  }

  .rows li:first-child {
    border-top: 0;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: var(--space-2) var(--space-1);
    color: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    background: transparent;
    border: 0;
    border-radius: var(--radius-sm);
  }

  .row:hover {
    background: var(--surface-hover);
  }

  .row:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
  }

  li.active .row {
    background: var(--surface-hover);
  }

  .what {
    display: grid;
    flex: 1 1 14rem;
    min-width: 0;
    gap: 2px;
  }

  .title {
    overflow-wrap: anywhere;
  }

  .meta {
    font-size: var(--text-sm);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .waiting summary {
    padding: var(--space-1) 0;
    font-size: var(--text-sm);
    color: var(--muted);
    cursor: pointer;
  }

  .quiet {
    padding: 0 var(--space-1);
  }

  .more,
  .off {
    margin: 0;
    font-size: var(--text-sm);
  }
</style>
