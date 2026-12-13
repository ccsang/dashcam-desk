import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {beginUsageVisit,endUsageVisit,measuredOperation} from '../lib/telemetry/client.ts';
void test('late responses remain attached to their original visit; measurement projection failure cannot break the user action',async()=>{
 const fetch=globalThis.fetch,storage=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 const rows:Array<Record<string,unknown>>=[];
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=> 'test-session',setItem:()=>{}}});
 globalThis.fetch=async(_url,options)=>{assert.equal(typeof options?.body,'string');rows.push(...JSON.parse(options!.body as string).events);return new Response('{}');};
 try{
  const first=beginUsageVisit('case');let release!:(n:number)=>void;
  const pending=measuredOperation('case','ocr',()=>new Promise<number>(r=>{release=r;}));
  endUsageVisit('case',first);const second=beginUsageVisit('case');release(42);assert.equal(await pending,42);
  await wait(90);
  const done=rows.find(r=>r.name==='operation_complete')!;assert.equal(done.visitId,first);assert.notEqual(done.visitId,second);
  assert.equal(await measuredOperation('case','save',async()=>7,{},()=>{throw Error('optional projection');}),7);
  await assert.rejects(measuredOperation('case','ai',async()=>{throw new DOMException('cancelled','AbortError');}));
  await wait(90);
  assert.equal(rows.filter(r=>r.name==='operation_cancelled').length,1);assert.equal(rows.filter(r=>r.name==='operation_failed').length,0);
  endUsageVisit('case',second);
 }finally{globalThis.fetch=fetch;if(storage)Object.defineProperty(globalThis,'sessionStorage',storage);else Reflect.deleteProperty(globalThis,'sessionStorage');}
});
