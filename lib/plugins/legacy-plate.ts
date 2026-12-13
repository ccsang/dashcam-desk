import { appleVisionPlugin, visionRecognizer } from '../../plugins/builtin/plate-apple-vision/index.ts';
import { hyperlprPlugin, hyperlprRecognizer } from '../../plugins/builtin/plate-hyperlpr3/index.ts';
import { auxiliaryPlatePlugin, auxiliaryRecognizer } from '../../plugins/builtin/plate-aux-onnx/index.ts';
import type { ActivePlugin } from './reconciler.ts';
import type { LegacyOcr } from './plate-script.ts';
export function legacyRecognizers(recognize?: LegacyOcr): ActivePlugin<'plate.recognizer@1'>[] {
  const adapters = [
    [appleVisionPlugin.manifest, visionRecognizer(undefined, recognize)],
    [hyperlprPlugin.manifest, hyperlprRecognizer(undefined, recognize)],
    [auxiliaryPlatePlugin.manifest, auxiliaryRecognizer()],
  ] as const;
  return adapters.map(([manifest, capability]) => {
    const {id, name, version} = manifest;
    return {manifest, capability, ref: {id, name, version, contentHash: ''}, configHash: ''};
  });
}
