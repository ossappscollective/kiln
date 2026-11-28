<!--
  EventLane: the lane of change markers under the chart of the Lifecycle page. One button per day that has events, at that day's position; the
  button shows the icon of the kind of the first event (the kind is also written in its name, so the icon never carries meaning alone) and a
  small count when the day has several. A marker means "this happened", never "this caused". Markers that would overlap sit on another row.
  Clicking (or Enter) selects the first event of the day; the others are in the drawer's "same weeks" list.
  Props: markers (lib/lifecycle/lifecycle.ts markersFor), xs (pixel position of each marker), width (of the chart), selectedId, onselect.
-->
<script lang="ts">
  import { formatDay } from '../../lib/analytics/analytics.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { type LifecycleEventApi, type Marker, assignRows } from '../../lib/lifecycle/lifecycle.ts';
  import { eventText, kindIcons, kindLabelKeys } from '../../lib/timeline/timeline.ts';
  import Icon from '../ui/Icon.svelte';

  let {
    markers,
    xs,
    width,
    selectedId,
    onselect,
  }: {
    markers: Marker[];
    xs: number[];
    width: number;
    selectedId: string | null;
    onselect: (event: LifecycleEventApi) => void;
  } = $props();

  const ROWS = 3;
  const SIZE = 26;
  const rows = $derived(assignRows(xs, SIZE - 2, ROWS));
  const used = $derived(Math.max(1, ...rows.map((r) => r + 1)));
</script>

<div class="lane" style="height: {used * SIZE + 6}px; width: {width}px" role="group" aria-label={t('lifecycle:lane.label')} data-testid="lifecycle-lane">
  <span class="caption">{t('lifecycle:lane.caption')}</span>
  {#each markers as m, i (m.i)}
    {@const first = m.events[0]}
    {#if first}
      {@const on = m.events.some((e) => e.id === selectedId)}
      <button
        type="button"
        class="bare marker"
        class:on
        style="left: {(xs[i] ?? 0) - SIZE / 2}px; top: {(rows[i] ?? 0) * SIZE + 3}px"
        aria-pressed={on}
        aria-label={t('lifecycle:lane.marker', { day: formatDay(first.day, true), kind: t(kindLabelKeys[first.kind]), text: eventText(first), events: m.events.length })}
        title="{formatDay(first.day, true)} · {eventText(first)}"
        onclick={() => onselect(m.events.find((e) => e.id === selectedId) ? (m.events[(m.events.findIndex((e) => e.id === selectedId) + 1) % m.events.length] as LifecycleEventApi) : first)}
      >
        <Icon name={kindIcons[first.kind]} size="sm" />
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

  .marker.on {
    color: var(--accent-ink);
    background: var(--accent);
    border-color: var(--accent);
  }

  .marker:focus-visible {
    outline: var(--ring);
    outline-offset: 2px;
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
