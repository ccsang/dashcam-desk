import type { PlatformTransportClient } from '../plugins/contracts.ts';
import { SubmissionError, type SubmissionSession } from './types.ts';

export interface SessionProfilePreview {
  nameMasked: string;
  mobileMasked: string;
  idCardMasked: string;
  isRealName: number;
}

export interface SessionCheckResult {
  status: 'valid' | 'expired' | 'unknown' | 'missing';
  message: string;
  checkedAt: string;
  profileReady?: boolean;
  autoProfileReady?: boolean;
  profilePreview?: SessionProfilePreview | null;
}

function maskSegment(raw: string, head: number, tail: number): string {
  const value = raw.trim();
  if (!value) return '';
  if (value.length <= head + tail) {
    return value.length <= 1 ? '*' : `${value[0]}${'*'.repeat(value.length - 1)}`;
  }
  return `${value.slice(0, head)}${'*'.repeat(Math.max(2, value.length - head - tail))}${tail > 0 ? value.slice(-tail) : ''}`;
}

export function maskProfilePreview(
  profile: Pick<SubmissionSession, 'name' | 'mobile' | 'id_card' | 'is_real_name'>,
): SessionProfilePreview {
  const nameChars = [...profile.name.trim()];
  const nameMasked = nameChars.length <= 1
    ? (nameChars[0] ?? '*')
    : `${nameChars[0]}${'*'.repeat(nameChars.length - 1)}`;
  return {
    nameMasked,
    mobileMasked: maskSegment(profile.mobile, 3, 4),
    idCardMasked: maskSegment(profile.id_card, 3, 4),
    isRealName: profile.is_real_name,
  };
}

/** Only a real successful read verifies credentials. Never upload or resume jobs here. */
export async function checkSubmissionSession(
  session: Pick<SubmissionSession, 'token'> | null,
  request: typeof fetch = fetch,
  makeClient?: (session: SubmissionSession, request: typeof fetch) => PlatformTransportClient,
): Promise<SessionCheckResult> {
  const result = (status: SessionCheckResult['status'], message: string) => ({
    status,
    message,
    checkedAt: new Date().toISOString(),
  });
  if (!session) return result('missing', '尚未录入登录信息。');
  if (!makeClient) return result('unknown', '尚未安装或启用平台提交插件，无法校验登录。');
  try {
    // The list endpoint needs only the token header; no profile or queryToken.
    const data = await makeClient(session as SubmissionSession, request).post(
      'report/pageQueryList',
      {
        current_page: 1,
        page_size: 1,
        filter_map: { status_eq: '3' },
      },
    );
    if (
      !data ||
      typeof data !== 'object' ||
      !Array.isArray((data as { rows?: unknown }).rows)
    )
      return result(
        'unknown',
        '平台返回的数据格式异常，暂时无法确认登录状态。',
      );
    return result('valid', '登录态有效，列表查询成功。');
  } catch (error) {
    return error instanceof SubmissionError && error.kind === 'auth'
      ? result('expired', '登录 token 已失效，请重新获取后录入。')
      : result(
          'unknown',
          '平台连接失败或查询未成功，暂时无法确认。请稍后重试。',
        );
  }
}
