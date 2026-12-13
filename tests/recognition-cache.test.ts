import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cachedOcr,type OcrCacheStats} from '../lib/recognition/ocr-cache.ts';
import {cachedFileJson} from '../lib/media/file-cache.ts';
import {rangeSegments,hasUnrecognizedRange,plateRangeSamples} from '../lib/recognition/plate-range.ts';
void test('OCR reuses identical frames across paths/concurrent calls, including no-plate results; failed engines retry',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-test-'));
 try {
  const a=join(root,'a.jpg'),b=join(root,'b.jpg'),c=join(root,'c.jpg'),cache=join(root,'cache');
  await writeFile(a,'frame1');await writeFile(b,'frame1');await writeFile(c,'frame2');
  const calls:string[][]=[];
  const recognize=async(paths:string[])=>{calls.push(paths);return paths.map(path=>({path,observations:[]}));};
  const results=await Promise.all([cachedOcr([a,c],'v1',cache,recognize),cachedOcr([b],'v1',cache,recognize)]);
  assert.equal(calls.length,1);assert.deepEqual(results[1],[{path:b,observations:[]}]);
  const metrics:OcrCacheStats[]=[];
  await cachedOcr([a,b,c],'v1',cache,recognize,stats=>metrics.push(stats));
  assert.equal(metrics[0].unique,2);assert.equal(metrics[0].hits,2);assert.equal(metrics[0].misses,0);
  await cachedOcr([b],'v2',cache,recognize);assert.equal(calls.length,2);
  await cachedOcr([a],'broken',cache,async paths=>paths.map(path=>({path,error:'unavailable',observations:[]})));
  await cachedOcr([a],'broken',cache,recognize);assert.equal(calls.length,3);
  await writeFile(a,'new frame');await cachedOcr([a],'v1',cache,recognize);assert.equal(calls.length,4);
 } finally{await rm(root,{recursive:true,force:true});}
});
void test('media cache coalesces and invalidates changed sources, failures are retryable',async()=>{
 const root=await mkdtemp(join(tmpdir(),'media-cache-test-'));
 const previous=process.env.LOCAL_MEDIA_CACHE_DIR;process.env.LOCAL_MEDIA_CACHE_DIR=join(root,'cache');
 try{
  const path=join(root,'source');await writeFile(path,'first');let calls=0;
  const compute=async()=>({value:++calls});
  assert.deepEqual(await Promise.all([cachedFileJson(path,'test',compute),cachedFileJson(path,'test',compute)]),[{value:1},{value:1}]);
  await writeFile(path,'second changed');assert.deepEqual(await cachedFileJson(path,'test',compute),{value:2});
  await assert.rejects(cachedFileJson(path,'failure',async()=>{throw Error('retry me');}));
  assert.equal(await cachedFileJson(path,'failure',async()=>7),7);
 }finally{if(previous===undefined)delete process.env.LOCAL_MEDIA_CACHE_DIR;else process.env.LOCAL_MEDIA_CACHE_DIR=previous;await rm(root,{recursive:true,force:true});}
});
void test('plate range uses source timeline, reuses overlapping grid, detects holes and stale fingerprints',()=>{
 const videos=[{id:'a',fingerprint:'aa',durationSeconds:60},{id:'b',fingerprint:'bb',durationSeconds:60}];
 const segments=rangeSegments({startSeconds:58,endSeconds:62,sourceVideoIds:['a','b']},videos);
 assert.deepEqual(plateRangeSamples(segments).map(s=>[s.videoId,s.offsetSeconds]),[['a',58],['a',59],['b',0],['b',1]]);
 assert.equal(hasUnrecognizedRange(segments,segments),false);
 assert.equal(hasUnrecognizedRange(segments,[segments[0]]),true);
 assert.equal(hasUnrecognizedRange(segments,segments.map(s=>({...s,fingerprint:'old'}))),true);
 assert.equal(hasUnrecognizedRange([{...segments[0],startSeconds:0,endSeconds:3}],[{...segments[0],startSeconds:0,endSeconds:1},{...segments[0],startSeconds:2,endSeconds:3}]),true);
 assert.throws(()=>rangeSegments({startSeconds:0,endSeconds:121,sourceVideoIds:['a','b']},videos),/超出/);
 assert.throws(()=>rangeSegments({startSeconds:0,endSeconds:1,sourceVideoIds:['a','a']},videos),/无效/);
 assert.deepEqual(plateRangeSamples(rangeSegments({startSeconds:58.3,endSeconds:60,sourceVideoIds:['a']},videos)).map(s=>s.offsetSeconds),[59]);
});
