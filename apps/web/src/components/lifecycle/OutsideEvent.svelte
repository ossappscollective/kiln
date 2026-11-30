<!--
  OutsideEvent: the part of the Lifecycle drawer for a mark from outside Kiln (docs/adr/0078-custom-sources.md). It says plainly that the event is NOT Kiln's own ("Outside Kiln"), names the
  source and its type, shows the title (the first mark's; a git mark has none because Kiln stores no commit text), the link when it is http(s), and how many marks the source has on that day.
  The day's marks open on request (`GET .../custom-sources/{sourceId}/marks?day=`): for a git source that call reads the commit subjects from the repository for this answer only, and the note
  says so. Everything here is text from outside, drawn as text; a link only through `markLink`. The before-and-after reading of the drawer is unchanged: a mark says that something happened,
  never that it caused a move.
  Props: event (a `custom` event), api (client), workspaceId, appId (the record).
-->
<script lang="ts">
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    type CustomMarksApi,
    DAY_MARKS_LIMIT,
    markLink,
    markTitle,
    outsideText,
    sourceLine,
    titlesNote,
    typeIcons,
  } from '../../lib/custom-sources/custom-sources.ts';
  import type { LifecycleEventApi } from '../../lib/lifecycle/lifecycle.ts';
  import { t } from '../../lib/i18n/t.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';

  let { event, api, workspaceId, appId }: { event: LifecycleEventApi; api: Api; workspaceId: string; appId: string } = $props();

  const c = $derived(event.custom ?? null);
  const git = $derived(c?.sourceType === 'git_path');
  const link = $derived(markLink(c?.url));
  // The first five marks come with the event; the day's whole list (and, for git, the commit subjects) is read when asked.
  const hasMore = $derived(c !== null && c.count > c.items.length);
  const canExpand = $derived(c !== null && (git || hasMore));

  let day = $state<CustomMarksApi | null>(null);
  let busy = $state(false);
  let problem = $state('');
  let forEvent = '';

  // Another event starts closed: the marks of the old day are not this one's.
  $effect(() => {
    const id = event.id;
    if (id !== forEvent) {
      forEvent = id;
      day = null;
      problem = '';
    }
  });

  async function read() {
    if (!c || busy) return;
    busy = true;
    problem = '';
    const asked = event.id;
    try {
      const marks = await api.customMarks(workspaceId, appId, c.sourceId, { day: event.day, limit: DAY_MARKS_LIMIT });
      if (asked === event.id) day = marks;
    } catch (e) {
      if (asked === event.id) problem = e instanceof ApiError && e.message ? e.message : t('sources:drawer.readFailed');
    } finally {
      busy = false;
    }
  }
</script>

{#if c}
  <section class="outside" aria-label={outsideText()} data-testid="lifecycle-outside">
    <p class="eyebrow">
      <Badge tone="accent" icon="external-link">{outsideText()}</Badge>
    </p>
    <p class="source"><Icon name={typeIcons[c.sourceType]} size="sm" /> <span>{sourceLine(c)}</span></p>
    <p class="muted small">{t('sources:drawer.hint')}</p>

    {#if event.title}
      <p class="title">{event.title}</p>
    {:else if git}
      <p class="muted small">{t('sources:drawer.gitNoTitle')}</p>
    {/if}
    {#if c.markLabel}<p class="small"><Badge tone="neutral">{c.markLabel}</Badge></p>{/if}
    {#if link}<p class="small"><a href={link} target="_blank" rel="noopener noreferrer">{t('sources:mark.open')}</a></p>{/if}
    <p class="small tabular">{t('sources:drawer.count', { count: c.count })}</p>

    {#if !day && !git && c.items.length > 1}
      <ul class="items">
        {#each c.items as item, i (i)}
          {@const itemLink = markLink(item.url)}
          <li>
            <span>{item.title ?? t('sources:mark.noTitle')}</span>
            {#if item.label}<Badge tone="neutral">{item.label}</Badge>{/if}
            {#if itemLink}<a href={itemLink} target="_blank" rel="noopener noreferrer">{t('sources:mark.open')}</a>{/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if canExpand && !day}
      <div class="row">
        <Button variant="secondary" size="sm" icon={git ? 'git-commit' : 'list'} loading={busy} onclick={read}>{git ? t('sources:drawer.showCommits') : t('sources:drawer.showAll', { count: c.count })}</Button>
      </div>
    {/if}
    {#if problem}<Alert tone="error">{problem}</Alert>{/if}

    {#if day}
      <div aria-live="polite">
        {#if day.marks.length === 0}
          <p class="muted small">{t('sources:drawer.noMarks')}</p>
        {:else}
          <ul class="items">
            {#each day.marks as m (m.id)}
              {@const markHref = markLink(m.url)}
              <li>
                <span>{git && !m.title ? t('sources:drawer.commitNoTitle') : markTitle(m)}</span>
                {#if m.label}<Badge tone="neutral">{m.label}</Badge>{/if}
                {#if markHref}<a href={markHref} target="_blank" rel="noopener noreferrer">{t('sources:mark.open')}</a>{/if}
              </li>
            {/each}
          </ul>
          {#if day.total > day.marks.length}<p class="muted small">{t('sources:drawer.moreMarks', { count: day.total - day.marks.length })}</p>{/if}
        {/if}
        {#if titlesNote(day.titlesRead)}<p class="muted small">{titlesNote(day.titlesRead)}</p>{/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .outside {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .eyebrow {
    margin: 0;
  }

  .source {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    overflow-wrap: anywhere;
  }

  .title {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .items {
    display: grid;
    gap: var(--space-2);
    padding: 0;
    margin: 0;
    font-size: var(--text-sm);
    list-style: none;
  }

  .items li {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    align-items: baseline;
    overflow-wrap: anywhere;
  }
</style>
