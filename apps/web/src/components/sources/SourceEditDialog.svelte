<!--
  SourceEditDialog: change a custom source (docs/api/custom-sources.md, `PATCH .../custom-sources/{sourceId}`, needs `sources.write`): its name, lane label, colour, watch switch, the days read
  again and what it reads from. The type never changes. Only what changed is sent; a new address or folders start a read from the beginning (the server says so with `changed`).
  Props: api, workspaceId, appId, source, repositories, appRepositoryId, open (bindable), onsaved.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomSourceApi,
    formFromSource,
    formProblems,
    type FormProblems,
    patchBody,
    serverProblems,
    type SourceForm,
    kindText,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { RepositorySummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import SourceFields from './SourceFields.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    repositories,
    appRepositoryId,
    open = $bindable(false),
    onsaved,
  }: {
    api: Api;
    workspaceId: string;
    appId: string;
    source: CustomSourceApi;
    repositories: RepositorySummary[] | null;
    appRepositoryId: string | null;
    open?: boolean | undefined;
    onsaved: () => void;
  } = $props();

  const uid = $props.id();
  let form = $state<SourceForm>(untrack(() => formFromSource(source)));
  let saving = $state(false);
  let problem = $state('');
  let fromServer = $state<FormProblems>({});
  let showProblems = $state(false);

  // A fresh form from the source each time the dialog opens.
  $effect(() => {
    if (!open) return;
    form = formFromSource(source);
    problem = '';
    fromServer = {};
    showProblems = false;
  });

  const problems = $derived({ ...formProblems(form), ...fromServer });
  const shown = $derived(showProblems ? problems : {});
  const body = $derived(patchBody(form, source));
  const configChanged = $derived('config' in body);

  async function save() {
    showProblems = true;
    if (saving || Object.keys(problems).length > 0) return;
    if (Object.keys(body).length === 0) {
      open = false;
      return;
    }
    saving = true;
    problem = '';
    fromServer = {};
    try {
      await api.updateCustomSource(workspaceId, appId, source.id, body);
      open = false;
      toast.success(t('sources:edit.saved'));
      onsaved();
    } catch (e) {
      if (e instanceof ApiError) {
        fromServer = serverProblems(e.body);
        problem = e.message;
      } else problem = t('sources:edit.failed');
    } finally {
      saving = false;
    }
  }
</script>

<Modal bind:open size="lg" title={t('sources:edit.title')} description={t('sources:edit.description', { type: kindText(source.type, source.shape) })} dismissible={!saving}>
  <form
    id="{uid}-form"
    class="stack"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    {#if problem}<Alert tone="error">{problem}</Alert>{/if}
    <SourceFields bind:form problems={shown} {api} {workspaceId} {appId} {repositories} {appRepositoryId} typeLocked />
    {#if configChanged}<Alert tone="info">{t('sources:edit.configChanged')}</Alert>{/if}
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>{t('common:action.cancel')}</Button>
    <Button variant="primary" type="submit" form="{uid}-form" loading={saving}>{t('sources:edit.save')}</Button>
  {/snippet}
</Modal>
