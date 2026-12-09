<!--
  LifecycleView: the Lifecycle page of one app record (`#/portfolio/<app>/lifecycle`, docs/adr/0072-lifecycle.md): the store vitals (visits,
  installs, uninstalls, crashes, rating) on one time axis with everything that changed (releases, rollout steps, screenshots, listing text,
  experiments, reviews, notes) in a lane under the chart, so a person sees what moved the vitals. Hints about causes, never claims: a marker
  means "this happened", the drawer says "higher" or "lower" for the days around it, never "caused".
  Header row: the range bar (the Analytics one; 90 days unless the address says otherwise) and the compare window (7, 14 or 28 days each side of
  an event). Then the chart card: layout (One chart, default, or Stacked), scale for One chart (Sigma, default, or Index), the 7-day average,
  one chip per vital (one colour per vital in both layouts), the chart with its lane, the event drawer, and the kinds of event on or off (followed competitors' changes start off).
  Marks from outside Kiln (docs/adr/0078-custom-sources.md: a website followed through git, posts pushed in, a feed) are NOT mixed into the lane of Kiln's own events: each source has its own
  lane under the chart and its own chip (name and count, on to start with) next to the kinds of event. A person who may write can add a mark by hand ("Add an outside event").
  A line of numbers from outside Kiln (docs/adr/0083-custom-series.md: a follower count, pushed in or read from a JSON address) is NOT a vital either: it is its own dotted line on the same
  scale, with a chip of its own (on to start with, because it was added on purpose) next to the vitals, a small panel in the stacked layout, a column in the table and a line in the list
  below saying it comes from outside Kiln and when its newest number is. It is context only: no before and after, no watch. A person who may write can add one ("Add a number line").
  Under it: what each vital is made of with its source, lag and limits, and the data as a table. A vital with no data is said so, never drawn
  as a zero. Reads stored data only; nothing is written to a store (a note is Kiln's own data, needs `aso.write`).
  The range, window, layout and scale live in the address (`?range=`, `?window=`, `?layout=`, `?scale=`), so a link keeps them.
  View model: lib/lifecycle/lifecycle.ts. Props: api, workspaceId, role, app (the record), now, refreshKey (changes when a sync ended).
-->
<script lang="ts">
  import { type LifecycleMetricId, type Role, type TimelineEventKind, can, dateToDay } from '@kiln/core';
  import { untrack } from 'svelte';
  import { appAddress } from '../../lib/app-scope.ts';
  import { type CustomSourceApi, typeText } from '../../lib/custom-sources/custom-sources.ts';
  import { backendName, crashText, errorText } from '../../lib/error-tracker/error-tracker.ts';
  import { address, replaceHash } from '../../lib/address.svelte.ts';
  import { type RangeChoice, resolveRange } from '../../lib/analytics/analytics.ts';
  import { type Api, ApiError } from '../../lib/api.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type LifecycleApi,
    WINDOWS,
    datesOf,
    eventLine,
    eventOn,
    fitRange,
    isTrackerMetric,
    kindCounts,
    laggingSeries,
    lifecycleRange,
    markersFor,
    metricBase,
    metricColor,
    metricDetail,
    missingLine,
    noteLines,
    eventDayText,
    parseParams,
    seriesSummary,
    setupLine,
    sourceLanes,
    sourceLegend,
    sourceLine,
    startsOff,
    withLifecycleRange,
    withParams,
    worseMark,
  } from '../../lib/lifecycle/lifecycle.ts';
  import { outsideAbout, outsideDates, outsideIds, outsideNotes, pageStateWith, tableWithOutside } from '../../lib/lifecycle/outside-series.ts';
  import { eventForSuspects, suspectsParam } from '../../lib/suspects/suspects.ts';
  import { kindIcons, kindLabelKeys } from '../../lib/timeline/timeline.ts';
  import type { AppSummary } from '../../lib/types.ts';
  import { type WatchApi, type WatchListApi, eventForWatch, watchForEvent, watchParam } from '../../lib/watches/watches.ts';
  import RangeControl from '../analytics/RangeControl.svelte';
  import UpdatedLine from '../app/UpdatedLine.svelte';
  import NoteDialog from '../timeline/NoteDialog.svelte';
  import Alert from '../ui/Alert.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Icon from '../ui/Icon.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import EventDrawer from './EventDrawer.svelte';
  import LifecycleChart from './LifecycleChart.svelte';
  import LifecycleTable from './LifecycleTable.svelte';
  import AddMarkDialog from '../sources/AddMarkDialog.svelte';
  import SourceWizard from '../sources/SourceWizard.svelte';
  import Seg from './Seg.svelte';
  import WatchStrip from './WatchStrip.svelte';

  let {
    api,
    workspaceId,
    role,
    app,
    now,
    refreshKey = 0,
  }: { api: Api; workspaceId: string; role: Role; app: AppSummary; now: number; refreshKey?: number | undefined } = $props();

  const today = $derived(dateToDay(now));
  const canWrite = $derived(can(role, 'aso.write'));
  const canRevert = $derived(can(role, 'changesets.write'));
  const canSources = $derived(can(role, 'sources.write'));

  const choice = $derived(lifecycleRange(address.hash));
  const range = $derived(resolveRange(choice, now));
  const fit = $derived(fitRange(range.from, range.to));
  const params = $derived(parseParams(address.hash));
  const setRange = (next: RangeChoice) => replaceHash(withLifecycleRange(location.hash, next));
  const setParams = (next: Partial<typeof params>) => replaceHash(withParams(location.hash, next));

  let data = $state<LifecycleApi | null>(null);
  let loaded = $state(false);
  let failed = $state('');
  let generation = 0;

  async function load() {
    const mine = ++generation;
    try {
      const read = await api.appLifecycle(workspaceId, app.id, fit.from, fit.to, params.window);
      if (mine !== generation) return;
      data = read;
      failed = '';
    } catch (e) {
      if (mine !== generation) return;
      failed = e instanceof ApiError && e.message ? e.message : t('lifecycle:error.load');
    } finally {
      if (mine === generation) loaded = true;
    }
  }
  // The watches of this app record (docs/adr/0077-watches.md): the strip and the drawer's watch panel. A read that fails leaves the strip out; the page does not depend on it.
  let watchList = $state<WatchListApi | null>(null);
  let watchGeneration = 0;
  async function loadWatches() {
    const mine = ++watchGeneration;
    try {
      const read = await api.watches(workspaceId, { appId: app.id, limit: 100 });
      if (mine === watchGeneration) watchList = read;
    } catch {
      if (mine === watchGeneration) watchList = null;
    }
  }
  // The custom sources of this app record: their order gives each lane a colour that stays put, and the add dialog offers the pushed-in ones. A read that fails leaves the order to the events.
  let sourceList = $state<CustomSourceApi[] | null>(null);
  let sourceGeneration = 0;
  async function loadSources() {
    const mine = ++sourceGeneration;
    try {
      const read = await api.customSources(workspaceId, app.id);
      if (mine === sourceGeneration) sourceList = read.sources;
    } catch {
      if (mine === sourceGeneration) sourceList = null;
    }
  }
  const readKey = $derived(`${workspaceId}/${app.id}/${fit.from}/${fit.to}/${params.window}/${refreshKey}`);
  $effect(() => {
    void readKey;
    untrack(() => {
      void load();
      void loadWatches();
      void loadSources();
    });
  });

  // What is on: vitals and kinds of event. A vital the person switched off stays off across reads; the last one cannot be switched off.
  let off = $state<ReadonlySet<LifecycleMetricId>>(new Set());
  // Changes at followed competitors are context, not changes of this app, and a watched competitor can change daily: that kind starts off
  // (its chip is there, with its count, one press away).
  let kindsOff = $state<ReadonlySet<TimelineEventKind>>(new Set<TimelineEventKind>(['competitor_change']));
  // The sources from outside Kiln that are switched off (every source starts on).
  let sourcesOff = $state<ReadonlySet<string>>(new Set());
  let average = $state(true);
  // Every vital the store has is a chip; the ones that only explain the headline numbers (`startsOff`: the rate between two funnel steps, redownloads, the
  // opted-in sessions) start off, one press away. The tracker's crash vital starts on: the palette has a solid for every line. A choice the person made stays
  // across reads.
  let seededFor = '';
  $effect(() => {
    const d = data;
    if (!d || seededFor === app.id) return;
    seededFor = app.id;
    untrack(() => {
      const quiet = d.series.map((x) => x.id).filter((id) => startsOff.has(id));
      if (quiet.length > 0) off = new Set([...off, ...quiet]);
    });
  });
  let splitOn = $state(false);
  const split = $derived(params.layout === 'stacked' && splitOn ? (data?.tracker?.versionSplit ?? null) : null);
  let selectedId = $state<string | null>(null);
  // `?suspects=<vital>` (the crash alert, the Releases page) selects the release and opens its leads for that vital. Only that event keeps them open.
  const deep = $derived(suspectsParam(address.hash));
  let deepFor = $state<{ eventId: string; vital: LifecycleMetricId } | null>(null);
  let deepMissing = $state(false);
  let deepDone = '';
  $effect(() => {
    const d = deep;
    const read = data;
    const key = d && read ? `${app.id}/${d.vital}/${d.version ?? ''}/${read.from}/${read.to}` : '';
    if (key === '' || key === deepDone || !read || !d) return;
    deepDone = key;
    const id = eventForSuspects(read.events, d, today);
    untrack(() => {
      deepMissing = id === null;
      deepFor = id === null ? null : { eventId: id, vital: d.vital };
      if (id !== null) selectedId = id;
    });
  });
  // A watch (the strip, a dashboard row, an alert: `?watch=<id>`) opens the drawer on its change. A change outside the days shown says so.
  let watchOutOfRange = $state(false);
  function openWatch(w: WatchApi): boolean {
    const id = eventForWatch(w, new Set((data?.events ?? []).map((e) => e.id)));
    if (id !== null) {
      selectedId = id;
      watchOutOfRange = false;
      return true;
    }
    // A change already selected (the same watch, read again with another range) is still shown: only say so when nothing of this watch is.
    watchOutOfRange = !w.subjects.some((s) => s.key === selectedId);
    return false;
  }
  const watchWanted = $derived(watchParam(address.hash));
  let watchDone = '';
  $effect(() => {
    const id = watchWanted;
    const list = watchList;
    const read = data;
    const key = id && list && read ? `${app.id}/${id}/${read.from}/${read.to}` : '';
    if (key === '' || key === watchDone || !list) return;
    watchDone = key;
    const w = list.watches.find((x) => x.id === id);
    untrack(() => {
      if (w) openWatch(w);
      else watchOutOfRange = true;
    });
  });
  const suspectsFor = $derived(deepFor && selectedId === deepFor.eventId ? deepFor.vital : null);
  let showTable = $state(false);
  let noteOpen = $state(false);
  let markOpen = $state(false);
  let seriesOpen = $state(false);

  // The lines from outside Kiln that are switched off (every line starts on: it was added on purpose). They are never part of `ids`/`shown`: those are the vitals, and the last vital
  // cannot be switched off; an outside line can always be.
  let outsideOff = $state<ReadonlySet<string>>(new Set());
  const outsideShown = $derived(new Set(outsideIds(data ?? {}).filter((id) => !outsideOff.has(id))));
  const sourceOrder = $derived(sourceList ? sourceList.map((s) => s.id) : null);
  const outsideList = $derived(data ? outsideAbout(data, sourceOrder, today) : []);
  const outsideSaid = $derived(data ? outsideNotes(data, { shown: outsideShown, order: sourceOrder, scale: params.layout === 'one' ? params.scale : null }) : []);
  function toggleOutside(id: string) {
    const next = new Set(outsideOff);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    outsideOff = next;
  }

  const ids = $derived((data?.series ?? []).map((s) => s.id));
  const shown = $derived(new Set(ids.filter((id) => !off.has(id))));
  function toggleSeries(id: LifecycleMetricId) {
    const next = new Set(off);
    if (next.has(id)) next.delete(id);
    else if (shown.size > 1) next.add(id);
    off = next;
  }
  function toggleKind(kind: TimelineEventKind) {
    const next = new Set(kindsOff);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    kindsOff = next;
  }

  function toggleSource(id: string) {
    const next = new Set(sourcesOff);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    sourcesOff = next;
  }

  const dates = $derived(data ? outsideDates(data) : []);
  const counts = $derived(data ? kindCounts(data.events) : []);
  const kindsOn = $derived(new Set(counts.map((c) => c.kind).filter((kind) => !kindsOff.has(kind))));
  const markers = $derived(data ? markersFor(data.events, dates, kindsOn) : []);
  const legend = $derived(data ? sourceLegend(data.events, sourceOrder) : []);
  const lanes = $derived(data ? sourceLanes(data.events, dates, legend, sourcesOff) : []);
  const selected = $derived(data?.events.find((e) => e.id === selectedId && eventOn(e, kindsOn, sourcesOff)) ?? null);
  const pageStatus = $derived(data ? pageStateWith(data) : 'empty');
  const lagging = $derived(data ? laggingSeries(data) : []);
  const table = $derived(data ? tableWithOutside(data, shown, outsideShown) : { headers: [], rows: [] });
  const anyWorse = $derived((data?.series ?? []).some((s) => s.worse !== null));
  const recent = $derived((data?.events ?? []).slice().reverse().slice(0, 8));

  const scaleItems = $derived([
    { id: 'sigma', label: t('lifecycle:scale.sigma'), title: t('lifecycle:scale.sigmaTitle') },
    { id: 'index', label: t('lifecycle:scale.index'), title: t('lifecycle:scale.indexTitle') },
  ]);
  const layoutItems = $derived([
    { id: 'one', label: t('lifecycle:layout.one') },
    { id: 'stacked', label: t('lifecycle:layout.stacked') },
  ]);
  const windowItems = $derived(WINDOWS.map((w) => ({ id: String(w), label: t('lifecycle:window.days', { days: w }) })));
  const footnote = $derived(
    `${
      params.layout === 'stacked'
        ? t('lifecycle:footnote.stacked')
        : `${params.scale === 'sigma' ? t('lifecycle:footnote.sigma') : t('lifecycle:footnote.index')}${average ? ` ${t('lifecycle:footnote.average')}` : ''} ${t('lifecycle:footnote.real')}`
    }${outsideShown.size > 0 ? ` ${t('lifecycle:footnote.outside')}` : ''}`,
  );
</script>

<div class="lifecycle stack loose" data-testid="lifecycle">
  <div class="bar no-print">
    <RangeControl {choice} {range} {now} onchange={setRange} />
    <Seg items={windowItems} value={String(params.window)} label={t('lifecycle:window.label')} onchange={(id) => setParams({ window: Number(id) as (typeof WINDOWS)[number] })} />
    <span class="spacer"></span>
    {#if canWrite}<Button variant="secondary" size="sm" icon="plus" onclick={() => (noteOpen = true)}>{t('timeline:add.open')}</Button>{/if}
    {#if canSources}<Button variant="secondary" size="sm" icon="external-link" onclick={() => (markOpen = true)}>{t('sources:lifecycle.add')}</Button>{/if}
    {#if canSources}<Button variant="secondary" size="sm" icon="activity" onclick={() => (seriesOpen = true)}>{t('sources:lifecycle.addSeries')}</Button>{/if}
    <UpdatedLine {api} {workspaceId} {role} apps={[app]} kinds={['app', 'reviews', 'analytics']} {refreshKey} />
  </div>

  {#if fit.cut}<Alert tone="info">{t('lifecycle:range.cut', { days: 372 })}</Alert>{/if}
  {#if deepMissing && deep}<Alert tone="info">{t('suspects:deepLink.notShown')}</Alert>{/if}

  {#if !loaded}
    <div role="status" aria-label={t('lifecycle:loading')} class="loading">
      <Skeleton height="2.5rem" />
      <Skeleton height="20rem" />
    </div>
  {:else if failed}
    <Alert tone="error" title={t('lifecycle:error.title')}>{failed}</Alert>
  {:else if data}
    {#if pageStatus === 'empty'}
      <EmptyState icon="activity" title={t('lifecycle:empty.title')} description={t('lifecycle:empty.description')}>
      </EmptyState>
      {#if data.setup.length > 0}
        <ul class="setup" data-testid="lifecycle-setup">
          {#each data.setup as code (code)}{@const line = setupLine(code)}{#if line}<li>{line}</li>{/if}{/each}
        </ul>
      {/if}
      {#if recent.length > 0}
        <section class="card plain" aria-label={t('lifecycle:empty.events')}>
          <p class="eyebrow">{t('lifecycle:empty.events')}</p>
          <ul class="events">
            {#each recent as e (e.id)}
              <li><Icon name={kindIcons[e.kind]} size="sm" /> <span class="tabular muted">{eventDayText(e, true)}</span> {eventLine(e)}</li>
            {/each}
          </ul>
        </section>
      {/if}
    {:else}
      <section class="card main" aria-label={t('lifecycle:chart.section')}>
        <div class="ctl">
          <Seg items={layoutItems} value={params.layout} label={t('lifecycle:layout.label')} onchange={(id) => setParams({ layout: id === 'stacked' ? 'stacked' : 'one' })} />
          {#if params.layout === 'one'}
            <Seg items={scaleItems} value={params.scale} label={t('lifecycle:scale.label')} onchange={(id) => setParams({ scale: id === 'index' ? 'index' : 'sigma' })} />
            <button type="button" class="bare chip" aria-pressed={average} onclick={() => (average = !average)}>{t('lifecycle:average')}</button>
          {:else if data.tracker?.versionSplit}
            <button type="button" class="bare chip" aria-pressed={splitOn} title={t('lifecycle:tracker.splitTitle')} onclick={() => (splitOn = !splitOn)}>{t('lifecycle:tracker.split')}</button>
          {/if}
          <span class="spacer"></span>
          <div class="chips" role="group" aria-label={t('lifecycle:series.label')}>
            {#each data.series as s (s.id)}
              <button type="button" class="bare chip" aria-pressed={shown.has(s.id)} title={isTrackerMetric(s.id) ? t('lifecycle:legend.dashed') : undefined} onclick={() => toggleSeries(s.id)}>
                <i class="key" class:solid={!isTrackerMetric(s.id)} class:dashed={isTrackerMetric(s.id)} style="--c: {metricColor[s.id]}"></i>{metricBase(s.id)}{#if s.estimate}<span class="muted"> {t('lifecycle:estimateShort')}</span>{/if}{#if worseMark(s.worse)}<span class="mark">{worseMark(s.worse)}</span>{/if}
              </button>
            {/each}
          </div>
          {#if data.series.some((x) => isTrackerMetric(x.id))}
            <p class="legend muted small" aria-label={t('lifecycle:legend.label')} data-testid="lifecycle-legend">
              <span><i class="key solid" style="--c: var(--muted)"></i>{t('lifecycle:legend.solid')}</span>
              <span><i class="key dashed" style="--c: var(--muted)"></i>{t('lifecycle:legend.dashed')}</span>
            </p>
          {/if}
          {#if outsideList.length > 0}
            <div class="chips" role="group" aria-label={t('lifecycle:outside.label')} data-testid="lifecycle-outside">
              {#each outsideList as o (o.id)}
                <button type="button" class="bare chip" aria-pressed={outsideShown.has(o.id)} title={t('lifecycle:outside.chipTitle', { name: o.name })} onclick={() => toggleOutside(o.id)}>
                  <i class="key dotted" style="--c: {o.color}"></i><span class="srcname">{o.name}</span> <span class="muted">{t('sources:outside')}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
        {#if outsideSaid.length > 0}
          <ul class="said" data-testid="lifecycle-outside-notes">
            {#each outsideSaid as line (line)}<li>{line}</li>{/each}
          </ul>
        {/if}

        <div class="body">
          <div class="plot">
            <LifecycleChart api={data} layout={params.layout} scale={params.scale} {average} {shown} {outsideShown} order={sourceOrder} {markers} {selected} win={params.window} {split} {lanes} onselect={(e) => (selectedId = e ? e.id : null)} />
          </div>
          <EventDrawer event={selected} api={data} {workspaceId} client={api} win={params.window} kinds={kindsOn} {sourcesOff} suspectsVital={suspectsFor} watches={watchList?.watches ?? []} canDismiss={canWrite} {canRevert} onwatchchanged={() => void loadWatches()} onselect={(e) => (selectedId = e.id)} onclear={() => (selectedId = null)} />
        </div>

        <div class="foot">
          {#if counts.length > 0}
            <div class="chips" role="group" aria-label={t('lifecycle:kinds.label')}>
              {#each counts as c (c.kind)}
                <button type="button" class="bare chip" aria-pressed={kindsOn.has(c.kind)} onclick={() => toggleKind(c.kind)}>
                  <Icon name={kindIcons[c.kind]} size="sm" />{t(kindLabelKeys[c.kind])} <span class="n tabular">{c.count}</span>
                </button>
              {/each}
            </div>
          {:else if legend.length === 0}
            <p class="muted small">{t('lifecycle:kinds.none')}</p>
          {/if}
          {#if legend.length > 0}
            <div class="chips" role="group" aria-label={t('lifecycle:sources.label')} data-testid="lifecycle-sources">
              {#each legend as s (s.id)}
                <button type="button" class="bare chip" aria-pressed={!sourcesOff.has(s.id)} title={t('lifecycle:sources.chipTitle', { name: s.name, type: typeText(s.type) })} onclick={() => toggleSource(s.id)}>
                  <i class="key square" style="--c: {s.css}"></i><Icon name={s.icon} size="sm" /><span class="srcname">{s.name}</span> <span class="n tabular">{s.count}</span>
                </button>
              {/each}
            </div>
            <p class="muted small">{t('lifecycle:sources.note')}</p>
          {/if}
          <p class="muted small footnote">{footnote}</p>
          {#if anyWorse}<p class="muted small">{t('lifecycle:worse.legend')}</p>{/if}
        </div>
      </section>

      <!-- Under the chart, not above it: the chart is what the page is for, the strip a follow-up of its events (a drawer opens the same watch). -->
      {#if watchList}
        <WatchStrip watches={watchList.watches} enabled={watchList.enabled} onopen={openWatch} activeId={selected ? (watchForEvent(watchList.watches, selected.id)?.id ?? null) : null} />
        {#if watchOutOfRange}<Alert tone="info">{t('watches:strip.outOfRange')}</Alert>{/if}
      {/if}

      {#if data.tracker}
        {@const tr = data.tracker}
        <section class="tracker no-print" aria-label={t('lifecycle:tracker.label')} data-testid="lifecycle-tracker">
          {#if tr.state === 'not_connected'}
            <Alert tone="info">
              {t('lifecycle:tracker.notConnected')}
              <a href="{appAddress(app.id, 'settings', app.platform)}?section=integrations">{t('lifecycle:tracker.connect')}</a>
            </Alert>
          {:else if tr.state === 'waiting'}
            <Alert tone="info">{t('lifecycle:tracker.waiting', { backend: tr.backend ? backendName(tr.backend) : '' })}</Alert>
          {:else if tr.state === 'error'}
            <Alert tone="warn">{t('lifecycle:tracker.error', { reason: errorText(tr.lastError ?? '') })}</Alert>
          {:else}
            <p class="muted small">
              {t('lifecycle:tracker.ready', { backend: tr.backend ? backendName(tr.backend) : '', project: tr.projectName ?? '' })}
              {crashText(tr.crashKind ?? 'none')}
              {#if tr.lastError}<span>{t('lifecycle:tracker.lastSyncFailed', { reason: errorText(tr.lastError) })}</span>{/if}
            </p>
          {/if}
        </section>
      {/if}

      {#if pageStatus === 'partial' || data.setup.length > 0}
        <ul class="setup" data-testid="lifecycle-missing">
          {#each data.missing as m (m.id)}<li>{missingLine(m)}</li>{/each}
          {#each data.setup as code (code)}{@const line = setupLine(code)}{#if line}<li>{line}</li>{/if}{/each}
        </ul>
      {/if}

      <section class="card plain" aria-label={t('lifecycle:about.title')}>
        <h3>{t('lifecycle:about.title')}</h3>
        {#if lagging.length > 0}<p class="muted small">{t('lifecycle:about.lag')}</p>{/if}
        <ul class="about">
          {#each data.series as s (s.id)}
            <li>
              <span class="head"><i class="key" class:solid={!isTrackerMetric(s.id)} class:dashed={isTrackerMetric(s.id)} style="--c: {metricColor[s.id]}"></i><strong>{metricBase(s.id)}</strong>{#if s.estimate}<span class="muted"> {t('lifecycle:estimateShort')}</span>{/if}</span>
              <span class="muted small">{metricDetail(s)} · {sourceLine(s)}</span>
              <span class="muted small">{t('lifecycle:about.days', { days: s.days, gaps: s.gapDays })}</span>
              {#each noteLines(s.notes) as line (line)}<span class="muted small">{line}</span>{/each}
              <span class="visually-hidden">{seriesSummary(s)}</span>
            </li>
          {/each}
          {#each outsideList as o (o.id)}
            <li data-testid="lifecycle-outside-about">
              <span class="head"><i class="key dotted" style="--c: {o.color}"></i><strong>{o.name}</strong></span>
              <span class="muted small">{o.origin}</span>
              <span class="muted small">{o.days}</span>
              <span class="muted small">{o.latest}</span>
              <span class="visually-hidden">{o.summary}</span>
            </li>
          {/each}
        </ul>
        {#if outsideList.length > 0}<p class="muted small outside-note">{t('lifecycle:about.outside')}</p>{/if}
      </section>

      <div>
        <Button variant="secondary" size="sm" onclick={() => (showTable = !showTable)} aria-expanded={showTable}>{showTable ? t('lifecycle:table.hide') : t('lifecycle:table.show')}</Button>
        {#if showTable}
          <div class="table"><LifecycleTable data={table} caption={t('lifecycle:table.caption')} /></div>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<NoteDialog {api} {workspaceId} members={[app]} {today} bind:open={noteOpen} onsaved={() => void load()} />
{#if canSources}
  <SourceWizard {api} {workspaceId} {app} repositories={null} {today} initialShape="series" bind:open={seriesOpen} oncreated={() => { void load(); void loadSources(); }} />
  <AddMarkDialog {api} {workspaceId} {app} sources={sourceList} {today} bind:open={markOpen} onsaved={() => { void load(); void loadSources(); void loadWatches(); }} />
{/if}

<style>
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    align-items: center;
  }

  .spacer {
    flex: 1;
  }

  .loading {
    display: grid;
    gap: var(--space-3);
  }

  .main {
    padding: 0;
    overflow: hidden;
  }

  .ctl {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
    align-items: center;
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--line);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .chip {
    display: inline-flex;
    gap: var(--space-2);
    align-items: center;
    min-height: calc(var(--control-md) - 8px);
    padding: 0 var(--space-3);
    font-size: var(--text-sm);
    color: var(--muted);
    cursor: pointer;
    background: transparent;
    border: 1px solid var(--line-strong);
    border-radius: 999px;
  }

  .chip[aria-pressed='true'] {
    color: var(--ink);
    border-color: var(--accent);
  }

  .chip[aria-pressed='false'] {
    opacity: 0.6;
  }

  .chip:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .key {
    display: inline-block;
    width: 10px;
    height: 10px;
    background: var(--c);
    border-radius: 50%;
  }

  /* The tracker's line is dashed in the chart: its key is a dash, so the chip and the line read as the same thing without a sixth hue. */
  .key.square {
    border-radius: 3px;
  }

  .srcname {
    max-width: 14rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A line from outside Kiln is dotted in the chart: its key is a row of dots. */
  .key.dotted {
    width: 16px;
    height: 4px;
    background: radial-gradient(circle, var(--c) 1.6px, transparent 1.8px) 0 50% / 5px 4px repeat-x;
    border-radius: 0;
  }

  .said {
    display: grid;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-4);
    margin: 0;
    font-size: var(--text-sm);
    color: var(--muted);
    list-style: none;
    border-bottom: 1px solid var(--line);
  }

  .outside-note {
    margin-top: var(--space-3);
  }

  /* A store vital is a short solid stroke and the tracker's a dashed one, so the chip says what the line looks like (a dot could not tell the two apart). */
  .key.solid {
    width: 16px;
    height: 3px;
    border-radius: 2px;
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    margin: 0;
  }

  .legend span {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }

  .key.dashed {
    width: 16px;
    height: 3px;
    background: repeating-linear-gradient(90deg, var(--c) 0 5px, transparent 5px 8px);
    border-radius: 0;
  }

  .mark {
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .n {
    color: var(--muted);
  }

  .body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 320px;
  }

  .plot {
    min-width: 0;
    padding: var(--space-3) var(--space-2) var(--space-2) var(--space-3);
  }

  @media (max-width: 860px) {
    .body {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .foot {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--line);
  }

  .footnote {
    margin: 0;
  }

  .small {
    margin: 0;
    font-size: var(--text-sm);
  }

  .setup {
    display: grid;
    gap: var(--space-1);
    padding: 0 0 0 var(--space-4);
    margin: 0;
    font-size: var(--text-sm);
    color: var(--muted);
  }

  .plain {
    padding: var(--space-4);
  }

  h3 {
    margin: 0 0 var(--space-2);
    font-size: var(--text-md);
  }

  .eyebrow {
    margin: 0 0 var(--space-2);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .events,
  .about {
    display: grid;
    gap: var(--space-3);
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .events {
    gap: var(--space-2);
    font-size: var(--text-sm);
  }

  .about li {
    display: grid;
    gap: 2px;
  }

  .head {
    display: inline-flex;
    gap: var(--space-2);
    align-items: center;
  }

  .table {
    margin-top: var(--space-3);
  }
</style>
