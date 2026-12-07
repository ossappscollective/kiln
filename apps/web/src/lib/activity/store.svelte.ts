import type { Api } from '../api.ts';
import { onInvalidated } from '../facts/invalidate.ts';
import { type ActivityList, emptyActivity, pollDelay } from './activity.ts';

/**
 * What the shell knows about the server's background work (docs/adr/0070-job-progress.md): the runs, read by a poll that is quick while something
 * runs or waits (or the panel is open) and slow when nothing does, only while the page is visible and again on every return to it. A sync a
 * person starts here (the "sync" invalidation) is read at once. A failed read keeps what there was: no screen needs the list to work.
 */

let list = $state<ActivityList>(emptyActivity);
let loaded = $state(false);
let panelOpen = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
let reader: (() => Promise<void>) | undefined;

export const activityStore = {
  get list() {
    return list;
  },
  /** The number the badge shows: the runs running now. */
  get running() {
    return list.running;
  },
  get loaded() {
    return loaded;
  },

  /** Reads the list. Never throws. */
  async refresh(api: Pick<Api, 'activity'>, workspaceId: string): Promise<void> {
    const mine = generation;
    try {
      const next = await api.activity(workspaceId);
      if (mine !== generation) return;
      list = next;
      loaded = true;
    } catch {
      // Keep what there was.
    }
  },

  /** The panel opened or closed: an open panel is read quickly, and opening it reads now. */
  setPanelOpen(open: boolean): void {
    panelOpen = open;
    if (open) void reader?.();
  },

  /** Starts polling for a workspace; returns the function that stops it. */
  start(api: Pick<Api, 'activity'>, workspaceId: string): () => void {
    this.stop();
    list = emptyActivity;
    loaded = false;
    const mine = generation;
    const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
    const read = async () => {
      if (mine !== generation) return;
      if (timer !== undefined) clearTimeout(timer);
      if (visible()) await this.refresh(api, workspaceId);
      if (mine === generation) timer = setTimeout(read, pollDelay(list, panelOpen));
    };
    reader = read;
    void read();
    const onVisible = () => {
      if (visible()) void read();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    const off = onInvalidated((i) => {
      if (i.workspaceId === workspaceId && i.event === 'sync') void read();
    });
    return () => {
      off();
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisible);
      this.stop();
    };
  },

  stop(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    reader = undefined;
    panelOpen = false;
    generation++;
  },
};
