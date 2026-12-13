import type { SubmissionJob } from '../submission/types.ts';
import type { ManualArchiveJob } from '../history/archive-queue.ts';
import type { ReviewExportJob } from '../export/review-job.ts';
import type { UsageEvent, UsageFeature, UsageIdentity, UsageReason } from './schema.ts';
import { recordTelemetry } from './local.ts';

export function recordOutcome(name: string, eventId: string, identity: UsageIdentity | undefined, data: Partial<UsageEvent>) {
  void recordTelemetry({sessionId:'local-server',source:'server',...identity,name,eventId,...data}).catch(() => {});
}

type Transition = Pick<UsageEvent,'action'|'trigger'|'taskState'|'previousState'|'reason'>;
function recordTransition(
  job: Pick<SubmissionJob,'id'|'caseId'|'createdAt'|'updatedAt'|'fingerprint'|'usage'>,
  feature: UsageFeature, data: Transition, relatedCommandId?: string,
) {
  const elapsed = Date.parse(job.updatedAt)-Date.parse(job.createdAt);
  recordOutcome('job_transition',job.caseId,job.usage,{
    ...data, feature, commandId:job.id, relatedCommandId, materialHash:job.fingerprint, occurredAt:job.updatedAt,
    ...(Number.isFinite(elapsed) && elapsed>=0 && elapsed<=86_400_000 ? {durationMs:elapsed} : {}),
  });
}

export function observeSubmission(job: SubmissionJob, previous: SubmissionJob | undefined, reason?: UsageReason) {
  const trigger = job.schedule ? 'scheduled' : job.usageTrigger;
  if (!previous && (job.state === 'queued' || job.state === 'auth_required')) {
    recordOutcome('submission_committed',job.caseId,job.usage,{
      feature:'submission',action:job.action,trigger,commandId:job.id,relatedCommandId:job.reconciles,
      materialHash:job.fingerprint,occurredAt:job.createdAt,
    });
  }
  if (previous?.state !== job.state) {
    recordTransition(job,'submission',{
      action:job.action,trigger,taskState:job.state,previousState:previous?.state,
      reason:reason ?? (job.state==='auth_required'?'auth':undefined),
    },job.reconciles);
  }
  if (job.result && previous?.result !== job.result) {
    recordTransition(job,'submission',{action:'status',trigger,taskState:job.result,previousState:previous?.result},job.reconciles);
  }
  if (job.archive && previous?.archive?.state !== job.archive.state) {
    recordTransition(job,'archive',{
      action:'archive',trigger:job.archive.trigger==='audit_transition'?'automatic':job.archive.trigger,
      taskState:job.archive.state,previousState:previous?.archive?.state,
      reason:job.archive.state==='failed'?'request_error':undefined,
    },job.reconciles);
  }
}
export function observeManualArchive(job: ManualArchiveJob, previous?: ManualArchiveJob) {
  if (previous?.archive.state===job.archive.state) return;
  recordTransition(job,'archive',{action:'archive',trigger:'manual',taskState:job.archive.state,
    previousState:previous?.archive.state,reason:job.archive.state==='failed'?'request_error':undefined});
}

export function observeReviewedExport(job: ReviewExportJob) {
  const status = job.status;
  const name = status === 'running' ? 'export_accepted' : status === 'complete' ? 'export_finished' : 'export_job_failed';
  const failed = status === 'failed' || status === 'interrupted';
  recordOutcome(name,job.caseId,job.usage,{
    feature:'export',action:job.retryOf?'retry':'confirm',trigger:job.trigger,revision:job.revision,
    commandId:job.requestId,relatedCommandId:job.retryOf,materialHash:job.materialHash,
    taskState:status==='running'?'preparing':status==='complete'?'succeeded':status,
    ...(status==='running' ? {} : {outcome:failed?'failed':'success',durationMs:Date.now()-job.startedAt}),
    ...(failed ? {reason:status==='interrupted'?'interrupted':'request_error'} : {}),
  });
}
