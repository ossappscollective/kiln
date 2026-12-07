<!--
  SourceFields: the fields of a custom source (docs/adr/0078-custom-sources.md), shared by the add wizard and the edit dialog. A line of numbers (docs/adr/0083-custom-series.md) has its own
  fields (SeriesFields: name, unit, where the numbers come from) and only a colour to look at: no lane, no watch, no days read again. What it reads from (a git source: the repository, the
  folders, a branch and, as the fallback for a repository where commits cannot be told apart by folder, a filter on the commit subject; a feed: an https address; a pushed-in
  source: nothing), a Test button for the two polled types (a dry run: nothing is stored), and how it looks and acts (lane label, colour, the watch switch and its default, the
  days read again). Everything typed here is sent to the server, which checks it again; a problem is a sentence, never a code.
  Props: form (bindable), problems (by field), api, workspaceId, appId, repositories (the workspace's, or null when they cannot be read), appRepositoryId (the app's own, or null),
  typeLocked (edit: the type never changes; a line of numbers then does not offer the way in again).
-->
<script lang="ts">
  import { CUSTOM_COLOURS, CUSTOM_LIMITS, CUSTOM_WINDOW_DAYS } from '@kiln/core';
  import type { Api } from '../../lib/api.ts';
  import {
    BRANCH_MAX,
    colourText,
    colourVar,
    filterOk,
    type FormProblems,
    type SourceForm,
    typeHint,
    typeText,
    watchDefaultText,
  } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import type { RepositorySummary } from '../../lib/types.ts';
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import TextField from '../ui/TextField.svelte';
  import SeriesFields from './SeriesFields.svelte';
  import SourceTest from './SourceTest.svelte';

  let {
    form = $bindable(),
    problems,
    api,
    workspaceId,
    appId,
    repositories,
    appRepositoryId,
    typeLocked = false,
  }: {
    form: SourceForm;
    problems: FormProblems;
    api: Api;
    workspaceId: string;
    appId: string;
    repositories: RepositorySummary[] | null;
    appRepositoryId: string | null;
    typeLocked?: boolean | undefined;
  } = $props();

  const uid = $props.id();
  const own = $derived(repositories?.find((r) => r.id === appRepositoryId) ?? null);
  const others = $derived((repositories ?? []).filter((r) => r.id !== appRepositoryId));

  function addPath() {
    if (form.paths.length < CUSTOM_LIMITS.pathPrefixes) form.paths = [...form.paths, ''];
  }
  function removePath(i: number) {
    form.paths = form.paths.length > 1 ? form.paths.filter((_, at) => at !== i) : [''];
  }
</script>

<div class="stack">
  {#if form.shape === 'series'}
    <SeriesFields bind:form {problems} {typeLocked} />
  {:else}
    <TextField label={t('sources:field.name')} bind:value={form.name} maxlength={CUSTOM_LIMITS.name} required autocomplete="off" placeholder={t('sources:field.namePlaceholder')} error={problems.name} hint={t('sources:field.nameHint')} />
  {/if}

  {#if form.shape === 'series'}
    <!-- Everything a line of numbers reads from is in SeriesFields, above. -->
  {:else if form.type === 'git_path'}
    <fieldset class="group">
      <legend>{t('sources:git.legend')}</legend>
      <p class="hint lead">{t('sources:git.intro')}</p>

      <div class="field">
        <label for="{uid}-repo">{t('sources:git.repository')}</label>
        <select id="{uid}-repo" bind:value={form.repositoryId} aria-describedby="{uid}-repo-hint">
          <option value="">{own ? t('sources:git.repositoryOwn', { name: own.name }) : t('sources:git.repositoryOwnNone')}</option>
          {#each others as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
        </select>
        <p class="hint" id="{uid}-repo-hint">{t('sources:git.repositoryHint')}</p>
        {#if problems.repositoryId}<p class="field-error">{problems.repositoryId}</p>{/if}
      </div>

      <div class="field" role="group" aria-labelledby="{uid}-paths-label">
        <span class="label" id="{uid}-paths-label">{t('sources:git.paths')}</span>
        {#each form.paths as _path, i (i)}
          <div class="path-row">
            <input
              type="text"
              bind:value={form.paths[i]}
              maxlength={CUSTOM_LIMITS.pathPrefix}
              autocomplete="off"
              spellcheck="false"
              placeholder={t('sources:git.pathPlaceholder')}
              aria-label={t('sources:git.pathN', { n: i + 1 })}
              aria-invalid={problems[`paths.${i}`] ? 'true' : undefined}
            />
            <Button variant="ghost" size="sm" icon="x" iconOnly label={t('sources:git.pathRemove', { n: i + 1 })} onclick={() => removePath(i)} />
          </div>
          {#if problems[`paths.${i}`]}<p class="field-error">{problems[`paths.${i}`]}</p>{/if}
        {/each}
        <div class="row">
          <Button variant="secondary" size="sm" icon="plus" onclick={addPath} disabled={form.paths.length >= CUSTOM_LIMITS.pathPrefixes}>{t('sources:git.pathAdd')}</Button>
        </div>
        <p class="hint">{t('sources:git.pathsHint')}</p>
        {#if problems.paths}<p class="field-error">{problems.paths}</p>{/if}
      </div>

      <TextField label={t('sources:git.branch')} bind:value={form.branch} maxlength={BRANCH_MAX} autocomplete="off" spellcheck="false" placeholder={t('sources:git.branchPlaceholder')} hint={t('sources:git.branchHint')} error={problems.branch} />

      <div class="field">
        <label for="{uid}-filter">{t('sources:git.filter')}</label>
        <input
          id="{uid}-filter"
          type="text"
          bind:value={form.subjectFilter}
          maxlength={CUSTOM_LIMITS.subjectPattern}
          autocomplete="off"
          spellcheck="false"
          placeholder={t('sources:git.filterPlaceholder')}
          aria-describedby="{uid}-filter-hint"
          aria-invalid={problems.subjectFilter || !filterOk(form.subjectFilter) ? 'true' : undefined}
        />
        <p class="hint" id="{uid}-filter-hint">{t('sources:git.filterHint', { max: CUSTOM_LIMITS.subjectSample })}</p>
        {#if problems.subjectFilter}<p class="field-error">{problems.subjectFilter}</p>{/if}
      </div>
    </fieldset>
  {:else if form.type === 'feed'}
    <TextField label={t('sources:feed.url')} type="url" bind:value={form.url} maxlength={CUSTOM_LIMITS.feedUrl} autocomplete="off" spellcheck="false" placeholder={t('sources:feed.urlPlaceholder')} hint={t('sources:feed.urlHint')} error={problems.url} />
  {:else}
    <p class="muted small">{typeHint('ingest')}</p>
  {/if}

  {#if form.type !== 'ingest'}
    <SourceTest {api} {workspaceId} {appId} {form} />
  {/if}

  <Disclosure summary={t('sources:look.summary')}>
    <div class="stack">
      {#if form.shape !== 'series'}
        <TextField label={t('sources:look.lane')} bind:value={form.lane} maxlength={CUSTOM_LIMITS.name} autocomplete="off" placeholder={form.name} hint={t('sources:look.laneHint')} error={problems.lane} />
      {/if}

      <fieldset class="group tight">
        <legend>{t('sources:look.colour')}</legend>
        <div class="swatches">
          <label class="swatch">
            <input type="radio" name="{uid}-colour" value="" bind:group={form.colour} />
            <span>{t('sources:look.colourAuto')}</span>
          </label>
          {#each CUSTOM_COLOURS as c (c)}
            <label class="swatch">
              <input type="radio" name="{uid}-colour" value={c} bind:group={form.colour} />
              <i class="key" style="--c: {colourVar(c)}"></i>
              <span>{colourText(c)}</span>
            </label>
          {/each}
        </div>
        <p class="hint">{form.shape === 'series' ? t('sources:series.colourHint') : t('sources:look.colourHint')}</p>
      </fieldset>

      {#if form.shape !== 'series'}
        <div class="field">
          <label class="check" for="{uid}-watch">
            <input id="{uid}-watch" type="checkbox" bind:checked={form.watch} aria-describedby="{uid}-watch-hint" />
            {t('sources:watch.label')}
          </label>
          <p class="hint" id="{uid}-watch-hint">{watchDefaultText(form.type)} {t('sources:watch.explain')}</p>
        </div>
      {/if}

      {#if form.shape !== 'series' && form.type !== 'ingest'}
        <div class="field">
          <label for="{uid}-window">{t('sources:window.label')}</label>
          <input id="{uid}-window" type="number" min="0" max="30" step="1" inputmode="numeric" bind:value={form.windowDays} aria-describedby="{uid}-window-hint" aria-invalid={problems.windowDays ? 'true' : undefined} />
          <p class="hint" id="{uid}-window-hint">{t('sources:window.hint', { type: typeText(form.type), days: CUSTOM_WINDOW_DAYS[form.type] })}</p>
          {#if problems.windowDays}<p class="field-error">{problems.windowDays}</p>{/if}
        </div>
      {/if}
    </div>
  </Disclosure>
</div>

<style>
  .group {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    margin: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }

  .group.tight {
    padding: 0;
    border: 0;
  }

  legend {
    padding: 0 var(--space-2);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  .group.tight legend {
    padding: 0;
    margin-bottom: var(--space-2);
  }

  .lead {
    margin: 0;
  }

  .label {
    display: block;
    margin-bottom: var(--space-1);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .path-row {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    margin-bottom: var(--space-2);
  }

  .path-row input {
    flex: 1;
    min-width: 0;
  }

  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .swatch {
    display: inline-flex;
    gap: var(--space-2);
    align-items: center;
    min-height: calc(var(--control-md) - 8px);
    padding: 0 var(--space-3);
    font-size: var(--text-sm);
    cursor: pointer;
    border: 1px solid var(--line-strong);
    border-radius: 999px;
  }

  .swatch:has(input:checked) {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }

  .swatch:has(input:focus-visible) {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .swatch input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .key {
    display: inline-block;
    width: 10px;
    height: 10px;
    background: var(--c);
    border-radius: 50%;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }
</style>
