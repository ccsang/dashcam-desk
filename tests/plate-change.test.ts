import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resetEvidenceForPlateChange} from '../lib/review/plate-change.ts';
const frames=[{role:'before' as const,videoId:'a',sourceFingerprint:'f',offsetSeconds:9,manualConfirmed:true,plateReadable:true}];
void test('switching or clearing target resets confirmations without discarding selected frames',()=>{
 for(const next of ['粤BBM7285','']){
  const reset=resetEvidenceForPlateChange('粤BBW7285',next,frames);
  assert.deepEqual(reset,[{...frames[0],manualConfirmed:false,plateReadable:false}]);
 }
 assert.equal(frames[0].manualConfirmed,true);
});
void test('plate punctuation changes preserve prior confirmation',()=>{
 assert.deepEqual(resetEvidenceForPlateChange('粤B·BW7285','粤BBW7285',frames),frames);
});
