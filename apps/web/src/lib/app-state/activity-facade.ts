/**
 * The facade of the activity store: the one file the activity panel and the shell import it through (component guard R7).
 * The runs and their count are DRAWN from the store; the server owns the facts they are about.
 */
export { activityStore } from '../activity/store.svelte.ts';
