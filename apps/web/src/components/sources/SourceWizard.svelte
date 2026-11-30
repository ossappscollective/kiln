<!--
  SourceWizard: add a custom source to an app (docs/api/custom-sources.md, `POST .../custom-sources`, needs `sources.write`). Step 1 chooses the type: a website followed through git history,
  marks pushed in by a tool (Zapier, n8n, IFTTT) or typed by hand, or an RSS or Atom feed. Step 2 fills in what it reads from, with a Test that shows what a first read would store without
  storing anything. A pushed-in source then shows step 3: how to feed it (the address, a call to paste, and the narrow token to give the tool). A source that is read starts reading as soon as
  it exists. Props: api, workspaceId, app (the record), repositories, today (UTC day), open (bindable), oncreated (reload the list).
-->
<script lang="ts">
  import { type CustomSourceType } from '@kiln/core';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    createBody,
    type CustomSourceApi,
    emptyForm,
    formProblems,
    type FormProblems,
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
  }: {
    api: Api;
    workspaceId: string;
    app: AppSummary;
    repositories: RepositorySummary[] | null;
    today: string;
    open?: boolean | undefined;
    oncreated: () => void;
  } = $props();

  const uid = $props.id();
  let step = $state<'type' | 'details' | 'feed'>('type');
  let form = $state<SourceForm>(emptyForm('git_path'));
  let saving = $state(false);
  let problem = $state('');
  let fromServer = $state<FormProblems>({});
  let showProblems = $state(false);
  let created = $state<CustomSourceApi | null>(null);

  $effect(() => {
    if (!open) return;
    step = 'type';
    form = emptyForm('git_path');
    problem = '';
    fromServer = {};
    showProblems = false;
    created = null;
  });

  const problems = $derived({ ...formProblems(form), ...fromServer });
  const shown = $derived(showProblems ? problems : {});

  function choose(type: CustomSourceType) {
    form = emptyForm(type);
    step = 'details';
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

<Modal bind:open size="lg" title={step === 'feed' ? t('sources:wizard.feedTitle') : t('sources:wizard.title')} description={step === 'type' ? t('sources:wizard.chooseDescription') : step === 'details' ? typeHint(form.type) : undefined} dismissible={!saving}>
  {#if step === 'type'}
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
      <p class="eyebrow"><Icon name={typeIcons[form.type]} size="sm" /> {typeText(form.type)}</p>
      {#if problem}<Alert tone="error">{problem}</Alert>{/if}
      <SourceFields bind:form problems={shown} {api} {workspaceId} appId={app.id} {repositories} appRepositoryId={app.repositoryId ?? null} />
    </form>
  {:else if created}
    <div class="stack">
      <Alert tone="ok">{t('sources:wizard.feedReady', { name: created.name })}</Alert>
      <IngestHowTo {workspaceId} appId={app.id} sourceId={created.id} {today} />
    </div>
  {/if}
  {#snippet footer()}
    {#if step === 'type'}
      <Button variant="ghost" onclick={() => (open = false)}>{t('common:action.cancel')}</Button>
    {:else if step === 'details'}
      <Button variant="ghost" onclick={() => (step = 'type')} disabled={saving}>{t('sources:wizard.back')}</Button>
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
