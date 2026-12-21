'use strict';
/* "Open in PureRef": starts PureRef with image files as arguments; PureRef (tested 2.1.6) lays
   them out on a new unsaved board. PureRef is found through Windows' .pur file association
   (HKCR\.pur → ProgID → shell\open\command), else the usual install folders. Images only:
   PureRef can't read art files (clip, psd, kra…). */

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff']);
const MAX_ARGS = 30000; // Windows command lines stop at 32 767 characters

const regDefault = (key) => new Promise((resolve) => {
  execFile('reg', ['query', key, '/ve'], { windowsHide: true }, (err, out) => {
    const m = !err && /REG_\w+\s+(.+)\s*$/m.exec(out);
    resolve(m ? m[1].trim() : null);
  });
});

let found; // Promise<exe path | null>, looked up once per session
function findExe() {
  found ??= (async () => {
    const progId = await regDefault('HKCR\\.pur');
    const cmd = progId && (await regDefault(`HKCR\\${progId}\\shell\\open\\command`));
    const fromReg = cmd && (/^"([^"]+)"/.exec(cmd)?.[1] || cmd.split(/\s+/)[0]);
    const guesses = [fromReg, 'C:\\Program Files\\PureRef\\PureRef.exe', 'C:\\Program Files (x86)\\PureRef\\PureRef.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'PureRef', 'PureRef.exe')];
    for (const g of guesses) if (g && fs.existsSync(g)) return g;
    return null;
  })();
  return found;
}

/** → { opened, skipped: [name], error?: 'missing' | 'none' } */
async function openImages(paths) {
  const images = [], skipped = [];
  let len = 0;
  for (const p of paths) {
    if (!IMAGE.has(path.extname(p).toLowerCase()) || len + p.length + 3 > MAX_ARGS) { skipped.push(path.basename(p)); continue; }
    images.push(p);
    len += p.length + 3;
  }
  if (!images.length) return { opened: 0, skipped, error: 'none' };
  const exe = await findExe();
  if (!exe) { found = null; return { opened: 0, skipped, error: 'missing' }; } // look again next time
  spawn(exe, images, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  return { opened: images.length, skipped };
}

module.exports = { openImages };
