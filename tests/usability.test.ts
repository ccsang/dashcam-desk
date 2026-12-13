import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MediaIndex} from '../lib/storage/media-index.ts';
import {reviewIssues} from '../lib/review/readiness.ts';
void test('ignore and output preference persist without a matched video, restoring does not delete media',()=>{
 const root=mkdtempSync(join(tmpdir(),'usability-')),path=join(root,'index.sqlite');let index=new MediaIndex(path);
 try {const scanId=index.beginScan(root);const input={path:join(root,'a.jpg'),rootPath:root,relativePath:'a.jpg',name:'a.jpg',extension:'jpg',kind:'photo' as const,mimeType:'image/jpeg',size:10,mtimeMs:1000,scanId};const photo=index.upsertMediaFile(input).file;
 index.setEventIgnored(photo.id,true);index.setPreference('outputDirectory',root);index.close();index=new MediaIndex(path);
 assert.equal(index.isEventIgnored(photo.id),true);assert.equal(index.getPreference('outputDirectory'),root);assert.ok(index.getMediaById(photo.id));
 index.setEventIgnored(photo.id,false);assert.equal(index.isEventIgnored(photo.id),false);
 index.setEventIgnored(photo.id,true);index.upsertMediaFile({...input,size:20});assert.equal(index.isEventIgnored(photo.id),false);
 }finally{index.close();rmSync(root,{recursive:true,force:true});}
});
void test('readiness lists all missing data, final confirmation does not require repeated GPS and frame checkboxes',()=>{
 const input={stale:false,fields:{plate:'',road:'',violationType:''},gps:{latitude:'22.5',longitude:'113.9',sourceCoordinateSystem:'WGS-84' as const,source:'gps-dat',confirmed:false},frames:[],videos:[],eventTime:'2026-09-07T01:00:10Z',videoStartTime:'2026-09-07T01:00:00Z',videoDurationSeconds:60};
 assert.deepEqual(reviewIssues(input).map(i=>i.id),['case-plate','case-road','case-violationType','review-evidence']);
 const videos=[{id:'v',fingerprint:'fp',startTime:input.videoStartTime,durationSeconds:60}];
 const frames=(['before','during','after'] as const).map((role,i)=>({role,videoId:'v',sourceFingerprint:'fp',offsetSeconds:8+i*2,manualConfirmed:false,plateReadable:role==='during'}));
 assert.deepEqual(reviewIssues({...input,fields:{plate:'粤B12345',road:'南海大道',violationType:'待核对'},videos,frames}),[]);
 assert.deepEqual(reviewIssues({...input,fields:{plate:'粤B12345',road:'南海大道',violationType:'占用应急车道'},videos,frames:frames.map((f,i)=>({...f,offsetSeconds:10+i/30}))}),[]);
 assert.ok(reviewIssues({...input,fields:{plate:'粤B12345',road:'南海大道',violationType:'待核对'},videos,frames:frames.map(f=>({...f,plateReadable:false}))}).some(i=>i.label.includes('最清楚')));
});
