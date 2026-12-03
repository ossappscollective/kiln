import type { Platform } from '@kiln/core';
import type { AttentionItem } from './app-attention.ts';
import { appAddress, type PlatformScope } from './app-scope.ts';
import { t } from './i18n/t.ts';
import type { AppPipeline } from './release-pipeline.ts';
import { releaseStepHref } from './release-stepper.ts';
import { releaseTrainsByPlatform, type Train, trainInputOf } from './release-trains.ts';

/**
 * "Next step": the one card at the top of the Overview and of Releases. From the releases on their way (the release trains) and the
 * attention items it picks ONE thing to do and one primary button for it. Pure; nothing is fetched here.
 *
 * The card follows the platform switch of the page (iOS, Android, Both): `nextStepTrains` reads the pipelines of the records the page
 * shows (`members`), so with Android selected the card is about Android only and with iOS selected about iOS only. Before, it looked at
 * every record "so a release that waits on iOS is not hidden", and a person on Android saw "Attach build 92" for iOS (the pending link and
 * the Releases page keep looking at every platform). With Both the single most urgent release leads and says its platform in its title;
 * with several releases on their way each has its own row (no extra "also" line: the rows are that line).
 *
 * Order: a train whose step failed (a rejection, a failed CI run), then a train that waits for the person, then the one that waits
 * for the store, then one that waits for CI; with no release on its way, the most serious attention item that has a link and is a
 * release left unfinished or a bad one; otherwise "Start release" (CI) or, without a linked repository, "Prepare release".
 */

export type NextAction =
  | {
      label: string;
      href: string /** The store's own page: opens in a new tab. */;
      external?: true;
    }
  | { label: string; action: 'start-release' | 'prepare-release' };

/** One release with a next step of its own: a row of the card when several platforms have one. */
export type NextRow = {
  key: string;
  /** The record the row's button acts on (a publish of it running turns the button off). */
  appId: string;
  platforms: Platform[];
  tone: 'bad' | 'warn' | 'info';
  title: string;
  /** What is going on and what waits for whom. */
  text: string;
  waiting: { who: 'you' | 'store' | 'ci'; text: string } | null;
  href: string;
  /** `href` is the store's own page (opens in a new tab). */
  external: boolean;
  label: string;
  /** Waits for the person (or failed): its button is the primary one; the rest are quiet. */
  urgent: boolean;
};

export type NextStepKind = 'train' | 'attention' | 'start' | 'prepare' | 'idle';

export type NextStep = {
  kind: NextStepKind;
  tone: 'bad' | 'warn' | 'info' | 'neutral';
  title: string;
  /** One or two plain sentences. */
  text: string;
  /** Who the step waits for: the person, the store, CI; null when nobody. */
  waiting: { who: 'you' | 'store' | 'ci'; text: string } | null;
  primary: NextAction | null;
  /** The release the card is about; its five steps are drawn in the card. */
  train: Train | null;
  /**
   * Every release on its way, one row each, when there are several (one per platform): each has its own next step and its own
   * button, none is chosen over the others. Empty when there is one (the card itself is that step).
   */
  rows: NextRow[];
  /** Other releases on their way: one quiet line each. */
  otherTrains: { title: string; text: string; href: string; external: boolean; label: string }[];
  /** The rest of "Needs attention": what the card does not already say. */
  items: AttentionItem[];
};

export type NextStepInput = {
  trains: readonly Train[];
  attention: readonly AttentionItem[];
  scope: PlatformScope | null;
  /** The role may dispatch and an app in scope has a linked repository. */
  canStart: boolean;
  /** The role may open the release steps. */
  canPrepare: boolean;
  /** The store's page for the review of the release of this record (App Store Connect, Play Console), or null when none can be built. */
  reviewUrlOf?: ((appId: string) => string | null) | undefined;
};

/**
 * The release trains of the card: one per platform, from the pipelines of the records in scope (the page's platform switch: one
 * platform, or every record with Both). `platforms` are the platforms in scope; a train of another platform is not the card's business.
 */
export function nextStepTrains(
  pipelines: readonly Pick<AppPipeline, 'app' | 'pipeline'>[],
  platforms?: readonly Platform[] | undefined,
): Train[] {
  const trains = releaseTrainsByPlatform(pipelines.map(trainInputOf));
  return platforms === undefined
    ? trains
    : trains.filter((train) => train.platforms.some((p) => platforms.includes(p)));
}

const isUnfinished = (item: AttentionItem): boolean => item.id.endsWith(':unfinished');

function rank(t: Train): number {
  if (t.steps.some((s) => s.status === 'failed')) return 0;
  if (t.waiting?.who === 'you') return 1;
  if (t.waiting?.who === 'store') return 2;
  if (t.waiting?.who === 'ci') return 3;
  return 4;
}

/** Trains in the order they matter: the most urgent first; equal ones keep their order. */
export function orderTrains(trains: readonly Train[]): Train[] {
  return trains
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
    .map((x) => x.t);
}

type Dest = { href: string; external: boolean };

/** Where a train's button goes: the store's page for "Follow the review" when there is one, else the release page or a step. */
export function trainDest(t: Train, input: Pick<NextStepInput, 'scope' | 'reviewUrlOf'>): Dest {
  const store = t.button.review ? (input.reviewUrlOf?.(t.button.appId) ?? null) : null;
  if (store !== null) return { href: store, external: true };
  // A train of one platform opens on that platform: under the scope `both` the page would land on its first tab (iOS), so a
  // "Create release" for the Mac build would be made in the iOS stepper.
  const [only] = t.platforms;
  const scope = t.platforms.length === 1 && only !== undefined ? only : input.scope;
  const href =
    t.button.page === 'release' && t.version !== null
      ? appAddress(t.button.appId, 'releases', scope, t.version)
      : releaseStepHref(t.button.appId, scope, t.button.step, t.version);
  // The build a "Create release" button carries rides in the address next to the version (`&build=95`).
  return {
    external: false,
    href: t.button.build
      ? `${href}${href.indexOf('?') < 0 ? '?' : '&'}build=${encodeURIComponent(t.button.build)}`
      : href,
  };
}

function rowOf(t: Train, input: NextStepInput): NextRow {
  const dest = trainDest(t, input);
  const r = rank(t);
  return {
    key: t.key,
    appId: t.button.appId,
    platforms: t.platforms,
    tone: r === 0 ? 'bad' : r === 1 ? 'warn' : 'info',
    title: t.title,
    text: t.lines.join(' '),
    waiting: t.waiting ? { who: t.waiting.who, text: t.waiting.text } : null,
    href: dest.href,
    external: dest.external,
    label: t.button.label,
    urgent: r <= 1,
  };
}

function primaryOf(t: Train, input: NextStepInput): NextAction {
  const dest = trainDest(t, input);
  return dest.external
    ? { label: t.button.label, href: dest.href, external: true }
    : { label: t.button.label, href: dest.href };
}

export function chooseNextStep(input: NextStepInput): NextStep {
  const trains = orderTrains(input.trains);
  // The release left unfinished is the release trains' business, one line not two, when a train of the same app already asks the
  // person to act. A release that waits on the store says nothing about a new build with no version: that stays as its own line.
  const unfinished = input.attention.filter(isUnfinished);
  const covered = new Set(trains.filter((t) => rank(t) <= 1).flatMap((t) => t.appIds));
  const items = input.attention.filter(
    (i) => !isUnfinished(i) || !covered.has(i.id.slice(0, i.id.length - ':unfinished'.length)),
  );
  const base = {
    items: [] as AttentionItem[],
    otherTrains: [] as NextStep['otherTrains'],
    rows: [] as NextRow[],
    train: null as Train | null,
  };

  const lead = trains[0];
  if (lead) {
    const r = rank(lead);
    return {
      ...base,
      kind: 'train',
      tone: r === 0 ? 'bad' : r === 1 ? 'warn' : 'info',
      title: trains.length > 1 ? t('app:nextStep.yourNext') : lead.title,
      text: trains.length > 1 ? '' : lead.lines.join(' '),
      waiting:
        trains.length > 1
          ? null
          : lead.waiting
            ? { who: lead.waiting.who, text: lead.waiting.text }
            : null,
      primary: trains.length > 1 ? null : primaryOf(lead, input),
      train: trains.length > 1 ? null : lead,
      rows: trains.length > 1 ? trains.map((t) => rowOf(t, input)) : [],
      otherTrains:
        trains.length > 1
          ? []
          : trains.slice(1).map((t) => {
              const dest = trainDest(t, input);
              return {
                title: t.title,
                text: t.lines[0] ?? '',
                href: dest.href,
                external: dest.external,
                label: t.button.label,
              };
            }),
      items,
    };
  }

  // No release on its way that could be read: a release left unfinished, or something that has gone wrong, leads.
  const lone =
    unfinished.find((i) => i.href !== null) ??
    items.find((i) => i.tone === 'bad' && i.href !== null && !i.submitAppId);
  if (lone?.href) {
    return {
      ...base,
      kind: 'attention',
      tone: lone.tone === 'bad' ? 'bad' : 'warn',
      title: lone.text,
      text: lone.detail ?? '',
      waiting: null,
      primary: { label: lone.action, href: lone.href },
      items: items.filter((i) => i !== lone),
    };
  }

  const nothing = { ...base, tone: 'neutral' as const, waiting: null, items };
  if (input.canStart) {
    return {
      ...nothing,
      kind: 'start',
      title: t('app:nextStep.nothing'),
      text: t('app:nextStep.startText'),
      primary: { label: t('app:nextStep.startAction'), action: 'start-release' },
    };
  }
  if (input.canPrepare) {
    return {
      ...nothing,
      kind: 'prepare',
      title: t('app:nextStep.nothing'),
      text: t('app:nextStep.prepareText'),
      primary: { label: t('app:nextStep.prepareAction'), action: 'prepare-release' },
    };
  }
  return {
    ...nothing,
    kind: 'idle',
    title: t('app:nextStep.nothing'),
    text: t('app:nextStep.idleText'),
    primary: null,
  };
}
