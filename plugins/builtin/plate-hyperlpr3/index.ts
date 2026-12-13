import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import type { PluginContext, PluginDefinition, PlateRecognizer } from '../../../lib/plugins/contracts.ts';
import { recognizeScript, runLocalTool, scopedOcrKey, type LegacyOcr } from '../../../lib/plugins/plate-script.ts';

const script = () => resolve('scripts/hyperlpr-json.py');
function python(context?: PluginContext) {
  const path = String(context?.config.pythonPath ?? '');
  if (path && !isAbsolute(path)) throw new Error('HyperLPR3 Python 路径须为绝对路径。');
  return path || process.env.HYPERLPR_PYTHON || resolve('.data/hyperlpr-venv/bin/python');
}
const readiness = `from importlib.metadata import version
from pathlib import Path
import cv2, numpy, onnxruntime
assert version('hyperlpr3') == '0.1.3'
dir = Path.home() / '.hyperlpr3' / '20230229' / 'onnx'
assert all((dir / name).is_file() for name in ('y5fu_640x_sim.onnx', 'rpv3_mdict_160_r3.onnx', 'litemodel_cls_96x_r1.onnx'))`;
export function hyperlprRecognizer(context?: PluginContext, recognize?: LegacyOcr): PlateRecognizer {
  const binary = python(context);
  const threshold = Number(context?.config.confidence ?? .8);
  return {async recognize({frames, signal, onStats}) {
    if (!recognize) await access(binary, constants.X_OK);
    const paths = frames.map(frame => frame.tempPath);
    const results = recognize ? await recognize(paths, 'hyperlpr3', script(), binary, onStats) :
      await recognizeScript(paths, 'hyperlpr3', script(), binary, onStats, {signal, cacheKey: context && scopedOcrKey(context), batchSize: 4});
    return {results: results.map(result => ({...result, engine: 'hyperlpr3',
      observations: result.observations.filter(item => item.confidence >= threshold)}))};
  }};
}
export const hyperlprPlugin: PluginDefinition = {
  manifest: {id: 'builtin.plate.hyperlpr3', name: 'HyperLPR3', version: '1.0.0', hostApi: '^1.0', runtime: 'trusted-local',
    provides: ['plate.recognizer@1'], stages: ['full-frame', 'region-crop'], supportsRangeScan: true, consumesImage: true,
    defaultPriority: 2, configSchema: {type: 'object', additionalProperties: false, properties: {
      pythonPath: {type: 'string', title: 'Python 路径', default: '', maxLength: 1024},
      confidence: {type: 'number', title: '识别置信度下限', default: .8, minimum: .8, maximum: 1},
    }}},
  apply(context) {return {extensions: {'plate.recognizer@1': hyperlprRecognizer(context)}};},
  async healthCheck(context) {
    try {
      await Promise.all([access(python(context), constants.X_OK), access(script())]);
      await runLocalTool(python(context), ['-c', readiness], {timeout: 8000, maxBuffer: 8192});
      return {ok: true, message: 'HyperLPR3 及本地模型可用。', versionTag: 'hyperlpr3-0.1.3'};
    } catch {return {ok: false, message: '找不到可用的 HyperLPR3 Python 环境或本地模型。'};}
  },
};
