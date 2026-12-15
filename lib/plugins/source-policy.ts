import { posix, relative, sep } from 'node:path';
import type { SourceDevice, SourceFile } from './contracts.ts';

export const defaultClockPolicy: SourceDevice['clock'] = {
  needsCheck: (name, conflicting) => /\.mov$/iu.test(name) || conflicting,
  watermarkCrop: {x: 0, y: 0.82, width: 1, height: 0.18},
};
export function sourceFile(file: {path: string; rootPath: string; name: string}): SourceFile {
  return {name: file.name, relativePath: relative(file.rootPath, file.path).split(sep).join('/')};
}
export function genericContextKey(file: SourceFile) {
  const stem = file.name.replace(/\.[^.]+$/u, '');
  const cameraSuffix =
    stem.match(/(?:_[A-Za-z])+$/u)?.[0] ??
    stem.match(/[-_](?:front|back|rear|interior|left|right|cabin|[FRABC])$/iu)?.[0] ??
    stem.match(/\d([FR])$/u)?.[1] ??
    '';
  return `${posix.dirname(file.relativePath)}:${cameraSuffix.toUpperCase()}`;
}
