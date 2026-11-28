<!--
  ErrorTrackerField: the error tracker of ONE app record (docs/adr/0075-error-tracker.md). Not connected: pick the tracker credential, "Check it" (asks the tracker which backend
  it is and which projects the token sees, and says what will and will not be shown), pick the project (and an optional environment) and save. Connected: the project, the
  backend, what it gives, how the last sync went, "Sync now" (a job) and "Disconnect". Saving asks the tracker, with that credential, whether the project exists and the token
  can see it; nothing in the tracker is changed, here or by disconnecting. Everyone with `apps.read` sees the status; changing it needs `apps.write`, a sync needs `apps.sync`.
  Props: api, workspaceId, role, app, status (the saved status or null), credentials (the tracker credentials, or null when the person may not read them), now, onchanged.
-->
<script lang="ts">
  import { type Role, can } from '@kiln/core';
  import { untrack } from 'svelte';
  import { ApiError, type Api } from '../../lib/api.ts';
  import {
    backendName,
    checklist,
    connectionState,
    crashText,
    errorText,
    limitText,
    type ProjectOption,
    projectOfValue,
    projectOptions,
    type TrackerProbeApi,
    type TrackerStatusApi,
    willNotShow,
    willShow,
  } from '../../lib/error-tracker/error-tracker.ts';
  import { timeAgo } from '../../lib/format.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { CredentialSummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import '../readable-card.css';

  let {
    api,
    workspaceId,
    role,
    app,
    status,
    credentials,
    now,
    onchanged,
  }: {
    api: Api;
    workspaceId: string;
    role: Role;
    app: { id: string; platform: string };
    status: TrackerStatusApi | null;
    credentials: CredentialSummary[] | null;
    now: number;
    onchanged: (status: TrackerStatusApi) => void;
  } = $props();

  const uid = $props.id();
  const canWrite = $derived(can(role, 'apps.write'));
  const canSync = $derived(can(role, 'apps.sync'));
  const link = $derived(status?.link ?? null);
  const choices = $derived(credentials ?? []);
  const connection = $derived(connectionState(link));

  let credentialId = $state('');
  let probe = $state<TrackerProbeApi | null>(null);
  let options = $state<ProjectOption[]>([]);
  let projectValue = $state('');
  let environments = $state<string[]>([]);
  let environment = $state('');
  let problem = $state('');
  let checking = $state(false);
  let saving = $state(false);
  let removing = $state(false);
  let syncing = $state(false);
  let editing = $state(false);

  // The form starts again from the saved link whenever the record or its saved link changes.
  const startKey = $derived(`${app.id}|${link?.createdAt ?? '-'}|${link?.credentialId ?? '-'}|${link?.projectId ?? '-'}`);
  $effect(() => {
    void startKey;
    untrack(() => {
      credentialId = link?.credentialId ?? '';
      probe = null;
      options = [];
      projectValue = '';
      environments = [];
      environment = link?.environment ?? '';
      problem = '';
      editing = false;
    });
  });
  // Exactly one tracker credential: choose it for the person.
  $effect(() => {
    if (credentialId === '' && choices.length === 1 && choices[0]) credentialId = choices[0].id;
  });

  const rows = $derived(probe ? checklist(probe.capabilities) : link ? checklist(link.capabilities) : []);
  const crashKind = $derived(probe ? probe.crashKind : (link?.crashKind ?? 'none'));
  const project = $derived(projectOfValue(options, projectValue));
  const canSave = $derived(canWrite && probe !== null && project !== null && !saving);

  async function check() {
    if (!canWrite || checking || credentialId === '') return;
    checking = true;
    problem = '';
    probe = null;
    options = [];
    projectValue = '';
    environments = [];
    environment = '';
    try {
      const out = await api.probeErrorTracker(workspaceId, credentialId);
      probe = out.probe;
      options = projectOptions(out.probe.projects);
      const only = options.length === 1 ? options[0] : undefined;
      if (only) {
        projectValue = only.value;
        void loadEnvironments();
      }
    } catch (e) {
      problem = problemText(e);
    } finally {
      checking = false;
    }
  }

  async function loadEnvironments() {
    const p = projectOfValue(options, projectValue);
    environment = '';
    environments = [];
    if (!p || credentialId === '') return;
    try {
      const out = await api.errorTrackerEnvironments(workspaceId, {
        credentialId,
        organization: p.organization,
        projectId: p.id,
        projectSlug: p.slug,
      });
      environments = out.environments;
    } catch {
      // The environment is optional: a tracker that lists none is not a problem.
    }
  }

  async function save() {
    if (!canSave || !project) return;
    saving = true;
    problem = '';
    try {
      await api.setErrorTracker(workspaceId, app.id, {
        credentialId,
        organization: project.organization,
        projectId: project.id,
        environment: environment === '' ? null : environment,
      });
      onchanged(await api.errorTracker(workspaceId, app.id));
      toast.success(t('error-tracker:field.connected'));
    } catch (e) {
      problem = problemText(e);
    } finally {
      saving = false;
    }
  }

  async function remove() {
    if (!canWrite || removing) return;
    removing = true;
    problem = '';
    try {
      await api.removeErrorTracker(workspaceId, app.id);
      onchanged(await api.errorTracker(workspaceId, app.id));
      toast.success(t('error-tracker:field.disconnected'));
    } catch (e) {
      problem = problemText(e);
    } finally {
      removing = false;
    }
  }

  async function syncNow() {
    if (!canSync || syncing) return;
    syncing = true;
    problem = '';
    try {
      await api.syncErrorTracker(workspaceId, app.id);
      toast.success(t('error-tracker:field.syncQueued'));
    } catch (e) {
      problem = problemText(e);
    } finally {
      syncing = false;
    }
  }

  /** The server sends a code and a sentence: the code is the tracker's (`tracker_auth`...), the screens write the words. */
  function problemText(e: unknown): string {
    if (e instanceof ApiError && typeof e.code === 'string' && e.code !== '') {
      const own = errorText(e.code);
      return own;
    }
    return e instanceof ApiError && e.message ? e.message : t('error-tracker:error.other');
  }
</script>

<div class="stack readable-card" data-testid="error-tracker-field">
  {#if link}
    <dl class="facts">
      <div>
        <dt>{t('error-tracker:field.tracker')}</dt>
        <dd>{backendName(link.backend)}{#if link.trackerVersion} <span class="muted">{link.trackerVersion}</span>{/if}</dd>
      </div>
      <div>
        <dt>{t('error-tracker:field.project')}</dt>
        <!-- The project name is the tracker's text: shown as plain text. -->
        <dd>{link.organization ? `${link.organization} / ` : ''}{link.projectName}{#if link.environment} <span class="muted">({link.environment})</span>{/if}</dd>
      </div>
      <div>
        <dt>{t('error-tracker:field.credential')}</dt>
        <dd>{link.credentialLabel ?? t('error-tracker:field.credentialDeleted')}</dd>
      </div>
    </dl>
    <p class="row">
      {#if connection === 'ok'}
        <Badge tone="ok" icon="check">{t('error-tracker:state.ok')}</Badge>
        <span class="muted">{t('error-tracker:state.okSince', { when: timeAgo(link.sync.lastSuccessAt ?? now, now) })}</span>
      {:else if connection === 'syncing'}
        <Badge tone="info" icon="refresh">{t('error-tracker:state.syncing')}</Badge>
        <span class="muted">{t('error-tracker:state.syncingHint')}</span>
      {:else if connection === 'credential_missing'}
        <Badge tone="warn" icon="alert">{t('error-tracker:state.credentialMissing')}</Badge>
      {:else}
        <Badge tone="bad" icon="alert">{t('error-tracker:state.error')}</Badge>
        <span class="muted">{errorText(link.sync.lastError ?? '')}</span>
      {/if}
    </p>
    <p class="muted">{crashText(link.crashKind)}</p>
    {#if status?.stored}
      <p class="muted">
        {t('error-tracker:field.stored', {
          issues: status.stored.issues,
          releases: status.stored.releases,
          linked: status.stored.linkedReleases,
        })}
      </p>
    {/if}
    <p class="muted">{t('error-tracker:field.lag')}</p>
    {@render checks(rows)}
  {:else}
    <p class="muted">{t('error-tracker:field.notConnected')}</p>
  {/if}

  {#if canWrite && (link === null || editing)}
    {#if credentials !== null && choices.length === 0}
      <Alert tone="info">{t('error-tracker:field.noCredential')} <a href="#/credentials">{t('error-tracker:field.openCredentials')}</a></Alert>
    {:else if credentials === null}
      <p class="muted">{t('error-tracker:field.cannotReadCredentials')}</p>
    {:else}
      <div class="field">
        <label for="{uid}-credential">{t('error-tracker:field.trackerCredential')}</label>
        <select id="{uid}-credential" bind:value={credentialId} disabled={checking || saving} onchange={() => (probe = null)}>
          <option value="">{t('error-tracker:field.chooseCredential')}</option>
          {#each choices as c (c.id)}
            <option value={c.id}>{c.label}</option>
          {/each}
        </select>
        <p class="hint">{t('error-tracker:field.credentialHint')}</p>
      </div>
      <div class="row">
        <Button variant="secondary" icon="search" loading={checking} disabled={credentialId === '' || checking || saving} onclick={() => void check()}>{t('error-tracker:field.check')}</Button>
      </div>
      {#if probe}
        <Alert tone="ok" title={t('error-tracker:probe.title', { backend: backendName(probe.backend) })}>
          {probe.version ? t('error-tracker:probe.version', { version: probe.version }) : ''}
          {t('error-tracker:probe.projects', { count: probe.projects.length })}
        </Alert>
        <p>{crashText(crashKind)}</p>
        {@render checks(rows)}
        {#if options.length > 0}
          <div class="field">
            <label for="{uid}-project">{t('error-tracker:field.pickProject')}</label>
            <select id="{uid}-project" bind:value={projectValue} disabled={saving} onchange={() => void loadEnvironments()}>
              <option value="">{t('error-tracker:field.chooseProject')}</option>
              {#each options as o (o.value)}
                <option value={o.value}>{o.label}</option>
              {/each}
            </select>
            {#if probe.truncated}<p class="hint">{t('error-tracker:field.projectsTruncated')}</p>{/if}
          </div>
          {#if environments.length > 0}
            <div class="field">
              <label for="{uid}-environment">{t('error-tracker:field.environment')}</label>
              <select id="{uid}-environment" bind:value={environment} disabled={saving}>
                <option value="">{t('error-tracker:field.allEnvironments')}</option>
                {#each environments as env (env)}<option value={env}>{env}</option>{/each}
              </select>
              <p class="hint">{t('error-tracker:field.environmentHint')}</p>
            </div>
          {/if}
        {:else}
          <Alert tone="warn">{t('error-tracker:field.noProjects')}</Alert>
        {/if}
      {/if}
      {#if problem}<Alert tone="error">{problem}</Alert>{/if}
      <div class="row">
        <Button variant="primary" loading={saving} disabled={!canSave} onclick={() => void save()}>{link ? t('error-tracker:field.saveChanges') : t('error-tracker:field.connect')}</Button>
        {#if editing}<Button size="sm" variant="ghost" onclick={() => (editing = false)}>{t('error-tracker:field.cancel')}</Button>{/if}
      </div>
    {/if}
  {:else if canWrite && link}
    {#if problem}<Alert tone="error">{problem}</Alert>{/if}
    <div class="row">
      {#if canSync}<Button size="sm" variant="secondary" icon="refresh" loading={syncing} disabled={syncing} onclick={() => void syncNow()}>{t('error-tracker:field.syncNow')}</Button>{/if}
      <Button size="sm" variant="ghost" icon="edit" onclick={() => (editing = true)}>{t('error-tracker:field.change')}</Button>
      <Button size="sm" variant="ghost" icon="trash" loading={removing} disabled={removing} onclick={() => void remove()}>{t('error-tracker:field.disconnect')}</Button>
    </div>
  {:else if link === null}
    <p class="muted">{t('error-tracker:field.askAdmin')}</p>
  {:else if canSync}
    <div class="row"><Button size="sm" variant="secondary" icon="refresh" loading={syncing} disabled={syncing} onclick={() => void syncNow()}>{t('error-tracker:field.syncNow')}</Button></div>
  {/if}
</div>

{#snippet checks(list: ReturnType<typeof checklist>)}
  {#if list.length > 0}
    <div class="checks" data-testid="error-tracker-checklist">
      <div>
        <p class="eyebrow">{t('error-tracker:checks.will')}</p>
        <ul>
          {#each willShow(list) as r (r.capability)}
            <li><span class="visually-hidden">{t('error-tracker:checks.yes')}: </span>{r.text}{#if limitText(r)} <span class="muted">· {limitText(r)}</span>{/if}</li>
          {/each}
        </ul>
      </div>
      {#if willNotShow(list).length > 0}
        <div>
          <p class="eyebrow">{t('error-tracker:checks.wont')}</p>
          <ul>
            {#each willNotShow(list) as r (r.capability)}
              <li class="no"><span class="visually-hidden">{t('error-tracker:checks.no')}: </span>{r.text}</li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .facts {
    display: grid;
    gap: var(--space-2);
    margin: 0;
  }

  .facts div {
    display: grid;
    grid-template-columns: minmax(7rem, 12rem) 1fr;
    gap: var(--space-3);
  }

  .facts dt {
    color: var(--muted);
  }

  .facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .checks {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: var(--space-4);
  }

  .eyebrow {
    margin: 0 0 var(--space-1);
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .checks ul {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .checks li::before {
    content: '✓ ';
    color: var(--ok, currentColor);
  }

  .checks li.no {
    color: var(--muted);
  }

  .checks li.no::before {
    content: '✕ ';
  }
</style>
