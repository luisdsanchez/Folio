'use strict';
// Photoshop PSD / PSB thumbnails.
//
// Two strategies, best first:
//  1. Sample the flattened composite stored at the end of the file. We only read
//     the scanlines we need (RLE row lengths let us seek straight to them), so a
//     700 MB file costs a few MB of reads and gives a sharp thumbnail.
//  2. Fall back to the small (~160 px) JPEG Photoshop embeds in image resources.

const fs = require('fs/promises');
const { readAt, mapLimit } = require('./io');

const RES_SIGS = new Set(['8BIM', 'MeSa', 'AgHg', 'PHUT', 'DCSR']);

async function parseHeader(fh) {
  const h = await readAt(fh, 0, 26);
  if (h.length < 26 || h.toString('latin1', 0, 4) !== '8BPS') throw new Error('Not a PSD file');
  const version = h.readUInt16BE(4);
  const info = {
    psb: version === 2,
    channels: h.readUInt16BE(12),
    height: h.readUInt32BE(14),
    width: h.readUInt32BE(18),
    depth: h.readUInt16BE(22),
    mode: h.readUInt16BE(24), // 1 gray, 3 RGB, 4 CMYK
  };

  let pos = 26;
  const cmLen = (await readAt(fh, pos, 4)).readUInt32BE(0);
  pos += 4 + cmLen;
  const resLen = (await readAt(fh, pos, 4)).readUInt32BE(0);
  pos += 4;
  const res = await readAt(fh, pos, resLen);
  pos += resLen;

  info.thumbJpeg = null;
  info.hasRealMergedData = true;
  let i = 0;
  while (i + 12 <= res.length && RES_SIGS.has(res.toString('latin1', i, i + 4))) {
    const id = res.readUInt16BE(i + 4);
    i += 6;
    const nameLen = res[i];
    i += (nameLen + 2) & ~1; // Pascal string, padded to even length
    if (i + 4 > res.length) break;
    const size = res.readUInt32BE(i);
    i += 4;
    const data = res.subarray(i, i + size);
    if ((id === 1036 || id === 1033) && data.length > 28) info.thumbJpeg = data.subarray(28);
    if (id === 1057 && data.length >= 5) info.hasRealMergedData = data[4] !== 0;
    i += size + (size & 1);
  }

  // Skip the layer & mask section to reach the composite image data.
  const lenBytes = info.psb ? 8 : 4;
  const lm = await readAt(fh, pos, lenBytes);
  const layerLen = info.psb ? Number(lm.readBigUInt64BE(0)) : lm.readUInt32BE(0);
  pos += lenBytes + layerLen;
  info.compositePos = pos;
  return info;
}

function unpackBits(src, out) {
  let i = 0;
  let o = 0;
  while (o < out.length && i < src.length) {
    const n = src[i++];
    if (n < 128) {
      const c = Math.min(n + 1, out.length - o);
      src.copy(out, o, i, i + c);
      i += n + 1;
      o += c;
    } else if (n > 128) {
      const c = Math.min(257 - n, out.length - o);
      out.fill(src[i++], o, o + c);
      o += c;
    }
  }
}

/**
 * Sample the composite to an image no larger than `target` on its long side.
 * Returns { width, height, rgba } or null when the composite can't be used.
 */
async function sampleComposite(fh, info, target) {
  const { width: w, height: h, depth, mode, psb } = info;
  if (!info.hasRealMergedData || !w || !h) return null;
  if (depth !== 8 && depth !== 16) return null;
  const used = mode === 3 ? 3 : mode === 1 ? 1 : mode === 4 ? 4 : 0;
  if (!used || info.channels < used) return null;

  const scale = Math.min(1, target / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const bpc = depth / 8;
  const rowBytes = w * bpc;

  const comp = (await readAt(fh, info.compositePos, 2)).readUInt16BE(0);
  const dataStart = info.compositePos + 2;

  // Which source rows / columns we sample (nearest neighbour; the caller then
  // downsizes 2x with a good filter, which hides aliasing).
  const rows = Array.from({ length: outH }, (_, y) => Math.min(h - 1, Math.floor(((y + 0.5) * h) / outH)));
  const cols = new Uint32Array(outW);
  for (let x = 0; x < outW; x++) cols[x] = Math.min(w - 1, Math.floor(((x + 0.5) * w) / outW)) * bpc;

  // Absolute file offset + byte length of (channel c, row y).
  let rowLoc;
  if (comp === 0) {
    rowLoc = (c, y) => [dataStart + (c * h + y) * rowBytes, rowBytes];
  } else if (comp === 1) {
    const cb = psb ? 4 : 2;
    const table = await readAt(fh, dataStart, used * h * cb);
    const lens = new Uint32Array(used * h);
    for (let k = 0; k < lens.length; k++) lens[k] = psb ? table.readUInt32BE(k * 4) : table.readUInt16BE(k * 2);
    const offs = new Float64Array(lens.length);
    let acc = dataStart + info.channels * h * cb;
    for (let k = 0; k < lens.length; k++) { offs[k] = acc; acc += lens[k]; }
    rowLoc = (c, y) => [offs[c * h + y], lens[c * h + y]];
  } else {
    return null; // ZIP-compressed composites are rare; use the embedded thumb.
  }

  const planes = Array.from({ length: used }, () => Buffer.alloc(outW * outH));
  const jobs = [];
  for (let c = 0; c < used; c++) for (let y = 0; y < outH; y++) jobs.push([c, y]);

  const rowBuf = () => Buffer.alloc(rowBytes);
  await mapLimit(jobs, 32, async ([c, y]) => {
    const [off, len] = rowLoc(c, rows[y]);
    const raw = await readAt(fh, off, len);
    let line = raw;
    if (comp === 1) { line = rowBuf(); unpackBits(raw, line); }
    const plane = planes[c];
    const base = y * outW;
    for (let x = 0; x < outW; x++) plane[base + x] = line[cols[x]]; // high byte for 16-bit (big endian)
  });

  const rgba = Buffer.alloc(outW * outH * 4);
  for (let p = 0, q = 0; p < outW * outH; p++, q += 4) {
    let r, g, b;
    if (used === 1) {
      r = g = b = planes[0][p];
    } else if (used === 3) {
      r = planes[0][p]; g = planes[1][p]; b = planes[2][p];
    } else {
      // PSD stores CMYK inverted (255 = no ink), so this is a plain product.
      const k = planes[3][p];
      r = (planes[0][p] * k) / 255; g = (planes[1][p] * k) / 255; b = (planes[2][p] * k) / 255;
    }
    rgba[q] = r; rgba[q + 1] = g; rgba[q + 2] = b; rgba[q + 3] = 255;
  }
  return { width: outW, height: outH, rgba };
}

/** Returns { bitmap: {width,height,rgba} } or { encoded: Buffer }, plus document width/height. */
async function extract(file, target) {
  const fh = await fs.open(file, 'r');
  try {
    const info = await parseHeader(fh);
    let bitmap = null;
    try {
      // Oversample 2x for small thumbs so the final resize can anti-alias.
      bitmap = await sampleComposite(fh, info, target <= 512 ? target * 2 : target);
    } catch {
      bitmap = null;
    }
    if (bitmap) return { bitmap, width: info.width, height: info.height };
    if (info.thumbJpeg) return { encoded: info.thumbJpeg, width: info.width, height: info.height };
    throw new Error('PSD has no usable preview');
  } finally {
    await fh.close();
  }
}

module.exports = { extract };
