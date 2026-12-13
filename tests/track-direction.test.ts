import assert from 'node:assert/strict';
import {test} from 'node:test';
import {trackDirection} from '../lib/recognition/track-direction.ts';
void test('direction accepts ordered continuous travel but rejects gaps, stationary samples and GPS jumps',()=>{
 const event='2026-09-05T04:00:00Z',time=Date.parse(event);
 const points=Array.from({length:9},(_,i)=>({capturedAt:new Date(time+(i-4)*1000),gps:{latitude:22.5,longitude:113.9+i*0.00005},rawMotionValue:null}));
 assert.equal(trackDirection([...points].reverse(),event)?.value,'向东');
 assert.deepEqual(points.map(point=>point.gps.longitude),Array.from({length:9},(_,i)=>113.9+i*0.00005));
 assert.equal(trackDirection([points[0],points[8]],event),null);
 assert.equal(trackDirection(points.map(point=>({...point,gps:points[0].gps})),event),null);
 assert.equal(trackDirection(points.map((point,i)=>i===4?{...point,gps:{latitude:30,longitude:120}}:point),event),null);
 assert.equal(trackDirection(points,'invalid'),null);
});

void test('turns are not averaged into an invented diagonal heading',async()=>{
 const {analyzeTrackDirection}=await import('../lib/recognition/track-direction.ts');
 const event='2026-09-05T04:00:00Z',time=Date.parse(event);
 const turn=Array.from({length:9},(_,i)=>{const r=i-4;return {capturedAt:new Date(time+r*1000),gps:{latitude:22.5+Math.max(r,0)*.0001,longitude:113.9+Math.min(r,0)*.0001},rawMotionValue:null};});
 const assessed=analyzeTrackDirection(turn,event);
 assert.equal(assessed.reason,'turning');assert.equal(assessed.direction,null);
 assert.ok(Math.abs((assessed.evidence?.beforeBearingDegrees??0)-90)<.1);
 assert.equal(assessed.evidence?.afterBearingDegrees,0);
 assert.equal(assessed.evidence?.sampleCount,7);
 const uturn=turn.map((point,i)=>({...point,gps:{latitude:22.5,longitude:113.9-Math.abs(i-4)*.0001}}));
 assert.equal(analyzeTrackDirection(uturn,event).reason,'turning');
 const drift=turn.map((point,i)=>({...point,gps:{latitude:22.5,longitude:113.9+i*.000005}}));
 assert.equal(analyzeTrackDirection(drift,event).reason,'insufficient-motion');
});

void test('direction handles north wraparound, duplicate conflicts and missing event-local samples',async()=>{
 const {analyzeTrackDirection}=await import('../lib/recognition/track-direction.ts');
 const event='2026-09-05T04:00:00Z',time=Date.parse(event);
 const north=Array.from({length:9},(_,i)=>{const r=i-4;return {capturedAt:new Date(time+r*1000),gps:{latitude:22.5+r*.0001,longitude:113.9+Math.abs(r)*.00001},rawMotionValue:null};});
 assert.equal(analyzeTrackDirection(north,event).reason,'available');
 assert.equal(trackDirection(north,event)?.value,'向北');
 assert.equal(analyzeTrackDirection([...north,north[4]],event).reason,'available');
 const conflict={...north[4],gps:{latitude:22.50002,longitude:113.9}};
 assert.equal(analyzeTrackDirection([...north,conflict],event).reason,'conflicting-track');
 assert.equal(analyzeTrackDirection(north.filter((_,i)=>Math.abs(i-4)>1),event).reason,'insufficient-track');
 assert.equal(analyzeTrackDirection(north.filter((_,i)=>i===0||i===8),event).reason,'discontinuous-track');
 assert.equal(analyzeTrackDirection([],event).reason,'insufficient-track');
 assert.equal(analyzeTrackDirection(north,'invalid').reason,'invalid-time');
 const noisy=north.map((point,i)=>({...point,gps:{...point.gps,longitude:point.gps.longitude+(i%2?1:-1)*.000003}}));
 assert.equal(analyzeTrackDirection(noisy,event).direction?.value,'向北');
});

void test('real slow traffic with unstable GPS does not receive a confident averaged direction',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {analyzeTrackDirection}=await import('../lib/recognition/track-direction.ts');
 const fixture=JSON.parse(await readFile(new URL('./fixtures/direction-real.json',import.meta.url),'utf8'));
 const points=fixture.points.map((point:{capturedAt:string;gps:{latitude:number;longitude:number};rawMotionValue:null})=>({...point,capturedAt:new Date(point.capturedAt)}));
 const result=analyzeTrackDirection(points,fixture.eventTime);
 assert.equal(result.reason,'turning');assert.equal(result.direction,null);
 assert.equal(result.evidence?.sampleCount,7);
 assert.equal(result.evidence?.beforeBearingDegrees,134.8);
 assert.equal(result.evidence?.afterBearingDegrees,22.3);
});
