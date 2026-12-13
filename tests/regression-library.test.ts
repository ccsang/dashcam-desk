import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,stat,rm,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {saveRegressionCase} from '../lib/storage/regression-library.ts';import type {MediaIndex} from '../lib/storage/media-index.ts';
void test('OK cases preserve source bytes, labels and model output as immutable revision snapshots',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'regression-case-test-'));
 try{
  const source=join(dir,'input.mp4');await writeFile(source,'original-video');const info=await stat(source);
  let revision=1;let status='confirmed';
  const index={getReview:()=>({revision,draft:{status,videoId:'video',sourceKey:'key',timeOffsetSeconds:0,evidence:[],fields:{plate:'corrected'},analysis:{plate:'wrong'}}}),reviewSourceKey:()=> 'key',getMediaById:(id:string)=>({id,path:source,kind:id==='event'?'photo':'video',name:'source.mp4',size:info.size,mtimeMs:info.mtimeMs,metadata:{}}),fingerprint:()=> 'fingerprint'} as unknown as MediaIndex;
  const root=join(dir,'library');const saved=await saveRegressionCase(index,'event',1,root);
  const data=JSON.parse(await readFile(join(saved.path,'case.json'),'utf8'));
  assert.equal(data.review.draft.fields.plate,'corrected');assert.equal(data.review.draft.analysis.plate,'wrong');assert.equal(data.media.length,2);
  assert.equal(await readFile(join(saved.path,data.media[0].file),'utf8'),'original-video');
  assert.equal((await saveRegressionCase(index,'event',1,root)).alreadySaved,true);
  revision=2;const next=await saveRegressionCase(index,'event',2,root);assert.notEqual(saved.path,next.path);assert.equal(JSON.parse(await readFile(join(saved.path,'case.json'),'utf8')).review.revision,1);
  status='unreviewed';const bad=await saveRegressionCase(index,'event',2,root,{category:'plate',note:'车牌不对'});const badData=JSON.parse(await readFile(join(bad.path,'case.json'),'utf8'));assert.equal(badData.label,'user-reported-badcase');assert.equal(badData.feedback.category,'plate');assert.equal(badData.review.draft.status,'unreviewed');
  await assert.rejects(saveRegressionCase(index,'event',2,root),/核对/);
  status='confirmed';await assert.rejects(saveRegressionCase(index,'event',1,root),/版本/);
  revision=3;await writeFile(source,'changed');await assert.rejects(saveRegressionCase(index,'event',3,root),/变化/);
  assert.ok((await readdir(root)).every(name=>!name.startsWith('.pending')));
 }finally{await rm(dir,{recursive:true,force:true});}
});
