import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalAmapSettingsStore } from '../lib/recognition/amap-settings-store.ts';
import { reverseGeocode } from '../lib/recognition/event-analyzer.ts';
import { searchEventLocation } from '../lib/recognition/location-search.ts';

void test('MyGo Amap store replaces a private versioned file and refuses links', t => {
  const profile = mkdtempSync(join(process.cwd(), '.mygo-amap-test-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const directory = join(profile, 'private');
  mkdirSync(directory, { mode: 0o700 });
  const path = join(directory, 'amap-settings.json');
  const store = new LocalAmapSettingsStore(path);
  assert.equal(store.load(), undefined);
  store.save('synthetic-first');
  store.save('synthetic-replacement');
  assert.equal(store.load(), 'synthetic-replacement');
  assert.equal(lstatSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { version: 1, key: 'synthetic-replacement' });
  assert.deepEqual(readdirSync(directory), ['amap-settings.json']);

  const target = join(profile, 'sentinel.json');
  writeFileSync(target, JSON.stringify({ version: 1, key: 'synthetic-linked' }), { mode: 0o600 });
  rmSync(path);
  symlinkSync(target, path);
  assert.equal(store.load(), undefined);
  assert.throws(() => store.save('synthetic-refused'));
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).key, 'synthetic-linked');
  rmSync(directory, { recursive: true });
  symlinkSync(profile, directory);
  assert.throws(() => store.save('synthetic-refused'));
  assert.equal(lstatSync(directory).isSymbolicLink(), true);
});

void test('Amap search and reverse geocode use the explicit credential', async t => {
  const requests: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url);
    return Response.json({ status: '1', pois: [], regeocode: { addressComponent: { city: '深圳市' } } });
  });
  const synthetic = 'synthetic-provider-key';
  await searchEventLocation('合成路口', fetch, synthetic);
  const location = await reverseGeocode({ latitude: 22.5, longitude: 114 }, synthetic);
  assert.equal(location.provider, 'amap-reverse-geocode');
  assert.deepEqual(requests.map(url => [url.pathname, url.searchParams.get('key')]), [
    ['/v3/place/text', synthetic], ['/v3/geocode/regeo', synthetic],
  ]);
  assert.equal(JSON.stringify(location).includes(synthetic), false);
});
