import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recommendTargetEvidence} from '../lib/review/target-evidence.ts';
import type {PlateCandidate} from '../lib/recognition/event-analyzer.ts';
const videos=[{id:'a',fingerprint:'v1',startTime:'2026-09-03T01:08:46Z',durationSeconds:15},{id:'b',fingerprint:'v2',startTime:'2026-09-03T01:09:01Z',durationSeconds:60}];
const candidate=(offset:number,videoId='a',text='粤BBW7285'):PlateCandidate=>({text,rawText:text,confidence:.95,frameOffsetSeconds:offset,sourceVideoId:videoId,sourceFingerprint:videoId==='a'?'v1':'v2',inferredPrefix:false,bboxCoordinateSystem:'source-normalized-top-left',bbox:{x:.3,y:.5,width:.1,height:.03}});
const fallback=[{role:'before' as const,videoId:'a',sourceFingerprint:'v1',offsetSeconds:7,manualConfirmed:true,plateReadable:true},{role:'during' as const,videoId:'a',sourceFingerprint:'v1',offsetSeconds:12,manualConfirmed:true,plateReadable:true},{role:'after' as const,videoId:'b',sourceFingerprint:'v2',offsetSeconds:4,manualConfirmed:true,plateReadable:true}];
void test('target selection crosses clips, ignores other cars and resets confirmations',()=>{
 const result=recommendTargetEvidence('粤B·BW7285','2026-09-03T01:08:58Z',[candidate(9),candidate(14),candidate(2,'b'),candidate(8,'a','粤BP03576')],videos,fallback);
 assert.deepEqual(result.map(f=>[f.videoId,f.offsetSeconds]),[['a',9],['a',14],['b',2]]);
 assert.ok(result.every(f=>!f.manualConfirmed&&!f.plateReadable));
 assert.ok(fallback.every(f=>f.manualConfirmed));
});
void test('conflicts, changed source/time, photo-only and missing windows cannot supply target evidence',()=>{
 for(const candidates of [[candidate(9),candidate(9,'a','粤BBM7285')],[{...candidate(9),sourceFingerprint:'old'}],[{...candidate(9),frameTime:'2026-09-03T01:00:00Z'}],[{...candidate(9),frameOffsetSeconds:null}],[{...candidate(9),inferredPrefix:true}]])assert.deepEqual(recommendTargetEvidence('粤BBW7285','2026-09-03T01:08:58Z',candidates,videos,fallback),[]);
 assert.deepEqual(recommendTargetEvidence('粤BBW7285','2026-09-03T01:08:58Z',[candidate(9)],videos,[]),[]);
});

void test('missing target in after stage does not substitute an unrelated scene frame',()=>{
 const result=recommendTargetEvidence('粤BBW7285','2026-09-03T01:08:58Z',[candidate(9),candidate(12),candidate(2,'b','粤BP03576')],videos,fallback);
 assert.deepEqual(result,[]);
 assert.ok(fallback.every(f=>f.manualConfirmed&&f.plateReadable));
});
