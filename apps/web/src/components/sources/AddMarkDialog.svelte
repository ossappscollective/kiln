<!--
  AddMarkDialog: "Add an outside event" on the Lifecycle page (docs/adr/0078-custom-sources.md): a mark by hand (a title, a day, an optional link and kind label) in one of the app's pushed-in
  sources, so a blog post or a campaign that Kiln cannot see is drawn next to the vitals. With several pushed-in sources the person picks one; with none the dialog offers to make one called
  "Notes" (or points to the Sources settings). Needs `sources.write`. A mark says that something happened on a day; it never says what it did to the numbers.
  Props: api, workspaceId, app (the record), sources (the app's, or null when they could not be read), today (UTC day), open (bindable), onsaved (reload the page).
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import { appAddress } from '../../lib/app-scope.ts';
  import {
    type CustomSourceApi,
    emptyMarkForm,
    markBody,
    markProblems,
    pushedSources,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { AppSummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import MarkFields from './MarkFields.svelte';

  let {
    api,
    workspaceId,
    app,
    sources,
    today,
    open = $bindable(false),
    onsaved,
  }: {
    api: Api;
    workspaceId: string;
    app: AppSummary;
    sources: CustomSourceApi[] | null;
    today: string;
    open?: boolean | undefined;
    onsaved: () => void;
  } = $props();

  const uid = $props.id();
  let form = $state(emptyMarkForm(''));
  let sourceId = $state('');
  /** A source made here, before the list is read again. */
  let made = $state<CustomSourceApi[]>([]);
  let saving = $state(false);
  let making = $state(false);
  let problem = $state('');
  let showProblems = $state(false);

  const pushed = $derived(pushedSources([...(sources ?? []), ...made]));
  const chosen = $derived(pushed.find((s) => s.id === sourceId) ?? pushed[0] ?? null);
  const problems = $derived(markProblems(form, today));
  const shown = $derived(showProblems ? problems : {});
  const settingsHref = $derived(`${appAddress(app.id, 'settings', app.platform)}?section=sources`);

  // A fresh form each time the dialog opens.
  $effect(() => {
    if (!open) return;
    form = emptyMarkForm(today);
    sourceId = '';
    made = [];
    problem = '';
    showProblems = false;
  });

  async function makeSource() {
    if (making) return;
    making = true;
    problem = '';
    try {
      const done = await api.createCustomSource(workspaceId, app.id, { name: t('sources:lifecycle.defaultName'), type: 'ingest', config: {} });
      made = [...made, done.source];
      sourceId = done.source.id;
    } catch (e) {
      problem = e instanceof ApiError ? e.message : t('sources:wizard.failed');
    } finally {
      making = false;
    }
  }

  async function save() {
    showProblems = true;
    if (saving || !chosen || Object.keys(problems).length > 0) return;
    saving = true;
    problem = '';
    try {
      const done = await api.addCustomMark(workspaceId, app.id, chosen.id, markBody(form));
      open = false;
      if (done.duplicate) toast.info(t('sources:mark.duplicate'));
      else toast.success(t('sources:mark.added'));
      onsaved();
    } catch (e) {
      problem = e instanceof ApiError ? e.message : t('sources:mark.failed');
    } finally {
      saving = false;
    }
  }
</script>

<Modal bind:open size="md" title={t('sources:lifecycle.title')} description={t('sources:lifecycle.description')} dismissible={!saving && !making}>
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
    {#if sources === null && made.length === 0}
      <Alert tone="warn">{t('sources:lifecycle.unreadable')}</Alert>
    {/if}
    {#if pushed.length === 0}
      <div class="stack">
        <p>{t('sources:lifecycle.none')}</p>
        <div class="row">
          <Button variant="secondary" icon="plus" loading={making} onclick={makeSource}>{t('sources:lifecycle.make', { name: t('sources:lifecycle.defaultName') })}</Button>
          <a href={settingsHref}>{t('sources:lifecycle.openSettings')}</a>
        </div>
      </div>
    {:else}
      {#if pushed.length > 1}
        <div class="field">
          <label for="{uid}-source">{t('sources:lifecycle.source')}</label>
          <select id="{uid}-source" value={chosen?.id ?? ''} onchange={(e) => (sourceId = e.currentTarget.value)}>
            {#each pushed as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
          </select>
        </div>
      {:else if chosen}
        <p class="muted small">{t('sources:lifecycle.into', { source: chosen.name })}</p>
      {/if}
      <MarkFields bind:form problems={shown} />
    {/if}
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>{t('common:action.cancel')}</Button>
    <Button variant="primary" type="submit" form="{uid}-form" loading={saving} disabled={!chosen}>{t('sources:mark.save')}</Button>
  {/snippet}
</Modal>

<style>
  .small {
    margin: 0;
    font-size: var(--text-sm);
  }
</style>
