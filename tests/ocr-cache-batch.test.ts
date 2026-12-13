import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cachedOcr,OcrBatchError,type OcrCacheStats} from '../lib/recognition/ocr-cache.ts';

type Result={path:string;observations:unknown[];error?:string};

void test('HyperLPR cache splits misses, persists successful batches, and retries failed batches',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-batch-'));
 try {
  const paths=await Promise.all(Array.from({length:5},async(_,index)=>{
   const path=join(root,`frame-${index}`);await writeFile(path,`frame-${index}`);return path;
  }));
  const cache=join(root,'cache');
  const calls:string[][]=[];const stats:OcrCacheStats[]=[];
  const recognize=async(batch:string[]):Promise<Result[]>=>{
   calls.push(batch);
   return batch.map(path=>({path,observations:[]}));
  };
  const first=await cachedOcr(paths,'hyperlpr3:v1',cache,recognize,s=>stats.push(s));
  assert.equal(calls.length,2);
  assert.deepEqual(calls.map(batch=>batch.length),[4,1]);
  assert.equal(stats[0].batchSize,4);assert.equal(stats[0].batches,2);assert.equal(stats[0].failedBatches,0);
  assert.equal(first.length,5);assert.ok(first.every(result=>!result.error));

  // A failed batch is not cached; a later request only retries that batch.
  const retryCalls:string[][]=[];
  const retry=await cachedOcr(paths,'hyperlpr3:v1',cache,async batch=>{retryCalls.push(batch);return batch.map(path=>({path,observations:[]}));});
  assert.deepEqual(retryCalls.map(batch=>batch.length),[]);
  assert.equal(retry.length,5);
  assert.equal((await readdir(cache)).filter(name=>name.endsWith('.json')).length,5);
  assert.equal(await readFile(join(cache,(await readdir(cache)).find(name=>name.endsWith('.json'))!),'utf8').then(value=>JSON.parse(value).observations.length),0);
 } finally {await rm(root,{recursive:true,force:true});}
});

void test('A failed HyperLPR batch returns structured retryable errors while successful batches remain usable',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-partial-'));
 try {
  const paths=await Promise.all(Array.from({length:6},async(_,index)=>{
   const path=join(root,`frame-${index}`);await writeFile(path,`frame-${index}`);return path;
  }));
  const calls:string[][]=[];let attempt=0;
  const first=await cachedOcr<Result>(paths,'hyperlpr3:v1',join(root,'cache'),async batch=>{
   calls.push(batch);attempt++;
   if(attempt===2)throw Object.assign(new Error('timed out'),{code:'ETIMEDOUT',signal:'SIGTERM'});
   return batch.map(path=>({path,observations:[]}));
  });
  assert.deepEqual(calls.map(batch=>batch.length),[4,2]);
  assert.equal(first.length,6);
  assert.equal(first.filter(result=>result.error).length,2);
  assert.ok(first.filter(result=>result.error).every(result=>/engine=hyperlpr3:v1 batch=2 size=2 kind=timeout code=ETIMEDOUT signal=SIGTERM/u.test(result.error!)));
  // A repeated failure must not discard the four earlier cache hits.
  const stillPartial=await cachedOcr<Result>(paths,'hyperlpr3:v1',join(root,'cache'),async()=>{
   throw Object.assign(new Error('timed out again'),{code:'ETIMEDOUT',signal:'SIGTERM'});
  });
  assert.equal(stillPartial.length,6);
  assert.equal(stillPartial.filter(result=>!result.error).length,4);
  assert.equal(stillPartial.filter(result=>result.error).length,2);
  const retryCalls:string[][]=[];
  const second=await cachedOcr<Result>(paths,'hyperlpr3:v1',join(root,'cache'),async batch=>{retryCalls.push(batch);return batch.map(path=>({path,observations:[]}));});
  assert.deepEqual(retryCalls.map(batch=>batch.length),[2]);
  assert.equal(second.length,6);assert.ok(second.every(result=>!result.error));
 } finally {await rm(root,{recursive:true,force:true});}
});

void test('Non-HyperLPR OCR keeps one batch unless explicitly configured',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-generic-'));
 try {
  const paths=await Promise.all(Array.from({length:5},async(_,index)=>{
   const path=join(root,`frame-${index}`);await writeFile(path,`frame-${index}`);return path;
  }));
  const calls:string[][]=[];
  await cachedOcr(paths,'vision:v1',join(root,'cache'),async batch=>{calls.push(batch);return batch.map(path=>({path,observations:[]}));});
  assert.deepEqual(calls.map(batch=>batch.length),[5]);
 } finally {await rm(root,{recursive:true,force:true});}
});

void test('Invalid batch sizes fail before recognition',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-invalid-batch-'));
 try {
  const path=join(root,'frame');await writeFile(path,'frame');
  await assert.rejects(
   cachedOcr<Result>([path],'hyperlpr3:v1',join(root,'cache'),async batch=>batch.map(item=>({path:item,observations:[]})),undefined,{batchSize:Number.NaN}),
   /ocr_batch_size_invalid/u,
  );
  await assert.rejects(
   cachedOcr<Result>([path],'hyperlpr3:v1',join(root,'cache-2'),async batch=>batch.map(item=>({path:item,observations:[]})),undefined,{batchSize:Number.POSITIVE_INFINITY}),
   /ocr_batch_size_invalid/u,
  );
 } finally {await rm(root,{recursive:true,force:true});}
});

void test('Malformed OCR output is a retryable protocol failure, not a completed batch',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ocr-cache-invalid-output-'));
 try {
  const path=join(root,'frame');await writeFile(path,'frame');
  await assert.rejects(
   cachedOcr<Result>([path],'hyperlpr3:v1',join(root,'cache'),async()=>({} as Result[])),
   (error:unknown)=>error instanceof OcrBatchError&&error.failures[0].kind==='output',
  );
  const retried=await cachedOcr<Result>([path],'hyperlpr3:v1',join(root,'cache'),async batch=>batch.map(path=>({path,observations:[]})));
  assert.equal(retried.length,1);assert.equal(retried[0].error,undefined);
 } finally {await rm(root,{recursive:true,force:true});}
});
