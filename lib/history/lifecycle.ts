export const caseStates = [
  'unreviewed',
  'awaiting_export',
  'awaiting_submission',
  'awaiting_review',
  'approved',
  'rejected',
  'offline_pending',
  'offline_reported',
  'ignored',
] as const;
export type CaseState = (typeof caseStates)[number];
export const caseStateLabels: Record<CaseState, string> = {
  unreviewed: '待研判',
  awaiting_export: '待导出',
  awaiting_submission: '待提交',
  awaiting_review: '待审核',
  approved: '审核通过',
  rejected: '审核未通过',
  offline_pending: '待线下反馈',
  offline_reported: '已线下反馈',
  ignored: '已忽略',
};
export const offlineStates: readonly CaseState[] = ['offline_pending','offline_reported'];
export function canTransferOffline(state: CaseState) {
  return ['unreviewed','awaiting_export','awaiting_submission','rejected'].includes(state);
}
