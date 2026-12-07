<!--
  PointsManager: the numbers of one line from outside Kiln (docs/api/custom-sources.md, `GET .../points`; docs/adr/0083-custom-series.md), newest day first, the last 120 days with "Show earlier days"
  for more. Each number is shown in the unit of the line and says how it came (pushed in, typed by hand, a file, read from the address). A person who may write can add a number by hand, correct
  one, delete one for good (a day with no number is a gap on the chart, never a zero) and import a CSV file of `day,value` (a check first, which says exactly what an import would do). A source that
  is switched off takes no new number. Every name and unit is text from outside: drawn as text.
  Props: api, workspaceId, appId, source, canWrite, today (UTC day), onchanged (the counts of the source changed).
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomPointApi,
    type CustomPointsApi,
    type CustomSourceApi,
    latestText,
    pointRows,
    pointsFrom,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Modal from '../ui/Modal.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import CsvImport from './CsvImport.svelte';
  import PointDialog from './PointDialog.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    canWrite,
    today,
    onchanged,
  }: { api: Api; workspaceId: string; appId: string; source: CustomSourceApi; canWrite: boolean; today: string; onchanged: () => void } = $props();

  let page = $state<CustomPointsApi | null>(null);
  let pages = $state(1);
  let loaded = $state(false);
  let failed = $state('');
  let busy = $state(false);
  let generation = 0;

  let editing = $state<CustomPointApi | null>(null);
  let pointOpen = $state(false);
  let importOpen = $state(false);
  let deleting = $state<CustomPointApi | null>(null);
  let deleteOpen = $state(false);

  async function load() {
    const mine = ++generation;
    try {
      const read = await api.customPoints(workspaceId, appId, source.id, { from: pointsFrom(today, pages) });
      if (mine !== generation) return;
      page = read;
      failed = '';
    } catch (e) {
      if (mine !== generation) return;
      failed = e instanceof ApiError && e.message ? e.message : t('sources:points.loadFailed');
    } finally {
      if (mine === generation) loaded = true;
    }
  }

  $effect(() => {
    void source.id;
    void source.updatedAt;
    void pages;
    void load();
  });

  const rows = $derived(page ? pointRows(page.points, source.unit) : []);
  const more = $derived(page !== null && page.points.length < page.total);
  const editable = $derived(canWrite && source.enabled);

  function changed() {
    void load();
    onchanged();
  }

  function askDelete(p: CustomPointApi) {
    deleting = p;
    deleteOpen = true;
  }

  async function remove() {
    if (busy || !deleting) return;
    busy = true;
    try {
      await api.deleteCustomPoint(workspaceId, appId, source.id, deleting.day);
      deleteOpen = false;
      toast.success(t('sources:points.deleted'));
      changed();
    } catch (e) {
      toast.error(e instanceof ApiError && e.message ? e.message : t('sources:points.actionFailed'));
    } finally {
      busy = false;
    }
  }
</script>

<section class="points" aria-label={t('sources:points.title')}>
  <div class="bar">
    <h4>{t('sources:points.title')}</h4>
    <span class="spacer"></span>
    {#if editable}
      <Button size="sm" variant="secondary" icon="plus" onclick={() => { editing = null; pointOpen = true; }}>{t('sources:points.add')}</Button>
      <Button size="sm" variant="secondary" icon="upload" onclick={() => (importOpen = true)}>{t('sources:points.import')}</Button>
    {/if}
  </div>
  <p class="muted small">{latestText(source, today)}</p>

  {#if !loaded}
    <div role="status" aria-label={t('sources:points.loading')} class="stack"><Skeleton height="2rem" /><Skeleton height="2rem" /></div>
  {:else if failed}
    <Alert tone="error">{failed}</Alert>
  {:else if page && rows.length === 0}
    <EmptyState icon="inbox" title={t('sources:points.emptyTitle')} description={source.polled ? t('sources:points.emptyRead') : t('sources:points.emptyPushed')} />
  {:else if page}
    <div class="table-wrap">
      <table class="compact">
        <caption class="visually-hidden">{t('sources:points.caption', { source: source.name })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('sources:points.colDay')}</th>
            <th scope="col" class="num">{t('sources:points.colValue')}</th>
            <th scope="col">{t('sources:points.colHow')}</th>
            {#if editable}<th scope="col"><span class="visually-hidden">{t('sources:points.colActions')}</span></th>{/if}
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.day)}
            <tr>
              <td class="tabular nowrap">{r.dayText}</td>
              <td class="tabular num">{r.value}</td>
              <td class="muted small">{r.via}</td>
              {#if editable}
                <td class="actions">
                  <Button size="sm" variant="ghost" icon="edit" iconOnly label={t('sources:points.edit')} onclick={() => { editing = r.point; pointOpen = true; }} />
                  <Button size="sm" variant="ghost" icon="trash" iconOnly label={t('sources:points.delete')} onclick={() => askDelete(r.point)} />
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="pager">
      <span class="muted small" aria-live="polite">{t('sources:points.showing', { shown: rows.length, total: page.total })}</span>
      <span class="spacer"></span>
      {#if more}<Button size="sm" variant="secondary" onclick={() => (pages += 1)}>{t('sources:points.earlier')}</Button>{/if}
    </div>
  {/if}
</section>

{#if editable}
  <PointDialog {api} {workspaceId} {appId} {source} point={editing} {today} bind:open={pointOpen} onsaved={changed} />
  <CsvImport {api} {workspaceId} {appId} {source} bind:open={importOpen} onimported={changed} />
{/if}

{#if canWrite}
  <Modal bind:open={deleteOpen} size="sm" title={t('sources:points.deleteTitle', { day: deleting?.day ?? '' })} dismissible={!busy}>
    <p>{t('sources:points.deleteBody')}</p>
    {#snippet footer()}
      <Button variant="ghost" onclick={() => (deleteOpen = false)} disabled={busy}>{t('common:action.cancel')}</Button>
      <Button variant="danger-solid" icon="trash" loading={busy} onclick={remove}>{t('sources:points.deleteConfirm')}</Button>
    {/snippet}
  </Modal>
{/if}

<style>
  .points {
    display: grid;
    gap: var(--space-3);
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
    align-items: center;
  }

  h4 {
    margin: 0;
    font-size: var(--text-md);
  }

  .spacer {
    flex: 1;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .nowrap {
    white-space: nowrap;
  }

  .num {
    text-align: end;
  }

  .actions {
    white-space: nowrap;
    text-align: end;
  }

  .pager {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
  }
</style>
