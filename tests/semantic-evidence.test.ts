import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spreadFrames,parseSemanticEvidence} from '../lib/recognition/semantic-evidence.ts';
void test('AI sample includes early and late evidence; semantic responses cannot reference unsent frames',()=>{
 assert.deepEqual(spreadFrames([0,1,2,3,4,5,6,7,8,9,10]),[0,2,3,5,7,8,10]);
 const frame={frameIndex:0,targetAndRoadVisible:null,usefulness:0.5,reason:'目标遮挡'};
 const valid={processComplete:null,explanation:'无法判断',frames:[frame]};
 assert.deepEqual(parseSemanticEvidence(valid,7),valid);
 for(const frames of [[{...frame,frameIndex:7}],[frame,frame],[{...frame,usefulness:NaN}],[{...frame,usefulness:2}]])assert.equal(parseSemanticEvidence({...valid,frames},7),null);
 assert.equal(parseSemanticEvidence(valid,0),null);
 assert.deepEqual(parseSemanticEvidence({...valid,frames:[]},0),{...valid,frames:[]});
});
