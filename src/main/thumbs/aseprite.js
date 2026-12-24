'use strict';
// Aseprite (.aseprite / .ase): first frame, visible layers composited (normal blend, layer + cel
// opacity), RGBA / grayscale / indexed. Spec: github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md
// Pixel art: the bitmap comes back enlarged by an integer factor (nearest neighbour) to ≥ `size`,
// so the thumbnail stays crisp; width/height report the real canvas.

const fs = require('fs/promises');
const zlib = require('zlib');
const { readAt } = require('./io');

async function extract(file, size) {
  const fh = await fs.open(file, 'r');
  let b;
  try {
    const head = await readAt(fh, 0, 128 + 16);
    if (head.readUInt16LE(4) !== 0xa5e0) throw new Error('Not an Aseprite file');
    const frameLen = head.readUInt32LE(128);
    b = Buffer.concat([head.subarray(0, 128), await readAt(fh, 128, frameLen)]); // header + first frame only
  } finally { await fh.close(); }
  const W = b.readUInt16LE(8), H = b.readUInt16LE(10), depth = b.readUInt16LE(12);
  const layerOpacity = (b.readUInt32LE(14) & 1) !== 0, transIdx = b[28];
  if (b.readUInt16LE(128 + 4) !== 0xf1fa) throw new Error('Bad Aseprite frame');
  const oldN = b.readUInt16LE(128 + 6), newN = b.readUInt32LE(128 + 12);
  const nChunks = newN || oldN;
  const layers = []; // { visible, opacity, level, group }
  const palette = [];
  const cels = [];
  let p = 128 + 16;
  for (let c = 0; c < nChunks && p + 6 <= b.length; c++) {
    const len = b.readUInt32LE(p), type = b.readUInt16LE(p + 4), d = p + 6;
    if (type === 0x2004) {
      layers.push({ visible: (b.readUInt16LE(d) & 1) !== 0, group: b.readUInt16LE(d + 2) === 1, level: b.readUInt16LE(d + 4), opacity: layerOpacity ? b[d + 12] / 255 : 1, tilemap: b.readUInt16LE(d + 2) === 2 });
    } else if (type === 0x2019) {
      const first = b.readUInt32LE(d + 4), last = b.readUInt32LE(d + 8);
      let q = d + 20;
      for (let i = first; i <= last; i++) {
        const flags = b.readUInt16LE(q);
        palette[i] = [b[q + 2], b[q + 3], b[q + 4], b[q + 5]];
        q += 6;
        if (flags & 1) q += 2 + b.readUInt16LE(q);
      }
    } else if (type === 0x0004 && !palette.length) { // old palette
      let q = d + 2, idx = 0;
      for (let n = b.readUInt16LE(d); n-- > 0;) {
        idx += b[q]; let k = b[q + 1] || 256; q += 2;
        while (k-- > 0) { palette[idx++] = [b[q], b[q + 1], b[q + 2], 255]; q += 3; }
      }
    } else if (type === 0x2005) {
      cels.push({ layer: b.readUInt16LE(d), x: b.readInt16LE(d + 2), y: b.readInt16LE(d + 4), opacity: b[d + 6] / 255, kind: b.readUInt16LE(d + 7), at: d + 16, end: p + len });
    }
    p += len;
  }
  // A layer shows when it and every group above it (by child level) are visible.
  const shown = layers.map((l, i) => {
    let ok = l.visible, lv = l.level;
    for (let j = i - 1; j >= 0 && lv > 0; j--) if (layers[j].level < lv) { ok = ok && layers[j].visible; lv = layers[j].level; }
    return ok && !l.group && !l.tilemap;
  });
  const bpp = depth / 8;
  const out = new Float32Array(W * H * 4); // premultiplied
  for (const cel of cels.sort((a, b2) => a.layer - b2.layer)) {
    if (!shown[cel.layer] || (cel.kind !== 0 && cel.kind !== 2)) continue; // linked/tilemap cels: skip
    const w = b.readUInt16LE(cel.at), h = b.readUInt16LE(cel.at + 2);
    const raw = cel.kind === 2 ? zlib.inflateSync(b.subarray(cel.at + 4, cel.end)) : b.subarray(cel.at + 4, cel.end);
    const op = cel.opacity * layers[cel.layer].opacity;
    for (let y = 0; y < h; y++) {
      const Y = cel.y + y;
      if (Y < 0 || Y >= H) continue;
      for (let x = 0; x < w; x++) {
        const X = cel.x + x;
        if (X < 0 || X >= W) continue;
        const s = (y * w + x) * bpp;
        let r, g, bl, a;
        if (depth === 32) { r = raw[s]; g = raw[s + 1]; bl = raw[s + 2]; a = raw[s + 3]; } else if (depth === 16) { r = g = bl = raw[s]; a = raw[s + 1]; } else {
          const i = raw[s];
          if (i === transIdx) continue;
          [r, g, bl, a] = palette[i] || [0, 0, 0, 0];
        }
        const al = (a / 255) * op;
        if (!al) continue;
        const o = (Y * W + X) * 4;
        out[o] = (r / 255) * al + out[o] * (1 - al);
        out[o + 1] = (g / 255) * al + out[o + 1] * (1 - al);
        out[o + 2] = (bl / 255) * al + out[o + 2] * (1 - al);
        out[o + 3] = al + out[o + 3] * (1 - al);
      }
    }
  }
  // Integer nearest-neighbour enlargement (crisp pixels), capped at 2048 px.
  const k = Math.max(1, Math.min(Math.ceil(size / Math.max(W, H)), Math.floor(2048 / Math.max(W, H)) || 1));
  const OW = W * k, OH = H * k, rgba = Buffer.alloc(OW * OH * 4);
  for (let y = 0; y < OH; y++) {
    for (let x = 0; x < OW; x++) {
      const s = (Math.floor(y / k) * W + Math.floor(x / k)) * 4, o = (y * OW + x) * 4, a = out[s + 3];
      if (!a) continue;
      rgba[o] = Math.round((out[s] / a) * 255); rgba[o + 1] = Math.round((out[s + 1] / a) * 255); rgba[o + 2] = Math.round((out[s + 2] / a) * 255); rgba[o + 3] = Math.round(a * 255);
    }
  }
  return { bitmap: { rgba, width: OW, height: OH }, width: W, height: H };
}

module.exports = { extract };
