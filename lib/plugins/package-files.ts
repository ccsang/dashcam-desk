import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

const MAX_FILES = 64;
const MAX_PACKAGE_BYTES = 24 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = MAX_PACKAGE_BYTES + 256 * 1024;
const MAX_RATIO = 100;
export type PackageFiles = Map<string, Buffer>;

export function safePackageName(name: string): string {
  if (name.length > 160 || !/^[\p{L}\p{N}_. /-]+$/u.test(name) ||
    name !== name.normalize('NFC') || name.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)))
    throw new Error('插件包包含非法文件路径。');
  return name;
}
async function readBounded(file: string, limit: number): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error('插件包包含链接或文件超限。');
    const output = Buffer.alloc(info.size + 1);
    let cursor = 0;
    while (cursor < output.length) {
      const {bytesRead} = await handle.read(output, cursor, output.length - cursor, cursor);
      if (!bytesRead) break;
      cursor += bytesRead;
    }
    if (cursor !== info.size) throw new Error('插件包文件读取时发生变化。');
    return output.subarray(0, cursor);
  } finally {await handle.close();}
}
function validateTree(paths: string[]) {
  const names = new Map<string, string>();
  for (const path of paths) {
    const segments = path.split('/');
    for (let depth = 1; depth <= segments.length; depth++) {
      const name = segments.slice(0, depth).join('/');
      const lower = name.toLowerCase();
      if (names.has(lower) && names.get(lower) !== name) throw new Error('插件包包含大小写冲突的路径。');
      names.set(lower, name);
    }
  }
}
async function readDirectory(root: string): Promise<PackageFiles> {
  const files: PackageFiles = new Map();
  let bytes = 0;
  let entries = 0;
  const walk = async (folder: string, relative: string): Promise<void> => {
    for await (const entry of await opendir(folder)) {
      if (++entries > MAX_FILES * 2) throw new Error('插件包包含过多目录项。');
      const name = safePackageName(relative + entry.name);
      const absolute = join(folder, entry.name);
      const info = await lstat(absolute);
      if (info.isDirectory()) {
        if (await realpath(absolute) !== absolute) throw new Error('插件包包含目录链接。');
        await walk(absolute, `${name}/`);
      } else {
        if (files.size >= MAX_FILES || !info.isFile() || info.nlink !== 1 || await realpath(absolute) !== absolute)
          throw new Error('插件包包含链接、特殊文件或过多文件。');
        const data = await readBounded(absolute, MAX_PACKAGE_BYTES - bytes);
        files.set(name, data);
        bytes += data.length;
      }
    }
  };
  await walk(root, '');
  validateTree([...files.keys()]);
  return files;
}

function zipFailure(): never {throw new Error('ZIP 结构不受支持或已损坏。');}
function checkExtra(data: Buffer) {
  for (let cursor = 0; cursor < data.length;) {
    if (cursor + 4 > data.length) zipFailure();
    const id = data.readUInt16LE(cursor);
    const size = data.readUInt16LE(cursor + 2);
    // Extended timestamps and UID/GID are metadata only. In particular,
    // ASi Unix link records and ZIP64 are outside the supported format.
    if ((id !== 0x5455 && id !== 0x7875) || cursor + 4 + size > data.length) zipFailure();
    cursor += 4 + size;
  }
}
function readZip(zip: Buffer): PackageFiles {
  if (zip.length < 22) zipFailure();
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65_557) &&
    (zip.readUInt32LE(end) !== 0x06054b50 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length)) end--;
  if (end < Math.max(0, zip.length - 65_557) || zip.readUInt32LE(end + 4) !== 0) zipFailure();
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  if (zip.readUInt16LE(end + 8) !== count || !count || count > MAX_FILES * 2 || start + zip.readUInt32LE(end + 12) !== end)
    zipFailure();
  const files: PackageFiles = new Map();
  const names = new Set<string>();
  const spans: Array<[number, number]> = [];
  const decoder = new TextDecoder('utf8', {fatal: true});
  let cursor = start;
  let expanded = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50 || zip.readUInt16LE(cursor + 34) !== 0) zipFailure();
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const checksum = zip.readUInt32LE(cursor + 16);
    const compressed = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameSize = zip.readUInt16LE(cursor + 28);
    const extraSize = zip.readUInt16LE(cursor + 30);
    const commentSize = zip.readUInt16LE(cursor + 32);
    const attributes = zip.readUInt32LE(cursor + 38);
    const mode = attributes >>> 28;
    const local = zip.readUInt32LE(cursor + 42);
    const centralName = zip.subarray(cursor + 46, cursor + 46 + nameSize);
    const rawName = decoder.decode(centralName);
    const directory = rawName.endsWith('/');
    const name = safePackageName(directory ? rawName.slice(0, -1) : rawName);
    const extraStart = cursor + 46 + nameSize;
    cursor = extraStart + extraSize + commentSize;
    if (cursor > end || names.has(name) || (flags & ~0x080e) || ![0, 8].includes(method) ||
      (method === 0 && compressed !== size) || (mode !== 0 && mode !== (directory ? 4 : 8)) ||
      (!directory && (attributes & 0x10) !== 0) || (directory && size !== 0) || local + 30 > start)
      zipFailure();
    checkExtra(zip.subarray(extraStart, extraStart + extraSize));
    names.add(name);
    expanded += size;
    if (expanded > MAX_PACKAGE_BYTES || size > MAX_RATIO * Math.max(1, compressed)) throw new Error('ZIP 解压大小或压缩比超限。');
    if (zip.readUInt32LE(local) !== 0x04034b50 || zip.readUInt16LE(local + 6) !== flags || zip.readUInt16LE(local + 8) !== method ||
      zip.readUInt16LE(local + 26) !== nameSize) zipFailure();
    const localExtra = local + 30 + nameSize;
    const payload = localExtra + zip.readUInt16LE(local + 28);
    let next = payload + compressed;
    if (next > start || !zip.subarray(local + 30, localExtra).equals(centralName)) zipFailure();
    checkExtra(zip.subarray(localExtra, payload));
    if (flags & 8) {
      if (next + 4 <= start && zip.readUInt32LE(next) === 0x08074b50) next += 4;
      if (next + 12 > start || zip.readUInt32LE(next) !== checksum || zip.readUInt32LE(next + 4) !== compressed || zip.readUInt32LE(next + 8) !== size)
        zipFailure();
      next += 12;
    } else if (zip.readUInt32LE(local + 14) !== checksum || zip.readUInt32LE(local + 18) !== compressed || zip.readUInt32LE(local + 22) !== size) zipFailure();
    spans.push([local, next]);
    const raw = zip.subarray(payload, payload + compressed);
    const data = method === 0 ? raw : inflateRawSync(raw, {maxOutputLength: Math.max(1, size)});
    if (data.length !== size || crc32(data) !== checksum) zipFailure();
    if (!directory) files.set(name, data);
  }
  spans.sort(([a], [b]) => a - b);
  if (cursor !== end || files.size > MAX_FILES || spans[0][0] !== 0 || spans.at(-1)?.[1] !== start ||
    spans.some(([offset], index) => index > 0 && offset !== spans[index - 1][1])) zipFailure();
  validateTree([...names]);
  for (const name of names) {
    let parent = name.lastIndexOf('/');
    while (parent !== -1) {
      if (files.has(name.slice(0, parent))) zipFailure();
      parent = name.lastIndexOf('/', parent - 1);
    }
  }
  return files;
}

export async function readPackageFiles(path: string): Promise<PackageFiles> {
  const selected = resolve(path);
  const info = await lstat(selected);
  if (info.isSymbolicLink()) throw new Error('插件包路径不能是链接。');
  const root = await realpath(selected);
  if (info.isDirectory()) return readDirectory(root);
  if (!info.isFile() || !/\.zip$/iu.test(root)) throw new Error('请选择 ZIP 或插件目录。');
  return readZip(await readBounded(root, MAX_ARCHIVE_BYTES));
}
export function packageHash(files: PackageFiles) {
  const digest = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const contents = files.get(name)!;
    digest.update(Buffer.from(`${Buffer.byteLength(name)}:${name}:${contents.length}:`)).update(contents);
  }
  return digest.digest('hex');
}
