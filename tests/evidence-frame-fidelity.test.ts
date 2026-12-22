import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { exportCase } from '../lib/export/case-exporter.ts';
import { exactFrame, videoFrameOffsets } from '../lib/export/exact-frame.ts';
import { previewFrame } from '../lib/export/frame-preview.ts';
import { replaceEvidenceFrame } from '../lib/review/evidence.ts';
import { adjacentFrameTime, displayedFrameTime } from '../lib/review/frame-step.ts';
import { pauseReviewFrame, type ReviewPlayer } from '../lib/review/player.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';

void test('evidence capture asks for the presented frame when the playhead rounds to the next frame', async () => {
  const previous = 5.4;
  const playhead = 5.433333;
  const offsets = [previous, playhead, 5.466667];
  const player = {
    pauseForFrame: async (presented?: boolean) => presented ? previous : playhead,
  } as ReviewPlayer;
  assert.equal(displayedFrameTime(offsets, playhead), playhead);
  const captured = await pauseReviewFrame(player);
  assert.equal(captured, previous);
  assert.equal(displayedFrameTime(offsets, captured!), previous);
});

function measureFrameEdgeEnergy(jpegOrPath: Buffer | string): { width: number; height: number; energy: number } {
  const input = typeof jpegOrPath === 'string' ? readFileSync(jpegOrPath) : jpegOrPath;
  const dim = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-i', 'pipe:0'], {
    input,
    encoding: 'utf8',
  }).trim();
  const [width, height] = dim.split(',').map(Number);
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', 'format=gray', '-f', 'rawvideo', 'pipe:1'], {
    input,
    maxBuffer: width * height + 1024,
  });
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = y * width + x;
      const gx = raw[idx + 1] - raw[idx - 1];
      const gy = raw[idx + width] - raw[idx - width];
      sumSq += gx * gx + gy * gy;
      count++;
    }
  }
  return { width, height, energy: sumSq / count };
}

void test('displayedFrameTime and replaceEvidenceFrame stay locked to the paused clear frame without rounding onto a blurred neighbor', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'frame-fidelity-')));
  try {
    for (const spec of [
      { label: '30fps', rate: '30', bf: '0', file: 'v30.mp4', durationMs: 12000 },
      { label: '29.97fps-bframes', rate: '30000/1001', bf: '2', file: 'v2997.mp4', durationMs: 12012 },
    ]) {
      const mediaDir = join(root, spec.label);
      mkdirSync(mediaDir, { recursive: true });
      const videoPath = join(mediaDir, spec.file);
      const photoPath = join(mediaDir, 'event.jpg');

      // 偶数帧清晰 (testsrc2 1920x1080), 奇数帧强高斯模糊
      execFileSync('ffmpeg', [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc2=s=1920x1080:r=${spec.rate}:d=12`,
        '-vf', "split[a][b];[b]gblur=sigma=12[blur];[a][blur]overlay=enable='eq(mod(n\\,2)\\,1)'",
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-bf', spec.bf, '-pix_fmt', 'yuv420p',
        videoPath,
      ]);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '10', '-i', videoPath, '-frames:v', '1', '-q:v', '2', photoPath]);

      const offsets = await videoFrameOffsets(videoPath);
      const clearIndex = 302;
      const blurIndex = 303;
      const clearPts = offsets[clearIndex];
      const blurPts = offsets[blurIndex];

      const clearTruth = measureFrameEdgeEnergy((await exactFrame(videoPath, clearPts)).jpeg);
      const blurTruth = measureFrameEdgeEnergy((await exactFrame(videoPath, blurPts)).jpeg);
      assert.equal(clearTruth.width, 1920);
      assert.equal(clearTruth.height, 1080);
      assert.ok(clearTruth.energy > blurTruth.energy * 10, `${spec.label} clear/blur contrast should be obvious`);

      // 模拟两种暂停来源：1) 从上一帧逐帧到第 302 帧 (adjacentFrameTime 会落到 clearPts + 0.001)；2) 播放暂停落在展示区间 (+0.015s)
      const steppedTime = adjacentFrameTime(offsets, offsets[clearIndex - 1], 1, spec.durationMs / 1000)!;
      const midDisplayTime = clearPts + 0.015;

      const index = new MediaIndex(join(root, `${spec.label}.sqlite`));
      const scanId = index.beginScan(mediaDir);
      const vStat = statSync(videoPath);
      const pStat = statSync(photoPath);
      const photo = index.upsertMediaFile({
        path: photoPath, rootPath: mediaDir, relativePath: 'event.jpg', name: 'event.jpg',
        extension: 'jpg', kind: 'photo', mimeType: 'image/jpeg', size: pStat.size, mtimeMs: pStat.mtimeMs, scanId,
      }).file;
      const video = index.upsertMediaFile({
        path: videoPath, rootPath: mediaDir, relativePath: spec.file, name: spec.file,
        extension: 'mp4', kind: 'video', mimeType: 'video/mp4', size: vStat.size, mtimeMs: vStat.mtimeMs, scanId,
      }).file;
      index.setMediaMetadata(photo.id, { capturedAt: '2026-12-01T02:00:10.000Z' });
      index.setMediaMetadata(video.id, {
        version: 3, capturedAt: '2026-12-01T02:00:00.000Z', durationMs: spec.durationMs, timestampSource: 'manual',
      });
      index.finishScan({ scanId, rootPath: mediaDir, status: 'complete', discovered: 2, inserted: 2, updated: 0, unchanged: 0, pruneMissing: true });
      const indexedVideo = index.getMediaById(video.id)!;

      const vInfo = { id: video.id, fingerprint: index.fingerprint(indexedVideo), startTime: '2026-12-01T02:00:00.000Z', durationSeconds: spec.durationMs / 1000 };
      const initial = [
        { role: 'before' as const, videoId: video.id, sourceFingerprint: vInfo.fingerprint, offsetSeconds: offsets[240], manualConfirmed: true, plateReadable: false },
        { role: 'during' as const, videoId: video.id, sourceFingerprint: vInfo.fingerprint, offsetSeconds: offsets[280], manualConfirmed: true, plateReadable: true },
        { role: 'after' as const, videoId: video.id, sourceFingerprint: vInfo.fingerprint, offsetSeconds: offsets[340], manualConfirmed: true, plateReadable: false },
      ];

      for (const pauseAt of [clearPts, steppedTime, midDisplayTime]) {
        const snapped = displayedFrameTime(offsets, pauseAt)!;
        assert.equal(snapped, clearPts, `${spec.label} pauseAt=${pauseAt} must snap back to clearPts=${clearPts}`);
        const replaced = replaceEvidenceFrame(initial, [vInfo], 'during', video.id, snapped)!;
        const storedOffset = replaced[1].offsetSeconds;
        assert.equal(storedOffset, clearPts, 'replaceEvidenceFrame must preserve microsecond PTS without rounding up');

        const jpeg = await previewFrame(indexedVideo, storedOffset);
        const measured = measureFrameEdgeEnergy(jpeg);
        assert.equal(measured.width, 1920, 'evidence frame must keep original full width (not 960px thumbnail)');
        assert.equal(measured.height, 1080, 'evidence frame must keep original full height (not 540px thumbnail)');
        assert.ok(measured.energy >= clearTruth.energy * 0.98, `${spec.label} previewFrame energy=${measured.energy} vs clear=${clearTruth.energy}`);
      }

      // 端到端导出验证：02_during.jpg 必须是第 302 帧原分辨率清晰帧
      const confirmed = replaceEvidenceFrame(initial, [vInfo], 'during', video.id, displayedFrameTime(offsets, midDisplayTime)!)!
        .map((frame) => ({ ...frame, manualConfirmed: true, plateReadable: frame.role === 'during' }));
      const exported = await exportCase(index, {
        photoId: photo.id, videoId: video.id,
        eventTime: new Date(Date.parse('2026-12-01T02:00:00.000Z') + clearPts * 1000).toISOString(),
        eventOffsetSeconds: clearPts,
        videoDurationSeconds: spec.durationMs / 1000,
        gps: { latitude: 22.5431, longitude: 114.0579 },
        plate: '粤BTEST1', violationType: '压实线', road: '测试路',
        evidence: confirmed,
      }, { outputRoot: join(root, `out-${spec.label}`) });

      const meta = JSON.parse(readFileSync(join(exported.casePath, 'metadata.json'), 'utf8')) as {
        frames: Array<{ role: string; frameIndex: number; sourcePtsSeconds: number; videoOffsetSeconds: number }>;
      };
      const duringMeta = meta.frames.find((f) => f.role === 'during')!;
      assert.equal(duringMeta.frameIndex, clearIndex);
      assert.ok(Math.abs(duringMeta.videoOffsetSeconds - clearPts) < 1e-6);
      const exportedDuring = measureFrameEdgeEnergy(join(exported.casePath, '02_during.jpg'));
      assert.equal(exportedDuring.width, 1920);
      assert.equal(exportedDuring.height, 1080);
      assert.ok(exportedDuring.energy >= clearTruth.energy * 0.98);
      index.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
