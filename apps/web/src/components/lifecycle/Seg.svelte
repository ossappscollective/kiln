<!--
  Seg: a small segmented control of the Lifecycle page (compare window 7, 14, 28 days; layout One chart, Stacked; scale Sigma, Index). One
  option is pressed (aria-pressed) and the group has an accessible name. Drawn like the range control of Analytics (the same tokens).
  Props: items ({ id, label, title? }[]), value (the id pressed), label (the accessible name of the group), onchange (the id chosen).
-->
<script lang="ts">
  let {
    items,
    value,
    label,
    onchange,
  }: {
    items: readonly { id: string; label: string; title?: string | undefined }[];
    value: string;
    label: string;
    onchange: (id: string) => void;
  } = $props();
</script>

<div class="seg-group" role="group" aria-label={label}>
  {#each items as item (item.id)}
    <button type="button" class="bare seg" aria-pressed={value === item.id} title={item.title} onclick={() => onchange(item.id)}>{item.label}</button>
  {/each}
</div>

<style>
  .seg-group {
    display: inline-flex;
    padding: 2px;
    background: var(--seg-track);
    border-radius: var(--radius-md);
  }

  .seg {
    min-height: calc(var(--control-md) - 6px);
    padding: 0 var(--space-3);
    font-weight: var(--weight-medium);
    color: var(--muted);
    cursor: pointer;
    border-radius: calc(var(--radius-md) - 2px);
  }

  .seg:hover {
    color: var(--ink);
  }

  .seg[aria-pressed='true'] {
    color: var(--ink);
    background: var(--seg-selected);
    box-shadow: var(--seg-selected-ring);
  }

  .seg:focus-visible {
    outline: var(--ring);
    outline-offset: 1px;
  }
</style>
