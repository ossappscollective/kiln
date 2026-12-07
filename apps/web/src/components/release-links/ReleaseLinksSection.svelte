<!--
  ReleaseLinksSection: the "Release links" table of the app settings: for each store version, which git tag, build and commit are the same release,
  where the link came from (a naming rule you confirmed, or a person) and how sure the rule was. Naming rules PROPOSE a link; a proposal is marked
  and counts for nothing until a person confirms it (Confirm), fixes it (Fix: a tag of the repository and a build number) or removes it. A release no
  rule fits is shown as unmatched with the reason: Kiln never guesses. The tags come from the local clone, GitHub only when there is none. With no
  repository connected the section says so and offers the way to connect one. Reading needs `apps.read`; changing a link needs `apps.write`.
  Props: api, workspaceId, role, members (the records in scope).
-->
<script lang="ts">
  import { can, type Role } from '@kiln/core';
  import { untrack } from 'svelte';
  import { type Api, ApiError } from '../../lib/api.ts';
  import { links } from '../../lib/app-settings.ts';
  import { t } from '../../lib/i18n/t.ts';
  import { platformLabel } from '../../lib/portfolio.ts';
  import {
    confirmableVersions,
    type ReleaseLinkRow,
    type ReleaseLinksApi,
    repositoryNotice,
    rowView,
    tallyText,
  } from '../../lib/release-links/release-links.ts';
  import { toast } from '../../lib/toast.svelte.ts';
  import type { AppSummary } from '../../lib/types.ts';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Modal from '../ui/Modal.svelte';
  import PlatformBadge from '../ui/PlatformBadge.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import TextField from '../ui/TextField.svelte';
  import SettingsCard from '../app/settings/SettingsCard.svelte';

  let { api, workspaceId, role, members }: { api: Api; workspaceId: string; role: Role; members: AppSummary[] } = $props();

  const canWrite = $derived(can(role, 'apps.write'));
  const uid = $props.id();

  let views = $state<Record<string, ReleaseLinksApi | undefined>>({});
  let problems = $state<Record<string, string | undefined>>({});
  let busy = $state(false);
  let generation = 0;

  const key = $derived(`${workspaceId}/${members.map((m) => m.id).join(',')}`);

  async function load(list: AppSummary[], keep = false) {
    const mine = ++generation;
    if (!keep) {
      views = {};
      problems = {};
    }
    await Promise.all(
      list.map(async (app) => {
        try {
          const view = await api.releaseLinks(workspaceId, app.id);
          if (mine !== generation) return;
          views = { ...views, [app.id]: view };
          problems = { ...problems, [app.id]: undefined };
        } catch (e) {
          if (mine !== generation) return;
          problems = { ...problems, [app.id]: e instanceof ApiError ? e.message : t('release-links:loadFailed') };
        }
      }),
    );
  }

  $effect(() => {
    void key;
    untrack(() => void load(members));
  });

  const reload = () => load(members, true);

  const rowsOf = (appId: string): ReleaseLinkRow[] => views[appId]?.releases ?? [];

  async function run(action: () => Promise<unknown>, done: string) {
    if (busy) return;
    busy = true;
    try {
      await action();
      toast.success(done);
      await reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('release-links:loadFailed'));
    } finally {
      busy = false;
    }
  }

  const confirm = (app: AppSummary, version: string) => run(() => api.confirmReleaseLink(workspaceId, app.id, version), t('release-links:toast.confirmed', { version }));

  async function confirmAll(app: AppSummary) {
    const versions = confirmableVersions(rowsOf(app.id));
    if (busy || versions.length === 0) return;
    busy = true;
    let done = 0;
    try {
      for (const version of versions) {
        await api.confirmReleaseLink(workspaceId, app.id, version);
        done += 1;
      }
      toast.success(t('release-links:toast.confirmedMany', { count: done }));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('release-links:loadFailed'));
    } finally {
      busy = false;
      await reload();
    }
  }

  const remove = (app: AppSummary, version: string) => run(() => api.deleteReleaseLink(workspaceId, app.id, version), t('release-links:toast.removed', { version }));

  // Fix: a tag of the repository and a build number, saved as the person's own link.
  let fixing = $state<{ app: AppSummary; row: ReleaseLinkRow } | null>(null);
  let fixOpen = $state(false);
  let fixTag = $state('');
  let fixBuild = $state('');
  let fixProblem = $state('');
  let fixSaving = $state(false);

  function startFix(app: AppSummary, row: ReleaseLinkRow) {
    fixing = { app, row };
    fixTag = row.link?.gitTag ?? row.proposal?.gitTag ?? '';
    fixBuild = row.link?.buildNumber ?? row.proposal?.buildNumber ?? row.build ?? '';
    fixProblem = '';
    fixOpen = true;
  }

  const fixValid = $derived(fixTag.trim() !== '' || fixBuild.trim() !== '');

  async function saveFix() {
    if (!fixing || !fixValid || fixSaving) return;
    const { app, row } = fixing;
    fixSaving = true;
    fixProblem = '';
    try {
      await api.setReleaseLink(workspaceId, app.id, row.version, {
        gitTag: fixTag.trim() === '' ? null : fixTag.trim(),
        buildNumber: fixBuild.trim() === '' ? null : fixBuild.trim(),
      });
      fixOpen = false;
      toast.success(t('release-links:toast.saved', { version: row.version }));
      await reload();
    } catch (e) {
      fixProblem = e instanceof ApiError ? e.message : t('release-links:loadFailed');
    } finally {
      fixSaving = false;
    }
  }

  const tagNames = $derived(fixing ? (views[fixing.app.id]?.tags?.names ?? []) : []);
</script>

<SettingsCard title={t('release-links:section.title')} icon="git-commit" description={t('release-links:section.description')}>
  {#each members as app (app.id)}
    {@const view = views[app.id]}
    {@const problem = problems[app.id]}
    <section class="record" aria-label={t('release-links:table.caption', { platform: platformLabel(app.platform) })} data-testid="release-links-{app.platform}">
      {#if members.length > 1}<p class="who"><PlatformBadge platform={app.platform} tinted /></p>{/if}
      {#if problem}
        <Alert tone="error">{problem}</Alert>
      {:else if !view}
        <div role="status" aria-label={t('release-links:commits.loading')} class="stack"><Skeleton width="50%" height="16px" /><Skeleton width="100%" height="96px" /></div>
      {:else}
        {@const notice = repositoryNotice(view)}
        {#if notice.kind === 'not_connected'}
          <EmptyState icon="git-commit" title={t('release-links:repo.notConnected.title')} description={t('release-links:repo.notConnected.body')}>
            {#snippet actions()}
              <Button variant="secondary" href={links.repositories}>{t('release-links:repo.notConnected.open')}</Button>
            {/snippet}
          </EmptyState>
        {:else if notice.kind === 'unreadable'}
          <Alert tone="warn">{t('release-links:repo.unreadable', { code: notice.code })}</Alert>
        {:else}
          <p class="muted small">{notice.sourceText} {notice.tagsText}</p>
          {#if notice.cut}<p class="muted small">{notice.cut}</p>{/if}
        {/if}

        {#if view.releases.length === 0}
          <EmptyState icon="box" title={t('release-links:empty.title')} description={t('release-links:empty.body')} />
        {:else}
          <div class="bar">
            <p class="muted small tally">{tallyText(view.releases)}</p>
            {#if canWrite && confirmableVersions(view.releases).length > 0}
              <Button size="sm" variant="secondary" loading={busy} onclick={() => confirmAll(app)}>{t('release-links:action.confirmAll', { count: confirmableVersions(view.releases).length })}</Button>
            {/if}
          </div>
          <div class="table-scroll">
            <table class="compact">
              <caption class="visually-hidden">{t('release-links:table.caption', { platform: platformLabel(app.platform) })}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('release-links:col.version')}</th>
                  <th scope="col">{t('release-links:col.build')}</th>
                  <th scope="col">{t('release-links:col.tag')}</th>
                  <th scope="col">{t('release-links:col.date')}</th>
                  <th scope="col">{t('release-links:col.sourceConfidence')}</th>
                  {#if canWrite}<th scope="col"><span class="visually-hidden">{t('release-links:col.actions')}</span></th>{/if}
                </tr>
              </thead>
              <tbody>
                {#each view.releases as row (row.version)}
                  {@const v = rowView(row)}
                  <tr class="row-{v.state}">
                    <th scope="row">
                      <span class="ver">{v.version}</span>
                      <Badge tone={v.tone === 'ok' ? 'ok' : v.tone === 'info' ? 'info' : v.tone === 'warn' ? 'warn' : 'neutral'}>{v.stateText}</Badge>
                    </th>
                    <td class="tabular">{v.build}</td>
                    <td>
                      {#if v.tag}<code>{v.tag}</code>{#if v.tagTitle}<br /><span class="muted small">{v.tagTitle}</span>{/if}{:else}<span class="muted">—</span>{/if}
                      {#each v.flags as flag (flag)}<p class="flag small">{flag}</p>{/each}
                      {#if v.reason}<p class="muted small">{v.reason}</p>{/if}
                    </td>
                    <td class="when">
                      {#if v.date}<span class="day">{v.date}</span><br /><span class="muted small">{v.dateSource}</span>{:else}<span class="muted">—</span>{/if}
                    </td>
                    <td class="small">{v.source}<br /><span class="muted">{t('release-links:confidence.line', { level: v.confidence })}</span></td>
                    {#if canWrite}
                      <td><div class="actions">
                        {#if v.confirmable}<Button size="sm" variant="primary" disabled={busy} onclick={() => confirm(app, row.version)}>{t('release-links:action.confirm')}</Button>{/if}
                        <Button size="sm" variant="ghost" disabled={busy} onclick={() => startFix(app, row)}>{v.removable || v.confirmable ? t('release-links:action.fix') : t('release-links:action.link')}</Button>
                        {#if v.removable}<Button size="sm" variant="ghost" disabled={busy} onclick={() => remove(app, row.version)}>{t('release-links:action.remove')}</Button>{/if}
                      </div></td>
                    {/if}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#if view.truncated}<p class="muted small">{t('release-links:truncated')}</p>{/if}
        {/if}
      {/if}
    </section>
  {/each}
</SettingsCard>

{#if canWrite}
  <Modal bind:open={fixOpen} size="md" title={t('release-links:dialog.title', { version: fixing?.row.version ?? '' })} dismissible={!fixSaving}>
    <form
      id="{uid}-fix"
      class="stack"
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void saveFix();
      }}
    >
      {#if fixProblem}<Alert tone="error">{fixProblem}</Alert>{/if}
      <TextField label={t('release-links:dialog.tag')} bind:value={fixTag} list="{uid}-tags" maxlength={120} autocomplete="off" hint={t('release-links:dialog.tagHelp')} />
      <datalist id="{uid}-tags">{#each tagNames as name (name)}<option value={name}></option>{/each}</datalist>
      <TextField label={t('release-links:dialog.build')} bind:value={fixBuild} maxlength={40} autocomplete="off" hint={t('release-links:dialog.buildHelp')} />
      <p class="muted small">{t('release-links:dialog.note')}</p>
    </form>
    {#snippet footer()}
      <Button variant="ghost" onclick={() => (fixOpen = false)} disabled={fixSaving}>{t('common:action.cancel')}</Button>
      <Button variant="primary" type="submit" form="{uid}-fix" loading={fixSaving} disabled={!fixValid}>{t('release-links:dialog.save')}</Button>
    {/snippet}
  </Modal>
{/if}

<style>
  .record {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  .who,
  .small {
    margin: 0;
  }

  .small {
    font-size: 0.8125rem;
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
    align-items: center;
    justify-content: space-between;
  }

  .tally {
    margin: 0;
  }

  .flag {
    margin: var(--space-1) 0 0;
    color: var(--warn-ink, var(--muted));
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    align-items: stretch;
    white-space: nowrap;
  }

  /* The version and its state badge stack, so the narrow card keeps every column on screen. */
  th[scope='row'] {
    white-space: nowrap;
  }

  th[scope='row'] .ver {
    display: block;
    margin-bottom: var(--space-1);
  }

  .when {
    min-width: 7.5rem;
  }

  .day {
    white-space: nowrap;
  }

  td,
  th {
    vertical-align: top;
  }

  table {
    width: 100%;
  }
</style>
