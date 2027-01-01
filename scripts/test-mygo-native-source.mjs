import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, lstat, mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const entry = join(repo, 'dist/local/server.mjs');
await lstat(entry);
await assert.rejects(lstat(join(repo, 'mygo-shared-database.json')), { code: 'ENOENT' });
const root = await realpath(await mkdtemp(join(tmpdir(), 'mygo-native-source-')));
const profile = join(root, 'profile');
const source = join(root, 'source');
const video = join(source, '20261202_120000.MP4');
const isolatedHome = join(root, 'home');
const token = randomBytes(32).toString('base64url');
const webSession = randomBytes(32).toString('base64url');
const endpoint = '/api/local/desktop/mygo-native-source';
const offline = `const channel = process.env.ACCIDANT_DESKTOP_CHANNEL;
process.env.ACCIDANT_DESKTOP_CHANNEL = 'test';
await import(${JSON.stringify(new URL('../desktop/shared/test-network.mjs', import.meta.url).href)});
process.env.ACCIDANT_DESKTOP_CHANNEL = channel;`;

async function withServer(channel, settings, check) {
  const server = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(offline)}`, entry], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: isolatedHome,
      TMPDIR: root,
      PORT: '0',
      ACCIDANT_DESKTOP_CHANNEL: channel,
      ...settings,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'close');
  const startup = setTimeout(() => server.kill('SIGTERM'), 15_000);
  try {
    for await (const line of createInterface({ input: server.stdout })) {
      const match = /^EVIDENCE_LOCAL_SERVER_READY (http:\/\/127\.0\.0\.1:\d+)\/$/u.exec(line);
      if (match) {
        clearTimeout(startup);
        return await check(match[1]);
      }
    }
    assert.fail('Local server exited before it was ready.');
  } finally {
    clearTimeout(startup);
    server.kill('SIGTERM');
    await exited;
  }
}

function post(origin, path, body, headers = {}) {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
}

async function expectStatus(request, status, label) {
  const response = await request;
  assert.equal(response.status, status, label);
  const payload = await response.json();
  if (status !== 200) assert.ok(!('path' in payload), label);
  return payload;
}

try {
  for (const directory of [profile, source, isolatedHome]) await mkdir(directory);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=4',
    '-c:v', 'libx264', video]);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', video, '-frames:v', '1', join(source, '20261202_120002.JPG')]);
  let identity;
  await withServer('production', {
    ACCIDANT_MYGO_PROFILE: profile,
    ACCIDANT_MYGO_NATIVE_PLAYER_TOKEN: token,
    ACCIDANT_MYGO_WEB_SESSION: webSession,
  }, async origin => {
    const sessionHeaders = { cookie: `mygo_web_session=${webSession}` };
    const scanBody = { directory: source };
    const denied = await expectStatus(post(origin, '/api/local/scan', scanBody), 403, 'scan without desktop session');
    assert.equal(denied.error.code, 'mygo_session_required');
    const scan = await expectStatus(post(origin, '/api/local/scan', scanBody, sessionHeaders), 200, 'scan outside the profile');
    const event = scan.events[0];
    const indexed = event.match.video;
    identity = { videoId: indexed.id, fingerprint: indexed.fingerprint };
    const lookup = (body = identity, headers = {}, path = endpoint) =>
      post(origin, path, body, { 'x-accidant-mygo-native-token': token, ...headers });
    const info = await lstat(video, { bigint: true });
    assert.deepEqual(await expectStatus(lookup(), 200, 'indexed external video'), {
      path: video,
      device: String(info.dev), inode: String(info.ino), size: String(info.size),
      modified: String(info.mtimeNs), changed: String(info.ctimeNs),
    });
    await expectStatus(post(origin, endpoint, identity), 404, 'missing token');
    await expectStatus(post(origin, endpoint, identity, sessionHeaders), 404, 'web session without native token');
    await expectStatus(lookup(identity, { 'x-accidant-mygo-native-token': 'wrong' }), 404, 'wrong token');
    await expectStatus(lookup(identity, { Origin: origin }), 404, 'browser Origin');
    await expectStatus(lookup(identity, { 'Sec-Fetch-Site': 'same-origin' }), 404, 'browser fetch metadata');
    await expectStatus(lookup(identity, {}, endpoint + '?path=/tmp/source'), 404, 'path query');
    await expectStatus(lookup({ ...identity, path: video }), 400, 'path field');
    await expectStatus(lookup({ ...identity, videoId: video }), 400, 'path as video ID');
    await expectStatus(lookup({ ...identity, videoId: 'A'.repeat(22) }), 404, 'unindexed ID');
    await expectStatus(lookup({ ...identity, videoId: event.photo.id }), 404, 'indexed photo');
    await expectStatus(lookup({ ...identity, fingerprint: 'A'.repeat(43) }), 409, 'stale fingerprint');

    const stream = origin + indexed.streamUrl + '?source=' + identity.fingerprint;
    const unauthStream = await expectStatus(fetch(stream), 403, 'fallback stream without desktop session');
    assert.equal(unauthStream.error.code, 'mygo_session_required');
    const range = await fetch(stream, { headers: { ...sessionHeaders, Range: 'bytes=0-31' } });
    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 32);
    assert.equal((await fetch(stream, { method: 'HEAD', headers: sessionHeaders })).headers.get('Content-Length'), String(info.size));
    await expectStatus(fetch(origin + indexed.streamUrl + '?source=stale', { headers: sessionHeaders }), 409, 'wrong fallback fingerprint');

    await rename(source, source + '-moved');
    await expectStatus(lookup(), 409, 'missing source');
    await symlink(source + '-moved', source);
    await expectStatus(lookup(), 409, 'linked parent directory');
    await expectStatus(fetch(stream, { headers: sessionHeaders }), 403, 'fallback with linked parent directory');
    await rm(source);
    await rename(source + '-moved', source);
    await appendFile(video, 'changed');
    await expectStatus(lookup(), 409, 'changed file');
    await expectStatus(fetch(stream, { headers: sessionHeaders }), 409, 'changed fallback file');
  });

  await withServer('test', { ACCIDANT_TEST_ROOT: profile }, origin =>
    expectStatus(post(origin, endpoint, identity, { 'x-accidant-mygo-native-token': token }), 404, 'trial default'));
  await withServer('production', {
    ACCIDANT_WORKSPACE_ROOT: root,
    LOCAL_DATABASE_PATH: join(root, 'standalone.sqlite'),
    ACCIDANT_MYGO_NATIVE_PLAYER_TOKEN: token,
  }, origin =>
    expectStatus(post(origin, endpoint, identity, { 'x-accidant-mygo-native-token': token }), 404, 'standalone server'));
  console.log('PASS MyGo native source authentication and fingerprint-bound byte ranges');
} finally {
  await rm(root, { recursive: true, force: true });
}
