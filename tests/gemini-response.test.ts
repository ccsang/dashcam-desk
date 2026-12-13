import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseGeminiResponse} from '../lib/recognition/gemini-response.ts';
void test('AI parser excludes thought parts, joins final output and rejects incomplete or invalid suggestions',()=>{
 const body=JSON.stringify({phenomenonId:'none',confidence:0.3,explanation:'证据不足',evidence:null});
 const candidate={finishReason:'STOP',content:{parts:[{thought:true,text:'not final JSON'},{text:body.slice(0,30)},{text:body.slice(30)}]}};
 const parse=(value:unknown)=>parseGeminiResponse(value,['none'],0);
 assert.equal(parse({candidates:[candidate]}).explanation,'证据不足');
 for(const finishReason of ['MAX_TOKENS','SAFETY',undefined])assert.throws(()=>parse({candidates:[{...candidate,finishReason}]}),/未完整/);
 assert.throws(()=>parse({promptFeedback:{blockReason:'SAFETY'},candidates:[candidate]}),/未返回/);
 for(const value of [null,[],{phenomenonId:'invented',confidence:0.5,explanation:''},{phenomenonId:'none',confidence:2,explanation:''}])assert.throws(()=>parse({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(value)}]}}]}));
});
