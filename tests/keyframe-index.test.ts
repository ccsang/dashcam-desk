import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packetKeyframes, videoKeyframes } from '../lib/export/range-info.ts';

void test('packet index rejects missing, ambiguous and unsupported timelines', () => {
  const input = {
    format:{format_name:'mov,mp4'},
    streams:[{codec_name:'h264',field_order:'progressive',start_time:'0',nb_frames:'3'}],
    packets:[{pts_time:'0',flags:'K_'},{pts_time:'0.2',flags:'__'},{pts_time:'0.1',flags:'__'}],
  };
  assert.deepEqual(packetKeyframes(input), [0]);
  assert.equal(packetKeyframes({...input, packets:input.packets.slice(0,2)}), null);
  assert.equal(packetKeyframes({...input, packets:input.packets.map(p=>({...p,flags:'__'}))}), null);
  assert.equal(packetKeyframes({...input, packets:input.packets.map(p=>({...p,flags:'_D'}))}), null);
  assert.equal(packetKeyframes({...input, streams:[{...input.streams[0],field_order:'tt'}]}), null);
  assert.equal(packetKeyframes({...input, format:{format_name:'matroska'}}), null);
});

void test('indexed keyframes match decoded frames for B-frames and variable timestamps', async () => {
  const root = mkdtempSync(join(tmpdir(),'keyframe-index-'));
  try {
    for (const [name, extension, codec, extra] of [
      ['bframes', 'mp4', 'libx264', ['-bf','3','-g','10']],
      ['open-gop', 'mp4', 'libx264', ['-bf','3','-g','10','-x264-params','open-gop=1']],
      ['vfr-start', 'mp4', 'libx264', ['-vf','setpts=N*N/(30*TB)','-fps_mode','vfr','-output_ts_offset','5','-g','10']],
      ['hevc', 'mp4', 'libx265', ['-x265-params','log-level=error:pools=1:frame-threads=1:keyint=10','-tag:v','hvc1']],
      ['fallback-matroska', 'mkv', 'libx264', ['-bf','3','-g','10']],
    ] as const) {
      const path = join(root, `${name}.${extension}`);
      execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=2','-c:v',codec,...extra,path]);
      const data = JSON.parse(execFileSync('ffprobe',[
        '-v','error','-skip_frame','nokey','-select_streams','v:0','-show_frames',
        '-show_entries','frame=best_effort_timestamp_time','-of','json',path,
      ],{encoding:'utf8'})) as {frames:Array<{best_effort_timestamp_time:string}>};
      assert.deepEqual(await videoKeyframes(path), data.frames.map(frame=>Number(frame.best_effort_timestamp_time)).sort((a,b)=>a-b), name);
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});
