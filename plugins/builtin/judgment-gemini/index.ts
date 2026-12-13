import { readFile } from 'node:fs/promises';
import { type JudgmentAdapter, type JudgmentResult, type PluginContext, type PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { judgeCloudEvidence, judgeCloudVideo, CLOUD_MODEL } from '../../../lib/recognition/cloud-judgment.ts';
import { spreadFrames } from '../../../lib/recognition/semantic-evidence.ts';
import { parseGeminiResponse } from '../../../lib/recognition/gemini-response.ts';
import { isDesktopTest } from '../../../lib/runtime/desktop-test.ts';


export async function analyzeViolationWithGemini(
  framePaths: readonly string[],
  phenomena: Record<string, string>,
  proxyPath?: string,
  options?: { apiKey?: string; model?: string; baseUrl?: string },
): Promise<JudgmentResult | null> {
  const apiKey = options?.apiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = options?.model?.trim() || CLOUD_MODEL;
  const origin = options?.baseUrl?.trim() ? options.baseUrl.trim().replace(/\/+$/u, '') : 'https://generativelanguage.googleapis.com';
  const parts: Array<Record<string, unknown>> = [{ text: `你是行车记录仪证据整理助手。按图片时间顺序判断画面中是否出现疑似驾驶现象。只描述可直接看见的行为，不做最终执法认定，不生成违法代码。phenomenonId 只能是：${Object.keys(phenomena).join(', ')}。若证据不足选 none。额外评估 evidence：processComplete 表示当前素材是否展示同一目标的行为前态、动作和结果，无法确定填null；explanation说明缺失证据。对每张图片按从0开始的frameIndex评估targetAndRoadVisible（同一目标与关键标线/信号共同可见，不确定null）、usefulness（0到1证据作用）、reason。视频模式frames返回空数组。不得将推测写成事实。` }];
  if(proxyPath)parts.push({inline_data:{mime_type:'video/mp4',data:(await readFile(proxyPath)).toString('base64')}});
  for (const path of (proxyPath?[]:spreadFrames(framePaths))) {
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: (await readFile(path)).toString('base64') } });
  }
  const response = await fetch(`${origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        thinkingConfig: {thinkingLevel: 'MEDIUM'},
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            phenomenonId: { type: 'STRING', enum: Object.keys(phenomena) },
            confidence: { type: 'NUMBER' },
            explanation: { type: 'STRING' },
            evidence:{type:'OBJECT',properties:{processComplete:{type:'BOOLEAN',nullable:true},explanation:{type:'STRING'},frames:{type:'ARRAY',items:{type:'OBJECT',properties:{frameIndex:{type:'INTEGER'},targetAndRoadVisible:{type:'BOOLEAN',nullable:true},usefulness:{type:'NUMBER'},reason:{type:'STRING'}},required:['frameIndex','targetAndRoadVisible','usefulness','reason']}}},required:['processComplete','explanation','frames']},
          },
          required: ['phenomenonId', 'confidence', 'explanation','evidence'],
        },
      },
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
  return parseGeminiResponse(await response.json(),Object.keys(phenomena),proxyPath?0:spreadFrames(framePaths).length);
}

export const geminiJudgment: JudgmentAdapter = {judgeEvidence: judgeCloudEvidence, judgeVideo: judgeCloudVideo, judgeFrames: analyzeViolationWithGemini};
function judgmentFromContext(context?: PluginContext): JudgmentAdapter {
  const apiKey = context?.secret('api_key') ?? process.env.GEMINI_API_KEY;
  const model = typeof context?.config.model === 'string' && context.config.model.trim() ? context.config.model.trim() : CLOUD_MODEL;
  const baseUrl = typeof context?.config.baseUrl === 'string' && context.config.baseUrl.trim() ? context.config.baseUrl.trim() : undefined;
  return {
    judgeEvidence: judgeCloudEvidence,
    judgeVideo: judgeCloudVideo,
    judgeFrames: (framePaths, phenomena, proxyPath) => analyzeViolationWithGemini(framePaths, phenomena, proxyPath, {apiKey, model, baseUrl}),
  };
}
export const judgmentPlugin: PluginDefinition = {
  manifest: {id:'builtin.judgment.gemini', name:'Gemini 辅助研判', version:'1.0.0', hostApi:'^1.0', runtime:'builtin',
    provides:['analysis.judgment@1'], needsNetwork:true,
    secretSlots:[{key:'api_key', label:'Gemini API Key', required:false}],
    configSchema:{type:'object', additionalProperties:false, properties:{
      model:{type:'string', title:'研判模型', default:CLOUD_MODEL, maxLength:120},
      baseUrl:{type:'string', title:'接口地址', default:'', maxLength:256},
    }}},
  apply: context => ({extensions:{'analysis.judgment@1': judgmentFromContext(context)}}),
  healthCheck(context) {
    const key = context.secret('api_key') ?? process.env.GEMINI_API_KEY;
    const ok = !isDesktopTest() && Boolean(key?.trim());
    return {ok, status: ok ? 'ready' : 'pending_secret', message: ok ? '研判连接已配置。' : '未配置 Gemini 研判连接。'};
  },
};
