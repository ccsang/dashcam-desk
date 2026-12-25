import { appleVisionPlugin, visionRecognizer } from '../../plugins/builtin/plate-apple-vision/index.ts';
import { hyperlprPlugin, hyperlprRecognizer } from '../../plugins/builtin/plate-hyperlpr3/index.ts';
import { auxiliaryPlatePlugin, auxiliaryRecognizer } from '../../plugins/builtin/plate-aux-onnx/index.ts';
import {
  isVideoToolboxSuperResHostSupported,
  videoToolboxSuperResPlugin,
  videoToolboxSuperResRecognizer,
} from '../../plugins/builtin/plate-videotoolbox-sr/index.ts';
import type { ActivePlugin } from './reconciler.ts';
import type { LegacyOcr } from './plate-script.ts';
export function legacyRecognizers(recognize?: LegacyOcr): ActivePlugin<'plate.recognizer@1'>[] {
  const adapters: Array<readonly [ActivePlugin<'plate.recognizer@1'>['manifest'], ActivePlugin<'plate.recognizer@1'>['capability']]> = [
    [appleVisionPlugin.manifest, visionRecognizer(undefined, recognize)],
    [hyperlprPlugin.manifest, hyperlprRecognizer(undefined, recognize)],
    [auxiliaryPlatePlugin.manifest, auxiliaryRecognizer()],
  ];
  if (!recognize && isVideoToolboxSuperResHostSupported()) {
    adapters.push([videoToolboxSuperResPlugin.manifest, videoToolboxSuperResRecognizer()]);
  }
  return adapters.map(([manifest, capability]) => {
    const {id, name, version} = manifest;
    return {manifest, capability, ref: {id, name, version, contentHash: ''}, configHash: ''};
  });
}
