import { usageFeatures, type UsageEvent, type UsageFeature } from './schema.ts';

const eventFeatures: Record<string, UsageFeature> = {
  review_open:'navigation',review_close:'navigation',review_ready:'evidence',review_interactive:'navigation',navigation_ready:'navigation',
  review_deferred:'review_save',review_saved_later:'review_save',review_completed:'review_save',
  confirmation_committed:'review_save',evidence_action:'evidence',plate_selected:'plate',plate_read_skipped:'plate',
  behavior_search:'behavior',behavior_selected:'behavior',export_accepted:'export',export_finished:'export',
  export_job_failed:'export',export_complete:'export',export_failed:'export',export_blocked:'export',
  output_ready:'output',output_played:'output',output_confirmed:'output',submission_committed:'submission',
  submission_queued:'submission',navigation:'navigation',
};
const operationFeatures: Record<string, UsageFeature> = {
  ocr:'plate',context:'location',ai:'ai',save:'review_save',export:'export',submission:'submission',
};
const fields: Record<string, UsageFeature> = {
  plate:'plate', evidence:'evidence', violationType:'behavior',violationCode:'behavior',
  province:'location',city:'location',district:'location',road:'location',direction:'location',
  nearbyIntersection:'location',eventTime:'location',gps:'location',
};
function eventFeature(event: UsageEvent): UsageFeature | undefined {
  if (event.feature) return event.feature;
  if (event.name==='group_view') {
    if (event.action==='export') return 'output';
    if (event.action==='behavior' || event.action==='evidence' || event.action==='location') return event.action;
  }
  if (event.name==='command_committed') {
    const action = event.action;
    if (action && ['transfer_offline','offline_reported','offline_online','update_offline'].includes(action)) return 'offline';
    if (action==='ignore' || action==='restore') return 'navigation';
    if (action==='submit' || action==='approved' || action==='rejected') return 'submission';
    return 'case_detail';
  }
  if (event.name==='feature_used') {
    if (event.source==='statistics') return 'statistics';
    if (event.action==='login') return 'login';
    if (event.source==='tasks') return 'tasks';
    if (event.source==='settings') return 'settings';
    if (event.action==='calibrate') return 'import';
    if (event.source==='library') return 'library';
  }
  if (event.name==='field_edit' && event.field) return fields[event.field];
  if (event.name.startsWith('operation_') && event.operation) return operationFeatures[event.operation];
  return eventFeatures[event.name];
}
function countBy<T>(values: T[], key: (value:T)=>string) {
  const counts: Record<string,number> = Object.create(null);
  for (const value of values) {
    const id = key(value);
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}
const transport = new Set(['service_result','job_transition','command_committed','submission_committed','confirmation_committed',
  'export_accepted','export_finished','export_job_failed']);
function isOutcome(event: UsageEvent) {
  return Boolean(event.outcome) || ['operation_complete','operation_failed','operation_cancelled'].includes(event.name);
}
function outcome(event: UsageEvent) {
  return event.outcome ?? (event.name==='operation_complete' ? 'success' : event.name==='operation_cancelled' ? 'cancelled' : 'failed');
}
type Duration = (values:number[])=>{
  count:number; totalMs:number; p50Ms:number|null; p90Ms:number|null;
};
const eventTime = (event: UsageEvent) => Date.parse(event.occurredAt ?? event.receivedAt ?? '');
const isView = (row: UsageEvent) => row.action === 'view' || row.name === 'review_open' || row.name === 'group_view';
const isInteraction = (row: UsageEvent) => (row.name==='feature_interaction' && !row.outcome) ||
  ['evidence_action','behavior_search','behavior_selected','plate_selected','output_played','output_confirmed'].includes(row.name);
const endToEndTimes = (rows: UsageEvent[]) => rows.flatMap(row=>row.durationMs===undefined?[]:[row.durationMs]);
const taskKey = (row: UsageEvent, action = row.action, commandId = row.commandId) =>
  JSON.stringify([row.feature,row.eventId,action,commandId]);

function taskReport(events: UsageEvent[], duration: Duration) {
  const transitions = events.filter(row=>row.taskState && row.commandId && (
    row.name==='job_transition' || ['export_accepted','export_finished','export_job_failed'].includes(row.name)));
  const jobs = new Map<string, UsageEvent[]>();
  for (const row of transitions) {
    const key = taskKey(row);
    const rows = jobs.get(key) ?? [];
    rows.push(row);
    jobs.set(key, rows);
  }
  const stateTimes = new Map<string,number[]>();
  const latest: UsageEvent[] = [];
  const successfulSubmits = new Map<string,UsageEvent>();
  const auditedSubmits = new Map<string,UsageEvent>();
  const firstAuditTime = new Map<string,number>();
  let unlinkedAudits = 0;
  for (const [key, rows] of jobs) {
    rows.sort((a,b)=>eventTime(a)-eventTime(b));
    const last = rows.at(-1)!;
    latest.push(last);
    const success = rows.find(row=>row.feature==='submission' && row.action==='submit' && row.taskState==='succeeded');
    if (success) successfulSubmits.set(key,success);
    for (let i=1;i<rows.length;i++) {
      const from = rows[i-1], to = rows[i];
      if (from.taskState!==to.previousState || from.taskState===to.taskState) continue;
      const elapsed = eventTime(to)-eventTime(from);
      if (!Number.isFinite(elapsed) || elapsed<0) continue;
      const phase = [from.feature,from.action,from.trigger??'unknown',from.taskState].join('/');
      const times = stateTimes.get(phase) ?? [];
      times.push(elapsed);
      stateTimes.set(phase,times);
    }
  }
  for (const row of transitions) {
    if (row.feature!=='submission' || row.action!=='status') continue;
    const key = row.relatedCommandId && taskKey(row,'submit',row.relatedCommandId);
    const submit = key ? successfulSubmits.get(key) : undefined;
    if (!key || !submit || (submit.materialHash && row.materialHash && submit.materialHash!==row.materialHash)) {
      continue;
    }
    const last = auditedSubmits.get(key);
    if (!last || eventTime(row)>=eventTime(last)) auditedSubmits.set(key,row);
    const elapsed = eventTime(row)-eventTime(submit);
    if (Number.isFinite(elapsed) && elapsed>=0) firstAuditTime.set(key,Math.min(elapsed,firstAuditTime.get(key)??Infinity));
  }
  for (const row of latest) {
    if (row.feature!=='submission' || row.action!=='status') continue;
    const submit = row.relatedCommandId && successfulSubmits.get(taskKey(row,'submit',row.relatedCommandId));
    if (!submit || (submit.materialHash && row.materialHash && submit.materialHash!==row.materialHash)) unlinkedAudits++;
  }
  const submissionTime = Object.fromEntries(['manual','scheduled','unknown'].map(trigger=>[trigger,
    duration(endToEndTimes([...successfulSubmits.values()].filter(row=>(row.trigger??'unknown')===trigger)))]));
  const auditTime = duration([...firstAuditTime.values()]);
  return {
    submissionTime,auditTime,
    submissionFunnel:{
      entered:new Set(events.filter(row=>row.name==='submission_committed' && row.action==='submit' && row.commandId)
        .map(row=>taskKey({...row,feature:'submission'}))).size,
      submitted:successfulSubmits.size, audited:auditedSubmits.size, unlinkedAudits,
      auditResults:countBy([...auditedSubmits.values()],row=>row.taskState!),
    },
    exportTime:duration(endToEndTimes(latest.filter(row=>row.feature==='export' && row.taskState==='succeeded'))),
    jobStates:countBy(latest,row=>[row.feature,row.action,row.trigger??'unknown',row.taskState].join('/')),
    jobTransitions:countBy(transitions,row=>[row.feature,row.action,row.taskState].join('/')),
    jobFailureReasons:countBy(transitions.filter(row=>row.reason),row=>[row.feature,row.action,row.reason].join('/')),
    jobPhaseTimes:Object.fromEntries([...stateTimes].map(([phase,times])=>[phase,duration(times)])),
  };
}

export function buildOptimizationReport(events: UsageEvent[], duration: Duration) {
  const features = new Map<UsageFeature,UsageEvent[]>();
  for (const event of events) {
    const feature = eventFeature(event);
    if (!feature) continue;
    const rows = features.get(feature) ?? [];
    rows.push(event);
    features.set(feature,rows);
  }
  const coverage = (Object.keys(usageFeatures) as UsageFeature[]).map(feature=>{
    const rows = features.get(feature) ?? [];
    const observations = rows.filter(row=>!transport.has(row.name));
    const results = observations.filter(isOutcome);
    const service = rows.filter(row=>row.name==='service_result');
    const starts = observations.filter(row=>row.name==='workflow_start' && row.operationId);
    const ended = new Set(results.map(row=>row.operationId));
    const actions = Map.groupBy(observations.filter(row=>row.action),row=>row.action!);
    return {
      feature,label:usageFeatures[feature], seenInLog:rows.length>0,
      views:observations.filter(isView).length, interactions:observations.filter(isInteraction).length,
      browserEvents:observations.length,
      clientSessions:new Set(observations.map(row=>row.sessionId)).size,
      reviewVisits:new Set(observations.filter(row=>row.visitId).map(row=>JSON.stringify([row.sessionId,row.eventId,row.visitId]))).size,
      attempted:starts.length, withoutResult:starts.filter(row=>!ended.has(row.operationId)).length,
      outcomes:countBy(results,outcome), serviceOutcomes:countBy(service,outcome),
      reasons:countBy([...results,...service].filter(row=>row.reason && outcome(row)!=='success'),row=>row.reason!),
      serviceTime:duration(endToEndTimes(service)),
      userTime:duration(endToEndTimes(results)),
      recordedBusinessEvents:rows.filter(row=>transport.has(row.name) && row.name!=='service_result').length,
      actions:Object.fromEntries([...actions].map(([action,actionRows])=>{
        const terminal = actionRows.filter(isOutcome);
        return [action,{interactions:actionRows.filter(isInteraction).length,
          workflowStarts:actionRows.filter(row=>row.name==='workflow_start').length,
          outcomes:countBy(terminal,outcome), duration:duration(endToEndTimes(terminal))}];
      })),
    };
  });
  const imported = events.filter(row=>row.name==='service_result' && row.feature==='import' && row.action==='match');
  const imports = imported.reduce((counts,row)=>({
    attempts:counts.attempts+1, completed:counts.completed+Number(row.outcome==='success'),
    cancelled:counts.cancelled+Number(row.outcome==='cancelled'), failed:counts.failed+Number(row.outcome==='failed'||row.outcome==='blocked'),
    matched:counts.matched+(row.counts?.matched??0), unmatched:counts.unmatched+(row.counts?.unmatched??0),
    inserted:counts.inserted+(row.counts?.inserted??0),
  }),{attempts:0,completed:0,cancelled:0,failed:0,matched:0,unmatched:0,inserted:0});
  const submitActions = events.filter(row=>row.feature==='submission' && row.name==='workflow_result' && row.action==='authorize');
  const auditPasses = events.filter(row=>row.name==='service_result' && row.feature==='submission' &&
    row.action==='remote_sync' && row.trigger==='automatic');
  const automaticReview = {
    outcomes:countBy(auditPasses,outcome),
    reasons:countBy(auditPasses.filter(row=>row.reason),row=>row.reason!),
    selected:auditPasses.reduce((sum,row)=>sum+(row.counts?.selected??0),0),
    checked:auditPasses.reduce((sum,row)=>sum+(row.counts?.checked??0),0),
    updated:auditPasses.reduce((sum,row)=>sum+(row.counts?.updated??0),0),
    ambiguous:auditPasses.reduce((sum,row)=>sum+(row.counts?.ambiguous??0),0),
  };
  const authorizations = {
    attempts:events.filter(row=>row.feature==='submission' && row.name==='workflow_start' && row.action==='authorize').length,
    succeeded:submitActions.filter(row=>row.outcome==='success').length,
    failed:submitActions.filter(row=>row.outcome==='failed'||row.outcome==='blocked').length,
    categoryOverrides:submitActions.filter(row=>row.outcome==='success').reduce((sum,row)=>sum+(row.counts?.category_overrides??0),0),
  };
  return {
    coverage, imports, authorizations, automaticReview, ...taskReport(events,duration),
    blockers:countBy(events.filter(row=>row.outcome==='blocked'||row.name==='export_blocked').flatMap(row=>row.issues ?? []),id=>id),
    loginResults:countBy(events.filter(row=>row.feature==='login' && row.name==='service_result'),
      row=>[row.action,row.taskState??outcome(row),row.reason].filter(Boolean).join('/')),
    droppedBrowserEvents:events.filter(row=>row.name==='telemetry_dropped').reduce((sum,row)=>sum+(row.count??0),0),
  };
}
