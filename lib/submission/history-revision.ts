import type { SubmissionJob } from './types.ts';

/** Only changes projected into case history invalidate the library, never local task progress. */
export function submissionHistoryRevision(jobs: SubmissionJob[]): string {
  return jobs
    .filter((job) => job.state === 'succeeded')
    .map((job) =>
      JSON.stringify([
        job.id,
        job.applied,
        job.remoteStatus,
        job.result,
        job.failureReason,
        job.receipt,
        job.submittedAt,
      ]),
    )
    .join('|');
}
