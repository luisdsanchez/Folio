'use strict';
// Moko (.moko, moko.art) reader. The zip holds manifest.json, a ≤320px preview.png and the layers
// in packs/N.br. A pack = "MPK1" + u32BE raw size + Brotli of: "MPK1" + u32BE count, then entries
// (u16BE name length, u32BE size, name "tiles/L/N.bin", data). A colour tile ("B8KM") is 520×520
// (512 + 4px apron) as 9×9 blocks of 64, followed by ready-made 1/2, 1/4, 1/8 copies (raw RGBA):
// header u16LE w at 8, h at 10, u32LE block count at 12, table at 20 of (u32LE offset, size),
// blocks first, then the three mips (4 bytes = one solid colour, offset 0xFFFFFFFF = none). We composite each visible layer's mip (no full-res decode)
// over the ground colour: e.g. a 4000×5000 canvas → 1000×1250 at 1/4 in a fraction of a second.
// Masks ("MPB7" tiles, own compression), clipping and other blend modes aren't decoded: such files
// fall back to the built-in preview, which is small but exact.

const zlib = require('zlib');
const zip = require('./zip');

const BLEND = new Set(['normal', 'multiply']);
const NONE = 0xffffffff;

/** Picture of `file` at ≥ `size` px (long side) → { bitmap | encoded, width, height } (canvas size). */
async function extract(file, size) {
  const head = await zip.readMany(file, (n) => n === 'manifest.json' || n === 'preview.png');
  const man = JSON.parse(head.get('manifest.json').toString('utf8'));
  const dims = { width: man.w, height: man.h };
  const preview = () => ({ encoded: head.get('preview.png'), ...dims });
  const layers = man.layers || [];
  const chain = (l) => { const out = []; for (let x = l; x; x = x.parent == null ? null : layers[x.parent]) out.push(x); return out; };
  const draw = layers.filter((l) => l.tiles?.length && chain(l).every((x) => x.props?.visible !== false));
  const exact = man.w > 0 && man.h > 0 && draw.every((l) => !l.mask && !l.props.clipped && l.storageKind === 'rgba8'
    && BLEND.has(l.props.blendMode) && chain(l).slice(1).every((g) => g.props.passThrough || g.props.blendMode === 'normal'));
  const long = Math.max(man.w, man.h);
  if (!exact || long <= 320) return preview(); // the preview is all we can draw right / as big as it gets

  const lv = long / 4 >= size ? 2 : 1; // 1/4 copies when they're big enough, else 1/2 (1/8 has a half-pixel apron)
  const S = 1 << lv, TS = 520 / S, AP = 4 / S, W = Math.ceil(man.w / S), H = Math.ceil(man.h / S);
  const want = new Set(draw.flatMap((l) => l.tiles.map((t) => t.file)));
  const mips = new Map(); // tile file → RGBA mip
  const packs = await zip.readMany(file, (n) => n.startsWith('packs/'));
  for (const buf of packs.values()) {
    if (buf.toString('latin1', 0, 4) !== 'MPK1') return preview();
    const raw = zlib.brotliDecompressSync(buf.subarray(8));
    const n = raw.readUInt32BE(4);
    for (let i = 0, q = 8; i < n; i++) {
      const nl = raw.readUInt16BE(q), sz = raw.readUInt32BE(q + 2), name = raw.toString('utf8', q + 6, q + 6 + nl);
      const t = raw.subarray(q + 6 + nl, q + 6 + nl + sz);
      q += 6 + nl + sz;
      if (!want.has(name)) continue;
      if (t.toString('latin1', 0, 4) !== 'B8KM' || t.readUInt16LE(8) !== 520) return preview();
      const e = 20 + (t.readUInt32LE(12) + lv - 1) * 8, off = t.readUInt32LE(e), len = t.readUInt32LE(e + 4);
      if (off === NONE) continue; // nothing painted in this tile
      if (off + len > t.length) return preview();
      if (len === 4) { // one solid colour: stored as a single pixel
        const m = Buffer.alloc(TS * TS * 4);
        for (let k = 0; k < m.length; k += 4) t.copy(m, k, off, off + 4);
        mips.set(name, m);
      } else if (len === TS * TS * 4) mips.set(name, Buffer.from(t.subarray(off, off + len))); // copy: lets the pack go
      else return preview();
    }
  }

  // Premultiplied float canvas, bottom layer first. Ground layer = solid colour.
  const acc = new Float32Array(W * H * 4);
  const ground = layers.find((l) => l.props?.sourceKind === 'canvas-ground' && l.props.visible !== false);
  const hex = ground?.props.adjustment?.colors?.[0];
  if (/^#[0-9a-f]{6}$/i.test(hex || '')) {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    for (let i = 0; i < acc.length; i += 4) { acc[i] = c[0]; acc[i + 1] = c[1]; acc[i + 2] = c[2]; acc[i + 3] = 1; }
  }
  for (const l of draw) {
    const op = chain(l).reduce((o, x) => o * (x.props.opacity ?? 1), 1);
    const mul = l.props.blendMode === 'multiply';
    if (op <= 0) continue;
    for (const tl of l.tiles) {
      const px = mips.get(tl.file);
      if (!px) continue;
      const ox = tl.x / S - AP, oy = tl.y / S - AP;
      for (let y = AP; y < TS - AP; y++) {
        const Y = oy + y;
        if (Y < 0 || Y >= H) continue;
        for (let x = AP; x < TS - AP; x++) {
          const X = ox + x;
          if (X < 0 || X >= W) continue;
          const s = (y * TS + x) * 4, a = (px[s + 3] / 255) * op;
          if (!a) continue;
          const d = (Y * W + X) * 4, ab = acc[d + 3];
          for (let c = 0; c < 3; c++) {
            const cs = px[s + c] / 255;
            // Separable blend over a (maybe transparent) backdrop: B(cb, cs) where there's paint below.
            const cb = ab ? acc[d + c] / ab : 0;
            const mixed = mul ? (1 - ab) * cs + ab * cb * cs : cs;
            acc[d + c] = mixed * a + acc[d + c] * (1 - a);
          }
          acc[d + 3] = a + ab * (1 - a);
        }
      }
    }
  }
  const rgba = Buffer.alloc(W * H * 4);
  for (let i = 0; i < acc.length; i += 4) {
    const a = acc[i + 3];
    rgba[i + 3] = Math.round(a * 255);
    if (a) for (let c = 0; c < 3; c++) rgba[i + c] = Math.max(0, Math.min(255, Math.round((acc[i + c] / a) * 255)));
  }
  return { bitmap: { rgba, width: W, height: H }, ...dims };
}

module.exports = { extract };
