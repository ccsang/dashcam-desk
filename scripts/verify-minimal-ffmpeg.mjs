import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ffmpeg = process.argv[2] || 'ffmpeg';
const root = mkdtempSync(join(tmpdir(), 'verify-min-ffmpeg-'));
const nullSink = process.platform === 'win32' ? 'NUL' : '/dev/null';

function run(args, input) {
  return execFileSync(ffmpeg, args, {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    ...(input ? { input } : {}),
  });
}

try {
  const version = run(['-version']).toString('utf8').split(/\r?\n/)[0];
  console.log('FFmpeg:', version);

  // 1. lavfi synthetic H.264 + PCM->AAC MP4
  const h264Mp4 = join(root, 'h264.mp4');
  const silenceBuf = Buffer.alloc(44100 * 2 * 2 * 2); // 2s stereo 44.1kHz s16le
  run(['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-shortest', h264Mp4], silenceBuf);
  assert.ok(statSync(h264Mp4).size > 1000);

  // 2. Exact JPEG pipe output + crop + scale + gray rawvideo
  const frameJpg = run([
    '-v',
    'error',
    '-ss',
    '0.5',
    '-i',
    h264Mp4,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    '-f',
    'image2pipe',
    'pipe:1',
  ]);
  assert.equal(frameJpg[0], 0xff);
  assert.equal(frameJpg[1], 0xd8);

  const grayRaw = run([
    '-v',
    'error',
    '-i',
    h264Mp4,
    '-vf',
    'crop=iw/2:ih/2:0:0,scale=320:180,format=gray',
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  assert.equal(grayRaw.length, 320 * 180);

  // 3. Stream copy + faststart
  const copiedMp4 = join(root, 'copy.mp4');
  run([
    '-v',
    'error',
    '-y',
    '-ss',
    '0.0',
    '-i',
    h264Mp4,
    '-t',
    '1.0',
    '-map',
    '0:v:0',
    '-c:v',
    'copy',
    '-an',
    '-movflags',
    '+faststart',
    copiedMp4,
  ]);
  assert.ok(statSync(copiedMp4).size > 500);

  // 4. Two-pass H.264 encode (with Windows NUL / Unix /dev/null)
  const twoPassMp4 = join(root, 'twopass.mp4');
  const passLog = join(root, 'pass');
  const twoPassArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    h264Mp4,
    '-map',
    '0:v:0',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-b:v',
    '400k',
    '-vf',
    'fps=30:start_time=0,scale=-2:180:force_original_aspect_ratio=decrease',
    '-r',
    '30',
    '-pix_fmt',
    'yuv420p',
    '-passlogfile',
    passLog,
  ];
  run([...twoPassArgs, '-pass', '1', '-an', '-f', 'mp4', nullSink]);
  run([...twoPassArgs, '-pass', '2', '-an', '-movflags', '+faststart', twoPassMp4]);
  assert.ok(statSync(twoPassMp4).size > 500);

  // 5. HEVC (libx265) encode + decode verification
  const hevcMp4 = join(root, 'hevc.mp4');
  run([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    h264Mp4,
    '-c:v',
    'libx265',
    '-x265-params',
    'log-level=error:pools=1:frame-threads=1',
    '-tag:v',
    'hvc1',
    '-pix_fmt',
    'yuv420p',
    '-an',
    hevcMp4,
  ]);
  assert.ok(statSync(hevcMp4).size > 500);

  // 6. JPEG image validation (-xerror -f null -)
  const jpgFile = join(root, 'frame.jpg');
  run([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=black:s=160x90',
    '-frames:v',
    '1',
    jpgFile,
  ]);
  assert.ok(readFileSync(jpgFile).length > 100);
  run(['-v', 'error', '-xerror', '-max_pixels', '10000000', '-i', jpgFile, '-frames:v', '1', '-f', 'null', '-']);

  // 7. HEVC decode + image2pipe JPEG extract verification
  const hevcJpg = run([
    '-v',
    'error',
    '-i',
    hevcMp4,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    '-f',
    'image2pipe',
    'pipe:1',
  ]);
  assert.equal(hevcJpg[0], 0xff);
  assert.equal(hevcJpg[1], 0xd8);

  // 8. Multi-segment concat demuxer copy verification (case-exporter)
  const concatList = join(root, 'concat.txt');
  const concatMp4 = join(root, 'concat.mp4');
  writeFileSync(concatList, "file 'copy.mp4'\nfile 'copy.mp4'\n", 'utf8');
  run([
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concatList,
    '-map',
    '0',
    '-c',
    'copy',
    concatMp4,
  ]);
  assert.ok(statSync(concatMp4).size > statSync(copiedMp4).size);

  // 9. stdin JPEG pipe + unsharp + gray rawvideo verification
  const unsharpGray = run(
    [
      '-v',
      'error',
      '-i',
      'pipe:0',
      '-vf',
      'scale=160:90,unsharp=5:5:0.6,format=gray',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    frameJpg,
  );
  assert.equal(unsharpGray.length, 160 * 90);

  // 10. Large high-entropy 4K JPEG (>5MB) decoded via pipe:0 to gray rawvideo
  const noisyRgb4k = randomBytes(3840 * 2160 * 3);
  const noisyJpg4k = run(
    [
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      '3840x2160',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-q:v',
      '2',
      '-f',
      'image2pipe',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ],
    noisyRgb4k,
  );
  assert.ok(noisyJpg4k.length > 5_000_000, `Expected >5MB 4K JPEG, got ${noisyJpg4k.length}`);

  const explicit4kGray = run(
    [
      '-v',
      'error',
      '-f',
      'image2pipe',
      '-c:v',
      'mjpeg',
      '-i',
      'pipe:0',
      '-vf',
      'scale=3840:2160,format=gray',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    noisyJpg4k,
  );
  assert.equal(explicit4kGray.length, 3840 * 2160);

  const demuxersOutput = run(['-hide_banner', '-demuxers']).toString('utf8');
  const hasJpegPipe = /\bjpeg_pipe\b/u.test(demuxersOutput);
  if (hasJpegPipe) {
    const autoProbe4kGray = run(
      [
        '-v',
        'error',
        '-i',
        'pipe:0',
        '-vf',
        'scale=3840:2160,format=gray',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      noisyJpg4k,
    );
    assert.equal(autoProbe4kGray.length, 3840 * 2160);
  }

  // 11. macOS VideoToolbox hardware acceleration components and encode smoke test
  if (process.platform === 'darwin') {
    const hwaccelsOutput = run(['-hide_banner', '-hwaccels']).toString('utf8');
    const encodersOutput = run(['-hide_banner', '-encoders']).toString('utf8');
    const filtersOutput = run(['-hide_banner', '-filters']).toString('utf8');
    assert.ok(hasJpegPipe, 'macOS FFmpeg build must include jpeg_pipe demuxer');
    assert.match(hwaccelsOutput, /^\s*videotoolbox\s*$/mu);
    assert.match(encodersOutput, /\bh264_videotoolbox\b/u);
    assert.match(encodersOutput, /\bhevc_videotoolbox\b/u);
    assert.match(filtersOutput, /\bscale_vt\b/u);

    const vtMp4 = join(root, 'vt-h264.mp4');
    run([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      h264Mp4,
      '-c:v',
      'h264_videotoolbox',
      '-allow_sw',
      '1',
      '-b:v',
      '600k',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-movflags',
      '+faststart',
      vtMp4,
    ]);
    assert.ok(statSync(vtMp4).size > 500);
  }

  console.log('ALL_MINIMAL_FFMPEG_CHECKS_PASSED');
} finally {
  rmSync(root, { recursive: true, force: true });
}
