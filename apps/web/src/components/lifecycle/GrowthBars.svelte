<!--
  GrowthBars: the events a day of one tracker issue around a release (docs/adr/0079-tracker-daily-counts.md), as small bars: the days before the release in the muted ink, the
  days after it in the accent, the release day itself marked and left out of both (it is half old and half new). A day that was not read has no bar: it is not zero. The
  chart repeats what the text beside it says (the numbers are in `label`), so it is never the only cue. Colours are tokens, so it follows light and dark.
  Props: bars (day, events, height 0..1, after), releaseIndex (the release day among the bars, or -1), label (the text for a screen reader).
  View model: lib/suspects/suspects.ts (`growthView`).
-->
<script lang="ts">
  import type { GrowthBar } from '../../lib/suspects/suspects.ts';

  let { bars, releaseIndex, label }: { bars: GrowthBar[]; releaseIndex: number; label: string } = $props();

  const W = 100;
  const H = 28;
  const slot = $derived(bars.length > 0 ? W / bars.length : W);
</script>

{#if bars.length > 1}
  <svg class="growth-bars" viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label={label} data-testid="growth-bars">
    <line class="base" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
    {#each bars as b, i (b.day)}
      {#if i === releaseIndex}
        <line class="release" x1={i * slot + slot / 2} x2={i * slot + slot / 2} y1="0" y2={H} />
      {:else}
        <rect class={b.after ? 'after' : 'before'} x={i * slot + slot * 0.12} width={slot * 0.76} y={H - Math.max(b.height * (H - 2), b.events > 0 ? 1 : 0)} height={Math.max(b.height * (H - 2), b.events > 0 ? 1 : 0)} />
      {/if}
    {/each}
  </svg>
{/if}

<style>
  .growth-bars {
    display: block;
    width: 100%;
    max-width: 22rem;
    height: 2.25rem;
  }

  .base {
    stroke: var(--line-strong);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }

  .release {
    stroke: var(--ink);
    stroke-width: 1.5;
    stroke-dasharray: 2 2;
    vector-effect: non-scaling-stroke;
  }

  .before {
    fill: var(--muted);
    opacity: 0.55;
  }

  .after {
    fill: var(--accent);
  }
</style>
