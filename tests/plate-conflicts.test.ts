import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {supportedPlateConfidence,conflictingPlateReadings,type PlateObservation} from '../lib/recognition/plate-conflicts.ts';

const groups=JSON.parse(readFileSync(new URL('./fixtures/plate-conflicts-real.json',import.meta.url),'utf8')) as PlateObservation[][];
void test('real B/8 and clipped-final-character detections flag both readings regardless of confidence',()=>{
 for(const [a,b] of groups){
  assert.deepEqual(conflictingPlateReadings(a,[a,b]),[b.text]);
  assert.deepEqual(conflictingPlateReadings(b,[a,b]),[a.text]);
 }
});
void test('different vehicles, frames, files, revisions and identical text are not conflicts',()=>{
 const [a,b]=groups[0];
 for(const other of [
  {...b,bbox:{x:0,y:0,width:.01,height:.01}},
  {...b,frameOffsetSeconds:1},
  {...b,sourceVideoId:'another-video'},
  {...b,sourceFingerprint:'changed'},
  {...b,text:a.text.slice(0,2)+'·'+a.text.slice(2)},
  {...b,bbox:{...b.bbox,width:NaN}},
 ])assert.deepEqual(conflictingPlateReadings(a,[a,other]),[]);
});
void test('photo observations can conflict, but cannot be conflated with video frames',()=>{
 const [a,b]=groups[0].map(c=>({...c,frameOffsetSeconds:null,sourceVideoId:undefined,sourceFingerprint:undefined}));
 assert.deepEqual(conflictingPlateReadings(a,[a,b]),[b.text]);
 assert.deepEqual(conflictingPlateReadings(a,[a,{...b,frameOffsetSeconds:0}]),[]);
});

void test('frame ranking excludes inferred and conflicting high-confidence readings',()=>{
 const [a,b]=groups[0];
 assert.equal(supportedPlateConfidence([{...a,confidence:.99},{...b,confidence:.94}]),0);
 assert.equal(supportedPlateConfidence([{...a,confidence:.99,inferredPrefix:true}]),0);
 assert.equal(supportedPlateConfidence([{...a,confidence:NaN}]),0);
 assert.equal(supportedPlateConfidence([{...a,confidence:.91},{...a,confidence:.95,frameOffsetSeconds:31}]),.95);
});
