import assert from 'node:assert/strict';
import {test} from 'node:test';
import {planUpload} from '../lib/export/upload-plan.ts';

void test('context budget keeps full minute, shortens long footage around all evidence and protects boundaries',()=>{
  const full=planUpload(60,3840,2160,95_000_000,64_000,{startSeconds:25,endSeconds:35});
  assert.equal(full.plannedDurationSeconds,60);
  assert.equal(full.startOffsetSeconds,0);
  for(const range of [{startSeconds:0,endSeconds:8},{startSeconds:55,endSeconds:65},{startSeconds:112,endSeconds:119.9}]) {
    const plan=planUpload(120,3840,2160,95_000_000,64_000,range);
    assert.equal(plan.contextShortened,true);
    assert.ok(plan.startOffsetSeconds<=range.startSeconds);
    assert.ok(plan.startOffsetSeconds+plan.plannedDurationSeconds>range.endSeconds);
    assert.ok(plan.startOffsetSeconds+plan.plannedDurationSeconds<=120+1e-6);
    assert.ok(plan.targetVideoBitrate>=plan.minimumVideoBitrate);
    assert.equal(plan.qualityVerified,false);
  }
  assert.throws(()=>planUpload(120,3840,2160,95_000_000,64_000,{startSeconds:0,endSeconds:119}),/关键证据跨度/);
  assert.throws(()=>planUpload(120,3840,2160,95_000_000,64_000),/未提供关键证据范围/);
  for(const range of [{startSeconds:NaN,endSeconds:2},{startSeconds:-1,endSeconds:2},{startSeconds:3,endSeconds:2},{startSeconds:0,endSeconds:120}])assert.throws(()=>planUpload(120,3840,2160,95_000_000,64_000,range),/范围无效/);
});
