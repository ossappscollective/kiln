<!--
  MarkFields: the fields of one mark by hand (docs/api/custom-sources.md, `POST .../marks`): a title, a day, an optional link and an optional kind label (`post`, `release notes`). Shared by
  the marks manager and the "Add an outside event" dialog of the Lifecycle page. A mark is a dated point: it says that something happened, never what it did to the numbers.
  Props: form (bindable), problems (by field).
-->
<script lang="ts">
  import { CUSTOM_LIMITS } from '@kiln/core';
  import type { MarkForm } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import TextField from '../ui/TextField.svelte';

  let { form = $bindable(), problems }: { form: MarkForm; problems: Record<string, string> } = $props();
</script>

<div class="stack">
  <TextField label={t('sources:mark.title')} bind:value={form.title} maxlength={CUSTOM_LIMITS.title} required autocomplete="off" error={problems.title} hint={t('sources:mark.titleHint')} />
  <TextField label={t('sources:mark.day')} type="date" bind:value={form.day} required error={problems.day} />
  <TextField label={t('sources:mark.url')} type="url" bind:value={form.url} maxlength={CUSTOM_LIMITS.url} autocomplete="off" spellcheck="false" placeholder={t('sources:mark.urlPlaceholder')} error={problems.url} hint={t('sources:mark.urlHint')} />
  <TextField label={t('sources:mark.kind')} bind:value={form.kind} maxlength={CUSTOM_LIMITS.label} autocomplete="off" placeholder={t('sources:mark.kindPlaceholder')} hint={t('sources:mark.kindHint')} />
</div>
