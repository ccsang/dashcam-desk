import {buildUsageReport,usageMarkdown} from '../lib/telemetry/report.ts';
import {usageFeatures,type UsageEvent} from '../lib/telemetry/schema.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';import {parseTelemetry,recordTelemetry} from '../lib/telemetry/local.ts';import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
void test('telemetry permits measurement fields only and drops content, keys and arbitrary stage names',()=>{
 const value=parseTelemetry({name:'field_edit',eventId:'event',sessionId:'session',field:'plate',value:'private plate',apiKey:'secret',durationMs:12.3,stages:{total:50,secret:123}});
 assert.deepEqual(value,{name:'field_edit',eventId:'event',sessionId:'session',field:'plate',durationMs:12,stages:{total:50}});
 assert.throws(()=>parseTelemetry({name:'arbitrary',eventId:'event',sessionId:'s'}));assert.throws(()=>parseTelemetry({name:'review_open',eventId:'../path',sessionId:'s'}));
});
void test('local telemetry persists server timestamp and safe schema',async()=>{const root=await mkdtemp(join(tmpdir(),'usage-test-'));try{await recordTelemetry({name:'review_open',eventId:'e',sessionId:'s'},root);const files=await readdir(root);const row=JSON.parse(await readFile(join(root,files[0]),'utf8'));assert.equal(row.schemaVersion,1);assert.ok(row.receivedAt);assert.equal(row.eventId,'e');}finally{await rm(root,{recursive:true,force:true});}});

void test('rollout attribution uses the committed visit and version without double-counting a replay', () => {
  const scope = {eventId:'case-1', sessionId:'session-1', visitId:'visit-1', source:'workbench' as const, featureBits:15, clientVersion:'desk-2026.12.1'};
  const next = {...scope,eventId:'case-2',visitId:'visit-2'};
  const committedAt = '2026-12-01T01:04:22.000Z';
  const report = buildUsageReport([
    {...scope,name:'review_open',elapsedMs:0},
    {...scope,name:'review_interactive',elapsedMs:20},
    {...scope,name:'command_committed',commandId:'command-1',action:'ignore'},
    {...scope,name:'command_committed',commandId:'command-1',action:'ignore'},
    {...next,name:'review_open',elapsedMs:0},
    {...next,name:'navigation_ready',previousVisitId:scope.visitId,durationMs:480},
    {...next,name:'review_completed',elapsedMs:100,revision:3},
    {...next,name:'output_ready',elapsedMs:110,revision:1},
    {...next,name:'output_ready',elapsedMs:240,revision:3},
    {...next,name:'operation_failed',operation:'ocr',action:'target',reason:'unavailable',operationId:'read-1'},
  ],[
    {id:'1',eventId:next.eventId,kind:'confirmed',recordedAt:committedAt,revision:3,payload:{usage:next}},
    {id:'2',eventId:'case-3',kind:'confirmed',recordedAt:committedAt,revision:3,payload:{usage:next}},
    {id:'3',eventId:'historic-case',kind:'confirmed',recordedAt:committedAt,revision:1,payload:{}},
  ]);
  const label = 'desk-2026.12.1 / workbench / 15';
  assert.deepEqual(report.rollout.confirmationAttribution.cohorts[label],{committedCases:2,matchedCases:1,rate:.5});
  assert.equal(report.rollout.confirmationAttribution.historicalCases,1);
  assert.equal(report.rollout.committedOutcomes['command_committed/ignore'],1);
  assert.equal(report.rollout.cohorts[label].ignoreToNext.p50Ms,480);
  assert.equal(report.rollout.cohorts[label].confirmToPreview.p90Ms,140);
  assert.equal(report.rollout.ocr[label+' / target'].results.unavailable,1);
});

void test('mixed batches reject bad events and keep only approved telemetry fields', async () => {
  const root = await mkdtemp(join(tmpdir(),'usage-batch-test-'));
  try {
    const submitted = {
      name:'job_transition',eventId:'synthetic-case',sessionId:'local-server',feature:'submission',action:'status',
      commandId:'901bd462-0449-493c-90f6-c4344537bf79',relatedCommandId:'5aaaebea-f245-4a05-a99e-e444b3fb6df9',
      occurredAt:new Date().toISOString(),taskState:'rejected',issues:['case-road','Synthetic address'],
      counts:{selected:1,location:'Synthetic address',category_overrides:-3},
      plate:'TEST-PLATE',failureReason:'Synthetic address',token:'synthetic-token',
      path:'/tmp/private-synthetic-file',receipt:'synthetic-receipt',
    };
    const stats = await recordTelemetry({events:[submitted,{...submitted,eventId:'../bad-id'}]},root);
    assert.deepEqual(stats,{accepted:1,rejected:1});
    const [file] = await readdir(root);
    const raw = await readFile(join(root,file),'utf8');
    const row = JSON.parse(raw);
    assert.equal(row.schemaVersion,3);
    assert.equal(row.occurredAt,submitted.occurredAt);
    assert.equal(row.relatedCommandId,submitted.relatedCommandId);
    assert.deepEqual(row.counts,{selected:1});
    assert.deepEqual(row.issues,['case-road']);
    assert.doesNotMatch(raw,/TEST-PLATE|Synthetic address|synthetic-token|private-synthetic-file|synthetic-receipt/);
    assert.equal(parseTelemetry({...submitted,relatedCommandId:'01234567890123456789012345678901/'}).relatedCommandId,undefined);
    await assert.rejects(recordTelemetry({events:Array(65).fill(submitted)},root),/批次/);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

void test('report separates service, user and durable observations and joins audits by original job and material', () => {
  const base = {eventId:'case-private',sessionId:'session-private'};
  const timestamp = (ms: number) => new Date(Date.UTC(2026,11,1,0,0,0,ms)).toISOString();
  const submit = (ms: number, taskState: UsageEvent['taskState'], previousState?: UsageEvent['taskState']): UsageEvent => ({
    ...base,name:'job_transition',feature:'submission',action:'submit',commandId:'job-private',trigger:'manual',
    occurredAt:timestamp(ms),taskState,previousState,materialHash:'f'.repeat(64),
    ...(taskState==='auth_required'?{reason:'auth'}:{}),
  });
  const audit: UsageEvent = {
    ...base,name:'job_transition',feature:'submission',action:'status',commandId:'sync-private',
    relatedCommandId:'job-private',taskState:'approved',trigger:'automatic',occurredAt:timestamp(2500),materialHash:'f'.repeat(64),
  };
  const entry: UsageEvent = {...submit(0,'auth_required'),name:'submission_committed'};
  const interaction: UsageEvent = {...base,name:'feature_interaction',feature:'behavior',action:'clear',eventKey:'event-private'};
  const report = buildUsageReport([
    interaction,interaction,entry,entry,
    {...base,name:'feature_interaction',feature:'review_save',action:'select',issues:['case-plate']},
    {...base,name:'export_blocked',outcome:'blocked',issues:['case-road']},
    {...base,name:'workflow_start',feature:'submission',action:'authorize',operationId:'attempt-private'},
    {...base,name:'workflow_result',feature:'submission',action:'authorize',operationId:'attempt-private',outcome:'success',durationMs:153},
    {...base,name:'service_result',feature:'login',action:'session_check',taskState:'missing',outcome:'blocked',reason:'missing',durationMs:6},
    submit(0,'auth_required'),submit(500,'queued','auth_required'),submit(600,'uploading','queued'),
    submit(800,'queued','uploading'),submit(900,'uploading','queued'),submit(1200,'submitting','uploading'),
    {...submit(1300,'succeeded','submitting'),durationMs:1300},
    audit,{...audit,commandId:'sync-other',occurredAt:timestamp(2700)},
    {...audit,commandId:'sync-wrong-material',taskState:'rejected',materialHash:'a'.repeat(64)},
    {...audit,commandId:'sync-wrong-case',eventId:'wrong-case-private'},
  ]);
  const { optimization } = report;
  assert.equal(optimization.coverage.length,Object.keys(usageFeatures).length);
  const login = optimization.coverage.find(row=>row.feature==='login')!;
  assert.equal(login.browserEvents,0);
  assert.equal(login.serviceOutcomes.blocked,1);
  assert.equal(optimization.coverage.find(row=>row.feature==='behavior')?.interactions,1);
  assert.deepEqual({...optimization.blockers},{'case-road':1});
  assert.equal(optimization.authorizations.succeeded,1);
  assert.equal(report.operations.submission.p90Ms,153);
  assert.equal(report.summary.visits,0);
  assert.equal(report.summary.legacyVisits,0);
  assert.equal(optimization.jobPhaseTimes['submission/submit/manual/auth_required'].p90Ms,500);
  assert.deepEqual(optimization.jobPhaseTimes['submission/submit/manual/uploading'],{
    count:2,totalMs:500,p50Ms:200,p90Ms:300,
  });
  assert.deepEqual({...optimization.submissionFunnel,auditResults:{...optimization.submissionFunnel.auditResults}},{
    entered:1,submitted:1,audited:1,unlinkedAudits:2,auditResults:{approved:1},
  });
  assert.equal(optimization.auditTime.p50Ms,1200);
  assert.doesNotMatch(JSON.stringify(optimization)+usageMarkdown(report),/case-private|session-private|sync-private|job-private/);
});
