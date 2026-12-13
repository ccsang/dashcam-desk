import type { ManualArchiveJob } from './archive-queue.ts';
import type { SubmissionJob, SubmissionArchive } from '../submission/types.ts';

export interface ArchiveTaskView {
  id: string;
  caseId: string;
  exportId: string;
  updatedAt: string;
  archive: SubmissionArchive;
  manual: boolean;
}
export function archiveTaskViews(
  remote: SubmissionJob[],
  local: ManualArchiveJob[],
): ArchiveTaskView[] {
  return [
    ...remote.flatMap((job) =>
      job.archive
        ? [
            {
              id: job.id,
              caseId: job.caseId,
              exportId: job.exportId,
              updatedAt: job.updatedAt,
              archive: job.archive,
              manual: false,
            },
          ]
        : [],
    ),
    ...local.map((job) => ({
      id: job.id,
      caseId: job.caseId,
      exportId: job.exportId,
      updatedAt: job.updatedAt,
      archive: job.archive,
      manual: true,
    })),
  ].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}
