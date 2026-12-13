import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Shared by private settings that must remain readable after an interrupted write. */
export function readPrivateJson(path: string, maximumBytes: number): unknown {
  let fd: number;
  try {
    if (process.platform === 'win32' && lstatSync(path).isSymbolicLink()) throw new Error('Invalid private file');
    fd = openSync(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > maximumBytes ||
        (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('Invalid private file');
    return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
  } finally {closeSync(fd);}
}

export function writePrivateJson(path: string, temporary: string, value: unknown) {
  const original = lstatSync(path, {throwIfNoEntry: false});
  if (original && (!original.isFile() || original.nlink !== 1)) throw new Error('Invalid private file');
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd);} finally {closeSync(fd);}
    renameSync(temporary, path);
    if (process.platform !== 'win32') {
      const folder = openSync(dirname(path), constants.O_RDONLY);
      try {fsyncSync(folder);} finally {closeSync(folder);}
    }
  } finally {rmSync(temporary, {force: true});}
}
