<!--
  LifecycleTable: the data of the chart as a table (the accessible twin of the drawing): one row per day, newest first, the exact value of every
  shown vital in its unit, "No number" where the store gave none (never 0). Props: data (lib/lifecycle/lifecycle.ts tableData), caption.
-->
<script lang="ts">
  import { formatDay } from '../../lib/analytics/analytics.ts';
  import { t } from '../../lib/i18n/t.ts';
  import type { TableData } from '../../lib/lifecycle/lifecycle.ts';

  let { data, caption }: { data: TableData; caption: string } = $props();
</script>

<!-- A scrollable region must be reachable by keyboard: it can be wider and taller than its box. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="scroll" tabindex="0" role="region" aria-label={caption}>
  <table>
    <caption class="visually-hidden">{caption}</caption>
    <thead>
      <tr>
        <th scope="col"><span class="visually-hidden">{t('lifecycle:table.day')}</span></th>
        {#each data.headers as h (h)}<th scope="col" class="num">{h}</th>{/each}
      </tr>
    </thead>
    <tbody>
      {#each data.rows as row (row.day)}
        <tr>
          <th scope="row">{formatDay(row.day, true)}</th>
          {#each row.cells as cell, i (i)}<td class="num tabular">{cell}</td>{/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .scroll {
    max-height: 22rem;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-sm);
  }

  th,
  td {
    padding: var(--space-1) var(--space-3);
    text-align: left;
    white-space: nowrap;
    border-bottom: 1px solid var(--line);
  }

  thead th {
    position: sticky;
    top: 0;
    font-weight: var(--weight-semibold);
    color: var(--muted);
    background: var(--surface-sunken);
  }

  tbody th {
    font-weight: var(--weight-regular);
    color: var(--muted);
  }

  .num {
    text-align: right;
  }
</style>
