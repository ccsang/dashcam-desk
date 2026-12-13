import type { ManualArchiveJob } from './archive-queue.ts';

export type ArchiveProgressDismissals = Record<string, string>;

/** An acknowledgement belongs to one result; retrying a job creates a new result. */
export function archiveBatchRevision(
  jobs: readonly ManualArchiveJob[],
): string {
  return JSON.stringify(
    jobs
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((job) => [
        job.id,
        job.revision ?? 0,
        job.updatedAt,
        job.archive.state,
      ]),
  );
}

export const archiveProgressDismissalsKey =
  'manual-archive.progress-dismissals.v1';
