<!--
  LifecycleChart: the vitals of one app on one time axis, hand drawn as SVG (no chart library), with the event lane under it. Two layouts:
  "One chart" (one axis, every vital normalised: standard deviations from its own average, or an index of 100 for its first 14 days, so a rate
  and a count can share it; real values are in the tooltip) and "Stacked" (one panel per vital, its own axis in real units, one shared x axis).
  One colour per vital in both layouts (--s1 to --s10). A line from outside Kiln (a follower count: docs/adr/0083-custom-series.md, `lines`) is its own dotted line in the colour of its
  source (--src1 to --src6), on the same scale in the one chart and a small panel of its own in the stacked layout, never added to a vital and always named "outside Kiln"; its numbers
  are the real ones (no average). A day with no number is a gap, never a zero: the line breaks (a day alone between two gaps is a dot). The end of a line that the
  store may still change is dashed. Labels at the line ends name each vital (wide screens) and carry the direction that is bad news.
  Hover or the arrow keys put a crosshair on a day; one tooltip lists the real value, unit, source and lag of every shown vital and the events of
  that day; the same words go to a screen reader through a live region. Enter selects the event of the day, Escape clears it. When an event is
  selected the days before and after it (its impact window, the anchor day left out) are shaded across the chart.
  View model: lib/lifecycle/lifecycle.ts and lib/lifecycle/outside-series.ts. Props: api, layout, scale, average, shown (vitals on), outsideShown (outside lines on), order (the ids of the
  app's sources, for the colours), markers (the lane), selected (event or null),
  win (days each side), onselect (event or null), lanes? (one lane per source from outside Kiln, docs/adr/0078-custom-sources.md: drawn under the lane of Kiln's own events, and their
  events are in the hover list and the arrow-key reading like any other).
-->
<script lang="ts">
  import type { LifecycleMetricId } from '@kiln/core';
  import { formatDay } from '../../lib/analytics/analytics.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type LifecycleApi,
    type LifecycleEventApi,
    type Marker,
    type Scale,
    type SourceLane,
    eventDay,
    lastIndex,
    metricBase,
    oneChart,
    spreadLabels,
    stackedPanels,
    SPLIT_DASHES,
    eventLine,
    stepDay,
    TOOLTIP_EVENTS,
    tickText,
    tooltipIssues,
    tooltipRows,
    worseMark,
  } from '../../lib/lifecycle/lifecycle.ts';
  import {
    isolatedDays,
    outsideDates,
    outsideEndLabel,
    outsideLines,
    outsideName,
    outsidePanels,
    outsideTickText,
    outsideTooltipRows,
  } from '../../lib/lifecycle/outside-series.ts';
  import EventLane from './EventLane.svelte';

  let {
    api,
    layout,
    scale,
    average,
    shown,
    outsideShown = new Set<string>(),
    order = null,
    markers,
    selected,
    win,
    split = null,
    lanes = [],
    onselect,
  }: {
    api: LifecycleApi;
    layout: 'one' | 'stacked';
    scale: Scale;
    average: boolean;
    shown: ReadonlySet<LifecycleMetricId>;
    /** The lines from outside Kiln that are on (their ids, `cs:<source>`). */
    outsideShown?: ReadonlySet<string> | undefined;
    /** The ids of the app's sources, oldest first: the place that gives a line its colour when it has none of its own. */
    order?: readonly string[] | null | undefined;
    markers: Marker[];
    selected: LifecycleEventApi | null;
    win: number;
    /** The split of the tracker's vital by version, drawn in its panel (stacked layout only); null when it is off or the backend cannot give it. */
    split?: NonNullable<LifecycleApi['tracker']>['versionSplit'] | undefined;
    /** The lanes of the sources from outside Kiln that are on. */
    lanes?: SourceLane[] | undefined;
    onselect: (event: LifecycleEventApi | null) => void;
  } = $props();

  const uid = $props.id();
  let width = $state(720);
  let hover = $state<number | null>(null);

  const dates = $derived(outsideDates(api));
  const n = $derived(dates.length);
  const wide = $derived(width >= 560);
  const PL = 52;
  const PR = $derived(layout === 'one' && wide ? 156 : 14);
  const TOP = 10;
  const AXIS = 26;
  const PANEL = 92;
  const GAP = 30;
  const plotH = $derived(wide ? 300 : 240);

  const x = (i: number): number => (n <= 1 ? PL : PL + ((width - PL - PR) * i) / (n - 1));
  const outside = $derived(outsideLines(api, { shown: outsideShown, order, scale }));
  const one = $derived(oneChart(api, { shown, scale, average, outside: outside.map((l) => l.values) }));
  const panels = $derived(stackedPanels(api, { shown, split }));
  const outPanels = $derived(outsidePanels(api, { shown: outsideShown, order }));
  const domains = $derived([...panels.map((p) => p.domain), ...outPanels.map((p) => p.domain)]);
  const height = $derived(layout === 'one' ? TOP + plotH + AXIS : TOP + (panels.length + outPanels.length) * (PANEL + GAP) + AXIS - GAP + 6);
  const axisY = $derived(height - AXIS);

  /** The path of a line over the days `from` to `to` (inclusive); a day with no number breaks it. */
  function pathOf(values: readonly (number | null)[], y: (v: number) => number, from: number, to: number): string {
    let d = '';
    let pen = false;
    for (let i = Math.max(0, from); i <= Math.min(values.length - 1, to); i += 1) {
      const v = values[i];
      if (v === null || v === undefined) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  }
  const oneY = (v: number): number => TOP + ((one.domain.hi - v) / (one.domain.hi - one.domain.lo)) * plotH;
  const panelTop = (p: number): number => TOP + p * (PANEL + GAP) + 14;
  const panelY = (p: number) => (v: number): number => {
    const d = domains[p];
    if (!d) return 0;
    return panelTop(p) + ((d.hi - v) / (d.hi - d.lo)) * PANEL;
  };

  // The labels at the line ends, pushed apart.
  const labels = $derived.by(() => {
    if (layout !== 'one' || !wide) return [];
    const ends = [
      ...one.lines.map((l) => ({ id: l.id as string, color: l.color, values: l.values, name: metricBase(l.id), mark: worseMark(api.series.find((s) => s.id === l.id)?.worse ?? null) })),
      ...outside.map((l) => ({ id: l.id, color: l.color, values: l.values, name: outsideEndLabel(l), mark: '' })),
    ].map((e) => {
      const i = lastIndex(e.values);
      return { ...e, i, y: i < 0 ? TOP : oneY(e.values[i] as number) };
    });
    const ys = spreadLabels(ends.map((e) => e.y), 16, TOP + 6, TOP + plotH);
    return ends.map((e, q) => ({ ...e, ly: ys[q] as number }));
  });

  // The shaded windows of the selected event: the days before and after, the anchor day left out.
  const windows = $derived.by(() => {
    if (!selected) return null;
    const day = eventDay(selected, dates);
    if (day === null) return null;
    const a = dates.indexOf(day);
    return { a, before: [Math.max(0, a - win), a - 1] as const, after: [a + 1, Math.min(n - 1, a + win)] as const };
  });
  const span = (from: number, to: number): { x: number; w: number } => ({ x: x(from), w: Math.max(0, x(to) - x(from)) });

  const ticks = $derived.by(() => {
    const target = wide ? 8 : 4;
    const step = Math.max(1, Math.round((n - 1) / target));
    const out: number[] = [];
    for (let i = 0; i < n; i += step) out.push(i);
    return out;
  });

  function at(event: PointerEvent): number {
    const svg = event.currentTarget as SVGElement;
    const box = svg.getBoundingClientRect();
    const px = event.clientX - box.left;
    return Math.max(0, Math.min(n - 1, Math.round(((px - PL) / (width - PL - PR)) * (n - 1))));
  }

  // The events of a day: Kiln's own first, then each source's lane in order.
  const dayEvents = (i: number): LifecycleEventApi[] => {
    const day = dates[i];
    return [markers, ...lanes.map((l) => l.markers)].reduce<LifecycleEventApi[]>(
      (all, list) => all.concat(list.filter((m) => dates[m.i] === day).reduce<LifecycleEventApi[]>((some, m) => some.concat(m.events), [])),
      [],
    );
  };

  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      hover = stepDay(hover, event.key === 'ArrowLeft' ? -1 : 1, n);
      event.preventDefault();
    } else if (event.key === 'Home') {
      hover = 0;
      event.preventDefault();
    } else if (event.key === 'End') {
      hover = n - 1;
      event.preventDefault();
    } else if (event.key === 'Enter' && hover !== null) {
      const first = dayEvents(hover)[0];
      if (first) onselect(first);
      event.preventDefault();
    } else if (event.key === 'Escape') {
      onselect(null);
    }
  }

  const rows = $derived(hover === null ? [] : tooltipRows(api, hover, shown));
  const outRows = $derived(hover === null ? [] : outsideTooltipRows(api, hover, { shown: outsideShown, order }));
  const issues = $derived(hover === null ? [] : tooltipIssues(api, dates[hover] ?? '', shown));
  const hoverEvents = $derived(hover === null ? [] : dayEvents(hover));
  const flip = $derived(hover !== null && x(hover) > width * 0.58);
  const spoken = $derived(
    hover === null
      ? ''
      : [formatDay(dates[hover] ?? '', true), ...rows.map((r) => `${r.name}: ${r.value}`), ...outRows.map((r) => `${outsideName(r)}: ${r.value}`), ...hoverEvents.map(eventLine)].join('. '),
  );
  const title = $derived(t('lifecycle:chart.label', { days: n, lines: layout === 'one' ? one.lines.length + outside.length : panels.length + outPanels.length }));
</script>

<div class="chart" bind:clientWidth={width}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <svg
    {width}
    {height}
    viewBox="0 0 {width} {height}"
    role="img"
    aria-label={title}
    aria-describedby="{uid}-live"
    tabindex="0"
    data-testid="lifecycle-chart"
    onpointermove={(e) => (hover = at(e))}
    onpointerleave={() => (hover = null)}
    onblur={() => (hover = null)}
    {onkeydown}
  >
    {#if windows}
      {@const top = TOP - 2}
      {@const hgt = axisY - top}
      {#if windows.before[1] >= windows.before[0]}
        <rect class="win before" x={span(windows.before[0], windows.before[1]).x} y={top} width={span(windows.before[0], windows.before[1]).w} height={hgt} />
      {/if}
      {#if windows.after[1] >= windows.after[0]}
        <rect class="win after" x={span(windows.after[0], windows.after[1]).x} y={top} width={span(windows.after[0], windows.after[1]).w} height={hgt} />
      {/if}
      <line class="anchor" x1={x(windows.a)} x2={x(windows.a)} y1={top} y2={axisY} />
    {/if}

    {#if layout === 'one'}
      {#each one.domain.ticks as tick (tick)}
        {@const base = Math.abs(tick - one.baseline) < 1e-6}
        <line class="grid" class:base x1={PL} x2={width - PR} y1={oneY(tick)} y2={oneY(tick)} />
        <text class="tick" x={PL - 8} y={oneY(tick) + 4} text-anchor="end">{tickText(scale, 'count', tick)}</text>
      {/each}
      {#each one.lines as line (line.id)}
        {@const cut = line.provisionalFrom}
        <path class="line" class:tracker={line.tracker} d={pathOf(line.values, oneY, 0, cut === null ? n - 1 : cut - 1)} style="stroke: {line.color}" />
        {#if cut !== null}<path class="line lag" d={pathOf(line.values, oneY, cut - 1, n - 1)} style="stroke: {line.color}" />{/if}
      {/each}
      {#each outside as line (line.id)}
        <path class="line outside" d={pathOf(line.values, oneY, 0, n - 1)} style="stroke: {line.color}" />
        {#each isolatedDays(line.values) as i (i)}<circle class="alone" cx={x(i)} cy={oneY(line.values[i] as number)} r="2.5" style="fill: {line.color}" />{/each}
      {/each}
      {#each labels as l (l.id)}
        <circle cx={width - PR + 10} cy={l.ly} r="4" style="fill: {l.color}" />
        <text class="endlabel" x={width - PR + 20} y={l.ly + 4}>{l.name}{#if l.mark}<tspan class="mark" dx="6">{l.mark}</tspan>{/if}</text>
      {/each}
    {:else}
      {#each panels as p, pi (p.id)}
        {@const y = panelY(pi)}
        {@const cut = p.provisionalFrom}
        <text class="panel-title" x={PL} y={panelTop(pi) - 6}>{metricBase(p.id)}{#if worseMark(api.series.find((s) => s.id === p.id)?.worse ?? null)}<tspan class="mark" dx="8">{worseMark(api.series.find((s) => s.id === p.id)?.worse ?? null)}</tspan>{/if}</text>
        {#each p.domain.ticks as tick (tick)}
          <line class="grid" x1={PL} x2={width - PR} y1={y(tick)} y2={y(tick)} />
          <text class="tick" x={PL - 8} y={y(tick) + 4} text-anchor="end">{tickText('real', api.series.find((s) => s.id === p.id)?.unit ?? 'count', tick)}</text>
        {/each}
        <path class="line" class:tracker={p.tracker} d={pathOf(p.values, y, 0, cut === null ? n - 1 : cut - 1)} style="stroke: {p.color}" />
        {#if cut !== null}<path class="line lag" d={pathOf(p.values, y, cut - 1, n - 1)} style="stroke: {p.color}" />{/if}
        {#each p.split as line, li (line.version)}
          <path class="line split" d={pathOf(line.values, y, 0, n - 1)} style="stroke: {p.color}; stroke-dasharray: {SPLIT_DASHES[li % SPLIT_DASHES.length]}" />
          {@const end = lastIndex(line.values)}
          {#if end >= 0}<text class="tick split-label" x={x(end) + 4} y={y(line.values[end] as number) + 4}>{line.version}</text>{/if}
        {/each}
      {/each}
      {#each outPanels as p, oi (p.id)}
        {@const pi = panels.length + oi}
        {@const y = panelY(pi)}
        <text class="panel-title" x={PL} y={panelTop(pi) - 6}>{outsideName(p)}</text>
        {#each p.domain.ticks as tick (tick)}
          <line class="grid" x1={PL} x2={width - PR} y1={y(tick)} y2={y(tick)} />
          <text class="tick" x={PL - 8} y={y(tick) + 4} text-anchor="end">{outsideTickText(tick)}</text>
        {/each}
        <path class="line outside" d={pathOf(p.values, y, 0, n - 1)} style="stroke: {p.color}" />
        {#each isolatedDays(p.values) as i (i)}<circle class="alone" cx={x(i)} cy={y(p.values[i] as number)} r="2.5" style="fill: {p.color}" />{/each}
      {/each}
    {/if}

    <line class="axis" x1={PL} x2={width - PR} y1={axisY} y2={axisY} />
    {#each ticks as i (i)}
      <text class="tick" x={x(i)} y={axisY + 16} text-anchor="middle">{formatDay(dates[i] ?? '')}</text>
    {/each}

    {#if hover !== null}
      <line class="cross" x1={x(hover)} x2={x(hover)} y1={TOP - 2} y2={axisY} />
      {#if layout === 'one'}
        {#each one.lines as line (line.id)}
          {@const v = line.values[hover]}
          {#if v !== null && v !== undefined}<circle class="dot" cx={x(hover)} cy={oneY(v)} r="4" style="fill: {line.color}" />{/if}
        {/each}
        {#each outside as line (line.id)}
          {@const v = line.values[hover]}
          {#if v !== null && v !== undefined}<circle class="dot" cx={x(hover)} cy={oneY(v)} r="4" style="fill: {line.color}" />{/if}
        {/each}
      {:else}
        {#each panels as p, pi (p.id)}
          {@const v = p.values[hover]}
          {#if v !== null && v !== undefined}<circle class="dot" cx={x(hover)} cy={panelY(pi)(v)} r="4" style="fill: {p.color}" />{/if}
        {/each}
        {#each outPanels as p, oi (p.id)}
          {@const v = p.values[hover]}
          {#if v !== null && v !== undefined}<circle class="dot" cx={x(hover)} cy={panelY(panels.length + oi)(v)} r="4" style="fill: {p.color}" />{/if}
        {/each}
      {/if}
    {/if}
  </svg>

  {#if hover !== null}
    <div class="tip" class:flip style={flip ? `right: ${width - x(hover) + 12}px` : `left: ${x(hover) + 12}px`} aria-hidden="true">
      <strong>{formatDay(dates[hover] ?? '', true)}</strong>
      <ul>
        {#each rows as r (r.id)}
          <li>
            <span class="key" style="background: {r.color}"></span>
            <span class="name">{r.name}</span>
            <span class="val tabular">{r.value}</span>
            <span class="src">{r.source}{#if r.provisional} · {t('lifecycle:tooltip.mayChange')}{/if}</span>
          </li>
        {/each}
        {#each outRows as r (r.id)}
          <li>
            <span class="key outside" style="background: {r.color}"></span>
            <span class="name">{outsideName(r)}</span>
            <span class="val tabular">{r.value}</span>
            <span class="src">{r.source}</span>
          </li>
        {/each}
      </ul>
      {#if issues.length > 0}
        <div class="issues" data-testid="tip-issues">
          <span class="issues-head">{t('lifecycle:tooltip.topIssues')}</span>
          <ul>
            {#each issues as i (i.id)}<li><span class="issue-title">{i.title}</span> <span class="val tabular">{i.events}</span></li>{/each}
          </ul>
        </div>
      {/if}
      {#if hoverEvents.length > 0}
        <ul class="events">
          {#each hoverEvents.slice(0, TOOLTIP_EVENTS) as e (e.id)}<li>{eventLine(e)}</li>{/each}
          {#if hoverEvents.length > TOOLTIP_EVENTS}<li>{t('lifecycle:tooltip.moreEvents', { count: hoverEvents.length - TOOLTIP_EVENTS })}</li>{/if}
        </ul>
      {/if}
    </div>
  {/if}

  <EventLane {markers} xs={markers.map((m) => x(m.i))} {width} selectedId={selected?.id ?? null} {onselect} />
  {#each lanes as lane (lane.id)}
    <EventLane markers={lane.markers} xs={lane.markers.map((m) => x(m.i))} {width} selectedId={selected?.id ?? null} {onselect} outside={{ id: lane.id, name: lane.name, caption: lane.caption, css: lane.css, icon: lane.icon }} />
  {/each}
  <div class="visually-hidden" id="{uid}-live" aria-live="polite">{spoken}</div>
</div>

<style>
  .chart {
    position: relative;
    min-width: 0;
  }

  svg {
    display: block;
    max-width: 100%;
    touch-action: pan-y;
  }

  svg:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }

  .grid {
    stroke: var(--line);
  }

  .grid.base {
    stroke: var(--muted);
    stroke-dasharray: 2 3;
    opacity: 0.8;
  }

  .axis {
    stroke: var(--line-strong);
  }

  .tick {
    font-size: 10.5px;
    fill: var(--muted);
  }

  .panel-title {
    font-size: 12px;
    font-weight: var(--weight-semibold);
    fill: var(--ink);
  }

  .endlabel {
    font-size: 11.5px;
    fill: var(--ink);
  }

  .mark {
    font-size: 10px;
    fill: var(--muted);
  }

  .line {
    fill: none;
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
  }

  /* The end the store may still change: dashed, so the lag is drawn and not only written. */
  .line.tracker {
    stroke-dasharray: 7 3;
  }

  /* A line from outside Kiln is dotted all along, so it is never mistaken for a store vital (solid) or the tracker's (dashed). */
  .line.outside {
    stroke-width: 2.4;
    stroke-dasharray: 0.1 5;
  }

  .alone {
    stroke: none;
  }

  .line.split {
    stroke-width: 1.4;
    opacity: 0.85;
  }

  .split-label {
    text-anchor: start;
  }

  .line.lag {
    stroke-dasharray: 4 3;
  }

  .win.before {
    fill: var(--accent);
    fill-opacity: 0.1;
  }

  .win.after {
    fill: var(--viz-2);
    fill-opacity: 0.14;
  }

  .anchor {
    stroke: var(--accent);
    stroke-width: 1.5;
    stroke-dasharray: 4 3;
  }

  .cross {
    stroke: var(--muted);
  }

  .dot {
    stroke: var(--surface);
    stroke-width: 2;
  }

  .tip {
    position: absolute;
    top: 8px;
    z-index: 5;
    min-width: 200px;
    max-width: min(320px, 80%);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-sm);
    line-height: 1.45;
    color: var(--ink);
    pointer-events: none;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-md);
  }

  .tip ul {
    display: grid;
    gap: 4px;
    padding: 0;
    margin: var(--space-1) 0 0;
    list-style: none;
  }

  .tip li {
    display: grid;
    grid-template-columns: 10px 1fr auto;
    gap: 0 var(--space-2);
    align-items: center;
  }

  .tip .src {
    grid-column: 2 / 4;
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .tip .key {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }

  .tip .key.outside {
    border-radius: 3px;
  }

  .tip .issues {
    padding-top: var(--space-1);
    margin-top: var(--space-2);
    border-top: 1px solid var(--line);
  }

  .tip .issues-head {
    font-size: var(--text-xs);
    color: var(--muted);
  }

  .tip .issues li {
    grid-template-columns: 1fr auto;
  }

  .tip .issue-title {
    display: -webkit-box;
    overflow: hidden;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }

  .tip .events {
    padding-top: var(--space-1);
    margin-top: var(--space-2);
    border-top: 1px solid var(--line);
  }

  .tip .events li {
    display: block;
    color: var(--muted);
  }

  @media (forced-colors: active) {
    .win.before,
    .win.after {
      fill: Highlight;
    }
  }
</style>
