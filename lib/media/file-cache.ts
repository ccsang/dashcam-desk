import { createHash, randomUUID } from 'node:crypto';
import { stat, mkdir, readFile, writeFile, rename, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const pending = new Map<string,Promise<unknown>>();
/** Invalidate on file identity/change and algorithm revision; failures are never cached. */
export async function cachedFileJson<T>(path:string, revision:string, compute:()=>Promise<T>):Promise<T> {
  const info=await stat(path);
  const key=createHash('sha256').update(JSON.stringify([path,info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs,revision])).digest('hex');
  const existing=pending.get(key);if(existing)return existing as Promise<T>;
  const task=(async()=>{
    const directory=resolve(process.env.LOCAL_MEDIA_CACHE_DIR || '.data/cache/media');
    const target=join(directory,`${key}.json`);
    try {return JSON.parse(await readFile(target,'utf8')) as T;}catch{/* Cache misses never block decoding. */}
    const result=await compute();
    try {
      await mkdir(directory,{recursive:true,mode:0o700});
      const temp=join(directory,`${key}.${randomUUID()}.tmp`);
      try{await writeFile(temp,JSON.stringify(result),{mode:0o600});await rename(temp,target);}finally{await rm(temp,{force:true});}
      const names=(await readdir(directory)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));
      if(names.length>256){const entries=await Promise.all(names.map(async name=>({name,time:(await stat(join(directory,name))).mtimeMs})));
        await Promise.all(entries.sort((a,b)=>a.time-b.time).slice(0,names.length-192).map(entry=>rm(join(directory,entry.name),{force:true})));}
    }catch{/* Read-only/full disks can still play source media. */}
    return result;
  })();
  if(pending.size>=32)pending.delete(pending.keys().next().value!);
  pending.set(key,task);void task.catch(()=>pending.delete(key));return task;
}
