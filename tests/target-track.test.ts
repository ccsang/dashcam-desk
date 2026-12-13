import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackCovers,type TargetTrack} from '../lib/recognition/target-track.ts';
import {applyTargetTrack,type CloudJudgment} from '../lib/recognition/cloud-judgment.ts';
const track=():TargetTrack=>({method:'anchored-optical-flow-v1',anchorSeconds:2,samples:Array.from({length:51},(_,i)=>({seconds:i/10,state:i===20?'anchored':'tracked',reason:'test'}))});
const judgment=():CloudJudgment=>({model:'test',target:{plate:'粤BAT3360',videoId:'v',fingerprint:'f',offsetSeconds:2,bbox:{x:.2,y:.2,width:.1,height:.1}},eventTime:'2026-09-07',startSeconds:0,durationSeconds:5,status:'supported',phenomenonId:'lane-change',explanation:'test',processComplete:true,missing:[],observations:[1,2,4].map(seconds=>({seconds,fact:'target',targetVisible:true,roadVisible:true})),usage:{inputTokens:null,outputTokens:null,thinkingTokens:null,estimatedUsd:null,pricingDate:''}});
void test('continuous source timestamps support evidence before and after anchor',()=>{
 assert.equal(trackCovers(track(),1,4),true);
 assert.equal(applyTargetTrack(judgment(),track()).status,'supported');
});
void test('lost interval cannot be bridged by another visible vehicle',()=>{
 const t=track();t.samples[30].state='uncertain';
 const r=applyTargetTrack(judgment(),t);
 assert.equal(r.status,'insufficient');assert.equal(r.processComplete,false);
 assert.equal(r.observations[2].targetVisible,false);assert.equal(r.observations[0].targetVisible,true);
});
void test('missing timestamps and untracked ends cannot prove no event',()=>{
 const t=track();t.samples=t.samples.filter(s=>s.seconds<2.5||s.seconds>3);
 assert.equal(trackCovers(t,1,4),false);
 const earlyLoss=track();earlyLoss.samples[0].state='uncertain';
 assert.equal(applyTargetTrack({...judgment(),status:'no-event'},earlyLoss).status,'insufficient');
 assert.equal(applyTargetTrack({...judgment(),status:'no-event'},track()).status,'no-event');
 assert.equal(trackCovers(track(),-1,4),false);
 assert.equal(trackCovers(track(),1,6),false);
});
