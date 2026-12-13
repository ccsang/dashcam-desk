import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCloudJudgment,applyIdentityAudit} from '../lib/recognition/cloud-judgment.ts';
import {currentCloudJudgment,cloudEvidenceSuggestions} from '../lib/review/cloud-current.ts';
const context={target:{plate:'粤BAT3360',videoId:'v',fingerprint:'f',offsetSeconds:12,bbox:{x:.2,y:.3,width:.1,height:.1}},eventTime:'2026-09-07T01:22:57Z',startSeconds:5,durationSeconds:20,phenomena:['none','lane-change']};
const result={status:'supported',phenomenonId:'lane-change',explanation:'疑似变道',processComplete:true,missing:[],observations:[2,8,15].map(seconds=>({seconds,fact:'目标与标线可见',targetVisible:true,roadVisible:true}))};
const payload=(r:unknown)=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(r)}]}}],usageMetadata:{promptTokenCount:8000,candidatesTokenCount:1000,thoughtsTokenCount:2000}});
void test('cloud evidence keeps source binding, usage and rejects stale context',()=>{
 const j=parseCloudJudgment(payload(result),context,new Date('2026-09-08'));
 assert.equal(j.usage.estimatedUsd,.01725);
 const videos=[{id:'v',fingerprint:'f',startTime:'2026-09-07T01:22:40Z',durationSeconds:60}];
 assert.equal(currentCloudJudgment(j,'粤B·AT3360',context.eventTime,videos),j);
 assert.equal(currentCloudJudgment(j,'粤D12345',context.eventTime,videos),undefined);
 assert.equal(currentCloudJudgment(j,context.target.plate,'2026-09-07T01:22:58Z',videos),undefined);
 assert.equal(currentCloudJudgment(j,context.target.plate,context.eventTime,[{...videos[0],fingerprint:'changed'}]),undefined);
 const frames=cloudEvidenceSuggestions(j,context.target.plate,context.eventTime,videos);
 assert.deepEqual(frames.map(f=>f.offsetSeconds),[7,13,20]);assert.ok(frames.every(f=>!f.manualConfirmed&&!f.plateReadable));
});
void test('unsupported references cannot become supported behavior',()=>{
 assert.equal(parseCloudJudgment(payload({...result,missing:['标线不清楚']}),context).status,'insufficient');
 assert.equal(parseCloudJudgment(payload({...result,observations:result.observations.slice(0,2)}),context).status,'insufficient');
 for(const seconds of [-1,20,NaN])assert.throws(()=>parseCloudJudgment(payload({...result,observations:[{...result.observations[0],seconds}]}),context));
 assert.throws(()=>parseCloudJudgment(payload({...result,observations:[result.observations[0],result.observations[0]]}),context));
 assert.throws(()=>parseCloudJudgment({...payload(result),candidates:[{finishReason:'MAX_TOKENS'}]},context));
 const p=payload(result);delete (p as {usageMetadata?:unknown}).usageMetadata;
 assert.equal(parseCloudJudgment(p,context).usage.estimatedUsd,null);
});

void test('a negative conclusion is not trusted when cited images belong to another or uncertain vehicle',()=>{
 const original=parseCloudJudgment(payload({...result,status:'no-event',phenomenonId:'none'}),context,new Date('2026-09-08'));
 for(const matchesTarget of [false,null]){
  const checks=[0,1,2].map(observationIndex=>({observationIndex,matchesTarget:observationIndex===2?matchesTarget:true,supportsFact:true,reason:'后段身份无法确定'}));
  const audited=applyIdentityAudit(original,payload({checks}),[0,1,2]);
  assert.equal(audited.status,'insufficient');assert.equal(audited.processComplete,false);assert.equal(audited.missing.length,1);assert.match(audited.explanation,/未通过/);assert.equal(audited.initialExplanation,original.explanation);assert.match(audited.observations[2].fact,/未通过/);
  assert.equal(audited.usage.inputTokens,16000);
 }
 assert.throws(()=>applyIdentityAudit(original,payload({checks:[]}),[0,1,2]));
 const checks=[0,1,2].map(observationIndex=>({observationIndex,matchesTarget:true,supportsFact:null,reason:'单帧无法证明连续动作'}));
 assert.equal(applyIdentityAudit(original,payload({checks}),[0,1,2]).status,'insufficient');
});
void test('road audit rejects dashed claims contradicted by solid-dashed evidence and removes misleading facts',()=>{
 const original=parseCloudJudgment(payload({...result,status:'no-event',phenomenonId:'none'}),context);
 const checks=[0,1,2].map(observationIndex=>({observationIndex,matchesTarget:true,supportsFact:true,leftEvidence:'两条并行线，一条连续一条间断',rightEvidence:'右边界间断',leftMarking:'solid-dashed',rightMarking:'dashed',crossing:'unknown',roadClaimSupported:false,reason:'目标侧存在实虚线组合，不能声称两侧均为虚线或全程正常'}));
 const audited=applyIdentityAudit(original,payload({checks}),[0,1,2],true);
 assert.equal(audited.status,'insufficient');assert.equal(audited.processComplete,false);
 assert.ok(audited.observations.every(o=>!o.roadVisible&&o.fact.startsWith('未通过核验')));
 assert.throws(()=>applyIdentityAudit(original,payload({checks:checks.map(c=>({...c,leftMarking:'invented'}))}),[0,1,2],true));
 assert.throws(()=>applyIdentityAudit(original,payload({checks:checks.map(c=>({...c,roadClaimSupported:undefined}))}),[0,1,2],true));
 const downgraded={...original,status:'insufficient' as const,missing:['目标中断']};
 assert.equal(applyIdentityAudit(downgraded,payload({checks:checks.map(c=>({...c,roadClaimSupported:true}))}),[0,1,2],true).status,'insufficient');
});

void test('unknown road boundaries override an overconfident audit flag',()=>{
 const original=parseCloudJudgment(payload(result),context);
 const checks=[0,1,2].map(observationIndex=>({observationIndex,matchesTarget:true,supportsFact:true,leftMarking:'dashed',rightMarking:'unknown',crossing:'none',roadClaimSupported:true,leftEvidence:'left visible',rightEvidence:'occluded',reason:'正常'}));
 const audited=applyIdentityAudit(original,payload({checks}),[0,1,2],true);
 assert.equal(audited.status,'insufficient');assert.ok(audited.observations.every(o=>!o.roadVisible));
});
