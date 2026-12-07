<!--
  ReleaseCommits: the commits of one release, opened on demand ("Show commits"): "23 commits by 4 authors in v2.7.1…v2.8.0", the newest few first with
  "Show more", and where they were read from (the local clone, or GitHub when there is no clone). Nothing is read until the button is pressed, so
  a page of releases costs no git. A release with nothing to show says why (no repository, no tag, no earlier release) instead of failing.
  Commit subjects and author names are text a third party wrote: they are drawn as plain text (escaped), never as markup, and are already capped by
  the server. Props: api, workspaceId, appId, version.
-->
<script lang="ts">
  import { type Api, ApiError } from '../../lib/api.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    COMMITS_FIRST,
    COMMITS_STEP,
    commitByline,
    commitFilesText,
    commitsSourceText,
    commitsStateText,
    commitsSummary,
    cutText,
    filesText,
    moreCommits,
    proposalNote,
    type ReleaseCommitsApi,
    shortCommit,
    visibleCommits,
  } from '../../lib/release-links/release-links.ts';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import Skeleton from '../ui/Skeleton.svelte';

  let { api, workspaceId, appId, version }: { api: Api; workspaceId: string; appId: string; version: string } = $props();

  let opened = $state(false);
  let loading = $state(false);
  let problem = $state('');
  let result = $state<ReleaseCommitsApi | null>(null);
  let shown = $state(COMMITS_FIRST);
  let generation = 0;

  // Another release (or app) starts closed: the commits of the old one are not the new one's.
  const key = $derived(`${workspaceId}/${appId}/${version}`);
  let openFor = '';
  $effect(() => {
    const next = key;
    if (next === openFor) return;
    openFor = next;
    generation += 1;
    opened = false;
    loading = false;
    problem = '';
    result = null;
    shown = COMMITS_FIRST;
  });

  async function open() {
    opened = true;
    if (result !== null || loading) return;
    const mine = ++generation;
    loading = true;
    problem = '';
    try {
      const read = await api.releaseCommits(workspaceId, appId, version);
      if (mine !== generation) return;
      result = read;
    } catch (e) {
      if (mine !== generation) return;
      problem = e instanceof ApiError ? e.message : t('release-links:commits.failed');
    } finally {
      if (mine === generation) loading = false;
    }
  }

  const summary = $derived(result ? commitsSummary(result) : null);
  const list = $derived(result ? visibleCommits(result, shown) : []);
  const more = $derived(result ? moreCommits(result, shown) : 0);
  const uid = $props.id();
</script>

<section class="commits" aria-label={t('release-links:commits.label', { version })} data-testid="release-commits">
  <div class="head">
    <h4>{t('release-links:commits.title')}</h4>
    {#if !opened}
      <Button size="sm" variant="secondary" icon="git-commit" onclick={open}>{t('release-links:commits.show')}</Button>
    {:else}
      <Button size="sm" variant="ghost" onclick={() => (opened = false)} aria-controls="{uid}-body" aria-expanded="true">{t('release-links:commits.hide')}</Button>
    {/if}
  </div>
  {#if opened}
    <div id="{uid}-body" class="body" aria-live="polite">
      {#if loading}
        <div role="status" aria-label={t('release-links:commits.loading')} class="stack"><Skeleton width="60%" height="16px" /><Skeleton width="100%" height="48px" /></div>
      {:else if problem}
        <Alert tone="error">{problem}</Alert>
      {:else if result && result.state !== 'ok'}
        <p class="muted">{commitsStateText(result.state)}</p>
      {:else if result}
        <p class="summary">{summary}</p>
        {#if filesText(result)}<p class="muted small">{filesText(result)}</p>{/if}
        {#if proposalNote(result)}<p class="muted small">{proposalNote(result)}</p>{/if}
        <ul class="list">
          {#each list as c (c.sha)}
            <li>
              <code class="sha">{shortCommit(c.sha)}</code>
              <span class="subject">{c.subject}</span>
              <span class="meta muted small">{commitByline(c)} · {commitFilesText(c.files)}</span>
            </li>
          {/each}
        </ul>
        {#if more > 0}
          <Button size="sm" variant="ghost" onclick={() => (shown += COMMITS_STEP)}>{t('release-links:commits.more', { count: Math.min(more, COMMITS_STEP) })}</Button>
        {/if}
        {#if cutText(result)}<p class="muted small">{cutText(result)}</p>{/if}
        {#if result.source}<p class="muted small">{commitsSourceText(result.source)}</p>{/if}
      {/if}
    </div>
  {/if}
</section>

<style>
  .commits {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .head {
    display: flex;
    gap: var(--space-3);
    align-items: center;
    justify-content: space-between;
  }

  h4 {
    margin: 0;
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .summary {
    margin: 0;
    font-weight: 600;
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .list li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0 var(--space-3);
    align-items: baseline;
    padding-bottom: var(--space-2);
    border-bottom: 1px solid var(--line);
  }

  .sha {
    font-size: 0.8125rem;
  }

  .subject {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .meta {
    grid-column: 2;
  }

  .small {
    margin: 0;
    font-size: 0.8125rem;
  }
</style>
