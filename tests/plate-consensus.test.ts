import {test} from 'node:test';import assert from 'node:assert/strict';
import {resolvePlateConsensus} from '../lib/recognition/plate-consensus.ts';
import type {TargetTrack} from '../lib/recognition/target-track.ts';
const target={plate:'京A·DEMO10',videoId:'v',fingerprint:'f',offsetSeconds:2,bbox:{x:.3,y:.3,width:.05,height:.02}};
const track:TargetTrack={method:'anchored-optical-flow-v1',anchorSeconds:2,samples:Array.from({length:61},(_,i)=>({seconds:i/10,state:'tracked',reason:'test',box:{x:.2,y:.2,width:.3,height:.3}}))};
const p=(t:number,text=target.plate)=>({text,confidence:.99,sourceVideoId:'v',sourceFingerprint:'f',frameOffsetSeconds:t,bbox:target.bbox});
void test('three independent target frames outweigh one anomaly without rewriting OCR',()=>{
 const candidates=[p(1),p(2),p(3),p(4,'京ADEMO1G')];const r=resolvePlateConsensus(candidates,target,track);
 assert.equal(r.status,'supported');assert.equal(r.supportFrames,3);assert.equal(r.totalFrames,4);assert.equal(r.readings.length,2);assert.equal(candidates[3].text,'京ADEMO1G');
});
void test('duplicate OCR cannot manufacture consensus and conflicting frames are not affirmative votes',()=>{
 assert.equal(resolvePlateConsensus(Array.from({length:20},()=>p(1)),target,track).status,'insufficient');
 const r=resolvePlateConsensus([p(1),p(2),p(3),p(3,'京ADEMO1G')],target,track);assert.equal(r.status,'conflicted');assert.equal(r.supportFrames,2);assert.deepEqual(r.conflictSeconds,[3]);
 assert.equal(resolvePlateConsensus([p(1),p(2),p(3,'京ADEMO1G'),p(4,'京ADEMO1G')],target,track).suggestion,'');
});
void test('other cars, sources, lost and reacquired segments never vote for initial target',()=>{
 const others=[{...p(4),bbox:{...target.bbox,x:.8}},{...p(4),sourceFingerprint:'wrong'},{...p(4),inferredPrefix:true}];
 const r=resolvePlateConsensus([p(1),p(2),...others],target,track);assert.equal(r.status,'insufficient');assert.equal(r.excluded,3);
 const interrupted={...track,samples:track.samples.map(s=>s.seconds>=3?{...s,state:'uncertain' as const}:s)};
 assert.equal(resolvePlateConsensus([p(1),p(2),p(3)],target,interrupted).status,'insufficient');
 assert.equal(resolvePlateConsensus([p(1),p(2),p(3)],target,{...track,samples:track.samples.map(s=>({...s,segment:1}))}).supportFrames,0);
});

void test('ambiguous frames abstain while isolated anomalies remain visible; widespread ambiguity blocks consensus',()=>{
 const clean=[p(1),p(2),p(3)];
 const r=resolvePlateConsensus([...clean,p(4,'京ADEMO1G'),p(5),p(5,'京ADEMO16')],target,track);
 assert.equal(r.status,'supported');assert.equal(r.supportFrames,3);assert.deepEqual(r.conflictSeconds,[5]);
 const all=[p(1),p(2),p(3),...Array.from({length:4},(_,i)=>[p(3.5+i*.5),p(3.5+i*.5,'京ADEMO16')]).flat()];
 assert.equal(resolvePlateConsensus(all,target,track).status,'conflicted');
});
