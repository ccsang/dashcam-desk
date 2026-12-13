import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mapRoadCandidates} from '../lib/recognition/map-roads.ts';
void test('real nearby main/side roads remain ambiguous even when nearest road is only 1.2m away',()=>{
 const result=mapRoadCandidates([{name:'沙河西路',distance:'1.21749'},{name:'沙河西路辅路',distance:'13.9213'},{name:'大冲四路',distance:'124.224'}]);
 assert.equal(result.ambiguous,true);assert.equal(result.candidates.length,3);assert.equal(result.candidates[0].road,'沙河西路');
});
void test('map candidates discard invalid distances and merge duplicate names without hiding alternatives',()=>{
 const result=mapRoadCandidates([{name:'道路甲',distance:'10'},{name:'道路甲',distance:'2'},{name:'道路乙',distance:100},...['',null,-1,NaN,Infinity,501].map(distance=>({name:'无效',distance}))]);
 assert.deepEqual(result,{candidates:[{road:'道路甲',distanceMeters:2},{road:'道路乙',distanceMeters:100}],ambiguous:false,distant:false});
 assert.deepEqual(mapRoadCandidates(null),{candidates:[],ambiguous:false,distant:false});
});

void test('real event with closest road 110m away requires distance review despite a clear distance lead',()=>{
 const result=mapRoadCandidates([{name:'S33南光高速',distance:'110.675'},{name:'光明大道',distance:'168.511'},{name:'光明大道辅路',distance:'328.511'}]);
 assert.equal(result.ambiguous,false);assert.equal(result.distant,true);
 assert.equal(result.candidates[0].distanceMeters,110.675);
 assert.equal(mapRoadCandidates([{name:'单一道路',distance:51}]).distant,true);
 assert.equal(mapRoadCandidates([{name:'单一道路',distance:50}]).distant,false);
});

void test('a singleton provider road object is accepted when the API omits list wrapping',()=>{
 const result=mapRoadCandidates({id:'r1',name:'道路甲',distance:'2',direction:'东',location:'113.9,22.6'});
 assert.equal(result.candidates[0].road,'道路甲');
 assert.equal(result.candidates[0].direction,'东');
 assert.deepEqual(result.candidates[0].location,{longitude:113.9,latitude:22.6,coordinateSystem:'GCJ-02'});
});
