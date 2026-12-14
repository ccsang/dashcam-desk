import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MediaIndex} from '../lib/storage/media-index.ts';
import type {ReviewDraft} from '../lib/review/document.ts';
import type {SubmissionJob} from '../lib/submission/types.ts';
import {localSubmissionAdapter} from '../lib/submission/queue.ts';
import {caseStates} from '../lib/history/lifecycle.ts';
import {reviewIssues} from '../lib/review/readiness.ts';
import {readOfflineReport} from '../lib/history/offline-report.ts';
import {
  OFFLINE_REPORT_REGIONS,
  effectiveOfflineChannel,
  isPlainPhoneNumber,
  renderOfflineReport,
} from '../lib/export/case-summary.ts';

void test('offline referral persists independently of evidence/export, cancels waiting jobs and excludes platform operations',async ()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'offline-referral-'))),db=join(root,'index.sqlite');
  let index=new MediaIndex(db);
  try {
    const scan=index.beginScan(root);
    const add=(kind:'photo'|'video')=>index.upsertMediaFile({path:join(root,kind),rootPath:root,relativePath:kind,name:kind,extension:kind==='video'?'mp4':'jpg',kind,mimeType:kind==='video'?'video/mp4':'image/jpeg',size:10,mtimeMs:1000,scanId:scan}).file;
    const photo=add('photo'),video=add('video');index.setMediaMetadata(video.id,{capturedAt:'2026-10-13T00:00:00Z',durationMs:60000});
    const draft:ReviewDraft={sourceKey:index.reviewSourceKey(photo.id,video.id,0),videoId:video.id,videoStartTime:'2026-10-13T00:00:00Z',videoDurationSeconds:60,originalPhotoTime:null,timeOffsetSeconds:0,eventTime:'2026-10-13T00:00:03Z',fields:{plate:'',road:'测试路',direction:'东',nearbyIntersection:'测试路口',violationType:'应急车道行驶',violationCode:''},dirty:{},analysis:null,status:'unreviewed',gps:{latitude:'22.5',longitude:'113.9',sourceCoordinateSystem:'WGS-84',source:'manual',confirmed:true},evidence:(['before','during','after'] as const).map((role,i)=>({role,videoId:video.id,sourceFingerprint:index.fingerprint(video),offsetSeconds:1+i*2,manualConfirmed:true,plateReadable:false}))};
    index.saveReview(photo.id,0,draft);
    assert.throws(()=>index.saveReview(photo.id,1,{...draft,status:'confirmed'}),/车牌/);
    const job:SubmissionJob={id:'queued-offline-job',caseId:photo.id,exportId:'',fingerprint:'',action:'submit',state:'queued',plate:'',eventTime:draft.eventTime,type:4,createdAt:'now',updatedAt:'now',message:'',progress:0};
    index.saveAutomaticSubmission(job);
    index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-transfer-request','transfer_offline','车牌反光，去辖区交警反馈');
    assert.equal(index.listAutomaticSubmissions()[0].state,'cancelled');
    assert.equal(index.getHistoryCase(photo.id)?.workflowState,'offline_pending');
    assert.equal(index.listHistoryCases({stage:'offline_pending'}).total,1);
    assert.equal(index.listHistoryCases({stage:'unreviewed'}).total,0);
    const beforeExport = await readOfflineReport(index, photo.id);
    assert.ok(beforeExport);
    assert.equal(beforeExport.exportFolder, undefined);
    assert.equal(beforeExport.originalVideo, undefined);
    assert.equal(index.getReview(photo.id)?.draft.fields.plate,'');
    assert.deepEqual(index.getReview(photo.id)?.draft.evidence,draft.evidence);
    const confirmed={...draft,status:'confirmed' as const};
    index.saveReview(photo.id,1,confirmed);
    index.recordReviewExport(photo.id,2,{caseId:'local-offline-export',casePath:root});
    assert.equal(index.getHistoryCase(photo.id)?.workflowState,'offline_pending');
    const metadataPath = join(root, 'metadata.json');
    const metadata = {
      caseId: 'local-offline-export',
      event: { ...draft.fields, time: '2026-10-13T00:00:08Z', road: '导出时道路', eventSourceVideoId: 'event-video' },
      source: { files: [
        { id: 'primary-video', file: 'original.mp4', sizeBytes: 7 },
        { id: 'event-video', file: 'original_02.mov', sizeBytes: 7 },
        { id: 'linked-file', file: 'original_03.mp4', sizeBytes: 7 },
      ] },
      upload: { file: 'upload.mp4' },
    };
    writeFileSync(metadataPath, JSON.stringify(metadata));
    for (const name of ['original.mp4', 'original_02.mov', 'original_04.mp4', 'upload.mp4', '01_before.jpg', '02_during.jpg', '03_after.jpg'])
      writeFileSync(join(root, name), 'fixture');
    symlinkSync(join(root, 'upload.mp4'), join(root, 'original_03.mp4'));
    const report = await readOfflineReport(index, photo.id);
    assert.ok(report);
    assert.equal(report.originalVideo, 'original_02.mov');
    assert.equal(report.exportFolder, root);
    const reporter = { name: '测试\n姓名', phone: '13900000000' };
    const text = renderOfflineReport({ ...report, reporter }, { ...reporter, channel: '交警窗口' });
    assert.match(text, /举报人姓名：测试 姓名\n举报人报警电话：13900000000/u);
    assert.match(text, /事发时间：2026-10-13 08:00:08\n事发地点：导出时道路/u);
    assert.match(text, /车牌号码：未能辨认/u);
    assert.match(text, /举报渠道：交警窗口$/u);
    assert.doesNotMatch(text, /行车记录仪原视频/u);
    assert.doesNotMatch(text, /original\.mp4|upload\.mp4|证据图片|车牌反光|\/api\/local/u);
    assert.equal(isPlainPhoneNumber('abc123def456'), false);
    assert.equal(isPlainPhoneNumber('13900000000'), true);
    assert.equal(isPlainPhoneNumber('0755-83333333'), true);
    assert.deepEqual(
      [...(OFFLINE_REPORT_REGIONS.find((r) => r.id === 'shenzhen')?.channels ?? [])],
      ['三长信箱', '873 留言板', '民意速办', '其他'],
    );
    assert.equal(effectiveOfflineChannel('其他', '深圳市长热线'), '深圳市长热线');
    assert.equal(effectiveOfflineChannel('民意速办', '忽略'), '民意速办');
    writeFileSync(metadataPath, JSON.stringify({ ...metadata, event: { ...metadata.event, eventSourceVideoId: 'linked-file' } }));
    assert.equal((await readOfflineReport(index, photo.id))?.originalVideo, undefined);
    rmSync(metadataPath);
    assert.equal((await readOfflineReport(index, photo.id))?.originalVideo, 'original.mp4');
    writeFileSync(metadataPath, JSON.stringify(metadata));
    index.saveReview(photo.id, 2, { ...confirmed, fields: { ...confirmed.fields, road: '后来编辑的道路' } });
    const priorExport = await readOfflineReport(index, photo.id);
    assert.equal(priorExport?.needsReexport, true);
    assert.equal(priorExport?.snapshot.road, '导出时道路');
    assert.equal(priorExport?.originalVideo, report.originalVideo);
    const adapter=localSubmissionAdapter(index,async()=>{throw Error('must not export for platform');});
    assert.throws(()=>adapter.snapshot(photo.id,'submit'),/线下/);
    assert.throws(()=>adapter.snapshot(photo.id,'sync'),/线下/);
    assert.throws(()=>index.setCaseSubmission(photo.id,{submitted:true}),/线下/);
    assert.throws(()=>index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-ignore-forbidden','ignore'),/已提交/);
    assert.throws(()=>index.caseCommand(photo.id,0,'offline-stale-request','offline_reported'),/更新/);
    const revision=index.workflowRevision(photo.id);
    index.caseCommand(photo.id,revision,'offline-reported-request','offline_reported','已向辖区交警反馈，等回复');
    index.caseCommand(photo.id,revision,'offline-reported-request','offline_reported','已向辖区交警反馈，等回复');
    assert.equal(index.getHistoryCase(photo.id)?.workflowState,'offline_reported');
    const date=index.getOfflineReferral(photo.id)?.reportedAt;
    assert.ok(date);assert.equal(index.getHistoryCase(photo.id)?.submission.status,'not_submitted');
    index.close();index=new MediaIndex(db);
    assert.equal(index.getHistoryCase(photo.id)?.workflowState,'offline_reported');
    index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-note-request','update_offline','交警已接收材料');
    assert.equal(index.getOfflineReferral(photo.id)?.reportedAt,date);
    assert.equal(index.getOfflineReferral(photo.id)?.note,'交警已接收材料');
    assert.equal(caseStates.reduce((n,stage)=>n+index.listHistoryCases({stage}).total,0),1);
    index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-online-request','offline_online');
    assert.equal(index.getOfflineReferral(photo.id),null);
    assert.equal(index.getReview(photo.id)?.exports.length,1);
    assert.throws(()=>localSubmissionAdapter(index,async()=>{throw Error('must not submit');}).snapshot(photo.id,'submit'),/车牌/);
    for(const state of ['uploading','uncertain'] as const) {
      index.saveAutomaticSubmission({...job,state});
      assert.throws(()=>index.caseCommand(photo.id,index.workflowRevision(photo.id),`offline-block-${state}`,'transfer_offline'),/任务/);
      assert.equal(index.getOfflineReferral(photo.id),null);
    }
    const videos=[{id:video.id,fingerprint:index.fingerprint(video),startTime:draft.videoStartTime,durationSeconds:60}];
    const input={stale:false,fields:draft.fields,gps:draft.gps!,frames:draft.evidence!,videos,eventTime:draft.eventTime,videoStartTime:draft.videoStartTime,videoDurationSeconds:60};
    assert.deepEqual(reviewIssues({...input,offline:true}),[]);
    assert.ok(reviewIssues(input).some(issue=>issue.id==='case-plate'));
  }finally{index.close();rmSync(root,{recursive:true,force:true});}
});
