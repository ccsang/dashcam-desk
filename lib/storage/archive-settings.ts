import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { MediaIndex } from './media-index.ts';
import { copyTree, treeSize, verifyTree, type TransferProgress, type TransferReporter } from './export-settings.ts';
import { archiveLocation, archiveLocationKey, archiveLocations, archiveSummary, caseArchiveStorageRoot, deleteCaseArchive } from '../history/archive.ts';

/** Preserve existing archive roots per version, even when the default changes without moving files. */
export async function archiveSourceDirectories(index:MediaIndex) {
  const groups=new Map<string,{directory:string;available:number;missing:number}>();
  for(const item of index.archiveExportIds()) {
    const path=archiveLocation(index,item.caseId,item.exportId);
    const directory=resolve(path,'..','..');
    const group=groups.get(directory)??{directory,available:0,missing:0};
    try { const info=await lstat(path); if(info.isDirectory()&&!info.isSymbolicLink()) group.available++; else group.missing++; }
    catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; group.missing++; }
    groups.set(directory,group);
  }
  return [...groups.values()].sort((a,b)=>b.available-a.available);
}
export async function changeArchiveSettings(index: MediaIndex, directory: string, migrate: boolean, retentionDays?: number | null, sourceRoot?:string, report?:TransferReporter) {
  const oldRoot = caseArchiveStorageRoot(index);
  const target = await realpath(directory);
  const sourceRootPath = resolve(sourceRoot ?? oldRoot);
  const locations = archiveLocations(index);
  if (oldRoot === target && (!migrate || sourceRootPath === target)) {
    if(migrate) throw Error('原位置与目标位置相同。');
    index.saveArchiveStorageSettings(target, locations, retentionDays);
    return {migrated:0, retained:0};
  }
  if (migrate && (target === sourceRootPath || target.startsWith(sourceRootPath + sep) || sourceRootPath.startsWith(target + sep)))
    throw Error('新旧归档目录不能互相包含。');
  if (index.getPreference('archiveDirectory')) {
    try {
      if (await realpath(oldRoot) !== oldRoot || !(await lstat(oldRoot)).isDirectory()) throw Error();
    } catch {
      throw Error('原归档目录不可用，请先连接原存储设备，确保历史归档的位置能够保留。');
    }
  }
  const candidates: {caseId:string; exportId:string; source:string; destination:string}[] = [];
  for (const item of index.archiveExportIds()) {
    const source = archiveLocation(index, item.caseId, item.exportId);
    let info;
    try { info = await lstat(source); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(source) !== source) throw Error(`归档目录不可用：${source}`);
    const root = resolve(source, '..', '..');
    locations[archiveLocationKey(item.caseId,item.exportId)] = root;
    if (migrate && root === sourceRootPath) candidates.push({...item,source,destination:join(target,item.caseId,item.exportId)});
  }
  if (!migrate) {
    index.saveArchiveStorageSettings(target,locations,retentionDays);
    return {migrated:0,retained:0};
  }
  if (!candidates.length) throw Error('原位置没有可迁移的已登记归档。');
  const progress:TransferProgress={phase:'检查文件',completedBytes:0,totalBytes:0,completedFolders:0,totalFolders:candidates.length};
  const emit=()=>report?.({...progress});
  emit();
  for(const item of candidates) progress.totalBytes+=await treeSize(item.source)*5;
  const advance=(bytes:number)=>{progress.completedBytes+=bytes;emit();};
  const staging = join(target, `.archive-migration-${randomUUID()}`);
  const published: typeof candidates = [];
  try {
    await mkdir(staging);
    for (const item of candidates) {
      const copy = join(staging,item.caseId,item.exportId);
      await mkdir(resolve(copy,'..'),{recursive:true});
      progress.phase='复制文件';emit();
      await copyTree(item.source,copy,advance);
      progress.phase='校验副本';emit();
      await verifyTree(item.source,copy,advance);
      progress.completedFolders++;emit();
    }
    progress.phase='更新记录';emit();
    for (const item of candidates) {
      const parent = resolve(item.destination,'..');
      await mkdir(parent,{recursive:true});
      if (await realpath(parent) !== parent) throw Error('目标归档目录包含链接。');
      try { await lstat(item.destination); throw Error(`目标归档已存在：${item.destination}`); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await rename(join(staging,item.caseId,item.exportId),item.destination);
      published.push(item);
      locations[archiveLocationKey(item.caseId,item.exportId)] = target;
    }
    index.saveArchiveStorageSettings(target,locations,retentionDays);
  } catch (error) {
    for (const item of published) await rm(item.destination,{recursive:true,force:true}).catch(()=>{});
    throw error;
  } finally { await rm(staging,{recursive:true,force:true}).catch(()=>{}); }
  let retained = 0;
  progress.phase='清理原文件';progress.completedFolders=0;emit();
  for (const item of candidates) {
    try {
      if (await realpath(item.source) !== item.source) throw Error('changed');
      await verifyTree(item.source,item.destination,advance);
      await rm(item.source,{recursive:true});
    } catch { retained++; }
    progress.completedFolders++;emit();
  }
  return {migrated:candidates.length,retained};
}

/** Expiration uses the archive's own creation time and the existing safe deletion workflow. */
export async function cleanupExpiredArchives(index: MediaIndex, now = Date.now()): Promise<void> {
  const days = Number(index.getPreference('archiveRetentionDays') ?? '0');
  if (!Number.isSafeInteger(days) || days <= 0) return;
  const cutoff = now - days * 86400000;
  for (const item of index.archiveExportIds()) {
    try {
      const archive = await archiveSummary(index,item.caseId,item.exportId);
      const archivedAt = Date.parse(archive.archivedAt ?? '');
      if (archive.exists && Number.isFinite(archivedAt) && archivedAt <= cutoff)
        await deleteCaseArchive(index,item.caseId,item.exportId,true);
    } catch { /* Offline, busy, or damaged archives are left untouched. */ }
  }
}
