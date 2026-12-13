import {test} from 'node:test';import assert from 'node:assert/strict';
import {planTargetedSamples,parseSampledPlates,combineIdentityAnchors} from '../lib/recognition/targeted-sampling.ts';
import type {TargetTrack} from '../lib/recognition/target-track.ts';
const target={plate:'粤BAT3360',videoId:'v',fingerprint:'f',offsetSeconds:1,bbox:{x:.2,y:.2,width:.1,height:.1}};
const track:TargetTrack={method:'anchored-optical-flow-v1',anchorSeconds:1,samples:Array.from({length:101},(_,i)=>({seconds:i/10,state:i<20?'tracked':'uncertain',reason:'test'}))};
void test('targeted search is bounded, skips valid known identity frames, and respects source limits',()=>{
 const plan=planTargetedSamples(track,target,0,10,[]);assert.equal(plan.length,8);assert.equal(plan[0],2.25);assert.equal(plan.at(-1),7.75);
 assert.ok(planTargetedSamples(track,target,0,3,[]).every(t=>t<2.95));
 assert.deepEqual(planTargetedSamples({...track,samples:track.samples.map(s=>({...s,state:'tracked'}))},target,0,10,[]),[]);
 const known={...target,offsetSeconds:2.25,confidence:.99,unambiguous:true};
 assert.ok(!planTargetedSamples(track,target,0,10,[known]).includes(2.25));
 assert.ok(planTargetedSamples(track,target,0,10,[{...known,plate:'粤DV1H95'}]).includes(2.25));
 assert.ok(planTargetedSamples(track,target,0,10,[{...known,fingerprint:'other'}]).includes(2.25));
});
void test('sampled OCR retains real timestamps, converts bottom-origin coordinates, and preserves conflicts',()=>{
 const frames=new Map([['a',2.3],['b',2.8]]);const o={text:'粤BAT3360',confidence:.99,box:{x:.2,y:.3,width:.1,height:.1}};
 const r=parseSampledPlates([{path:'a',observations:[o,{...o,text:'粤BAT33G0'}]},{path:'b',observations:[o]}],frames,target);
 assert.equal(r.length,3);assert.equal(r[0].bbox.y,.6);assert.equal(r[0].offsetSeconds,2.3);assert.equal(r[0].unambiguous,false);assert.equal(r[2].unambiguous,true);assert.equal(r[2].fingerprint,'f');
 assert.deepEqual(parseSampledPlates([{path:'unknown',observations:[o]},{path:'a',error:'failed',observations:[o]}],frames,target),[]);
 assert.deepEqual(parseSampledPlates([{path:'a',observations:[{...o,confidence:NaN},{...o,box:{...o.box,x:-1}}]}],frames,target),[]);
});

void test('supplemental evidence cannot erase an existing same-frame OCR conflict',()=>{
 const a={...target,confidence:.99,unambiguous:true};
 const combined=combineIdentityAnchors([{...a,plate:'粤BAT33G0'}],[a]);
 assert.ok(combined.every(a=>!a.unambiguous));
 assert.equal(combineIdentityAnchors([{...a,offsetSeconds:2}],[a])[1].unambiguous,true);
});
