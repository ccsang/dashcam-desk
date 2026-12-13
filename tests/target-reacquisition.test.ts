import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reacquisitionPairs,mergeReacquiredTrack,extendOverlappingTrack,type IdentityAnchor} from '../lib/recognition/target-reacquisition.ts';
import {trackCovers,type TargetTrack} from '../lib/recognition/target-track.ts';
const anchor=(t:number):IdentityAnchor=>({plate:'粤BAT3360',videoId:'v',fingerprint:'f',offsetSeconds:t,bbox:{x:.3,y:.3,width:.1,height:.1},confidence:.98,unambiguous:true});
const track=(lost:boolean):TargetTrack=>({method:'anchored-optical-flow-v1',anchorSeconds:lost?1:4,samples:Array.from({length:61},(_,i)=>({seconds:i/10,state:lost&&i>=20?'uncertain':'tracked',reason:'test',box:lost&&i>=20?undefined:{x:.2,y:.2,width:.4,height:.4}}))});
void test('re-identification requires two distinct, exact, unambiguous same-source OCR frames',()=>{
 assert.equal(reacquisitionPairs(anchor(1),[anchor(4),anchor(5)],2,6).length,1);
 for(const other of [{...anchor(5),plate:'粤DV1H95'},{...anchor(5),fingerprint:'other'},{...anchor(5),videoId:'other'},{...anchor(5),confidence:.8},{...anchor(5),unambiguous:false},anchor(4)]){
  assert.equal(reacquisitionPairs(anchor(1),[anchor(4),other],2,6).length,0);
 }
});
void test('same plate restores a segment but never backfills or bridges the occlusion',()=>{
 const r=mergeReacquiredTrack(track(true),track(false),anchor(4),anchor(5));
 assert.equal(r.reacquisitions?.length,1);assert.equal(r.samples[30].state,'uncertain');
 assert.equal(r.samples[45].segment,1);assert.equal(trackCovers(r,4,5.5),true);assert.equal(trackCovers(r,1,5),false);
});
void test('a matching plate on a different image location cannot restart the trajectory',()=>{
 const base=track(true);
 assert.equal(mergeReacquiredTrack(base,track(false),anchor(4),{...anchor(5),bbox:{x:.8,y:.8,width:.1,height:.1}}),base);
 const next=track(false);next.samples[45].state='uncertain';
 assert.equal(mergeReacquiredTrack(base,next,anchor(4),anchor(5)),base);
});
void test('cloud can use a recovered segment but cannot infer action across the gap', async()=>{
 const {applyTargetTrack}=await import('../lib/recognition/cloud-judgment.ts');
 const r=mergeReacquiredTrack(track(true),track(false),anchor(4),anchor(5));
 const result={model:'test',target:anchor(1),eventTime:'time',startSeconds:0,durationSeconds:6,status:'supported' as const,phenomenonId:'lane-change',explanation:'test',missing:[],processComplete:true,observations:[4.2,4.8,5.5].map(seconds=>({seconds,fact:'test',targetVisible:true,roadVisible:true})),usage:{inputTokens:null,outputTokens:null,thinkingTokens:null,estimatedUsd:null,pricingDate:''}};
 assert.equal(applyTargetTrack(result,r).status,'supported');
 assert.equal(applyTargetTrack({...result,observations:[{...result.observations[0],seconds:1},...result.observations.slice(1)]},r).status,'insufficient');
});

void test('consistent overlapping identity anchors refresh features without inventing an occlusion',()=>{
 const base=track(true),next=track(false);
 const r=extendOverlappingTrack(base,next,anchor(1.5),anchor(2.5));
 assert.notEqual(r,base);assert.equal(trackCovers(r,1,3),true);
 const shifted=track(false);shifted.samples=shifted.samples.map(s=>({...s,box:{x:.3,y:.3,width:.1,height:.1}}));
 assert.equal(extendOverlappingTrack(base,shifted,anchor(1.5),anchor(2.5)),base);
 const gap=track(false);gap.samples[18].state='uncertain';
 assert.equal(extendOverlappingTrack(base,gap,anchor(1.5),anchor(2.5)),base);
});
