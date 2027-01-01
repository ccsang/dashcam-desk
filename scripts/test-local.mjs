import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,statSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';

const temporary=mkdtempSync(join(tmpdir(),'local-runtime-'));
function startRuntime() {
  const child=spawn(process.execPath,[resolve('dist/local/server.mjs')],{env:{...process.env,PORT:'0',ACCIDANT_DESKTOP_TOKEN:'local-integration-desktop-token',
    LOCAL_DATABASE_PATH:join(temporary,'index.sqlite'),LOCAL_TELEMETRY_ROOT:join(temporary,'telemetry'),
    LOCAL_MEDIA_CACHE_DIR:join(temporary,'media-cache'),LOCAL_OCR_CACHE_DIR:join(temporary,'ocr-cache'),
    LOCAL_SUBMISSION_PROFILE_PATH:join(temporary,'private/profile.json')},stdio:['ignore','pipe','pipe']});
  const ready=new Promise((resolvePromise,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('本地服务未能在 15 秒内启动。')),15000);
    let output = '';
    const cleanup=()=>clearTimeout(timeout);
    child.once('error',error=>{cleanup();reject(error);});
    child.once('exit',code=>{cleanup();reject(new Error(`启动进程退出：${code}`));});
    child.stdout.on('data',chunk=>{output+=String(chunk);const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){cleanup();resolvePromise(match[0]);}});
    child.stderr.on('data',chunk=>process.stderr.write(chunk));
  });
  return {child,ready};
}
let {child,ready}=startRuntime();
let base;
try {
  base=await ready;
  const page=await fetch(base);assert.equal(page.status,200);
  const html=await page.text();const asset=html.match(/src="([^"]+\.js)"/)?.[1];assert.ok(asset);
  assert.equal((await fetch(base+asset)).status,200);
  const health=await fetch(base+'/api/local/health');assert.equal(health.status,200);const healthPayload=await health.json();assert.equal(healthPayload.ok,true);assert.equal(healthPayload.tools.ffmpeg.available,true);assert.equal(typeof healthPayload.tools.ocr.available,'boolean');
  const desktopFolder = (token) => fetch(base+'/api/local/desktop/export-folder', {
    method:'POST', headers:{'Content-Type':'application/json', ...(token ? {'x-accidant-desktop-token':token} : {})},
    body:JSON.stringify({directory:temporary}),
  });
  assert.equal((await desktopFolder()).status,404);
  assert.equal((await desktopFolder('wrong-token')).status,404);
  assert.equal((await desktopFolder('local-integration-desktop-token')).status,404, 'Even trusted desktop calls cannot open unrecorded folders');
  const video=join(temporary,'20260905_120000.MP4');
  writeFileSync(join(temporary,'._20260905_120002.JPG'),'AppleDouble metadata');
  writeFileSync(join(temporary,'._20260905_120000.MP4'),'AppleDouble metadata');
  writeFileSync(join(temporary,'20260905_120002.JPG'),Buffer.from([255,216,255,217]));
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=160x90:r=30:d=4','-c:v','libx264',video]);
  for(const second of ['04','08','12'])writeFileSync(join(temporary,`20260905_1200${second}.MP4`),readFileSync(video));
  const response=await fetch(base+'/api/local/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({directory:temporary,timeOffsetSeconds:0})});
  assert.equal(response.status,200);const scan=await response.json();assert.equal(scan.events.length,1);
  assert.equal(scan.events[0].relatedVideos.length,4);
  assert.ok(scan.events[0].relatedVideos.some(video=>video.name==='20260905_120012.MP4'));
  const event=scan.events[0];
  const regionRequest={photoId:event.photo.id,videoId:event.match.video.id,regionVideoId:event.match.video.id,sourceFingerprint:event.match.video.fingerprint,eventTime:event.eventTime,offsetSeconds:1,box:{x:.1,y:.1,width:.5,height:.5}};
  const region=body=>fetch(base+'/api/local/plate-region',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await region({...regionRequest,box:{x:.9,y:0,width:.5,height:.5}})).status,400);
  assert.equal((await region({...regionRequest,regionVideoId:'unknown'})).status,409);
  assert.equal((await region({...regionRequest,sourceFingerprint:'stale'})).status,409);
  assert.equal((await region({...regionRequest,offsetSeconds:4.1})).status,409);
  assert.equal((await fetch(base+'/api/local/frame/'+event.match.video.id+'?offset=4&source='+event.match.video.fingerprint+'&snap=previous')).status,200);
  const draft={sourceKey:event.sourceKey,videoId:event.match.video.id,videoStartTime:event.match.video.startTime,videoDurationSeconds:event.match.video.durationSeconds,originalPhotoTime:event.originalPhotoTime,timeOffsetSeconds:0,eventTime:event.eventTime,fields:{plate:'',road:'',direction:'',nearbyIntersection:'',violationType:'',violationCode:''},dirty:{},analysis:{trace:'x'.repeat(120000)},status:'unreviewed'};
  const saveLarge=await fetch(base+'/api/local/reviews/'+event.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({revision:0,draft})});
  assert.equal(saveLarge.status,200);assert.equal((await saveLarge.json()).draft.analysis.trace.length,120000);
  // Exercise a real in-flight migration: draft writes must remain available,
  // while file operations remain locked and relocation must preserve the edit.
  const migrationRoot=realpathSync(temporary);
  const oldRoot=join(migrationRoot,'old-exports'),newRoot=join(migrationRoot,'new-exports'),exportPath=join(oldRoot,'test-export');
  mkdirSync(exportPath,{recursive:true});mkdirSync(newRoot);
  writeFileSync(join(exportPath,'material.bin'),Buffer.alloc(64*1024*1024,7));
  const testDb=new DatabaseSync(join(temporary,'index.sqlite'));
  try {
    testDb.prepare('UPDATE event_reviews SET exports_json=? WHERE event_id=?').run(JSON.stringify([{caseId:'test-export',casePath:exportPath,revision:1,exportedAt:new Date().toISOString()}]),event.id);
    const migrating=fetch(base+'/api/local/settings',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({outputDirectory:newRoot,retentionDays:null,migrate:true,sourceDirectory:oldRoot})});
    let busy=false;
    for(let attempt=0;attempt<500;attempt++) {
      const progress=await fetch(base+'/api/local/storage-progress').then(r=>r.json());
      if(progress?.running){busy=true;break;}
      await new Promise(resolvePromise=>setTimeout(resolvePromise,10));
    }
    assert.equal(busy,true,'migration must be active while testing concurrent saves');
    const blocked=await fetch(base+'/api/local/export-case',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    assert.equal(blocked.status,409,'export remains blocked during migration');
    for(const path of ['/api/local/analyze-event','/api/local/recognize-plate-range','/api/local/plate-region','/api/local/frame-timeline','/api/local/export-range-info']) {
      const response=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
      const payload=await response.json();
      assert.notEqual(payload.error?.code,'storage_busy',`${path} must reach its own validation during migration`);
    }
    const state=await fetch(base+'/api/local/history/'+event.id+'/state').then(r=>r.json());
    const command=(action,revision,requestId)=>fetch(base+'/api/local/history/'+event.id+'/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({command:action,revision,requestId})});
    const unsafe=await command('reselect_evidence',state.revision,'migration-unsafe-command');
    assert.equal((await unsafe.json()).error?.code,'storage_busy');
    const ignored=await command('ignore',state.revision,'migration-ignore-command');
    assert.equal(ignored.status,200,await ignored.clone().text());
    const ignoredState=await fetch(base+'/api/local/history/'+event.id+'/state').then(r=>r.json());
    const restored=await command('restore',ignoredState.revision,'migration-restore-command');
    assert.equal(restored.status,200,await restored.clone().text());
    const editedDraft={...draft,fields:{...draft.fields,road:'迁移期间编辑的道路'}};
    const concurrentSave=await fetch(base+'/api/local/reviews/'+event.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({revision:1,draft:editedDraft})});
    assert.equal(concurrentSave.status,200,await concurrentSave.clone().text());
    assert.equal((await concurrentSave.json()).draft.fields.road,'迁移期间编辑的道路');
    const migrated=await migrating;
    assert.equal(migrated.status,200,await migrated.clone().text());
    const migratedReview=await fetch(base+'/api/local/reviews/'+event.id).then(r=>r.json());
    assert.equal(migratedReview.draft.fields.road,'迁移期间编辑的道路');
    assert.equal(migratedReview.exports[0].casePath,join(newRoot,'test-export'));
    testDb.prepare('UPDATE event_reviews SET exports_json=? WHERE event_id=?').run('[]',event.id);
  } finally {testDb.close();}
  const reopened=await fetch(base+'/api/local/history/'+event.id).then(r=>r.json());
  assert.equal(reopened.offline,false);assert.equal(reopened.event.match.video.id,event.match.video.id);
  assert.equal(reopened.review.draft.analysis.trace.length,120000);
  assert.equal(reopened.event.relatedVideos.length,4,'saved review restores context without rematching');
  mkdirSync(join(temporary,'GPS'));
  writeFileSync(join(temporary,'GPS','20260905.dat'),'20260905120002,22.6,N,113.9,E,0,12\n');
  const recoveredGps=await fetch(base+'/api/local/history/'+event.id).then(r=>r.json());
  assert.equal(recoveredGps.event.gps.latitude,22.6,'reopening an empty draft recovers only this event GPS');
  assert.equal(recoveredGps.event.gps.longitude,113.9);
  assert.equal(recoveredGps.event.gpsSource,'gps-dat');
  assert.equal(recoveredGps.review.draft.gps,undefined,'read-only source recovery never changes a saved confirmation');
  const sourceRevision=await fetch(base+'/api/local/history/'+event.id+'/state').then(r=>r.json());
  const additionalRequest={revision:sourceRevision.revision,requestId:'local-add-second-vehicle'};
  const addVehicle=(caseId,body)=>fetch(base+'/api/local/history/'+caseId+'/additional-case',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  assert.equal((await addVehicle(event.id,{...additionalRequest,revision:999})).status,409);
  assert.equal((await addVehicle(event.id,{...additionalRequest,requestId:'bad'})).status,400);
  const addedResponse=await addVehicle(event.id,additionalRequest);
  assert.equal(addedResponse.status,200);
  const added=await addedResponse.json();
  assert.notEqual(added.case.caseId,event.id);
  assert.equal(added.offline,false);
  assert.equal(added.event.id,added.case.caseId);
  assert.equal(added.event.photo.id,added.case.caseId);
  assert.equal(added.event.match.video.id,event.match.video.id);
  assert.deepEqual(added.review.draft.evidence,[]);
  assert.equal(added.review.draft.analysis,null);
  assert.equal(added.case.submission.status,'not_submitted');
  assert.equal((await addVehicle(event.id,additionalRequest).then(r=>r.json())).case.caseId,added.case.caseId);
  const updatedVehicle=await fetch(base+'/api/local/reviews/'+added.case.caseId,{
    method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision:added.review.revision,draft:{...added.review.draft,fields:{...added.review.draft.fields,plate:'粤B67890'}}}),
  });
  assert.equal(updatedVehicle.status,200);
  const thirdResponse=await addVehicle(added.case.caseId,{revision:added.review.revision+1,requestId:'local-add-third-vehicle'});
  assert.equal(thirdResponse.status,200);
  const third=await thirdResponse.json();
  assert.notEqual(third.case.caseId,added.case.caseId);
  assert.equal(third.review.draft.fields.plate,'');
  assert.equal(third.event.match.video.id,event.match.video.id);
  const unchangedSource=await fetch(base+'/api/local/history/'+event.id).then(r=>r.json());
  assert.equal(unchangedSource.review.revision,reopened.review.revision);
  assert.equal(unchangedSource.review.draft.analysis.trace.length,120000);
  const additionalRange=await fetch(base+added.event.match.video.streamUrl,{headers:{Range:'bytes=0-31'}});
  assert.equal(additionalRange.status,206);
  const invalidSearch=await fetch(base+'/api/local/location/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:''})});
  assert.equal(invalidSearch.status,400);
  const badRange=await fetch(base+'/api/local/recognize-plate-range',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({photoId:event.photo.id,videoId:event.match.video.id,eventTime:event.eventTime,eventOffsetSeconds:event.match.eventOffsetSeconds,videoDurationSeconds:event.match.video.durationSeconds,enableAi:false,range:{startSeconds:0,endSeconds:1,sourceVideoIds:['unknown']}})});
  assert.notEqual(badRange.status,200,'range recognition refuses sources outside the matched context');
  const oversized=await fetch(base+'/api/local/reviews/'+event.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({revision:1,draft:{...draft,analysis:{trace:'x'.repeat(2*1024*1024)}}})});assert.equal(oversized.status,413);
  const telemetryOversized=await fetch(base+'/api/local/telemetry',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({padding:'x'.repeat(70000)})});assert.equal(telemetryOversized.status,413);
  const range=await fetch(base+scan.events[0].match.video.streamUrl,{headers:{Range:'bytes=0-31'}});
  assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,32);
  assert.equal(range.headers.get('content-range'),`bytes 0-31/${statSync(video).size}`);
  const foreign=await fetch(base+'/api/local/scan',{method:'POST',headers:{Origin:'https://unrelated.invalid','Content-Type':'application/json'},body:'{}'});assert.equal(foreign.status,403);
  const broken=join(temporary,'broken.sqlite');writeFileSync(broken,'deliberately corrupt database');
  const recovered=join(temporary,'recovered');
  const recovery=JSON.parse(execFileSync(process.execPath,[resolve('dist/local/recover.mjs'),broken,temporary,recovered],{encoding:'utf8'}));
  assert.equal(recovery.stats.photos,1);assert.equal(recovery.stats.videos,4);assert.equal(recovery.stats.matched,1);
  assert.equal(readFileSync(broken,'utf8'),'deliberately corrupt database');
  assert.equal(readFileSync(join(recovered,'preserved-broken.sqlite'),'utf8'),'deliberately corrupt database');
  writeFileSync(join(temporary,'20260905_120040.JPG'),Buffer.from([255,216,255,217]));
  const gapResponse=await fetch(base+'/api/local/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({directory:temporary,timeOffsetSeconds:0})});
  assert.equal(gapResponse.status,200);
  const gapScan=await gapResponse.json();
  assert.equal(gapScan.stats.matched,1);assert.equal(gapScan.stats.unmatched,1);
  assert.ok(gapScan.warnings.some(warning=>warning.includes('仅找到附近候选')));
  // A MOV without a readable clock must not inherit its apparent filename time.
  writeFileSync(join(temporary,'20260905_120040.mov'),readFileSync(video));
  let lastClockScan;
  for(let pass=0;pass<2;pass++){
    const clockResponse=await fetch(base+'/api/local/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({directory:temporary,timeOffsetSeconds:0})});
    assert.equal(clockResponse.status,200);
    const clockScan=await clockResponse.json();lastClockScan=clockScan;
    assert.equal(clockScan.stats.matched,1);
    assert.ok(clockScan.warnings.some(warning=>warning.includes('片段起点待确认')));
    assert.ok(clockScan.events.every(event=>!event.match?.video.name.endsWith('.mov')));
  }
  const pending=lastClockScan.clockVideos.find(item=>item.name.endsWith('.mov'));
  assert.equal(pending.startTime,null);
  const calibration={sourceFingerprint:pending.sourceFingerprint,clockRevision:pending.clockRevision,frameOffsetSeconds:1,frameTime:'2026-09-05T12:00:41+08:00',confirmed:true};
  const calibrate=body=>fetch(base+'/api/local/video-clock/'+pending.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  for(const invalid of [{...calibration,confirmed:false},{...calibration,sourceFingerprint:'stale'},{...calibration,frameOffsetSeconds:4},{...calibration,frameTime:'2026-02-30T12:00:41+08:00'}])assert.equal((await calibrate(invalid)).status,invalid.sourceFingerprint==='stale'?409:400);
  const savedClock=await calibrate(calibration);assert.equal(savedClock.status,200);
  assert.equal((await savedClock.json()).manualClock.startTime,'2026-09-05T04:00:40.000Z');
  assert.equal((await calibrate(calibration)).status,409);
  const rescanClock=async()=>{const response=await fetch(base+'/api/local/scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({directory:temporary,timeOffsetSeconds:0})});assert.equal(response.status,200);return response.json();};
  const calibrated=await rescanClock();
  assert.equal(calibrated.stats.matched,2);
  assert.equal(calibrated.clockVideos.find(item=>item.id===pending.id).timestampSource,'manual');
  const calibratedEvent=calibrated.events.find(event=>event.photo.name==='20260905_120040.JPG');
  assert.equal(calibratedEvent.match.eventOffsetSeconds,0);
  assert.equal(calibratedEvent.match.video.timestampSource,'manual');
  const preview=await fetch(base+'/api/local/frame/'+pending.id+'?offset=1&source='+pending.sourceFingerprint);
  assert.equal(preview.status,200);
  assert.equal((await rescanClock()).stats.matched,2);
  assert.notEqual(calibrated.events.find(event=>event.photo.name==='20260905_120002.JPG').sourceKey,lastClockScan.events.find(event=>event.photo.name==='20260905_120002.JPG').sourceKey);
  writeFileSync(join(temporary,'20260905_120040.mov'),Buffer.concat([readFileSync(video),Buffer.from([0])]));
  const changed=await rescanClock();
  assert.equal(changed.stats.matched,1);
  assert.equal(changed.clockVideos.find(item=>item.id===pending.id).startTime,null);
  assert.equal((await calibrate({...calibration,clockRevision:changed.clockVideos.find(item=>item.id===pending.id).clockRevision})).status,409);
  const staged = join(temporary, 'rollout-fixture');
  mkdirSync(staged);
  const original = join(staged, '20260907_120000.MP4');
  writeFileSync(original, readFileSync(video));
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=gray:s=160x90','-frames:v','1',join(staged,'20260907_120002.JPG')]);
  /** @param {string} path @param {unknown} body @param {'POST'|'PUT'} method */
  const json = (path, body, method='POST') => {
    const options = {headers:{'content-type':'application/json'},body:JSON.stringify(body)};
    return method === 'PUT' ? fetch(base+path,{...options,method:'PUT'}) : fetch(base+path,{...options,method:'POST'});
  };
  const stagedScan = await json('/api/local/scan',{directory:staged,timeOffsetSeconds:0});
  assert.equal(stagedScan.status,200);
  const stagedEvent = (await stagedScan.json()).events[0];
  const main = stagedEvent.match.video;
  const keys = ['navigation','plate','catalog','backgroundExport'];
  const settings = () => fetch(base+'/api/local/review-features').then(r=>r.json());
  assert.deepEqual(await settings(),Object.fromEntries(keys.map(k=>[k,true])));
  const disableTrial = await json('/api/local/review-features',{feature:'backgroundExport',enabled:false},'PUT');
  assert.equal(disableTrial.status,200);
  assert.equal((await disableTrial.json()).backgroundExport,false);
  const trial = await json('/api/local/review-features',{feature:'backgroundExport',enabled:true},'PUT');
  assert.equal(trial.status,200);
  assert.equal((await trial.json()).backgroundExport,true);
  assert.equal((await json('/api/local/review-features',{feature:'bogus',enabled:true},'PUT')).status,400);
  const next = async(ids, mode='review') => {
    const response = await json('/api/local/history/queue/next',{ids,mode});
    assert.equal(response.status,200);
    return (await response.json()).event;
  };
  assert.equal((await next(['abcdef00000000000000000000000000', stagedEvent.id])).id,stagedEvent.id);
  const savedUrl = '/api/local/reviews/' + stagedEvent.id;
  const confirmed = {
    sourceKey:stagedEvent.sourceKey, videoId:main.id, videoStartTime:main.startTime, videoDurationSeconds:main.durationSeconds,
    originalPhotoTime:stagedEvent.originalPhotoTime, timeOffsetSeconds:0, eventTime:stagedEvent.eventTime,
    fields:{plate:'粤B76543',road:'隔离测试路',direction:'东行',nearbyIntersection:'测试路口',violationType:'隔离测试行为',violationCode:'81001'},
    dirty:{}, status:'confirmed', analysis:null, evidenceOrigin:'manual',
    evidence:['before','during','after'].map((role,i)=>({role,videoId:main.id,sourceFingerprint:main.fingerprint,offsetSeconds:i+1,manualConfirmed:true,plateReadable:i===1})),
    gps:{latitude:'22.6',longitude:'113.9',sourceCoordinateSystem:'WGS-84',confirmed:true,source:'manual'},
  };
  const usage={sessionId:'rollout-integration-session',visitId:'rollout-integration-visit',clientVersion:'desk-2026.12.2',source:'workbench',featureBits:15};
  const save = (revision,draft) => json(savedUrl,{revision,draft,usage},'PUT');
  const first = await save(0,confirmed);
  assert.equal(first.status,200,await first.clone().text());
  const eventKey=crypto.randomUUID();
  const browserRows=[
    {...usage,name:'review_open',eventId:stagedEvent.id,elapsedMs:0,eventKey},
    {...usage,name:'review_completed',eventId:stagedEvent.id,elapsedMs:120,revision:1,eventKey:crypto.randomUUID()},
  ];
  const telemetry = await json('/api/local/telemetry',{events:[
    ...browserRows,browserRows[0],
    {...browserRows[0],name:'feature_interaction',feature:'receipt',action:'view',eventKey:crypto.randomUUID(),
      token:'private-integration-token',plate:confirmed.fields.plate,location:confirmed.fields.road,
      receipt:'private-integration-receipt',path:temporary},
    {...browserRows[0],eventId:'../invalid'},
  ]});
  assert.equal(telemetry.status,200);
  assert.deepEqual(await telemetry.json(),{ok:true,accepted:4,rejected:1});
  const checkResult = await json('/api/local/submission-queue/session/check',{
    usage:{...usage,source:'tasks',visitId:undefined,featureBits:undefined},
  });
  assert.equal(checkResult.status,409);
  assert.equal((await checkResult.json()).error?.code,'transport_unavailable');
  assert.equal((await fetch(base+'/api/local/submission-queue')).status,200);
  assert.equal(await next([stagedEvent.id]),null,'confirmed cases are skipped in an unreviewed queue');
  assert.equal((await next([stagedEvent.id],'browse')).id,stagedEvent.id);
  const background = (reviewRevision,requestId,retryOf,photoId=stagedEvent.id) =>
    json('/api/local/export-case',{background:true,photoId,reviewRevision,requestId,retryOf,usage});
  const jobStatus = (requestId,wait=false) => fetch(base+'/api/local/export-requests/'+requestId+(wait?'?wait=1':'')).then(r=>r.json());
  const awaitExport = async requestId => {
    for(let attempt=0;attempt<60;attempt++) {
      const state=await jobStatus(requestId,true);
      if(state?.status && state.status!=='running')return state;
      await new Promise(done=>setTimeout(done,60));
    }
    throw Error('导出任务未结束');
  };
  const requestId=crypto.randomUUID();
  const accepted = await background(1,requestId);
  assert.equal(accepted.status,202,await accepted.clone().text());
  const frozen = await accepted.json();
  assert.equal(frozen.status,'running');
  assert.match(frozen.materialHash,/^[a-f0-9]{64}$/u);
  assert.equal((await background(1,requestId)).status,200,'the same command reattaches');
  assert.equal((await background(2,requestId)).status,409);
  assert.equal((await background(1,requestId,undefined,event.id)).status,409);
  const newer = await save(1,{...confirmed,status:'unreviewed',fields:{...confirmed.fields,road:'另一版道路'}});
  assert.equal(newer.status,200,await newer.clone().text());
  const completed = await awaitExport(requestId);
  assert.equal(completed.status,'complete',completed.stage);
  const read = () => fetch(base+savedUrl).then(r=>r.json());
  const edited = await read();
  assert.equal(edited.draft.fields.road,'另一版道路');
  assert.equal(edited.draft.status,'unreviewed');
  assert.equal(edited.exports.length,1);
  assert.equal(edited.exports[0].caseId,completed.exportId);
  assert.equal(edited.exports[0].revision,1);
  assert.equal(edited.exports[0].contentFingerprint,frozen.materialHash);
  assert.equal((await fetch(base+`/api/local/exports/${stagedEvent.id}/${completed.exportId}/video`,{headers:{Range:'bytes=0-31'}})).status,206);
  assert.equal((await background(1,requestId).then(r=>r.json())).exportId,completed.exportId);

  assert.equal((await save(2,{...confirmed,fields:{...confirmed.fields,road:'另一版道路'}})).status,200);
  const db = new DatabaseSync(join(temporary,'index.sqlite'));
  let invalidJob, retryId, interruptedId, recoveredId;
  try {
    const output = join(temporary,'invalid-output-file');
    writeFileSync(output,'isolated fixture');
    db.prepare('UPDATE local_preferences SET value=? WHERE key=?').run(output,'outputDirectory');
    invalidJob = crypto.randomUUID();
    assert.equal((await background(3,invalidJob)).status,202);
    assert.equal((await awaitExport(invalidJob)).status,'failed');
    db.prepare('UPDATE local_preferences SET value=? WHERE key=?').run(newRoot,'outputDirectory');
    retryId=crypto.randomUUID();
    assert.equal((await background(3,retryId,invalidJob)).status,202);
    assert.equal((await awaitExport(retryId)).status,'complete');
    assert.equal((await background(3,crypto.randomUUID(),invalidJob)).status,409,'a superseded failure cannot retry');
    assert.equal((await read()).exports.length,2);
    // Emulate the last committed job row left by a process interrupted during encoding.
    interruptedId=crypto.randomUUID();
    const interrupted={...frozen,background:true,revision:3,requestId:interruptedId,
      materialHash:(await jobStatus(retryId)).materialHash, startedAt:Date.now()+1,stage:'检测到正在生成',status:'running'};
    db.prepare('INSERT INTO review_export_requests VALUES(?,?,?,?,?)').run(interruptedId,stagedEvent.id,1,interrupted.startedAt,JSON.stringify(interrupted));
    db.prepare('UPDATE export_jobs SET payload=? WHERE case_id=?').run(JSON.stringify({...interrupted,running:true}),stagedEvent.id);
    const exited=once(child,'exit');
    child.kill('SIGTERM');
    await exited;
    ({child,ready}=startRuntime()); base=await ready;
    assert.equal((await settings()).backgroundExport,true);
    assert.equal((await jobStatus(interruptedId)).status,'interrupted');
    recoveredId=crypto.randomUUID();
    assert.equal((await background(3,recoveredId,interruptedId)).status,202);
    assert.equal((await awaitExport(recoveredId)).status,'complete');
    const classic = await json('/api/local/export-case',{photoId:stagedEvent.id,videoId:main.id,reviewRevision:3,
      eventTime:stagedEvent.eventTime,eventOffsetSeconds:2,videoDurationSeconds:main.durationSeconds});
    assert.equal(classic.status,200,await classic.clone().text());
    assert.equal(typeof (await classic.json()).casePath,'string');
    assert.equal((await read()).exports.length,4);
    assert.equal((await fetch(base+'/api/local/export-requests?caseId='+stagedEvent.id).then(r=>r.json()))[0].requestId,recoveredId);
  } finally {db.close();}
  const telemetryRoot = join(temporary,'telemetry');
  let rows = [], raw = '';
  for (let attempt=0;attempt<100;attempt++) {
    raw = readdirSync(telemetryRoot).filter(name=>name.endsWith('.jsonl')).map(name=>readFileSync(join(telemetryRoot,name),'utf8')).join('');
    const through = raw.lastIndexOf('\n');
    rows = through < 0 ? [] : raw.slice(0,through).split('\n').map(line=>JSON.parse(line));
    if (rows.filter(row=>row.name==='export_finished' && row.eventId===stagedEvent.id).length===4) break;
    await new Promise(done=>setTimeout(done,20));
  }
  assert.equal(rows.filter(row=>row.name==='export_accepted' && row.commandId===requestId).length,1);
  assert.equal(rows.find(row=>row.name==='confirmation_committed' && row.revision===1 && row.eventId===stagedEvent.id)?.visitId,usage.visitId);
  assert.equal(rows.find(row=>row.name==='export_job_failed' && row.commandId===invalidJob)?.taskState,'failed');
  assert.equal(rows.find(row=>row.name==='export_finished' && row.commandId===retryId)?.relatedCommandId,invalidJob);
  assert.equal(rows.find(row=>row.name==='export_job_failed' && row.commandId===interruptedId)?.reason,'interrupted');
  assert.equal(rows.find(row=>row.name==='export_job_failed' && row.commandId===interruptedId)?.visitId,usage.visitId);
  assert.equal(rows.find(row=>row.name==='export_finished' && row.commandId===recoveredId)?.relatedCommandId,interruptedId);
  const loginRows = rows.filter(row=>row.name==='service_result' && row.feature==='login');
  assert.equal(loginRows.length,1);
  assert.equal(loginRows[0].outcome,'failed','missing platform transport plugin must block session check');
  assert.equal(loginRows[0].reason,'conflict');
  assert.equal(rows.some(row=>row.name==='service_result' && row.feature==='tasks' && row.action==='load'),false);
  for (const marker of ['private-integration-token','private-integration-receipt',confirmed.fields.plate,confirmed.fields.road,temporary]) {
    assert.equal(raw.includes(marker),false);
  }
  // End-to-end verification of >=8 MiB multi-segment source material copy acceleration,
  // worker SHA-256, cache hit on repeat export, and CoW clone independence in the bundled server.
  const largeFixture = join(temporary, 'large-source-e2e');
  mkdirSync(largeFixture, { recursive: true });
  const largeVideoPath = join(largeFixture, '20260908_120000_00001_N_A.MP4');
  const nextLargeVideoPath = join(largeFixture, '20260908_120004_00002_N_A.MP4');
  const largePhotoPath = join(largeFixture, '20260908_120002_00001_E_A.JPG');
  const freeBoxSize = 9 * 1024 * 1024;
  const freeBox = Buffer.alloc(freeBoxSize);
  freeBox.writeUInt32BE(freeBoxSize, 0);
  freeBox.write('free', 4, 'ascii');
  const paddedClip = Buffer.concat([readFileSync(video), freeBox]);
  const expectedLargeSha256 = createHash('sha256').update(paddedClip).digest('hex');
  const nextBluePath = join(largeFixture, '.blue-tmp.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=160x90:r=30:d=4','-c:v','libx264',nextBluePath]);
  const secondClipBuffer = readFileSync(nextBluePath);
  const expectedSecondSha256 = createHash('sha256').update(secondClipBuffer).digest('hex');
  writeFileSync(largeVideoPath, paddedClip);
  writeFileSync(nextLargeVideoPath, secondClipBuffer);
  rmSync(nextBluePath);
  writeFileSync(largePhotoPath, Buffer.from([255, 216, 255, 217]));
  const largeScanRes = await json('/api/local/scan', { directory: largeFixture, timeOffsetSeconds: 0 });
  assert.equal(largeScanRes.status, 200);
  const largeEvent = (await largeScanRes.json()).events[0];
  assert.equal(largeEvent.relatedVideos.length, 2);
  const largeMain = largeEvent.match.video;
  const largeSecond = largeEvent.relatedVideos.find((item) => item.id !== largeMain.id);
  assert.ok(largeSecond);
  const largeConfirmedDraft = {
    sourceKey: largeEvent.sourceKey,
    videoId: largeMain.id,
    videoStartTime: largeMain.startTime,
    videoDurationSeconds: largeMain.durationSeconds,
    originalPhotoTime: largeEvent.originalPhotoTime,
    timeOffsetSeconds: 0,
    eventTime: largeEvent.eventTime,
    fields: { plate: '粤B88888', road: '端到端测试路', direction: '北行', nearbyIntersection: '测试交叉口', violationType: '测试行为', violationCode: '81001' },
    dirty: {},
    status: 'confirmed',
    analysis: null,
    evidenceOrigin: 'manual',
    evidence: [
      { role: 'before', videoId: largeMain.id, sourceFingerprint: largeMain.fingerprint, offsetSeconds: 1, manualConfirmed: true, plateReadable: false },
      { role: 'during', videoId: largeMain.id, sourceFingerprint: largeMain.fingerprint, offsetSeconds: 2, manualConfirmed: true, plateReadable: true },
      { role: 'after', videoId: largeSecond.id, sourceFingerprint: largeSecond.fingerprint, offsetSeconds: 1.5, manualConfirmed: true, plateReadable: false },
    ],
    exportRange: {
      startSeconds: 0.5,
      endSeconds: 6.5,
      sourceVideoIds: [largeMain.id, largeSecond.id],
    },
    gps: { latitude: '22.6', longitude: '113.9', sourceCoordinateSystem: 'WGS-84', confirmed: true, source: 'manual' },
  };
  const saveLargeE2e = await json('/api/local/reviews/' + largeEvent.id, { revision: 0, draft: largeConfirmedDraft }, 'PUT');
  assert.equal(saveLargeE2e.status, 200, await saveLargeE2e.clone().text());
  const largeExportReq1 = await json('/api/local/export-case', {
    photoId: largeEvent.id,
    videoId: largeMain.id,
    reviewRevision: 1,
    eventTime: largeEvent.eventTime,
    eventOffsetSeconds: 2,
    videoDurationSeconds: largeMain.durationSeconds,
  });
  assert.equal(largeExportReq1.status, 200, await largeExportReq1.clone().text());
  const largeExport1 = await largeExportReq1.json();
  const largeExportReq2 = await json('/api/local/export-case', {
    photoId: largeEvent.id,
    videoId: largeMain.id,
    reviewRevision: 1,
    eventTime: largeEvent.eventTime,
    eventOffsetSeconds: 2,
    videoDurationSeconds: largeMain.durationSeconds,
  });
  assert.equal(largeExportReq2.status, 200, await largeExportReq2.clone().text());
  const largeExport2 = await largeExportReq2.json();
  assert.notEqual(largeExport1.casePath, largeExport2.casePath);
  for (const exp of [largeExport1, largeExport2]) {
    assert.equal(exp.sourceSha256, expectedLargeSha256);
    const shaManifest = readFileSync(join(exp.casePath, 'source.sha256'), 'utf8').trim().split('\n');
    assert.equal(shaManifest.length, 2);
    assert.equal(shaManifest[0], `${expectedLargeSha256}  original.mp4`);
    assert.equal(shaManifest[1], `${expectedSecondSha256}  original_02.mp4`);
    assert.equal(createHash('sha256').update(readFileSync(join(exp.casePath, 'original.mp4'))).digest('hex'), expectedLargeSha256);
    assert.equal(createHash('sha256').update(readFileSync(join(exp.casePath, 'original_02.mp4'))).digest('hex'), expectedSecondSha256);
    const meta = JSON.parse(readFileSync(join(exp.casePath, 'metadata.json'), 'utf8'));
    assert.equal(meta.source.sha256, expectedLargeSha256);
    assert.equal(meta.source.files.length, 2);
    assert.equal(statSync(join(exp.casePath, 'upload.mp4')).size > 0, true);
  }
  const exportedState = await fetch(base + '/api/local/history/' + largeEvent.id + '/state').then((r) => r.json());
  assert.equal(exportedState.workflowState, 'awaiting_submission');
  assert.equal(exportedState.hasCurrentExport, true);
  const transferOfflineRes = await json('/api/local/history/' + largeEvent.id + '/command', {
    command: 'transfer_offline',
    revision: exportedState.revision,
    requestId: 'local-e2e-transfer-offline',
    note: '已选择线下交警反馈',
  });
  assert.equal(transferOfflineRes.status, 200, await transferOfflineRes.clone().text());
  const offlinePendingState = await fetch(base + '/api/local/history/' + largeEvent.id + '/state').then((r) => r.json());
  assert.equal(offlinePendingState.workflowState, 'offline_pending');
  assert.equal(offlinePendingState.hasCurrentExport, true, 'exported case switched to offline keeps current export active');
  const offlineMaterialsRes = await fetch(base + '/api/local/history/' + largeEvent.id + '/offline-report', {
    headers: { 'x-accidant-offline-report': '1' },
  });
  assert.equal(offlineMaterialsRes.status, 200);
  const offlineMaterials = await offlineMaterialsRes.json();
  assert.equal(offlineMaterials.needsReexport, undefined);
  assert.equal(Boolean(offlineMaterials.exportFolder), true);
  const editedOfflineRes = await json('/api/local/reviews/' + largeEvent.id, {
    revision: offlinePendingState.reviewRevision,
    draft: {
      ...largeConfirmedDraft,
      status: 'unreviewed',
      fields: { ...largeConfirmedDraft.fields, road: '修改后的深南大道' },
    },
  }, 'PUT');
  assert.equal(editedOfflineRes.status, 200, await editedOfflineRes.clone().text());
  const staleOfflineState = await fetch(base + '/api/local/history/' + largeEvent.id + '/state').then((r) => r.json());
  assert.equal(staleOfflineState.workflowState, 'offline_pending');
  assert.equal(staleOfflineState.hasCurrentExport, false, 'editing draft after export invalidates current export flag');
  const markReportedRes = await json('/api/local/history/' + largeEvent.id + '/command', {
    command: 'offline_reported',
    revision: staleOfflineState.revision,
    requestId: 'local-e2e-mark-offline-reported',
    note: '已通过12345提交',
  });
  assert.equal(markReportedRes.status, 200, await markReportedRes.clone().text());
  const reportedState = await fetch(base + '/api/local/history/' + largeEvent.id + '/state').then((r) => r.json());
  assert.equal(reportedState.workflowState, 'offline_reported');
  assert.equal(reportedState.offlineReferral?.note, '已通过12345提交');
  const cacheDir = join(temporary, 'media-cache');
  const cacheEntries = readdirSync(cacheDir);
  const matchingShaCache = cacheEntries.filter((name) => {
    if (!name.startsWith('source-sha256-')) return false;
    try {
      const parsed = JSON.parse(readFileSync(join(cacheDir, name), 'utf8'));
      return (
        parsed.revision === 'source-sha256-v2' &&
        (parsed.sourcePath === realpathSync(largeVideoPath) || parsed.sourcePath === largeVideoPath) &&
        typeof parsed.mac === 'string' &&
        /^[a-f0-9]{64}$/u.test(parsed.mac) &&
        parsed.sha256 === expectedLargeSha256
      );
    } catch {
      return false;
    }
  });
  const matchingCopyCache = cacheEntries.filter((name) => {
    if (!name.startsWith('source-copy-')) return false;
    try {
      const parsed = JSON.parse(readFileSync(join(cacheDir, name), 'utf8'));
      return (
        parsed.revision === 'source-copy-v2' &&
        (parsed.sourcePath === realpathSync(largeVideoPath) || parsed.sourcePath === largeVideoPath) &&
        typeof parsed.mac === 'string' &&
        /^[a-f0-9]{64}$/u.test(parsed.mac) &&
        parsed.sha256 === expectedLargeSha256
      );
    } catch {
      return false;
    }
  });
  assert.equal(matchingShaCache.length >= 1, true);
  assert.equal(matchingCopyCache.length >= 1, true);
  // Verify two-segment joined output pixels: black in segment 1 (~1s), blue in segment 2 (~4.7s).
  const firstSegmentPixel = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-ss', '1.0', '-i', join(largeExport2.casePath, 'upload.mp4'),
    '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ]);
  const secondSegmentPixel = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-ss', '4.7', '-i', join(largeExport2.casePath, 'upload.mp4'),
    '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ]);
  assert.ok(firstSegmentPixel[0] < 15 && firstSegmentPixel[1] < 15 && firstSegmentPixel[2] < 15);
  assert.ok(secondSegmentPixel[2] > 200);
  // Verify independent inodes and mutate BOTH source and first export IN PLACE (excluding hardlinks cleanly).
  const copy1Stat = statSync(join(largeExport1.casePath, 'original.mp4'));
  const copy2Stat = statSync(join(largeExport2.casePath, 'original.mp4'));
  assert.notEqual(copy1Stat.ino, copy2Stat.ino);
  writeFileSync(largeVideoPath, Buffer.alloc(paddedClip.length, 0x11));
  writeFileSync(join(largeExport1.casePath, 'original.mp4'), Buffer.alloc(paddedClip.length, 0x22));
  rmSync(largeExport1.casePath, { recursive: true, force: true });
  const independentCopySha256 = createHash('sha256').update(readFileSync(join(largeExport2.casePath, 'original.mp4'))).digest('hex');
  assert.equal(independentCopySha256, expectedLargeSha256);

  // End-to-end verification of bundled plugin list, AI Endpoint config (OpenAI-compatible), and signal-chain switching.
  const pluginTestRoot = mkdtempSync(join(tmpdir(), 'local-plugins-e2e-'));
  const pluginChild = spawn(process.execPath, [resolve('dist/local/server.mjs')], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: pluginTestRoot,
      TMPDIR: pluginTestRoot,
      PORT: '0',
      ACCIDANT_DESKTOP_CHANNEL: 'production',
      ACCIDANT_MYGO_PROFILE: pluginTestRoot,
      ACCIDANT_DESKTOP_TOKEN: 'local-integration-desktop-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pluginBase = await new Promise((resolvePromise, reject) => {
    const timeout = setTimeout(() => reject(new Error('插件测试服务未能在 15 秒内启动。')), 15000);
    let output = '';
    const cleanup = () => clearTimeout(timeout);
    pluginChild.once('error', (error) => { cleanup(); reject(error); });
    pluginChild.once('exit', (code) => { cleanup(); reject(new Error(`插件测试进程退出：${code}`)); });
    pluginChild.stdout.on('data', (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { cleanup(); resolvePromise(match[0]); }
    });
    pluginChild.stderr.on('data', (chunk) => process.stderr.write(chunk));
  });
  try {
    const desktopHeaders = {
      'content-type': 'application/json',
      'x-accidant-desktop-token': 'local-integration-desktop-token',
    };
    const unauthPluginsRes = await fetch(pluginBase + '/api/local/plugins');
    assert.equal(unauthPluginsRes.status, 403);
    assert.equal((await unauthPluginsRes.json()).error?.code, 'mygo_session_required');
    const pluginsListRes = await fetch(pluginBase + '/api/local/plugins', {
      headers: { 'x-accidant-desktop-token': 'local-integration-desktop-token' },
    });
    assert.equal(pluginsListRes.status, 200);
    const pluginsList = await pluginsListRes.json();
    const aiPlugin = pluginsList.plugins.find((p) => p.id === 'builtin.judgment.gemini');
    assert.ok(aiPlugin);
    assert.equal(aiPlugin.name, '第三方 AI 研判');
    assert.equal(aiPlugin.manifest.secretSlots[0].label, '第三方 API Key');
    assert.deepEqual(aiPlugin.manifest.configSchema.properties.protocol.enum, ['gemini', 'openai-compatible']);
    const saveAiRes = await fetch(pluginBase + '/api/local/plugins/builtin.judgment.gemini/state', {
      method: 'PUT',
      headers: desktopHeaders,
      body: JSON.stringify({
        config: { protocol: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
        secrets: { api_key: 'e2e-synthetic-key' },
        configRevision: aiPlugin.configRevision,
      }),
    });
    assert.equal(saveAiRes.status, 200, await saveAiRes.clone().text());
    const savedPlugins = await saveAiRes.json();
    const updatedAi = savedPlugins.plugins.find((p) => p.id === 'builtin.judgment.gemini');
    assert.equal(updatedAi.config.protocol, 'openai-compatible');
    assert.equal(updatedAi.config.baseUrl, 'https://api.openai.com/v1');
    assert.equal(updatedAi.config.model, 'gpt-4o');
    assert.ok(updatedAi.configuredSecrets.includes('api_key'));
    const testAiRes = await fetch(pluginBase + '/api/local/plugins/builtin.judgment.gemini/test', {
      method: 'POST',
      headers: desktopHeaders,
      body: JSON.stringify({ config: updatedAi.config, secrets: {} }),
    });
    assert.equal(testAiRes.status, 200);
    const healthBody = await testAiRes.json();
    assert.equal(healthBody.health.ok, true);
    assert.match(healthBody.health.message, /OpenAI 兼容 · gpt-4o/);
    const defaultRes = await fetch(pluginBase + '/api/local/plugins/default', {
      method: 'PUT',
      headers: desktopHeaders,
      body: JSON.stringify({ point: 'event.anchor@1', pluginId: 'builtin.anchor.all-videos' }),
    });
    assert.equal(defaultRes.status, 200);
    assert.equal((await defaultRes.json()).defaults['event.anchor@1'], 'builtin.anchor.all-videos');
    const restoreDefaultRes = await fetch(pluginBase + '/api/local/plugins/default', {
      method: 'PUT',
      headers: desktopHeaders,
      body: JSON.stringify({ point: 'event.anchor@1', pluginId: 'builtin.anchor.photo' }),
    });
    assert.equal(restoreDefaultRes.status, 200);
  } finally {
    if (pluginChild.exitCode === null) {
      pluginChild.kill('SIGTERM');
      await once(pluginChild, 'exit');
    }
    rmSync(pluginTestRoot, { recursive: true, force: true });
  }

  console.log('PASS telemetry: safe batch ingestion, diagnostic status, deduplication, interrupted export attribution and aggregate reporting');
  console.log('PASS review rollout: ordered and scoped navigation, persisted configuration, versioned exports, dedupe, retry and restart');
  console.log('PASS built local UI/assets + health + media scan + original Range streaming + origin restriction + corrupt database recovery');
} finally {
  if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}
  rmSync(temporary,{recursive:true,force:true});
}
