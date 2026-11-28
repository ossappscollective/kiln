<!--
  ErrorTrackerSection: the "Error tracker" card of the app Settings (docs/adr/0075-error-tracker.md): which project of the workspace's tracker (Sentry, GlitchTip or
  Bugsink) each record of the app reads, so crashes become a vital on the Lifecycle page and the base of the suspect finder. One workspace credential (an address and a
  read token, like an MCP configuration); each record picks an organisation, a project and an optional environment from what the token can see. Connecting changes nothing
  in the tracker. Everyone with `apps.read` sees the status; changing it needs `apps.write`.
  Props: api, workspaceId, role, members (the records in scope), now.
-->
<script lang="ts">
  import { type Role, can } from '@kiln/core';
  import { untrack } from 'svelte';
  import type { Api } from '../../lib/api.ts';
  import { type TrackerStatusApi, trackerCredentials } from '../../lib/error-tracker/error-tracker.ts';
  import { t } from '../../lib/i18n/t.ts';
  import type { AppSummary, CredentialSummary } from '../../lib/types.ts';
  import SettingsCard from '../app/settings/SettingsCard.svelte';
  import PlatformBadge from '../ui/PlatformBadge.svelte';
  import ErrorTrackerField from './ErrorTrackerField.svelte';

  let { api, workspaceId, role, members, now }: { api: Api; workspaceId: string; role: Role; members: AppSummary[]; now: number } = $props();

  let statuses = $state<Record<string, TrackerStatusApi | undefined>>({});
  let credentials = $state<CredentialSummary[] | null>(null);
  let loaded = $state(false);

  const key = $derived(`${workspaceId}/${members.map((m) => m.id).join(',')}`);

  $effect(() => {
    const space = workspaceId;
    const apps = members.map((m) => m.id);
    void key;
    untrack(() => {
      statuses = {};
      credentials = null;
      loaded = false;
    });
    let current = true;
    const reads: Promise<unknown>[] = apps.map((id) =>
      api
        .errorTracker(space, id)
        .then((r) => {
          if (current) statuses = { ...statuses, [id]: r };
        })
        .catch(() => {}),
    );
    if (can(role, 'credentials.read')) {
      reads.push(
        api
          .credentials(space)
          .then((r) => {
            if (current) credentials = r.credentials;
          })
          .catch(() => {}),
      );
    }
    void Promise.all(reads).then(() => {
      if (current) loaded = true;
    });
    return () => {
      current = false;
    };
  });

  const choices = $derived(trackerCredentials(credentials ?? undefined));
</script>

<SettingsCard title={t('error-tracker:card.title')} icon="alert" description={t('error-tracker:card.description')}>
  {#if loaded}
    {#each members as app (app.id)}
      <section class="stack tight" aria-label={t('error-tracker:card.platformLabel', { platform: app.platform })}>
        {#if members.length > 1}<PlatformBadge platform={app.platform} />{/if}
        <ErrorTrackerField
          {api}
          {workspaceId}
          {role}
          {app}
          status={statuses[app.id] ?? null}
          credentials={credentials === null ? null : choices}
          {now}
          onchanged={(next) => (statuses = { ...statuses, [app.id]: next })}
        />
      </section>
    {/each}
  {/if}
</SettingsCard>
