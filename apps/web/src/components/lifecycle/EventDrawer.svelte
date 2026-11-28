<!--
  EventDrawer: the panel beside the chart of the Lifecycle page: what the vitals did in the days before and after the selected event, and what
  else happened in the same weeks. One row per vital with the real values (before and after), the change in the unit of the vital, and a verdict
  in the wording rules of docs/adr/0053-timeline-and-reports.md: "higher", "lower", "no clear difference", "too early", "not tested" (a level
  such as a rating is compared, not tested). The verdict is also marked good or bad news by the direction that is bad for that vital, in words
  and not only in colour. The wording never says the event caused the change: it is a comparison of two windows with the anchor day left out.
  A person's own title and note are text a team member wrote: they are shown as plain text (escaped), never as markup.
  A release event also offers its commits (ReleaseCommits, read only when asked) and says when its day came from a git tag, because the store had no
  date for that release (docs/adr/0073-release-identity.md).
  Props: event (selected or null), api, win, onselect (another event of the same weeks), onclear, workspaceId and client (to read commits).
-->
<script lang="ts">
  import type { TimelineEventKind } from '@kiln/core';
  import type { Api } from '../../lib/api.ts';
  import { formatDay } from '../../lib/analytics/analytics.ts';
  import { dateFromTagText } from '../../lib/release-links/release-links.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type ImpactRow,
    type LifecycleApi,
    type LifecycleEventApi,
    caveatText,
    impactRows,
    metricColor,
    SAME_WEEKS_MAX,
    sameWeeks,
    worseMark,
  } from '../../lib/lifecycle/lifecycle.ts';
  import { eventHref, eventText, kindIcons, kindLabelKeys } from '../../lib/timeline/timeline.ts';
  import ReleaseCommits from '../release-links/ReleaseCommits.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';

  let {
    event,
    api,
    win,
    kinds = null,
    onselect,
    onclear,
    workspaceId,
    client,
  }: {
    event: LifecycleEventApi | null;
    api: LifecycleApi;
    /** The workspace and the API client, to read the commits of a release on demand. */
    workspaceId: string;
    client: Api;
    win: number;
    /** The kinds of change that are on (the others are not listed). */
    kinds?: ReadonlySet<TimelineEventKind> | null | undefined;
    onselect: (event: LifecycleEventApi) => void;
    onclear: () => void;
  } = $props();

  const rows = $derived<ImpactRow[]>(event ? impactRows(event, api.series) : []);
  const near = $derived(event ? sameWeeks(api.events, event, 7, kinds) : []);
  const caveats = $derived(
    rows.reduce<string[]>((all, r) => all.concat(r.caveats.filter((c) => all.indexOf(c) < 0)), []),
  );
  const href = $derived(event ? eventHref({ ...event, appId: api.app.id, platform: api.app.platform }) : null);
  const worseOf = (id: ImpactRow['id']) => worseMark(api.series.find((s) => s.id === id)?.worse ?? null);
</script>

<aside class="drawer" aria-live="polite" aria-label={t('lifecycle:drawer.label')} data-testid="lifecycle-drawer">
  {#if !event}
    <p class="eyebrow">{t('lifecycle:drawer.none')}</p>
    <p class="muted small">{t('lifecycle:drawer.noneHint')}</p>
  {:else}
    <div class="head">
      <p class="eyebrow">
        <Icon name={kindIcons[event.kind]} size="sm" />
        {t(kindLabelKeys[event.kind])} · {formatDay(event.liveDay ?? event.day, true)}
      </p>
      <h3>{eventText(event)}</h3>
      {#if event.origin === 'manual' && event.note}<p class="note">{event.note}</p>{/if}
      {#if event.waitsForRelease}
        <p class="muted small">{event.liveDay ? t('lifecycle:drawer.liveOn', { date: formatDay(event.liveDay, true) }) : t('lifecycle:drawer.waits')}</p>
      {:else if event.liveDay && event.liveDay !== event.day}
        <p class="muted small">{t('lifecycle:drawer.liveOn', { date: formatDay(event.liveDay, true) })}</p>
      {/if}
      {#if dateFromTagText(event.dateSource)}<p class="muted small">{dateFromTagText(event.dateSource)}</p>{/if}
      <div class="row actions">
        {#if href}<a href={href}>{t('lifecycle:drawer.open')}</a>{/if}
        <Button variant="ghost" size="sm" onclick={onclear}>{t('lifecycle:drawer.clear')}</Button>
      </div>
    </div>

    <section aria-label={t('lifecycle:drawer.impact', { days: win })}>
      <p class="eyebrow">{t('lifecycle:drawer.impact', { days: win })}</p>
      {#if rows.length === 0}
        <p class="muted small">{t('lifecycle:drawer.noImpact')}</p>
      {:else}
        <ul class="impact">
          {#each rows as r (r.id)}
            <li class="tone-{r.tone}">
              <span class="name"><i class="key" style="background: {metricColor[r.id]}"></i>{r.name}{#if worseOf(r.id)} <span class="mark">{worseOf(r.id)}</span>{/if}</span>
              <span class="vals tabular">{r.before} → {r.after}</span>
              <span class="chg tabular">{r.change}</span>
              <span class="verdict" title={r.spoken}><span class="visually-hidden">{r.spoken}</span><span aria-hidden="true">{r.verdictLabel}</span></span>
              {#if r.verdict === 'too_early' && r.daysToFirstRead > 0}
                <span class="hint muted small">{t('lifecycle:drawer.daysToFirstRead', { count: r.daysToFirstRead })}</span>
              {/if}
            </li>
          {/each}
        </ul>
        {#if caveats.length > 0}
          <ul class="caveats muted small">
            {#each caveats as c (c)}<li>{caveatText(c as Parameters<typeof caveatText>[0])}</li>{/each}
          </ul>
        {/if}
      {/if}
    </section>

    {#if event.kind === 'release' && event.version}
      <ReleaseCommits api={client} {workspaceId} appId={api.app.id} version={event.version} />
    {/if}

    <section aria-label={t('lifecycle:drawer.sameWeeks')}>
      <p class="eyebrow">{t('lifecycle:drawer.sameWeeks')}</p>
      {#if near.length === 0}
        <p class="muted small">{t('lifecycle:drawer.sameWeeksNone')}</p>
      {:else}
        <ul class="near">
          {#each near.slice(0, SAME_WEEKS_MAX) as e (e.id)}
            <li>
              <button type="button" class="bare link" onclick={() => onselect(e)}>
                <span class="tabular">{formatDay(e.liveDay ?? e.day)}</span> · {eventText(e)}
              </button>
            </li>
          {/each}
        </ul>
        {#if near.length > SAME_WEEKS_MAX}<p class="muted small">{t('lifecycle:drawer.sameWeeksMore', { count: near.length - SAME_WEEKS_MAX })}</p>{/if}
      {/if}
    </section>

    <p class="muted small">{t('lifecycle:drawer.caution')}</p>
  {/if}
</aside>

<style>
  .drawer {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
    padding: var(--space-4);
    background: var(--surface);
    border-left: 1px solid var(--line);
  }

  @media (max-width: 860px) {
    .drawer {
      border-top: 1px solid var(--line);
      border-left: 0;
    }
  }

  .eyebrow {
    display: flex;
    gap: var(--space-1);
    align-items: center;
    margin: 0 0 var(--space-2);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  h3 {
    margin: 0;
    font-size: var(--text-md);
    overflow-wrap: anywhere;
  }

  .note {
    margin: var(--space-2) 0 0;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .small {
    margin: var(--space-1) 0 0;
    font-size: var(--text-sm);
  }

  .actions {
    gap: var(--space-3);
    margin-top: var(--space-2);
  }

  ul {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .impact {
    display: grid;
    gap: var(--space-3);
  }

  .impact li {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 2px var(--space-3);
    align-items: baseline;
    font-size: var(--text-sm);
  }

  .name {
    font-weight: var(--weight-medium);
  }

  .key {
    display: inline-block;
    width: 10px;
    height: 10px;
    margin-right: var(--space-2);
    border-radius: 50%;
  }

  .mark {
    font-size: var(--text-xs);
    font-weight: var(--weight-regular);
    color: var(--muted);
  }

  .vals {
    grid-column: 1;
    color: var(--muted);
  }

  .chg {
    grid-row: 1;
    grid-column: 2;
    font-weight: var(--weight-semibold);
  }

  .verdict {
    grid-row: 2;
    grid-column: 2;
    justify-self: end;
    padding: 0 var(--space-2);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    color: var(--muted);
    background: var(--surface-sunken);
    border-radius: 999px;
  }

  .tone-bad .chg,
  .tone-bad .verdict {
    color: var(--bad-ink);
  }

  .tone-bad .verdict {
    background: var(--bad-bg);
  }

  .tone-ok .chg,
  .tone-ok .verdict {
    color: var(--ok-ink);
  }

  .tone-ok .verdict {
    background: var(--ok-bg);
  }

  .hint {
    grid-column: 1 / 3;
  }

  .caveats {
    display: grid;
    gap: var(--space-1);
    margin-top: var(--space-3);
  }

  .near {
    display: grid;
    gap: var(--space-1);
    font-size: var(--text-sm);
  }

  .link {
    padding: 0;
    color: var(--accent);
    text-align: start;
    cursor: pointer;
  }

  .link:hover {
    text-decoration: underline;
  }
</style>
