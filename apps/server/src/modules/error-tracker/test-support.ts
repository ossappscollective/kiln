import { jobProgress } from '../../services/job-progress.ts';
import { NOW } from './test-helpers.ts';

/** The runs of the progress record of a workspace, newest first (tests only). Read at the fixed test clock: the sync stamps its runs with it. */
export const listJobProgress = (workspaceId: string) => jobProgress.list(workspaceId, 50, NOW);
