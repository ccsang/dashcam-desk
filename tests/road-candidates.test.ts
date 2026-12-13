import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roadCandidates} from '../lib/recognition/road-candidates.ts';
void test('direction sign road names remain separate candidates with raw source and time',()=>{
 const candidates=roadCandidates([{path:'frame',observations:[{text:'南坪快速 北环大道',confidence:.95},{text:'北环大道',confidence:.9},{text:'测试道路',confidence:NaN}]}],new Map([['frame',-10]]));
 assert.deepEqual(candidates.map(item=>item.road),['南坪快速','北环大道']);
 assert.ok(candidates.every(item=>item.rawText==='南坪快速 北环大道'&&item.relativeSeconds===-10&&item.confidence===.95));
});
