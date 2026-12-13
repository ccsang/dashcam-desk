import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {activeRuleCode,parseViolationRules,loadViolationRules} from '../lib/recognition/violation-rules.ts';
void test('candidate codes require source and apply only within effective dates',()=>{
  const rule={id:'test',displayName:'测试规则',code:'TEST',source:'https://example.test/source',effectiveFrom:'2026-01-01',effectiveTo:'2027-01-01'};
  assert.equal(activeRuleCode(rule,'2026-09-05'),'TEST');
  assert.equal(activeRuleCode(rule,'2025-09-05'),'');
  assert.equal(activeRuleCode(rule,'2027-01-01'),'');
  assert.equal(activeRuleCode({...rule,source:null},'2026-09-05'),'');
  assert.equal(activeRuleCode({...rule,effectiveFrom:'invalid'},'2026-09-05'),'');
  assert.throws(()=>parseViolationRules({schemaVersion:1,jurisdiction:'深圳',rules:[rule,rule]}),/重复/);
});
void test('runtime loads the actual local rules and does not invent unverified codes',async()=>{
  const rules=await loadViolationRules();
  assert.equal(rules.revision,createHash('sha256').update(await readFile('config/violation-rules.json')).digest('hex'));
  assert.ok(rules.rules.some(rule=>rule.id==='solid-line'));
  assert.equal(activeRuleCode(rules.rules.find(rule=>rule.id==='solid-line'),'2026-09-05'),'');
});

void test('date-only rule validity begins at Shenzhen midnight, rejects impossible dates and respects exclusive expiry',()=>{
 const rule={id:'test',displayName:'测试',code:'TEST',source:'https://example.test/source',effectiveFrom:'2026-05-01',effectiveTo:'2026-06-01'};
 assert.equal(activeRuleCode(rule,'2026-04-30T15:59:59Z'),'');
 assert.equal(activeRuleCode(rule,'2026-04-30T16:00:00Z'),'TEST');
 assert.equal(activeRuleCode(rule,'2026-05-31T16:00:00Z'),'');
 assert.equal(activeRuleCode({...rule,effectiveFrom:'2026-02-30'},'2026-05-02'),'');
 assert.equal(activeRuleCode({...rule,source:'https://'},'2026-05-02'),'');
 assert.throws(()=>parseViolationRules({schemaVersion:1,jurisdiction:'深圳',rules:[{...rule,effectiveTo:'2026-01-01'}]}),/日期/);
 assert.throws(()=>parseViolationRules({schemaVersion:1,jurisdiction:'深圳',rules:[{...rule,source:123}]}),/来源/);
});
