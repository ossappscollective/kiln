<!--
  IngestHowTo: how to feed a pushed-in source (docs/api/custom-sources.md, `POST .../custom-sources/{sourceId}/ingest`, or for a line of numbers `POST .../points`): the address, a call to paste
  (curl), and the one rule that matters: give Zapier, n8n or IFTTT a token that has ONLY the scope `marks.ingest`, limited to this app, so a leaked token can add marks or numbers and do nothing
  else. The token itself is made on the API tokens page and is never shown here; the example holds a placeholder.
  Props: workspaceId, appId, sourceId, shape (`marks`, the default, or `series`), today (UTC day, for the example).
-->
<script lang="ts">
  import type { CustomShape } from '@kiln/core';
  import { ingestCurl, ingestUrl, pointsCurl, pointsUrl, tokensHref } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import CopyButton from '../ui/CopyButton.svelte';
  import CopyValue from '../ui/CopyValue.svelte';

  let { workspaceId, appId, sourceId, shape = 'marks', today }: { workspaceId: string; appId: string; sourceId: string; shape?: CustomShape | undefined; today: string } = $props();

  const series = $derived(shape === 'series');
  const url = $derived((series ? pointsUrl : ingestUrl)(location.origin, workspaceId, appId, sourceId));
  const curl = $derived((series ? pointsCurl : ingestCurl)(url, today));
</script>

<section class="how" aria-label={t('sources:ingest.title')}>
  <h4>{t('sources:ingest.title')}</h4>
  <p class="muted small">{series ? t('sources:ingest.seriesIntro') : t('sources:ingest.intro')}</p>

  <p class="label">{t('sources:ingest.url')}</p>
  <CopyValue value={url} copyLabel={t('sources:ingest.copyUrl')} />

  <p class="label">{t('sources:ingest.example')}</p>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex: a scrollable region must be reachable by keyboard -->
  <pre class="code" tabindex="0" aria-label={series ? t('sources:ingest.seriesExampleLabel') : t('sources:ingest.exampleLabel')}>{curl}</pre>
  <div class="row"><CopyButton value={curl} label={t('sources:ingest.copyExample')} /></div>

  <div class="token">
    <p class="small"><strong>{t('sources:ingest.tokenTitle')}</strong> {series ? t('sources:ingest.seriesTokenBody') : t('sources:ingest.tokenBody')}</p>
    <p class="small"><a href={tokensHref}>{t('sources:ingest.tokenLink')}</a></p>
  </div>
  <p class="muted small">{series ? t('sources:ingest.seriesFields') : t('sources:ingest.fields')}</p>
</section>

<style>
  .how {
    display: grid;
    gap: var(--space-2);
  }

  h4 {
    margin: 0;
    font-size: var(--text-md);
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .label {
    margin: var(--space-2) 0 0;
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .code {
    max-width: 100%;
    padding: var(--space-3);
    margin: 0;
    overflow-x: auto;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    white-space: pre;
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .code:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .token {
    display: grid;
    gap: var(--space-1);
    padding: var(--space-3);
    background: var(--info-bg);
    border-radius: var(--radius-md);
  }
</style>
