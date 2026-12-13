import { open } from 'node:fs/promises';

export interface Mp4FramePoint {
  frameIndex: number;
  offsetSeconds: number;
  ptsSeconds: number;
}

export interface Mp4Timeline {
  frames: Mp4FramePoint[];
  keyframes: number[];
}

interface BoxSlice {
  type: string;
  contentStart: number;
  end: number;
}

const MAX_MOOV_BYTES = 8 * 1024 * 1024;
const VIDEO_SAMPLE_TYPES = new Set(['avc1', 'avc3', 'hvc1', 'hev1']);

function roundMicros(value: number): number {
  return Number(value.toFixed(6));
}

function childBoxes(buffer: Buffer, start: number, end: number): BoxSlice[] {
  const result: BoxSlice[] = [];
  let cursor = start;
  while (cursor + 8 <= end) {
    let size = buffer.readUInt32BE(cursor);
    const type = buffer.toString('ascii', cursor + 4, cursor + 8);
    let headerSize = 8;
    if (size === 1) {
      if (cursor + 16 > end) break;
      const big = buffer.readBigUInt64BE(cursor + 8);
      if (big > BigInt(end - cursor)) break;
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = end - cursor;
    }
    if (!Number.isSafeInteger(size) || size < headerSize || cursor + size > end) break;
    result.push({ type, contentStart: cursor + headerSize, end: cursor + size });
    cursor += size;
  }
  return result;
}

async function readMoovBuffer(path: string): Promise<Buffer | null> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 16) return null;
    const header = Buffer.allocUnsafe(16);
    let offset = 0;
    let sawFtyp = false;
    while (offset + 8 <= info.size) {
      const { bytesRead } = await file.read(header, 0, 16, offset);
      if (bytesRead < 8) return null;
      let size = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      if (size === 1) {
        if (bytesRead < 16) return null;
        const big = header.readBigUInt64BE(8);
        if (big > BigInt(info.size - offset)) return null;
        size = Number(big);
      } else if (size === 0) {
        size = info.size - offset;
      }
      if (!Number.isSafeInteger(size) || size < 8 || offset + size > info.size) return null;
      if (offset === 0 && type === 'ftyp') sawFtyp = true;
      if (type === 'moov') {
        if (!sawFtyp || size > MAX_MOOV_BYTES) return null;
        const moov = Buffer.allocUnsafe(size);
        let filled = 0;
        while (filled < size) {
          const read = await file.read(moov, filled, size - filled, offset + filled);
          if (read.bytesRead <= 0) return null;
          filled += read.bytesRead;
        }
        return moov;
      }
      offset += size;
    }
    return null;
  } finally {
    await file.close();
  }
}

function readTimescale(mdhd: Buffer): number | null {
  if (mdhd.length < 24) return null;
  const version = mdhd[0];
  if (version === 0) {
    const timescale = mdhd.readUInt32BE(12);
    return timescale > 0 ? timescale : null;
  }
  if (version === 1 && mdhd.length >= 32) {
    const timescale = mdhd.readUInt32BE(20);
    return timescale > 0 ? timescale : null;
  }
  return null;
}

function readMovieTimescale(moov: Buffer, rootChildren: BoxSlice[]): number | null {
  const mvhdSlice = rootChildren.find((box) => box.type === 'mvhd');
  if (!mvhdSlice) return null;
  const mvhd = moov.subarray(mvhdSlice.contentStart, mvhdSlice.end);
  if (mvhd.length < 20) return null;
  const version = mvhd[0];
  if (version === 0) {
    const timescale = mvhd.readUInt32BE(12);
    return timescale > 0 ? timescale : null;
  }
  if (version === 1 && mvhd.length >= 32) {
    const timescale = mvhd.readUInt32BE(20);
    return timescale > 0 ? timescale : null;
  }
  return null;
}

function readSingleEdit(edts: Buffer | null): { mediaTime: number; segmentDuration: number } | null | 'unsupported' {
  if (!edts) return null;
  const elstSlice = childBoxes(edts, 0, edts.length).find((box) => box.type === 'elst');
  if (!elstSlice) return null;
  const elst = edts.subarray(elstSlice.contentStart, elstSlice.end);
  if (elst.length < 8) return 'unsupported';
  const version = elst[0];
  const entryCount = elst.readUInt32BE(4);
  if (entryCount !== 1) return 'unsupported';
  if (version === 0 && elst.length >= 20) {
    const segmentDuration = elst.readUInt32BE(8);
    const mediaTime = elst.readInt32BE(12);
    const rateInt = elst.readInt16BE(16);
    const rateFrac = elst.readInt16BE(18);
    if (segmentDuration < 0 || mediaTime < 0 || rateInt !== 1 || rateFrac !== 0) return 'unsupported';
    return { mediaTime, segmentDuration };
  }
  if (version === 1 && elst.length >= 28) {
    const segmentDuration = Number(elst.readBigUInt64BE(8));
    const mediaTime = Number(elst.readBigInt64BE(16));
    const rateInt = elst.readInt16BE(24);
    const rateFrac = elst.readInt16BE(26);
    if (!Number.isSafeInteger(segmentDuration) || segmentDuration < 0 || !Number.isSafeInteger(mediaTime) || mediaTime < 0 || rateInt !== 1 || rateFrac !== 0) {
      return 'unsupported';
    }
    return { mediaTime, segmentDuration };
  }
  return 'unsupported';
}

function validateVideoSampleDescription(stsd: Buffer): boolean {
  if (stsd.length < 16) return false;
  const entryCount = stsd.readUInt32BE(4);
  if (entryCount !== 1) return false;
  const entrySize = stsd.readUInt32BE(8);
  const sampleType = stsd.toString('ascii', 12, 16);
  if (!VIDEO_SAMPLE_TYPES.has(sampleType) || entrySize < 86 || 8 + entrySize > stsd.length) return false;
  // VideoSampleEntry header is 78 bytes after the 8-byte box header (offset 86 in stsd).
  for (const child of childBoxes(stsd, 86, 8 + entrySize)) {
    if (child.type === 'fiel' && stsd.subarray(child.contentStart, child.end).length >= 1) {
      if (stsd[child.contentStart] !== 1) return false;
    }
  }
  return true;
}

function parseDts(stts: Buffer): { dts: number[]; totalDuration: number } | null {
  if (stts.length < 8) return null;
  const entryCount = stts.readUInt32BE(4);
  if (8 + entryCount * 8 > stts.length) return null;
  const dts: number[] = [];
  let current = 0;
  for (let i = 0; i < entryCount; i += 1) {
    const count = stts.readUInt32BE(8 + i * 8);
    const delta = stts.readUInt32BE(12 + i * 8);
    if (!Number.isFinite(count) || !Number.isFinite(delta) || dts.length + count > 500_000) return null;
    for (let j = 0; j < count; j += 1) {
      dts.push(current);
      current += delta;
    }
  }
  return dts.length ? { dts, totalDuration: current } : null;
}

function parseCtts(ctts: Buffer, sampleCount: number): number[] | null {
  if (ctts.length < 8) return null;
  const version = ctts[0];
  if (version !== 0 && version !== 1) return null;
  const entryCount = ctts.readUInt32BE(4);
  if (8 + entryCount * 8 > ctts.length) return null;
  const offsets: number[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    const count = ctts.readUInt32BE(8 + i * 8);
    const offset = version === 0 ? ctts.readUInt32BE(12 + i * 8) : ctts.readInt32BE(12 + i * 8);
    if (offsets.length + count > sampleCount) return null;
    for (let j = 0; j < count; j += 1) offsets.push(offset);
  }
  return offsets.length === sampleCount ? offsets : null;
}

function parseStss(stss: Buffer, sampleCount: number): number[] | null {
  if (stss.length < 8) return null;
  const entryCount = stss.readUInt32BE(4);
  if (entryCount <= 0 || 8 + entryCount * 4 > stss.length) return null;
  const indices: number[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    const sampleNumber = stss.readUInt32BE(8 + i * 4);
    if (sampleNumber < 1 || sampleNumber > sampleCount) return null;
    indices.push(sampleNumber - 1);
  }
  return indices;
}

/**
 * Parse frame presentation timestamps and sync-sample keyframes directly from an
 * MP4/MOV `moov` sample table when unambiguous; returns `null` for fragmented,
 * multi-edit, interlaced, or non-standard tracks so callers fall back to ffprobe.
 */
export async function parseMp4Timeline(path: string): Promise<Mp4Timeline | null> {
  try {
    const moov = await readMoovBuffer(path);
    if (!moov) return null;
    const rootChildren = childBoxes(moov, 8, moov.length);
    if (rootChildren.some((box) => box.type === 'mvex')) return null;
    const movieTimescale = readMovieTimescale(moov, rootChildren);

    for (const trak of rootChildren) {
      if (trak.type !== 'trak') continue;
      const trakChildren = childBoxes(moov, trak.contentStart, trak.end);
      const mdia = trakChildren.find((box) => box.type === 'mdia');
      if (!mdia) continue;
      const mdiaChildren = childBoxes(moov, mdia.contentStart, mdia.end);
      const hdlr = mdiaChildren.find((box) => box.type === 'hdlr');
      if (!hdlr || hdlr.end - hdlr.contentStart < 12) continue;
      if (moov.toString('ascii', hdlr.contentStart + 8, hdlr.contentStart + 12) !== 'vide') continue;

      const mdhd = mdiaChildren.find((box) => box.type === 'mdhd');
      const timescale = mdhd ? readTimescale(moov.subarray(mdhd.contentStart, mdhd.end)) : null;
      if (!timescale) return null;

      const edtsSlice = trakChildren.find((box) => box.type === 'edts');
      const edit = readSingleEdit(edtsSlice ? moov.subarray(edtsSlice.contentStart, edtsSlice.end) : null);
      if (edit === 'unsupported') return null;

      const minf = mdiaChildren.find((box) => box.type === 'minf');
      if (!minf) return null;
      const stbl = childBoxes(moov, minf.contentStart, minf.end).find((box) => box.type === 'stbl');
      if (!stbl) return null;
      const stblChildren = childBoxes(moov, stbl.contentStart, stbl.end);

      const stsd = stblChildren.find((box) => box.type === 'stsd');
      if (!stsd || !validateVideoSampleDescription(moov.subarray(stsd.contentStart, stsd.end))) return null;

      const sttsSlice = stblChildren.find((box) => box.type === 'stts');
      const sttsParsed = sttsSlice ? parseDts(moov.subarray(sttsSlice.contentStart, sttsSlice.end)) : null;
      if (!sttsParsed) return null;
      const { dts, totalDuration } = sttsParsed;

      if (edit && edit.segmentDuration > 0) {
        if (!movieTimescale) return null;
        const availableSeconds = (totalDuration - edit.mediaTime) / timescale;
        const editSeconds = edit.segmentDuration / movieTimescale;
        if (!Number.isFinite(availableSeconds) || availableSeconds <= 0 || editSeconds < availableSeconds - 0.002) {
          return null;
        }
      }

      const cttsSlice = stblChildren.find((box) => box.type === 'ctts');
      const ctts = cttsSlice ? parseCtts(moov.subarray(cttsSlice.contentStart, cttsSlice.end), dts.length) : null;
      if (cttsSlice && !ctts) return null;

      const stssSlice = stblChildren.find((box) => box.type === 'stss');
      const syncIndices = stssSlice
        ? parseStss(moov.subarray(stssSlice.contentStart, stssSlice.end), dts.length)
        : Array.from({ length: dts.length }, (_, index) => index);
      if (!syncIndices) return null;

      const anchorTicks = edit?.mediaTime ?? 0;
      const ptsTicks = dts.map((value, index) => value + (ctts ? ctts[index] : 0));
      let minTicks = Infinity;
      for (const tick of ptsTicks) if (tick < minTicks) minTicks = tick;
      if (!Number.isFinite(minTicks) || minTicks !== anchorTicks) return null;

      const decodePtsSeconds = ptsTicks.map((tick) => roundMicros((tick - anchorTicks) / timescale));
      const sortedPts = [...decodePtsSeconds].sort((a, b) => a - b);
      if (Math.abs(sortedPts[0]) > 0.000001) return null;
      for (let i = 1; i < sortedPts.length; i += 1) {
        if (sortedPts[i] <= sortedPts[i - 1]) return null;
      }

      const keyframes = [...new Set(syncIndices.map((sampleIndex) => decodePtsSeconds[sampleIndex]))].sort((a, b) => a - b);
      if (!keyframes.length || keyframes.length !== syncIndices.length) return null;
      for (let i = 1; i < keyframes.length; i += 1) {
        if (keyframes[i] <= keyframes[i - 1]) return null;
      }

      const frames: Mp4FramePoint[] = sortedPts.map((ptsSeconds, frameIndex) => ({
        frameIndex,
        ptsSeconds,
        offsetSeconds: ptsSeconds,
      }));
      return { frames, keyframes };
    }
    return null;
  } catch {
    return null;
  }
}
