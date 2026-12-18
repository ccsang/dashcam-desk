export const usageNames = [
  'review_open', 'review_ready', 'review_completed', 'review_next', 'review_close', 'review_active',
  'field_edit', 'analysis_complete', 'analysis_failed', 'export_complete', 'export_failed',
  'export_blocked', 'export_stages', 'badcase_saved', 'ok_saved', 'step_change', 'operation_start',
  'operation_complete', 'operation_failed', 'operation_cancelled', 'submission_queued',
  'review_interactive', 'navigation_ready', 'group_view', 'review_deferred', 'review_saved_later', 'command_committed',
  'confirmation_committed', 'submission_committed', 'export_accepted', 'export_finished', 'export_job_failed',
  'evidence_action', 'behavior_search', 'behavior_selected', 'plate_selected', 'output_played',
  'output_confirmed', 'output_ready', 'navigation', 'plate_read_skipped', 'feature_used',
  'feature_interaction', 'workflow_start', 'workflow_result', 'service_result', 'job_transition', 'telemetry_dropped',
] as const;
export const reviewSteps = ['evidence', 'plate', 'behavior', 'export'] as const;
export type ReviewStep = typeof reviewSteps[number];
export const comparisonFields=['plate','road','direction','nearbyIntersection','violationType','violationCode'] as const;
export const operationKinds = ['context', 'ocr', 'ai', 'save', 'export', 'submission'] as const;
export type OperationKind = typeof operationKinds[number];
export const timingNames = ['evidenceExtraction', 'roadExtraction', 'visionOcr', 'plateOcr',
  'locationWait', 'semanticAnalysis', 'qualityAndRecommendation', 'gpsDirection', 'visionQueue', 'plateQueue', 'visionCompute', 'plateCompute', 'total',
  'exportMaterialCopy', 'exportEvidence', 'exportVideo'] as const;
export const cacheCountNames = ['visionHits', 'visionMisses', 'plateHits', 'plateMisses'] as const;

export const deskClientVersion = 'desk-2026.12.2';
export const usageSources = ['workbench', 'library', 'tasks', 'settings', 'statistics', 'server'] as const;
export type UsageSource = typeof usageSources[number];
export const usageFeatures = {
  import:'导入与匹配', library:'案件库筛选与批量处理', case_detail:'案件详情',
  navigation:'进入研判与切案', source_video:'原片与剪辑范围', evidence:'证据三图',
  plate:'车牌研判', behavior:'举报行为', location:'时间地点', ai:'AI 辅助判断',
  review_save:'草稿与确认', recovery:'草稿恢复', export:'导出任务', output:'成品复核',
  submission:'提交与同步', tasks:'任务中心', login:'登录与诊断', offline:'线下反馈',
  receipt:'历史凭证', archive:'材料归档', statistics:'举报统计', settings:'设置',
} as const;
export type UsageFeature = keyof typeof usageFeatures;
export const usageOutcomes = ['success','failed','cancelled','blocked','skipped'] as const;
export type UsageOutcome = typeof usageOutcomes[number];
export const usageTriggers = ['manual','scheduled','automatic'] as const;
export type UsageTrigger = typeof usageTriggers[number];
export const usageTaskStates = [
  'queued','preparing','uploading','submitting','syncing','auth_required','uncertain','succeeded','failed',
  'expired','cancelled','awaiting_confirmation','archiving','skipped','deleted','interrupted','approved','rejected',
  'valid','missing','unknown',
] as const;
export type UsageTaskState = typeof usageTaskStates[number];
export const usageReasons = [
  'unavailable','request_error','invalid_result','invalid_input','conflict','missing','busy','no_results',
  'source_changed','auth','deadline','network','ambiguous','interrupted','not_ready',
] as const;
export type UsageReason = typeof usageReasons[number];
export interface UsageIdentity {
  sessionId: string;
  clientVersion: string;
  source: UsageSource;
  visitId?: string;
  featureBits?: number;
}
export const usageIdPattern = /^[a-zA-Z0-9_-]{1,128}$/u;
export const usageVersionPattern = /^desk-20[0-9]{2}\.[0-9]{1,2}\.[0-9]{1,3}$/u;
export function parseUsageFeatureBits(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 16 ? value : undefined;
}
export function parseUsageIdentity(value: unknown): UsageIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.sessionId !== 'string' || !usageIdPattern.test(v.sessionId) ||
      typeof v.clientVersion !== 'string' || !usageVersionPattern.test(v.clientVersion) ||
      !(usageSources as readonly unknown[]).includes(v.source)) return undefined;
  const source = v.source as UsageSource;
  const visitId = source === 'workbench' && typeof v.visitId === 'string' && usageIdPattern.test(v.visitId) ? v.visitId : undefined;
  return {sessionId:v.sessionId, clientVersion:v.clientVersion, source, visitId,
    featureBits:visitId ? parseUsageFeatureBits(v.featureBits) : undefined};
}
export const usageActions = [
  'evidence', 'behavior', 'location', 'export', 'before', 'during', 'after', 'clear_frame', 'adjust',
  'replace', 'three_frames', 'region', 'target', 'unavailable', 'request_error', 'invalid_result',
  'ignore', 'restore', 'transfer_offline', 'offline_reported', 'reselect_evidence', 'submit', 'sync',
  'previous', 'next', 'retry', 'calibrate', 'filter', 'drill_down', 'login', 'import', 'open',
  'offline_online', 'update_offline', 'remote_sync', 'additional_case', 'approved', 'rejected',
  'view', 'load', 'search', 'sort', 'page', 'select', 'clear', 'type', 'popular', 'catalog', 'preview', 'confirm',
  'cancel', 'close', 'save', 'resolve_local', 'resolve_saved', 'delete', 'attach', 'download',
  'cleanup', 'migrate', 'change', 'reveal', 'seek', 'play', 'range', 'mute', 'copy', 'zoom',
  'settings', 'storage', 'queue', 'authorize', 'quality', 'session_check', 'session_update', 'watch', 'token_view',
  'token_clear', 'start', 'stop', 'keep_materials', 'status', 'archive', 'match', 'reopen', 'confirm_unsubmitted',
] as const;
export type UsageAction = typeof usageActions[number];
export const workflowCounts = [
  'discovered','photos','inserted','matched','unmatched','results','selected','category_overrides',
  'checked','updated','ambiguous','failures',
] as const;
export const reviewIssueIds = ['review-source','case-plate','case-road','case-violationType','review-location','reviewed-event-time','review-evidence'] as const;
export interface UsageEvent {
  name: string;
  eventId: string;
  eventKey?: string;
  sessionId: string;
  receivedAt?: string;
  occurredAt?: string;
  previousVisitId?: string;
  visitId?: string;
  operationId?: string;
  clientVersion?: string;
  source?: UsageSource;
  action?: UsageAction;
  feature?: UsageFeature;
  outcome?: UsageOutcome;
  trigger?: UsageTrigger;
  taskState?: UsageTaskState;
  previousState?: UsageTaskState;
  role?: 'before' | 'during' | 'after';
  reason?: UsageReason;
  commandId?: string;
  /** Durable ID of the original submit job or export request being reconciled. */
  relatedCommandId?: string;
  materialHash?: string;
  featureBits?: number;
  operation?: OperationKind;
  step?: ReviewStep;
  revision?: number;
  round?: number;
  elapsedMs?: number;
  durationMs?: number;
  field?: string;
  count?: number;
  counts?: Partial<Record<typeof workflowCounts[number], number>>;
  issues?: Array<typeof reviewIssueIds[number]>;
  editMethod?: 'typing' | 'candidate' | 'frame';
  stages?: Record<string, number>;
  cache?: Record<string, number>;
}
