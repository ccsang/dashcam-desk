'use client';

import * as React from 'react';
import { ChevronDown, ChevronRight, ExternalLink, HelpCircle } from 'lucide-react';
import type { ReviewAiProtocol } from '@/lib/recognition/review-ai';

export interface AiEndpointPreset {
  id: string;
  label: string;
  protocol: ReviewAiProtocol;
  baseUrl: string;
  defaultModel: string;
  docsUrl: string;
  linkText: string;
  navPath: readonly [string, string, string];
  keyHint: string;
}

export const AI_ENDPOINT_PRESETS: readonly AiEndpointPreset[] = [
  {
    id: 'gemini',
    label: 'Google Gemini 官方',
    protocol: 'gemini',
    baseUrl: '',
    defaultModel: 'gemini-3.8-flash',
    docsUrl: 'https://aistudio.google.com/apikey',
    linkText: '打开 Google AI Studio 获取 Key',
    navPath: ['Google AI Studio', 'Get API key', 'Create API key'],
    keyHint: '直接填写第三方 API Key 即可；Base URL 留空默认使用官方接口',
  },
  {
    id: 'openai',
    label: 'OpenAI 官方',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    docsUrl: 'https://platform.openai.com/api-keys',
    linkText: '打开 OpenAI API Keys 页面',
    navPath: ['OpenAI Platform', 'API keys', 'Create new secret key'],
    keyHint: '请选用具备视觉识别能力的多模态模型（如 gpt-4o / gpt-4.1）',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter 聚合网关',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    docsUrl: 'https://openrouter.ai/keys',
    linkText: '打开 OpenRouter Keys 页面',
    navPath: ['OpenRouter', 'Keys', 'Create Key'],
    keyHint: '统一 OpenAI 兼容端点，可切换 Gemini / Claude / GPT / Qwen 等视觉模型',
  },
  {
    id: 'bailian',
    label: '阿里云百炼（通义千问）',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-max',
    docsUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    linkText: '打开阿里云百炼 API-KEY 管理',
    navPath: ['阿里云百炼控制台', 'API-KEY', '创建我的 API-KEY'],
    keyHint: '推荐使用 qwen-vl-max 或 qwen2.5-vl-72b-instruct 等视觉模型',
  },
  {
    id: 'siliconflow',
    label: '硅基流动（SiliconFlow）',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    docsUrl: 'https://cloud.siliconflow.cn/account/ak',
    linkText: '打开硅基流动 API 密钥页',
    navPath: ['硅基流动', 'API 密钥', '新建 API 密钥'],
    keyHint: '请填写支持图像输入的多模态视觉模型 ID',
  },
  {
    id: 'ollama',
    label: '本地 Ollama（免 Key）',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5vl',
    docsUrl: 'https://ollama.com/library',
    linkText: '查看 Ollama 视觉模型库',
    navPath: ['本地 ollama serve', 'ollama pull 视觉模型', 'API Key 可留空'],
    keyHint: '本机回环地址无需 API Key，模型需支持图文多模态输入',
  },
  {
    id: 'custom-openai',
    label: '自定义 OpenAI 兼容 Endpoint',
    protocol: 'openai-compatible',
    baseUrl: '',
    defaultModel: 'gpt-4o',
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
    linkText: '查看 OpenAI Chat Completions 接口格式',
    navPath: ['服务商控制台', '复制 Base URL', '创建 API Key'],
    keyHint: '兼容所有提供 /v1/chat/completions 多模态图像输入的第三方网关与中转',
  },
] as const;

export function detectAiPreset(protocol: unknown, baseUrl: unknown): AiEndpointPreset {
  const normalizedProtocol: ReviewAiProtocol =
    protocol === 'openai-compatible' ? 'openai-compatible' : 'gemini';
  const normalizedUrl = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/u, '') : '';
  if (normalizedProtocol === 'gemini' && !normalizedUrl) {
    return AI_ENDPOINT_PRESETS[0];
  }
  const matched = AI_ENDPOINT_PRESETS.find(
    (preset) =>
      preset.protocol === normalizedProtocol &&
      preset.baseUrl &&
      normalizedUrl.startsWith(preset.baseUrl),
  );
  if (matched) return matched;
  return normalizedProtocol === 'openai-compatible'
    ? AI_ENDPOINT_PRESETS[AI_ENDPOINT_PRESETS.length - 1]
    : AI_ENDPOINT_PRESETS[0];
}

function AmapKeyDiagram() {
  return (
    <svg
      viewBox="0 0 560 154"
      role="img"
      aria-label="高德开放平台创建 Web服务 Key 步骤示意图：进入应用管理，添加 Key，服务平台必须勾选 Web服务，复制生成的 Key"
      className="mygo-key-diagram"
    >
      <rect x="1" y="1" width="558" height="152" rx="8" fill="#ffffff" stroke="#e1e3e9" />
      {/* Step 1 */}
      <rect x="14" y="14" width="160" height="126" rx="6" fill="#f8f9fb" stroke="#e1e3e9" />
      <text x="26" y="34" fontSize="11" fontWeight="600" fill="#191a1f">1. 我的应用 → 添加 Key</text>
      <rect x="26" y="46" width="136" height="22" rx="4" fill="#ffffff" stroke="#d5d8e2" />
      <text x="34" y="61" fontSize="10.5" fill="#595e69">应用管理 / 创建新应用</text>
      <rect x="26" y="76" width="84" height="24" rx="4" fill="#191a1f" />
      <text x="68" y="92" fontSize="10.5" fontWeight="600" fill="#ffffff" textAnchor="middle">+ 添加 Key</text>
      <text x="26" y="122" fontSize="10" fill="#595e69">console.amap.com</text>

      {/* Arrow 1 -> 2 */}
      <path d="M178 77 L194 77 M190 73 L194 77 L190 81" stroke="#595e69" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />

      {/* Step 2 */}
      <rect x="198" y="14" width="176" height="126" rx="6" fill="#f8f9fb" stroke="#e1e3e9" />
      <text x="210" y="34" fontSize="11" fontWeight="600" fill="#191a1f">2. 勾选正确的服务平台</text>
      <rect x="210" y="44" width="152" height="26" rx="4" fill="#edf6f0" stroke="#278052" strokeWidth="1.4" />
      <circle cx="223" cy="57" r="5" fill="#278052" />
      <path d="M220.5 57 L222.5 59 L226 55" stroke="#ffffff" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      <text x="234" y="61" fontSize="11" fontWeight="600" fill="#1b5e3a">Web服务（务必选此项）</text>
      <rect x="210" y="76" width="152" height="24" rx="4" fill="#ffffff" stroke="#e1e3e9" />
      <circle cx="223" cy="88" r="4.5" fill="none" stroke="#9ba1ae" />
      <text x="234" y="92" fontSize="10.5" fill="#757b88">Web端 (JS API) ✕ 勿选</text>
      <text x="210" y="122" fontSize="10" fill="#595e69">逆地理与路名检索依赖 Web服务</text>

      {/* Arrow 2 -> 3 */}
      <path d="M378 77 L394 77 M390 73 L394 77 L390 81" stroke="#595e69" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />

      {/* Step 3 */}
      <rect x="398" y="14" width="148" height="126" rx="6" fill="#f8f9fb" stroke="#e1e3e9" />
      <text x="410" y="34" fontSize="11" fontWeight="600" fill="#191a1f">3. 复制并粘贴 Key</text>
      <rect x="410" y="46" width="124" height="26" rx="4" fill="#ffffff" stroke="#d5d8e2" />
      <text x="418" y="63" fontSize="10.5" fontFamily="monospace" fill="#191a1f">e9a4••••••8f21</text>
      <rect x="410" y="80" width="124" height="22" rx="4" fill="#edf0fa" stroke="#465bc5" />
      <text x="472" y="95" fontSize="10.5" fontWeight="600" fill="#2d4298" textAnchor="middle">粘贴保存并测试可用性</text>
      <text x="410" y="122" fontSize="10" fill="#595e69">仅存储于本机密钥库</text>
    </svg>
  );
}

function AiEndpointDiagram({ preset }: { preset: AiEndpointPreset }) {
  return (
    <svg
      viewBox="0 0 560 154"
      role="img"
      aria-label={`${preset.label} 获取 Key 与 Endpoint 配置示意图`}
      className="mygo-key-diagram"
    >
      <rect x="1" y="1" width="558" height="152" rx="8" fill="#ffffff" stroke="#e1e3e9" />
      {/* Step 1: Console nav */}
      <rect x="14" y="14" width="166" height="126" rx="6" fill="#f8f9fb" stroke="#e1e3e9" />
      <text x="26" y="34" fontSize="11" fontWeight="600" fill="#191a1f">1. 在控制台创建 API Key</text>
      <rect x="26" y="45" width="142" height="20" rx="4" fill="#ffffff" stroke="#e1e3e9" />
      <text x="33" y="59" fontSize="10" fill="#595e69">{preset.navPath[0]}</text>
      <rect x="26" y="70" width="142" height="20" rx="4" fill="#ffffff" stroke="#e1e3e9" />
      <text x="33" y="84" fontSize="10" fill="#595e69">{preset.navPath[1]}</text>
      <rect x="26" y="96" width="142" height="24" rx="4" fill="#191a1f" />
      <text x="97" y="112" fontSize="10.5" fontWeight="600" fill="#ffffff" textAnchor="middle">{preset.navPath[2]}</text>

      <path d="M184 77 L200 77 M196 73 L200 77 L196 81" stroke="#595e69" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />

      {/* Step 2: Endpoint + Model + Key */}
      <rect x="204" y="14" width="342" height="126" rx="6" fill="#f8f9fb" stroke="#e1e3e9" />
      <text x="216" y="34" fontSize="11" fontWeight="600" fill="#191a1f">2. 核对协议、Endpoint、模型与 Key</text>

      <text x="216" y="56" fontSize="10" fill="#595e69">协议</text>
      <rect x="268" y="43" width="106" height="20" rx="4" fill="#edf0fa" stroke="#465bc5" />
      <text x="321" y="57" fontSize="10" fontWeight="600" fill="#2d4298" textAnchor="middle">
        {preset.protocol === 'openai-compatible' ? 'OpenAI 兼容' : 'Gemini 原生'}
      </text>

      <text x="384" y="56" fontSize="10" fill="#595e69">模型</text>
      <rect x="412" y="43" width="122" height="20" rx="4" fill="#ffffff" stroke="#d5d8e2" />
      <text x="418" y="57" fontSize="9.5" fontFamily="monospace" fill="#191a1f">
        {preset.defaultModel.slice(0, 18)}
      </text>

      <text x="216" y="83" fontSize="10" fill="#595e69">地址</text>
      <rect x="268" y="70" width="266" height="20" rx="4" fill="#ffffff" stroke="#d5d8e2" />
      <text x="275" y="84" fontSize="9.5" fontFamily="monospace" fill="#191a1f">
        {preset.baseUrl || (preset.protocol === 'gemini' ? '留空即默认官方 Google Endpoint' : 'https://你的服务商域名/v1')}
      </text>

      <text x="216" y="110" fontSize="10" fill="#595e69">密钥</text>
      <rect x="268" y="97" width="174" height="20" rx="4" fill="#ffffff" stroke="#278052" />
      <text x="275" y="111" fontSize="10" fontFamily="monospace" fill="#191a1f">
        {preset.id === 'ollama' ? '可留空（本地回环）' : 'sk-•••••• / AIza••••••'}
      </text>
      <rect x="450" y="97" width="84" height="20" rx="4" fill="#191a1f" />
      <text x="492" y="111" fontSize="10" fontWeight="600" fill="#ffffff" textAnchor="middle">保存并测试</text>
      <text x="216" y="132" fontSize="9.5" fill="#595e69">{preset.keyHint}</text>
    </svg>
  );
}

export function PluginKeyGuide({
  kind,
  preset,
  defaultOpen = false,
}: {
  kind: 'amap' | 'ai';
  preset?: AiEndpointPreset;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  const touchedRef = React.useRef(false);
  React.useEffect(() => {
    if (defaultOpen && !touchedRef.current) setOpen(true);
  }, [defaultOpen]);
  const activePreset = preset ?? AI_ENDPOINT_PRESETS[0];
  const docsUrl = kind === 'amap' ? 'https://console.amap.com/dev/key/app' : activePreset.docsUrl;
  const linkText = kind === 'amap' ? '前往高德开放平台获取 Web服务 Key' : activePreset.linkText;

  return (
    <div className="mygo-key-guide">
      <div className="mygo-key-guide-bar">
        <button
          type="button"
          className="mygo-key-guide-toggle"
          aria-expanded={open}
          onClick={() => {
            touchedRef.current = true;
            setOpen((current) => !current);
          }}
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          <HelpCircle className="size-3.5" />
          <span>获取方式与图解</span>
        </button>
        <a
          href={docsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mygo-key-guide-link"
        >
          <span>{linkText}</span>
          <ExternalLink className="size-3" />
        </a>
      </div>
      {open ? (
        <div className="mygo-key-guide-panel">
          {kind === 'amap' ? <AmapKeyDiagram /> : <AiEndpointDiagram preset={activePreset} />}
        </div>
      ) : null}
    </div>
  );
}
