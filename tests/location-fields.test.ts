import assert from 'node:assert/strict';
import {test} from 'node:test';
import {amapLocationFromRegeocode} from '../lib/recognition/event-analyzer.ts';
import {administrativeText,formatLocationReference,formatLocationReferences,locationCoordinate} from '../lib/recognition/location-fields.ts';
void test('map administrative fields preserve text and reject missing/array/object values',()=>{
 assert.equal(administrativeText(' 深圳市 '),'深圳市');
 for(const value of [[],null,undefined,{name:'深圳'},123])assert.equal(administrativeText(value),'');
});

void test('AMap roads retain route reference metadata while withholding an uncertain road selection',()=>{
 const result=amapLocationFromRegeocode({
  formatted_address:'广东省深圳市光明区',
  addressComponent:{province:'广东省',city:'深圳市',district:'光明区'},
  roads:[
   {id:'s33',name:'S33南光高速',distance:'110.675',direction:'东南',location:'113.987654,22.654321'},
   {id:'guangming',name:'光明大道',distance:'168.511',direction:'西北',location:'113.988000,22.655000'},
  ],
  roadinters:[{first_name:'S33南光高速',second_name:'光明大道',distance:'420',direction:'北',location:'113.990000,22.650000'}],
  pois:[{id:'service-area',name:'南光高速光明服务区',type:'道路附属设施',distance:'260',direction:'东',location:'113.991000,22.653000'}],
 });
 assert.equal(result.route,'S33南光高速');
 assert.equal(result.road,'');
 assert.equal(result.roadDistanceUncertain,true);
 assert.equal(result.roadReference?.distanceMeters,110.675);
 assert.deepEqual(result.roadReference?.location,{longitude:113.987654,latitude:22.654321,coordinateSystem:'GCJ-02'});
 assert.equal(result.landmark,'南光高速光明服务区');
 assert.equal(result.landmarkDistanceMeters,260);
 assert.equal(result.landmarkDirection,'东');
 assert.deepEqual(result.landmarkLocation,{longitude:113.991,latitude:22.653,coordinateSystem:'GCJ-02'});
 assert.deepEqual(result.locationReferences?.map(choice=>choice.type),result.locationChoices?.map(choice=>choice.type));
 assert.deepEqual(result.locationChoices?.map(choice=>choice.type),['road','road','poi','intersection']);
 assert.match(result.nearbyIntersection,/路口：S33南光高速与光明大道/);
 assert.match(result.nearbyIntersection,/约420米/);
 assert.match(result.nearbyIntersection,/方位：北/);
 assert.match(result.nearbyIntersection,/地标：南光高速光明服务区/);
 assert.ok(result.uncertainty?.some(reason=>reason.includes('未确认实际行驶道路')));
});

void test('a long road without provider references does not invent a kilometre or construction segment',()=>{
 const result=amapLocationFromRegeocode({
  addressComponent:{province:'广东省',city:'深圳市',district:'光明区'},
  roads:[{name:'S33南光高速',distance:'8',location:'113.9,22.6'}],
  roadinters:[],
  pois:[],
 });
 assert.equal(result.road,'S33南光高速');
 assert.match(result.uncertainty?.join('')??'',/无法确定长道路上的具体路段/);
 assert.doesNotMatch(result.locationReference??'',/公里|施工/u);
});

void test('provider coordinates require longitude,latitude order and bounded values',()=>{
 assert.deepEqual(locationCoordinate('113.9,22.6'),{longitude:113.9,latitude:22.6,coordinateSystem:'GCJ-02'});
 assert.equal(locationCoordinate('22.6,113.9'),undefined);
 assert.equal(locationCoordinate('bad,22.6'),undefined);
 assert.equal(formatLocationReference({type:'poi',name:'服务区',category:'道路附属设施',distanceMeters:260,direction:'东'}),'地标：服务区（约260米，方位：东）');
 assert.ok(formatLocationReferences([{type:'poi',name:'很长的地标名称'.repeat(80)}]).length<=200);
});
