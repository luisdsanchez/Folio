'use strict';
// Aktiv Grotesk is a commercial font: the .otf files never go into git. This keeps an ENCRYPTED
// copy (build/fonts.enc, AES-256-GCM) in the repo so GitHub Actions can put them into the
// installer; the key lives only in the FONTS_KEY repo secret (and fonts.key on this PC, gitignored).
//   node scripts/fonts.js pack     src/renderer/fonts/*.otf → build/fonts.enc (makes fonts.key if missing)
//   node scripts/fonts.js unpack   build/fonts.enc → src/renderer/fonts/ (needs FONTS_KEY; no key = skip)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'src', 'renderer', 'fonts');
const ENC = path.join(ROOT, 'build', 'fonts.enc');
const KEYFILE = path.join(ROOT, 'fonts.key');

function key() {
  const k = (process.env.FONTS_KEY || (fs.existsSync(KEYFILE) ? fs.readFileSync(KEYFILE, 'utf8') : '')).trim();
  return /^[0-9a-f]{64}$/i.test(k) ? Buffer.from(k, 'hex') : null;
}

function pack() {
  let k = key();
  if (!k) {
    k = crypto.randomBytes(32);
    fs.writeFileSync(KEYFILE, k.toString('hex'));
    console.log(`New key written to fonts.key. Add it to GitHub: repo Settings > Secrets and variables > Actions > New secret, name FONTS_KEY, value:\n\n${k.toString('hex')}\n`);
  }
  const files = fs.readdirSync(DIR).filter((f) => /\.(otf|ttf|woff2?)$/i.test(f));
  if (!files.length) throw new Error(`No fonts in ${DIR}`);
  // Simple container: [u16 name length][name][u32 size][bytes] per file.
  const parts = [];
  for (const f of files) {
    const name = Buffer.from(f), data = fs.readFileSync(path.join(DIR, f));
    const head = Buffer.alloc(6 + name.length);
    head.writeUInt16LE(name.length, 0); name.copy(head, 2); head.writeUInt32LE(data.length, 2 + name.length);
    parts.push(head, data);
  }
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const body = Buffer.concat([c.update(Buffer.concat(parts)), c.final()]);
  fs.writeFileSync(ENC, Buffer.concat([iv, c.getAuthTag(), body]));
  console.log(`Packed ${files.length} fonts into build/fonts.enc (${files.join(', ')})`);
}

function unpack() {
  const k = key();
  if (!k) { console.log('FONTS_KEY not set: building without Aktiv Grotesk (Segoe UI fallback).'); return; }
  if (!fs.existsSync(ENC)) { console.log('No build/fonts.enc: building without Aktiv Grotesk.'); return; }
  const buf = fs.readFileSync(ENC);
  const d = crypto.createDecipheriv('aes-256-gcm', k, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  const all = Buffer.concat([d.update(buf.subarray(28)), d.final()]);
  fs.mkdirSync(DIR, { recursive: true });
  let i = 0, n = 0;
  while (i < all.length) {
    const len = all.readUInt16LE(i); const name = all.subarray(i + 2, i + 2 + len).toString();
    const size = all.readUInt32LE(i + 2 + len); const start = i + 6 + len;
    fs.writeFileSync(path.join(DIR, path.basename(name)), all.subarray(start, start + size));
    i = start + size; n++;
  }
  console.log(`Unpacked ${n} fonts into src/renderer/fonts`);
}

const cmd = process.argv[2];
if (cmd === 'pack') pack();
else if (cmd === 'unpack') unpack();
else { console.log('usage: node scripts/fonts.js pack|unpack'); process.exit(1); }
