import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matchingFrameOcr,targetFrameOcr} from '../lib/export/frame-recognition.ts';
void test('exported frame only inherits OCR for the same source fingerprint and exact time',()=>{
 const candidate={text:'粤B12345',confidence:0.9,sourceVideoId:'video',sourceFingerprint:'hash',frameOffsetSeconds:2};
 assert.equal(matchingFrameOcr({plates:[candidate]},'video','hash',2).length,1);
 for(const [id,hash,offset] of [['other','hash',2],['video','changed',2],['video','hash',2.1]] as const)assert.deepEqual(matchingFrameOcr({plates:[candidate]},id,hash,offset),[]);
 assert.deepEqual(matchingFrameOcr({plates:[{...candidate,confidence:NaN}]},'video','hash',2),[]);
 assert.deepEqual(matchingFrameOcr(null,'video','hash',2),[]);
});

void test('export target metadata does not adopt a nearby vehicle or fabricate a missing reading',()=>{
 const candidates=[{text:'粤B·AM1550',confidence:.99,source:'matching-analysis-frame' as const},{text:'粤A·P80401',confidence:.97,source:'matching-analysis-frame' as const}];
 assert.equal(targetFrameOcr(candidates,'粤AP80401')?.text,'粤A·P80401');
 assert.equal(targetFrameOcr(candidates.slice(0,1),'粤AP80401'),null);
 assert.equal(targetFrameOcr(candidates,undefined),null);
 assert.equal(candidates[0].text,'粤B·AM1550');
});
