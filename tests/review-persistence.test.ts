import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MediaIndex } from '../lib/storage/media-index.ts';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {uploadReviewStatus,confirmUploadReview,streamUpload} from '../lib/export/upload-review.ts';
import { ReviewSaveQueue } from '../lib/review/save-queue.ts';
import { parseReviewDraft, resolvedEvidenceOrigin, type ReviewDraft, type ReviewRecord } from '../lib/review/document.ts';

function draft(sourceKey = 'source', videoId = 'video'): ReviewDraft {
  return { sourceKey, videoId, originalPhotoTime: '2026-09-05T04:00:20Z', timeOffsetSeconds: 5,
    videoStartTime: '2026-09-05T04:00:00Z', videoDurationSeconds: 60, eventTime: '2026-09-05T04:00:25Z',
    fields: { plate: '粤B12345', road: '测试道路', direction: '', nearbyIntersection: '', violationType: '待核实行为', violationCode: '' },
    gps:{latitude:'22.5',longitude:'113.9',sourceCoordinateSystem:'WGS-84',source:'manual',confirmed:true},
    dirty: { plate: true }, analysis: null, status: 'confirmed' };
}

void test('review survives database reopen; stale writes and changed media cannot reuse confirmation', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'prd-review-store-')));
  const db = join(root, '.index.sqlite');
  let index = new MediaIndex(db);
  try {
    const scanId = index.beginScan(root);
    const add = (kind: 'photo' | 'video') => index.upsertMediaFile({path:join(root,kind),rootPath:root,relativePath:kind,name:kind,extension:kind==='photo'?'jpg':'mp4',kind,mimeType:kind==='photo'?'image/jpeg':'video/mp4',size:10,mtimeMs:1000,scanId}).file;
    const photo = add('photo'); const video = add('video');
    index.setMediaMetadata(video.id,{capturedAt:'2026-09-05T04:00:00Z',durationMs:60000});
    const input = draft(index.reviewSourceKey(photo.id, video.id, 5), video.id);
    input.uploadCodec = 'hevc';
    input.exportRange={startSeconds:12,endSeconds:42,sourceVideoIds:[video.id]};
    assert.deepEqual(parseReviewDraft(input).exportRange,input.exportRange);
    assert.throws(()=>parseReviewDraft({...input,exportRange:{...input.exportRange,endSeconds:10}}));
    input.evidence = (['before','during','after'] as const).map((role,i) => ({role,videoId:video.id,sourceFingerprint:index.fingerprint(video),offsetSeconds:[22,25,29][i],manualConfirmed:true,plateReadable:role==='during'}));
    const saved = index.saveReview(photo.id, 0, input);
    assert.equal(saved.revision, 1);
    assert.equal(index.getReviewMeasurements(photo.id).length,1);
    assert.equal(index.getReviewMeasurements(photo.id)[0].revision,1);
    index.recordAnalysisMeasurement(photo.id,{analyzedAt:'2026-10-14T00:00:00Z',plates:[],apiKey:'excluded'},'ocr');
    assert.equal(index.getReviewMeasurements(photo.id).length,2);
    assert.ok(!JSON.stringify(index.getReviewMeasurements(photo.id)).includes('excluded'));
    assert.throws(() => index.saveReview(photo.id, 1, {...input,uploadCodec:'av1'}), /编码设置无效/);
    index.close(); index = new MediaIndex(db);
    assert.deepEqual(index.getReview(photo.id)?.draft, input);
    assert.equal(index.getReviewMeasurements(photo.id).length,2);
    assert.throws(() => index.saveReview(photo.id, 0, input), /冲突/);
    assert.equal(index.getReviewMeasurements(photo.id).length,2);
    const bytes=Buffer.alloc(512*1024,'0123456789-test-upload');
    writeFileSync(join(root,'upload.mp4'),bytes);
    const uploadSha256=createHash('sha256').update(bytes).digest('hex');
    index.recordReviewExport(photo.id, 1, {caseId:'case1',casePath:root,uploadSha256});
    assert.equal((await uploadReviewStatus(index,photo.id,'case1')).confirmation,null);
    await assert.rejects(confirmUploadReview(index,photo.id,'case1',{sha256:uploadSha256,plateReadable:true}),/完整性/);
    await assert.rejects(confirmUploadReview(index,photo.id,'case1',{sha256:'stale',plateReadable:true,processComplete:true}),/版本发生变化/);
    await confirmUploadReview(index,photo.id,'case1',{sha256:uploadSha256,plateReadable:true,processComplete:true});
    index.close(); index=new MediaIndex(db);
    assert.equal((await uploadReviewStatus(index,photo.id,'case1')).confirmation?.sha256,uploadSha256);
    const closedStream=Promise.withResolvers<void>();
    const server=createServer((request,response)=>{
      const serve=()=>streamUpload(request,response,index,photo.id,'case1');
      if(request.url==='/closed'){
        const disconnected=once(response,'close');
        response.destroy();
        void disconnected.then(serve).then(closedStream.resolve,closedStream.reject);
        return;
      }
      void serve().catch(()=>response.destroy());
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const address=server.address() as {port:number};
      const url=`http://127.0.0.1:${address.port}`;
      await assert.rejects(fetch(`${url}/closed`));
      const finished=await Promise.race([closedStream.promise.then(()=>true),delay(2000,false,{ref:false})]);
      assert.equal(finished,true,'preview stream completes after an early disconnect');
      const range=await fetch(url,{headers:{Range:'bytes=2-5'}});
      assert.equal(range.status,206);assert.equal(await range.text(),'2345');
      assert.equal((await fetch(url,{headers:{Range:`bytes=${bytes.length}-`}})).status,416);
      const head=await fetch(url,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
    }finally{server.close();server.closeAllConnections();await once(server,'close');}
    writeFileSync(join(root,'upload.mp4'),'changed');
    await assert.rejects(uploadReviewStatus(index,photo.id,'case1'),/替换或修改/);
    await assert.rejects(uploadReviewStatus(index,photo.id,'unknown'),/找不到/);
    assert.equal(index.getReview(photo.id)?.status, 'exported');
    const edited = index.saveReview(photo.id, 1, {...input, status:'unreviewed',fields:{...input.fields,plate:'粤B54321',province:'广东省',city:'深圳市',district:''},dirty:{...input.dirty,district:true}});
    assert.equal(edited.draft.fields.province,'广东省');
    assert.equal(edited.draft.fields.city,'深圳市');
    assert.equal(edited.draft.fields.district,'');
    assert.equal(edited.draft.dirty.district,true);
    assert.equal(edited.status, 'unreviewed'); assert.equal(edited.exports.length, 1);
    index.recordReviewExport(photo.id, 1, {caseId:'case-old',casePath:'/tmp/case-old'});
    assert.equal(index.getReview(photo.id)?.status, 'unreviewed');
    assert.equal(index.getReview(photo.id)?.exports.length, 2);
    index.upsertMediaFile({...video, rootPath:root, scanId, size:11});
    assert.throws(() => index.saveReview(photo.id, 2, input), /变化/);
  } finally { index.close(); rmSync(root, {recursive:true,force:true}); }
});

void test('save queue serializes revisions, retains last edit after failure and retries', async () => {
  const writes: Array<{revision:number;plate:string}> = [];
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => {release = resolve;});
  let fail = false;
  const saved: ReviewRecord[] = [];
  const errors: string[] = [];
  const queue = new ReviewSaveQueue(0, null, async (revision, value) => {
    writes.push({revision,plate:value.fields.plate});
    if (revision === 0) await gate;
    if (fail) throw new Error('disk unavailable');
    return {eventId:'photo',revision:revision+1,updatedAt:'now',draft:value,status:value.status,exports:[]};
  }, record => saved.push(record), error => errors.push(error));
  queue.enqueue(draft());
  queue.enqueue({...draft(), fields:{...draft().fields,plate:'second'}});
  queue.enqueue({...draft(), fields:{...draft().fields,plate:'last'}});
  release!();
  assert.equal(await queue.flush(), true);
  assert.deepEqual(writes, [{revision:0,plate:'粤B12345'},{revision:1,plate:'last'}]);
  fail = true;
  queue.enqueue({...draft(),fields:{...draft().fields,plate:'retry'}});
  assert.equal(await queue.flush(), false);
  assert.equal(queue.revision, 2); assert.equal(queue.isPending, true);
  fail = false;
  assert.equal(await queue.flush(), true);
  assert.equal(saved.at(-1)?.draft.fields.plate,'retry');
  assert.equal(queue.revision, 3); assert.deepEqual(errors, ['disk unavailable']);
});

void test('save queue does not retry a committed revision when its UI observer throws', async () => {
  let writes = 0;
  const queue = new ReviewSaveQueue(0, null, async (revision, value) => {
    writes += 1;
    return { eventId: 'photo', revision: revision + 1, updatedAt: 'now', draft: value, status: value.status, exports: [] };
  }, () => { throw new Error('unmounted observer'); }, () => { throw new Error('observer error must not surface'); });
  queue.enqueue(draft());
  assert.equal(await queue.flush(), true);
  assert.equal(writes, 1);
  assert.equal(queue.revision, 1);
  assert.equal(queue.isPending, false);
  assert.equal(queue.error, null);
});

void test('save queue treats a non-advancing response revision as a failed write', async () => {
  const value = draft();
  const queue = new ReviewSaveQueue(2, null, async () => ({
    eventId: 'photo',
    revision: 2,
    updatedAt: 'now',
    draft: value,
    status: value.status,
    exports: [],
  }), () => {}, () => {});
  queue.enqueue(value);
  assert.equal(await queue.flush(), false);
  assert.equal(queue.revision, 2);
  assert.equal(queue.isPending, true);
  assert.match(queue.error ?? '', /无效的复核版本/u);
});

void test('evidence origin survives parsing and legacy evidence is protected', () => {
  const value = {...draft(), status:'unreviewed' as const, evidence: []};
  for (const evidenceOrigin of ['manual','automatic','unknown'] as const) {
    assert.equal(parseReviewDraft({...value,evidenceOrigin}).evidenceOrigin,evidenceOrigin);
  }
  assert.equal(resolvedEvidenceOrigin({evidence:[{role:'during',videoId:'v',sourceFingerprint:'s',offsetSeconds:1,manualConfirmed:false,plateReadable:false}]}),'unknown');
  assert.equal(resolvedEvidenceOrigin({evidenceOrigin:'automatic',evidence:[]}),'automatic');
  assert.throws(()=>parseReviewDraft({...value,evidenceOrigin:'invalid'}));
});

void test('lifecycle SQL filters partition cases, commands are guarded, and old platform results survive edits',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'case-flow-')));const path=join(root,'index.sqlite');let index=new MediaIndex(path);
 try {
  const scanId=index.beginScan(root);
  const add=(kind:'photo'|'video')=>index.upsertMediaFile({path:join(root,kind),rootPath:root,relativePath:kind,name:kind,extension:kind==='photo'?'jpg':'mp4',kind,mimeType:kind==='photo'?'image/jpeg':'video/mp4',size:10,mtimeMs:1000,scanId}).file;
  const photo=add('photo'),video=add('video');index.setMediaMetadata(video.id,{capturedAt:'2026-09-05T04:00:00Z',durationMs:60000});
  const input=draft(index.reviewSourceKey(photo.id,video.id,5),video.id);
  input.evidence=(['before','during','after'] as const).map((role,i)=>({role,videoId:video.id,sourceFingerprint:index.fingerprint(video),offsetSeconds:22+i*3,manualConfirmed:true,plateReadable:role==='during'}));
  index.saveReview(photo.id,0,input);
  assert.equal(index.listHistoryCases({stage:'awaiting_export'}).total,1);
  index.recordImport('batch-test',photo.id,true);
  assert.equal(index.listHistoryCases({batchId:'batch-test'}).rows[0].importedNew,true);
  assert.equal(index.listHistoryCases({batchId:'other'}).total,0);
  index.recordReviewExport(photo.id,1,{caseId:'export1',casePath:root});
  assert.equal(index.listHistoryCases({stage:'awaiting_submission'}).total,1);
  index.caseCommand(photo.id,1,'command-submit-1','submit');
  index.caseCommand(photo.id,1,'command-submit-1','submit');
  assert.equal(index.listHistoryCases({stage:'awaiting_review'}).total,1);
  assert.throws(()=>index.caseCommand(photo.id,2,'command-ignore-1','ignore'),/保留/);
  assert.throws(()=>index.caseCommand(photo.id,0,'command-stale-1','approved'),/更新/);
  index.caseCommand(photo.id,2,'command-approve-1','approved','平台已通过');
  assert.equal(index.listHistoryCases({stage:'approved'}).total,1);
  assert.throws(()=>index.caseCommand(photo.id,2,'command-racing-result','rejected'),/更新/);
  index.close();index=new MediaIndex(path);
  assert.equal(index.getHistoryCase(photo.id)?.workflowState,'approved');
  index.saveReview(photo.id,1,{...input,status:'unreviewed',fields:{...input.fields,plate:'粤B98765'}});
  assert.equal(index.getHistoryCase(photo.id)?.workflowState,'unreviewed');
  assert.equal(index.platformHistory(photo.id).length,1);
  const stages=['unreviewed','awaiting_export','awaiting_submission','awaiting_review','approved','rejected','ignored'] as const;
  assert.equal(stages.reduce((n,stage)=>n+index.listHistoryCases({stage}).total,0),index.listHistoryCases().total);
  index.caseCommand(photo.id,4,'command-ignore-2','ignore');
  assert.throws(()=>index.saveReview(photo.id,2,input),/已忽略/);
  index.caseCommand(photo.id,5,'command-restore-2','restore');
  assert.equal(index.getHistoryCase(photo.id)?.workflowState,'unreviewed');
 } finally {index.close();rmSync(root,{recursive:true,force:true});}
});
