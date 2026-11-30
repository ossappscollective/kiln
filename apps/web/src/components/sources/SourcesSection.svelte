<!--
  SourcesSection: the "Custom sources" section of the app Settings (docs/adr/0078-custom-sources.md, docs/api/custom-sources.md). Data from outside Kiln (a website followed through git history,
  posts pushed in by Zapier, n8n or IFTTT or typed by hand, an RSS or Atom feed) that the Lifecycle page draws next to the store vitals, one lane per source. Each record of the app has its
  own sources (at most ten). Everyone who can read analytics sees the list read-only; adding, changing, refreshing and deleting a source and editing its marks needs `sources.write` (member
  and above). Nothing here changes a store. Everything from outside (names, titles, links, feed titles, commit subjects) is text, never markup.
  Props: api, workspaceId, role, members (the records in scope), now.
-->
<script lang="ts">
  import { CUSTOM_LIMITS, can, dateToDay, type Role } from '@kiln/core';
  import { untrack } from 'svelte';
  import { ApiError, type Api } from '../../lib/api.ts';
  import type { CustomSourceApi } from '../../lib/custom-sources/custom-sources.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { platformLabel } from '../../lib/portfolio.ts';
  import type { AppSummary, RepositorySummary } from '../../lib/types.ts';
  import SettingsCard from '../app/settings/SettingsCard.svelte';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import PlatformBadge from '../ui/PlatformBadge.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import SourceCard from './SourceCard.svelte';
  import SourceWizard from './SourceWizard.svelte';

  let { api, workspaceId, role, members, now }: { api: Api; workspaceId: string; role: Role; members: AppSummary[]; now: number } = $props();

  const canWrite = $derived(can(role, 'sources.write'));
  const today = $derived(dateToDay(now));

  let lists = $state<Record<string, CustomSourceApi[] | undefined>>({});
  let problems = $state<Record<string, string | undefined>>({});
  /** The repositories of the workspace, for a git source's repository choice; null when they cannot be read (a viewer), the choice is then the app's own. */
  let repositories = $state<RepositorySummary[] | null>(null);
  let adding = $state<AppSummary | null>(null);
  let addOpen = $state(false);
  let generation = 0;

  const key = $derived(`${workspaceId}/${members.map((m) => m.id).join(',')}`);

  async function load(list: AppSummary[], keep = false) {
    const mine = ++generation;
    if (!keep) {
      lists = {};
      problems = {};
    }
    await Promise.all(
      list.map(async (app) => {
        try {
          const read = await api.customSources(workspaceId, app.id);
          if (mine !== generation) return;
          lists = { ...lists, [app.id]: read.sources };
          problems = { ...problems, [app.id]: undefined };
        } catch (e) {
          if (mine !== generation) return;
          problems = { ...problems, [app.id]: e instanceof ApiError && e.message ? e.message : t('sources:section.loadFailed') };
        }
      }),
    );
  }

  $effect(() => {
    void key;
    untrack(() => void load(members));
  });

  // Repositories are read only for people who may add a source: that is who chooses one.
  $effect(() => {
    const space = workspaceId;
    void key;
    if (!canWrite || !can(role, 'repositories.read')) {
      untrack(() => (repositories = null));
      return;
    }
    let current = true;
    api
      .repositories(space)
      .then((r) => {
        if (current) repositories = r.repositories;
      })
      .catch(() => {
        if (current) repositories = null;
      });
    return () => {
      current = false;
    };
  });

  const reload = () => load(members, true);

  function startAdd(app: AppSummary) {
    adding = app;
    addOpen = true;
  }
</script>

<SettingsCard title={t('sources:section.title')} icon="globe" description={t('sources:section.description')}>
  {#each members as app (app.id)}
    {@const list = lists[app.id]}
    {@const problem = problems[app.id]}
    <section class="record" aria-label={t('sources:section.recordLabel', { platform: platformLabel(app.platform) })} data-testid="sources-{app.platform}">
      {#if members.length > 1}<p class="who"><PlatformBadge platform={app.platform} tinted /></p>{/if}
      {#if problem}
        <Alert tone="error">{problem}</Alert>
      {:else if !list}
        <div role="status" aria-label={t('sources:section.loading')} class="stack"><Skeleton width="50%" height="16px" /><Skeleton width="100%" height="96px" /></div>
      {:else}
        <div class="bar">
          <p class="muted small">{t('sources:section.count', { count: list.length, max: CUSTOM_LIMITS.sourcesPerApp })}</p>
          <span class="spacer"></span>
          {#if canWrite}
            <Button size="sm" variant="primary" icon="plus" disabled={list.length >= CUSTOM_LIMITS.sourcesPerApp} onclick={() => startAdd(app)}>{t('sources:section.add')}</Button>
          {/if}
        </div>
        {#if list.length === 0}
          <EmptyState icon="globe" title={t('sources:section.emptyTitle')} description={canWrite ? t('sources:section.emptyBody') : t('sources:section.emptyViewer')} />
        {:else}
          <div class="list">
            {#each list as source, i (source.id)}
              <SourceCard {api} {workspaceId} {app} {source} order={i} {canWrite} {repositories} {today} {now} onchanged={reload} />
            {/each}
          </div>
        {/if}
        {#if !canWrite}<p class="muted small">{t('sources:section.readOnly')}</p>{/if}
      {/if}
    </section>
  {/each}
</SettingsCard>

{#if adding}
  <SourceWizard {api} {workspaceId} app={adding} {repositories} {today} bind:open={addOpen} oncreated={reload} />
{/if}

<style>
  .record {
    display: grid;
    gap: var(--space-3);
  }

  .record + .record {
    padding-top: var(--space-4);
    border-top: 1px solid var(--line);
  }

  .who {
    margin: 0;
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
  }

  .spacer {
    flex: 1;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .list {
    display: grid;
    gap: var(--space-3);
  }
</style>
