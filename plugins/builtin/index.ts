import { createAmapPlugin } from './geo-amap/index.ts';
import { appleGeoPlugin } from './geo-apple/index.ts';
import { appleVisionPlugin } from './plate-apple-vision/index.ts';
import { hyperlprPlugin } from './plate-hyperlpr3/index.ts';
import { auxiliaryPlatePlugin } from './plate-aux-onnx/index.ts';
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
  judgmentPlugin,
];

// The local server build supplies hashes of the reviewed implementation and its shipped adapters.
declare const __MYGO_BUILTIN_HASHES__: Record<string, string>;
export const builtinPluginHashes = typeof __MYGO_BUILTIN_HASHES__ === 'undefined' ? undefined : __MYGO_BUILTIN_HASHES__;
