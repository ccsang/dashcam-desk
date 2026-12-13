import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {createRecoveryIndex} from '../lib/storage/recover-index.ts';
void test('corrupt database and WAL preserved byte-for-byte; new independent index works; existing destination refused',async()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'index-recovery-')));
 try {
  const db=join(root,'broken.sqlite');writeFileSync(db,'not a SQLite database');writeFileSync(db+'-wal','preserve log');
  const target=join(root,'recovered');const index=await createRecoveryIndex(db,target);
  try {assert.ok(index.beginScan(root));assert.deepEqual(index.listMediaByRoot(root),[]);}finally{index.close();}
  assert.equal(readFileSync(db,'utf8'),'not a SQLite database');
  assert.deepEqual(readFileSync(join(target,'preserved-broken.sqlite')),readFileSync(db));
  assert.deepEqual(readFileSync(join(target,'preserved-broken.sqlite-wal')),readFileSync(db+'-wal'));
  await assert.rejects(createRecoveryIndex(db,target),/EEXIST/);
  assert.equal(readFileSync(db+'-wal','utf8'),'preserve log');
 }finally{rmSync(root,{recursive:true,force:true});}
});
