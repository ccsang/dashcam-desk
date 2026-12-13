import type { CaseState } from '../history/lifecycle.ts';
import type { SubmissionJob } from '../submission/types.ts';

export type ReviewNeighborState = 'pending' | 'ready' | 'end' | 'error';

export type PostSubmitQueuePhase = 'idle' | 'in_progress' | 'blocked' | 'confirmed';

export type PostSubmitQueueInput = {
  caseId: string;
  exportId?: string | null;
  caseState: CaseState;
  latestSubmitJob?:
    | (Pick<SubmissionJob, 'caseId' | 'action' | 'state'> & {
        exportId?: string;
      })
    | null;
  neighborState: ReviewNeighborState;
  switching: boolean;
  navigationReady: boolean;
  isExporting: boolean;
  detachedAllowed: boolean;
  queueMode: 'review' | 'browse';
};

export type PostSubmitQueueDecision = {
  phase: PostSubmitQueuePhase;
  nextButtonLabel: string;
  nextButtonDisabled: boolean;
  showRetryNeighbor: boolean;
  showEmptyQueueHint: boolean;
  emptyQueueHint: string;
};

const inProgressStates = new Set<SubmissionJob['state']>([
  'queued',
  'preparing',
  'uploading',
  'submitting',
  'syncing',
]);

const blockedOrFailedStates = new Set<SubmissionJob['state']>([
  'failed',
  'expired',
  'uncertain',
  'auth_required',
  'cancelled',
]);

/** Submission feedback and review navigation have independent lifetimes. */
export function resolvePostSubmitQueue(
  input: PostSubmitQueueInput,
): PostSubmitQueueDecision {
  const candidate = input.latestSubmitJob;
  const job =
    candidate && candidate.caseId === input.caseId && candidate.action === 'submit'
      ? candidate
      : undefined;

  let phase: PostSubmitQueuePhase = input.caseState === 'awaiting_review' ? 'confirmed' : 'idle';
  if (job && inProgressStates.has(job.state)) {
    phase = 'in_progress';
  } else if (job && (!input.exportId || !job.exportId || job.exportId === input.exportId)) {
    if (blockedOrFailedStates.has(job.state)) phase = 'blocked';
    else if (job.state === 'succeeded') phase = 'confirmed';
  }

  const busy =
    input.switching ||
    (input.isExporting && !input.detachedAllowed) ||
    !input.navigationReady;

  const label =
    input.neighborState === 'pending'
      ? '查找下一案…'
      : input.neighborState === 'end'
        ? '已无待研判'
        : input.neighborState === 'error'
          ? '无法读取下一案'
          : input.queueMode === 'review'
            ? '下一个待研判'
            : '下一案件';

  return {
    phase,
    nextButtonLabel: label,
    nextButtonDisabled: busy || input.neighborState !== 'ready',
    showRetryNeighbor: input.neighborState === 'error',
    showEmptyQueueHint: input.neighborState === 'end',
    emptyQueueHint: input.neighborState === 'end' ? '队列已处理完' : '',
  };
}
