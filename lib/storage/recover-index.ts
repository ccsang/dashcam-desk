import {copyFile,mkdir,lstat,realpath,open,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {MediaIndex} from './media-index.ts';
/** Recover into a new directory; never rename, delete, or write the original database. */
export async function createRecoveryIndex(databasePath:string,recoveryDirectory:string) {
 const requested=resolve(databasePath),directory=resolve(recoveryDirectory);
 const info=await lstat(requested);
 if(!info.isFile()||info.isSymbolicLink())throw new Error('原数据库路径不是可信普通文件。');
 const original=await realpath(requested);
 if(directory===dirname(original))throw new Error('恢复必须使用新的独立目录。');
 await mkdir(directory,{recursive:false}); // Existing destinations are deliberately refused.
 const files:string[]=[];
 for(const suffix of ['', '-wal','-shm']) {
  const source=original+suffix;
  try {
   const before=await lstat(source);
   if(!before.isFile()||before.isSymbolicLink())throw new Error('数据库日志路径不是普通文件。');
   const name=`preserved-${basename(original)}${suffix}`;
   await copyFile(source,join(directory,name),constants.COPYFILE_EXCL);
   const after=await lstat(source);
   if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw new Error('数据库仍在变化，请停止本地服务后再恢复。');
   files.push(name);
  }catch(error){if(suffix&&(error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
 }
 const newPath=join(directory,'media-index.sqlite');
 const file=await open(newPath,'wx');await file.close();
 const index=new MediaIndex(newPath);
 await writeFile(join(directory,'recovery.json'),JSON.stringify({createdAt:new Date().toISOString(),originalDatabase:original,preservedFiles:files,recoveredDatabase:newPath,note:'仅从源素材重建基本索引；历史复核与导出记录未从损坏数据库恢复。'},null,2)+'\n',{flag:'wx'});
 return index;
}
