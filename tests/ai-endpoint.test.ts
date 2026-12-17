import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { PluginContext, PluginListItem } from '../lib/plugins/contracts.ts';
import { resolveSignalChain, summarizeSignalChain } from '../lib/plugins/signal-chain.ts';
import { judgeCloudEvidence } from '../lib/recognition/cloud-judgment.ts';
import {
  buildOpenAiChatCompletionsUrl,
  requestReviewAi,
  reviewAiConnection,
} from '../lib/recognition/review-ai.ts';
import { judgmentPlugin } from '../plugins/builtin/judgment-gemini/index.ts';

void test('buildOpenAiChatCompletionsUrl and reviewAiConnection support OpenAI-compatible endpoints cleanly', () => {
  assert.equal(
    buildOpenAiChatCompletionsUrl(new URL('https://api.openai.com/v1')),
    'https://api.openai.com/v1/chat/completions',
  );
  assert.equal(
    buildOpenAiChatCompletionsUrl(new URL('https://dashscope.aliyuncs.com/compatible-mode/v1')),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  );
  assert.equal(
    buildOpenAiChatCompletionsUrl(new URL('https://api.deepseek.com')),
    'https://api.deepseek.com/v1/chat/completions',
  );
  assert.equal(
    buildOpenAiChatCompletionsUrl(new URL('https://proxy.example.com/custom/chat/completions')),
    'https://proxy.example.com/custom/chat/completions',
  );

  // Any multimodal model name works under openai-compatible protocol (not restricted to "gemini").
  const openaiConn = reviewAiConnection(
    { GEMINI_API_KEY: 'must-not-leak-google' },
    {
      protocol: 'openai-compatible',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-vl-max',
      apiKey: 'dashscope-key',
    },
  );
  assert.equal(openaiConn.protocol, 'openai-compatible');
  assert.equal(openaiConn.url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(openaiConn.headers.authorization, 'Bearer dashscope-key');
  assert.equal(openaiConn.headers['x-goog-api-key'], undefined);

  // Local loopback endpoints (e.g. Ollama) work without an API key, while remote HTTPS requires a key.
  const localOllama = reviewAiConnection(
    {},
    {
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5vl',
    },
  );
  assert.equal(localOllama.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(localOllama.headers.authorization, undefined);

  assert.throws(
    () =>
      reviewAiConnection(
        { GEMINI_API_KEY: 'must-not-leak' },
        { protocol: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
      ),
    /API Key/,
  );

  assert.throws(
    () =>
      reviewAiConnection(
        {},
        { protocol: 'openai-compatible', baseUrl: 'http://remote.example.com/v1', model: 'gpt-4o', apiKey: 'k' },
      ),
    /HTTPS/,
  );

  assert.throws(
    () => reviewAiConnection({ REVIEW_AI_PROVIDER: 'unknown' }),
    /gemini 或 openai-compatible/u,
  );
});

void test('requestReviewAi converts multimodal frames for OpenAI-compatible endpoints and normalizes JSON response', async () => {
  const connection = reviewAiConnection(
    {},
    {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      apiKey: 'sk-synthetic',
    },
  );
  const sampleFrames = [0, 1, 2].map((seconds) => ({
    role: (['before', 'during', 'after'] as const)[seconds],
    seconds,
    jpeg: Buffer.from(`frame-${seconds}`),
  }));

  const seenBodies: Array<{
    model: string;
    response_format?: { type: string };
    messages: Array<{ role: string; content: unknown }>;
  }> = [];

  const cloudResult = await judgeCloudEvidence(
    {
      frames: sampleFrames,
      target: {
        plate: '粤BTEST1',
        videoId: 'v1',
        fingerprint: 'fp1',
        offsetSeconds: 1,
        bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      },
      eventTime: '2026-09-04T04:00:01.000Z',
      startSeconds: 0,
      durationSeconds: 5,
      phenomena: ['none', 'solid-line'],
      evidenceKey: 'ev-key-1',
    },
    undefined,
    {
      connection,
      wait: async () => {},
      send: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}'));
        seenBodies.push(parsed);
        const isAudit = seenBodies.length === 2;
        const payloadJson = isAudit
          ? {
              checks: [0, 1, 2].map((observationIndex) => ({
                observationIndex,
                matchesTarget: true,
                supportsFact: true,
                reason: '画面核对一致',
                leftEvidence: '左侧虚线起点 (0.2,0.9)',
                rightEvidence: '右侧白色实线 (0.7,0.9)',
                leftMarking: 'dashed',
                rightMarking: 'solid',
                crossing: 'toward-solid',
                roadClaimSupported: true,
              })),
            }
          : {
              status: 'supported',
              phenomenonId: 'solid-line',
              explanation: '车辆向右跨越白色实线。',
              processComplete: true,
              missing: [],
              observations: [0, 1, 2].map((seconds) => ({
                seconds,
                fact: `第 ${seconds} 秒可见车辆轨迹`,
                targetVisible: true,
                roadVisible: true,
              })),
            };
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: `\`\`\`json\n${JSON.stringify(payloadJson)}\n\`\`\``,
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 40 },
          }),
          { status: 200 },
        );
      },
    },
  );

  assert.equal(seenBodies.length, 2);
  assert.equal(seenBodies[0].model, 'gpt-4o');
  assert.equal(seenBodies[0].response_format?.type, 'json_object');
  const userContent = seenBodies[0].messages[1].content as Array<{
    type: string;
    image_url?: { url: string };
  }>;
  assert.equal(
    userContent.filter((item) => item.type === 'image_url').length,
    3,
  );
  assert.ok(userContent.some((item) => item.image_url?.url.startsWith('data:image/jpeg;base64,')));
  assert.equal(cloudResult.status, 'supported');
  assert.equal(cloudResult.phenomenonId, 'solid-line');
  assert.equal(cloudResult.model, 'gpt-4o');
  assert.equal(cloudResult.usage.estimatedUsd, null);

  await assert.rejects(
    requestReviewAi(
      connection,
      [{ inline_data: { mime_type: 'video/mp4', data: 'AAAA' } }],
      { type: 'OBJECT' },
      '视频研判',
    ),
    /不支持直传视频|仅支持图片输入/,
  );
});

void test('builtin.judgment.gemini uses plugin protocol/baseUrl/model and validates via healthCheck', async () => {
  assert.equal(judgmentPlugin.manifest.name, '第三方 AI 研判');
  assert.equal(judgmentPlugin.manifest.secretSlots?.[0].label, '第三方 API Key');
  assert.deepEqual(judgmentPlugin.manifest.configSchema.properties.protocol?.enum, [
    'gemini',
    'openai-compatible',
  ]);

  const context: PluginContext = {
    configHash: 'cfg-hash-1',
    ref: {
      id: 'builtin.judgment.gemini',
      name: '第三方 AI 研判',
      version: '1.0.0',
      contentHash: 'content-hash-1',
    },
    config: {
      protocol: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o-mini',
    },
    secret: (slot) => (slot === 'api_key' ? 'or-secret' : undefined),
  };

  const health = await judgmentPlugin.healthCheck?.(context);
  assert.equal(health?.ok, true);
  assert.equal(health?.status, 'ready');
  assert.match(health?.message ?? '', /OpenAI 兼容 · openai\/gpt-4o-mini/);

  const badContext: PluginContext = {
    ...context,
    config: { protocol: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
    secret: () => undefined,
  };
  const pending = await judgmentPlugin.healthCheck?.(badContext);
  assert.equal(pending?.ok, false);
  assert.equal(pending?.status, 'pending_secret');

  // Verify judgeFrames invokes the plugin-configured OpenAI-compatible endpoint.
  const temp = mkdtempSync(join(tmpdir(), 'ai-plugin-frames-'));
  const prevFetch = globalThis.fetch;
  try {
    const framePath = join(temp, 'f0.jpg');
    writeFileSync(framePath, Buffer.from('jpeg-bytes'));
    let requestedUrl = '';
    globalThis.fetch = async (input) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  phenomenonId: 'none',
                  confidence: 0.9,
                  explanation: '未见违法跨越标线行为。',
                  evidence: {
                    processComplete: true,
                    explanation: '画面完整',
                    frames: [{ frameIndex: 0, targetAndRoadVisible: true, usefulness: 0.8, reason: '清晰' }],
                  },
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    };
    const applied = judgmentPlugin.apply(context) as {
      extensions: { 'analysis.judgment@1': ReturnType<typeof Object> };
    };
    const adapter = applied.extensions['analysis.judgment@1'] as {
      judgeFrames: (paths: readonly string[], phenomena: Record<string, string>) => Promise<{ phenomenonId: string } | null>;
    };
    const res = await adapter.judgeFrames([framePath], { none: '无违法' });
    assert.equal(requestedUrl, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(res?.phenomenonId, 'none');
  } finally {
    globalThis.fetch = prevFetch;
    rmSync(temp, { recursive: true, force: true });
  }
});

void test('resolveSignalChain resolves primary plugin, backups, pending Key, and bypass states across all 6 stages', () => {
  const mkPlugin = (
    id: string,
    name: string,
    point: PluginListItem['manifest']['provides'][number],
    opts: Partial<PluginListItem> = {},
  ): PluginListItem => ({
    id,
    name,
    version: '1.0.0',
    contentHash: `hash-${id}`,
    sourceKind: 'builtin',
    enabled: true,
    priority: 1,
    config: {},
    configRevision: 1,
    status: 'active',
    fixed: false,
    configuredSecrets: [],
    versions: [],
    permissions: { allowedOrigins: [], secretSlots: [] },
    manifest: {
      id,
      name,
      version: '1.0.0',
      hostApi: '^1.0',
      runtime: 'builtin',
      provides: [point],
      configSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    ...opts,
  });

  const list: PluginListItem[] = [
    mkPlugin('builtin.source.vantrue', 'Vantrue 记录仪', 'source.device@1', { priority: 1 }),
    mkPlugin('builtin.source.generic', '通用行车记录仪', 'source.device@1', { priority: 2 }),
    mkPlugin('builtin.anchor.photo', '拍照锚点', 'event.anchor@1', { isDefault: true }),
    mkPlugin('builtin.anchor.all-videos', '全部视频', 'event.anchor@1', { enabled: false }),
    mkPlugin('builtin.plate.hyperlpr3', 'HyperLPR3', 'plate.recognizer@1', { priority: 1 }),
    mkPlugin('builtin.plate.apple-vision', 'Apple Vision', 'plate.recognizer@1', { priority: 2 }),
    mkPlugin('builtin.geo.amap', '高德地图', 'geo.provider@1', {
      priority: 1,
      status: 'pending',
      permissions: { allowedOrigins: [], secretSlots: [{ key: 'amap_web_key', label: 'Key', required: true }] },
    }),
    mkPlugin('builtin.geo.apple', 'Apple 地图', 'geo.provider@1', { priority: 2 }),
    mkPlugin('builtin.judgment.gemini', '第三方 AI 研判', 'analysis.judgment@1', {
      enabled: false,
      status: 'disabled',
    }),
    mkPlugin('builtin.platform.offline', '本地/离线归档', 'platform.material@1', { isDefault: true }),
  ];

  const chain = resolveSignalChain(list, { 'event.anchor@1': 'builtin.anchor.photo' });
  assert.equal(chain.length, 6);
  assert.deepEqual(
    chain.map((node) => [node.index, node.primary?.id ?? null, node.led, node.backupCount]),
    [
      ['01', 'builtin.source.vantrue', 'active', 1],
      ['02', 'builtin.anchor.photo', 'active', 0],
      ['03', 'builtin.plate.hyperlpr3', 'active', 1],
      ['04', 'builtin.geo.amap', 'pending', 1],
      ['05', null, 'bypass', 0],
      ['06', 'builtin.platform.offline', 'active', 0],
    ],
  );
  assert.equal(chain[3].configurableTarget?.id, 'builtin.geo.amap');
  assert.deepEqual(
    chain.map((node) => [node.pedalModel, node.signalRole, node.pedalTone]),
    [
      ['01', 'SOURCE', 'titanium'],
      ['02', 'ANCHOR', 'amber'],
      ['03', 'PLATE OCR', 'emerald'],
      ['04', 'GEOCODE', 'cobalt'],
      ['05', 'AI ASSIST', 'violet'],
      ['06', 'EXPORT', 'crimson'],
    ],
  );
  assert.deepEqual(summarizeSignalChain(chain), {
    total: 6,
    activeCount: 4,
    pendingCount: 1,
    bypassCount: 1,
    errorCount: 0,
    totalBackups: 3,
    health: 'attention',
  });
});
