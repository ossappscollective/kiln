<!--
  SourceTest: the Test button of a git, feed or JSON address source (docs/api/custom-sources.md, `POST .../custom-sources/test`): a dry run that reads the source now and shows what a first read would
  store (how many marks, the newest few days with their titles, whether a cap cut it, where git was read from). Nothing is stored. A commit subject shown here was read now and is
  not kept. A JSON address gives one number: the test says which (with the unit of the form) and that a real read stores it as today's. A read that failed says why in a sentence, from the code the server sends. Titles and links are text from outside: drawn as text, a link only when it is http(s).
  Props: api, workspaceId, appId, form (the source form to test).
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomTestApi,
    type SourceForm,
    testBody,
    testReady,
    testFailureText,
    testView,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';

  let { api, workspaceId, appId, form }: { api: Api; workspaceId: string; appId: string; form: SourceForm } = $props();

  let busy = $state(false);
  let result = $state<CustomTestApi | null>(null);
  let failure = $state('');
  /** What the form said when it was tested: a result of an earlier form is not shown as the result of this one. */
  let testedFor = $state('');

  const signature = $derived(JSON.stringify(testBody(form)));
  const stale = $derived(result !== null && testedFor !== signature);
  const ready = $derived(testReady(form));
  const view = $derived(result ? testView(result, form.unit.trim() === '' ? null : form.unit.trim()) : null);

  async function run() {
    if (busy || !ready) return;
    busy = true;
    failure = '';
    const sent = signature;
    try {
      result = await api.testCustomSource(workspaceId, appId, testBody(form));
      testedFor = sent;
    } catch (e) {
      result = null;
      failure = e instanceof ApiError ? (testFailureText(e.body) ?? e.message) : t('sources:test.failed');
    } finally {
      busy = false;
    }
  }
</script>

<section class="test" aria-label={t('sources:test.title')}>
  <div class="row">
    <Button variant="secondary" size="sm" icon="play" loading={busy} disabled={!ready} onclick={run}>{t('sources:test.button')}</Button>
    <span class="hint inline">{t('sources:test.hint')}</span>
  </div>
  <div aria-live="polite">
    {#if failure}
      <Alert tone="error" title={t('sources:test.failedTitle')}>{failure}</Alert>
    {:else if view}
      <div class="result" class:stale>
        <p class="headline"><strong>{view.headline}</strong></p>
        {#if stale}<p class="hint">{t('sources:test.stale')}</p>{/if}
        {#if view.rows.length > 0}
          <ul class="sample">
            {#each view.rows as row (row.ref)}
              <li>
                <span class="tabular day">{row.day}</span>
                <span class="title">{row.title}</span>
                {#if row.url}<a href={row.url} target="_blank" rel="noopener noreferrer">{t('sources:mark.open')}</a>{/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#each view.notes as note (note)}<p class="hint">{note}</p>{/each}
      </div>
    {/if}
  </div>
</section>

<style>
  .test {
    display: grid;
    gap: var(--space-2);
  }

  .inline {
    margin: 0;
  }

  .result {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .result.stale {
    opacity: 0.7;
  }

  .headline {
    margin: 0;
  }

  .sample {
    display: grid;
    gap: var(--space-1);
    padding: 0;
    margin: 0;
    font-size: var(--text-sm);
    list-style: none;
  }

  .sample li {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-3);
    align-items: baseline;
  }

  .day {
    color: var(--muted);
  }

  .title {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
