import type { PluginContext, PluginDefinition, PlateRecognizer } from '../../../lib/plugins/contracts.ts';
import { scopedOcrKey } from '../../../lib/plugins/plate-script.ts';
import { auxiliaryPlateAvailable, readAuxiliaryPlate, type AuxiliaryPlateConfig } from '../../../lib/recognition/plate-aux.ts';

function auxConfig(context?: PluginContext): AuxiliaryPlateConfig {
  return {
    pythonPath: typeof context?.config.pythonPath === 'string' ? context.config.pythonPath : '',
    modelDir: typeof context?.config.modelDir === 'string' ? context.config.modelDir : '',
    confidence: typeof context?.config.confidence === 'number' ? context.config.confidence : .9,
  };
}

export function auxiliaryRecognizer(context?: PluginContext): PlateRecognizer {
  const config = auxConfig(context);
  return {async recognize({frames, targetBoxes = [], signal}) {
    const reads = await Promise.all(frames.map(frame => readAuxiliaryPlate(frame.tempPath, targetBoxes, signal,
      context && scopedOcrKey(context), config)));
    return {results: reads.flatMap(read => read.results),
      partialErrors: reads.some(read => !read.available) ? ['补读模型文件、哈希或运行环境不可用。'] : []};
  }};
}
export const auxiliaryPlatePlugin: PluginDefinition = {
  manifest: {id: 'builtin.plate.aux-onnx', name: 'ONNX 车牌补读', version: '1.0.0', hostApi: '^1.0', runtime: 'trusted-local',
    provides: ['plate.recognizer@1'], stages: ['target-refine'], acceptsTargetBoxes: true, supportsRangeScan: false, consumesImage: true,
    defaultPriority: 3, configSchema: {type: 'object', additionalProperties: false, properties: {
      pythonPath: {type: 'string', title: 'Python 路径', default: '', maxLength: 1024},
      modelDir: {type: 'string', title: '模型目录', default: '', maxLength: 1024},
      confidence: {type: 'number', title: '补读置信度下限', default: .9, minimum: .8, maximum: 1},
    }}},
  apply(context) {return {extensions: {'plate.recognizer@1': auxiliaryRecognizer(context)}};},
  async healthCheck(context) {
    try {
      const ok = await auxiliaryPlateAvailable(auxConfig(context));
      return {ok, message: ok ? 'ONNX 模型哈希已校验，补读可用。' : 'ONNX 模型、校验清单或依赖环境不可用。', versionTag: 'plate-aux-onnx'};
    } catch (error) {
      return {ok: false, message: error instanceof Error ? error.message : 'ONNX 补读配置无效。'};
    }
  },
};
