<!--
  WatchesSettings: the one switch of watches (docs/adr/0077-watches.md, setting `watches.enabled`, on by default): Kiln follows each change that reaches a store (a release,
  a rollout step, graphics, listing text) and reads the vitals a week, two weeks and four weeks later. It only reads numbers Kiln already stored; a reading says what moved
  after a change, never why, and never changes anything. Turning it off stops new watches and the readings still due; what was read stays.
  Props: form (bindable), editable, writable (the keys the caller may write).
-->
<script lang="ts">
  import { KEYS, type SettingsForm, canEdit } from '../../lib/settings.ts';
  import { t } from '../../lib/i18n/t.ts';
  import Card from '../ui/Card.svelte';
  import Disclosure from '../ui/Disclosure.svelte';

  let { form = $bindable(), editable, writable }: { form: SettingsForm; editable: boolean; writable: readonly string[] } = $props();

  const uid = $props.id();
  const can = $derived(editable && canEdit(writable, KEYS.watchesEnabled));
</script>

<Card title={t('settings:watches.title')} collapseKey="watches" description={t('settings:watches.description')}>
  <div class="field">
    <label class="check" for="{uid}-enabled">
      <input id="{uid}-enabled" type="checkbox" bind:checked={form.watchesEnabled} disabled={!can} aria-describedby="{uid}-enabled-hint" />
      {t('settings:watches.enabledLabel')}
    </label>
    <p class="hint" id="{uid}-enabled-hint">{t('settings:watches.enabledHint')}</p>
  </div>
  <Disclosure summary={t('settings:watches.howSummary')}>
    <p class="hint">{t('settings:watches.howText')}</p>
  </Disclosure>
</Card>
