import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {evidenceAnalysisKey,selectedAnalysisIssue,confirmedAnalysisPlate} from '../lib/review/evidence-analysis.ts';
import {currentCloudJudgment} from '../lib/review/cloud-current.ts';
import {analyzeSelectedEvidence,type EventAnalysisInput,type VisionResult} from '../lib/recognition/event-analyzer.ts';
import {judgeCloudEvidence} from '../lib/recognition/cloud-judgment.ts';
import {assessEvent} from '../lib/review/event-assessment.ts';
import {cachedOcr,type OcrCacheStats} from '../lib/recognition/ocr-cache.ts';
import type {EvidenceSelection} from '../lib/review/evidence.ts';
const video={id:'v',fingerprint:'fp',startTime:'2026-10-12T00:00:00Z',durationSeconds:4,path:''};
const frames=():EvidenceSelection[]=>['before','during','after'].map((role,i)=>({role:role as EvidenceSelection['role'],videoId:'v',sourceFingerprint:'fp',offsetSeconds:1+i/30,manualConfirmed:true,plateReadable:i===1}));
void test('confirmed photos precede OCR, confirmed plate precedes cloud; no minimum time gap',()=>{
 const f=frames();assert.equal(selectedAnalysisIssue(f,[video]),null);
 assert.match(selectedAnalysisIssue(f.map(x=>({...x,manualConfirmed:false})),[video])!,/确认三张/);
 assert.match(selectedAnalysisIssue(f,[video],'粤B12345',false)!,/确认目标车牌/);
 assert.equal(selectedAnalysisIssue(f,[video],'粤B12345',true),null);
 assert.match(selectedAnalysisIssue(f.map(x=>({...x,sourceFingerprint:'old'})),[video])!,/变化/);
 const scope={evidenceKey:evidenceAnalysisKey(f),confirmedPlate:'粤B·12345'};
 assert.equal(confirmedAnalysisPlate(scope,f,'粤B12345'),true);
 assert.equal(confirmedAnalysisPlate(scope,f,'粤B54321'),false);
 assert.equal(confirmedAnalysisPlate(scope,f.map((x,i)=>i===2?{...x,offsetSeconds:2}:x),'粤B12345'),false);
 assert.equal(evidenceAnalysisKey([...f].reverse()),evidenceAnalysisKey(f));
});
void test('selected-frame cloud sends exactly three JPEGs and the target, rejects invented times and stale evidence',async()=>{
 const originalFetch=globalThis.fetch,originalKey=process.env.GEMINI_API_KEY;
 process.env.GEMINI_API_KEY='isolated-test-key';
 const f=frames();const times=[0,1/30,2/30];
 const input={frames:times.map((seconds,i)=>({role:['before','during','after'][i],seconds,jpeg:Buffer.from('fixture'+i)})),target:{plate:'粤B12345',videoId:'v',fingerprint:'fp',offsetSeconds:1+1/30,bbox:{x:0,y:0,width:1,height:1}},eventTime:new Date(Date.parse(video.startTime)+(1+1/30)*1000).toISOString(),startSeconds:1,durationSeconds:2/30+.001,phenomena:['none','emergency-lane'],evidenceKey:evidenceAnalysisKey(f)};
 let body:{contents:Array<{parts:Array<{text?:string;inline_data?:{mime_type:string}}>}>}={contents:[]};const requests:Array<typeof body>=[];let invented=false;let roadSupported=true;
 globalThis.fetch=async(_url,options)=>{
   assert.equal(typeof options?.body,'string');body=JSON.parse(options!.body as string);requests.push(body);
   if(body.contents[0].parts[0].text!.startsWith('独立复核'))return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({checks:[0,1,2].map(observationIndex=>({observationIndex,matchesTarget:true,supportsFact:true,reason:'原图核对',leftEvidence:'左侧实线位置清楚',rightEvidence:'右侧实线位置清楚',leftMarking:'solid',rightMarking:'solid',crossing:'none',roadClaimSupported:roadSupported}))})}]}}]}),{status:200});
   return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({status:'supported',phenomenonId:'emergency-lane',explanation:'目标疑似占用应急车道',processComplete:true,missing:[],observations:times.map((seconds,i)=>({seconds:invented&&i===1?seconds+.001:seconds,fact:'目标和道路可见',targetVisible:true,roadVisible:true}))})}]}}]}),{status:200});
 };
 try {
   const rounds:Array<{phase:string;status:string}>=[];
   const judgment=await judgeCloudEvidence(input,(phase,result)=>rounds.push({phase,status:result.status}));
   assert.equal(judgment.status,'supported');
   assert.equal(requests.length,2);
   assert.deepEqual(rounds.map(r=>r.phase),['initial','audited']);
   assert.ok(requests.every(request=>request.contents[0].parts.filter(p=>p.inline_data).length===3));
   const parts=body.contents[0].parts;
   assert.deepEqual(parts.filter(p=>p.inline_data).map(p=>p.inline_data!.mime_type),['image/jpeg','image/jpeg','image/jpeg']);
   assert.match(parts[0].text!,/粤B12345/);assert.match(parts[0].text!,/不推测静态图/);
   assert.equal(currentCloudJudgment(judgment,'粤B·12345',input.eventTime,[video],f),judgment);
   assert.equal(currentCloudJudgment(judgment,'粤B12345',input.eventTime,[video],f.map((x,i)=>i===0?{...x,offsetSeconds:.5}:x)),undefined);
   assert.equal(currentCloudJudgment(judgment,'粤B12345',input.eventTime,[video],f.map(x=>({...x,manualConfirmed:false}))),undefined);
   roadSupported=false;assert.equal((await judgeCloudEvidence(input)).status,'insufficient');
   invented=true;await assert.rejects(judgeCloudEvidence(input),/未选择的画面/);
 }finally{globalThis.fetch=originalFetch;if(originalKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=originalKey;}
});
void test('real decoder OCR reads only three chosen frames, keeps multiple cars, caches repeats and rejects duplicate decoded frames',async()=>{
 const root=await mkdtemp(join(tmpdir(),'selected-evidence-test-'));
 const oldCache=process.env.LOCAL_MEDIA_CACHE_DIR;process.env.LOCAL_MEDIA_CACHE_DIR=join(root,'media-cache');
 try {
   const path=join(root,'clip.mp4');
   execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc=size=640x360:rate=30','-t','4','-c:v','libx264','-pix_fmt','yuv420p',path]);
   const input:EventAnalysisInput={photoPath:join(root,'unused.jpg'),videoPath:path,eventTime:video.startTime,eventOffsetSeconds:1,videoDurationSeconds:4,contextVideos:[{...video,path}],evidence:frames(),enableAi:false};
   let calls=0;const batches:number[]=[];
   const recognize=async(paths:string[],engine:string,_script:string,_binary:string,onStats?:(s:OcrCacheStats)=>void)=>cachedOcr<VisionResult>(paths,engine,join(root,'ocr'),async missing=>{
     calls++;batches.push(missing.length);
     return missing.map(path=>({path,observations:[{text:'粤B12345',confidence:.99,box:{x:.2,y:.65,width:.1,height:.03}},{text:'粤B54321',confidence:.98,box:{x:.6,y:.65,width:.1,height:.03}}]}));
   },onStats);
   const first=await analyzeSelectedEvidence(input,undefined,recognize);
   assert.ok(first.plates.length);assert.ok(first.plates.some(p=>p.text==='粤B·54321'));
   assert.deepEqual([...new Set(first.plates.map(p=>p.frameOffsetSeconds))],frames().map(f=>f.offsetSeconds));
   assert.ok(first.plates.every(p=>p.sourceFingerprint==='fp'&&p.sourceVideoId==='v'));
   assert.equal(first.evidenceKey,evidenceAnalysisKey(frames()));
   const assessment=assessEvent({analysis:first,targetPlate:'粤B12345',eventTime:first.eventTime.value,videos:[video],currentEvidence:frames(),currentEvidenceOrigin:'manual'});
   assert.ok(assessment.evidence.stages.every(stage=>stage.covered));assert.equal(assessment.evidence.complete,true);
   assert.deepEqual(assessment.evidence.suggestions,[]);
   assert.equal(first.eventTime.value,new Date(Date.parse(video.startTime)+(1+1/30)*1000).toISOString());
   const before=calls;const second=await analyzeSelectedEvidence(input,undefined,recognize);assert.equal(calls,before);
   assert.ok(first.timingsMs!.evidenceExtraction>=0);assert.ok(first.timingsMs!.visionOcr>=0);
   assert.equal(second.cacheCounts!.visionMisses,0);assert.ok(second.cacheCounts!.visionHits>0);
   assert.ok(batches.every(size=>size<=12));
   await assert.rejects(analyzeSelectedEvidence({...input,evidence:frames().map((f,i)=>({...f,offsetSeconds:1+i*.001}))},undefined,recognize),/相隔 0 秒/);
   await assert.rejects(analyzeSelectedEvidence({...input,evidence:frames().map(f=>({...f,manualConfirmed:false}))},undefined,recognize),/确认三张/);
 }finally{if(oldCache===undefined)delete process.env.LOCAL_MEDIA_CACHE_DIR;else process.env.LOCAL_MEDIA_CACHE_DIR=oldCache;await rm(root,{recursive:true,force:true});}
});
