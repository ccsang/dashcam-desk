import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatReportLocation,
  compactReportReference,
  reportTravelDirection,
  suggestHighwayReference,
} from '../lib/review/report-location.ts';
import type { LocationReference } from '../lib/recognition/location-fields.ts';

void test('a blank highway segment takes one measured nearby place without adopting its map bearing', () => {
  const fields = {
    province: '广东省',
    city: '深圳市',
    district: '光明区',
    road: 'S33南光高速公路',
    direction: '向南',
    nearbyIntersection: ' ',
  };
  const references: LocationReference[] = [
    { type: 'road', name: '光明大道', distanceMeters: 1 },
    { type: 'poi', name: '无距离的地标' },
    {
      type: 'intersection',
      name: 'S33南光高速公路与光明大道',
      distanceMeters: 420,
    },
    { type: 'poi', name: '光明服务区', distanceMeters: 260, direction: '北' },
  ];
  const before = structuredClone(references);
  const nearbyIntersection = suggestHighwayReference(fields, references, true);
  assert.equal(nearbyIntersection, '距光明服务区约260米');
  assert.equal(
    formatReportLocation({ ...fields, nearbyIntersection }),
    'S33南光高速公路南行距光明服务区约260米路段',
  );
  assert.equal(fields.nearbyIntersection, ' ');
  assert.deepEqual(
    references,
    before,
    'selection must not reorder or edit the map records',
  );
  assert.equal(
    suggestHighwayReference(fields, [references[2]]),
    '距光明大道路口约420米',
  );
});

void test('automatic highway references preserve manual segments, kilometre markers and complete road descriptions', () => {
  const reference: LocationReference = {
    type: 'poi',
    name: '某收费站',
    distanceMeters: 100,
  };
  const fields = { road: '南光高速', nearbyIntersection: '近塘头出口' };
  assert.equal(suggestHighwayReference(fields, [reference], true), '');
  assert.equal(
    suggestHighwayReference(
      { ...fields, nearbyIntersection: '公里桩：k 16＋800' },
      [reference],
    ),
    '',
  );
  for (const road of [
    '南光高速南行K16+800路段',
    '南光高速南行近塘头出口路段',
    '南光高速距塘头收费站约100米路段',
    '南光高速下匝道',
    '深南大道转京港澳高速北行上匝道',
    '滨海大道',
    '',
  ])
    assert.equal(suggestHighwayReference({ road }, [reference]), '', road);
});

void test('a highway fallback rejects missing, invalid or distant map references and does not invent markers', () => {
  const fields = { road: '南光高速' };
  const references: LocationReference[] = [
    { type: 'road', name: '其他道路', distanceMeters: 1 },
    { type: 'address', name: '行政区划地址', distanceMeters: 1 },
    { type: 'poi', name: '南光高速', distanceMeters: 1 },
    { type: 'poi', name: ' ', distanceMeters: 1 },
    ...[undefined, NaN, Infinity, -1, 500.01].map((distanceMeters) => ({
      type: 'poi' as const,
      name: '无效参照',
      distanceMeters,
    })),
  ];
  assert.equal(suggestHighwayReference(fields), '');
  assert.equal(suggestHighwayReference(fields, references), '');
  assert.equal(
    suggestHighwayReference(fields, [
      ...references,
      { type: 'poi', name: '某出口', distanceMeters: 500 },
    ]),
    '距某出口约500米',
  );
});

void test('report locations follow the requested urban road, junction, ramp and highway examples', () => {
  for (const [fields, expected] of [
    [
      { road: '滨海大道', direction: '向西', nearbyIntersection: '福田立交' },
      '滨海大道西行近福田立交路段',
    ],
    [
      {
        road: '北环大道',
        direction: '向西',
        nearbyIntersection: '龙珠大道路口',
      },
      '北环大道西行近龙珠大道路口处',
    ],
    [
      { road: '深南大道西行转京港澳高速北行上匝道', direction: '向西' },
      '深南大道西行转京港澳高速北行上匝道路段',
    ],
    [
      {
        road: '深南大道',
        direction: '西行',
        nearbyIntersection: '转京港澳高速北行上匝道',
      },
      '深南大道西行转京港澳高速北行上匝道路段',
    ],
    [
      {
        city: '深圳市',
        district: '光明区',
        road: 'S33南光高速公路',
        direction: '向南',
        nearbyIntersection: 'K16+800',
      },
      'S33南光高速公路南行K16+800路段',
    ],
    [
      {
        road: 'S33南光高速公路南行K16+800路段',
        direction: '向南',
        nearbyIntersection: '无关地标',
      },
      'S33南光高速公路南行K16+800路段',
    ],
  ] as const)
    assert.equal(formatReportLocation(fields), expected);
});

void test('legacy map lists contribute one reference and retain distance without map bearing or duplicated road', () => {
  const fields = {
    province: '广东省',
    city: '深圳市',
    district: '光明区',
    road: '光明大道',
    direction: '向南',
    nearbyIntersection:
      '路口：光明大道与公园大道（约28米，方位：南）；地标：果园中心路（约76米，方位：东）',
  };
  assert.equal(
    formatReportLocation(fields),
    '深圳市光明区光明大道南行距公园大道路口约28米路段',
  );
  assert.equal(
    fields.nearbyIntersection.includes('果园中心路'),
    true,
    'formatting must not mutate the saved facts',
  );
  assert.equal(
    formatReportLocation({
      ...fields,
      road: '光辉大道',
      direction: '向东',
      nearbyIntersection:
        '地标：深圳科学技术馆(南门)（约32米，方位：北）；路口：荔林路与塘明路（约128米，方位：西）',
    }),
    '深圳市光明区光辉大道东行距深圳科学技术馆(南门)约32米路段',
  );
  assert.equal(
    formatReportLocation({
      road: '北环大道',
      direction: '',
      nearbyIntersection: '路口：北环大道与龙珠大道（方位：西）',
    }),
    '北环大道近龙珠大道路口处',
  );
  assert.equal(
    formatReportLocation({
      road: '北环大道西行',
      nearbyIntersection: '路口：北环大道与龙珠大道',
    }),
    '北环大道西行近龙珠大道路口处',
  );
  assert.equal(
    formatReportLocation({
      road: '北环大道',
      nearbyIntersection: '道路：北环大道；地标：某大厦（约200米，方位：西）',
    }),
    '北环大道距某大厦约200米路段',
  );
});

void test('explicit road descriptions and missing location facts stay faithful rather than inventing direction or markers', () => {
  const administrative = {
    province: '广东省',
    city: '深圳市',
    district: '福田区',
  };
  assert.equal(
    formatReportLocation({
      ...administrative,
      road: '广东省深圳市福田区滨海大道',
      direction: '西行',
      nearbyIntersection: '近福田立交',
    }),
    '深圳市福田区滨海大道西行近福田立交路段',
  );
  assert.equal(
    formatReportLocation({
      road: '滨海大道近福田立交路段',
      direction: '向西',
      nearbyIntersection: '其他地标',
    }),
    '滨海大道西行近福田立交路段',
  );
  assert.equal(
    formatReportLocation({
      road: '北环大道',
      direction: '西行',
      nearbyIntersection: '近龙珠大道路口处',
    }),
    '北环大道西行近龙珠大道路口处',
  );
  assert.equal(
    formatReportLocation({ road: '近江路', direction: '北' }),
    '近江路北行路段',
  );
  assert.equal(
    formatReportLocation({
      road: 'S33南光高速公路',
      direction: '',
      nearbyIntersection: '地标：光明服务区（约260米，方位：南）',
    }),
    'S33南光高速公路距光明服务区约260米路段',
  );
  assert.equal(
    formatReportLocation({ road: 'S33南光高速公路', direction: '待确认' }),
    'S33南光高速公路路段',
  );
  assert.equal(formatReportLocation({}), '');
  assert.equal(
    formatReportLocation({
      city: '深圳市',
      district: '光明区',
      direction: '南',
    }),
    '深圳市光明区',
  );
  assert.equal(
    formatReportLocation({
      road: '滨海大道',
      nearbyIntersection: '福田立交\n另一地标',
    }),
    '滨海大道近福田立交路段',
  );
});

void test('kilometre notation is preserved only from actual supplied markers and never synthesized from distances', () => {
  assert.equal(
    formatReportLocation({
      road: '南光高速',
      direction: '由北向南',
      nearbyIntersection: '公里桩：k 25＋500',
    }),
    '南光高速南行K25+500路段',
  );
  assert.equal(
    formatReportLocation({
      road: '南光高速',
      direction: '南',
      nearbyIntersection: 'K25+5',
    }),
    '南光高速南行K25+005路段',
  );
  assert.doesNotMatch(
    formatReportLocation({
      road: '南光高速',
      nearbyIntersection: '地标：服务区（约25500米，方位：南）',
    }),
    /K\d/u,
  );
  assert.doesNotMatch(
    formatReportLocation({
      road: '南光高速',
      nearbyIntersection: '地标：京港澳高速K25+500收费站',
    }),
    /南光高速K25/u,
  );
});

void test('provider reference selection saves one concise fact, ignoring the provider bearing', () => {
  assert.equal(
    compactReportReference(
      { type: 'intersection', name: '北环大道与龙珠大道', direction: '东南' },
      '北环大道',
    ),
    '近龙珠大道路口',
  );
  assert.equal(
    compactReportReference({
      type: 'poi',
      name: '某大厦',
      distanceMeters: 199.8,
      direction: '西',
    }),
    '距某大厦约200米',
  );
  assert.equal(
    compactReportReference({ type: 'road', name: '滨海大道' }, '滨海大道'),
    '',
  );
  for (const [value, expected] of [
    ['向西', '西行'],
    ['西', '西行'],
    ['西行', '西行'],
    ['西方向', '西行'],
    ['由东向西', '西行'],
    ['北往南', '南行'],
    ['向东北', '东北行'],
    ['未知', ''],
    ['', ''],
  ])
    assert.equal(reportTravelDirection(value), expected);
});

void test('junction shortening never cuts characters out of another road or relabels a named landmark', () => {
  assert.equal(
    formatReportLocation({
      road: '公园大道',
      nearbyIntersection: '路口：公园大道与和平路',
    }),
    '公园大道近和平路路口处',
  );
  assert.equal(
    formatReportLocation({
      road: '观澜大道',
      nearbyIntersection: '路口：大和路与观澜大道',
    }),
    '观澜大道近大和路路口处',
  );
  assert.equal(
    formatReportLocation({
      road: '公园大道',
      nearbyIntersection: '地标：爱与城（约30米，方位：北）',
    }),
    '公园大道距爱与城约30米路段',
  );
  assert.equal(
    formatReportLocation({
      road: '深南大道转京港澳高速北行上匝道',
      direction: '向西',
    }),
    '深南大道西行转京港澳高速北行上匝道路段',
  );
});
