import { isAbsolute } from 'node:path';
import type { PluginContext, PluginDefinition, PlateRecognizer } from '../../../lib/plugins/contracts.ts';
import { scopedOcrKey, type LegacyOcr } from '../../../lib/plugins/plate-script.ts';
import {
  checkHyperlprOnnxReady,
  recognizeHyperlprOnnx,
} from '../../../lib/recognition/hyperlpr-onnx.ts';

function configuredModelDir(context?: PluginContext): string | undefined {
  const value = String(context?.config.modelDir ?? '').trim();
  if (value && !isAbsolute(value)) {
    throw new Error('HyperLPR3 模型目录须为绝对路径。');
  }
  return value || undefined;
}

export function hyperlprRecognizer(
  context?: PluginContext,
  recognize?: LegacyOcr,
): PlateRecognizer {
  const modelDir = configuredModelDir(context);
  const threshold = Number(context?.config.confidence ?? 0.8);
  return {
    async recognize({ frames, signal, onStats }) {
      const paths = frames.map((frame) => frame.tempPath);
      const results = recognize
        ? await recognize(paths, 'hyperlpr3', modelDir ?? '', '', onStats)
        : await recognizeHyperlprOnnx(paths, {
            modelDir,
            confidence: threshold,
            signal,
            cacheKey: context && scopedOcrKey(context),
            onStats,
          });
      return {
        results: results.map((result) => ({
          ...result,
          engine: 'hyperlpr3',
          observations: result.observations.filter((item) => item.confidence >= threshold),
        })),
      };
    },
  };
}

export const hyperlprPlugin: PluginDefinition = {
  manifest: {
    id: 'builtin.plate.hyperlpr3',
    name: 'HyperLPR3',
    version: '2.0.0',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['plate.recognizer@1'],
    stages: ['full-frame', 'region-crop'],
    supportsRangeScan: true,
    consumesImage: true,
    defaultPriority: 2,
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modelDir: {
          type: 'string',
          title: '自定义模型目录（留空使用内置模型）',
          default: '',
          maxLength: 1024,
        },
        confidence: {
          type: 'number',
          title: '识别置信度下限',
          default: 0.8,
          minimum: 0.8,
          maximum: 1,
        },
      },
    },
  },
  apply(context) {
    return { extensions: { 'plate.recognizer@1': hyperlprRecognizer(context) } };
  },
  async healthCheck(context) {
    try {
      const modelDir = configuredModelDir(context);
      const status = await checkHyperlprOnnxReady(modelDir);
      if (!status.ok) {
        return { ok: false, message: status.message };
      }
      return {
        ok: true,
        message: status.message,
        versionTag: 'hyperlpr3-onnx-2.0',
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'HyperLPR3 ONNX 引擎不可用。',
      };
    }
  },
};
