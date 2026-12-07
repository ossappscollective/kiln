<!--
  SourceWizard: add a custom source to an app (docs/api/custom-sources.md, `POST .../custom-sources`, needs `sources.write`). Step 1 chooses what it adds: "Dated events" (marks) or "Numbers over
  time" (a line, docs/adr/0083-custom-series.md). Dated events then choose the type: a website followed through git history, marks pushed in by a tool (Zapier, n8n, IFTTT) or typed by hand, or
  an RSS or Atom feed. Numbers go straight to the details, where the way in is chosen (the person pushes the numbers by webhook, or Kiln reads a JSON address). The details fill in what it reads
  from, with a Test that shows what a first read would store without storing anything. A pushed-in source then shows the last step: how to feed it (the address, a call to paste, and the narrow
  token to give the tool). A source that is read starts reading as soon as it exists.
  Props: api, workspaceId, app (the record), repositories, today (UTC day), open (bindable), oncreated (reload the list), initialShape? (`series`: start at the numbers, as the Lifecycle page does).
-->
<script lang="ts">
  import type { CustomShape, CustomSourceType } from '@kiln/core';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    createBody,
    type CustomSourceApi,
    emptyForm,
    formProblems,
    type FormProblems,
    kindIcon,
    kindText,
    serverProblems,
    SOURCE_TYPES,
    type SourceForm,
    typeHint,
    typeIcons,
    typeText,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { AppSummary, RepositorySummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Modal from '../ui/Modal.svelte';
  import IngestHowTo from './IngestHowTo.svelte';
  import SourceFields from './SourceFields.svelte';

  let {
    api,
    workspaceId,
    app,
    repositories,
    today,
    open = $bindable(false),
    oncreated,
    initialShape = undefined,
  }: {
    api: Api;
    workspaceId: string;
    app: AppSummary;
    repositories: RepositorySummary[] | null;
    today: string;
    open?: boolean | undefined;
    oncreated: () => void;
    initialShape?: CustomShape | undefined;
  } = $props();

  const uid = $props.id();
  let step = $state<'shape' | 'type' | 'details' | 'feed'>('shape');
  let form = $state<SourceForm>(emptyForm('git_path'));
  let saving = $state(false);
  let problem = $state('');
  let fromServer = $state<FormProblems>({});
  let showProblems = $state(false);
  let created = $state<CustomSourceApi | null>(null);

  $effect(() => {
    if (!open) return;
    if (initialShape === 'series') {
      form = emptyForm('ingest', 'series');
      step = 'details';
    } else {
      form = emptyForm('git_path');
      step = 'shape';
    }
    problem = '';
    fromServer = {};
    showProblems = false;
    created = null;
  });

  const problems = $derived({ ...formProblems(form), ...fromServer });
  const shown = $derived(showProblems ? problems : {});

  function chooseShape(shape: CustomShape) {
    if (shape === 'series') {
      form = emptyForm('ingest', 'series');
      step = 'details';
    } else step = 'type';
  }

  function choose(type: CustomSourceType) {
    form = emptyForm(type);
    step = 'details';
  }

  /** Back from the details: to the choice of a type (marks) or of a shape (numbers); a wizard that started at the numbers has nothing before them. */
  const canGoBack = $derived(!(form.shape === 'series' && initialShape === 'series'));
  function back() {
    step = form.shape === 'series' ? 'shape' : 'type';
  }

  async function create() {
    showProblems = true;
    if (saving || Object.keys(problems).length > 0) return;
    saving = true;
    problem = '';
    fromServer = {};
    try {
      const done = await api.createCustomSource(workspaceId, app.id, createBody(form));
      created = done.source;
      toast.success(t('sources:wizard.created'));
      oncreated();
      if (done.source.type === 'ingest') step = 'feed';
      else open = false;
    } catch (e) {
      if (e instanceof ApiError) {
        fromServer = serverProblems(e.body);
        problem = e.message;
      } else problem = t('sources:wizard.failed');
    } finally {
      saving = false;
    }
  }
</script>

<Modal bind:open size="lg" title={step === 'feed' ? t('sources:wizard.feedTitle') : t('sources:wizard.title')} description={step === 'shape' ? t('sources:wizard.shapeDescription') : step === 'type' ? t('sources:wizard.chooseDescription') : step === 'details' ? (form.shape === 'series' ? t('sources:wizard.seriesDescription') : typeHint(form.type)) : undefined} dismissible={!saving}>
  {#if step === 'shape'}
    <ul class="types">
      <li>
        <button type="button" class="bare type" onclick={() => chooseShape('series')}>
          <span class="icon"><Icon name="activity" /></span>
          <span class="text">
            <strong>{t('sources:wizard.shapeSeries')}</strong>
            <span class="muted">{t('sources:wizard.shapeSeriesHint')}</span>
          </span>
        </button>
      </li>
      <li>
        <button type="button" class="bare type" onclick={() => chooseShape('marks')}>
          <span class="icon"><Icon name="external-link" /></span>
          <span class="text">
            <strong>{t('sources:wizard.shapeMarks')}</strong>
            <span class="muted">{t('sources:wizard.shapeMarksHint')}</span>
          </span>
        </button>
      </li>
    </ul>
  {:else if step === 'type'}
    <ul class="types">
      {#each SOURCE_TYPES as type (type)}
        <li>
          <button type="button" class="bare type" onclick={() => choose(type)}>
            <span class="icon"><Icon name={typeIcons[type]} /></span>
            <span class="text">
              <strong>{typeText(type)}</strong>
              <span class="muted">{typeHint(type)}</span>
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {:else if step === 'details'}
    <form
      id="{uid}-form"
      class="stack"
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <p class="eyebrow"><Icon name={kindIcon(form.type, form.shape)} size="sm" /> {form.shape === 'series' ? t('sources:wizard.shapeSeries') : typeText(form.type)}</p>
      {#if problem}<Alert tone="error">{problem}</Alert>{/if}
      <SourceFields bind:form problems={shown} {api} {workspaceId} appId={app.id} {repositories} appRepositoryId={app.repositoryId ?? null} />
    </form>
  {:else if created}
    <div class="stack">
      <Alert tone="ok">{created.shape === 'series' ? t('sources:wizard.feedReadySeries', { name: created.name }) : t('sources:wizard.feedReady', { name: created.name })}</Alert>
      <IngestHowTo {workspaceId} appId={app.id} sourceId={created.id} shape={created.shape} {today} />
      {#if created.shape === 'series'}<p class="muted small">{t('sources:wizard.seriesMore')}</p>{/if}
    </div>
  {/if}
  {#snippet footer()}
    {#if step === 'shape'}
      <Button variant="ghost" onclick={() => (open = false)}>{t('common:action.cancel')}</Button>
    {:else if step === 'type'}
      <Button variant="ghost" onclick={() => (step = 'shape')}>{t('sources:wizard.back')}</Button>
    {:else if step === 'details'}
      {#if canGoBack}
        <Button variant="ghost" onclick={back} disabled={saving}>{t('sources:wizard.back')}</Button>
      {:else}
        <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>{t('common:action.cancel')}</Button>
      {/if}
      <Button variant="primary" type="submit" form="{uid}-form" loading={saving}>{t('sources:wizard.create')}</Button>
    {:else}
      <Button variant="primary" onclick={() => (open = false)}>{t('sources:wizard.done')}</Button>
    {/if}
  {/snippet}
</Modal>

<style>
  .types {
    display: grid;
    gap: var(--space-3);
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .type {
    display: flex;
    gap: var(--space-3);
    align-items: flex-start;
    width: 100%;
    padding: var(--space-3) var(--space-4);
    color: var(--ink);
    text-align: start;
    cursor: pointer;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-md);
  }

  .type:hover {
    border-color: var(--accent);
    background: var(--surface-hover);
  }

  .type:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .icon {
    display: inline-flex;
    padding-top: 2px;
    color: var(--accent);
  }

  .text {
    display: grid;
    gap: var(--space-1);
    min-width: 0;
    font-size: var(--text-sm);
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .eyebrow {
    display: flex;
    gap: var(--space-1);
    align-items: center;
    margin: 0;
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
</style>
