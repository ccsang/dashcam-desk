import {readFileSync} from 'node:fs';
import {conflictingPlateReadings} from '../lib/recognition/plate-conflicts.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plateCandidates,plateRegions} from '../lib/recognition/event-analyzer.ts';
void test('dedicated plate candidates preserve engine/source geometry and reject watermark or weak output',()=>{
 const values=plateCandidates([{path:'source',engine:'hyperlpr3',observations:[
  {text:'粤BCD4935',confidence:.95,box:{x:.2,y:.3,width:.03,height:.02}},
  {text:'PLATEP18',confidence:.99,box:{x:.4,y:.01,width:.1,height:.03}},
  {text:'京BA5512',confidence:.57,box:{x:.5,y:.4,width:.1,height:.03}},
 ]}],new Map([['source',53]]),new Map());
 assert.equal(values.length,1);assert.equal(values[0].engine,'hyperlpr3');
 assert.equal(values[0].frameOffsetSeconds,53);assert.equal(values[0].inferredPrefix,false);
 assert.ok(Math.abs(values[0].bbox.y-.68)<1e-9);
});

void test('plate normalization resolves serial O and 0 aliases without truncating a long reading or changing raw text',()=>{
 const observations=['粤Ｂ１２３４５','粤BO1234','粤B01234','粤B1234567'].map(text=>({text,confidence:.95,box:{x:.2,y:.3,width:.1,height:.03}}));
 const candidates=plateCandidates([{path:'source',observations}],new Map([['source',2]]),new Map());
 assert.deepEqual(candidates.map(c=>c.text),['粤B·12345','粤B·01234']);
 assert.deepEqual(candidates.map(c=>c.rawText),['粤Ｂ１２３４５','粤BO1234']);
});

void test('both OCR engines normalize only mainland plate serials and preserve issuing-authority O',()=>{
 for(const engine of [undefined,'hyperlpr3'] as const){
  const readings=[
   ['粤BDO1234','粤B·D01234'],
   ['粤B1234OD','粤B·12340D'],
   ['京OA1234','京O·A1234'],
   ['粤OO1234','粤O·01234'],
  ];
  for(const [text,expected] of readings){
   const [candidate]=plateCandidates([{path:'source',engine,observations:[{text,confidence:.95,box:{x:.2,y:.3,width:.1,height:.03}}]}],new Map([['source',2]]),new Map());
   assert.equal(candidate.text,expected);assert.equal(candidate.rawText,text);
   assert.equal(candidate.inferredPrefix,false);
  }
 }
});

void test('inferred local plates only apply when explicit defaultRegionPrefix is configured and never hardcode 粤B',()=>{
 const text='Ｂ·Ｏ１２３４';
 const withoutPrefix=plateCandidates([{path:'source',observations:[{text,confidence:.95,box:{x:.2,y:.3,width:.1,height:.03}}]}],new Map([['source',2]]),new Map());
 assert.equal(withoutPrefix.length,0);
 const [candidate]=plateCandidates([{path:'source',observations:[{text,confidence:.95,box:{x:.2,y:.3,width:.1,height:.03}}]}],new Map([['source',2]]),new Map(),'粤B');
 assert.equal(candidate.text,'粤B·01234');assert.equal(candidate.rawText,text);
 assert.equal(candidate.inferredPrefix,true);assert.equal(candidate.confidence,.95*.65);
});

void test('weak plate localizations survive geometry mapping but cannot enter accepted plate suggestions',()=>{
 const raw=[{path:'source',engine:'hyperlpr3' as const,observations:[],regions:[
  {text:'粤B12',confidence:.7,box:{x:.2,y:.3,width:.03,height:.02}},
  {text:'',confidence:.2,box:{x:.2,y:.3,width:.03,height:.02}},
  {text:'粤B12345',confidence:.99,box:{x:NaN,y:.3,width:.03,height:.02}},
 ]}];
 assert.deepEqual(plateCandidates(raw,new Map([['source',3]]),new Map()),[]);
 const localized=plateRegions(raw,new Map([['source',3]]),new Map());
 assert.equal(localized.length,1);assert.equal(localized[0].text,'粤B12');
 assert.equal(localized[0].frameOffsetSeconds,3);assert.ok(Math.abs(localized[0].bbox.y-.68)<1e-9);
});

void test('plate dedup preserves different frames and vehicles while merging overlapping tile detections',()=>{
 const observation={text:'粤BCD4935',confidence:.95,box:{x:.2,y:.3,width:.03,height:.02}};
 const result=plateCandidates([
  {path:'one',engine:'hyperlpr3',observations:[observation,{...observation,confidence:.9},{...observation,box:{...observation.box,x:.6}}]},
  {path:'two',engine:'hyperlpr3',observations:[observation]},
 ],new Map([['one',1],['two',2]]),new Map());
 assert.equal(result.length,3);
 assert.equal(result.filter(item=>item.frameOffsetSeconds===1).length,2);
 assert.equal(result.filter(item=>item.frameOffsetSeconds===2).length,1);
});

void test('real full-region OCR prioritizes complete readings but keeps conflicting tile readings for review',()=>{
 const fixtures=JSON.parse(readFileSync(new URL('./fixtures/plate-refinement-real.json',import.meta.url),'utf8')) as Parameters<typeof plateCandidates>[0];
 const expected=['京A·BT1001','京A·CD2001','沪A·D30003'];
 const errors=['京A·8T1001','京A·CD200','沪A·D3000'];
 fixtures.forEach((fixture,index)=>{
  const candidates=plateCandidates([fixture],new Map([[fixture.path,30]]),new Map());
  assert.equal(candidates[0].text,expected[index]);
  assert.equal(candidates[0].recognitionPass,'full-region');
  assert.ok(candidates.some(c=>c.text===errors[index]));
  assert.ok(conflictingPlateReadings(candidates[0],candidates).includes(errors[index]));
 });
});

void test('more than fifty observations cannot hide a lower-ranked conflicting plate reading',()=>{
 const box={x:.2,y:.3,width:.03,height:.02};
 const frames=Array.from({length:10},(_,i)=>({path:`frame-${i}`,engine:'hyperlpr3' as const,observations:[
  ...Array.from({length:5},(_,j)=>({text:i===0&&j===0?'京ABT1001':`京A${String(i*5+j).padStart(5,'0')}`,confidence:.99,box:{...box,x:box.x+j*.15}})),
  ...(i===0?[{text:'京A8T1001',confidence:.81,box}]:[]),
 ]}));
 const result=plateCandidates(frames,new Map(Array.from({length:10},(_,i)=>[`frame-${i}`,i])),new Map());
 assert.equal(result.length,51);
 const first=result.find(c=>c.frameOffsetSeconds===0&&c.text==='京A·BT1001')!;
 assert.ok(conflictingPlateReadings(first,result).includes('京A·8T1001'));
});
