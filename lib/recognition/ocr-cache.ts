import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';

export interface OcrCacheStats {
  requested:number;
  unique:number;
  hits:number;
  misses:number;
  queueMs:number;
  recognitionMs:number;
  engine?:string;
  batchSize?:number;
  batches?:number;
  /** Batches that threw; returned per-image errors are represented on the results. */
  failedBatches?:number;
}
export interface OcrCacheOptions {batchSize?:number}

type OcrFailureKind='timeout'|'spawn'|'output'|'execution';
interface OcrFailure {kind:OcrFailureKind;code?:string|number;signal?:string}

export class OcrBatchError extends Error {
  readonly engine:string;
  readonly batchSize:number;
  readonly failedBatches:number;
  readonly failures:readonly OcrFailure[];
  constructor(engine:string,batchSize:number,failures:readonly OcrFailure[]) {
    super(`${engine} recognition failed: all ${failures.length} batch(es) failed`);
    this.name='OcrBatchError';this.engine=engine;this.batchSize=batchSize;
    this.failedBatches=failures.length;this.failures=failures;
  }
}

function classifyFailure(error:unknown):OcrFailure {
  const value=error as {code?:unknown;signal?:unknown;name?:unknown};
  const code=typeof value?.code==='string'||Number.isInteger(value?.code)?value.code as string|number:undefined;
  const signal=typeof value?.signal==='string'?value.signal:undefined;
  if(code==='ETIMEDOUT'||signal==='SIGTERM')return {kind:'timeout',...(code?{code}:{}),...(signal?{signal}:{})};
  if(code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'||value?.name==='SyntaxError'||code==='ERR_INVALID_ARG_VALUE')return {kind:'output',code};
  if(code==='ENOENT'||code==='EACCES'||code==='EPERM')return {kind:'spawn',code};
  return {kind:'execution',...(code?{code}:{}),...(signal?{signal}:{})};
}

function failureText(engine:string,batch:number,size:number,failure:OcrFailure):string {
  return `ocr_batch_failed: engine=${engine} batch=${batch} size=${size} kind=${failure.kind}${failure.code?` code=${failure.code}`:''}${failure.signal?` signal=${failure.signal}`:''}`;
}

function failureResult<T extends {path:string;error?:string}>(error:string):Omit<T,'path'> {
  return {observations:[],error} as unknown as Omit<T,'path'>;
}

function isHyperLpr(engine:string):boolean{return /^hyperlpr3(?::|$)/u.test(engine);}

function resolveBatchSize(missing:number,engine:string,options:OcrCacheOptions):number {
  if(options.batchSize!==undefined&&!Number.isInteger(options.batchSize))throw Error('ocr_batch_size_invalid: expected a positive integer');
  if(options.batchSize!==undefined&&options.batchSize<1)throw Error('ocr_batch_size_invalid: expected a positive integer');
  return Math.max(1,Math.min(missing,options.batchSize??(isHyperLpr(engine)?4:missing)));
}

/** Small, content-addressed OCR results only; never retains images or credentials. */
async function readOrRecognize<T extends {path:string;error?:string}>(
  paths: string[], engine: string, directory: string,
  recognize: (paths:string[])=>Promise<T[]>,
  stats:OcrCacheStats,
  options:OcrCacheOptions={}
): Promise<T[]> {
  await mkdir(directory,{recursive:true,mode:0o700});
  const keys=await Promise.all(paths.map(async path=>createHash('sha256').update(engine).update(await readFile(path)).digest('hex')));
  stats.unique=new Set(keys).size;
  const values=new Map<string,Omit<T,'path'>>();
  const missing=new Map<string,string>();
  await Promise.all(keys.map(async(key,i)=>{
    try {const data=JSON.parse(await readFile(join(directory,`${key}.json`),'utf8')) as Omit<T,'path'>;
      if(!data || !Array.isArray((data as {observations?:unknown}).observations)||data.error)throw Error('invalid');
      values.set(key,data);
    }catch{missing.set(key,paths[i]);}
  }));
  stats.hits=values.size;stats.misses=missing.size;
  const transient=new Map<string,Omit<T,'path'>>();
  if(missing.size){
    const started=performance.now();
    const batchSize=resolveBatchSize(missing.size,engine,options);
    const entries=[...missing.entries()];
    const failures:OcrFailure[]=[];
    let completedBatches=0;
    stats.batchSize=batchSize;stats.batches=Math.ceil(entries.length/batchSize);
    const persist=async(key:string,result:T)=>{
      const {path:_path,...data}=result;
      transient.set(key,data);
      if(result.error) {
        if(!Array.isArray((data as {observations?:unknown}).observations))transient.set(key,failureResult<T>(result.error));
        return; // An unavailable engine is retryable, not a negative recognition.
      }
      if(!Array.isArray((data as {observations?:unknown}).observations)) {
        const invalid=failureResult<T>('ocr_result_invalid: observations must be an array');
        transient.set(key,invalid);return;
      }
      values.set(key,data);
      const temporary=join(directory,`${key}.${randomUUID()}.tmp`);
      try {await writeFile(temporary,JSON.stringify(data),{mode:0o600});await rename(temporary,join(directory,`${key}.json`));}
      finally {await rm(temporary,{force:true});}
    };
    for(let offset=0;offset<entries.length;offset+=batchSize){
      const batch=entries.slice(offset,offset+batchSize),batchNumber=offset/batchSize+1;
      const pathsByValue=new Map(batch.map(([key,path])=>[path,key]));
      try {
        const results=await recognize(batch.map(([,path])=>path));
        if(!Array.isArray(results)||results.some(result=>!result||typeof result.path!=='string'))throw new SyntaxError('ocr_result_invalid: expected image result array');
        const seen=new Set<string>();
        for(const result of results){
          const key=pathsByValue.get(result.path);
          if(!key||seen.has(key))continue;
          seen.add(key);await persist(key,result);
        }
        for(const [key] of batch)if(!seen.has(key))transient.set(key,failureResult<T>(`ocr_result_missing: batch=${batchNumber} size=${batch.length}`));
        completedBatches++;
      }catch(error){
        const failure=classifyFailure(error);failures.push(failure);
        const message=failureText(engine,batchNumber,batch.length,failure);
        for(const [key] of batch)transient.set(key,failureResult<T>(message));
      }
    }
    stats.failedBatches=failures.length;
    stats.recognitionMs=Math.round(performance.now()-started);
    if(failures.length&&!completedBatches&&!values.size)throw new OcrBatchError(engine,batchSize,failures);
    // Bound disk usage. Results are cheap JSON, not decoded media.
    const names=(await readdir(directory)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));
    if(names.length>3000){
      const entries=await Promise.all(names.map(async name=>({name,time:(await stat(join(directory,name))).mtimeMs})));
      await Promise.all(entries.sort((a,b)=>a.time-b.time).slice(0,names.length-2500).map(entry=>rm(join(directory,entry.name),{force:true})));
    }
  }
  return paths.flatMap((path,i)=>{const key=keys[i],value=values.get(key)??transient.get(key);return value?[{...value,path} as T]:[];});
}

const running=new Map<string,Promise<unknown>>();
export async function cachedOcr<T extends {path:string;error?:string}>(paths:string[],engine:string,directory:string,recognize:(paths:string[])=>Promise<T[]>,onStats?:(stats:OcrCacheStats)=>void,options:OcrCacheOptions={}):Promise<T[]> {
  const key=`${directory}:${engine}`;
  const previous=running.get(key);
  const started=performance.now();const stats:OcrCacheStats={requested:paths.length,unique:0,hits:0,misses:0,queueMs:0,recognitionMs:0,engine};
  const task=(async()=>{await previous?.catch(()=>{});stats.queueMs=Math.round(performance.now()-started);
    try{return await readOrRecognize(paths,engine,directory,recognize,stats,options);}finally{try{onStats?.(stats);}catch{/* Instrumentation cannot change OCR behavior. */}}})();
  running.set(key,task);
  void task.finally(()=>{if(running.get(key)===task)running.delete(key);}).catch(()=>{});
  return task;
}
