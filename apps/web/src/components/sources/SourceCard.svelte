<!--
  SourceCard: one custom source in the app Settings (docs/adr/0078-custom-sources.md). Its name and type, its state in words (reading, off, failing, pushed in) with the facts (marks, the last good
  read, the days read again, the next read), why the last read failed as a sentence of ours, a notice when the first read was cut by a cap, and, for a person who may write: Edit, Disable or
  Enable, Refresh now (a forced read from the start, the only way past the trailing window) and Delete. A pushed-in source that holds marks cannot be deleted by accident: the server refuses
  (`has_marks`) and the dialog then says the marks are lost for good and offers to disable the source instead (which hides it). Its marks are one press away (MarksManager); a pushed-in source
  also shows how to feed it. A line of numbers (docs/adr/0083-custom-series.md) shows its days with a number and its newest number instead of marks and watches, and its numbers (PointsManager)
  instead of its marks; deleting one that holds numbers is refused the same way (`has_points`). The name, lane, unit and every mark are text from outside: drawn as text.
  Props: api, workspaceId, app, source, canWrite, repositories, today (UTC day), now, onchanged.
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    colourVar,
    type CustomSourceApi,
    isHasMarks,
    isHasPoints,
    isSeries,
    kindIcon,
    kindText,
    latestText,
    sourceColour,
    sourceStatus,
    watchText,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { AppSummary, RepositorySummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Icon from '../ui/Icon.svelte';
  import Modal from '../ui/Modal.svelte';
  import IngestHowTo from './IngestHowTo.svelte';
  import MarksManager from './MarksManager.svelte';
  import PointsManager from './PointsManager.svelte';
  import SourceEditDialog from './SourceEditDialog.svelte';

  let {
    api,
    workspaceId,
    app,
    source,
    order,
    canWrite,
    repositories,
    today,
    now,
    onchanged,
  }: {
    api: Api;
    workspaceId: string;
    app: AppSummary;
    source: CustomSourceApi;
    /** The place of the source in the app's list: the colour it gets when it has none of its own. */
    order: number;
    canWrite: boolean;
    repositories: RepositorySummary[] | null;
    today: string;
    now: number;
    onchanged: () => void;
  } = $props();

  const status = $derived(sourceStatus(source, now));
  const series = $derived(isSeries(source));
  const colour = $derived(colourVar(sourceColour(source.colour, order)));
  let busy = $state('');
  let editOpen = $state(false);
  let deleteOpen = $state(false);
  /** The server refused to delete: marks that cannot be read again (`409 has_marks`). */
  let lossCount = $state<number | null>(null);
  let deleteProblem = $state('');

  const badgeTone = $derived(status.tone === 'ok' ? 'ok' : status.tone === 'bad' ? 'bad' : status.tone === 'warn' ? 'warn' : 'neutral');

  async function run(name: string, action: () => Promise<unknown>, done: string) {
    if (busy) return;
    busy = name;
    try {
      await action();
      toast.success(done);
      onchanged();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('sources:action.failed'));
    } finally {
      busy = '';
    }
  }

  const toggle = () =>
    run(
      'toggle',
      () => api.updateCustomSource(workspaceId, app.id, source.id, { enabled: !source.enabled }),
      source.enabled ? (series ? t('sources:action.disabledSeries') : t('sources:action.disabled')) : t('sources:action.enabled'),
    );
  const refresh = () =>
    run('refresh', () => api.refreshCustomSource(workspaceId, app.id, source.id), t('sources:action.refreshQueued'));

  function askDelete() {
    lossCount = null;
    deleteProblem = '';
    deleteOpen = true;
  }

  async function remove(deleteMarks: boolean) {
    if (busy) return;
    busy = 'delete';
    deleteProblem = '';
    try {
      await api.deleteCustomSource(workspaceId, app.id, source.id, deleteMarks);
      deleteOpen = false;
      toast.success(t('sources:action.deleted'));
      onchanged();
    } catch (e) {
      if (e instanceof ApiError && (isHasMarks(e) || isHasPoints(e))) {
        const held = Number(isHasPoints(e) ? e.body.points : e.body.marks);
        lossCount = Number.isFinite(held) ? held : series ? source.points : source.marks.total;
      } else deleteProblem = e instanceof ApiError ? e.message : t('sources:action.failed');
    } finally {
      busy = '';
    }
  }

  async function disableInstead() {
    if (busy) return;
    busy = 'delete';
    try {
      await api.updateCustomSource(workspaceId, app.id, source.id, { enabled: false });
      deleteOpen = false;
      toast.success(series ? t('sources:action.disabledSeries') : t('sources:action.disabled'));
      onchanged();
    } catch (e) {
      deleteProblem = e instanceof ApiError ? e.message : t('sources:action.failed');
    } finally {
      busy = '';
    }
  }
</script>

<article class="source" class:off={!source.enabled} aria-label={source.name} data-testid="source-{source.id}">
  <header class="head">
    <i class="key" style="--c: {colour}" aria-hidden="true"></i>
    <h4 class="name"><Icon name={kindIcon(source.type, source.shape)} size="sm" /> <span>{source.name}</span></h4>
    <Badge tone={badgeTone}>{status.label}</Badge>
    <span class="muted type">{kindText(source.type, source.shape)}</span>
  </header>

  <ul class="facts">
    {#each status.facts as fact (fact)}<li>{fact}</li>{/each}
    {#if series}
      <li>{latestText(source, today)}</li>
    {:else}
      <li>{watchText(source.watch)}</li>
    {/if}
    {#if source.lane && !series}<li>{t('sources:status.lane', { lane: source.lane })}</li>{/if}
  </ul>

  {#if status.error}<Alert tone="warn" title={t('sources:status.errorTitle')}>{status.error} {t('sources:status.errorHint')}</Alert>{/if}
  {#if status.cut}<Alert tone="info">{status.cut} {series ? t('sources:status.cutHintSeries') : t('sources:status.cutHint')}</Alert>{/if}

  {#if canWrite}
    <div class="row actions no-print">
      <Button size="sm" variant="secondary" icon="edit" onclick={() => (editOpen = true)}>{t('sources:action.edit')}</Button>
      <Button size="sm" variant="secondary" icon={source.enabled ? 'eye-off' : 'eye'} loading={busy === 'toggle'} onclick={toggle}>{source.enabled ? t('sources:action.disable') : t('sources:action.enable')}</Button>
      {#if source.polled}
        <Button size="sm" variant="secondary" icon="refresh" loading={busy === 'refresh'} disabled={!source.enabled} onclick={refresh}>{t('sources:action.refresh')}</Button>
      {/if}
      <Button size="sm" variant="danger" icon="trash" onclick={askDelete}>{t('sources:action.delete')}</Button>
    </div>
    {#if source.polled}
      <p class="hint">{series ? t('sources:action.refreshHintSeries') : t('sources:action.refreshHint', { count: source.windowDays })}</p>
    {/if}
    {#if !source.enabled}<p class="hint">{series ? t('sources:action.disabledHintSeries') : t('sources:action.disabledHint')}</p>{/if}
  {/if}

  {#if source.type === 'ingest'}
    <Disclosure summary={t('sources:ingest.summary')}>
      <IngestHowTo {workspaceId} appId={app.id} sourceId={source.id} shape={source.shape} {today} />
    </Disclosure>
  {/if}
  {#if series}
    <Disclosure summary={t('sources:points.summary', { count: source.points })}>
      <PointsManager {api} {workspaceId} appId={app.id} {source} {canWrite} {today} {onchanged} />
    </Disclosure>
  {:else}
    <Disclosure summary={t('sources:marks.summary', { count: source.marks.total })}>
      <MarksManager {api} {workspaceId} appId={app.id} {source} {canWrite} {today} {onchanged} />
    </Disclosure>
  {/if}
</article>

{#if canWrite}
  <SourceEditDialog {api} {workspaceId} appId={app.id} {source} {repositories} appRepositoryId={app.repositoryId ?? null} bind:open={editOpen} onsaved={onchanged} />

  <Modal bind:open={deleteOpen} size="sm" title={t('sources:delete.title', { name: source.name })} dismissible={busy !== 'delete'}>
    <div class="stack">
      {#if lossCount !== null}
        <Alert tone="warn" title={series ? t('sources:delete.lossPointsTitle') : t('sources:delete.lossTitle')}>{series ? t('sources:delete.lossPointsBody', { count: lossCount }) : t('sources:delete.lossBody', { count: lossCount })}</Alert>
        <p class="muted">{series ? t('sources:delete.disableHintSeries') : t('sources:delete.disableHint')}</p>
      {:else if series && source.points === 0}
        <p>{t('sources:delete.emptySeriesBody')}</p>
      {:else if series}
        <p>{t('sources:delete.pointsBody', { count: source.points })}</p>
      {:else if source.type === 'ingest' && source.marks.total === 0}
        <p>{t('sources:delete.emptyBody')}</p>
      {:else if source.type === 'ingest'}
        <p>{t('sources:delete.pushedBody', { count: source.marks.total })}</p>
      {:else}
        <p>{t('sources:delete.readBody')}</p>
      {/if}
      {#if deleteProblem}<Alert tone="error">{deleteProblem}</Alert>{/if}
    </div>
    {#snippet footer()}
      <Button variant="ghost" onclick={() => (deleteOpen = false)} disabled={busy === 'delete'}>{t('common:action.cancel')}</Button>
      {#if lossCount !== null}
        <Button variant="secondary" loading={busy === 'delete'} onclick={disableInstead}>{t('sources:delete.disableInstead')}</Button>
        <Button variant="danger-solid" icon="trash" loading={busy === 'delete'} onclick={() => remove(true)}>{series ? t('sources:delete.confirmLossPoints') : t('sources:delete.confirmLoss')}</Button>
      {:else}
        <Button variant="danger-solid" icon="trash" loading={busy === 'delete'} onclick={() => remove(false)}>{t('sources:action.delete')}</Button>
      {/if}
    {/snippet}
  </Modal>
{/if}

<style>
  .source {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-4);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }

  .source.off {
    background: var(--surface-sunken);
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
    align-items: center;
  }

  .key {
    display: inline-block;
    width: 12px;
    height: 12px;
    background: var(--c);
    border-radius: 50%;
  }

  .name {
    display: inline-flex;
    gap: var(--space-2);
    align-items: center;
    min-width: 0;
    margin: 0;
    font-size: var(--text-md);
    overflow-wrap: anywhere;
  }

  .type {
    font-size: var(--text-sm);
  }

  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
    padding: 0;
    margin: 0;
    font-size: var(--text-sm);
    color: var(--muted);
    list-style: none;
  }

  .actions {
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .hint {
    margin: 0;
  }
</style>
