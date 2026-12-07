<!--
  SeriesFields: the fields of a line of numbers from outside Kiln (docs/adr/0083-custom-series.md): its name, the short unit shown next to each number, and where the numbers come from:
  "I push the numbers (webhook)" (a tool such as Zapier, n8n or IFTTT, or typed by hand, or a CSV file) or "Read a JSON address" (one number read from a public https address by a dot path,
  every few hours, only today's value written). The way in cannot be changed once the source exists (`typeLocked`). The name, the unit and everything read from an address is text from outside:
  drawn as text. Shared by the add wizard and the edit dialog through SourceFields.
  Props: form (bindable), problems (by field), typeLocked.
-->
<script lang="ts">
  import { CUSTOM_LIMITS } from '@kiln/core';
  import { type FormProblems, kindHint, kindIcon, kindText, SERIES_TYPES, type SourceForm } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import Icon from '../ui/Icon.svelte';
  import TextField from '../ui/TextField.svelte';

  let { form = $bindable(), problems, typeLocked = false }: { form: SourceForm; problems: FormProblems; typeLocked?: boolean | undefined } = $props();

  const uid = $props.id();
</script>

<TextField label={t('sources:field.name')} bind:value={form.name} maxlength={CUSTOM_LIMITS.name} required autocomplete="off" placeholder={t('sources:series.namePlaceholder')} error={problems.name} hint={t('sources:series.nameHint')} />
<TextField label={t('sources:series.unit')} bind:value={form.unit} maxlength={CUSTOM_LIMITS.unit} autocomplete="off" placeholder={t('sources:series.unitPlaceholder')} error={problems.unit} hint={t('sources:series.unitHint')} />

{#if !typeLocked}
  <fieldset class="group">
    <legend>{t('sources:series.how')}</legend>
    <div class="ways">
      {#each SERIES_TYPES as type (type)}
        <label class="way">
          <input type="radio" name="{uid}-way" value={type} bind:group={form.type} />
          <span class="text">
            <strong><Icon name={kindIcon(type, 'series')} size="sm" /> {type === 'ingest' ? t('sources:series.howPush') : t('sources:series.howRead')}</strong>
            <span class="muted">{type === 'ingest' ? t('sources:series.howPushHint') : t('sources:series.howReadHint')}</span>
          </span>
        </label>
      {/each}
    </div>
  </fieldset>
{/if}

{#if form.type === 'json_url'}
  <TextField label={t('sources:series.url')} type="url" bind:value={form.url} maxlength={CUSTOM_LIMITS.feedUrl} autocomplete="off" spellcheck="false" placeholder={t('sources:series.urlPlaceholder')} hint={t('sources:series.urlHint')} error={problems.url} />
  <TextField label={t('sources:series.path')} bind:value={form.path} maxlength={CUSTOM_LIMITS.jsonPath} autocomplete="off" spellcheck="false" placeholder={t('sources:series.pathPlaceholder')} hint={t('sources:series.pathHint')} error={problems.path} />
  <p class="hint">{t('sources:series.readHint')}</p>
{:else if typeLocked}
  <p class="muted small">{kindText(form.type, 'series')}: {kindHint(form.type, 'series')}</p>
{/if}

<style>
  .group {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    margin: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }

  legend {
    padding: 0 var(--space-2);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  .ways {
    display: grid;
    gap: var(--space-2);
  }

  .way {
    display: flex;
    gap: var(--space-3);
    align-items: flex-start;
    padding: var(--space-2) var(--space-3);
    cursor: pointer;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-md);
  }

  .way:has(input:checked) {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }

  .way:has(input:focus-visible) {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .way input {
    margin-top: 4px;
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
</style>
