import { requestAiService, type RetryWait } from './ai-transport.ts';

export type ReviewAiProtocol = 'gemini' | 'openai-compatible';

export interface ReviewAiOverride {
  provider?: string;
  protocol?: ReviewAiProtocol;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export interface ReviewAiConnection {
  provider: string;
  protocol: ReviewAiProtocol;
  model: string;
  url: string;
  headers: Record<string, string>;
}

const GOOGLE_GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com';

function validateEndpointUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Error('云端模型 Endpoint 地址无效。');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.protocol === 'http:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname))
  ) {
    throw Error('云端模型 Endpoint 地址无效；远端地址需要使用 HTTPS。');
  }
  return parsed;
}

function resolveProtocolAndLegacyFlag(
  env: Readonly<Record<string, string | undefined>>,
  override?: ReviewAiOverride,
): { provider: string; protocol: ReviewAiProtocol; isLegacyGateway: boolean } {
  const explicitProtocol = override?.protocol;
  if (explicitProtocol === 'gemini' || explicitProtocol === 'openai-compatible') {
    const provider = override?.provider?.trim() || (explicitProtocol === 'openai-compatible' ? 'openai-compatible' : 'gemini');
    return { provider, protocol: explicitProtocol, isLegacyGateway: false };
  }
  const rawProvider = override?.provider?.trim() || env.REVIEW_AI_PROVIDER?.trim() || 'gemini';
  if (rawProvider === 'gemini') {
    return { provider: 'gemini', protocol: 'gemini', isLegacyGateway: false };
  }
  if (rawProvider === 'openai-compatible' || rawProvider === 'third-party') {
    return { provider: rawProvider, protocol: 'openai-compatible', isLegacyGateway: false };
  }
  if (rawProvider === 'magpie') {
    return { provider: 'magpie', protocol: 'gemini', isLegacyGateway: true };
  }
  throw Error('云端研判通道无效，请配置 gemini 或 openai-compatible（第三方 API）。');
}

export function buildOpenAiChatCompletionsUrl(baseUrl: URL): string {
  const cleaned = baseUrl.toString().replace(/\/+$/u, '');
  if (/\/chat\/completions$/u.test(cleaned)) return cleaned;
  if (
    baseUrl.pathname !== '/' &&
    /\/(?:v\d+(?:beta)?|openai|compatible-mode\/v\d+)$/u.test(cleaned)
  ) {
    return `${cleaned}/chat/completions`;
  }
  return `${cleaned}/v1/chat/completions`;
}

/** Explicit configuration for Gemini or any OpenAI-compatible multimodal AI endpoint. */
export function reviewAiConnection(
  env: Readonly<Record<string, string | undefined>> = process.env,
  override?: ReviewAiOverride,
): ReviewAiConnection {
  const { provider, protocol, isLegacyGateway } = resolveProtocolAndLegacyFlag(env, override);

  if (protocol === 'openai-compatible') {
    const rawBaseUrl = override?.baseUrl?.trim() || env.REVIEW_AI_BASE_URL?.trim() || '';
    if (!rawBaseUrl) {
      throw Error('请填写第三方 AI Endpoint 地址（Base URL）。');
    }
    const url = validateEndpointUrl(rawBaseUrl);
    const model = override?.model?.trim() || env.REVIEW_AI_MODEL?.trim() || '';
    if (!model || !/^[A-Za-z0-9._:@/-]{1,150}$/u.test(model)) {
      throw Error('请配置有效的第三方研判模型名称。');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    const key =
      override?.apiKey?.trim() ||
      env.REVIEW_AI_API_KEY?.trim() ||
      env.OPENAI_API_KEY?.trim() ||
      '';
    if (!isLoopback && !key) {
      throw Error('未配置第三方 API Key，无法进行云端研判。');
    }
    return {
      provider: provider || 'openai-compatible',
      protocol: 'openai-compatible',
      model,
      url: buildOpenAiChatCompletionsUrl(url),
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
    };
  }

  const model =
    override?.model?.trim() ||
    env.REVIEW_AI_MODEL?.trim() ||
    (isLegacyGateway
      ? 'auto/gemini-3.8-flash'
      : env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash');
  if (!/^[A-Za-z0-9._/-]{1,150}$/u.test(model) || !model.includes('gemini')) {
    throw Error('Gemini 原生协议需使用 Gemini 模型，其他模型请切换为 OpenAI 兼容协议。');
  }

  const customBaseUrl =
    override?.baseUrl?.trim() ||
    env.REVIEW_AI_BASE_URL?.trim() ||
    (isLegacyGateway ? env.MAGPIE_BASE_URL?.trim() || 'http://127.0.0.1:3425/v1' : '');

  if (!customBaseUrl) {
    const apiKey =
      override?.apiKey?.trim() ||
      env.GEMINI_API_KEY?.trim() ||
      env.REVIEW_AI_API_KEY?.trim() ||
      '';
    if (!apiKey) {
      throw Error(
        override
          ? '未配置第三方 API Key，无法进行云端研判。'
          : '未配置 GEMINI_API_KEY，无法进行云端研判。',
      );
    }
    return {
      provider: 'gemini',
      protocol: 'gemini',
      model,
      url: `${GOOGLE_GEMINI_ORIGIN}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
    };
  }

  const parsed = validateEndpointUrl(customBaseUrl);
  const originUrl = parsed.toString().replace(/\/+$/u, '');
  const isOfficialGoogle = parsed.origin === GOOGLE_GEMINI_ORIGIN;
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  const key = isLegacyGateway
    ? env.MAGPIE_API_KEY?.trim() || env.MAGPIE_TOKEN?.trim() || override?.apiKey?.trim() || ''
    : override?.apiKey?.trim() ||
      env.REVIEW_AI_API_KEY?.trim() ||
      (isOfficialGoogle ? env.GEMINI_API_KEY?.trim() : '') ||
      '';

  if (!isLoopback && !key) {
    throw Error('未配置第三方 API Key，无法进行云端研判。');
  }

  const normalizedOrigin = originUrl.replace(/\/v1beta$/u, '').replace(/\/v1$/u, '');
  return {
    provider: isOfficialGoogle ? 'gemini' : provider === 'gemini' ? 'third-party-gemini' : provider,
    protocol: 'gemini',
    model,
    url: `${normalizedOrigin}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      'content-type': 'application/json',
      ...(key
        ? isOfficialGoogle
          ? { 'x-goog-api-key': key }
          : { authorization: `Bearer ${key}` }
        : {}),
    },
  };
}

export interface ReviewAiOptions {
  signal?: AbortSignal;
  onDiagnostic?: (message: string) => void;
  send?: typeof fetch;
  wait?: RetryWait;
}

type MultimodalPart = Record<string, unknown>;

function toOpenAiContentParts(parts: readonly MultimodalPart[]): Array<Record<string, unknown>> {
  const converted: Array<Record<string, unknown>> = [];
  for (const part of parts) {
    if (typeof part.text === 'string') {
      converted.push({ type: 'text', text: part.text });
      continue;
    }
    const inlineData = part.inline_data as
      | { mime_type?: unknown; data?: unknown }
      | undefined;
    if (
      inlineData &&
      typeof inlineData.mime_type === 'string' &&
      typeof inlineData.data === 'string'
    ) {
      if (!inlineData.mime_type.startsWith('image/')) {
        throw Error('OpenAI 兼容 Endpoint 仅支持图片输入，视频模式请使用 Gemini 原生协议。');
      }
      converted.push({
        type: 'image_url',
        image_url: {
          url: `data:${inlineData.mime_type};base64,${inlineData.data}`,
        },
      });
    }
  }
  return converted;
}

function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function normalizeOpenAiResponse(payload: unknown): unknown {
  const raw = payload as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
    };
  } | null;

  const choice = raw?.choices?.[0];
  if (!choice) {
    throw Error('第三方 AI Endpoint 未返回有效结果。');
  }
  const content = choice.message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .filter((item) => item && typeof item.text === 'string')
            .map((item) => item.text!)
            .join('')
        : '';

  const finishReason =
    choice.finish_reason === 'length'
      ? 'MAX_TOKENS'
      : choice.finish_reason === 'content_filter'
        ? 'SAFETY'
        : 'STOP';

  return {
    candidates: [
      {
        finishReason,
        content: {
          parts: [{ text: stripJsonCodeFence(text) }],
        },
      },
    ],
    usageMetadata: {
      ...(Number.isInteger(raw?.usage?.prompt_tokens)
        ? { promptTokenCount: raw!.usage!.prompt_tokens }
        : {}),
      ...(Number.isInteger(raw?.usage?.completion_tokens)
        ? { candidatesTokenCount: raw!.usage!.completion_tokens }
        : {}),
      thoughtsTokenCount: 0,
    },
  };
}

export async function requestReviewAi(
  connection: ReviewAiConnection,
  parts: Record<string, unknown>[],
  schema: Record<string, unknown>,
  label: string,
  options: ReviewAiOptions = {},
) {
  const signal = AbortSignal.any([
    AbortSignal.timeout(120000),
    ...(options.signal ? [options.signal] : []),
  ]);

  const requestBody =
    connection.protocol === 'openai-compatible'
      ? {
          model: connection.model,
          messages: [
            {
              role: 'system',
              content: `你是严谨的行车记录仪辅助研判助手。必须只输出一个符合以下 JSON Schema 的合法 JSON 对象，禁止输出 Markdown 代码块或任何多余文字：\n${JSON.stringify(schema)}`,
            },
            {
              role: 'user',
              content: toOpenAiContentParts(parts),
            },
          ],
          response_format: { type: 'json_object' },
          max_tokens: 4096,
        }
      : {
          contents: [{ role: 'user', parts }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: 'MEDIUM' },
            maxOutputTokens: 8192,
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        };

  const response = await requestAiService(
    connection.url,
    {
      method: 'POST',
      headers: connection.headers,
      redirect: 'error',
      signal,
      body: JSON.stringify(requestBody),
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
  const parsed = await response.json();
  return connection.protocol === 'openai-compatible'
    ? normalizeOpenAiResponse(parsed)
    : parsed;
}
