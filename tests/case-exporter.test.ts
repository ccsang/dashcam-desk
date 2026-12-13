import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { exportCase } from '../lib/export/case-exporter.ts';
import { renderCaseSummaryFromMetadata } from '../lib/export/case-summary.ts';
import { readJpegExif } from '../lib/media/exif.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';

void test('exports a traceable case package from indexed media', async () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), 'dashcam-desk-export-')),
  );
  const mediaRoot = join(root, 'media');
  mkdirSync(mediaRoot);
  const photoPath = join(mediaRoot, '20260904_120002_00001_N_A.JPG');
  const videoPath = join(mediaRoot, '20260904_120000_00001_N_A.MP4');
  writeFileSync(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=320x180:r=30:d=4',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo',
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    videoPath,
  ]);

  const index = new MediaIndex(join(root, 'index.sqlite'));
  const scanId = index.beginScan(mediaRoot);
  const add = (path: string, kind: 'photo' | 'video', mimeType: string) => {
    const fileStat = statSync(path);
    return index.upsertMediaFile({
      path,
      rootPath: mediaRoot,
      relativePath: path.split('/').at(-1) ?? '',
      name: path.split('/').at(-1) ?? '',
      extension: kind === 'photo' ? 'jpg' : 'mp4',
      kind,
      mimeType,
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
      scanId,
    }).file;
  };
  const photo = add(photoPath, 'photo', 'image/jpeg');
  const video = add(videoPath, 'video', 'video/mp4');
  const manualClockFixture = {
    revision: 'test-clock',
    sourceFingerprint: index.fingerprint(video),
    confirmedAt: '2026-09-04T04:00:00.000Z',
    frameTime: '2026-09-04T04:00:01.000Z',
    frameOffsetSeconds: 1,
    startTime: '2026-09-04T04:00:00.000Z',
  };
  index.setMediaMetadata(video.id, {
    capturedAt: '2026-09-04T04:00:00.000Z',
    durationMs: 4000,
    timestampSource: 'manual',
    manualClock: manualClockFixture,
  });
  index.finishScan({
    scanId,
    rootPath: mediaRoot,
    status: 'complete',
    discovered: 2,
    inserted: 2,
    updated: 0,
    unchanged: 0,
    pruneMissing: true,
  });

  try {
    const confirmedInput = {
      photoId: photo.id,
      videoId: video.id,
      eventTime: '2026-09-04T04:00:02.000Z',
      eventOffsetSeconds: 2,
      videoDurationSeconds: 4,
      gps: { latitude: 22.5, longitude: 113.9 },
      plate: '粤BTEST1',
      province: '广东省',
      city: '深圳市',
      district: '南山区',
      road: '测试道路',
      description: '目标车辆在测试道路上靠近分道线行驶。',
      recognition: { eventTime: { source: 'overlay-ocr', confidence: 0.99 } },
      evidence: (['before', 'during', 'after'] as const).map((role, i) => ({
        role,
        videoId: video.id,
        sourceFingerprint: index.fingerprint(video),
        offsetSeconds: [0.501, 2, 3][i],
        manualConfirmed: true,
        plateReadable: role === 'during',
      })),
    };
    const result = await exportCase(index, confirmedInput, {
      outputRoot: join(root, 'cases'),
    });

    assert.deepEqual(result.files, [
      'original.mp4',
      'upload.mp4',
      '01_before.jpg',
      '02_during.jpg',
      '03_after.jpg',
      'metadata.json',
      '举报信息.txt',
      'source.sha256',
    ]);
    assert.ok(result.uploadBytes > 0 && result.uploadBytes < 100_000_000);
    const audioStreams = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=index',
        '-of',
        'csv=p=0',
        join(result.casePath, 'upload.mp4'),
      ],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(audioStreams, '');
    assert.equal(
      readFileSync(join(result.casePath, '举报信息.txt'), 'utf8').includes(
        '声音：静音',
      ),
      true,
    );
    const preserved = await exportCase(
      index,
      { ...confirmedInput, muteAudio: false },
      { outputRoot: join(root, 'cases') },
    );
    const preservedAudioStreams = execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a',
        '-show_entries',
        'stream=index',
        '-of',
        'csv=p=0',
        join(preserved.casePath, 'upload.mp4'),
      ],
      { encoding: 'utf8' },
    ).trim();
    assert.notEqual(preservedAudioStreams, '');
    assert.equal(result.sourceSha256.length, 64);
    const during = readJpegExif(
      readFileSync(join(result.casePath, '02_during.jpg')),
    );
    assert.equal(during.capturedAt?.toISOString(), '2026-09-04T04:00:02.000Z');
    assert.ok(during.gps);
    const metadata = JSON.parse(
      readFileSync(join(result.casePath, 'metadata.json'), 'utf8'),
    ) as {
      event: {
        plate: string;
        province: string;
        city: string;
        district: string;
        description: string;
      };
      recognition: { eventTime: { source: string } };
      upload: {
        muteAudio: boolean;
        hasAudio: boolean;
        durationSeconds: number;
      };
      source: {
        sha256: string;
        files: Array<{ timestampSource?: string; manualClock?: unknown }>;
      };
      frames: Array<{
        frameIndex: number;
        videoOffsetSeconds: number;
        requestedOffsetSeconds: number;
        sourcePtsSeconds: number;
        capturedAt: string;
      }>;
    };
    assert.equal(metadata.event.plate, '粤BTEST1');
    assert.equal(metadata.event.province, '广东省');
    assert.equal(metadata.event.city, '深圳市');
    assert.equal(metadata.event.district, '南山区');
    assert.equal(
      metadata.event.description,
      '目标车辆在测试道路上靠近分道线行驶。',
    );
    assert.equal(metadata.upload.muteAudio, true);
    assert.equal(metadata.upload.hasAudio, false);
    assert.equal(
      readFileSync(join(result.casePath, '举报信息.txt'), 'utf8'),
      renderCaseSummaryFromMetadata(metadata),
    );
    assert.equal(metadata.recognition.eventTime.source, 'overlay-ocr');
    assert.equal(metadata.source.sha256, result.sourceSha256);
    assert.equal(metadata.source.files[0].timestampSource, 'manual');
    assert.deepEqual(metadata.source.files[0].manualClock, manualClockFixture);
    assert.equal(metadata.frames[0].frameIndex, 16);
    assert.equal(metadata.frames[0].requestedOffsetSeconds, 0.501);
    assert.ok(
      Math.abs(metadata.frames[0].videoOffsetSeconds - 16 / 30) < 0.00001,
    );
    assert.equal(
      metadata.frames[0].sourcePtsSeconds,
      metadata.frames[0].videoOffsetSeconds,
    );
    assert.equal(metadata.frames[0].capturedAt, '2026-09-04T04:00:00.533Z');
    for (const [file, expected] of [['01_before.jpg', '2026-09-04T04:00:00.000Z'], ['03_after.jpg', '2026-09-04T04:00:03.000Z']]) {
      assert.equal(
        readJpegExif(
          readFileSync(join(result.casePath, file)),
        ).capturedAt?.toISOString(),
        expected,
      );
    }
    assert.deepEqual(
      readFileSync(join(result.casePath, 'original.mp4')),
      readFileSync(videoPath),
    );

    // Fast-moving vehicles can have three useful consecutive frames; no
    // artificial half-second gap may block real extraction and package export.
    const fast = await exportCase(index, {
      ...confirmedInput,
      violationType: '占用应急车道',
      evidence: confirmedInput.evidence.map((frame, i) => ({
        ...frame, offsetSeconds: [1, 1.033, 1.066][i],
      })),
    }, { outputRoot: join(root, 'cases') });
    const fastMetadata = JSON.parse(readFileSync(join(fast.casePath, 'metadata.json'), 'utf8'));
    assert.deepEqual(fastMetadata.frames.map((frame: { frameIndex: number }) => frame.frameIndex), [30, 31, 32]);
    assert.ok(fast.uploadBytes > 0);
    for (const name of ['01_before.jpg', '02_during.jpg', '03_after.jpg'])
      assert.ok(statSync(join(fast.casePath, name)).size > 0);

    const nextPath = join(mediaRoot, '20260904_120004_00002_N_A.MP4');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=320x180:r=30:d=4',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      nextPath,
    ]);
    const next = add(nextPath, 'video', 'video/mp4');
    index.setMediaMetadata(next.id, {
      capturedAt: '2026-09-04T04:00:04.500Z',
      durationMs: 4000,
    });
    // The camera photo can be taken after the selected incident. It must not
    // force the exported video to include its unrelated later timestamp.
    const delayed = await exportCase(index, {
      ...confirmedInput,
      videoId: next.id,
      eventTime: '2026-09-04T04:00:06.500Z',
      originalPhotoTime: '2026-09-04T04:00:06.500Z',
      exportRange: { startSeconds: 0.5, endSeconds: 3.5, sourceVideoIds: [video.id, next.id] },
    }, { outputRoot: join(root, 'cases') });
    const delayedMetadata = JSON.parse(readFileSync(join(delayed.casePath, 'metadata.json'), 'utf8'));
    assert.equal(delayed.evidenceEventTime, '2026-09-04T04:00:02.000Z');
    assert.equal(delayedMetadata.event.time, delayed.evidenceEventTime);
    assert.equal(delayedMetadata.event.timeSource, 'during-evidence-frame');
    assert.equal(delayedMetadata.event.eventSourceVideoId, video.id);
    assert.equal(delayedMetadata.event.photoCapturedAt, '2026-09-04T04:00:06.500Z');
    assert.deepEqual(delayedMetadata.event.evidenceSpan, {
      startTime: '2026-09-04T04:00:00.533Z', endTime: '2026-09-04T04:00:03.000Z',
    });
    assert.ok(Date.parse(delayedMetadata.upload.endTime) < Date.parse(delayedMetadata.event.photoCapturedAt));
    assert.match(readFileSync(join(delayed.casePath, '举报信息.txt'), 'utf8'), /2026-09-04 12:00:02/);
    const secondOnly = await exportCase(index, {
      ...confirmedInput,
      videoId: next.id,
      eventTime: '2026-09-04T04:00:06.500Z',
      eventOffsetSeconds: 2,
      evidence: confirmedInput.evidence.map(frame => ({
        ...frame, videoId: next.id, sourceFingerprint: index.fingerprint(next),
      })),
      exportRange: {startSeconds: 4.5, endSeconds: 7.5, sourceVideoIds: [video.id, next.id]},
    }, {outputRoot: join(root, 'cases')});
    const secondMetadata = JSON.parse(readFileSync(join(secondOnly.casePath, 'metadata.json'), 'utf8'));
    assert.equal(secondMetadata.source.files.length, 2);
    assert.equal(secondMetadata.upload.startOffsetSeconds, 4);
    assert.deepEqual(secondMetadata.upload.alignedRange, {startSeconds: 4, endSeconds: 7.5});
    assert.equal(secondMetadata.upload.startTime, '2026-09-04T04:00:04.500Z');
    const secondPixel = execFileSync('ffmpeg', ['-v','error','-ss','1','-i',join(secondOnly.casePath,'upload.mp4'),'-frames:v','1','-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
    assert.ok(secondPixel[2] > 200);
    const cross = await exportCase(
      index,
      {
        gps: { latitude: 22.5, longitude: 113.9 },
        photoId: photo.id,
        videoId: video.id,
        eventTime: '2026-09-04T04:00:03.000Z',
        eventOffsetSeconds: 3,
        videoDurationSeconds: 4,
        evidence: [
          {
            role: 'before',
            videoId: video.id,
            sourceFingerprint: index.fingerprint(video),
            offsetSeconds: 1,
            manualConfirmed: true,
            plateReadable: false,
          },
          {
            role: 'during',
            videoId: video.id,
            sourceFingerprint: index.fingerprint(video),
            offsetSeconds: 3,
            manualConfirmed: true,
            plateReadable: true,
          },
          {
            role: 'after',
            videoId: next.id,
            sourceFingerprint: index.fingerprint(next),
            offsetSeconds: 2,
            manualConfirmed: true,
            plateReadable: false,
          },
        ],
      },
      { outputRoot: join(root, 'cases') },
    );
    const crossMetadata = JSON.parse(
      readFileSync(join(cross.casePath, 'metadata.json'), 'utf8'),
    );
    assert.ok(
      crossMetadata.frames.every(
        (frame: {
          quality: { source: string; sharpness: number };
          plateText: unknown;
        }) =>
          frame.quality.source === 'exported-jpeg' &&
          Number.isFinite(frame.quality.sharpness) &&
          frame.plateText === null,
      ),
    );
    assert.equal(crossMetadata.source.files.length, 2);
    assert.equal(crossMetadata.upload.sourceSegments[1].joinedOffsetSeconds, 4);
    assert.ok(
      Math.abs(
        Date.parse(crossMetadata.upload.endTime) -
          Date.parse('2026-09-04T04:00:08.500Z'),
      ) < 250,
    );
    assert.equal(crossMetadata.frames[2].sourceVideoId, next.id);
    assert.equal(
      crossMetadata.frames[2].capturedAt,
      '2026-09-04T04:00:06.500Z',
    );
    assert.equal(
      readFileSync(join(cross.casePath, 'source.sha256'), 'utf8')
        .trim()
        .split('\n').length,
      2,
    );
    const uploadedDuration = Number(
      execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=nw=1:nk=1',
          join(cross.casePath, 'upload.mp4'),
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.ok(uploadedDuration >= 8 && uploadedDuration < 8.3);
    mkdirSync(join(mediaRoot, 'Event'));
    const thirdPath = join(mediaRoot, 'Event', '20260904_120008_00003_E_A.MP4');
    writeFileSync(thirdPath, readFileSync(nextPath));
    const third = add(thirdPath, 'video', 'video/mp4');
    index.setMediaMetadata(third.id, {
      capturedAt: '2026-09-04T04:00:08.500Z',
      durationMs: 4000,
    });
    const bridged = await exportCase(
      index,
      {
        gps: { latitude: 22.5, longitude: 113.9 },
        photoId: photo.id,
        videoId: video.id,
        eventTime: '2026-09-04T04:00:03.000Z',
        eventOffsetSeconds: 3,
        videoDurationSeconds: 4,
        evidence: [
          {
            role: 'before',
            videoId: video.id,
            sourceFingerprint: index.fingerprint(video),
            offsetSeconds: 1,
            manualConfirmed: true,
            plateReadable: false,
          },
          {
            role: 'during',
            videoId: video.id,
            sourceFingerprint: index.fingerprint(video),
            offsetSeconds: 3,
            manualConfirmed: true,
            plateReadable: true,
          },
          {
            role: 'after',
            videoId: third.id,
            sourceFingerprint: index.fingerprint(third),
            offsetSeconds: 2,
            manualConfirmed: true,
            plateReadable: false,
          },
        ],
      },
      { outputRoot: join(root, 'cases') },
    );
    const bridgedMetadata = JSON.parse(
      readFileSync(join(bridged.casePath, 'metadata.json'), 'utf8'),
    );
    assert.deepEqual(
      bridgedMetadata.source.files.map((file: { id: string }) => file.id),
      [video.id, next.id, third.id],
    );
    assert.equal(
      bridgedMetadata.upload.sourceSegments[2].joinedOffsetSeconds,
      8,
    );
    assert.equal(
      readFileSync(join(bridged.casePath, 'source.sha256'), 'utf8')
        .trim()
        .split('\n').length,
      3,
    );
    // Trimming may extend into adjacent originals even when all three evidence
    // screenshots come from the main source. Export exactly one joined clip.
    const extended = await exportCase(index, {
      ...confirmedInput,
      exportRange: {startSeconds:0.5,endSeconds:10.5,sourceVideoIds:[video.id,next.id,third.id]},
    }, {outputRoot:join(root,'cases')});
    const extendedMetadata = JSON.parse(readFileSync(join(extended.casePath,'metadata.json'),'utf8'));
    assert.deepEqual(extendedMetadata.source.files.map((source:{id:string})=>source.id),[video.id,next.id,third.id]);
    assert.ok(extendedMetadata.frames.every((frame:{sourceVideoId:string})=>frame.sourceVideoId===video.id));
    const extendedPath=join(extended.casePath,'upload.mp4');
    const length=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',extendedPath],{encoding:'utf8'}));
    assert.ok(length>=10.5 && length<10.8,`joined trim duration ${length}`);
    const pixelAt=(seconds:number)=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-ss',String(seconds),'-i',extendedPath,'-frames:v','1','-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
    assert.ok(pixelAt(1).every(channel=>channel<10));
    assert.ok(pixelAt(4.7)[2]>200);
    assert.ok(pixelAt(8.7)[2]>200);
    await assert.rejects(exportCase(index,{
      ...confirmedInput,exportRange:{startSeconds:0,endSeconds:8,sourceVideoIds:[video.id,third.id]},
    },{outputRoot:join(root,'cases')}),/导出范围无效或源片段已变化/);
    index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-export-test-request','transfer_offline','车牌不清，线下反馈');
    const offline=await exportCase(index,{...confirmedInput,plate:'',evidence:confirmedInput.evidence.map(frame=>({...frame,plateReadable:false}))},{outputRoot:join(root,'cases')});
    const offlineMetadata=JSON.parse(readFileSync(join(offline.casePath,'metadata.json'),'utf8'));
    assert.equal(offlineMetadata.reportingChannel,'offline');
    assert.equal(offlineMetadata.event.plate,'');
    assert.ok(offlineMetadata.frames.every((frame:{plateReadable:boolean})=>!frame.plateReadable));
    assert.match(readFileSync(join(offline.casePath,'举报信息.txt'),'utf8'),/线下向交警反馈/);
    index.caseCommand(photo.id,index.workflowRevision(photo.id),'offline-export-online-request','offline_online');
    await assert.rejects(exportCase(index,{...confirmedInput,plate:'',evidence:confirmedInput.evidence.map(frame=>({...frame,plateReadable:false}))},{outputRoot:join(root,'cases')}),/车牌肉眼可辨/);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});
