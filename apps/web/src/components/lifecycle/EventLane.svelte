<!--
  EventLane: a lane of markers under the chart of the Lifecycle page. One button per day that has events, at that day's position; the
  button shows the icon of the kind of the first event (the kind is also written in its name, so the icon never carries meaning alone) and a
  small count when the day has several. A marker means "this happened", never "this caused". Markers that would overlap sit on another row.
  Clicking (or Enter) selects the first event of the day; the others are in the drawer's "same weeks" list.
  Kiln's own events have one lane. A source from outside Kiln (docs/adr/0078-custom-sources.md) has a lane of its own: pass `outside` (its caption, its colour as a CSS value from our
  colour tokens, its icon, its name and type). Its markers are rounded squares, not circles, carry the icon of the source's type and a caption names the lane, so the colour is never
  the only thing that tells it from Kiln's events. The caption and every name are text from outside, drawn as text.
  Props: markers (lib/lifecycle/lifecycle.ts markersFor), xs (pixel position of each marker), width (of the chart), selectedId, onselect, outside? (a source's lane).
-->
<script lang="ts">
  import { t } from '../../lib/i18n/t.ts';
  import { type LifecycleEventApi, type Marker, assignRows, eventDayText, eventLine } from '../../lib/lifecycle/lifecycle.ts';
  import { kindIcons, kindLabelKeys } from '../../lib/timeline/timeline.ts';
  import type { IconName } from '../../lib/icons.ts';
  import Icon from '../ui/Icon.svelte';

  let {
    markers,
    xs,
    width,
    selectedId,
    onselect,
    outside = undefined,
  }: {
    markers: Marker[];
    xs: number[];
    width: number;
    selectedId: string | null;
    onselect: (event: LifecycleEventApi) => void;
    outside?: { id: string; name: string; caption: string; css: string; icon: IconName } | undefined;
  } = $props();

  const ROWS = 3;
  const SIZE = 26;
  /** An outside lane names itself in a row of its own above the markers, so a long caption never runs under one. */
  const HEAD = 18;
  const rows = $derived(assignRows(xs, SIZE - 2, ROWS));
  const used = $derived(Math.max(1, ...rows.map((r) => r + 1)));
  const head = $derived(outside ? HEAD : 0);
</script>

<div
  class="lane"
  class:outside={outside !== undefined}
  style="height: {used * SIZE + 6 + head}px; width: {width}px{outside ? `; --lane: ${outside.css}` : ''}"
  role="group"
  aria-label={outside ? t('lifecycle:lane.sourceLabel', { name: outside.name }) : t('lifecycle:lane.label')}
  data-testid={outside ? `lifecycle-lane-${outside.id}` : 'lifecycle-lane'}
>
  <span class="caption" class:outside={outside !== undefined}>{#if outside}<Icon name={outside.icon} size="sm" /><span class="cap">{outside.caption}</span>{:else}{t('lifecycle:lane.caption')}{/if}</span>
  {#each markers as m, i (m.i)}
    {@const first = m.events[0]}
    {#if first}
      {@const on = m.events.some((e) => e.id === selectedId)}
      <button
        type="button"
        class="bare marker"
        class:on
        class:outside={outside !== undefined}
        style="left: {(xs[i] ?? 0) - SIZE / 2}px; top: {(rows[i] ?? 0) * SIZE + 3 + head}px"
        aria-pressed={on}
        aria-label={outside
          ? t('lifecycle:lane.outsideMarker', { day: eventDayText(first, true), source: outside.name, text: eventLine(first), events: m.events.length })
          : t('lifecycle:lane.marker', { day: eventDayText(first, true), kind: t(kindLabelKeys[first.kind]), text: eventLine(first), events: m.events.length })}
        title="{eventDayText(first, true)} · {outside ? `${outside.name}: ` : ''}{eventLine(first)}"
        onclick={() => onselect(m.events.find((e) => e.id === selectedId) ? (m.events[(m.events.findIndex((e) => e.id === selectedId) + 1) % m.events.length] as LifecycleEventApi) : first)}
      >
        <Icon name={outside ? outside.icon : kindIcons[first.kind]} size="sm" />
        {#if m.events.length > 1}<span class="n">{m.events.length}</span>{/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .lane {
    position: relative;
    max-width: 100%;
    border-top: 1px solid var(--line);
  }

  .caption {
    position: absolute;
    top: 4px;
    left: 0;
    font-size: 10.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
    pointer-events: none;
  }

  .marker {
    position: absolute;
    display: inline-flex;
    gap: 1px;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 50%;
  }

  .marker:hover {
    border-color: var(--accent);
  }

  /* A source from outside Kiln: its own colour, a rounded square instead of a circle. */
  .marker.outside {
    color: var(--lane);
    border-color: var(--lane);
    border-radius: 7px;
  }

  .marker.outside:hover {
    border-color: var(--ink);
  }

  .marker.outside.on {
    color: var(--surface);
    background: var(--lane);
    border-color: var(--lane);
  }

  .marker.on {
    color: var(--accent-ink);
    background: var(--accent);
    border-color: var(--accent);
  }

  .marker:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
  }

  .caption.outside {
    display: inline-flex;
    gap: var(--space-1);
    align-items: center;
    max-width: 100%;
    color: var(--lane);
    letter-spacing: 0.02em;
    text-transform: none;
  }

  .cap {
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .n {
    position: absolute;
    top: -6px;
    right: -6px;
    min-width: 14px;
    padding: 0 3px;
    font-size: 10px;
    font-weight: var(--weight-semibold);
    line-height: 14px;
    color: var(--chip-ink);
    text-align: center;
    background: var(--accent-bg);
    border: 1px solid var(--line-strong);
    border-radius: 7px;
  }
</style>
