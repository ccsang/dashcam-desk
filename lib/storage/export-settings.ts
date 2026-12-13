import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { MediaIndex } from './media-index.ts';

export type TransferProgress = {phase:string; completedBytes:number; totalBytes:number; completedFolders:number; totalFolders:number};
export type TransferReporter = (progress: TransferProgress) => void;
async function digest(path: string, advance?: (bytes:number)=>void): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) { hash.update(chunk as Buffer); advance?.((chunk as Buffer).length); }
  return hash.digest('hex');
}
export async function verifyTree(source: string, destination: string, advance?: (bytes:number)=>void): Promise<void> {
  const info = await lstat(source);
  if (info.isSymbolicLink()) throw Error('材料包含符号链接，无法安全迁移。');
  const copy = await lstat(destination);
  if (info.isDirectory() && copy.isDirectory()) {
    const entries = await readdir(source);
    const copied = await readdir(destination);
    if (entries.length !== copied.length) throw Error('迁移校验失败，原材料已保留。');
    for (const entry of entries) await verifyTree(join(source, entry), join(destination, entry), advance);
  } else if (info.isFile() && copy.isFile() && info.size === copy.size && await digest(source, advance) === await digest(destination, advance)) {
    return;
  } else throw Error('迁移校验失败，原材料已保留。');
}
export async function treeSize(source:string):Promise<number> {
  const info=await lstat(source);
  if(info.isSymbolicLink()) throw Error('材料包含符号链接，无法安全迁移。');
  if(info.isFile()) return info.size;
  if(!info.isDirectory()) throw Error('材料包含无法迁移的特殊文件。');
  let size=0;
  for(const name of await readdir(source)) size+=await treeSize(join(source,name));
  return size;
}
export async function copyTree(source:string,destination:string,advance:(bytes:number)=>void):Promise<void> {
  const info=await lstat(source);
  if(info.isSymbolicLink()) throw Error('材料包含符号链接，无法安全迁移。');
  if(info.isDirectory()) {
    await mkdir(destination,{mode:info.mode});
    for(const name of await readdir(source)) await copyTree(join(source,name),join(destination,name),advance);
  } else if(info.isFile()) {
    await pipeline(createReadStream(source),new Transform({transform(chunk,_encoding,callback){advance(chunk.length);callback(null,chunk);}}),createWriteStream(destination,{flags:'wx',mode:info.mode}));
  } else throw Error('材料包含无法迁移的特殊文件。');
}

export async function exportSourceDirectories(index:MediaIndex) {
  const groups = new Map<string,{directory:string; available:number; missing:number}>();
  for(const path of new Set(index.statisticsStorageSources().flatMap(row=>row.exports.map(item=>item.path)))) {
    if(typeof path!=='string') continue;
    const directory=resolve(path,'..');
    const group=groups.get(directory)??{directory,available:0,missing:0};
    try { const info=await lstat(path); if(info.isDirectory()&&!info.isSymbolicLink()) group.available++; else group.missing++; }
    catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; group.missing++; }
    groups.set(directory,group);
  }
  return [...groups.values()].sort((a,b)=>b.available-a.available);
}
function directChild(root: string, path: string): boolean {
  const child = relative(root, path);
  return !!child && !child.startsWith('..' + sep) && child !== '..' && !child.includes(sep);
}

/** Copy and verify every recorded export before atomically changing the index. */
export async function migrateExports(index: MediaIndex, oldRoot: string, newRoot: string, report?:TransferReporter): Promise<{oldPath:string; newPath:string; originalRetained:boolean}[]> {
  oldRoot = resolve(oldRoot); newRoot = await realpath(newRoot);
  if (oldRoot === newRoot) return [];
  const recorded = [...new Set(index.statisticsStorageSources().flatMap(row => row.exports.map(item => item.path)).filter(path => typeof path === 'string' && directChild(oldRoot, path)))];
  const paths:string[]=[];
  for (const path of recorded) {
    try { await lstat(path); paths.push(path); }
    catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
  }
  if (!paths.length) throw Error('原位置没有可迁移的已登记导出材料。');
  if (paths.some(path => newRoot === path || newRoot.startsWith(path + sep)))
    throw Error('新位置不能位于待迁移的导出文件夹内。');
  const staged: { source: string; temporary: string; destination: string; published: boolean }[] = [];
  const progress:TransferProgress={phase:'检查文件',completedBytes:0,totalBytes:0,completedFolders:0,totalFolders:paths.length};
  const emit=()=>report?.({...progress});
  emit();
  for (const path of paths) progress.totalBytes += await treeSize(path)*5;
  const advance=(bytes:number)=>{progress.completedBytes+=bytes;emit();};
  try {
    for (const source of paths) {
      const canonical = await realpath(source);
      if (canonical !== source || !(await lstat(source)).isDirectory()) throw Error(`导出目录不可用：${source}`);
      const destination = join(newRoot, basename(source));
      try { await lstat(destination); throw Error(`目标目录已存在：${destination}`); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const temporary = join(newRoot, `.evidence-migration-${randomUUID()}`);
      staged.push({ source, temporary, destination, published: false });
      progress.phase='复制文件';emit();
      await copyTree(source, temporary, advance);
      progress.phase='校验副本';emit();
      await verifyTree(source, temporary, advance);
      progress.completedFolders++;emit();
    }
    progress.phase='更新记录';emit();
    for (const entry of staged) {
      try { await lstat(entry.destination); throw Error(`目标目录已存在：${entry.destination}`); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await rename(entry.temporary, entry.destination);
      entry.published = true;
    }
    index.relocateExportPaths(new Map(staged.map(entry => [entry.source, entry.destination])), newRoot);
  } catch (error) {
    for (const entry of staged) {
      await rm(entry.temporary, { recursive: true, force: true }).catch(() => {});
      if (entry.published) await rm(entry.destination, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
  // A failed cleanup leaves a harmless extra copy, while the index points to the verified copy.
  const result: {oldPath:string; newPath:string; originalRetained:boolean}[] = [];
  progress.phase='清理原文件';progress.completedFolders=0;emit();
  for (const entry of staged) {
    let originalRetained = true;
    try {
      if (await realpath(entry.source) === entry.source) {
        await verifyTree(entry.source, entry.destination, advance);
        await rm(entry.source, { recursive: true, force: true });
        originalRetained = false;
      }
    } catch { /* Keep the original if it changed or cannot be removed. */ }
    result.push({oldPath:entry.source,newPath:entry.destination,originalRetained});
    progress.completedFolders++;emit();
  }
  return result;
}

/** Remove expired, indexed export folders only. History and independently managed archives remain. */
export async function cleanupExpiredExports(index: MediaIndex, now = Date.now()): Promise<void> {
  const days = Number(index.getPreference('exportRetentionDays') ?? '0');
  if (!Number.isSafeInteger(days) || days <= 0) return;
  for (const item of index.expiredExportPaths(now - days * 86400000)) {
    try {
      const path = resolve(item.path);
      if (basename(path) !== item.exportId || await realpath(path) !== path || !(await lstat(path)).isDirectory()) continue;
      // Refuse links anywhere inside the tree, including links to original media.
      const inspect = async (dir: string): Promise<void> => {
        for (const name of await readdir(dir)) {
          const child = join(dir, name); const stat = await lstat(child);
          if (stat.isSymbolicLink()) throw Error('link');
          if (stat.isDirectory()) await inspect(child);
          else if (!stat.isFile()) throw Error('special file');
        }
      };
      await inspect(path);
      await rm(path, { recursive: true });
    } catch { /* Offline or unsafe directories are left untouched and retried later. */ }
  }
}
