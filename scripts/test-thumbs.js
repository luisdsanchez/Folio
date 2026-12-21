'use strict';
// Renders thumbnails for the files given on the command line (or env THUMB_FILES,
// separated by "|") and writes them to the folder in THUMB_OUT. Run with:
//   npx electron scripts/test-thumbs.js
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { ThumbService } = require('../src/main/thumbs');

app.whenReady().then(async () => {
  const files = (process.env.THUMB_FILES || '').split('|').filter(Boolean);
  const outDir = process.env.THUMB_OUT || path.join(__dirname, '..', 'thumb-test-out');
  fs.mkdirSync(outDir, { recursive: true });
  const svc = new ThumbService(fs.mkdtempSync(path.join(os.tmpdir(), 'easel-test-')));
  const probes = await svc.probe(files);
  for (const [k, f] of files.entries()) {
    const t0 = Date.now();
    try {
      const out = await svc.get(f, Number(process.env.THUMB_SIZE || 400));
      out.width = probes[k].width; out.height = probes[k].height;
      const name = path.basename(f).replace(/[^\w.-]/g, '_') + (out.type === 'image/png' ? '.png' : '.jpg');
      fs.writeFileSync(path.join(outDir, name), out.data);
      console.log(`OK   ${Date.now() - t0}ms  ${out.width}x${out.height}  ${f}`);
    } catch (e) {
      console.log(`FAIL ${Date.now() - t0}ms  ${f}  ${e.message}`);
    }
  }
  app.quit();
});
