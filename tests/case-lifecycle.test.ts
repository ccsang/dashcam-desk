import test from 'node:test';
import assert from 'node:assert/strict';
import { caseStates } from '../lib/history/lifecycle.ts';
import { contentFingerprint, resolveCaseState } from '../lib/history/lifecycle-server.ts';
import type { ReviewDraft, ReviewExport } from '../lib/review/document.ts';
const draft: ReviewDraft = {sourceKey:'source',videoId:'video',videoStartTime:'2026-09-20T00:00:00Z',videoDurationSeconds:60,originalPhotoTime:null,timeOffsetSeconds:0,eventTime:'2026-09-20T00:00:10Z',fields:{plate:'粤B12345',road:'测试路',direction:'东',nearbyIntersection:'入口',violationType:'压线',violationCode:''},dirty:{},analysis:null,status:'unreviewed'};
const exported: ReviewExport={caseId:'export1',casePath:'/test',revision:1,exportedAt:'2026-09-20T00:01:00Z',contentFingerprint:contentFingerprint(draft)};
const base={ignored:false,draft,exports:[] as ReviewExport[],submitted:false,boundExport:null,result:null};
void test('mutually exclusive lifecycle states including separate offline feedback',()=>{
 const inputs=[base,{...base,draft:{...draft,status:'confirmed' as const}},{...base,exports:[exported]},{...base,exports:[exported],submitted:true},{...base,exports:[exported],submitted:true,result:'approved'},{...base,exports:[exported],submitted:true,result:'rejected'},{...base,offlineReferral:{reportedAt:null}},{...base,offlineReferral:{reportedAt:'2026-10-13T00:00:00Z'}},{...base,ignored:true}];
 assert.deepEqual(inputs.map(resolveCaseState),caseStates);
});
void test('content changes invalidate current export; UI flags and key order do not',()=>{
 assert.equal(contentFingerprint({...draft,analysis:{debug:true},dirty:{plate:true},status:'confirmed'}),contentFingerprint(draft));
 const changed={...draft,fields:{...draft.fields,plate:'粤B99999'}};
 assert.equal(resolveCaseState({...base,draft:changed,exports:[exported],submitted:true,result:'approved'}),'unreviewed');
 assert.equal(resolveCaseState({...base,exports:[exported],submitted:true,boundExport:'other',result:'approved'}),'awaiting_submission');
});
