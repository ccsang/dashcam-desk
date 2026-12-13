import assert from 'node:assert/strict';
import {test} from 'node:test';
import {roadWindow} from '../lib/recognition/road-window.ts';
void test('road OCR spans preceding and following clips and never clamps missing or ambiguous samples',()=>{
 const start=Date.parse('2026-09-05T04:00:00Z');
 const video=(seconds:number)=>({path:String(seconds),startTime:new Date(start+seconds*1000).toISOString(),durationSeconds:60});
 const event=new Date(start+30_000).toISOString();
 const full=roadWindow(event,[video(-60),video(0),video(60)]);
 assert.equal(full.frames.length,10);assert.deepEqual(full.missingSeconds,[]);
 assert.deepEqual(full.frames[0],{path:'-60',offsetSeconds:30,relativeSeconds:-60});
 assert.deepEqual(full.frames.at(-1),{path:'60',offsetSeconds:0,relativeSeconds:30});
 const short=roadWindow(event,[video(0)]);
 assert.deepEqual(short.missingSeconds,[-60,-50,-40,30]);
 assert.equal(new Set(short.frames.map(frame=>frame.offsetSeconds)).size,short.frames.length);
 assert.equal(roadWindow(event,[video(0),video(0)]).frames.length,0);
});
