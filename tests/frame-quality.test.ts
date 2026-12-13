import assert from 'node:assert/strict';
import {test} from 'node:test';
import {measurePixels,scoreFrame,recommendFrames} from '../lib/recognition/frame-quality.ts';
void test('quality distinguishes flat exposure and sharp edges; recommendations respect temporal windows and separation',()=>{
 const flat=measurePixels(new Uint8Array(100).fill(128),10,10);
 const black=measurePixels(new Uint8Array(100),10,10);
 const edges=measurePixels(Uint8Array.from({length:100},(_,i)=>i%2?200:50),10,10);
 assert.equal(flat.sharpness,0);assert.ok(edges.sharpness>flat.sharpness);assert.ok(flat.exposure>black.exposure);
 const frames=[4,6,9,10,12,13,18].map(offset=>scoreFrame(offset,edges,offset===12?0.99:0));
 const recommended=recommendFrames(frames,10);
 assert.equal(recommended.length,3);assert.ok(recommended[0].offsetSeconds<=9);
 assert.ok(recommended[1].offsetSeconds>recommended[0].offsetSeconds);
 assert.ok(recommended[2].offsetSeconds>recommended[1].offsetSeconds);
 assert.ok(recommended.some(frame=>frame.offsetSeconds===12));
 assert.deepEqual(recommendFrames([frames[0]],10),[]);
});

void test('recommendation accepts close frames without allowing duplicate or reversed roles',()=>{
 const frames=[8.95,9.05,11.95,12.05].map(offset=>scoreFrame(offset,{sharpness:100,exposure:1},0.9));
 const chosen=recommendFrames(frames,10);
 assert.equal(chosen.length,3);
 assert.ok(chosen[1].offsetSeconds>chosen[0].offsetSeconds);
 assert.ok(chosen[2].offsetSeconds>chosen[1].offsetSeconds);
 assert.ok(chosen[1].offsetSeconds-chosen[0].offsetSeconds<0.5||chosen[2].offsetSeconds-chosen[1].offsetSeconds<0.5);
});
void test('directional smear is penalized; featureless images do not invent blur evidence',()=>{
 const width=96,height=64;
 const clear=Uint8Array.from({length:width*height},(_,i)=>Math.floor((i%width)/8)%2?220:30);
 const smeared=Uint8Array.from(clear,(_,i)=>{
  const x=i%width,row=i-x;let sum=0;
  for(let dx=-3;dx<=3;dx++)sum+=clear[row+Math.max(0,Math.min(width-1,x+dx))];
  return Math.round(sum/7);
 });
 const a=measurePixels(clear,width,height),b=measurePixels(smeared,width,height);
 assert.ok(a.blurRisk!==null&&b.blurRisk!==null);
 assert.ok(b.blurRisk>a.blurRisk);
 assert.ok(scoreFrame(1,a,0.7).score>scoreFrame(1,b,0.7).score);
 assert.equal(measurePixels(new Uint8Array(width*height).fill(128),width,height).blurRisk,null);
});

void test('recommendation retains an OCR-supported frame even if scenery scores higher, without violating time constraints',()=>{
 const frame=(offsetSeconds:number,score:number,plateConfidence=0)=>({...scoreFrame(offsetSeconds,{sharpness:1,exposure:.5},plateConfidence),score});
 const frames=[frame(4,.99),frame(5,.1,.9),frame(10,.99),frame(13,.99)];
 const chosen=recommendFrames(frames,10);
 assert.deepEqual(chosen.map(f=>f.offsetSeconds),[5,10,13]);
 assert.deepEqual(recommendFrames(frames.map(f=>({...f,plateConfidence:0})),10).map(f=>f.offsetSeconds),[4,10,13]);
 // A strong plate at a shared boundary cannot force duplicate or non-chronological images.
 assert.deepEqual(recommendFrames([frame(9,.1,.99),frame(9,.9),frame(12,.9)],10),[]);
});
