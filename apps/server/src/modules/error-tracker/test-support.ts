import { jobProgress } from '../../services/job-progress.ts';

/** The runs of the progress record of a workspace, newest first (tests only). */
export const listJobProgress = (workspaceId: string) =>
  jobProgress.list(workspaceId, 50, Date.now());
