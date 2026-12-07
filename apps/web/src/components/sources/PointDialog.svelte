<!--
  PointDialog: add the number of a day to a line, or correct one (docs/api/custom-sources.md: `PUT .../points/{day}`, needs `sources.write`; docs/adr/0083-custom-series.md). One number a day: a day
  that already has one is replaced, and the dialog says so. A day cannot be in the future (a point is a count that was true on a day), a past day may be corrected by hand, and the day of a
  number being edited does not change. The form is checked with the core's own rule before it is sent and the server checks it again (its sentence is shown if it refuses).
  Props: api, workspaceId, appId, source, point (null: a new one), today (UTC day, the default and the latest allowed), open (bindable), onsaved.
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomPointApi,
    type CustomSourceApi,
    emptyPointForm,
    pointBody,
    pointFormOf,
    pointProblems,
    pointServerProblems,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import TextField from '../ui/TextField.svelte';

  let {
    api,
    workspaceId,
    appId,
    source,
    point = null,
    today,
    open = $bindable(false),
    onsaved,
  }: {
    api: Api;
    workspaceId: string;
    appId: string;
    source: CustomSourceApi;
    point?: CustomPointApi | null | undefined;
    today: string;
    open?: boolean | undefined;
    onsaved: () => void;
  } = $props();

  const uid = $props.id();
  let form = $state(emptyPointForm(''));
  let saving = $state(false);
  let problem = $state('');
  let fromServer = $state<Record<string, string>>({});
  let showProblems = $state(false);

  // A fresh form each time the dialog opens.
  $effect(() => {
    if (!open) return;
    form = point ? pointFormOf(point) : emptyPointForm(today);
    problem = '';
    fromServer = {};
    showProblems = false;
  });

  const problems = $derived({ ...pointProblems(form, today), ...fromServer });
  const shown = $derived(showProblems ? problems : {});

  async function save() {
    showProblems = true;
    const body = pointBody(form, today);
    if (saving || body === null || Object.keys(problems).length > 0) return;
    saving = true;
    problem = '';
    fromServer = {};
    try {
      const done = await api.setCustomPoint(workspaceId, appId, source.id, body.day, body.value);
      open = false;
      if (point) toast.success(t('sources:point.updated'));
      else if (done.replaced) toast.info(t('sources:point.replaced'));
      else toast.success(t('sources:point.added'));
      onsaved();
    } catch (e) {
      if (e instanceof ApiError) {
        fromServer = pointServerProblems(e.body);
        problem = e.message;
      } else problem = t('sources:point.failed');
    } finally {
      saving = false;
    }
  }
</script>

<Modal bind:open size="md" title={point ? t('sources:point.editTitle') : t('sources:point.addTitle')} description={t('sources:point.description', { source: source.name })} dismissible={!saving}>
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
    <TextField label={t('sources:point.day')} type="date" bind:value={form.day} max={today} min="2000-01-01" required readonly={point !== null && point !== undefined} error={shown.day} hint={t('sources:point.dayHint')} />
    <TextField label={t('sources:point.value')} bind:value={form.value} inputmode="decimal" autocomplete="off" spellcheck="false" required error={shown.value} hint={t('sources:point.valueHint')} />
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)} disabled={saving}>{t('common:action.cancel')}</Button>
    <Button variant="primary" type="submit" form="{uid}-form" loading={saving}>{point ? t('sources:point.saveEdit') : t('sources:point.save')}</Button>
  {/snippet}
</Modal>
