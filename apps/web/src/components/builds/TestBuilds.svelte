<!--
  TestBuilds: builds you can try on a device before publishing. The CI artifacts of the runs of one app (zips a workflow uploaded:
  IPA, APK, AAB, Mac builds) and the builds the last store sync saw (TestFlight, Google Play tracks), newest first, with the
  source, size, age and expiry, and what to do to install each one. Downloads go through this server and are off until an
  administrator switches them on; while off, no download button is drawn and the page says why. Nothing here changes GitHub or a store.
  A CI row shows the real build number (`1.26.2 (167)`, like a store row) once the server has read it from inside the file: the page asks
  for the rows that are shown, one after another (a few per page view), and says quietly when it is reading or found none.
  Props: api, workspaceId, role, app, refreshKey (changes when a sync finished, so this reloads).
  The address may carry `?build=<number>` (from the release stepper): that build is highlighted and the filters show it.
  Only the builds NEWER THAN THE LATEST RELEASE are listed (docs/adr/0080-stale-builds.md): "N builds older than the latest release are hidden,
  show them" opens the rest. The server keeps the window, the filters and the pages (a first page, then "Show more"), so the counts on this page
  ("N hidden by the filters") stay true; the Expo builds come from their own read and follow the same window and filters here.
-->
<script lang="ts">
  import { builtReason } from '../../lib/build-origin.ts';
  import { can, platformLabel, type Role } from '@kiln/core';
  import { untrack } from 'svelte';
  import { ApiError, type Api } from '../../lib/api.ts';
  import { releaseFactsStore } from '../../lib/app-state/release-facts-store.svelte.ts';
  import { address } from '../../lib/address.svelte.ts';
  import { parseViewPath } from '../../lib/app-scope.ts';
  import { t } from '../../lib/i18n/t.ts';
  import {
    type BuildFilters,
    type BuildRow,
    type BuildsList,
    type InternalSharingConfig,
    appendPage,
    buildHint,
    buildNote,
    buildsView,
    canOfferShare,
    defaultFilters,
    downloadBlocker,
    expiryText,
    humanSize,
    inspectSequentially,
    installGuide,
    kindLabel,
    nextInspections,
    heldRows,
    pageQueryOf,
    sharedNote,
    statusLine,
    testflightNote,
    testflightView,
    withInspected,
  } from '../../lib/builds.ts';
  import { type InstallBlock, installPlan } from '../../lib/eas/eas-install.ts';
  import { type EasStatusView } from '../../lib/eas/eas-status.ts';
  import { fullTime, timeAgo } from '../../lib/format.ts';
  import type { AppSummary } from '../../lib/types.ts';
  import UpdatedLine from '../app/UpdatedLine.svelte';
  import EasBuildExtras from '../eas/EasBuildExtras.svelte';
  import EasStatusNote from '../eas/EasStatusNote.svelte';
  import PlatformBadge from '../portfolio/PlatformBadge.svelte';
  import Alert from '../ui/Alert.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Section from '../ui/Section.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import Icon from '../ui/Icon.svelte';
  import InfoTip from '../ui/InfoTip.svelte';
  import PageLead from '../ui/PageLead.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import DownloadDialog from './DownloadDialog.svelte';
  import EasInstallDialog from './EasInstallDialog.svelte';
  import InstallGuide from './InstallGuide.svelte';
  import InternalShareDialog from './InternalShareDialog.svelte';
  import PhoneLinkDialog from './PhoneLinkDialog.svelte';
  import TestFlightLinks from './TestFlightLinks.svelte';
  import { useNow } from '../../lib/app-state/clock.svelte.ts';
  import { createPoller } from '../../lib/poll.ts';
  import { reportShown } from '../../lib/app-state/dev-assert.ts';

  let { api, workspaceId, role, app, refreshKey }: { api: Api; workspaceId: string; role: Role; app: AppSummary; refreshKey: number } = $props();

  const mayRead = $derived(can(role, 'builds.read'));

  let data = $state<BuildsList | null>(null);
  let loading = $state(true);
  let loadProblem = $state('');
  let filters = $state<BuildFilters>({ ...defaultFilters });
  // "Show them": the builds older than the latest release too. Off by default.
  let showOlder = $state(false);
  let loadingMore = $state(false);
  const clock = useNow({ everyMs: 30_000 });
  const now = $derived(clock.value);
  let downloadRow = $state<BuildRow | null>(null);
  let phoneRow = $state<BuildRow | null>(null);
  let shareRow = $state<BuildRow | null>(null);
  let easInstallRow = $state<BuildRow | null>(null);
  // Google Play internal app sharing: the button exists only when the server switch is on and this role may share. A failed read hides it.
  let sharing = $state<InternalSharingConfig | null>(null);

  // EAS builds and submissions of the Expo project this app is linked to (docs/adr/0036-eas-build-submit-status.md): the stored status loads
  // with the list (the server does not call Expo for it); "Read again" asks Expo again for people who may sync. Null when the app has no link.
  let eas = $state<EasStatusView | null>(null);

  const blockedText = (block: InstallBlock): string =>
    block === 'running'
      ? t('builds:install.blocked.running')
      : block === 'failed'
        ? t('builds:install.blocked.failed')
        : block === 'expired'
          ? t('builds:install.blocked.expired')
          : block === 'store'
            ? t('builds:install.blocked.store')
            : t('builds:install.blocked.noLink');

  const focus = $derived(parseViewPath(address.hash).query.get('build'));
  let generation = 0;

  // Reading the build number of the CI rows that are shown, one at a time. `tried` holds the artifacts asked about in this page view of
  // this app (a reload of the list does not reset it); the server keeps every answer, so a later visit asks for fewer.
  let inspecting = $state<string | null>(null);
  let tried = new Set<string>();
  let triedFor = '';
  let looping = false;
  let alive = true;

  $effect(() => {
    alive = true;
    return () => {
      alive = false;
    };
  });

  async function inspectShown() {
    if (looping) return;
    looping = true;
    try {
      // The shared one-at-a-time reader (lib/builds.ts): a switch that is off, a missing right or the download limit end the reading for
      // now; any other failure skips that file.
      await inspectSequentially({
        alive: () => alive && data !== null,
        next: () => {
          if (!data) return undefined;
          if (triedFor !== data.app.id) {
            triedFor = data.app.id;
            tried = new Set();
          }
          const [next] = nextInspections(shown, data, tried);
          if (next) tried.add(next.id);
          return next;
        },
        onStart: (a) => {
          inspecting = a.id;
        },
        inspect: async (a) => {
          const owner = data?.app.id ?? '';
          const done = await api.inspectBuildArtifact(workspaceId, owner, a.id);
          return done.artifact;
        },
        onDone: (item) => {
          if (data) data = withInspected(data, item);
        },
      });
    } finally {
      inspecting = null;
      looping = false;
    }
  }
  let easGeneration = 0;

  async function loadEas() {
    const mine = ++easGeneration;
    try {
      const read = await api.easStatus(workspaceId, app.id);
      if (mine === easGeneration) eas = read.status.project ? read.status : null;
    } catch {
      // The EAS part is optional: a failure leaves the other sources as they are.
      if (mine === easGeneration) eas = null;
    }
  }



  async function load(force = false) {
    const mine = ++generation;
    loading = true;
    loadProblem = '';
    void loadEas();
    try {
      const read = await releaseFactsStore.readBuildsPage(api, workspaceId, app.id, pageQueryOf(filters, { showOlder, offset: 0, focus: focus !== null }), { force });
      if (mine !== generation) return;
      data = read;
      clock.touch();
    } catch (e) {
      if (mine !== generation) return;
      data = null;
      loadProblem = e instanceof ApiError ? e.message : t('builds:tests.loadFailed');
    } finally {
      if (mine === generation) loading = false;
    }
  }

  // The window, the source and the hide filters run on the server: a change reads the first page again.
  $effect(() => {
    void app.id;
    void workspaceId;
    void refreshKey;
    void filters.source;
    void filters.hideExpired;
    void filters.hideOther;
    void showOlder;
    void focus;
    if (mayRead) untrack(() => void load());
  });

  /** The next page of the server's list, added to the rows held. */
  async function loadMore() {
    if (!data || loadingMore) return;
    const mine = generation;
    loadingMore = true;
    try {
      const next = await releaseFactsStore.readBuildsPage(api, workspaceId, app.id, pageQueryOf(filters, { showOlder, offset: heldRows(data), focus: focus !== null }), { force: true });
      if (mine === generation && data) data = appendPage(data, next);
    } catch (e) {
      if (mine === generation) loadProblem = e instanceof ApiError ? e.message : t('builds:tests.loadFailed');
    } finally {
      loadingMore = false;
    }
  }

  $effect(() => {
    const id = workspaceId;
    sharing = null;
    if (!mayRead || !can(role, 'builds.share')) return;
    let current = true;
    api.internalSharingConfig(id).then(
      (config) => {
        if (current) sharing = config;
      },
      () => {},
    );
    return () => {
      current = false;
    };
  });

  // While an EAS build or submission is running the stored status is read again every minute (the server reads Expo every few minutes).
  $effect(() => {
    if (!eas?.active) return;
    const poller = createPoller({
      intervalMs: 60_000,
      tick: async () => {
        await loadEas();
        clock.touch();
        return true;
      },
    });
    poller.start();
    return () => poller.stop();
  });

  const view = $derived(data ? buildsView(data, eas?.builds ?? [], filters, { showOlder, focus: focus !== null, now }) : null);
  const rows = $derived(view?.rows ?? []);
  // The newest store build this page lists, told to the dev monitor (the model's candidate and the release step must name the same one).
  $effect(() => {
    if (!data) return;
    let newest: (typeof data.store)[number] | null = null;
    for (const b of data.store) if (b.uploadedAt !== null && (newest === null || b.uploadedAt > (newest.uploadedAt ?? 0))) newest = b;
    if (newest === null) return;
    reportShown(`newestBuild:${app.id}`, `${newest.version}#${newest.buildNumber}`, 'buildsPanel');
    reportShown(`buildDate:${app.id}`, String(newest.uploadedAt), 'buildsPanel');
  });
  // A build named in the address is always shown, whatever the window and the filters hide (the view says so).
  const shown = $derived(view?.shown ?? []);
  // When the list or what is shown changes, read the next numbers (the loop runs on its own and ends when nothing is left to ask).
  $effect(() => {
    void shown;
    if (data) untrack(() => void inspectShown());
  });
  const status = $derived(data ? statusLine(data) : null);
  const flightNote = $derived(data ? testflightNote(data) : null);
  let statusOpen = $state(false);
  // The install steps of one row, opened by its Install button.
  let installKey = $state<string | null>(null);
  const isFocus = (row: BuildRow) => focus !== null && row.store?.buildNumber === focus;
  const platforms = $derived(Array.from(new Set(rows.map((r) => r.platform).filter((p): p is NonNullable<typeof p> => p !== null))));
</script>

<div class="stack">
  <PageLead
    testid="test-builds-lead"
    headline={view && view.windowTotal > 0 ? t('builds:tests.headline', { count: view.windowTotal }) : t('builds:tests.headlineNone')}
    hint={eas ? t('builds:tests.hintEas') : t('builds:tests.hint')}
  >
    {#snippet aside()}
      <InfoTip label={t('builds:tests.about')} buttonText={t('builds:tests.about')} width="26rem">
        <p>{t('builds:tests.aboutCi')}</p>
        <p>{t('builds:tests.aboutType')}</p>
      </InfoTip>
    {/snippet}
    {#snippet actions()}
      <UpdatedLine {api} {workspaceId} {role} apps={[app]} kinds={['eas']} {refreshKey} />
    {/snippet}
  </PageLead>

  {#if !mayRead}
    <Alert tone="info" title={t('builds:tests.needMemberTitle')}>{t('builds:tests.needMember')}</Alert>
  {:else if loading && !data}
    <div role="status" aria-label={t('builds:tests.reading')} class="stack">
      <Skeleton width="100%" height="2.5rem" /><Skeleton width="100%" height="2.5rem" /><Skeleton width="100%" height="2.5rem" />
    </div>
  {:else if loadProblem}
    <Alert tone="error" title={t('builds:tests.loadFailedTitle')}>
      {loadProblem}
      <div class="retry"><Button size="sm" icon="refresh" onclick={() => void load(true)}>{t('common:action.tryAgain')}</Button></div>
    </Alert>
  {:else if data}
    {#if status}
      <div class="status {status.tone}" role={status.tone === 'error' ? 'alert' : 'status'}>
        <span class="status-line">
          <Icon name={status.tone === 'info' ? 'info' : 'alert-triangle'} size={16} />
          <span class="status-text">{status.text}</span>
          <button type="button" class="link-button" aria-expanded={statusOpen} aria-controls="builds-status-details" onclick={() => (statusOpen = !statusOpen)}>
            {t('builds:tests.details')}
          </button>
        </span>
        {#if statusOpen}
          <div id="builds-status-details" class="status-details">
            {#each status.details as d (d.title)}
              <p><strong>{d.title}.</strong> {d.body}</p>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    {#if eas}<EasStatusNote status={eas} problem="" {now} />{/if}

    {#if view && (rows.length > 0 || view.older > 0 || view.hidden > 0 || showOlder)}
      <div class="filters" role="group" aria-label={t('builds:tests.filters')}>
        <label class="inline">
          <span class="muted text-sm">{t('builds:tests.platform')}</span>
          <select bind:value={filters.platform}>
            <option value="all">{t('builds:tests.all')}</option>
            {#each platforms as p (p)}<option value={p}>{platformLabel(p)}</option>{/each}
          </select>
        </label>
        <label class="inline">
          <span class="muted text-sm">{t('builds:tests.source')}</span>
          <select bind:value={filters.source}>
            <option value="all">{eas ? t('builds:tests.sourceAllEas') : t('builds:tests.sourceAll')}</option>
            <option value="ci">{t('builds:tests.sourceCi')}</option>
            {#if eas}<option value="eas">{t('builds:tests.sourceEas')}</option>{/if}
            <option value="store">{t('builds:tests.sourceStore')}</option>
          </select>
        </label>
        <label class="inline"><input type="checkbox" bind:checked={filters.hideExpired} /> <span>{t('builds:tests.hideExpired')}</span></label>
        <label class="inline"><input type="checkbox" bind:checked={filters.hideOther} /> <span>{t('builds:tests.hideOther')}</span></label>
        {#if view.hidden > 0}<span class="muted text-sm" aria-live="polite" data-testid="hidden-by-filters">{t('builds:tests.hiddenByFilters', { count: view.hidden })}</span>{/if}
      </div>
      {#if view.older > 0}
        <p class="older muted text-sm" role="status" data-testid="older-hidden">
          <span>{t('builds:tests.olderHidden', { count: view.older })}</span>
          <button type="button" class="link-button" onclick={() => (showOlder = true)}>{t('builds:tests.showOlder')}</button>
        </p>
      {:else if showOlder && focus === null}
        <p class="older muted text-sm">
          <button type="button" class="link-button" onclick={() => (showOlder = false)}>{t('builds:tests.hideOlder')}</button>
        </p>
      {/if}
    {/if}

    {#if shown.length === 0}
      {@const none = rows.length === 0 && (view?.hidden ?? 0) === 0}
      {@const onlyOlder = none && (view?.older ?? 0) > 0}
      <EmptyState
        icon="smartphone"
        title={onlyOlder ? t('builds:tests.noneNewer') : none ? t('builds:tests.emptyTitle') : t('builds:tests.noMatchTitle')}
        description={onlyOlder ? t('builds:tests.noneNewerBody') : none ? t('builds:tests.emptyBody') : t('builds:tests.noMatchBody')}
      />
    {:else}
      <Section title={t('builds:tests.sectionTitle')} key="test-builds" count={view?.total ?? shown.length} flush>
        {#if flightNote}
          <p class="flight-note muted text-sm" role="status" title={flightNote.text}>
            <Icon name={flightNote.tone === 'warn' ? 'alert-triangle' : 'info'} size={14} />
            <span>{flightNote.short}</span>
            {#if flightNote.retry}<button type="button" class="link-button" disabled={loading} onclick={() => void load(true)}>{t('common:action.retry')}</button>{/if}
            <InfoTip label={t('builds:tests.aboutFlight')} width="24rem" text={flightNote.text} />
          </p>
        {/if}
        <ul class="rows" aria-label={t('builds:tests.listLabel', { name: app.name })}>
          {#each shown as row (row.key)}
            {@const blocker = downloadBlocker(row, data)}
            {@const guide = installGuide(row)}
            <li class="row" class:focus={isFocus(row)} class:faded={row.expired}>
              <div class="main">
                <div class="head">
                  <span class="line">
                    {#if row.platform}<PlatformBadge platform={row.platform} />{/if}
                    <strong class="title">{row.title}</strong>
                    {#if row.buildLabel && row.artifact?.build}
                      <span class="build-number" data-testid="build-number" title={buildHint(row.artifact.build)}>{row.buildLabel}</span>
                    {/if}
                    <Badge tone="neutral">{kindLabel(row.kind)}</Badge>
                  </span>
                  <Badge tone={row.state.tone === 'neutral' ? 'neutral' : row.state.tone} dot>{row.state.label}</Badge>
                </div>
                <div class="meta muted text-sm">
                  <span class="src">
                    <Icon name={row.source === 'store' ? 'store' : 'pipeline'} size={13} />
                    {row.source === 'ci' ? t('builds:tests.srcCi') : row.source === 'eas' ? t('builds:tests.srcEas') : t('builds:tests.srcStore')}
                  </span>
                  {#if (row.source === 'ci' || row.source === 'eas') && row.runUrl}
                    <a href={row.runUrl} target="_blank" rel="noopener noreferrer">{row.detail || t('builds:guide.eas.openOnExpo')}<Icon name="external-link" size={12} /><span class="visually-hidden"> {t('common:link.opensInNewTab')}</span></a>
                  {:else if row.detail}<span>{row.detail}</span>{/if}
                  {#if row.sizeBytes !== null}<span>{humanSize(row.sizeBytes)}</span>{/if}
                  {#if row.at !== null}<time datetime={new Date(row.at).toISOString()} title={fullTime(row.at)}>{timeAgo(row.at, now)}</time>{:else}{@const why = row.store?.origin ? builtReason(row.store.origin) : null}<span title={why?.title}>{why?.text ?? t('builds:tests.ageUnknown')}</span>{/if}
                  {#if expiryText(row, now) !== ''}<span>{expiryText(row, now)}</span>{/if}
                  {#if row.artifact?.guessed && row.kind !== 'other'}<span>{t('builds:tests.typeGuessed')}</span>{/if}
                  {#if row.artifact}
                    {@const note = buildNote(row, inspecting === row.artifact.id)}
                    {#if note}<span class="build-note" data-testid="build-note" role="status">{note.text}</span>{/if}
                  {/if}
                  {#if row.artifact && sharedNote(row.artifact) !== ''}<span class="shared" data-testid="build-shared">{sharedNote(row.artifact)}</span>{/if}
                </div>
                {#if row.eas}<EasBuildExtras build={row.eas} />{/if}
                {#if row.source === 'store' && row.store}
                  {@const tf = testflightView(data, row.store)}
                  {#if tf.kind !== 'hidden'}<TestFlightLinks view={tf} />{/if}
                {/if}
              </div>
              <div class="buttons">
                {#if row.artifact && blocker === null}
                  <Button size="sm" icon="download" onclick={() => (downloadRow = row)}>{t('builds:tests.download')}</Button>
                  {#if guide.qr}<Button size="sm" icon="qr" onclick={() => (phoneRow = row)}>{t('builds:tests.phone')}</Button>{/if}
                {:else if row.artifact}
                  <InfoTip label={t('builds:tests.whyNoDownload')} icon="lock" text={blocker ?? ''} align="end" />
                {/if}
                {#if canOfferShare(row, sharing)}
                  <Button size="sm" icon="upload" onclick={() => (shareRow = row)}>{t('builds:share.title')}</Button>
                {/if}
                {#if guide.link}
                  <Button size="sm" icon="external-link" href={guide.link.href} target="_blank">{guide.link.label}</Button>
                {/if}
                {#if row.eas}
                  {@const plan = installPlan(row.eas, now)}
                  {#if plan.block === null}
                    <Button size="sm" icon="smartphone" aria-haspopup="dialog" onclick={() => (easInstallRow = row)}>{t('builds:tests.install')}</Button>
                  {:else}
                    <Button size="sm" icon="smartphone" disabled>{t('builds:tests.install')}</Button>
                    <InfoTip label={t('builds:install.whyBlocked')} icon="lock" text={blockedText(plan.block)} align="end" />
                  {/if}
                {:else}
                  <Button
                    size="sm"
                    icon="smartphone"
                    aria-expanded={installKey === row.key}
                    aria-controls="install-{row.key}"
                    onclick={() => (installKey = installKey === row.key ? null : row.key)}
                  >
                    {t('builds:tests.install')}
                  </Button>
                {/if}
              </div>
              {#if installKey === row.key && !row.eas}
                <div id="install-{row.key}" class="install"><InstallGuide {guide} /></div>
              {/if}
            </li>
          {/each}
        </ul>
        {#if view && view.more > 0}
          <div class="more">
            <Button size="sm" icon="chevron-down" loading={loadingMore} onclick={() => void loadMore()} data-testid="show-more">{t('builds:tests.showMore', { left: view.more })}</Button>
          </div>
        {/if}
      </Section>
      {#if data.truncated}<p class="muted text-sm">{t('builds:tests.truncated')}</p>{/if}
      {#if data.hiddenArtifacts > 0}<p class="muted text-sm">{t('builds:tests.otherArtifacts', { count: data.hiddenArtifacts })}</p>{/if}
    {/if}
  {/if}
</div>

{#if downloadRow && data}
  <DownloadDialog {workspaceId} appId={app.id} row={downloadRow} onclose={() => (downloadRow = null)} />
{/if}
{#if shareRow && data}
  <InternalShareDialog {api} {workspaceId} appId={app.id} row={shareRow} onclose={() => (shareRow = null)} />
{/if}
{#if easInstallRow?.eas}
  <EasInstallDialog build={easInstallRow.eas} title={easInstallRow.title} {now} onclose={() => (easInstallRow = null)} />
{/if}
{#if phoneRow && data}
  <PhoneLinkDialog {api} {workspaceId} appId={app.id} row={phoneRow} onclose={() => (phoneRow = null)} />
{/if}

<style>
  .older {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
    margin: 0;
  }

  .more {
    display: flex;
    justify-content: center;
    padding: var(--space-3);
    border-top: 1px solid var(--line);
  }

  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4);
    align-items: center;
  }

  .inline {
    display: inline-flex;
    gap: var(--space-2);
    align-items: center;
  }

  /* One quiet line for the whole page: downloads off and a CI problem, with the long words behind "Details". */
  .status {
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-sm);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    background: var(--info-bg);
    color: var(--info-ink);
  }

  .status.warn {
    background: var(--warn-bg);
    color: var(--warn-ink);
  }

  .status.error {
    background: var(--bad-bg, var(--warn-bg));
    color: var(--bad-ink, var(--warn-ink));
  }

  .status-line {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
  }

  .status-text {
    flex: 1 1 12rem;
    min-width: 0;
  }

  .status-details {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }

  .status-details p {
    margin: 0;
  }

  .link-button {
    padding: 0;
    font: inherit;
    color: inherit;
    text-decoration: underline;
    background: none;
    border: 0;
    cursor: pointer;
  }

  .link-button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .flight-note {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
    padding: var(--space-2) var(--space-4);
    margin: 0;
    border-bottom: 1px solid var(--line);
  }

  /* A build: the name and the state on one line, the rest in one muted line below, the actions after. They wrap, they do not stack by force. */
  .rows {
    padding: 0;
    margin: 0;
    list-style: none;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    align-items: flex-start;
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
  }

  .row + .row {
    border-top: 1px solid var(--line);
  }

  .main {
    display: flex;
    flex: 1 1 22rem;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }

  .head {
    display: flex;
    flex-wrap: nowrap;
    gap: var(--space-3);
    align-items: center;
    justify-content: space-between;
    min-width: 0;
  }

  .line {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
    min-width: 0;
  }

  .title {
    overflow-wrap: anywhere;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-2);
    align-items: center;
    overflow-wrap: anywhere;
  }

  .meta > :global(* + *)::before {
    margin-right: var(--space-2);
    color: var(--faint);
    content: '·';
  }

  .src {
    display: inline-flex;
    gap: var(--space-1);
    align-items: center;
  }

  /* The build number read from inside the file, like the `(165)` of a store row: a quiet chip next to the name. */
  .build-number {
    padding: 0 var(--space-2);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--chip-ink);
    background: var(--chip-bg);
    border-radius: var(--radius-md);
  }

  .build-note {
    font-style: italic;
  }

  .shared {
    padding: 0 var(--space-2);
    font-size: var(--text-xs);
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .buttons {
    display: flex;
    flex: 0 1 auto;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
  }

  .install {
    flex: 1 1 100%;
    padding: var(--space-3);
    background: var(--surface-sunken);
    border-radius: var(--radius-md);
  }

  .faded {
    opacity: 0.7;
  }

  .row.focus {
    background: var(--accent-soft, var(--surface-sunken));
  }

  .retry {
    margin-top: var(--space-2);
  }
</style>
