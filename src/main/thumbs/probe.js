'use strict';
// Cheap dimension probes (headers only) so the masonry layout is final before thumbnails load.
// Returns { width, height, exact } — exact=false when only a preview's aspect is known (Moko).

const fs = require('fs/promises');
const sharp = require('sharp');
const zip = require('./zip');
const clip = require('./clip');
const { readAt } = require('./io');

async function psd(file) {
  const fh = await fs.open(file, 'r');
  try {
    const h = await readAt(fh, 0, 26);
    if (h.toString('latin1', 0, 4) !== '8BPS') throw new Error('not psd');
    return { width: h.readUInt32BE(18), height: h.readUInt32BE(14), exact: true };
  } finally { await fh.close(); }
}

const pngHead = (b) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20) });
const zipPng = (names, exact = true) => async (file) => ({ ...pngHead(await zip.head(file, names, 24)), exact });

async function viaSharp(file) {
  const m = await sharp(file).metadata();
  const swap = m.orientation >= 5; // EXIF rotated 90°
  return { width: swap ? m.height : m.width, height: swap ? m.width : m.height, exact: true };
}

const PROBES = {
  psd, psb: psd,
  clip: (f) => clip.dims(f).then((d) => ({ ...d, exact: true })),
  kra: zipPng(['mergedimage.png', 'preview.png']), krz: zipPng(['mergedimage.png', 'preview.png']),
  ora: zipPng(['mergedimage.png', 'Thumbnails/thumbnail.png']),
  procreate: zipPng(['QuickLook/Thumbnail.png'], false),
  moko: zipPng(['preview.png'], false),
};
for (const e of ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'tif', 'tiff', 'avif']) PROBES[e] = viaSharp;

async function probe(file, ext) {
  const fn = PROBES[ext];
  if (!fn) return null;
  const d = await fn(file);
  return d.width && d.height ? d : null;
}

module.exports = { probe };
