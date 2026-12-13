import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { emptyConfig, type PluginContext, type PluginDefinition, type PlateRecognizer } from '../../../lib/plugins/contracts.ts';
import { recognizeScript, runLocalTool, scopedOcrKey, type LegacyOcr } from '../../../lib/plugins/plate-script.ts';

const script = () => resolve('scripts/vision-text-json.swift');
const swift = '/usr/bin/swift';
export function visionRecognizer(context?: PluginContext, recognize?: LegacyOcr): PlateRecognizer {
  return {async recognize({frames, signal, onStats}) {
    const paths = frames.map(frame => frame.tempPath);
    const results = recognize ? await recognize(paths, 'vision', script(), swift, onStats) :
      await recognizeScript(paths, 'vision', script(), swift, onStats, {signal, cacheKey: context && scopedOcrKey(context)});
    return {results: results.map(result => ({...result, engine: 'vision'}))};
  }};
}
export const appleVisionPlugin: PluginDefinition = {
  manifest: {id: 'builtin.plate.apple-vision', name: 'Apple Vision', version: '1.0.0', hostApi: '^1.0', runtime: 'trusted-local', platforms: ['darwin'],
    provides: ['plate.recognizer@1'], stages: ['scene-ocr', 'region-crop'], supportsRangeScan: true, consumesImage: true,
    defaultPriority: 1, configSchema: emptyConfig},
  apply(context) {return {extensions: {'plate.recognizer@1': visionRecognizer(context)}};},
  async healthCheck() {
    try {
      await access(script());
      await runLocalTool(swift, ['-e', 'import Vision\nprint("vision-ready")'], {timeout: 15_000, maxBuffer: 4096});
      return {ok: true, message: 'Apple Vision 可用。', versionTag: 'apple-vision'};
    } catch {return {ok: false, message: 'Apple Vision 或本机 Swift 运行环境不可用。'};}
  },
};
