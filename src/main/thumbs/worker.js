'use strict';
// Worker thread: all heavy thumbnail work (format parsing, resize, encode, probes)
// runs here so the Electron main thread — which routes input — never stalls.

const { parentPort } = require('worker_threads');
const path = require('path');
const sharp = require('sharp');
const psd = require('./psd');
const clip = require('./clip');
const zip = require('./zip');
const moko = require('./moko');
const pur = require('./pur');
const blend = require('./blend');
const aseprite = require('./aseprite');
const { probe } = require('./probe');

sharp.concurrency(1); // parallelism comes from the pool; keep each worker light

// Big-first for large thumbs, small-first for small ones; 12 MB cap on the big one.
const zipPair = (big, small) => (f, size) => zip.extract(f, size > 256 ? [big, small] : [small, big], 12e6);
const READERS = {
  psd: (f, size) => psd.extract(f, size), psb: (f, size) => psd.extract(f, size),
  clip: (f) => clip.extract(f),
  kra: zipPair('mergedimage.png', 'preview.png'), krz: zipPair('mergedimage.png', 'preview.png'),
  ora: zipPair('mergedimage.png', 'Thumbnails/thumbnail.png'),
  procreate: (f) => zip.extract(f, ['QuickLook/Thumbnail.png']),
  moko: (f, size) => moko.extract(f, size), // layer mips composited (falls back to the 320px preview)
  pur: (f, size) => pur.extract(f, size), // mosaic of the board's first 8 images
  // Not art files ("other files" tiles), but they carry a picture:
  blend: (f) => blend.extract(f), // Blender's saved 128 px preview
  aseprite: (f, size) => aseprite.extract(f, size), ase: (f, size) => aseprite.extract(f, size), // first frame, crisp
};

// Plain images sharp decodes itself (shrink-on-load for JPEG); others → Windows shell in main.
const SHARP_IMAGES = new Set(['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'tif', 'tiff', 'avif']);

/** { input: sharp, width, height } for `file` read at ≥ `size`, or null = not a format we read
 *  here (main falls back to Windows shell thumbnails). */
async function source(file, size) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const reader = READERS[ext];
  if (!reader && !SHARP_IMAGES.has(ext)) return null;
  const out = reader ? await reader(file, size) : { file };
  const input = out.bitmap
    ? sharp(out.bitmap.rgba, { raw: { width: out.bitmap.width, height: out.bitmap.height, channels: 4 } })
    : sharp(out.encoded || out.file, { failOn: 'none', limitInputPixels: false }).rotate(); // rotate(): EXIF orientation
  let { width, height } = out;
  if (!width && !out.bitmap) {
    const m = await sharp(out.encoded || out.file).metadata();
    const swap = m.orientation >= 5;
    width = swap ? m.height : m.width; height = swap ? m.width : m.height;
  }
  return { input, width, height };
}

async function render(file, size) {
  const src = await source(file, size);
  return src && { ...(await encode(src.input, size)), width: src.width, height: src.height };
}

// ---------------------------------------------------------------- commission deliverables
/** Logo overlay for an image of w×h: bottom-right corner, `scale` of the short side, `opacity`. */
async function watermark(logo, w, h) {
  const short = Math.min(w, h);
  const lw = Math.max(16, Math.round(short * logo.scale));
  const img = await sharp(logo.path).ensureAlpha()
    .resize(lw, lw, { fit: 'inside' })
    .linear([1, 1, 1, logo.opacity], [0, 0, 0, 0]) // fade the alpha channel only
    .png().toBuffer({ resolveWithObject: true });
  const m = Math.round(short * 0.035);
  return { input: img.data, left: w - img.info.width - m, top: h - img.info.height - m };
}

/** Flattened (no alpha: client previews are JPEG) RGB buffer + size, logo applied. */
async function finish(input, logo, out) {
  const { data, info } = await input.flatten({ background: '#ffffff' }).raw().toBuffer({ resolveWithObject: true });
  let img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  if (logo) img = img.composite([await watermark(logo, info.width, info.height)]);
  await img.jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toFile(out);
  return { out, width: info.width, height: info.height };
}

/** Client preview: `file` scaled to `size` px on its long side, watermarked. */
async function exportImage({ file, size, out, logo }) {
  const src = await source(file, size);
  if (!src) throw new Error('Folio can\'t read this file type for export');
  return finish(src.input.resize(size, size, { fit: 'inside', withoutEnlargement: true }), logo, out);
}

/** Progress collage: frames (paths or buffers) side by side at one height. */
async function collage({ frames, out, logo }) {
  frames = frames.map((f) => (typeof f === 'string' ? f : Buffer.from(f))); // buffers arrive as Uint8Array
  const metas = await Promise.all(frames.map((f) => sharp(f).metadata()));
  const H = Math.min(800, ...metas.map((m) => m.height));
  const imgs = await Promise.all(frames.map((f) => sharp(f).resize({ height: H }).flatten({ background: '#ffffff' })
    .toBuffer({ resolveWithObject: true })));
  const gap = Math.round(H * 0.03);
  const W = imgs.reduce((s, i) => s + i.info.width, 0) + gap * (imgs.length + 1);
  let x = gap;
  const parts = imgs.map((i) => { const p = { input: i.data, left: x, top: gap }; x += i.info.width + gap; return p; });
  const canvas = sharp({ create: { width: W, height: H + gap * 2, channels: 3, background: '#17191a' } }).composite(parts);
  return finish(sharp(await canvas.png({ compressionLevel: 1 }).toBuffer()), logo, out);
}

/** Resize a sharp input to fit `size` and encode (PNG only when there's real transparency). */
async function encode(input, size) {
  const { data, info } = await input
    .resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let alpha = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) { alpha = true; break; }
  const enc = sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } });
  const buf = alpha ? await enc.png({ compressionLevel: 6 }).toBuffer() : await enc.removeAlpha().jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
  return { data: buf, type: alpha ? 'image/png' : 'image/jpeg', aspect: info.height / info.width, color: alpha ? -1 : dominant(data) };
}

/** Placeholder colour (0xRRGGBB) of opaque RGBA pixels: the fullest 4-bit-per-channel bucket,
 *  averaged. Samples ~4k pixels, so it costs well under a millisecond. -1 = transparent art
 *  (keeps the checkerboard). */
function dominant(data) {
  const n = data.length >> 2, step = Math.max(1, Math.floor(n / 4096)) * 4;
  const cnt = new Uint32Array(4096), sum = new Float64Array(4096 * 3);
  for (let i = 0; i < data.length; i += step) {
    const r = data[i], g = data[i + 1], b = data[i + 2], k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    cnt[k]++; sum[k * 3] += r; sum[k * 3 + 1] += g; sum[k * 3 + 2] += b;
  }
  let best = 0;
  for (let k = 1; k < 4096; k++) if (cnt[k] > cnt[best]) best = k;
  const c = cnt[best] || 1, ch = (j) => Math.round(sum[best * 3 + j] / c);
  return (ch(0) << 16) | (ch(1) << 8) | ch(2);
}

parentPort.on('message', async ({ id, op, file, size, data, job }) => {
  try {
    const result = op === 'render' ? await render(file, size)
      : op === 'export' ? await exportImage(job)
      : op === 'collage' ? await collage(job)
      : op === 'scale' ? await encode(sharp(data), size) // smaller size from a cached master: ~10 ms
      : op === 'color' ? await encode(sharp(data), 64).then((o) => o.color) // colour of a cached thumb from before colours
      : await probe(file, path.extname(file).slice(1).toLowerCase());
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});
