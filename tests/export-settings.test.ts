import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupExpiredExports, migrateExports } from '../lib/storage/export-settings.ts';
import type { MediaIndex } from '../lib/storage/media-index.ts';

void test('migration verifies and moves recorded files and updates recorded paths', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'export-settings-')));
  try {
    const old = join(root, 'old'), target = join(root, 'new'), source = join(old, 'case1');
    await mkdir(join(source, 'nested'), {recursive:true}); await mkdir(target);
    await writeFile(join(source, 'nested', 'evidence.txt'), 'evidence');
    let stored = source, setting = old;
    const index = {
      statisticsStorageSources: () => [{ exports: [{path: stored}] }],
      relocateExportPaths: (paths: Map<string,string>, directory: string) => { stored = paths.get(stored)!; setting = directory; },
    } as unknown as MediaIndex;
    assert.deepEqual(await migrateExports(index, old, target), [{oldPath:source,newPath:join(target,'case1'),originalRetained:false}]);
    assert.equal(stored, join(target, 'case1')); assert.equal(setting, target);
    assert.equal(await readFile(join(stored, 'nested', 'evidence.txt'), 'utf8'), 'evidence');
    await assert.rejects(readFile(join(source, 'nested', 'evidence.txt')));
  } finally { await rm(root, {recursive:true,force:true}); }
});

void test('migration failure preserves originals and does not change the index', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'export-settings-')));
  try {
    const old = join(root,'old'), target = join(root,'new');
    await mkdir(join(old,'one'),{recursive:true}); await mkdir(join(old,'two')); await mkdir(join(target,'two'),{recursive:true});
    await writeFile(join(old,'one','file'), 'original');
    let changed = false;
    const index = {statisticsStorageSources:()=>[{exports:[{path:join(old,'one')},{path:join(old,'two')}]}], relocateExportPaths:()=>{changed=true;}} as unknown as MediaIndex;
    await assert.rejects(migrateExports(index,old,target), /目标目录已存在/);
    assert.equal(changed,false); assert.equal(await readFile(join(old,'one','file'),'utf8'),'original');
    assert.deepEqual(await (await import('node:fs/promises')).readdir(target), ['two']);
  } finally { await rm(root,{recursive:true,force:true}); }
});

void test('expiration removes only eligible directories and refuses symbolic links', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'export-retention-')));
  try {
    const expired = join(root,'expired'), linked = join(root,'linked'), outside = join(root,'outside');
    await mkdir(expired); await mkdir(linked); await mkdir(outside);
    await writeFile(join(expired,'material'), 'old'); await writeFile(join(outside,'original'), 'safe');
    await symlink(outside,join(linked,'link'));
    const index = {getPreference:()=> '30', expiredExportPaths:(cutoff:number)=>{assert.equal(cutoff, 10*86400000);return [{path:expired,exportId:'expired'},{path:linked,exportId:'linked'}];}} as unknown as MediaIndex;
    await cleanupExpiredExports(index,40*86400000);
    await assert.rejects(readFile(join(expired,'material')));
    assert.equal(await readFile(join(outside,'original'),'utf8'),'safe');
    assert.equal(await readFile(join(linked,'link','original'),'utf8'),'safe');
  } finally { await rm(root,{recursive:true,force:true}); }
});

void test('relocation persists review and job paths together in the real index', async () => {
  const { MediaIndex: RealMediaIndex } = await import('../lib/storage/media-index.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const root = await realpath(await mkdtemp(join(tmpdir(),'export-index-')));
  const dbPath = join(root,'index.sqlite');
  const index = new RealMediaIndex(dbPath);
  try {
    const db = new DatabaseSync(dbPath);
    const oldPath = join(root,'old','case1'), newPath = join(root,'new','case1');
    try {
      db.prepare('INSERT INTO event_reviews VALUES(?,?,?,?,?,?)').run('event1',1,'2026-01-01T00:00:00Z','{}','exported',JSON.stringify([{caseId:'case1',casePath:oldPath,revision:1,exportedAt:'2026-01-01T00:00:00Z'}]));
      index.saveExportJob('event1',{result:{casePath:oldPath}});
      index.relocateExportPaths(new Map([[oldPath,newPath]]),join(root,'new'));
      assert.equal(index.getReview('event1')?.exports[0].casePath,newPath);
      assert.equal(index.hasKnownExportPath(newPath),true);
      assert.equal(index.hasKnownExportPath(oldPath),false);
      assert.equal((index.listExportJobs()[0].result as {casePath:string}).casePath,newPath);
      assert.equal(index.getPreference('outputDirectory'),join(root,'new'));
    } finally { db.close(); }
  } finally { index.close(); await rm(root,{recursive:true,force:true}); }
});

void test('historical exports can move into the current destination even when some records are missing, with byte progress', async () => {
  const {exportSourceDirectories} = await import('../lib/storage/export-settings.ts');
  const root = await realpath(await mkdtemp(join(tmpdir(),'export-recover-')));
  try {
    const old=join(root,'old'), target=join(root,'new'), source=join(old,'present');
    await mkdir(source,{recursive:true}); await mkdir(target);
    await writeFile(join(source,'file'),'evidence');
    let stored=source;
    const index={statisticsStorageSources:()=>[{exports:[{path:stored},{path:join(old,'missing')}]}],relocateExportPaths:(paths:Map<string,string>)=>{stored=paths.get(stored)!;}} as unknown as MediaIndex;
    assert.deepEqual(await exportSourceDirectories(index),[{directory:old,available:1,missing:1}]);
    const progress:{phase:string;completedBytes:number;totalBytes:number}[]=[];
    const moved=await migrateExports(index,old,target,value=>progress.push({...value}));
    assert.equal(moved.length,1);assert.equal(stored,join(target,'present'));
    assert.ok(progress.some(item=>item.phase==='复制文件'&&item.completedBytes>0));
    assert.ok(progress.some(item=>item.phase==='校验副本'));
    assert.equal(progress.at(-1)?.completedBytes,progress.at(-1)?.totalBytes);
    await assert.rejects(migrateExports(index,old,target),/没有可迁移/);
  } finally {await rm(root,{recursive:true,force:true});}
});
