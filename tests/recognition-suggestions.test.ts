import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unambiguousPlateSuggestion,mergeRecognitionSuggestions} from '../lib/review/recognition-suggestions.ts';
const plate={text:'京A·TEST01',frameOffsetSeconds:30,bbox:{x:.2,y:.3,width:.1,height:.03}};
void test('conflicting OCR and different vehicles never auto-select the first plate',()=>{
 assert.equal(unambiguousPlateSuggestion([plate,{...plate,text:'京A·TE8T01'}]),'');
 assert.equal(unambiguousPlateSuggestion([plate,{...plate,text:'京A·TEST02',bbox:{...plate.bbox,x:.7}}]),'');
 assert.equal(unambiguousPlateSuggestion([{...plate,inferredPrefix:true}]),'');
 assert.equal(unambiguousPlateSuggestion([]),'');
 assert.equal(unambiguousPlateSuggestion([plate,{...plate,text:'京ATEST01',frameOffsetSeconds:31}]),plate.text);
});
void test('uncertain fresh recognition clears old automatic values but preserves human edits',()=>{
 const current={plate:'旧号码',road:'旧道路',district:'旧区'};
 assert.deepEqual(mergeRecognitionSuggestions<keyof typeof current>(current,{district:'新区'},{},['plate','road']),{plate:'',road:'',district:'新区'});
 assert.deepEqual(mergeRecognitionSuggestions<keyof typeof current>(current,{district:'新区'},{plate:true,road:true},['plate','road']),{plate:'旧号码',road:'旧道路',district:'新区'});
});

void test('uncertain direction clears an old automatic bearing without erasing a human correction',()=>{
 const current={direction:'向东北'};
 assert.deepEqual(mergeRecognitionSuggestions(current,{direction:''},{},['direction']),{direction:''});
 assert.deepEqual(mergeRecognitionSuggestions(current,{direction:''},{direction:true},['direction']),current);
});
