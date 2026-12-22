import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {probeFfmpegCapabilities} from '../lib/export/ffmpeg-capabilities.ts';
import {makeUploadVideo} from '../lib/export/upload-video.ts';

void test('upload preserves AAC by default, supports explicit mute and verifies constrained two-pass output',async()=>{
  const root=mkdtempSync(join(tmpdir(),'upload-budget-'));
  try {
    const source=join(root,'source.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=640x360:r=30:d=4','-f','lavfi','-i','sine=frequency=440:duration=4','-c:v','libx264','-crf','10','-c:a','aac','-shortest',source]);
    const kept=await makeUploadVideo('ffmpeg',source,join(root,'kept.mp4'),root,{qualityOffsets:[1,2,3],requiredRange:{startSeconds:1,endSeconds:3}});
    assert.equal(kept.quality.status,'passed');assert.equal(kept.quality.frames.length,3);
    assert.equal(kept.hasAudio,true);assert.equal(kept.audioCodec,'aac');assert.equal(kept.width,640);assert.equal(kept.frameRate,30);
    const muted=await makeUploadVideo('ffmpeg',source,join(root,'muted.mp4'),root,{muteAudio:true});
    const hevc=await makeUploadVideo('ffmpeg',source,join(root,'hevc.mp4'),root,{codec:'hevc',targetBytes:600_000});
    assert.equal(hevc.codec,'hevc');assert.equal(hevc.hasAudio,true);assert.ok(statSync(join(root,'hevc.mp4')).size<=600_000);
    assert.equal(hevc.frameRate,30);assert.ok(Math.abs(hevc.durationSeconds-4)<0.25);
    assert.equal(muted.hasAudio,false);assert.equal(muted.audioBitrate,null);
    assert.ok(statSync(source).size>200_000);
    const constrained=await makeUploadVideo('ffmpeg',source,join(root,'constrained.mp4'),root,{targetBytes:200_000,requiredRange:{startSeconds:1.5,endSeconds:2.5}});
    assert.ok(['videotoolbox-h264','two-pass-h264'].includes(constrained.encodingMode));assert.ok(statSync(join(root,'constrained.mp4')).size<=200_000);
    assert.equal(constrained.hasAudio,true);assert.equal(constrained.codec,'h264');assert.ok(constrained.durationSeconds<4);
    assert.equal(constrained.contextShortened,true);
    assert.ok(constrained.startOffsetSeconds<=1.5);
    assert.ok(constrained.startOffsetSeconds+constrained.durationSeconds>2.5);
    assert.equal(constrained.qualityVerified,false);
    await assert.rejects(makeUploadVideo('ffmpeg',source,join(root,'impossible.mp4'),root,{targetBytes:200_000,requiredRange:{startSeconds:0,endSeconds:3.9}}),/关键证据跨度/);
    assert.ok(constrained.videoBitrate!==null&&constrained.videoBitrate>0);
  }finally{rmSync(root,{recursive:true,force:true});}
});

void test('preferHardwareEncoding=false forces software two-pass H.264 and libx265 HEVC paths',async()=>{
  const root=mkdtempSync(join(tmpdir(),'upload-sw-fallback-'));
  try {
    const source=join(root,'source.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=640x360:r=30:d=4','-f','lavfi','-i','sine=frequency=440:duration=4','-c:v','libx264','-crf','10','-c:a','aac','-shortest',source]);
    const swH264=await makeUploadVideo('ffmpeg',source,join(root,'sw-h264.mp4'),root,{
      targetBytes:200_000,
      requiredRange:{startSeconds:1.5,endSeconds:2.5},
      preferHardwareEncoding:false,
    });
    assert.equal(swH264.encodingMode,'two-pass-h264');
    assert.ok(statSync(join(root,'sw-h264.mp4')).size<=200_000);
    const swHevc=await makeUploadVideo('ffmpeg',source,join(root,'sw-hevc.mp4'),root,{
      codec:'hevc',
      targetBytes:600_000,
      preferHardwareEncoding:false,
    });
    assert.equal(swHevc.encodingMode,'target-bitrate-hevc');
    assert.ok(statSync(join(root,'sw-hevc.mp4')).size<=600_000);
  }finally{rmSync(root,{recursive:true,force:true});}
});

void test('macOS VideoToolbox zero-copy hardware acceleration encodes H.264 and HEVC within budget and preserves quality',async(t)=>{
  if(process.platform!=='darwin'){
    t.skip('macOS only');
    return;
  }
  const caps=await probeFfmpegCapabilities('ffmpeg');
  if(!caps.h264Videotoolbox||!caps.hevcVideotoolbox){
    t.skip('System ffmpeg lacks VideoToolbox encoders');
    return;
  }
  const root=mkdtempSync(join(tmpdir(),'upload-vt-hw-'));
  try {
    const source=join(root,'source-1080p.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=1920x1080:r=30:d=3','-f','lavfi','-i','sine=frequency=440:duration=3','-c:v','h264_videotoolbox','-b:v','18M','-g','90','-c:a','aac','-b:a','64k','-shortest',source]);
    const sourceSize=statSync(source).size;
    const tightBudget=Math.max(800_000,Math.floor(sourceSize*0.6));
    const h264Out=join(root,'vt-h264.mp4');
    const h264=await makeUploadVideo('ffmpeg',source,h264Out,root,{
      codec:'h264',
      targetBytes:tightBudget,
      requiredRange:{startSeconds:0.5,endSeconds:2.5},
      qualityOffsets:[0.5,1.5,2.5],
    });
    assert.equal(h264.encodingMode,'videotoolbox-h264');
    assert.equal(h264.quality.status,'passed');
    assert.ok(statSync(h264Out).size<=tightBudget);
    const hevcOut=join(root,'vt-hevc.mp4');
    const hevc=await makeUploadVideo('ffmpeg',source,hevcOut,root,{
      codec:'hevc',
      targetBytes:tightBudget,
      requiredRange:{startSeconds:0.5,endSeconds:2.5},
      qualityOffsets:[0.5,1.5,2.5],
    });
    assert.equal(hevc.encodingMode,'videotoolbox-hevc');
    assert.equal(hevc.quality.status,'passed');
    assert.ok(statSync(hevcOut).size<=tightBudget);
  }finally{rmSync(root,{recursive:true,force:true});}
});
