<!--
  MarkDialog: add a mark by hand to a pushed-in source, or edit one (docs/api/custom-sources.md: `POST` and `PATCH .../marks`, needs `sources.write`). Only a mark that came in by a push,
  by hand or from a file is edited; a git mark holds no text and a feed item is read again. The form is checked with the server's own limits before it is sent, and the server checks
  it again (its sentence is shown if it refuses).
  Props: api, workspaceId, appId, source, mark (null: a new one), today (UTC day, the default), open (bindable), onsaved.
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomMarkApi,
    type CustomSourceApi,
    emptyMarkForm,
    markBody,
    markFormOf,
    markPatch,
    markProblems,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import MarkFields from './MarkFields.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    mark = null,
    today,
    open = $bindable(false),
    onsaved,
  }: {
    api: Api;
    workspaceId: string;
    appId: string;
    source: CustomSourceApi;
    mark?: CustomMarkApi | null | undefined;
    today: string;
    open?: boolean | undefined;
    onsaved: () => void;
  } = $props();

  const uid = $props.id();
  let form = $state(emptyMarkForm(''));
  let saving = $state(false);
  let problem = $state('');
  let showProblems = $state(false);

  // A fresh form each time the dialog opens.
  $effect(() => {
    if (!open) return;
    form = mark ? markFormOf(mark) : emptyMarkForm(today);
    problem = '';
    showProblems = false;
  });

  const problems = $derived(markProblems(form, today));
  const shown = $derived(showProblems ? problems : {});

  async function save() {
    showProblems = true;
    if (saving || Object.keys(problems).length > 0) return;
    saving = true;
    problem = '';
    try {
      if (mark) {
        const patch = markPatch(form, mark);
        if (Object.keys(patch).length > 0) await api.updateCustomMark(workspaceId, appId, source.id, mark.id, patch);
      } else {
        const done = await api.addCustomMark(workspaceId, appId, source.id, markBody(form));
        if (done.duplicate) toast.info(t('sources:mark.duplicate'));
      }
      open = false;
      toast.success(mark ? t('sources:mark.updated') : t('sources:mark.added'));
      onsaved();
    } catch (e) {
      problem = e instanceof ApiError ? e.message : t('sources:mark.failed');
    } finally {
      saving = false;
    }
  }
</script>

<Modal bind:open size="md" title={mark ? t('sources:mark.editTitle') : t('sources:mark.addTitle')} description={t('sources:mark.addDescription', { source: source.name })} dismissible={!saving}>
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
    <MarkFields bind:form problems={shown} />
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>{t('common:action.cancel')}</Button>
    <Button variant="primary" type="submit" form="{uid}-form" loading={saving}>{mark ? t('sources:mark.saveEdit') : t('sources:mark.save')}</Button>
  {/snippet}
</Modal>
