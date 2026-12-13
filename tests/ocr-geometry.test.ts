import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sourceBox,plateCrop} from '../lib/recognition/ocr-geometry.ts';
import {overlayEventTime} from '../lib/recognition/event-analyzer.ts';
void test('OCR boxes map from crop bottom-left to full source top-left at 1080p and 4K',()=>{
 for(const [w,h] of [[1920,1080],[3840,2160]]) {
  const crop=plateCrop(w,h,2);
  const box=sourceBox({x:0.2,y:0.3,width:0.4,height:0.1},crop.normalized)!;
  assert.ok(Math.abs(box.x-0.6)<1e-9);
  assert.ok(Math.abs(box.y-(crop.normalized.y+0.6*crop.normalized.height))<1e-9);
  assert.equal(box.width,0.2);
 }
 assert.deepEqual(sourceBox({x:0.1,y:0.2,width:0.3,height:0.4}),{x:0.1,y:0.4,width:0.3,height:0.4});
 assert.equal(sourceBox({x:NaN,y:0,width:0.2,height:0.2}),null);
 assert.equal(sourceBox({x:0.9,y:0,width:0.2,height:0.2}),null);
});
void test('malformed OCR dates never crash analysis or normalize into a different day',()=>{
 const observations=['2026-99-05 12:00:00','2026-02-30 12:00:00','2026-09-05 25:00:00','2026-09-05 12:00:00'].map(text=>({text,confidence:0.9,box:{x:0,y:0,width:1,height:1}}));
 assert.equal(overlayEventTime([{path:'photo',observations}])?.value,'2026-09-05T04:00:00.000Z');
 assert.equal(overlayEventTime([{path:'photo',observations:observations.slice(0,3)}]),null);
});
