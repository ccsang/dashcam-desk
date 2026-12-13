import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clockFromWatermarks} from '../lib/media/video-clock.ts';
void test('advancing watermarks recover edited clip time in its recording timezone',()=>{
 const frames=[{offsetSeconds:0,texts:['2026/09/03 09:09:14']},{offsetSeconds:2,texts:['2026/09/03 09:09:16']},{offsetSeconds:4,texts:['2026/09/03 09:09:18']}];
 assert.equal(clockFromWatermarks(frames)?.toISOString(),'2026-09-03T01:09:14.000Z');
 assert.equal(clockFromWatermarks(frames,'UTC')?.toISOString(),'2026-09-03T09:09:14.000Z');
});
void test('clock rejects single, frozen, conflicting, invalid and mismatched timestamps',()=>{
 const a={offsetSeconds:0,texts:['2026/09/03 09:09:14']};
 for(const frames of [[a],[a,{offsetSeconds:2,texts:a.texts}],[a,{offsetSeconds:2,texts:['2026/09/03 09:09:24']}],[a,{offsetSeconds:2,texts:['2026/09/03 09:09:16','2026/09/03 09:09:17']}],[a,{offsetSeconds:2,texts:['2026/09/31 09:09:16']}],[a,{offsetSeconds:0,texts:['2026/09/03 09:09:16']}],[a,{offsetSeconds:NaN,texts:['2026/09/03 09:09:16']}]] )assert.equal(clockFromWatermarks(frames),null);
});
void test('clock supports midnight and bounded subsecond sample offsets',()=>{
 assert.equal(clockFromWatermarks([{offsetSeconds:0,texts:['2026/09/03 23:59:59']},{offsetSeconds:2,texts:['2026/09/04 00:00:01']}])?.toISOString(),'2026-09-03T15:59:59.000Z');
 assert.ok(clockFromWatermarks([{offsetSeconds:.1,texts:['2026/09/03 09:09:14']},{offsetSeconds:2.2,texts:['2026/09/03 09:09:16']}]))
});
