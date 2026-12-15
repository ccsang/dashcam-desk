import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLocationSearch, searchEventLocation } from '../lib/recognition/location-search.ts';
import { resolveReviewedGps } from '../lib/review/gps.ts';
import { wgs84ToGcj02 } from '../lib/recognition/coordinates.ts';

const poi = { id: 'synthetic-intersection', name: '测试路与合成路交叉口', location: '113.9,22.6',
  pname: '广东省', cityname: '深圳市', adname: '测试区', address: '测试路口' };
void test('location search keeps true provider coordinates and rejects missing, malformed or zero positions', () => {
  const choices = parseLocationSearch({ pois: [poi, ...['', ',', '0,0', '114,91', '1,2,3', null, []].map(location => ({ ...poi, location }))] });
  assert.equal(choices.length, 1);
  assert.deepEqual(choices[0].location, { latitude: 22.6, longitude: 113.9, coordinateSystem: 'GCJ-02' });
  const normalized = resolveReviewedGps({ latitude: '22.6', longitude: '113.9', sourceCoordinateSystem: 'GCJ-02',
    source: 'manual-map-choice', confirmed: false })!;
  const submitted = wgs84ToGcj02(normalized.latitude, normalized.longitude);
  assert.ok(Math.abs(submitted.latitude - 22.6) < 1e-7);
  assert.ok(Math.abs(submitted.longitude - 113.9) < 1e-7);
});
void test('search defaults to nationwide lookup and supports explicit city restriction when configured', async () => {
  let calls = 0;
  const request: typeof fetch = async input => {
    calls++;
    assert.ok(input instanceof URL);
    const url = input;
    assert.equal(url.pathname, '/v3/place/text');
    assert.equal(url.searchParams.get('city'), null);
    assert.equal(url.searchParams.get('citylimit'), null);
    assert.equal(url.searchParams.get('keywords'), '合成路口');
    return Response.json({ status: '1', pois: [poi] });
  };
  const result = await searchEventLocation('合成路口', request, 'synthetic-secret-key');
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(result).includes('secret-key'), false);
  await assert.rejects(searchEventLocation('', request, 'synthetic-secret-key'), /请输入/);
  await assert.rejects(searchEventLocation('合成路口', request, ''), /未配置/);
  assert.equal(calls, 1);
  await assert.rejects(searchEventLocation('合成路口', async () => { throw Error('synthetic-secret-key'); }, 'key'), /地图搜索暂不可用/);
});
