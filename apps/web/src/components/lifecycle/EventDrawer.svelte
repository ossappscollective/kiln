<!--
  EventDrawer: the panel beside the chart of the Lifecycle page: what the vitals did in the days before and after the selected event, and what
  else happened in the same weeks. One row per vital with the real values (before and after), the change in the unit of the vital, and a verdict
  in the wording rules of docs/adr/0053-timeline-and-reports.md: "higher", "lower", "no clear difference", "too early", "not tested" (a level
  such as a rating is compared, not tested). The verdict is also marked good or bad news by the direction that is bad for that vital, in words
  and not only in colour. The wording never says the event caused the change: it is a comparison of two windows with the anchor day left out.
  A person's own title and note are text a team member wrote: they are shown as plain text (escaped), never as markup.
  A release event also offers its commits (ReleaseCommits, read only when asked) and says when its day came from a git tag, because the store had no
  date for that release (docs/adr/0073-release-identity.md).
  When a vital moved clearly after a live event, the drawer offers "What could explain this?" (Suspects, read only when asked): ranked leads with their evidence,
  never a verdict (docs/adr/0076-suspects.md). `suspectsVital` (from the address) opens it at once for that vital.
  A mark from outside Kiln (docs/adr/0078-custom-sources.md) says so ("Outside Kiln", its source and type) and shows its title, link, count and the day's marks (OutsideEvent); the
  reading below it is the same as for any event, and the words never say the mark caused a move.
  Props: event (selected or null), api, win, sourcesOff? (outside sources switched off: their events are not listed), onselect (another event of the same weeks), onclear, workspaceId and client (to read commits), suspectsVital? (open the leads of this vital).
-->
<script lang="ts">
  import { dateToDay, type LifecycleMetricId, type TimelineEventKind } from '@kiln/core';
  import type { Api } from '../../lib/api.ts';
  import { formatDay } from '../../lib/analytics/analytics.ts';
  import { safeLink } from '../../lib/error-tracker/error-tracker.ts';
  import { dateNoteText } from '../../lib/release-links/release-links.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type ImpactRow,
    type LifecycleApi,
    type LifecycleEventApi,
    caveatText,
    eventDayText,
    eventLine,
    impactRows,
    metricColor,
    SAME_WEEKS_MAX,
    sameWeeks,
    worseMark,
  } from '../../lib/lifecycle/lifecycle.ts';
  import { eventHref, eventText, kindIcons, kindLabelKeys } from '../../lib/timeline/timeline.ts';
  import { type WatchApi, watchForEvent } from '../../lib/watches/watches.ts';
  import ReleaseCommits from '../release-links/ReleaseCommits.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import OutsideEvent from './OutsideEvent.svelte';
  import Suspects from './Suspects.svelte';
  import WatchPanel from './WatchPanel.svelte';

  let {
    event,
    api,
    win,
    kinds = null,
    sourcesOff = new Set<string>(),
    onselect,
    onclear,
    workspaceId,
    client,
    suspectsVital = null,
    watches = [],
    canDismiss = false,
    canRevert = false,
    onwatchchanged = () => {},
  }: {
    event: LifecycleEventApi | null;
    api: LifecycleApi;
    /** The workspace and the API client, to read the commits of a release on demand. */
    workspaceId: string;
    client: Api;
    win: number;
    /** The kinds of change that are on (the others are not listed). */
    kinds?: ReadonlySet<TimelineEventKind> | null | undefined;
    /** The outside sources that are switched off on the page (their events are not listed either). */
    sourcesOff?: ReadonlySet<string> | undefined;
    onselect: (event: LifecycleEventApi) => void;
    onclear: () => void;
    /** The address asked for the leads of this vital: open them at once (the crash alert and the Releases page link here). */
    suspectsVital?: LifecycleMetricId | null | undefined;
    /** The watches of the app record: the one that follows this change is shown (docs/adr/0077-watches.md). */
    watches?: readonly WatchApi[] | undefined;
    canDismiss?: boolean | undefined;
    canRevert?: boolean | undefined;
    onwatchchanged?: (() => void) | undefined;
  } = $props();

  const watch = $derived(event ? watchForEvent(watches, event.id) : null);

  const rows = $derived<ImpactRow[]>(event ? impactRows(event, api.series) : []);
  const near = $derived(event ? sameWeeks(api.events, event, 7, kinds, sourcesOff) : []);
  const caveats = $derived(
    rows.reduce<string[]>((all, r) => all.concat(r.caveats.filter((c) => all.indexOf(c) < 0)), []),
  );
  const href = $derived(event ? eventHref({ ...event, appId: api.app.id, platform: api.app.platform }) : null);
  /** The issue behind a tracker marker: ids and counts; its title (event.title) and the release names are the tracker's text, shown as plain text. */
  const issue = $derived(event?.kind === 'tracker_issue' ? (event.tracker ?? null) : null);
  const issueLink = $derived(safeLink(issue?.permalink));
  const trackerRelease = $derived(event?.kind === 'tracker_release' ? String(event.label?.params.release ?? '') : '');
  // The vitals that moved after a live event: a lead search makes sense only for them. A clear verdict, or a level (a rating, a crash-free rate) that is compared and not
  // tested and still changed; the vital the address asked for is always offered. The one that is bad news comes first.
  const moved = (id: ImpactRow['id'], verdict: string): boolean => {
    if (id === suspectsVital) return true;
    if (verdict === 'higher' || verdict === 'lower') return true;
    const change = event?.impact[id]?.change ?? null;
    return verdict === 'not_tested' && change !== null && change !== 0;
  };
  const movers = $derived(
    event && event.liveDay
      ? rows.filter((r) => moved(r.id, r.verdict)).sort((a, b) => (a.tone === 'bad' ? 0 : 1) - (b.tone === 'bad' ? 0 : 1))
      : [],
  );
  let picked = $state<LifecycleMetricId | null>(null);
  const suspectVital = $derived(
    movers.find((m) => m.id === picked)?.id ?? movers.find((m) => m.id === suspectsVital)?.id ?? movers[0]?.id ?? null,
  );
  // Another event starts with the default vital (the address's, else the first mover).
  let pickedFor = '';
  $effect(() => {
    const id = event?.id ?? '';
    if (id !== pickedFor) {
      pickedFor = id;
      picked = null;
    }
  });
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
        {t(kindLabelKeys[event.kind])} · {eventDayText(event, true)}
      </p>
      <h3>{eventText(event)}</h3>
      {#if event.origin === 'manual' && event.note}<p class="note">{event.note}</p>{/if}
      {#if event.waitsForRelease}
        <p class="muted small">{event.liveDay ? t('lifecycle:drawer.liveOn', { date: formatDay(event.liveDay, true) }) : t('lifecycle:drawer.waits')}</p>
      {:else if event.liveDay && event.liveDay !== event.day}
        <p class="muted small">{t('lifecycle:drawer.liveOn', { date: formatDay(event.liveDay, true) })}</p>
      {/if}
      {#if event.dateSource === 'tracker'}
        <p class="muted small">{t('lifecycle:drawer.tracker.dateFromTracker')}</p>
      {:else if dateNoteText(event.dateSource)}<p class="muted small">{dateNoteText(event.dateSource)}</p>{/if}
      <div class="row actions">
        {#if href}<a href={href}>{t('lifecycle:drawer.open')}</a>{/if}
        <Button variant="ghost" size="sm" onclick={onclear}>{t('lifecycle:drawer.clear')}</Button>
      </div>
    </div>

    {#if event.kind === 'custom'}
      <OutsideEvent {event} api={client} {workspaceId} appId={api.app.id} />
    {/if}

    {#if watch}
      <WatchPanel {watch} api={client} {workspaceId} {canDismiss} {canRevert} onchanged={() => onwatchchanged?.()} />
    {/if}

    {#if issue}
      <section class="tracker" aria-label={t('lifecycle:drawer.tracker.issue')} data-testid="lifecycle-tracker-issue">
        <p class="eyebrow">{t('lifecycle:drawer.tracker.issue')}</p>
        <!-- The title is third-party text: plain text only, never markup. -->
        {#if event.title}<p class="issue-title">{event.title}</p>{/if}
        <dl class="facts">
          <dt>{t('lifecycle:drawer.tracker.events')}</dt>
          <dd class="tabular">{issue.events}</dd>
          <dt>{t('lifecycle:drawer.tracker.users')}</dt>
          <dd class="tabular">{issue.users === null ? t('lifecycle:drawer.tracker.usersNone') : issue.users}</dd>
          {#if issue.firstSeen !== null}
            <dt>{t('lifecycle:drawer.tracker.firstSeen')}</dt>
            <dd class="tabular">{formatDay(dateToDay(issue.firstSeen), true)}</dd>
          {/if}
          {#if issue.firstRelease}
            <dt>{t('lifecycle:drawer.tracker.release')}</dt>
            <dd>{issue.firstReleaseVersion ?? issue.firstRelease}</dd>
          {/if}
          <dt>{t('lifecycle:drawer.tracker.level')}</dt>
          <dd>{issue.level}</dd>
        </dl>
        {#if issueLink}<a href={issueLink} target="_blank" rel="noopener noreferrer">{t('lifecycle:drawer.tracker.open')}</a>{/if}
        <p class="muted small">{t('lifecycle:drawer.tracker.hint')}</p>
      </section>
    {:else if event.kind === 'tracker_release'}
      <section class="tracker" aria-label={t('lifecycle:drawer.tracker.release')}>
        <p class="eyebrow">{t('lifecycle:drawer.tracker.release')}</p>
        <p class="issue-title">{trackerRelease}</p>
        <p class="muted small">{t('lifecycle:drawer.tracker.releaseHint')}</p>
      </section>
    {/if}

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

    {#if event.liveDay && suspectVital}
      <div class="suspects-block">
        {#if movers.length > 1}
          <label class="vital-pick">
            <span class="muted small">{t('suspects:panel.vital')}</span>
            <select value={suspectVital} onchange={(e) => (picked = e.currentTarget.value as LifecycleMetricId)}>
              {#each movers as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
            </select>
          </label>
        {/if}
        <Suspects
          api={client}
          {workspaceId}
          appId={api.app.id}
          vital={suspectVital}
          day={event.liveDay}
          days={win}
          version={event.kind === 'release' ? (event.version ?? null) : null}
          autoOpen={suspectsVital !== null && suspectsVital === suspectVital}
        />
      </div>
    {/if}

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
                <span class="tabular">{eventDayText(e)}</span> · {eventLine(e)}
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

  .issue-title {
    margin: 0 0 var(--space-2);
    overflow-wrap: anywhere;
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    margin: 0 0 var(--space-2);
    font-size: var(--text-sm);
  }

  .facts dt {
    color: var(--muted);
  }

  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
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

  .suspects-block {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .vital-pick {
    display: flex;
    gap: var(--space-2);
    align-items: center;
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
