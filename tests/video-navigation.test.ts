import {test} from 'node:test';
import assert from 'node:assert/strict';
import {neighboringVideo} from '../lib/review/video-navigation.ts';
import {rebaseExportRange} from '../lib/export/selected-range.ts';
const sources=[{id:'previous',durationSeconds:60},{id:'main',durationSeconds:60},{id:'next',durationSeconds:60}];
void test('source navigation pauses close to the boundary without wrapping or changing evidence',()=>{
  assert.deepEqual(neighboringVideo(sources,'main',-1),{videoId:'previous',offset:50});
  assert.deepEqual(neighboringVideo(sources,'main',1),{videoId:'next',offset:0});
  assert.equal(neighboringVideo(sources,'previous',-1),null);
  assert.equal(neighboringVideo(sources,'next',1),null);
  assert.equal(neighboringVideo(sources,'missing',1),null);
  assert.equal(neighboringVideo([{id:'short',durationSeconds:4},sources[1]],'main',-1)?.offset,0);
});
void test('a saved clip retains its exact media times when neighboring videos are added',()=>{
  const range={sourceVideoIds:['main'],startSeconds:10,endSeconds:35};
  assert.deepEqual(rebaseExportRange(range,sources),{sourceVideoIds:['previous','main','next'],startSeconds:70,endSeconds:95});
  const cross={sourceVideoIds:['main','next'],startSeconds:50,endSeconds:80};
  assert.deepEqual(rebaseExportRange(cross,sources),{sourceVideoIds:['previous','main','next'],startSeconds:110,endSeconds:140});
  assert.deepEqual(rebaseExportRange(rebaseExportRange(cross,sources),sources),rebaseExportRange(cross,sources));
  assert.equal(rebaseExportRange({...range,sourceVideoIds:['main','missing']},sources),null);
  assert.equal(rebaseExportRange({...range,sourceVideoIds:['previous','next']},sources),null);
  assert.equal(rebaseExportRange({...range,endSeconds:65},sources),null);
});
