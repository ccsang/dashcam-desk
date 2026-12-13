import { posix } from 'node:path';
import { emptyConfig, type PluginDefinition, type SourceDevice } from '../../../lib/plugins/contracts.ts';
import { parseFilenameTimestamp } from '../../../lib/media/date.ts';
import { parseGpsDat } from '../../../lib/media/gps-dat.ts';
import { defaultClockPolicy, genericContextKey } from '../../../lib/plugins/source-policy.ts';

const recordingPattern = /_([NE])_([A-Za-z])$/u;
function dateKey(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('');
}
export const vantrueSource: SourceDevice = {
  detect({entries}) {
    const names = new Set(entries.map(entry => entry.toLowerCase()));
    return (names.has('normal/') && (names.has('event/') || names.has('gps/'))) ||
      entries.some(entry => recordingPattern.test(entry.replace(/\.(mp4|mov)$/iu, '')));
  },
  filenameTime: ({name}, timeZone) => parseFilenameTimestamp(name.replace(/_([NE])_([A-Za-z])(?=\.[^.]+$)/u, ''), {timeZone}),
  contextKey(file) {
    const recording = recordingPattern.exec(file.name.replace(/\.[^.]+$/u, ''));
    if (!recording) return genericContextKey(file);
    const directory = posix.dirname(file.relativePath);
    const folder = posix.basename(directory).toLowerCase();
    const recorderFolder = (recording[1] === 'N' && folder === 'normal') || (recording[1] === 'E' && folder === 'event');
    return `${recorderFolder ? posix.dirname(directory) : directory}:camera:${recording[2]}`;
  },
  clock: {...defaultClockPolicy, watermarkCrop: {x: 0, y: 0.82, width: 1, height: 0.18}},
  sidecars(file, at, timeZone = 'Asia/Shanghai') {
    if (!Number.isFinite(at.getTime())) return [];
    const roots = new Set(['.']);
    for (let folder = posix.dirname(file.relativePath); folder !== '.' && !folder.startsWith('..'); folder = posix.dirname(folder))
      roots.add(folder);
    const days = new Set([0, -30_000, 30_000].map(delta => dateKey(new Date(at.getTime() + delta), timeZone)));
    return [...roots].flatMap(folder => [...days].flatMap(day => ['GPS', 'gps'].map(gps => ({relativePath: posix.join(folder, gps, `${day}.dat`)}))));
  },
  parseTrack: (text, timeZone) => parseGpsDat(text, {timeZone}),
};
export const vantrueSourcePlugin: PluginDefinition = {
  manifest: {id: 'builtin.source.vantrue', name: 'Vantrue 行车记录仪', version: '1.0.0', hostApi: '^1.0', runtime: 'builtin',
    provides: ['source.device@1'], defaultPriority: 10, configSchema: emptyConfig},
  apply: () => ({extensions: {'source.device@1': vantrueSource}}),
};
