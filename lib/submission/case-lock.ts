import type { SubmissionJob } from './types.ts';

/** Acknowledgements belong to the case even when its export changes. A verified rejection permits reselecting evidence. */
export function caseSubmissionBlock(jobs: readonly SubmissionJob[], caseId: string): SubmissionJob | undefined {
  const matching = jobs.filter(job => job.caseId === caseId);
  const uncertain = matching.findLast(job => job.action === 'submit' && job.state === 'uncertain');
  if (uncertain) return uncertain;

  const audits = new Map<string, SubmissionJob>();
  for (const job of matching) {
    if (job.action !== 'sync' || job.state !== 'succeeded' || !job.result || !job.reconciles) continue;
    const previous = audits.get(job.reconciles);
    if (!previous || previous.updatedAt <= job.updatedAt) audits.set(job.reconciles, job);
  }
  return matching.findLast(job =>
    job.action === 'submit' && job.state === 'succeeded' &&
    Boolean(job.submittedAt || job.receipt || job.remoteId) &&
    (audits.get(job.id)?.result ?? job.result) !== 'rejected');
}

export function submissionBlockMessage(job: SubmissionJob): string {
  return job.state === 'uncertain'
    ? '该案件有结果待核对的提交，请先同步原任务，勿重复提交。'
    : '该案件已有确认提交，请同步原回执，勿重复提交。';
}
