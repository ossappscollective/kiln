<!--
  Suspects: "what could explain this move" (docs/adr/0076-suspects.md): the ranked leads behind a move of one vital, each with the reasons it ranks where it
  does. A lead is a place to look, never a verdict: the words are "could explain", "file match", "likely commit", and the score only orders the list (no percent,
  no "probability"). A tracker issue lead shows the file of its top in-app frame and the commits that changed that file; the commits of the release are listed
  with the ones that changed a lead's file highlighted. What is missing is said (no tracker, no repository, no release link, no file in the stack, a stack that
  could not be read, a list of changed files that was cut), never shown as a zero.
  Read only when asked (or when `autoOpen`): the tracker's latest events and the files of the release are read now and never stored. Issue titles, commit subjects,
  author names and file paths are text third parties wrote: plain text here, never markup.
  Props: api, workspaceId, appId, vital, day (the day the move starts), days (the window on each side), version? (the release of the move), autoOpen?.
  View model: lib/suspects/suspects.ts.
-->
<script lang="ts">
  import type { LifecycleMetricId } from '@kiln/core';
  import { untrack } from 'svelte';
  import { type Api, ApiError } from '../../lib/api.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    cautionText,
    evidenceText,
    issueCard,
    suspectKindText,
    missingLines,
    moveCaveat,
    moveHeadline,
    moveTone,
    pointsText,
    privacyText,
    rangeHeadline,
    rangeNotes,
    rangeRows,
    scoreNote,
    scoreText,
    type SuspectsApi,
    suspectTitle,
  } from '../../lib/suspects/suspects.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import GrowthBars from './GrowthBars.svelte';

  let {
    api,
    workspaceId,
    appId,
    vital,
    day,
    days,
    version = null,
    autoOpen = false,
  }: {
    api: Api;
    workspaceId: string;
    appId: string;
    vital: LifecycleMetricId;
    day: string;
    days: number;
    version?: string | null | undefined;
    autoOpen?: boolean | undefined;
  } = $props();

  let opened = $state(false);
  let loading = $state(false);
  let problem = $state('');
  let result = $state<SuspectsApi | null>(null);
  let generation = 0;

  // Another vital, day, window or release starts closed: the leads of the old move are not the new one's.
  const key = $derived(`${workspaceId}/${appId}/${vital}/${day}/${days}/${version ?? ''}`);
  let openFor = '';
  $effect(() => {
    const next = key;
    if (next === openFor) return;
    openFor = next;
    untrack(() => {
      generation += 1;
      opened = false;
      loading = false;
      problem = '';
      result = null;
      if (autoOpen) void open();
    });
  });

  async function open() {
    opened = true;
    if (result !== null || loading) return;
    const mine = ++generation;
    loading = true;
    problem = '';
    try {
      const read = await api.lifecycleSuspects(workspaceId, appId, { vital, day, days, version });
      if (mine !== generation) return;
      result = read;
    } catch (e) {
      if (mine !== generation) return;
      problem = e instanceof ApiError && e.message ? e.message : t('suspects:panel.failed');
    } finally {
      if (mine === generation) loading = false;
    }
  }

  async function reload() {
    result = null;
    await open();
  }

  const tone = $derived(result ? moveTone(result) : { tone: 'neutral' as const, text: '' });
  const missing = $derived(result ? missingLines(result) : []);
  const rows = $derived(result ? rangeRows(result) : []);
  const notes = $derived(result ? rangeNotes(result) : []);
  const uid = $props.id();
</script>

<section class="suspects" aria-label={t('suspects:panel.heading')} data-testid="lifecycle-suspects">
  <div class="head">
    <h4>{t('suspects:panel.heading')}</h4>
    {#if !opened}
      <Button size="sm" variant="secondary" icon="search" onclick={open}>{t('suspects:panel.ask')}</Button>
    {:else}
      <Button size="sm" variant="ghost" onclick={() => (opened = false)} aria-controls="{uid}-body" aria-expanded="true">{t('suspects:panel.close')}</Button>
    {/if}
  </div>

  {#if opened}
    <div id="{uid}-body" class="body" aria-live="polite">
      {#if loading}
        <div role="status" aria-label={t('suspects:panel.loading')} class="stack"><Skeleton width="70%" height="16px" /><Skeleton width="100%" height="64px" /><Skeleton width="100%" height="64px" /></div>
      {:else if problem}
        <Alert tone="error">{problem}</Alert>
        <div><Button size="sm" variant="secondary" onclick={reload}>{t('suspects:panel.reload')}</Button></div>
      {:else if result}
        <p class="move" data-testid="suspects-move">
          {moveHeadline(result)}
          {#if tone.text}<Badge tone={tone.tone === 'bad' ? 'bad' : 'ok'}>{tone.text}</Badge>{/if}
        </p>
        {#if moveCaveat(result)}<p class="muted small">{moveCaveat(result)}</p>{/if}

        {#if missing.length > 0}
          <ul class="missing muted small" data-testid="suspects-missing">
            {#each missing as line (line)}<li>{line}</li>{/each}
          </ul>
        {/if}

        {#if result.suspects.length === 0}
          <p class="muted">{t('suspects:panel.none')}</p>
        {:else}
          <ol class="list" data-testid="suspects-list">
            {#each result.suspects as s (s.id)}
              {@const card = s.issue ? issueCard(s.issue) : null}
              <li class="suspect" data-kind={s.kind}>
                <div class="top">
                  <span class="score tabular" title={scoreNote()}>{t('suspects:scoreLabel', { score: scoreText(s.score) })}</span>
                  <Badge tone="neutral">{suspectKindText(s)}</Badge>
                </div>
                <p class="title">{suspectTitle(s)}</p>
                <ul class="reasons">
                  {#each s.evidence as e, i (`${e.code}-${i}`)}
                    <li><span>{evidenceText(e)}</span>{#if pointsText(e.points)} <span class="pts tabular muted">{pointsText(e.points)}</span>{/if}</li>
                  {/each}
                </ul>
                {#if card}
                  <div class="issue" data-testid="suspect-issue">
                    <p class="muted small">{t('suspects:issue.label')} · {card.facts}</p>
                    {#if card.growth}
                      <div class="growth" data-testid="suspect-growth" data-state={card.growth.state}>
                        <p class="growth-title"><Badge tone={card.growth.tone}>{card.growth.title}</Badge></p>
                        {#if card.growth.detail}<p class="small">{card.growth.detail}</p>{/if}
                        <GrowthBars bars={card.growth.bars} releaseIndex={card.growth.releaseIndex} label={t('suspects:growth.chart') + '. ' + card.growth.label} />
                        {#if card.growth.note}<p class="muted small">{card.growth.note}</p>{/if}
                      </div>
                    {/if}
                    {#if card.frame}
                      <p class="frame"><span class="muted small">{t('suspects:issue.topFrame')}</span> <code>{card.frame}</code></p>
                    {:else if card.frameNote}<p class="muted small">{card.frameNote}</p>{/if}
                    {#if card.fileMatch}
                      <p class="match" data-testid="suspect-file-match">{card.fileMatch}</p>
                      {#if card.fileMatchNote}<p class="muted small">{card.fileMatchNote}</p>{/if}
                    {:else if card.fileMatchNote}<p class="muted small">{card.fileMatchNote}</p>{/if}
                    {#if card.commits.length > 0}
                      <p class="muted small">{card.commits.length === 1 ? t('suspects:likelyCommit') : t('suspects:likelyCommits')}</p>
                      <ul class="commits">
                        {#each card.commits as c (c.sha)}
                          <li>
                            <code class="sha">{c.short}</code>
                            <span class="subject">{c.subject}</span>
                            <span class="muted small meta">{c.byline} · <code>{c.file}</code></span>
                          </li>
                        {/each}
                      </ul>
                    {:else if card.commitsNote}<p class="muted small">{card.commitsNote}</p>{/if}
                    {#if card.link}<a href={card.link} target="_blank" rel="noopener noreferrer">{t('suspects:issue.open')}</a>{/if}
                  </div>
                {/if}
              </li>
            {/each}
          </ol>
        {/if}

        {#if result.range.state === 'ok'}
          <section class="range" aria-label={t('suspects:range.title')} data-testid="suspects-range">
            <p class="range-head">{t('suspects:range.title')} · {rangeHeadline(result)}</p>
            <ul class="commits">
              {#each rows as c (c.sha)}
                <li class:hit={c.matched}>
                  <code class="sha">{c.short}</code>
                  <span class="subject">{c.subject}</span>
                  <span class="muted small meta">{c.byline} · {c.filesText}{#if c.matched} · <strong>{t('suspects:range.highlighted')}</strong>{/if}</span>
                </li>
              {/each}
            </ul>
            {#each notes as n (n)}<p class="muted small">{n}</p>{/each}
          </section>
        {/if}

        <p class="muted small">{scoreNote()} {cautionText()}</p>
        <p class="muted small">{privacyText()}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .suspects {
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
    gap: var(--space-3);
    min-width: 0;
  }

  .move {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
    margin: 0;
    font-weight: var(--weight-semibold);
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  ul,
  ol {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .missing {
    display: grid;
    gap: var(--space-1);
  }

  .list {
    display: grid;
    gap: var(--space-3);
  }

  .suspect {
    display: grid;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-3);
    background: var(--surface-sunken);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }

  .top {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }

  .score {
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    color: var(--muted);
  }

  .title {
    margin: 0;
    font-weight: var(--weight-medium);
    overflow-wrap: anywhere;
  }

  .reasons {
    display: grid;
    gap: 2px;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .reasons li {
    display: flex;
    gap: var(--space-2);
    justify-content: space-between;
  }

  .pts {
    flex: none;
    font-size: var(--text-xs);
  }

  .issue {
    display: grid;
    gap: var(--space-1);
    padding-top: var(--space-2);
    border-top: 1px solid var(--line);
    min-width: 0;
  }

  .growth {
    display: grid;
    gap: var(--space-1);
    min-width: 0;
  }

  .growth-title {
    margin: 0;
  }

  .frame,
  .match {
    margin: 0;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .match {
    font-weight: var(--weight-semibold);
  }

  .commits {
    display: grid;
    gap: var(--space-2);
  }

  .commits li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0 var(--space-3);
    align-items: baseline;
    padding: var(--space-1) var(--space-2);
    border-left: 3px solid transparent;
  }

  .commits li.hit {
    background: var(--accent-bg, var(--surface-sunken));
    border-left-color: var(--accent);
  }

  .sha {
    font-size: var(--text-xs);
  }

  .subject {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .meta {
    grid-column: 2;
    overflow-wrap: anywhere;
  }

  .range {
    display: grid;
    gap: var(--space-2);
    min-width: 0;
  }

  .range-head {
    margin: 0;
    font-weight: var(--weight-semibold);
  }
</style>
