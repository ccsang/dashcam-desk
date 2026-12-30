import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  constantTimeTokenEquals,
  hasValidDesktopToken,
  hasValidWebSession,
  isLocalApiPath,
  isLocalApiSessionAllowed,
} from '../lib/runtime/local-api-auth.ts';

void test('constantTimeTokenEquals rejects missing, empty, wrong-length, and mismatched values', () => {
  assert.equal(constantTimeTokenEquals(undefined, 'secret'), false);
  assert.equal(constantTimeTokenEquals('', 'secret'), false);
  assert.equal(constantTimeTokenEquals('secret', undefined), false);
  assert.equal(constantTimeTokenEquals('secret', ''), false);
  assert.equal(constantTimeTokenEquals(['secret'], 'secret'), false);
  assert.equal(constantTimeTokenEquals('short', 'secret'), false);
  assert.equal(constantTimeTokenEquals('secreX', 'secret'), false);
  assert.equal(constantTimeTokenEquals('secret', 'secret'), true);
});

void test('hasValidWebSession validates mygo_web_session cookie across multi-cookie headers', () => {
  const token = 'session-token-1234567890abcdef';
  assert.equal(hasValidWebSession(undefined, token), false);
  assert.equal(hasValidWebSession(`mygo_web_session=${token}`, undefined), false);
  assert.equal(hasValidWebSession(`mygo_web_session=wrong`, token), false);
  assert.equal(hasValidWebSession(`other=1; mygo_web_session=${token.slice(0, -1)}X`, token), false);
  assert.equal(hasValidWebSession(`mygo_web_session=${token}`, token), true);
  assert.equal(hasValidWebSession(`foo=bar; mygo_web_session=${token}; theme=dark`, token), true);
});

void test('hasValidDesktopToken validates X-Accidant-Desktop-Token header', () => {
  const token = 'desktop-token-abcdef1234567890';
  assert.equal(hasValidDesktopToken({ headers: {} }, token), false);
  assert.equal(hasValidDesktopToken({ headers: { 'x-accidant-desktop-token': 'wrong' } }, token), false);
  assert.equal(hasValidDesktopToken({ headers: { 'x-accidant-desktop-token': token } }, undefined), false);
  assert.equal(hasValidDesktopToken({ headers: { 'x-accidant-desktop-token': token } }, token), true);
});

void test('isLocalApiSessionAllowed enforces default-deny on all /api/local/* paths when webSession or plugins is active', () => {
  const webSession = 'web-session-token-xyz';
  const desktopToken = 'desktop-token-xyz';
  const protectedRoutes = [
    '/api/local',
    '/api/local/health',
    '/api/local/history',
    '/api/local/submission-queue',
    '/api/local/settings',
    '/api/local/archive-settings',
    '/api/local/plugins',
    '/api/local/media/video-1',
    '/api/local/frame/video-1',
  ];

  for (const path of protectedRoutes) {
    assert.equal(isLocalApiPath(path), true);
    // Denied without credentials when webSession is set
    assert.equal(
      isLocalApiSessionAllowed({ headers: {} }, path, { webSession, desktopToken, pluginsActive: true }),
      false,
      `expected deny for ${path} when webSession + plugins active`,
    );
    assert.equal(
      isLocalApiSessionAllowed({ headers: {} }, path, { webSession, desktopToken, pluginsActive: false }),
      false,
      `expected deny for ${path} when only webSession active`,
    );
    assert.equal(
      isLocalApiSessionAllowed({ headers: {} }, path, { desktopToken, pluginsActive: true }),
      false,
      `expected deny for ${path} when only plugins active`,
    );
    // Allowed with valid webSession cookie
    assert.equal(
      isLocalApiSessionAllowed(
        { headers: { cookie: `mygo_web_session=${webSession}` } },
        path,
        { webSession, desktopToken, pluginsActive: true },
      ),
      true,
      `expected allow with webSession cookie for ${path}`,
    );
    // Allowed with valid desktop token
    assert.equal(
      isLocalApiSessionAllowed(
        { headers: { 'x-accidant-desktop-token': desktopToken } },
        path,
        { webSession, desktopToken, pluginsActive: true },
      ),
      true,
      `expected allow with desktopToken for ${path}`,
    );
    // Allowed in standalone dev mode (neither webSession nor plugins active)
    assert.equal(
      isLocalApiSessionAllowed({ headers: {} }, path, { pluginsActive: false }),
      true,
      `expected allow in standalone dev mode for ${path}`,
    );
  }

  // Static SPA assets are never blocked by the local API session gate
  for (const staticPath of ['/', '/index.html', '/assets/app.js', '/api/local-other']) {
    assert.equal(isLocalApiPath(staticPath), false);
    assert.equal(
      isLocalApiSessionAllowed({ headers: {} }, staticPath, { webSession, desktopToken, pluginsActive: true }),
      true,
    );
  }
});

void test('vite/local-media-plugin.ts uses constant-time auth helpers and keeps native-source strictly gated', () => {
  const source = readFileSync(resolve('vite/local-media-plugin.ts'), 'utf8');
  assert.equal(source.includes('isLocalApiSessionAllowed('), true);
  assert.equal(source.includes('hasValidDesktopToken('), true);
  assert.equal(source.includes('constantTimeTokenEquals('), true);
  assert.equal(source.includes('!== options.desktopToken'), false, 'must not compare desktopToken with !==');
  assert.equal(source.includes('=== `mygo_web_session=${options.webSession}`'), false, 'must not compare webSession with ===');
  const nativeSourceIdx = source.indexOf("path === '/api/local/desktop/mygo-native-source'");
  const sharedGateIdx = source.indexOf('isLocalApiSessionAllowed(');
  assert.ok(nativeSourceIdx > 0 && sharedGateIdx > nativeSourceIdx, 'mygo-native-source must remain strictly gated before shared session gate');
});
