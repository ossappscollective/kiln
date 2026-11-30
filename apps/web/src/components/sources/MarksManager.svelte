<!--
  MarksManager: the marks of one source (docs/api/custom-sources.md, `GET .../marks`), newest first, in pages. A person may hide a mark (a soft delete: it is kept, no read or push brings it back, and
  Restore undoes it); hidden ones show with a toggle. Marks of a pushed-in source can also be added by hand, edited and imported from a CSV file; a git mark holds no text (Kiln does not store commit
  text) and a feed item is read again, so those two can only be hidden. Every title, link and label is text from outside: drawn as text, a link only when it is http(s).
  Props: api, workspaceId, appId, source, canWrite, today (UTC day), onchanged (the counts of the source changed).
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomMarkApi,
    type CustomMarksApi,
    type CustomSourceApi,
    markDay,
    markEditable,
    markLink,
    markTitle,
    MARKS_PAGE,
    viaText,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import CsvImport from './CsvImport.svelte';
  import MarkDialog from './MarkDialog.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    canWrite,
    today,
    onchanged,
  }: { api: Api; workspaceId: string; appId: string; source: CustomSourceApi; canWrite: boolean; today: string; onchanged: () => void } = $props();

  const uid = $props.id();
  let page = $state<CustomMarksApi | null>(null);
  let offset = $state(0);
  let showHidden = $state(false);
  let loaded = $state(false);
  let failed = $state('');
  let busyId = $state('');
  let generation = 0;

  let editing = $state<CustomMarkApi | null>(null);
  let markOpen = $state(false);
  let importOpen = $state(false);

  async function load() {
    const mine = ++generation;
    try {
      const read = await api.customMarks(workspaceId, appId, source.id, { limit: MARKS_PAGE, offset, includeDeleted: showHidden });
      if (mine !== generation) return;
      page = read;
      failed = '';
    } catch (e) {
      if (mine !== generation) return;
      failed = e instanceof ApiError ? e.message : t('sources:marks.loadFailed');
    } finally {
      if (mine === generation) loaded = true;
    }
  }

  $effect(() => {
    void source.id;
    void source.updatedAt;
    void offset;
    void showHidden;
    void load();
  });

  async function setHidden(m: CustomMarkApi, hidden: boolean) {
    if (busyId) return;
    busyId = m.id;
    try {
      await api.updateCustomMark(workspaceId, appId, source.id, m.id, { deleted: hidden });
      toast.success(hidden ? t('sources:marks.hidden') : t('sources:marks.restored'));
      await load();
      onchanged();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('sources:marks.actionFailed'));
    } finally {
      busyId = '';
    }
  }

  const total = $derived(page?.total ?? 0);
  const from = $derived(total === 0 ? 0 : offset + 1);
  const to = $derived(Math.min(total, offset + MARKS_PAGE));
  const pushed = $derived(source.type === 'ingest');

  function changed() {
    offset = 0;
    void load();
    onchanged();
  }
</script>

<section class="marks" aria-label={t('sources:marks.title')}>
  <div class="bar">
    <h4>{t('sources:marks.title')}</h4>
    <span class="spacer"></span>
    <label class="check" for="{uid}-hidden">
      <input id="{uid}-hidden" type="checkbox" bind:checked={showHidden} onchange={() => (offset = 0)} />
      {t('sources:marks.showHidden')}
    </label>
    {#if canWrite && pushed}
      <Button size="sm" variant="secondary" icon="plus" onclick={() => { editing = null; markOpen = true; }}>{t('sources:marks.add')}</Button>
      <Button size="sm" variant="secondary" icon="upload" onclick={() => (importOpen = true)}>{t('sources:marks.import')}</Button>
    {/if}
  </div>

  {#if !loaded}
    <div role="status" aria-label={t('sources:marks.loading')} class="stack"><Skeleton height="2rem" /><Skeleton height="2rem" /></div>
  {:else if failed}
    <Alert tone="error">{failed}</Alert>
  {:else if page && page.marks.length === 0}
    <EmptyState icon="inbox" title={t('sources:marks.emptyTitle')} description={pushed ? t('sources:marks.emptyPushed') : t('sources:marks.emptyRead')} />
  {:else if page}
    {#if source.type === 'git_path'}<p class="muted small">{t('sources:marks.gitNote')}</p>{/if}
    <div class="table-wrap">
      <table class="compact">
        <caption class="visually-hidden">{t('sources:marks.caption', { source: source.name })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('sources:marks.colDay')}</th>
            <th scope="col">{t('sources:marks.colTitle')}</th>
            <th scope="col">{t('sources:marks.colHow')}</th>
            {#if canWrite}<th scope="col"><span class="visually-hidden">{t('sources:marks.colActions')}</span></th>{/if}
          </tr>
        </thead>
        <tbody>
          {#each page.marks as m (m.id)}
            {@const link = markLink(m.url)}
            <tr class:gone={m.deleted}>
              <td class="tabular nowrap">{markDay(m)}</td>
              <td class="title">
                <span>{markTitle(m)}</span>
                {#if m.label}<Badge tone="neutral">{m.label}</Badge>{/if}
                {#if m.deleted}<Badge tone="warn">{t('sources:marks.hiddenBadge')}</Badge>{/if}
                {#if link}<a href={link} target="_blank" rel="noopener noreferrer">{t('sources:mark.open')}</a>{/if}
              </td>
              <td class="muted small">{viaText(m.via)}</td>
              {#if canWrite}
                <td class="actions">
                  {#if markEditable(source, m)}
                    <Button size="sm" variant="ghost" icon="edit" iconOnly label={t('sources:marks.edit')} onclick={() => { editing = m; markOpen = true; }} />
                  {/if}
                  {#if m.deleted}
                    <Button size="sm" variant="ghost" loading={busyId === m.id} onclick={() => setHidden(m, false)}>{t('sources:marks.restore')}</Button>
                  {:else}
                    <Button size="sm" variant="ghost" icon="eye-off" loading={busyId === m.id} onclick={() => setHidden(m, true)}>{t('sources:marks.hide')}</Button>
                  {/if}
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="pager">
      <span class="muted small" aria-live="polite">{t('sources:marks.range', { from, to, total })}</span>
      <span class="spacer"></span>
      <Button size="sm" variant="secondary" icon="chevron-left" disabled={offset === 0} onclick={() => (offset = Math.max(0, offset - MARKS_PAGE))}>{t('sources:marks.newer')}</Button>
      <Button size="sm" variant="secondary" disabled={to >= total} onclick={() => (offset = offset + MARKS_PAGE)}>{t('sources:marks.older')}</Button>
    </div>
  {/if}
</section>

{#if canWrite && pushed}
  <MarkDialog {api} {workspaceId} {appId} {source} mark={editing} {today} bind:open={markOpen} onsaved={changed} />
  <CsvImport {api} {workspaceId} {appId} {source} bind:open={importOpen} onimported={changed} />
{/if}

<style>
  .marks {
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

  .title {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    align-items: baseline;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  tr.gone .title span:first-child {
    color: var(--muted);
    text-decoration: line-through;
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
