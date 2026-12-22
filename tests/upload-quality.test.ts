import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareDetail, gray } from '../lib/export/upload-quality.ts';
import { planUpload } from '../lib/export/upload-plan.ts';
import { assessUploadQuality } from '../lib/export/upload-quality.ts';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeUploadVideo } from '../lib/export/upload-video.ts';

void test('VFR quality compares the encoder-matched reference after seeking and frame duplication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-vfr-'));
  try {
    const source = join(root, 'source.mp4'),
      output = join(root, 'output.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=10:d=1',
      '-vf',
      'setpts=N*N/(10*TB)',
      '-fps_mode',
      'vfr',
      '-c:v',
      'libx264',
      '-crf',
      '10',
      source,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-ss',
      '0.2',
      '-i',
      source,
      '-t',
      '4',
      '-vf',
      'fps=30:start_time=0',
      '-c:v',
      'libx264',
      '-crf',
      '10',
      output,
    ]);
    const quality = await assessUploadQuality(
      'ffmpeg',
      source,
      output,
      0.2,
      [0.5, 1.3, 2.5],
      320,
      180,
      true,
    );
    assert.equal(quality.status, 'passed');
    assert.ok(
      quality.frames.every(
        (frame) =>
          frame.referenceMode === 'encoder-matched-fps-30' &&
          frame.comparedSourceOffset === null,
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('export detects damaged first encode, retries actual media and preserves evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-retry-'));
  try {
    const source = join(root, 'source.mp4'),
      output = join(root, 'upload.mp4'),
      wrapper = join(root, 'ffmpeg-test');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=30:d=8',
      '-c:v',
      'libx264',
      '-crf',
      '10',
      source,
    ]);
    // Fault injection damages only the first completed output; extraction and retries run real FFmpeg.
    writeFileSync(
      wrapper,
      `#!${process.execPath}
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const args=process.argv.slice(2);
execFileSync('ffmpeg',args,{stdio:'inherit'});
const target=${JSON.stringify(output)}, marker=${JSON.stringify(join(root, 'injected'))};
const mode=fs.existsSync(marker)?fs.readFileSync(marker,'utf8'):'';
if(args.at(-1)===target&&(!mode||mode==='always'||Number(mode)>0)) {
 fs.writeFileSync(marker,mode==='always'?mode:Number(mode)>0?String(Number(mode)-1):'done');
 execFileSync('ffmpeg',['-y','-v','error','-i',target,'-vf','boxblur=10:3','-c:v','libx264',target+'.blur.mp4'],{stdio:'inherit'});
 fs.renameSync(target+'.blur.mp4',target);
}
`,
      { mode: 0o755 },
    );
    const result = await makeUploadVideo(wrapper, source, output, root, {
      qualityOffsets: [1, 2, 3],
      requiredRange: { startSeconds: 1, endSeconds: 3 },
    });
    assert.ok(result.qualityAttempts.length >= 2);
    assert.equal(result.qualityAttempts[0].quality.status, 'degraded');
    assert.equal(result.quality.status, 'passed');
    assert.ok(result.plannedDurationSeconds < 8);
    for (const attempt of result.qualityAttempts) {
      assert.ok(attempt.startOffsetSeconds <= 1);
      assert.ok(attempt.startOffsetSeconds + attempt.durationSeconds > 3);
    }
    assert.ok(statSync(output).size <= 95_000_000);
    // A third rejected encode must still get a final minimal-range attempt.
    writeFileSync(join(root, 'injected'), '3');
    const finalAttempt = await makeUploadVideo(wrapper, source, output, root, {
      qualityOffsets: [1, 2, 3], requiredRange: {startSeconds:1,endSeconds:3},
    });
    assert.equal(finalAttempt.qualityAttempts.length, 4);
    assert.equal(finalAttempt.quality.status, 'passed');
    assert.ok(finalAttempt.plannedDurationSeconds <= 2.1);
    assert.ok(finalAttempt.startOffsetSeconds <= 1);
    assert.ok(finalAttempt.startOffsetSeconds+finalAttempt.plannedDurationSeconds > 3);
    writeFileSync(join(root, 'injected'), 'always');
    await assert.rejects(
      makeUploadVideo(wrapper, source, output, root, {
        qualityOffsets: [1, 2, 3],
        requiredRange: { startSeconds: 1, endSeconds: 3 },
      }),
      /压缩劣化/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('local detail loss cannot be hidden by a large unchanged background', () => {
  const reference = new Uint8Array(128 * 128).fill(128);
  for (let y = 32; y < 64; y++)
    for (let x = 32; x < 64; x++) reference[y * 128 + x] = x % 4 < 2 ? 30 : 220;
  assert.equal(compareDetail(reference, reference, 128, 128).status, 'passed');
  const damaged = new Uint8Array(128 * 128).fill(128);
  assert.equal(compareDetail(reference, damaged, 128, 128).status, 'degraded');
  const region=compareDetail(reference,damaged,128,128).degradedRegions[0];
  assert.equal(region.x,.25);assert.equal(region.y,.25);assert.equal(region.width,.25);
  assert.equal(compareDetail(damaged, damaged, 128, 128).status, 'unavailable');
});

void test('real decoded frames distinguish unchanged video from blurred output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-detail-'));
  try {
    const source = join(root, 'source.mp4'),
      damaged = join(root, 'damaged.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=30:d=1',
      '-c:v',
      'libx264',
      '-crf',
      '10',
      source,
    ]);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      source,
      '-vf',
      'boxblur=10:3',
      '-c:v',
      'libx264',
      damaged,
    ]);
    assert.equal(
      (await assessUploadQuality('ffmpeg', source, source, 0, [0.5], 320, 180))
        .status,
      'passed',
    );
    assert.equal(
      (await assessUploadQuality('ffmpeg', source, damaged, 0, [0.5], 320, 180))
        .status,
      'degraded',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('quality retry shortens context while protecting all evidence', () => {
  const plan = planUpload(
    60,
    1920,
    1080,
    95_000_000,
    64_000,
    { startSeconds: 28, endSeconds: 35 },
    30,
  );
  assert.equal(plan.plannedDurationSeconds, 30);
  assert.ok(plan.startOffsetSeconds <= 28);
  assert.ok(plan.startOffsetSeconds + plan.plannedDurationSeconds > 35);
  assert.throws(
    () =>
      planUpload(
        60,
        1920,
        1080,
        95_000_000,
        64_000,
        { startSeconds: 0, endSeconds: 40 },
        30,
      ),
    /关键证据跨度/,
  );
});

void test('oversized compatible video copies keyframes and retains requested before/after context',async()=>{
 const root=mkdtempSync(join(tmpdir(),'upload-copy-context-'));
 try {
  const source=join(root,'source.mp4'),output=join(root,'upload.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=640x360:r=30:d=8','-f','lavfi','-i','sine=frequency=500:duration=8','-c:v','libx264','-crf','8','-g','30','-c:a','aac',source]);
  const result=await makeUploadVideo('ffmpeg',source,output,root,{targetBytes:Math.floor(statSync(source).size*.75),contextSeconds:1,requiredRange:{startSeconds:2,endSeconds:4},qualityOffsets:[2,3,4]});
  assert.equal(result.encodingMode,'keyframe-copy');
  assert.ok(result.startOffsetSeconds<=1);
  assert.ok(result.startOffsetSeconds+result.durationSeconds>=5);
  assert.equal(result.hasAudio,true);assert.equal(result.audioCodec,'aac');
  assert.equal(result.quality.status,'passed');
  assert.ok(result.quality.frames.every(f=>f.minimumSimilarity===1));
 }finally{rmSync(root,{recursive:true,force:true});}
});

void test('gray decodes >5MB high-entropy 4K JPEG via pipe:0 without invalid data error (including bundled minimal ffmpeg when present)', async () => {
  const noisyRgb4k = randomBytes(3840 * 2160 * 3);
  const noisyJpg4k = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-s', '3840x2160',
      '-i', 'pipe:0',
      '-frames:v', '1',
      '-q:v', '2',
      '-f', 'image2pipe',
      '-c:v', 'mjpeg',
      'pipe:1',
    ],
    { input: noisyRgb4k, maxBuffer: 32 * 1024 * 1024 },
  );
  assert.ok(noisyJpg4k.length > 5_000_000, `Expected >5MB 4K JPEG, got ${noisyJpg4k.length}`);

  const sysGray = await gray(noisyJpg4k, 3840, 2160, 'ffmpeg');
  assert.equal(sysGray.length, 3840 * 2160);

  const bundledFfmpeg = '/Applications/Dashcam Desk.app/Contents/Resources/runtime/ffmpeg';
  if (existsSync(bundledFfmpeg)) {
    const bundledGray = await gray(noisyJpg4k, 3840, 2160, bundledFfmpeg);
    assert.equal(bundledGray.length, 3840 * 2160);
    assert.deepEqual(bundledGray, sysGray);
  }
});

void test('CFR fast path in assessUploadQuality matches passed/degraded verdicts with encoder-matched-fps-30 metadata', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-cfr-fast-'));
  try {
    const source = join(root, 'source.mp4');
    const damaged = join(root, 'damaged.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi',
      '-i', 'testsrc2=s=640x360:r=30:d=4',
      '-c:v', 'libx264',
      '-crf', '10',
      '-pix_fmt', 'yuv420p',
      source,
    ]);
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-i', source,
      '-vf', 'boxblur=10:3',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      damaged,
    ]);

    const passed = await assessUploadQuality('ffmpeg', source, source, 0, [0.5, 2.0, 3.5], 640, 360, true, { fps: 30 });
    assert.equal(passed.status, 'passed');
    assert.ok(passed.frames.every((frame) => frame.referenceMode === 'encoder-matched-fps-30' && frame.comparedSourceOffset === null));
    assert.ok(passed.frames.every((frame) => frame.minimumSimilarity === 1));

    const degraded = await assessUploadQuality('ffmpeg', source, damaged, 0, [0.5, 2.0, 3.5], 640, 360, true, { fps: 30 });
    assert.equal(degraded.status, 'degraded');
    assert.ok(degraded.frames.every((frame) => frame.referenceMode === 'encoder-matched-fps-30' && frame.comparedSourceOffset === null));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
