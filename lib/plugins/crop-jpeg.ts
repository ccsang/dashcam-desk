/** Host crops are re-encoded as single-scan JPEGs. Keep the image markers only. */
export function pluginCrop(bytes: Uint8Array) {
  const jpeg = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (jpeg.length < 10 || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) return;
  const segments = [jpeg.subarray(0, 2)];
  let width = 0, height = 0;
  for (let offset = 2; offset + 4 <= jpeg.length;) {
    const marker = jpeg[offset + 1];
    if (jpeg[offset] !== 0xff) return;
    const length = jpeg.readUInt16BE(offset + 2);
    const end = offset + length + 2;
    if (length < 2 || end > jpeg.length) return;
    if (marker === 0xc0 || marker === 0xc1) {
      if (length < 8) return;
      height = jpeg.readUInt16BE(offset + 5);
      width = jpeg.readUInt16BE(offset + 7);
    }
    if (marker === 0xda) {
      // A generated crop has one compressed scan. Reject a marker within its
      // payload other than byte stuffing or restart markers.
      for (let cursor = end; cursor < jpeg.length - 2; cursor++) if (jpeg[cursor] === 0xff) {
        const next = jpeg[++cursor];
        if (next !== 0 && (next < 0xd0 || next > 0xd7)) return;
      }
      if (!width || !height) return;
      segments.push(jpeg.subarray(offset));
      return {width, height, jpegBase64: Buffer.concat(segments).toString('base64')};
    }
    if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) segments.push(jpeg.subarray(offset, end));
    offset = end;
  }
}
