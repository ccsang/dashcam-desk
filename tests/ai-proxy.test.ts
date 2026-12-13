import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createAiProxy} from '../lib/recognition/ai-proxy.ts';
void test('AI proxy is bounded silent derivative and refuses source overwrite',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ai-proxy-'));
 try {
  const source=join(root,'source.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=640x360:r=30:d=3','-f','lavfi','-i','sine=frequency=440:duration=3','-c:v','libx264','-c:a','aac','-shortest',source]);
  const before=readFileSync(source);
  const proxy=await createAiProxy(source,join(root,'proxy.mp4'),1);
  assert.equal(proxy.hasAudio,false);assert.equal(proxy.startSeconds,0);assert.ok(proxy.durationSeconds<=3.25);assert.ok(proxy.bytes<4_000_000);
  assert.deepEqual(readFileSync(source),before);
  await assert.rejects(createAiProxy(source,source,1),/覆盖原片/);
  await assert.rejects(createAiProxy(source,join(root,'invalid.mp4'),4),/超出原片/);
  await assert.rejects(createAiProxy(source,join(root,'proxy.mp4'),1));
 }finally{rmSync(root,{recursive:true,force:true});}
});
