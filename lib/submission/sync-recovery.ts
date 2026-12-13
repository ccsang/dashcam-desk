import type { SubmissionJob } from './types.ts';

const legacyLookupFailures = new Set([
  '举报列表超过 500 条，请在任务中填写平台详情编号后同步。',
  '找到多个相同车牌和时间的举报，请手动填写平台详情编号。',
]);

/** One-time recovery of obsolete read-only lookup failures; never revive submits or cancellations. */
export function needsLegacySyncRecovery(job: SubmissionJob): boolean {
  return (
    job.action === 'sync' &&
    job.state === 'failed' &&
    !job.remoteId &&
    !job.lookupRecoveryVersion &&
    legacyLookupFailures.has(job.message)
  );
}
