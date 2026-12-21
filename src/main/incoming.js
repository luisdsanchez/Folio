'use strict';
// Paste / drop to save: things arriving from outside Folio land in a folder as new files.
// Files are always copied (originals stay put); images become files with a free name.

const fs = require('fs/promises');
const path = require('path');
const { clipboard, net } = require('electron');
const { transfer, freeName } = require('./ops');

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };
const MAX = 300 * 1024 * 1024;

/** Windows-safe file name, keeping (or adding) the extension. */
function safeName(name, ext) {
  let n = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n) n = `Image ${stamp()}`;
  if (ext && !path.extname(n)) n += `.${ext}`;
  const e = path.extname(n);
  return n.length > 150 ? n.slice(0, 150 - e.length) + e : n;
}

const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function writeNew(dir, name, buf) {
  const to = await freeName(dir, name);
  await fs.writeFile(to, buf, { flag: 'wx' });
  return to;
}

/** Bytes from a drop (an image dragged out of a browser arrives without a path). */
const saveBytes = (dir, name, bytes) => writeNew(dir, safeName(name), Buffer.from(bytes));

/** An image URL dropped from a browser (http/https only). → saved path */
async function download(dir, url) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('unsupported');
  const res = await net.fetch(url);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !TYPES[type]) throw new Error('not an image');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX) throw new Error('too big');
  let name = decodeURIComponent(path.posix.basename(u.pathname) || '');
  if (path.extname(name).slice(1).toLowerCase() !== TYPES[type]) name = path.parse(name).name; // ".php", "?format=jpg"…
  return writeNew(dir, safeName(name || `Image ${stamp()}`, TYPES[type]), buf);
}

/** A file copied in Explorer (fallback: the renderer's paste event normally carries the files). */
function clipboardFile() {
  const p = clipboard.read('FileNameW').replace(/\0[\s\S]*$/, '');
  return p ? [p] : [];
}

/** Ctrl+V fallback: copied files are copied in; otherwise an image is saved as "Pasted <date time>.png".
 *  → { files: [paths] } | { saved: path } | null (nothing usable) */
async function paste(dir) {
  const files = clipboardFile();
  if (files.length) {
    const r = await transfer(files, dir, false);
    return { files: r.pairs.map((p) => p[1]), failed: r.failed };
  }
  let png = clipboard.readBuffer('PNG'); // apps that offer PNG: no re-encode
  if (!png.length) {
    const img = clipboard.readImage();
    if (img.isEmpty()) return null;
    png = img.toPNG();
  }
  return { saved: await writeNew(dir, `Pasted ${stamp()}.png`, png) };
}

module.exports = { saveBytes, download, paste };
