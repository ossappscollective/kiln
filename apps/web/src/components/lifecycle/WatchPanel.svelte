<!--
  WatchPanel: the watch of the selected change, in the drawer of the Lifecycle page (docs/adr/0077-watches.md): what changed (every change that reached the store that
  day), each checkpoint read (7, 14 and 28 days after) with the overall reading and one row per vital (before, after, change, verdict, where the numbers come from and
  how late they can be), the other changes that overlapped the compared days, and what is still waited for ("waiting for data until ..."). A verdict is a reading, never
  a cause; another change in the same days is named and the panel says the numbers cannot tell the changes apart.
  Two actions, both Kiln's own data: "Stop following" (dismiss, `aso.write`) and, when a vital moved the wrong way after a listing text change that Kiln holds an
  earlier text of, "Prepare a revert" (`changesets.write`): it puts that earlier text in the pending changes as a DRAFT and never publishes. No button for a change
  without such an earlier state (graphics, releases, rollout steps).
  Props: watch, api, workspaceId, canDismiss, canRevert, onchanged (a watch was changed: read the list again).
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { appAddress } from '../../lib/app-scope.ts';
  import { type Api, ApiError } from '../../lib/api.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type WatchApi,
    type WatchRevertApi,
    caveatLines,
    checkpointLabel,
    latestCheckpoint,
    liveText,
    metricChangeText,
    metricSourceText,
    metricTone,
    metricValueText,
    overallText,
    overallTone,
    overlapText,
    spokenVerdict,
    statusText,
    subjectText,
    verdictText,
    watchMetricName,
  } from '../../lib/watches/watches.ts';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';

  let {
    watch,
    api,
    workspaceId,
    canDismiss,
    canRevert,
    onchanged,
  }: {
    watch: WatchApi;
    api: Api;
    workspaceId: string;
    canDismiss: boolean;
    canRevert: boolean;
    onchanged: () => void;
  } = $props();

  const last = $derived(latestCheckpoint(watch));
  const wrong = $derived(last?.metrics.some((m) => m.tone === 'bad') ?? false);

  let busy = $state<'dismiss' | 'revert' | null>(null);
  let failed = $state('');
  let done = $state<{ staged: number; failed: number } | null>(null);

  // Whether a revert can be prepared is the server's answer (an earlier text Kiln holds), asked only when a vital moved the wrong way.
  let revert = $state<WatchRevertApi | null>(null);
  let revertFor = '';
  $effect(() => {
    const id = watch.id;
    const ask = wrong && canRevert;
    const key = `${id}/${last?.days ?? 0}/${ask}`;
    if (key === revertFor) return;
    revertFor = key;
    untrack(() => {
      revert = null;
      done = null;
      failed = '';
      if (!ask) return;
      void api
        .watch(workspaceId, id)
        .then((d) => {
          if (revertFor === key) revert = d.revert;
        })
        .catch(() => {
          if (revertFor === key) revert = null;
        });
    });
  });

  async function setDismissed(dismissed: boolean) {
    busy = 'dismiss';
    failed = '';
    try {
      await api.updateWatch(workspaceId, watch.id, dismissed);
      onchanged();
    } catch (e) {
      failed = e instanceof ApiError && e.message ? e.message : t('watches:panel.actionFailed');
    } finally {
      busy = null;
    }
  }

  async function prepareRevert() {
    busy = 'revert';
    failed = '';
    try {
      const r = await api.prepareWatchRevert(workspaceId, watch.id);
      done = { staged: r.staged, failed: r.failed.length };
    } catch (e) {
      failed = e instanceof ApiError && e.message ? e.message : t('watches:panel.revertFailed');
    } finally {
      busy = null;
    }
  }
</script>

<section class="watch" aria-label={t('watches:panel.title')} data-testid="watch-panel">
  <p class="eyebrow">{t('watches:panel.title')}</p>
  <p class="status">
    <Badge tone={last ? overallTone(last.overall, last.mixed) : 'neutral'}>{last ? overallText(last.overall) : statusText(watch)}</Badge>
    <span class="muted small">{[liveText(watch), statusText(watch)].filter((x) => x !== '').join(' · ')}</span>
  </p>

  {#if watch.subjects.length > 1}
    <p class="label">{t('watches:panel.subjects')}</p>
    <ul class="subjects">
      {#each watch.subjects as s (s.key)}<li>{subjectText(s)}</li>{/each}
    </ul>
  {/if}

  {#if watch.checkpoints.length === 0}
    <p class="muted small">{t('watches:panel.noCheckpoint')}</p>
  {/if}

  {#each watch.checkpoints as c (c.days)}
    <div class="checkpoint">
      <p class="cp-head">
        <strong>{checkpointLabel(c)}</strong>
        <Badge tone={overallTone(c.overall, c.mixed)}>{overallText(c.overall)}</Badge>
      </p>
      {#if c.early}<p class="muted small">{t('watches:panel.early')}</p>{/if}
      {#if c.metrics.length === 0}
        <p class="muted small">{t('watches:panel.noVitals')}</p>
      {:else}
        <ul class="vitals">
          {#each c.metrics as m (m.metric)}
            <li>
              <span class="name">{watchMetricName(m.metric)}</span>
              <span class="vals tabular">{metricValueText(m.metric, m.before)} → {metricValueText(m.metric, m.after)}</span>
              <span class="chg tabular">{metricChangeText(m)}</span>
              <span class="verdict"><Badge tone={metricTone(m.tone)}><span class="visually-hidden">{spokenVerdict(m.verdict, m.tone)}</span><span aria-hidden="true">{verdictText(m.verdict)}</span></Badge></span>
              <span class="src muted small">{metricSourceText(m)}{#if m.source !== null} · {t('watches:panel.days', { before: m.beforeDays, after: m.afterDays })}{/if}</span>
            </li>
          {/each}
        </ul>
      {/if}
      {#if c.mixed}<p class="muted small">{t('watches:panel.mixed')}</p>{/if}
      {#if c.overlapped}<p class="overlap small" role="note">{overlapText(c)}</p>{/if}
      {#each caveatLines(c.metrics) as line (line)}<p class="muted small">{line}</p>{/each}
    </div>
  {/each}

  {#if watch.status === 'dismissed'}<p class="muted small">{t('watches:panel.dismissedNote')}</p>{/if}

  {#if revert?.available && !done}
    <div class="revert">
      <Button variant="secondary" size="sm" loading={busy === 'revert'} onclick={prepareRevert}>{t('watches:panel.revert')}</Button>
      <p class="muted small">{t('watches:panel.revertHint', { count: revert.items.length })}</p>
    </div>
  {/if}
  {#if done}
    <p class="small" role="status">{t('watches:panel.revertDone', { count: done.staged })} <a href={appAddress(watch.appId, 'pending', null)}>{t('watches:panel.revertOpen')}</a></p>
    {#if done.failed > 0}<p class="muted small">{t('watches:panel.revertSome', { count: done.failed })}</p>{/if}
  {/if}
  {#if failed}<p class="error small" role="alert">{failed}</p>{/if}

  {#if canDismiss}
    <div class="row">
      {#if watch.status === 'dismissed'}
        <Button variant="ghost" size="sm" loading={busy === 'dismiss'} onclick={() => setDismissed(false)}>{t('watches:panel.restore')}</Button>
      {:else}
        <Button variant="ghost" size="sm" loading={busy === 'dismiss'} onclick={() => setDismissed(true)}>{t('watches:panel.dismiss')}</Button>
      {/if}
    </div>
  {/if}
  <p class="muted small">{t('watches:panel.caution')}</p>
</section>

<style>
  .watch {
    display: grid;
    gap: var(--space-2);
    padding-bottom: var(--space-3);
    border-bottom: 1px solid var(--line);
  }

  .eyebrow {
    margin: 0;
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .status,
  .cp-head {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
    margin: 0;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .label {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  ul {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .subjects {
    display: grid;
    gap: 2px;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .checkpoint {
    display: grid;
    gap: var(--space-1);
    padding-top: var(--space-2);
    border-top: 1px solid var(--line);
  }

  .vitals {
    display: grid;
    gap: var(--space-2);
  }

  .vitals li {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 2px var(--space-3);
    align-items: baseline;
    font-size: var(--text-sm);
  }

  .name {
    font-weight: var(--weight-semibold);
  }

  .vals {
    text-align: right;
  }

  .src {
    grid-column: 1 / -1;
  }

  .overlap {
    padding: var(--space-2);
    color: var(--warn-ink);
    background: var(--warn-bg);
    border-left: 3px solid var(--warn);
    border-radius: var(--radius-sm);
  }

  .revert {
    display: grid;
    gap: var(--space-1);
    justify-items: start;
  }

  .row {
    display: flex;
    gap: var(--space-2);
  }

  .error {
    color: var(--bad-ink);
  }
</style>
