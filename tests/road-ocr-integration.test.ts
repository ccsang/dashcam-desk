import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {analyzeEvent} from '../lib/recognition/event-analyzer.ts';
void test('long-window analysis extracts real upper frames and degrades missing context without external AI',async()=>{
 const root=mkdtempSync(join(tmpdir(),'road-ocr-'));
 try {
  const video=join(root,'source.mp4'),photo=join(root,'photo.jpg');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:s=320x180:r=30:d=2','-c:v','libx264',video]);
  execFileSync('ffmpeg',['-v','error','-i',video,'-frames:v','1',photo]);
  const result=await analyzeEvent({photoPath:photo,videoPath:video,eventTime:'2026-09-05T04:00:01Z',eventOffsetSeconds:1,videoDurationSeconds:2,enableAi:false});
  assert.deepEqual(result.roadSignWindow?.sampledRelativeSeconds,[0]);
  assert.equal(result.roadSignWindow?.missingRelativeSeconds.length,9);
  assert.equal(result.violation.source,'unavailable');
  assert.match(result.violation.ruleContext?.revision??'',/^[a-f0-9]{64}$/u);
  assert.equal(result.violation.ruleContext?.eventTime,'2026-09-05T04:00:01Z');
  assert.equal(result.violation.ruleContext?.rule?.id,'none');
  assert.ok(result.timingsMs&&Object.values(result.timingsMs).every(value=>Number.isFinite(value)&&value>=0));
  assert.ok(result.timingsMs.total>=result.timingsMs.evidenceExtraction);
  assert.ok((result.frameQuality?.length??0)>0);
  assert.ok(result.frameQuality?.every(frame=>Number.isFinite(frame.score)));
  assert.deepEqual(result.recommendedFrameOffsets,[]);
  assert.ok(result.warnings.some(message=>message.includes('上下文')));
  assert.equal(result.direction.value,'');
  assert.equal(result.direction.assessment?.reason,'insufficient-track');
  assert.ok(result.warnings.some(message=>message.includes('连续GPS轨迹')));
  mkdirSync(join(root,'GPS'));
  const eventMs=Date.parse('2026-09-05T04:00:01Z');
  const turn=Array.from({length:9},(_,i)=>{
    const relative=i-4;
    const stamp=new Date(eventMs+relative*1000+8*3600_000).toISOString().slice(0,19).replace(/[-:T]/gu,'');
    return `${stamp},${22.5+Math.max(relative,0)*.0001},N,${113.9+Math.min(relative,0)*.0001},E,30,0`;
  });
  writeFileSync(join(root,'GPS','20260905.dat'),turn.join('\n'));
  const cross=await analyzeEvent({photoPath:photo,videoPath:video,eventTime:'2026-09-05T04:00:01.011Z',eventOffsetSeconds:1.011,videoDurationSeconds:2,enableAi:false,contextVideos:[
    {id:'previous',fingerprint:'p',path:video,startTime:'2026-09-05T03:59:58Z',durationSeconds:2},
    {id:'main',fingerprint:'m',path:video,startTime:'2026-09-05T04:00:00Z',durationSeconds:2},
    {id:'next',fingerprint:'n',path:video,startTime:'2026-09-05T04:00:02Z',durationSeconds:2},
  ]});
  assert.equal(cross.direction.value,'');
  assert.equal(cross.direction.assessment?.reason,'turning');
  assert.equal(cross.direction.assessment?.source,'gps-track');
  assert.ok(cross.warnings.some(message=>message.includes('可能正在转弯')));
  assert.equal(cross.recommendedEvidence?.length,3);
  assert.ok(cross.recommendedEvidence?.some(frame=>frame.videoId==='next'));
  assert.ok(cross.recommendedEvidence?.every(frame=>frame.offsetSeconds>=0&&frame.offsetSeconds<2&&!frame.manualConfirmed));
  assert.ok(cross.recommendedEvidence?.every(frame=>Math.abs(frame.offsetSeconds*30-Math.round(frame.offsetSeconds*30))<0.0001));
  assert.ok(cross.frameOffsetsSeconds.every(offset=>Math.abs(offset*30-Math.round(offset*30))<0.0001));
 }finally{rmSync(root,{recursive:true,force:true});}
});
