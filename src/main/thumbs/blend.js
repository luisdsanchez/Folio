'use strict';
// Blender (.blend): the file-browser preview Blender saves near the start of the file, a "TEST"
// block = int32 w, int32 h, then w×h RGBA rows bottom-up (128 px). Header: "BLENDER" + pointer
// size ('_' 4 / '-' 8) + endianness ('v' little / 'V' big) + 3-digit version (12 bytes); Blender
// 5's "BLENDER17-01v0500" (17 bytes) uses 32-byte block heads. Compressed files (zstd / gzip)
// and files saved without a preview throw → Explorer icon.

const fs = require('fs/promises');
const { readAt } = require('./io');

const HEAD = 4 * 2 ** 20; // the preview sits in the first blocks

async function extract(file) {
  const fh = await fs.open(file, 'r');
  let buf;
  try { buf = await readAt(fh, 0, HEAD); } finally { await fh.close(); }
  if (buf.toString('latin1', 0, 7) !== 'BLENDER') throw new Error('Compressed or not a .blend');
  let p, wide, le, headLen;
  if (buf[7] === 0x5f || buf[7] === 0x2d) { // classic
    wide = buf[7] === 0x2d; le = buf[8] === 0x76; p = 12; headLen = wide ? 24 : 20;
  } else if (buf.toString('latin1', 7, 9) === '17') { // Blender 5: "BLENDER17-01v0500"
    wide = true; le = buf[12] === 0x76; p = 17; headLen = 32;
  } else throw new Error('Unknown .blend header');
  const i32 = (o) => (le ? buf.readInt32LE(o) : buf.readInt32BE(o));
  const i64 = (o) => Number(le ? buf.readBigInt64LE(o) : buf.readBigInt64BE(o));
  while (p + headLen <= buf.length) {
    const code = buf.toString('latin1', p, p + 4);
    const len = headLen === 32 ? i64(p + 16) : i32(p + 4); // v1 head: code, SDNAnr, old, len, nr
    const data = p + headLen;
    if (code === 'TEST') {
      const w = i32(data), h = i32(data + 4);
      if (w <= 0 || h <= 0 || data + 8 + w * h * 4 > buf.length) break;
      const rgba = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) buf.copy(rgba, y * w * 4, data + 8 + (h - 1 - y) * w * 4, data + 8 + (h - y) * w * 4);
      return { bitmap: { rgba, width: w, height: h }, width: w, height: h };
    }
    if (code === 'ENDB' || code === 'DNA1' || len < 0) break;
    p = data + len;
  }
  throw new Error('No preview in this .blend');
}

module.exports = { extract };
