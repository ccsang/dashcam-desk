import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextPendingEvent,workflowStatus,type WorkflowEvent} from '../lib/review/workflow.ts';
import type {ReviewRecord} from '../lib/review/document.ts';
const event=(id:string,status='unreviewed',extra:Partial<WorkflowEvent>={}):WorkflowEvent=>({id,sourceKey:'current',match:{},review:{status,draft:{sourceKey:'current'}} as ReviewRecord,...extra});
void test('next skips completed, ignored and unmatched tasks, then wraps once',()=>{
 const events=[event('a'),event('b','confirmed'),event('c','exported'),event('d','unreviewed',{ignored:true}),event('e','unreviewed',{match:null}),event('f')];
 assert.equal(nextPendingEvent(events,'a')?.id,'f');assert.equal(nextPendingEvent(events,'f')?.id,'a');
 assert.equal(nextPendingEvent([event('a'),event('b','confirmed')],'a'),undefined);
});
void test('source changes require review; explicit ignore and restore take precedence',()=>{
 assert.equal(workflowStatus(event('a','confirmed',{sourceKey:'changed'})),'unreviewed');
 assert.equal(workflowStatus(event('a','confirmed',{ignored:true})),'skipped');
 assert.equal(workflowStatus(event('a','skipped',{ignored:false})),'unreviewed');
 assert.equal(workflowStatus(event('a','exported')),'exported');
});
