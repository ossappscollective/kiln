<!--
  DashboardWatches: the "Watching" strip of the app dashboard (docs/adr/0077-watches.md): the three watches that matter most for the app records in scope, each a link to the
  Lifecycle page with that change open. It reads the watches of the records (needs `analytics.read`) and draws NOTHING when there are none, when watches are off with none
  stored, or when a read fails (a quiet dashboard stays quiet). Props: api, workspaceId, role, members (the app records in scope), refreshKey? (changes after a sync).
-->
<script lang="ts">
  import { type Role, can } from '@kiln/core';
  import { untrack } from 'svelte';
  import type { Api } from '../../lib/api.ts';
  import type { AppSummary } from '../../lib/types.ts';
  import type { WatchApi, WatchListApi } from '../../lib/watches/watches.ts';
  import WatchStrip from './WatchStrip.svelte';

  let { api, workspaceId, role, members, refreshKey = 0 }: { api: Api; workspaceId: string; role: Role; members: AppSummary[]; refreshKey?: number | undefined } = $props();

  let list = $state<{ enabled: boolean; watches: WatchApi[] } | null>(null);
  let generation = 0;
  const key = $derived(`${workspaceId}/${members.map((m) => m.id).join(',')}/${refreshKey}`);

  $effect(() => {
    void key;
    if (!can(role, 'analytics.read')) return;
    untrack(() => {
      const mine = ++generation;
      void Promise.all(members.map((m) => api.watches(workspaceId, { appId: m.id, limit: 20 }).catch((): WatchListApi | null => null))).then((reads) => {
        if (mine !== generation) return;
        const ok = reads.filter((r): r is WatchListApi => r !== null);
        list = ok.length === 0 ? null : { enabled: ok.every((r) => r.enabled), watches: ok.flatMap((r) => r.watches) };
      });
    });
  });
</script>

{#if list}
  <WatchStrip watches={list.watches} enabled={list.enabled} limit={3} showPlatform={members.length > 1} lifecycleAppId={members[0]?.id ?? null} />
{/if}
