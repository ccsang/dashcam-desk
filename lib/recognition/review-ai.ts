import { requestAiService, type RetryWait } from './ai-transport.ts';

/** Explicit configuration for the manual three-image AI button. */
export function reviewAiConnection(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const provider = env.REVIEW_AI_PROVIDER?.trim() || 'gemini';
  if (provider !== 'gemini' && provider !== 'magpie')
    throw Error('云端研判通道无效，请配置 gemini 或 magpie。');
  const model =
    env.REVIEW_AI_MODEL?.trim() ||
    (provider === 'magpie'
      ? 'auto/gemini-3.8-flash'
      : env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash');
  if (!/^[A-Za-z0-9._/-]{1,150}$/u.test(model) || !model.includes('gemini'))
    throw Error('云端三图研判当前需要 Gemini 图像模型。');
  if (provider === 'gemini') {
    if (!env.GEMINI_API_KEY?.trim())
      throw Error('未配置 GEMINI_API_KEY，无法进行云端研判。');
    return {
      provider,
      model,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      } as Record<string, string>,
    };
  }
  let url: URL;
  try {
    url = new URL(env.MAGPIE_BASE_URL?.trim() || 'http://127.0.0.1:3425/v1');
  } catch {
    throw Error('云端模型网关地址无效。');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === 'http:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw Error('云端模型网关地址无效；远端网关需要 HTTPS。');
  const key = env.MAGPIE_API_KEY?.trim() || env.MAGPIE_TOKEN?.trim();
  return {
    provider,
    model,
    url: `${url.toString().replace(/\/+$/u, '').replace(/\/v1$/u, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    } as Record<string, string>,
  };
}

export interface ReviewAiOptions {
  signal?: AbortSignal;
  onDiagnostic?: (message: string) => void;
  send?: typeof fetch;
  wait?: RetryWait;
}

export async function requestReviewAi(
  connection: ReturnType<typeof reviewAiConnection>,
  parts: Record<string, unknown>[],
  schema: Record<string, unknown>,
  label: string,
  options: ReviewAiOptions = {},
) {
  const signal = AbortSignal.any([
    AbortSignal.timeout(120000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const response = await requestAiService(
    connection.url,
    {
      method: 'POST',
      headers: connection.headers,
      redirect: 'error',
      signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          thinkingConfig: { thinkingLevel: 'MEDIUM' },
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      }),
    },
    {
      send: options.send ?? globalThis.fetch,
      label,
      onDiagnostic: options.onDiagnostic,
      wait: options.wait,
    },
  );
  if (!response.ok)
    throw Error(`${label}失败（HTTP ${response.status}），请稍后重试。`);
  return response.json() as Promise<unknown>;
}
