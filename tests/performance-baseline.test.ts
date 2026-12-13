import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildUsageReport} from '../lib/telemetry/report.ts';
import {parseTelemetry} from '../lib/telemetry/local.ts';
import {projectAnalysis,confirmedMeasurement,compareSuggestions} from '../lib/telemetry/snapshots.ts';
import {emptyLabels,evaluateSamples,parseLabels} from '../lib/evaluation/benchmark.ts';
import type {UsageEvent} from '../lib/telemetry/schema.ts';
import type {ReviewRecord} from '../lib/review/document.ts';

void test('reports evidence readiness and server export stages without counting a second export', () => {
 const base={eventId:'case',sessionId:'session',visitId:'visit',receivedAt:'2026-11-11T00:00:00Z'};
 const report=buildUsageReport([
  {...base,name:'review_open',elapsedMs:0},
  {...base,name:'review_ready',elapsedMs:1200},
  {...base,name:'operation_start',operation:'export',operationId:'one',elapsedMs:2000},
  {...base,name:'operation_complete',operation:'export',operationId:'one',elapsedMs:5000,durationMs:3000},
  {...base,name:'export_stages',sessionId:'local-server',stages:{exportVideo:2100,exportEvidence:400,exportMaterialCopy:300}},
 ]);
 assert.equal(report.summary.ready.p50Ms,1200);
 assert.equal(report.operations.export.count,1);
 assert.equal(report.stages.exportVideo.p50Ms,2100);
 assert.equal(report.stages.exportEvidence.p50Ms,400);
});

void test('measurements preserve visit attribution, reject content and distinguish repeats, overlapping waits and unfinished work',()=>{
 const row=(name:string,elapsedMs:number,data:Partial<UsageEvent>={}):UsageEvent=>({name,eventId:'case',sessionId:'s',visitId:'v',elapsedMs,receivedAt:new Date(100000+elapsedMs).toISOString(),...data});
 const events=[row('review_open',0),row('step_change',0,{step:'evidence'}),row('operation_start',10,{operation:'context',operationId:'a'}),row('operation_start',20,{operation:'ocr',operationId:'b'}),
  row('operation_complete',50,{operation:'context',operationId:'a',durationMs:40}),row('operation_complete',70,{operation:'ocr',operationId:'b',durationMs:50,stages:{visionOcr:40}}),
  row('step_change',80,{step:'plate'}),row('review_completed',100,{revision:3}),row('review_completed',120,{revision:3}),row('review_close',140,{durationMs:140}),
  row('review_open',0,{visitId:'v2'}),row('operation_start',10,{visitId:'v2',operation:'ai',operationId:'c'}),row('review_close',50,{visitId:'v2',durationMs:50})];
 const report=buildUsageReport(events.reverse());
 const first=report.visits.find(v=>v.visitId==='v')!;
 assert.equal(first.requestSpanMs,60);assert.equal(first.stepMs.evidence,80);assert.equal(first.stepMs.plate,60);
 assert.equal(report.summary.confirmed.count,1);assert.equal(report.summary.confirmed.p50Ms,100);assert.equal(report.summary.reopenedCases,1);
 assert.equal(report.summary.unfinishedVisits,1);assert.equal(report.operations.ai.incomplete,1);assert.equal(report.stages.visionOcr.p50Ms,40);
 assert.equal(report.cumulativeCases[0].visits,2);assert.equal(report.cumulativeCases[0].firstOpenToConfirmedMs,100);
 const safe=parseTelemetry({...row('operation_complete',50,{operation:'ocr',operationId:'b'}),value:'private',apiKey:'secret',cache:{visionHits:3,private:4}});
 assert.equal(safe.value,undefined);assert.deepEqual(safe.cache,{visionHits:3});assert.equal(safe.visitId,'v');
});
void test('legacy records cannot manufacture new visit timing; missing proposals and formatting do not become accuracy hits',()=>{
 const legacy=buildUsageReport([{name:'review_open',eventId:'c',sessionId:'s',receivedAt:new Date(0).toISOString()},
  {name:'review_completed',eventId:'c',sessionId:'s',receivedAt:new Date(100).toISOString()}]);
 assert.equal(legacy.summary.confirmed.count,0);assert.equal(legacy.summary.visits,0);
 const comparison=compareSuggestions({plate:'粤B·12345',road:'原路'},{plate:'粤B12345',road:'改路',violationType:'手填行为'});
 assert.equal(comparison.plate,'format_only');assert.equal(comparison.road,'changed');assert.equal(comparison.violationType,'missing_suggestion');
 const a=projectAnalysis({analyzedAt:'now',apiKey:'secret',aiMedia:{proxy:{path:'/private'}},plates:[{text:'粤B12345',confidence:.99,bbox:{x:.1,y:.1,width:.1,height:.1}}],cloudJudgment:{status:'insufficient',apiKey:'secret'}});
 assert.ok(!JSON.stringify(a).includes('secret'));assert.ok(!JSON.stringify(a).includes('/private'));
 const r={eventId:'c',revision:1,updatedAt:new Date(0).toISOString(),draft:{sourceKey:'s',fields:{plate:'粤B12345',road:'x'},evidence:[],analysis:{evidenceKey:'obsolete',plates:[{text:'粤B12345'}]}}} as unknown as ReviewRecord;
 assert.equal((confirmedMeasurement(r).payload.comparison as Record<string,string>).plate,'missing_suggestion');
});
void test('unknown labels never count as correct; negative cases, insufficient evidence and over-refusal remain distinct',()=>{
 const prediction=projectAnalysis({plates:[{text:'粤B12345',confidence:.99},{text:'粤B12345',confidence:.8}],cloudJudgment:{status:'insufficient'}});
 const sample={id:'one',groupKey:'g',split:'development' as const,prediction,labels:emptyLabels()};
 assert.equal(evaluateSamples([sample]).metrics.plateTop1.labeled,0);assert.equal(evaluateSamples([sample]).metrics.plateTop1.accuracy,null);assert.equal(evaluateSamples([sample]).annotatedSamples,0);
 const labels={...emptyLabels(),annotatedBy:'tester',annotatedAt:'2026-10-14T00:00:00Z',plate:{readable:true,text:'粤B54321'},behavior:{status:'no-event' as const,phenomenonId:null}};
 const result=evaluateSamples([{...sample,labels}]);
 assert.equal(result.highConfidence.predicted,1);assert.equal(result.highConfidence.wrong,1);
 assert.equal(result.refusal.normalLabeled,1);assert.equal(result.refusal.normalCorrect,0);assert.equal(result.refusal.overRefused,1);
 const insufficient=evaluateSamples([{...sample,labels:{...labels,behavior:{status:'insufficient',phenomenonId:null}}}]);
 assert.equal(insufficient.refusal.correct,1);assert.equal(insufficient.refusal.normalLabeled,0);
 assert.throws(()=>parseLabels({...labels,annotatedBy:null}),/标注人/);
 assert.throws(()=>evaluateSamples([sample,{...sample,id:'two',split:'validation'}]),/共享素材/);
 assert.throws(()=>evaluateSamples([sample,sample]),/重复样本/);
 const unrelated=evaluateSamples([{...sample,labels:{...labels,identity:['same','same','same']}}]);
 assert.equal(unrelated.metrics.identity.labeled,0);assert.equal(unrelated.mismatchedIdentityScope,1);
});
