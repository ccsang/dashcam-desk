export type TokenViewSource = 'current' | 'wechat';
export interface SubmissionTokenView {
  token: string | null;
  source: TokenViewSource;
}

/** Explicit, read-only access; never validate, install a session or resume jobs here. */
export async function viewSubmissionToken(
  source: unknown,
  current: () => string | null,
  wechat: () => Promise<string>,
): Promise<SubmissionTokenView> {
  if (source !== 'current' && source !== 'wechat')
    throw Error('请选择 token 来源。');
  const token = source === 'current' ? current() : await wechat();
  if (token !== null && !/^[0-9a-fA-F]{32}$/u.test(token))
    throw Error('未读取到格式有效的 token。');
  return { token, source };
}
