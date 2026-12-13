import { emptyConfig, type PluginDefinition, type SourceDevice } from '../../../lib/plugins/contracts.ts';
import { parseFilenameTimestamp } from '../../../lib/media/date.ts';
import { defaultClockPolicy, genericContextKey } from '../../../lib/plugins/source-policy.ts';

export const genericSourceId = 'builtin.source.generic';
export const genericSource: SourceDevice = {
  detect: () => true,
  filenameTime: (file, timeZone) => parseFilenameTimestamp(file.name, {timeZone}),
  contextKey: genericContextKey,
  clock: defaultClockPolicy,
};
export const genericSourcePlugin: PluginDefinition = {
  manifest: {id: genericSourceId, name: '通用素材', version: '1.0.0', hostApi: '^1.0', runtime: 'builtin',
    provides: ['source.device@1'], defaultPriority: 10_000, configSchema: emptyConfig},
  fixed: true,
  apply: () => ({extensions: {'source.device@1': genericSource}}),
};
