import { readFile } from 'node:fs/promises';
import { type JudgmentAdapter, type JudgmentResult, type PluginContext, type PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { judgeCloudEvidence, judgeCloudVideo, CLOUD_MODEL } from '../../../lib/recognition/cloud-judgment.ts';
import { spreadFrames } from '../../../lib/recognition/semantic-evidence.ts';
import { parseGeminiResponse } from '../../../lib/recognition/gemini-response.ts';
import {
  requestReviewAi,
  reviewAiConnection,
  type ReviewAiOverride,
  type ReviewAiProtocol,
} from '../../../lib/recognition/review-ai.ts';
import { isDesktopTest } from '../../../lib/runtime/desktop-test.ts';

function overrideFromContext(context?: PluginContext): ReviewAiOverride {
  const protocol: ReviewAiProtocol | undefined =
    context?.config.protocol === 'openai-compatible' || context?.config.protocol === 'gemini'
      ? context.config.protocol
      : undefined;
  const baseUrl =
    typeof context?.config.baseUrl === 'string' && context.config.baseUrl.trim()
      ? context.config.baseUrl.trim()
      : undefined;
  const model =
    typeof context?.config.model === 'string' && context.config.model.trim()
      ? context.config.model.trim()
      : undefined;
  const apiKey = context?.secret('api_key');
  return {
    ...(protocol ? { protocol } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
}

export async function analyzeViolationWithGemini(
  framePaths: readonly string[],
  phenomena: Record<string, string>,
  proxyPath?: string,
  options?: { apiKey?: string; model?: string; baseUrl?: string; protocol?: ReviewAiProtocol },
): Promise<JudgmentResult | null> {
  let connection;
  try {
    connection = reviewAiConnection(process.env, {
      protocol: options?.protocol,
      baseUrl: options?.baseUrl,
      model: options?.model,
      apiKey: options?.apiKey,
    });
  } catch {
    return null;
  }

  const schema = {
    type: 'OBJECT',
    properties: {
      phenomenonId: { type: 'STRING', enum: Object.keys(phenomena) },
      confidence: { type: 'NUMBER' },
      explanation: { type: 'STRING' },
      evidence: {
        type: 'OBJECT',
        properties: {
          processComplete: { type: 'BOOLEAN', nullable: true },
          explanation: { type: 'STRING' },
          frames: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                frameIndex: { type: 'INTEGER' },
                targetAndRoadVisible: { type: 'BOOLEAN', nullable: true },
                usefulness: { type: 'NUMBER' },
                reason: { type: 'STRING' },
              },
              required: ['frameIndex', 'targetAndRoadVisible', 'usefulness', 'reason'],
            },
          },
        },
        required: ['processComplete', 'explanation', 'frames'],
      },
    },
    required: ['phenomenonId', 'confidence', 'explanation', 'evidence'],
  };

  const parts: Array<Record<string, unknown>> = [
    {
      text: `你是行车记录仪证据整理助手。按图片时间顺序判断画面中是否出现疑似驾驶现象。只描述可直接看见的行为，不做最终执法认定，不生成违法代码。phenomenonId 只能是：${Object.keys(phenomena).join(', ')}。若证据不足选 none。额外评估 evidence：processComplete 表示当前素材是否展示同一目标的行为前态、动作和结果，无法确定填null；explanation说明缺失证据。对每张图片按从0开始的frameIndex评估targetAndRoadVisible（同一目标与关键标线/信号共同可见，不确定null）、usefulness（0到1证据作用）、reason。视频模式frames返回空数组。不得将推测写成事实。`,
    },
  ];
  if (proxyPath) {
    parts.push({ inline_data: { mime_type: 'video/mp4', data: (await readFile(proxyPath)).toString('base64') } });
  }
  const selectedFrames = proxyPath ? [] : spreadFrames(framePaths);
  for (const path of selectedFrames) {
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: (await readFile(path)).toString('base64') } });
  }

  const payload = await requestReviewAi(connection, parts, schema, '云端研判', { wait: async () => {} });
  return parseGeminiResponse(payload, Object.keys(phenomena), selectedFrames.length);
}

export const geminiJudgment: JudgmentAdapter = {
  judgeEvidence: judgeCloudEvidence,
  judgeVideo: judgeCloudVideo,
  judgeFrames: analyzeViolationWithGemini,
};

function judgmentFromContext(context?: PluginContext): JudgmentAdapter {
  const override = overrideFromContext(context);
  return {
    judgeEvidence: (input, onRound, options) =>
      judgeCloudEvidence(input, onRound, {
        ...options,
        connection: reviewAiConnection(process.env, override),
      }),
    judgeVideo: (input) =>
      judgeCloudVideo(input, {
        connection: reviewAiConnection(process.env, override),
      }),
    judgeFrames: (framePaths, phenomena, proxyPath) =>
      analyzeViolationWithGemini(framePaths, phenomena, proxyPath, {
        protocol: override.protocol,
        baseUrl: override.baseUrl,
        model: override.model,
        apiKey: override.apiKey,
      }),
  };
}

export const judgmentPlugin: PluginDefinition = {
  manifest: {
    id: 'builtin.judgment.gemini',
    name: '第三方 AI 研判',
    version: '1.0.0',
    description: '接入 Gemini 或任意 OpenAI 兼容多模态 Endpoint 辅助研判',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['analysis.judgment@1'],
    needsNetwork: true,
    secretSlots: [{ key: 'api_key', label: '第三方 API Key', required: false }],
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        protocol: {
          type: 'string',
          title: '接口协议',
          enum: ['gemini', 'openai-compatible'],
          default: 'gemini',
        },
        baseUrl: {
          type: 'string',
          title: 'API Endpoint（Base URL）',
          default: '',
          maxLength: 256,
        },
        model: {
          type: 'string',
          title: '研判模型',
          default: CLOUD_MODEL,
          maxLength: 120,
        },
      },
    },
  },
  apply: (context) => ({ extensions: { 'analysis.judgment@1': judgmentFromContext(context) } }),
  healthCheck(context) {
    if (isDesktopTest()) {
      return { ok: false, status: 'unavailable', message: '隔离测试中已禁用外部 AI 请求。' };
    }
    try {
      const conn = reviewAiConnection(process.env, overrideFromContext(context));
      const protocolLabel = conn.protocol === 'openai-compatible' ? 'OpenAI 兼容' : 'Gemini';
      return {
        ok: true,
        status: 'ready',
        message: `已就绪（${protocolLabel} · ${conn.model}）。`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : '未配置第三方 AI 研判连接。';
      const pendingSecret = /API Key|GEMINI_API_KEY/u.test(message);
      return {
        ok: false,
        status: pendingSecret ? 'pending_secret' : 'unavailable',
        message,
      };
    }
  },
};
