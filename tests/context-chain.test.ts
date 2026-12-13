import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IndexedMediaFile } from '../lib/storage/media-index.ts';
import { contextChain } from '../lib/recognition/context-chain.ts';
import { roadWindow } from '../lib/recognition/road-window.ts';
const epoch = Date.parse('2026-09-05T04:00:00Z');
const timing = (second: number) => ({
  startTime: new Date(epoch + second * 1000).toISOString(),
  durationSeconds: 10,
});
const file = (second: number): IndexedMediaFile => ({
  id: String(second),
  path: `/media/${second}_N_A.MP4`,
  rootPath: '/media',
  relativePath: `${second}_N_A.MP4`,
  name: `${second}_N_A.MP4`,
  extension: 'mp4',
  kind: 'video',
  mimeType: 'video/mp4',
  size: 1,
  mtimeMs: 1,
  metadata: { capturedAt: timing(second).startTime, durationMs: 10000 },
  createdAtMs: 1,
  updatedAtMs: 1,
});
const files = Array.from({ length: 12 }, (_, i) => file((i - 7) * 10));
const verify = async (f: IndexedMediaFile) => timing(Number(f.id));
void test('ten-second clips cover the complete road window with verified unique sources', async () => {
  const result = await contextChain(
    file(0),
    timing(0),
    timing(0).startTime,
    files,
    verify,
    (f) => f.id,
  );
  assert.equal(result.length, 10);
  const window = roadWindow(timing(0).startTime, result);
  assert.equal(window.frames.length, 10);
  assert.deepEqual(window.missingSeconds, []);
  assert.equal(new Set(result.map((f) => f.id)).size, 10);
});
void test('chain stops at ambiguous, stale or missing neighbors and does not cross cameras', async () => {
  const ambiguous = { ...file(-10), id: 'duplicate' };
  const run = (list: IndexedMediaFile[], v = verify) =>
    contextChain(file(0), timing(0), timing(0).startTime, list, v, (f) => f.id);
  assert.ok(
    (await run([...files, ambiguous])).every((f) => !f.id.startsWith('-')),
  );
  assert.ok(
    (await run(files.filter((f) => f.id !== '-10'))).every(
      (f) => !f.id.startsWith('-'),
    ),
  );
  assert.ok(
    (
      await run(files, async (f) => (f.id === '-10' ? timing(-30) : verify(f)))
    ).every((f) => !f.id.startsWith('-')),
  );
  assert.ok(
    (
      await run(
        files.map((f) =>
          f.id === '-10'
            ? { ...f, name: '-10_N_B.MP4', path: '/media/-10_N_B.MP4' }
            : f,
        ),
      )
    ).every((f) => !f.id.startsWith('-')),
  );
});
void test('minute-long recordings expose the next clip even when the incident is at the beginning', async()=>{
  const recordings=[-60,0,60].map(second=>({...file(second),metadata:{capturedAt:timing(second).startTime,durationMs:60000}}));
  const result=await contextChain(recordings[1],{...timing(0),durationSeconds:60},new Date(epoch+1000).toISOString(),recordings,async source=>({...timing(Number(source.id)),durationSeconds:60}),source=>source.id);
  assert.deepEqual(result.map(source=>source.id).sort(),['-60','0','60']);
  const longer=recordings.map(source=>({...source,metadata:{capturedAt:timing(Number(source.id)*2).startTime,durationMs:120000}}));
  const tail=await contextChain(longer[1],{...timing(0),durationSeconds:120},new Date(epoch+110000).toISOString(),longer,async source=>({...timing(Number(source.id)*2),durationSeconds:120}),source=>source.id);
  assert.deepEqual(tail.map(source=>source.id).sort(),['-60','0','60']);
});
void test('continuous normal and locked event recordings share a camera across recorder folders',async()=>{
  const recordings=[-60,0,60].map(second=>{
    const source=file(second), category=second===-60 ? 'E' : 'N', folder=category==='E' ? 'Event' : 'Normal';
    const name=source.name.replace('_N_',`_${category}_`);
    return {...source,name,path:`/media/${folder}/${name}`,relativePath:`${folder}/${name}`,metadata:{capturedAt:timing(second).startTime,durationMs:60000}};
  });
  const run=(sources:IndexedMediaFile[],main=recordings[1])=>contextChain(main,{...timing(Number(main.id)),durationSeconds:60},new Date(epoch+Number(main.id)*1000+3000).toISOString(),sources,async source=>({...timing(Number(source.id)),durationSeconds:60}),source=>source.id);
  assert.deepEqual((await run(recordings)).map(source=>source.id).sort(),['-60','0','60']);
  assert.deepEqual((await run(recordings,recordings[0])).map(source=>source.id).sort(),['-60','0']);
  for(const changed of [
    {...recordings[0],name:'-60_E_B.MP4',path:'/media/Event/-60_E_B.MP4'},
    {...recordings[0],rootPath:'/other-card'},
    {...recordings[0],path:'/media/backup/Event/-60_E_A.MP4'},
    {...recordings[0],path:'/media/unrelated/-60_E_A.MP4'},
    {...recordings[0],name:'-60_P_A.MP4',path:'/media/Parking/-60_P_A.MP4'},
  ])assert.ok((await run([changed,...recordings.slice(1)])).every(source=>source.id!=='-60'));
  assert.ok((await run([{...recordings[0],id:'duplicate'},...recordings])).every(source=>source.id!=='-60'));
});
