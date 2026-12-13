import { createHash } from 'node:crypto';
import type { SubmissionSession } from './types.ts';
function hasControl(value: string): boolean {
  for (const character of value) if (character.charCodeAt(0) < 32) return true;
  return false;
}
export function parseSubmissionSession(value: unknown): SubmissionSession {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    if (value.length > 65536) throw Error('登录信息过长。');
    try {
      parsed = JSON.parse(value);
    } catch {
      throw Error('请粘贴登录响应 JSON，需包含 token 及本人资料。');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw Error('登录信息格式无效。');
  const envelope = parsed as Record<string, unknown>;
  const data = (
    envelope.data && typeof envelope.data === 'object'
      ? envelope.data
      : envelope
  ) as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of [
    'token',
    'name',
    'mobile',
    'id_card',
    'wechat_unionid',
    'wechat_openid',
    'wechat_mini_openid',
  ]) {
    const item = data[key];
    if (
      typeof item !== 'string' ||
      (key !== 'wechat_openid' && !item.trim()) ||
      item.length > 8192 ||
      hasControl(item)
    )
      throw Error(`登录信息缺少或不支持字段：${key}`);
    result[key] = item.trim();
  }
  if (data.is_real_name !== 0 && data.is_real_name !== 1)
    throw Error('登录信息缺少实名状态字段。');
  result.is_real_name = data.is_real_name;
  const queryToken = envelope.queryToken ?? data.queryToken;
  if (
    typeof queryToken === 'string' &&
    queryToken.length <= 8192 &&
    !hasControl(queryToken)
  )
    result.queryToken = queryToken;
  return result as unknown as SubmissionSession;
}
export function sessionOwner(session: Pick<SubmissionSession, 'id_card' | 'wechat_unionid'>): string {
  return createHash('sha256')
    .update(`${session.id_card}:${session.wechat_unionid}`)
    .digest('hex');
}
