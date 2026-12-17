import { createAmapPlugin } from './geo-amap/index.ts';
import { appleGeoPlugin } from './geo-apple/index.ts';
import { appleVisionPlugin } from './plate-apple-vision/index.ts';
import { hyperlprPlugin } from './plate-hyperlpr3/index.ts';
import { auxiliaryPlatePlugin } from './plate-aux-onnx/index.ts';
import {
  isVideoToolboxSuperResHostSupported,
  videoToolboxSuperResPlugin,
  type HostEnvInfo,
} from './plate-videotoolbox-sr/index.ts';
import { judgmentPlugin } from './judgment-gemini/index.ts';
import { genericSourcePlugin } from './source-generic/index.ts';
import { vantrueSourcePlugin } from './source-vantrue/index.ts';
import { offlineMaterialPlugin } from './platform-offline/index.ts';
import { photoAnchorPlugin } from './anchor-photo/index.ts';
import { lockedVideoAnchorPlugin } from './anchor-locked-video/index.ts';
import { allVideosAnchorPlugin } from './anchor-all-videos/index.ts';

export const builtinPlugins = [
  vantrueSourcePlugin,
  genericSourcePlugin,
  photoAnchorPlugin,
  lockedVideoAnchorPlugin,
  allVideosAnchorPlugin,
  offlineMaterialPlugin,
  createAmapPlugin(),
  appleGeoPlugin,
  appleVisionPlugin,
  hyperlprPlugin,
  auxiliaryPlatePlugin,
  videoToolboxSuperResPlugin,
  judgmentPlugin,
];

/**
 * Filters built-in plugins by current host capability so hardware-gated plugins
 * (e.g. macOS 26+ Apple Silicon VideoToolbox SR) stay invisible on unsupported hosts.
 */
export function selectHostBuiltinPlugins(env?: Partial<HostEnvInfo>) {
  const vtSupported = isVideoToolboxSuperResHostSupported(env);
  return builtinPlugins.filter(
    (plugin) => plugin.manifest.id !== videoToolboxSuperResPlugin.manifest.id || vtSupported,
  );
}

// The local server build supplies hashes of the reviewed implementation and its shipped adapters.
declare const __MYGO_BUILTIN_HASHES__: Record<string, string>;
export const builtinPluginHashes = typeof __MYGO_BUILTIN_HASHES__ === 'undefined' ? undefined : __MYGO_BUILTIN_HASHES__;
