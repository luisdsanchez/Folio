'use strict';
// Minimal ZIP reader: pulls one entry out of a zip without reading the whole
// archive. Used for Krita (.kra), OpenRaster (.ora), Procreate (.procreate) and Moko (.moko).

const fs = require('fs/promises');
const zlib = require('zlib');
const { promisify } = require('util');
const { readAt } = require('./io');

const inflateRaw = promisify(zlib.inflateRaw);

async function listEntries(fh, size) {
  const tailLen = Math.min(size, 65557);
  const tail = await readAt(fh, size - tailLen, tailLen);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  }
  if (e < 0) throw new Error('Not a zip archive');

  let count = tail.readUInt16LE(e + 10);
  let cdSize = tail.readUInt32LE(e + 12);
  let cdOff = tail.readUInt32LE(e + 16);

  if (cdOff === 0xffffffff || cdSize === 0xffffffff || count === 0xffff) {
    // ZIP64: the locator sits just before the classic end record.
    const loc = e - 20;
    if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const z = await readAt(fh, z64Off, 56);
      if (z.readUInt32LE(0) === 0x06064b50) {
        count = Number(z.readBigUInt64LE(32));
        cdSize = Number(z.readBigUInt64LE(40));
        cdOff = Number(z.readBigUInt64LE(48));
      }
    }
  }

  const cd = await readAt(fh, cdOff, cdSize);
  const entries = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const method = cd.readUInt16LE(p + 10);
    let compSize = cd.readUInt32LE(p + 20);
    let uncompSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    let localOff = cd.readUInt32LE(p + 42);
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen);

    // ZIP64 extended info overrides 0xFFFFFFFF fields, in this order.
    let x = p + 46 + nameLen;
    const xEnd = x + extraLen;
    while (x + 4 <= xEnd) {
      const id = cd.readUInt16LE(x);
      const sz = cd.readUInt16LE(x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (uncompSize === 0xffffffff) { uncompSize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (compSize === 0xffffffff) { compSize = Number(cd.readBigUInt64LE(q)); q += 8; }
        if (localOff === 0xffffffff) { localOff = Number(cd.readBigUInt64LE(q)); q += 8; }
      }
      x += 4 + sz;
    }

    entries.push({ name, method, compSize, uncompSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readEntry(fh, entry) {
  const lh = await readAt(fh, entry.localOff, 30);
  if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('Bad zip local header');
  const dataOff = entry.localOff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const raw = await readAt(fh, dataOff, entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error(`Unsupported zip compression ${entry.method}`);
}

/** First `n` bytes of the first matching entry (partial inflate: cheap header reads). */
async function head(file, candidates, n) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const byName = new Map((await listEntries(fh, size)).map((en) => [en.name.replace(/\\/g, '/').toLowerCase(), en]));
    const en = candidates.map((c) => byName.get(c.toLowerCase())).find(Boolean);
    if (!en) throw new Error('No entry');
    const lh = await readAt(fh, en.localOff, 30);
    const dataOff = en.localOff + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const raw = await readAt(fh, dataOff, Math.min(en.compSize, en.method === 0 ? n : 4096));
    const out = en.method === 0 ? raw : zlib.inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    if (out.length < n) throw new Error('Short entry');
    return out.subarray(0, n);
  } finally {
    await fh.close();
  }
}

/**
 * Return the first entry found from `candidates` (case-insensitive), skipping
 * any whose compressed size exceeds `maxBytes` unless it's the last option.
 */
async function extract(file, candidates, maxBytes = Infinity) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const entries = await listEntries(fh, size);
    const byName = new Map(entries.map((en) => [en.name.replace(/\\/g, '/').toLowerCase(), en]));
    const found = candidates.map((c) => byName.get(c.toLowerCase())).filter(Boolean);
    if (!found.length) throw new Error('No preview inside archive');
    const pick = found.find((en) => en.compSize <= maxBytes) || found[found.length - 1];
    return { encoded: await readEntry(fh, pick) };
  } finally {
    await fh.close();
  }
}

/** Every entry of `file` whose name passes `want(name)` → Map name → Buffer (one open, in file order). */
async function readMany(file, want) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const out = new Map();
    const entries = (await listEntries(fh, size)).filter((en) => want(en.name.replace(/\\/g, '/'))).sort((a, b) => a.localOff - b.localOff);
    for (const en of entries) out.set(en.name.replace(/\\/g, '/'), await readEntry(fh, en));
    return out;
  } finally {
    await fh.close();
  }
}

module.exports = { extract, head, readMany };
