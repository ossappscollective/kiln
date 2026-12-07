<!--
  CsvImport: import marks from a CSV file into a pushed-in source (docs/api/custom-sources.md, `POST .../marks/import`), or numbers into a line (`POST .../points/csv`, docs/adr/0083-custom-series.md).
  Choose a file or paste the text; "Check" is a dry run that stores nothing and shows how many rows are new, how many are duplicates (a row whose id the source already holds; for numbers: how many
  days already have a number and would be replaced) and each rejected line with its sentence; "Import" then stores the good rows. A bad row never stops the others. The header names the columns (marks:
  a title, and a day or a moment; a link, a kind and an id are optional; numbers: a day and a value).
  Props: api, workspaceId, appId, source, open (bindable), onimported.
-->
<script lang="ts">
  import { CUSTOM_LIMITS } from '@kiln/core';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomImportOutcome,
    type CustomSourceApi,
    csvCopy,
    csvImportedText,
    csvTooLarge,
    importHasEffect,
    importViewOf,
    isSeries,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    open = $bindable(false),
    onimported,
  }: { api: Api; workspaceId: string; appId: string; source: CustomSourceApi; open?: boolean | undefined; onimported: () => void } = $props();

  const uid = $props.id();
  let text = $state('');
  let busy = $state(false);
  let problem = $state('');
  let checked = $state<{ for: string; result: CustomImportOutcome } | null>(null);
  let done = $state<CustomImportOutcome | null>(null);
  const series = $derived(isSeries(source));
  const copy = $derived(csvCopy(source.shape, source.name));

  $effect(() => {
    if (!open) return;
    text = '';
    problem = '';
    checked = null;
    done = null;
  });

  // The check belongs to the text it read: another text needs another check before it is imported.
  const current = $derived(checked && checked.for === text ? checked.result : null);
  const view = $derived(done ? importViewOf(done) : current ? importViewOf(current) : null);
  const tooLarge = $derived(csvTooLarge(text));

  async function pick(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    problem = '';
    if (file.size > CUSTOM_LIMITS.csvBytes) {
      problem = t('sources:csv.tooLarge');
      return;
    }
    text = await file.text();
    checked = null;
    done = null;
  }

  async function run(dryRun: boolean) {
    if (busy || text.trim() === '' || tooLarge) return;
    busy = true;
    problem = '';
    try {
      const result = series
        ? await api.importCustomPoints(workspaceId, appId, source.id, text, dryRun)
        : await api.importCustomMarks(workspaceId, appId, source.id, text, dryRun);
      if (dryRun) checked = { for: text, result };
      else {
        done = result;
        toast.success(csvImportedText(source.shape, result.added));
        onimported();
      }
    } catch (e) {
      problem = e instanceof ApiError ? e.message : t('sources:csv.failed');
    } finally {
      busy = false;
    }
  }
</script>

<Modal bind:open size="lg" title={copy.title} description={copy.description} dismissible={!busy}>
  <div class="stack">
    {#if problem}<Alert tone="error">{problem}</Alert>{/if}
    <p class="muted small">{copy.format}</p>
    <div class="field">
      <label for="{uid}-file">{t('sources:csv.file')}</label>
      <input id="{uid}-file" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onchange={pick} disabled={busy} />
    </div>
    <div class="field">
      <label for="{uid}-text">{t('sources:csv.text')}</label>
      <textarea id="{uid}-text" rows="8" spellcheck="false" bind:value={text} placeholder={copy.placeholder} disabled={busy}></textarea>
      <p class="hint">{t('sources:csv.limits', { rows: CUSTOM_LIMITS.csvRows, kib: CUSTOM_LIMITS.csvBytes / 1024 })}</p>
      {#if tooLarge}<p class="field-error">{t('sources:csv.tooLarge')}</p>{/if}
    </div>

    <div aria-live="polite">
      {#if view}
        <section class="result" aria-label={t('sources:csv.result')}>
          <p class="headline"><strong>{view.headline}</strong></p>
          <ul class="plain">{#each view.lines as line (line)}<li>{line}</li>{/each}</ul>
          {#if view.issues.length > 0}
            <ul class="issues">
              {#each view.issues as issue (issue.line)}<li>{issue.text}</li>{/each}
            </ul>
            {#if view.more > 0}<p class="muted small">{t('sources:csv.moreIssues', { count: view.more })}</p>{/if}
          {/if}
        </section>
      {/if}
    </div>
  </div>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)} disabled={busy}>{done ? t('common:action.close') : t('common:action.cancel')}</Button>
    {#if !done}
      <Button variant="secondary" loading={busy} disabled={text.trim() === '' || tooLarge} onclick={() => run(true)}>{t('sources:csv.check')}</Button>
      <Button variant="primary" loading={busy} disabled={!current || !importHasEffect(current) || busy} onclick={() => run(false)}>{t('sources:csv.import')}</Button>
    {/if}
  {/snippet}
</Modal>

<style>
  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .result {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .headline {
    margin: 0;
  }

  .plain,
  .issues {
    display: grid;
    gap: var(--space-1);
    padding: 0;
    margin: 0;
    font-size: var(--text-sm);
    list-style: none;
  }

  .issues {
    padding-top: var(--space-2);
    border-top: 1px solid var(--line);
    color: var(--bad-ink);
  }
</style>
