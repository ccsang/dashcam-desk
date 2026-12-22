/**
 * Single source of truth for built-in plugin source files included in `__MYGO_BUILTIN_HASHES__`.
 * Enforced mechanically by `tests/repo-invariants.test.ts`.
 *
 * Format: `{ [pluginId]: [builtinSubdirName, ...relativeSupportFiles] }`
 */
export const builtinPluginFiles = {
  'builtin.source.vantrue': ['source-vantrue', 'lib/media/date.ts', 'lib/media/gps-dat.ts', 'lib/plugins/source-policy.ts'],
  'builtin.source.generic': ['source-generic', 'lib/media/date.ts', 'lib/plugins/source-policy.ts'],
  'builtin.anchor.photo': ['anchor-photo'],
  'builtin.anchor.locked-video': ['anchor-locked-video'],
  'builtin.anchor.all-videos': ['anchor-all-videos', 'plugins/builtin/anchor-locked-video/index.ts'],
  'builtin.platform.offline': ['platform-offline', 'lib/export/case-summary.ts'],
  'builtin.geo.amap': ['geo-amap', 'lib/recognition/map-roads.ts', 'lib/recognition/location-fields.ts'],
  'builtin.geo.apple': ['geo-apple', 'scripts/reverse-geocode-json.swift'],
  'builtin.plate.apple-vision': ['plate-apple-vision', 'scripts/vision-ocr.m', 'scripts/vision-text-json.swift', 'lib/plugins/plate-script.ts'],
  'builtin.plate.hyperlpr3': ['plate-hyperlpr3', 'lib/recognition/hyperlpr-onnx.ts', 'lib/plugins/plate-script.ts'],
  'builtin.plate.aux-onnx': ['plate-aux-onnx', 'scripts/plate-target-json.py', 'lib/recognition/plate-aux.ts'],
  'builtin.plate.videotoolbox-sr': ['plate-videotoolbox-sr', 'scripts/vt-sr-ocr.m', 'lib/plugins/plate-script.ts'],
  'builtin.judgment.gemini': ['judgment-gemini', 'lib/recognition/cloud-judgment.ts', 'lib/recognition/review-ai.ts'],
};
