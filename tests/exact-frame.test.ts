import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exactFrame,hasConstantFrameRate,videoFrameOffsets } from '../lib/export/exact-frame.ts';
void test('off-grid request resolves to an actual decoded frame index and timestamp', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exact-frame-'));
  try {
    const path = join(root, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x90:r=30:d=1',
      '-c:v',
      'libx264',
      path,
    ]);
    const frame = await exactFrame(path, 0.501);
    assert.equal(await hasConstantFrameRate(path,30),true);
    assert.equal(frame.frameIndex, 16);
    assert.deepEqual(frame.jpeg,execFileSync('ffmpeg',['-v','error','-i',path,'-vf','select=eq(n\\,16)','-frames:v','1','-q:v','2','-f','image2pipe','pipe:1']));
    assert.ok(Math.abs(frame.offsetSeconds - 16 / 30) < 0.00001);
    assert.deepEqual(frame.jpeg, (await exactFrame(path, 16 / 30)).jpeg);
    await assert.rejects(exactFrame(path, 0.999), /没有可读取/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('variable frame rate and nonzero stream start retain actual presentation times', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exact-frame-vfr-'));
  try {
    const path = join(root, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x90:r=10:d=0.4',
      '-vf',
      'setpts=N*N/(10*TB)',
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-output_ts_offset',
      '5',
      path,
    ]);
    const first = await exactFrame(path, 0);
    const offsets = await videoFrameOffsets(path);
    assert.equal(offsets.length, 4);
    assert.ok(offsets.every((offset, index) => Math.abs(offset - [0, 0.1, 0.4, 0.9][index]) < 0.00001));
    assert.equal(await hasConstantFrameRate(path,30),false);
    assert.equal(first.frameIndex, 0);
    assert.equal(first.offsetSeconds, 0);
    assert.equal(first.ptsSeconds, 5);
    const frame = await exactFrame(path, 0.2);
    assert.equal(frame.frameIndex, 2);
    assert.ok(Math.abs(frame.offsetSeconds - 0.4) < 0.00001);
    assert.equal(frame.ptsSeconds, 5.4);
    assert.deepEqual(frame.jpeg,execFileSync('ffmpeg',['-v','error','-i',path,'-vf','select=eq(n\\,2)','-frames:v','1','-q:v','2','-f','image2pipe','pipe:1']));
    assert.deepEqual(frame.jpeg, (await exactFrame(path, 0.4)).jpeg);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('packet fast path sorts presentation time, refuses discarded, missing, duplicate and unsupported samples',async()=>{
 const {packetFrameTimeline}=await import('../lib/export/exact-frame.ts');
 const base={format:{format_name:'mov,mp4,m4a,3gp,3g2,mj2'},streams:[{codec_name:'h264',field_order:'progressive',start_time:'5',nb_frames:'3'}],packets:[{pts_time:'5',flags:'K__'},{pts_time:'5.2',flags:'___'},{pts_time:'5.1',flags:'___'}]};
 assert.deepEqual(packetFrameTimeline(base)?.map(f=>f.ptsSeconds),[5,5.1,5.2]);
 assert.equal(packetFrameTimeline({...base,streams:[{...base.streams[0],field_order:'tt'}]}),null);
 assert.equal(packetFrameTimeline({...base,packets:base.packets.slice(0,2)}),null);
 assert.equal(packetFrameTimeline({...base,packets:[base.packets[0],base.packets[1],base.packets[1]]}),null);
 assert.equal(packetFrameTimeline({...base,packets:base.packets.map(p=>({...p,flags:'_D_'}))}),null);
 assert.equal(packetFrameTimeline({...base,streams:[{...base.streams[0],codec_name:'mpeg2video'}]}),null);
});

void test('packet fast path matches decoded B-frame timestamps and pixels',async()=>{
 const root=mkdtempSync(join(tmpdir(),'exact-frame-bframes-'));
 try{
  const path=join(root,'bframes.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=2','-c:v','libx264','-bf','3',path]);
  const decoded=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',path],{encoding:'utf8'})) as {frames:Array<{best_effort_timestamp_time:string}>};
  const offsets=await videoFrameOffsets(path);
  assert.deepEqual(offsets,decoded.frames.map(f=>Number(f.best_effort_timestamp_time)));
  for(const index of [1,17,45]){
   const frame=await exactFrame(path,offsets[index]);
   assert.equal(frame.frameIndex,index);
   assert.deepEqual(frame.jpeg,execFileSync('ffmpeg',['-v','error','-i',path,'-vf',`select=eq(n\\,${index})`,'-frames:v','1','-q:v','2','-f','image2pipe','pipe:1']));
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
