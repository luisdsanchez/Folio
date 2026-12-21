'use strict';
// Renders build/icon.png (window/taskbar icon) from src/renderer/img/logo.svg:
// the mark centred on a dark rounded tile, so the cream frame reads on light taskbars too.
// Run: node scripts/make-icon.js
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const root = path.join(__dirname, '..');
const SIZE = 256;
const MARK_H = Math.round(SIZE * 0.68);

(async () => {
  const svg = fs.readFileSync(path.join(root, 'src/renderer/img/logo.svg'));
  const mark = await sharp(svg, { density: 1200 }).resize({ height: MARK_H }).png().toBuffer();
  const { width } = await sharp(mark).metadata();
  const tile = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><rect width="${SIZE}" height="${SIZE}" rx="${SIZE * 0.22}" fill="#1A1A1D"/></svg>`);
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  await sharp(tile)
    .composite([{ input: mark, left: Math.round((SIZE - width) / 2), top: Math.round((SIZE - MARK_H) / 2) }])
    .png().toFile(path.join(root, 'build/icon.png'));
  console.log('build/icon.png written');
})();
