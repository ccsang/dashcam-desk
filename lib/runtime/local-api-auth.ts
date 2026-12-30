import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const MYGO_SESSION_REQUIRED_BODY = {
  error: {
    code: 'mygo_session_required',
    message: '请在当前证据台桌面窗口操作。',
  },
} as const;

export function constantTimeTokenEquals(
  supplied: string | string[] | undefined,
  expected: string | undefined,
): boolean {
  if (typeof supplied !== 'string' || !expected) return false;
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}

export function hasValidWebSession(
  cookieHeader: string | undefined,
  expected: string | undefined,
): boolean {
  if (!cookieHeader || !expected) return false;
  const prefix = 'mygo_web_session=';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    if (constantTimeTokenEquals(trimmed.slice(prefix.length), expected)) return true;
  }
  return false;
}

export function hasValidDesktopToken(
  request: Pick<IncomingMessage, 'headers'>,
  expected: string | undefined,
): boolean {
  return constantTimeTokenEquals(request.headers['x-accidant-desktop-token'], expected);
}

export function isLocalApiPath(pathname: string): boolean {
  return pathname === '/api/local' || pathname.startsWith('/api/local/');
}

export function isLocalApiSessionAllowed(
  request: Pick<IncomingMessage, 'headers'>,
  pathname: string,
  options: { webSession?: string; desktopToken?: string; pluginsActive: boolean },
): boolean {
  if (!(options.webSession || options.pluginsActive)) return true;
  if (!isLocalApiPath(pathname)) return true;
  return (
    hasValidWebSession(request.headers.cookie, options.webSession) ||
    hasValidDesktopToken(request, options.desktopToken)
  );
}
