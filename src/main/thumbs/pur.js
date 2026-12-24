'use strict';
// PureRef (.pur) boards. PureRef 2 files are SQLite databases (table `images`, column `data` = the
// PNG/JPEG) behind a PureRef header + 256px board thumbnail; to make room for that header the
// database's first bytes were moved to the end of the file (the header says where: the old copy
// ends the file). Pages are read straight from the file (sqlite.js), only the first 8 images.
// Older boards embed every reference as a plain PNG / JPEG, found by signature. The thumbnail is a
// square mosaic of the first 8 (file order ≈ the order they were added), centred with padding:
// 1 → whole, 2 → 2×1, 3–4 → 2×2, 5–6 → 3×2, 7–9 → 3×3 (a short last row is centred).
// Each image's exact end comes from its own structure (PNG chunks, JPEG markers): JPEGs carry EXIF
// thumbnails inside, so "up to the next signature" cuts them short (grey, glitched tiles). Anything
// that doesn't decode cleanly is skipped. Reads 8 MB at a time, stops once it has enough.

const fs = require('fs/promises');
const sharp = require('sharp');
const { readAt } = require('./io');
const sqlite = require('./sqlite');

const WANT = 8, STEP = 8 * 2 ** 20, CAP = 96 * 2 ** 20, MIN = 96;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG = Buffer.from([0xff, 0xd8, 0xff]);

/** End (exclusive) of the PNG at `at`; -1 = runs past `buf`; null = not really a PNG. */
function pngEnd(buf, at) {
  let p = at + 8;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || len > 0x7fffffff) return null;
    p += 12 + len;
    if (type === 'IEND') return p <= buf.length ? p : -1;
  }
  return -1;
}

/** End (exclusive, after EOI) of the JPEG at `at`; -1 = runs past `buf`; null = not a JPEG. */
function jpgEnd(buf, at) {
  let p = at + 2;
  for (;;) {
    if (p + 4 > buf.length) return -1;
    if (buf[p] !== 0xff) return null;
    const m = buf[p + 1];
    if (m === 0xff) { p++; continue; } // fill byte
    if (m === 0xd9) return p + 2; // EOI
    if (m >= 0xd0 && m <= 0xd7) { p += 2; continue; }
    const len = buf.readUInt16BE(p + 2);
    if (len < 2) return null;
    p += 2 + len; // whole segment (EXIF thumbnails live inside APP1: skipped with it)
    if (m !== 0xda) continue;
    // After SOS: entropy-coded data up to the next real marker (not FF00 stuffing / restarts).
    for (;;) {
      const f = buf.indexOf(0xff, p);
      if (f < 0 || f + 1 >= buf.length) return -1;
      const n = buf[f + 1];
      if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { p = f + 2; continue; }
      if (n === 0xff) { p = f + 1; continue; }
      p = f; // EOI, or the next scan of a progressive JPEG
      break;
    }
  }
}

/** `data` decodes cleanly and is big enough to show. */
async function usable(data) {
  try {
    const m = await sharp(data).metadata();
    if (m.width < MIN || m.height < MIN) return false;
    await sharp(data).resize(16, 16).raw().toBuffer(); // full decode: corrupt data throws
    return true;
  } catch { return false; }
}

/** PureRef 2: the database's file offset is in the header's first bytes → images, or null. */
async function fromDb(fh, size) {
  const head = await readAt(fh, 0, 128);
  for (let o = 0; o + 4 <= head.length; o++) {
    const at = head.readUInt32BE(o);
    if (!at || at % 512 || at >= size) continue;
    const sig = await readAt(fh, at, 16);
    if (sig.toString('latin1') !== 'SQLite format 3\0') continue;
    const db = await sqlite.open(fh, { moved: size - at, movedAt: at });
    const t = db && await db.rows('images', WANT, async (r, cols) => {
      const d = r[cols.indexOf('data')];
      return Buffer.isBuffer(d) && usable(d);
    });
    if (!t) return null;
    const i = t.cols.indexOf('data');
    return t.rows.map((r) => Buffer.from(r[i]));
  }
  return null;
}

/** Up to WANT cleanly decodable images → [Buffer]. */
async function images(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const db = await fromDb(fh, size).catch(() => null);
    if (db) return db;
    const limit = Math.min(size, CAP);
    const found = [];
    let buf = Buffer.alloc(0), base = 0, p = 0; // buf = file[base, base + buf.length); p = scan position
    while (found.length < WANT) {
      const ip = buf.indexOf(PNG, p), ij = buf.indexOf(JPG, p);
      const at = ip < 0 ? ij : ij < 0 ? ip : Math.min(ip, ij);
      const end = at < 0 ? -1 : at === ip ? pngEnd(buf, at) : jpgEnd(buf, at);
      if (at >= 0 && end !== -1) {
        if (end === null) { p = at + 1; continue; } // signature by chance
        const data = buf.subarray(at, end);
        p = end;
        if (await usable(data)) found.push(Buffer.from(data));
        continue;
      }
      // More bytes needed: no signature left, or an image runs past what's read.
      if (base + buf.length >= limit) break;
      const keep = at >= 0 ? at : Math.max(p, buf.length - 16); // keep an unfinished image / a split signature
      const more = await readAt(fh, base + buf.length, Math.min(STEP, limit - base - buf.length));
      if (!more.length) break;
      buf = Buffer.concat([buf.subarray(keep), more]);
      base += keep;
      p = at >= 0 ? 0 : Math.max(0, p - keep);
    }
    return found;
  } finally {
    await fh.close();
  }
}

/** Square mosaic, `size` px, centred with padding → { bitmap, width, height }. */
async function extract(file, size) {
  const found = await images(file);
  const S = Math.max(256, Math.min(size, 1600));
  const n = Math.max(1, found.length);
  const cols = n === 1 ? 1 : n <= 4 ? 2 : 3;
  const pad = Math.round(S * 0.07), gap = Math.max(2, Math.round(S * 0.012));
  const cell = Math.floor((S - 2 * pad - gap * (cols - 1)) / cols);
  const decoded = (await Promise.all(found.map(async (data) => {
    try { return await sharp(data).rotate().resize(cell, cell, { fit: 'cover', position: 'attention' }).png().toBuffer(); } catch { return null; }
  }))).filter(Boolean);
  if (!decoded.length) throw new Error('No images in this PureRef board');
  const rows = Math.ceil(decoded.length / cols);
  const top0 = Math.round((S - (rows * cell + gap * (rows - 1))) / 2);
  const tiles = decoded.map((input, i) => {
    const r = Math.floor(i / cols), inRow = Math.min(cols, decoded.length - r * cols); // short last row: centred
    const left0 = Math.round((S - (inRow * cell + gap * (inRow - 1))) / 2);
    return { input, left: left0 + (i % cols) * (cell + gap), top: top0 + r * (cell + gap) };
  });
  const rgba = await sharp({ create: { width: S, height: S, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(tiles).raw().toBuffer();
  return { bitmap: { rgba, width: S, height: S }, width: S, height: S };
}

module.exports = { extract };
