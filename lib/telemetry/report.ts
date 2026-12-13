import {operationKinds,reviewSteps,timingNames,cacheCountNames,comparisonFields,parseUsageIdentity,type UsageEvent,type OperationKind,type ReviewStep} from './schema.ts';
import {buildOptimizationReport} from './optimization-report.ts';
import type {ReviewMeasurement} from './snapshots.ts';
export function durationSummary(values:number[]){
  const sorted=values.filter(n=>Number.isFinite(n)&&n>=0).sort((a,b)=>a-b);
  const percentile=(p:number)=>sorted.length?sorted[Math.max(0,Math.ceil(sorted.length*p)-1)]:null;
  return {count:sorted.length,totalMs:sorted.reduce((a,b)=>a+b,0),p50Ms:percentile(.5),p90Ms:percentile(.9)};
}
function union(intervals:Array<[number,number]>){
  let total=0,end=-Infinity;
  for(const [a,b] of intervals.filter(([s,e])=>Number.isFinite(s)&&Number.isFinite(e)&&e>=s).sort((a,b)=>a[0]-b[0])){total+=Math.max(0,b-Math.max(a,end));end=Math.max(end,b);}
  return total;
}
function groupBy<T>(values: Iterable<T>, key: (value:T)=>string) {
  const groups = new Map<string,T[]>();
  for (const value of values) {
    const id = key(value);
    const previous = groups.get(id);
    if (previous) previous.push(value);
    else groups.set(id,[value]);
  }
  return groups;
}
function countBy<T>(values: Iterable<T>, key: (value:T)=>string) {
  return Object.fromEntries([...groupBy(values,key)].map(([id, rows])=>[id,rows.length]));
}
function cohort(event: Pick<UsageEvent,'clientVersion'|'source'|'featureBits'>) {
  return [event.clientVersion ?? '历史版本', event.source ?? '未知来源', event.featureBits ?? '未知'].join(' / ');
}
const visitKey = (event: Pick<UsageEvent,'eventId'|'sessionId'|'visitId'>) => JSON.stringify([event.sessionId,event.eventId,event.visitId ?? null]);
const confirmedKey = (event: UsageEvent) => JSON.stringify([visitKey(event),event.revision,event.clientVersion]);
function confirmationAttribution(events: UsageEvent[], measurements: ReviewMeasurement[]) {
  const completed = new Set(events.filter(event => event.name === 'review_completed' && event.revision !== undefined).map(confirmedKey));
  const historical = new Set<string>();
  const legacyCompleted = new Set(events.filter(row=>row.name==='review_completed' && !row.clientVersion).map(row=>row.eventId));
  const server: UsageEvent[] = [];
  for (const row of measurements) {
    if (row.kind !== 'confirmed') continue;
    const usage = parseUsageIdentity(row.payload.usage);
    if (!usage) { historical.add(row.eventId); continue; }
    server.push({...usage,name:'confirmation_committed',eventId:row.eventId,revision:row.revision ?? undefined});
  }
  const confirmationByCohort = Object.fromEntries([...groupBy(server,cohort)].map(([key, rows]) => {
    const cases = groupBy(rows,row=>row.eventId);
    const matched = [...cases.values()].filter(rows=>rows.some(row => completed.has(confirmedKey(row)))).length;
    return [key,{committedCases:cases.size, matchedCases:matched, rate:matched/cases.size}];
  }));
  return {historicalCases:historical.size,historicalMatchedCases:[...historical].filter(id=>legacyCompleted.has(id)).length,
    cohorts:confirmationByCohort};
}
function rolloutReport(events: UsageEvent[], measurements: ReviewMeasurement[], opened: UsageEvent[]) {
  const commits = events.filter(row=>['command_committed','submission_committed','export_accepted','export_finished','export_job_failed'].includes(row.name));
  const uniqueCommits = [...new Map(commits.map(row=>[
    JSON.stringify([row.name,row.eventId,row.action,row.commandId ?? row.revision]),row,
  ])).values()];
  const visits = groupBy(events.filter(event=>event.visitId),visitKey);
  const terminalByOperation = [...new Map(events.filter(row=>row.operationId && row.name.startsWith('operation_') && row.name !== 'operation_start')
    .map(row=>[row.operationId,row])).values()];
  const byOutcome = countBy(uniqueCommits,row=>row.name + (row.action ? '/' + row.action : ''));
  const activities = events.filter(row=>['evidence_action','behavior_search','behavior_selected','output_played','output_confirmed',
    'feature_used','plate_read_skipped','group_view','navigation'].includes(row.name));
  const confirmed = confirmationAttribution(events, measurements);
  const nextInteractive = new Map(events.filter(row=>row.name==='navigation_ready' && row.previousVisitId && row.durationMs !== undefined)
    .map(row=>[`${row.sessionId}:${row.previousVisitId}`,row.durationMs!]));
  const cohorts = Object.fromEntries([...groupBy(opened,cohort)].map(([key, openings]) => {
    const interactive: number[] = [];
    const toExport: number[] = [];
    const ignoreToNext: number[] = [];
    const outcomes: string[] = [];
    for (const opening of openings) {
      const rows = visits.get(visitKey(opening)) ?? [];
      const mark = rows.find(row => row.name === 'review_interactive');
      if (mark?.elapsedMs !== undefined) interactive.push(mark.elapsedMs);
      const confirmation = rows.find(row => row.name === 'review_completed' && row.elapsedMs !== undefined);
      const output = confirmation && rows.find(row => row.name === 'output_ready' && row.revision === confirmation.revision && (row.elapsedMs ?? -1) >= confirmation.elapsedMs!);
      if (confirmation?.elapsedMs !== undefined && output?.elapsedMs !== undefined) toExport.push(output.elapsedMs - confirmation.elapsedMs);
      if (rows.some(row=>row.name==='command_committed' && row.action==='ignore')) {
        outcomes.push('ignored');
        const next = nextInteractive.get(`${opening.sessionId}:${opening.visitId}`);
        if (next !== undefined) ignoreToNext.push(next);
      }
      else if (rows.some(row=>row.name==='command_committed' && row.action==='offline_reported')) outcomes.push('offline_reported');
      else if (rows.some(row=>row.name==='command_committed' && row.action==='transfer_offline')) outcomes.push('transfer_offline');
      else if (rows.some(row=>row.name==='submission_committed' && row.action==='submit' || row.name==='submission_queued')) outcomes.push('queued');
      else if (rows.some(row=>['export_finished','export_complete'].includes(row.name))) outcomes.push('exported');
      else if (rows.some(row=>row.name==='export_accepted')) outcomes.push('export_accepted');
      else if (rows.some(row=>row.name==='review_saved_later')) outcomes.push('saved_later');
      else if (rows.some(row=>row.name==='review_completed')) outcomes.push('confirmed');
      else if (rows.some(row=>row.name==='review_deferred')) outcomes.push('deferred');
      else outcomes.push('unknown');
    }
    return [key,{visits:openings.length,interactive:durationSummary(interactive),ignoreToNext:durationSummary(ignoreToNext),confirmToPreview:durationSummary(toExport),outcomes:countBy(outcomes,x=>x)}];
  }));
  return {cohorts,committedOutcomes:byOutcome,confirmationAttribution:confirmed,
    activities:countBy(activities,row=>[cohort(row),row.name,row.action,row.role,row.reason].filter(Boolean).join(' / ')),
    ocr:Object.fromEntries([...groupBy(terminalByOperation.filter(row=>row.operation==='ocr'),
      row=>[cohort(row),row.action ?? (row.round !== undefined ? 'three_frames' : row.field === 'plate' ? 'target' : 'unknown')].join(' / '))
    ].map(([key,rows])=>[key,{...durationSummary(rows.flatMap(r=>r.durationMs === undefined?[]:[r.durationMs])),
      results:countBy(rows,r=>r.reason ?? r.name)}]))};
}
export function buildUsageReport(events:UsageEvent[],measurements:ReviewMeasurement[]=[]){
  const seen = new Set<string>();
  events = events.filter(row => {
    if (!row.eventKey) return true;
    if (seen.has(row.eventKey)) return false;
    seen.add(row.eventKey);
    return true;
  });
  const groups=new Map<string,UsageEvent[]>();
  for(const e of events){const key=visitKey(e);const rows=groups.get(key)??[];rows.push(e);groups.set(key,rows);}
  const reviewNames = new Set(['review_open','review_ready','review_completed','review_close','review_active','step_change']);
  const serviceNames = new Set(['service_result','job_transition','confirmation_committed','command_committed',
    'submission_committed','export_accepted','export_finished','export_job_failed']);
  const operations=Object.fromEntries(operationKinds.map(kind=>[kind,{durations:[] as number[],failed:0,cancelled:0,incomplete:0}])) as Record<OperationKind,{durations:number[];failed:number;cancelled:number;incomplete:number}>;
  const stageTimes=Object.fromEntries(timingNames.map(k=>[k,[] as number[]]));
  const cacheCounts=Object.fromEntries(cacheCountNames.map(k=>[k,0]));
  for(const event of events) if(event.name==='export_stages')
    for(const [name,n] of Object.entries(event.stages??{})) if(stageTimes[name]) stageTimes[name].push(n);
  const visits=[...groups.values()].flatMap(rows=>{
    const opening=rows.find(r=>r.name==='review_open'),close=rows.find(r=>r.name==='review_close');
    const start=Date.parse(opening?.occurredAt??opening?.receivedAt??rows[0].occurredAt??rows[0].receivedAt??'');
    const at=(e:UsageEvent)=>e.elapsedMs??Math.max(0,Date.parse(e.occurredAt??e.receivedAt??'')-start);
    rows.sort((a,b)=>at(a)-at(b));
    const endpoint=(name:string)=>{const r=rows.find(e=>e.name===name);return r&&opening?at(r):null;};
    const end=close?.durationMs??Math.max(0,...rows.map(at).filter(Number.isFinite));
    const steps=Object.fromEntries(reviewSteps.map(step=>[step,0])) as Record<ReviewStep,number>;
    const changes=rows.filter(r=>r.name==='step_change'&&r.step);
    for(let i=0;i<changes.length;i++){const from=at(changes[i]),to=i+1<changes.length?at(changes[i+1]):end;steps[changes[i].step!]+=Math.max(0,to-from);}
    const byOperation=new Map<string,UsageEvent[]>();
    for(const r of rows){
      if(!r.operationId) continue;
      const normalized = r.name.startsWith('operation_') && r.operation ? r
        : r.feature==='submission' && r.action==='authorize' && ['workflow_start','workflow_result'].includes(r.name)
          ? {...r,operation:'submission' as const,name:r.name==='workflow_start'?'operation_start'
            :r.outcome==='success'?'operation_complete':r.outcome==='cancelled'?'operation_cancelled':'operation_failed'}
          : null;
      if (!normalized) continue;
      const records=byOperation.get(r.operationId)??[];
      records.push(normalized);
      byOperation.set(r.operationId,records);
    }
    const spans:Array<[number,number]>=[];
    for(const records of byOperation.values()){
      const first=records.find(r=>r.name==='operation_start'),terminal=records.find(r=>r.name!=='operation_start');
      const kind=(first??terminal)!.operation!,data=operations[kind];
      if(!terminal){data.incomplete++;continue;}
      if(terminal.name==='operation_failed')data.failed++;if(terminal.name==='operation_cancelled')data.cancelled++;
      if(terminal.durationMs!==undefined)data.durations.push(terminal.durationMs);
      if(first&&kind!=='save')spans.push([Math.max(0,at(first)),Math.min(end,at(terminal))]);
      for(const [name,n] of Object.entries(terminal.stages??{}))if(stageTimes[name])stageTimes[name].push(n);
      for(const [name,n] of Object.entries(terminal.cache??{}))if(name in cacheCounts)cacheCounts[name]+=n;
    }
    const hasReview = rows.some(row=>reviewNames.has(row.name));
    if (!hasReview && (!rows[0].visitId || rows.every(row=>serviceNames.has(row.name)))) return [];
    return {eventId:rows[0].eventId,sessionId:rows[0].sessionId,visitId:rows[0].visitId??null,opened:!!opening,closed:!!close,legacy:!rows[0].visitId,startedAt:opening?.occurredAt??opening?.receivedAt??null,
      observedMs:end,activeEstimateMs:rows.filter(r=>r.name==='review_active').reduce((n,r)=>n+(r.durationMs??0),0),stepMs:steps,requestSpanMs:union(spans),
      readyMs:endpoint('review_ready'),confirmedMs:endpoint('review_completed'),exportReadyMs:endpoint('output_ready')??endpoint('export_complete'),queuedMs:endpoint('submission_queued'),
      edits:rows.filter(r=>r.name==='field_edit').map(r=>({field:r.field??'unspecified',method:r.editMethod??'legacy'})),
      legacyAnalysisCalls:rows.filter(r=>r.name==='analysis_complete'&&!r.operation).length,blocked:rows.filter(r=>r.name==='export_blocked').length};
  });
  const latest=new Map<string,ReviewMeasurement>();
  for(const row of measurements){const previous=latest.get(row.eventId);if(row.kind==='confirmed'&&(!previous||row.recordedAt>previous.recordedAt||row.recordedAt===previous.recordedAt&&(row.revision??0)>(previous.revision??0)))latest.set(row.eventId,row);}
  const fieldDiff=Object.fromEntries(comparisonFields.map(field=>[field,{provided:0,unchanged:0,formatOnly:0,changed:0,missingSuggestion:0}]));
  for(const row of latest.values())for(const field of comparisonFields){const diff=(row.payload.comparison as Record<string,unknown>|undefined)?.[field],c=fieldDiff[field];
    if(diff==='missing_suggestion'){c.missingSuggestion++;continue;}if(!['unchanged','format_only','changed'].includes(String(diff)))continue;c.provided++;
    if(diff==='unchanged')c.unchanged++;else if(diff==='format_only')c.formatOnly++;else c.changed++;
  }
  const cases=new Set(visits.filter(v=>v.opened).map(v=>v.eventId));
  const cumulativeCases=[...cases].map(eventId=>{
    const entries=visits.filter(v=>!v.legacy&&v.opened&&v.eventId===eventId);
    const firstStart=Math.min(...entries.map(v=>Date.parse(v.startedAt??'')).filter(Number.isFinite));
    const endpoint=(key:'confirmedMs'|'exportReadyMs'|'queuedMs')=>{
      const times=entries.filter(v=>v[key]!==null).map(v=>Date.parse(v.startedAt!)+v[key]!);
      return times.length&&Number.isFinite(firstStart)?Math.min(...times)-firstStart:null;
    };
    return {eventId,visits:entries.length,activeEstimateMs:entries.reduce((n,v)=>n+v.activeEstimateMs,0),
      observedMs:entries.reduce((n,v)=>n+v.observedMs,0),firstOpenToConfirmedMs:endpoint('confirmedMs'),firstOpenToExportMs:endpoint('exportReadyMs'),firstOpenToQueuedMs:endpoint('queuedMs')};
  }).filter(c=>c.visits);
  return {schemaVersion:4,optimization:buildOptimizationReport(events,durationSummary),rollout:rolloutReport(events,measurements,
      [...groups.values()].flatMap(rows => rows.find(row=>row.name==='review_open') ?? [])),note:'活跃时间为估计；步骤耗时包含阅读与等待；请求区间可与操作重叠，不能相减得到纯人工时间。零修改率不是准确率。',
    summary:{cases:cases.size,visits:visits.filter(v=>!v.legacy&&v.opened).length,reopenedCases:[...cases].filter(id=>visits.filter(v=>!v.legacy&&v.opened&&v.eventId===id).length>1).length,
      unfinishedVisits:visits.filter(v=>!v.legacy&&v.opened&&v.confirmedMs===null&&v.exportReadyMs===null&&v.queuedMs===null).length,
      partialVisits:visits.filter(v=>!v.legacy&&(!v.opened||!v.closed)).length,legacyVisits:visits.filter(v=>v.legacy).length,
      ready:durationSummary(visits.filter(v=>!v.legacy&&v.readyMs!==null).map(v=>v.readyMs!)),
      confirmed:durationSummary(visits.filter(v=>!v.legacy&&v.confirmedMs!==null).map(v=>v.confirmedMs!)),
      exportReady:durationSummary(visits.filter(v=>!v.legacy&&v.exportReadyMs!==null).map(v=>v.exportReadyMs!)),
      queued:durationSummary(visits.filter(v=>!v.legacy&&v.queuedMs!==null).map(v=>v.queuedMs!))},
    operations:Object.fromEntries(operationKinds.map(kind=>{const {durations,...counts}=operations[kind];return [kind,{...durationSummary(durations),...counts}];})),
    stages:Object.fromEntries(Object.entries(stageTimes).map(([name,values])=>[name,durationSummary(values)])),cacheCounts,
    steps:Object.fromEntries(reviewSteps.map(step=>[step,durationSummary(visits.filter(v=>!v.legacy&&v.opened&&v.closed&&v.stepMs[step]>0).map(v=>v.stepMs[step]))])),
    snapshots:{analysis:measurements.filter(m=>m.kind==='analysis').length,confirmedCases:latest.size,
      fieldDiff:Object.fromEntries(Object.entries(fieldDiff).map(([field,c])=>[field,{...c,zeroEditRate:c.provided?c.unchanged/c.provided:null,contentPreservedRate:c.provided?(c.unchanged+c.formatOnly)/c.provided:null}]))},visits,cumulativeCases};
}
export function usageMarkdown(report:ReturnType<typeof buildUsageReport>){
  const seconds=(n:number|null)=>n===null?'暂无':(n/1000).toFixed(1)+' 秒';
  const {cohorts,confirmationAttribution,committedOutcomes}=report.rollout;
  const lineCounts = (values: Record<string,number>) => Object.entries(values).map(([k,n])=>`${k} ${n}`).join('、');
  const rollout = [
    '## 客户端与试用开关',
    '| 版本 / 来源 / 开关 | 访问 | 可切案 P50 | 开案至忽略后的下一案 P50 | 确认到成品 P90 | 访问结局 |',
    '| --- | ---: | --- | --- | --- | --- |',
    ...Object.entries(cohorts).map(([key,c])=>`| ${key} | ${c.visits} | ${seconds(c.interactive.p50Ms)} | ${seconds(c.ignoreToNext.p50Ms)} | ${seconds(c.confirmToPreview.p90Ms)} | ${lineCounts(c.outcomes)} |`),
    '',
    '| 版本 / 来源 / 开关 | 确认案件 | 找到同访问同版本的前端确认 | 匹配率 |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(confirmationAttribution.cohorts).map(([key,c])=>`| ${key} | ${c.committedCases} | ${c.matchedCases} | ${(100*c.rate).toFixed(1)}% |`),
    '',
    `未带新版来源的快照覆盖 ${confirmationAttribution.historicalCases} 个案件，同期前端确认记录按案件匹配 ${confirmationAttribution.historicalMatchedCases} 个。开关位从低到高为切案、车牌、行为选择、后台导出。`,
    '',
    `服务端已落地操作 · ${lineCounts(committedOutcomes) || '暂无'}`,
  ].join('\n');
  const measurement = report.optimization;
  const { submissionFunnel, jobPhaseTimes } = measurement;
  const coverage = [
    '## 功能埋点覆盖',
    '',
    '| 功能 | 查看 | 显式操作 | 前端记录 | 有记录的会话 | 请求成功 | 请求失败或阻塞 | 已落地业务记录 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...measurement.coverage.map(row=>`| ${row.label} | ${row.views} | ${row.interactions} | ${row.browserEvents} | ${row.clientSessions} | ${row.serviceOutcomes.success??0} | ${(row.serviceOutcomes.failed??0)+(row.serviceOutcomes.blocked??0)} | ${row.recordedBusinessEvents} |`),
    '',
    '前端记录包括查看、操作和结果。同一次操作可能产生多层记录。零条表示本期没有观测到该类记录。各动作、结果分类、样本量和 P50/P90 见 JSON。',
    '',
    `导入结果 · 发起 ${measurement.imports.attempts} 批，完成 ${measurement.imports.completed} 批，取消 ${measurement.imports.cancelled} 批。已匹配 ${measurement.imports.matched} 张，未匹配 ${measurement.imports.unmatched} 张。`,
    `提交授权 · 发起 ${measurement.authorizations.attempts} 次，确认入队 ${measurement.authorizations.succeeded} 次，失败 ${measurement.authorizations.failed} 次。需人工改选类别 ${measurement.authorizations.categoryOverrides} 个。`,
    `提交任务 · 本期观察到 ${submissionFunnel.entered} 个新入队，${submissionFunnel.submitted} 个提交成功，${submissionFunnel.audited} 个找到对应审核结果（${lineCounts(submissionFunnel.auditResults)||'暂无'}）。另有 ${submissionFunnel.unlinkedAudits} 个同步任务的审核结果未匹配本期的提交成功记录。`,
    `导出作业耗时 P90 ${seconds(measurement.exportTime.p90Ms)}（${measurement.exportTime.count} 个）。提交成功到审核结果 P90 ${seconds(measurement.auditTime.p90Ms)}（${measurement.auditTime.count} 个）。`,
    `登录诊断 · ${lineCounts(measurement.loginResults)||'暂无'}`,
    `后台审核查询 · ${lineCounts(measurement.automaticReview.outcomes)||'暂无'}。尝试核对 ${measurement.automaticReview.checked} 案次，更新 ${measurement.automaticReview.updated} 案次。`,
    `任务最新观测状态 · ${lineCounts(measurement.jobStates)||'暂无'}`,
    `任务失败原因 · ${lineCounts(measurement.jobFailureReasons)||'暂无'}`,
    `确认和导出常见阻塞 · ${lineCounts(measurement.blockers)||'暂无'}`,
    `前端已报告丢失 ${measurement.droppedBrowserEvents} 条。关闭或中断时仍可能有未送达记录。`,
    ...(Object.keys(jobPhaseTimes).length ? [
      '', '| 任务 / 操作 / 触发方式 / 阶段 | 完整样本 | P50 | P90 |',
      '| --- | ---: | ---: | ---: |',
      ...Object.entries(jobPhaseTimes).map(([phase,time])=>`| ${phase} | ${time.count} | ${seconds(time.p50Ms)} | ${seconds(time.p90Ms)} |`),
      '', '耗时来自同一任务的相邻状态变化。预约排队时间包含计划等待。跨统计区间的任务可能只有部分状态记录。',
    ] : []),
  ].join('\n');
  const labels:Record<OperationKind,string>={context:'地点与方向',ocr:'车牌 OCR',ai:'AI 研判',save:'保存',export:'导出',submission:'提交入队'};
  return '# 证据台使用基线\n\n'+report.note+'\n\n'+
    `案件 ${report.summary.cases}，新格式访问 ${report.summary.visits}，重复打开案件 ${report.summary.reopenedCases}。未完成访问 ${report.summary.unfinishedVisits}，缺少打开／关闭记录 ${report.summary.partialVisits}。旧格式会话分组 ${report.summary.legacyVisits}，无法可靠拆分每次打开，不用于新的分步效率结论。\n\n`+
    '| 请求 | 次数 | P50 | P90 | 失败 | 取消 | 未结束 |\n| --- | ---: | --- | --- | ---: | ---: | ---: |\n'+
    operationKinds.map(kind=>{const s=report.operations[kind];return `| ${labels[kind]} | ${s.count} | ${seconds(s.p50Ms)} | ${seconds(s.p90Ms)} | ${s.failed} | ${s.cancelled} | ${s.incomplete} |`;}).join('\n')+
    '\n\n| 从本次打开到 | 样本数 | P50 | P90 |\n| --- | ---: | --- | --- |\n'+
    (['ready','confirmed','exportReady','queued'] as const).map((k,i)=>{const s=report.summary[k];return `| ${['证据图就绪','研判保存成功','导出就绪','入队成功'][i]} | ${s.count} | ${seconds(s.p50Ms)} | ${seconds(s.p90Ms)} |`;}).join('\n')+
    '\n\n'+coverage+'\n\n'+rollout+'\n\n| 字段 | 有建议且最终确认 | 未修改 | 仅格式变化 | 内容变化 | 无建议 |\n| --- | ---: | ---: | ---: | ---: | ---: |\n'+
    comparisonFields.map(field=>{const s=report.snapshots.fieldDiff[field];return `| ${field} | ${s.provided} | ${s.unchanged} | ${s.formatOnly} | ${s.changed} | ${s.missingSuggestion} |`;}).join('\n')+
    '\n\n字段差分仅来自新增的成功确认快照，每案件取最新确认；旧案件没有快照时不补造记录。这些值衡量修改负担，不能证明识别正确。完整阶段耗时、缓存计数和逐次访问见同名 JSON。\n';
}
