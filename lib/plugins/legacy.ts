// Compatibility adapters for the established server entry points and v7 artifacts.
export { vantrueSource as legacySource } from '../../plugins/builtin/source-vantrue/index.ts';
export { offlineMaterial, offlineMaterialId } from '../../plugins/builtin/platform-offline/index.ts';
export { geminiJudgment as legacyJudgment } from '../../plugins/builtin/judgment-gemini/index.ts';
