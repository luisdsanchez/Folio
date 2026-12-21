'use strict';
// Duplicate finder: exact byte-identical copies only (never resized / re-exported versions).
// Open folder + all subfolders → group by size → hash head+tail → full hash of what's left.
// Reads stay few and sequential-ish (2 at a time): D: is a spinning disk.

const fs = require('fs/promises');
const crypto = require('crypto');
const { listDeep } = require('./files');
const { mapLimit } = require('./thumbs/io');

const EDGE = 64 * 1024; // head + tail bytes for the quick pass
const CHUNK = 1024 * 1024;
let current = null; // running scan's token; a new scan or cancel() stops it

async function hash(p, size, quick) {
  const fh = await fs.open(p, 'r');
  try {
    const h = crypto.createHash('sha1');
    const buf = Buffer.allocUnsafe(Math.min(CHUNK, size) || 1);
    const read = async (pos, len) => {
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      h.update(buf.subarray(0, bytesRead));
    };
    if (quick) { await read(0, EDGE); await read(size - EDGE, EDGE); } else {
      for (let pos = 0; pos < size; pos += CHUNK) {
        if (current?.cancelled) throw new Error('cancelled');
        await read(pos, Math.min(CHUNK, size - pos));
      }
    }
    return h.digest('hex');
  } finally {
    await fh.close();
  }
}

/** Split each group by a hash of its files; keeps groups of ≥2. Unreadable files drop out. */
async function refine(groups, quick, token, tick) {
  const out = [];
  for (const g of groups) {
    if (token.cancelled) return out;
    const by = new Map();
    await mapLimit(g, 2, async (e) => {
      if (token.cancelled) return;
      try {
        const k = await hash(e.path, e.size, quick);
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(e);
      } catch { /* locked / gone */ }
      tick();
    });
    for (const s of by.values()) if (s.length > 1) out.push(s);
  }
  return out;
}

/** → { groups: [[entry…]…], files, truncated, cancelled } ; progress({ phase, done, total }) */
async function find(dir, progress) {
  if (current) current.cancelled = true;
  const token = (current = { cancelled: false });
  let last = 0;
  const report = (phase, done, total, force) => {
    const now = Date.now();
    if (force || now - last > 100) { last = now; progress({ phase, done, total }); }
  };
  try {
    report('list', 0, 0, true);
    const { entries, truncated } = await listDeep(dir, null, true);
    if (token.cancelled) return { cancelled: true };
    const bySize = new Map();
    for (const e of entries) {
      if (!e.size) continue; // empty files are all "identical": not useful
      if (!bySize.has(e.size)) bySize.set(e.size, []);
      bySize.get(e.size).push(e);
    }
    let groups = [...bySize.values()].filter((g) => g.length > 1);
    // Quick pass only pays off when head+tail is less than the whole file.
    const small = groups.filter((g) => g[0].size <= EDGE * 2);
    let big = groups.filter((g) => g[0].size > EDGE * 2);
    let done = 0;
    let total = big.reduce((n, g) => n + g.length, 0);
    big = await refine(big, true, token, () => report('quick', ++done, total));
    groups = small.concat(big);
    done = 0;
    total = groups.reduce((n, g) => n + g.length, 0);
    groups = await refine(groups, false, token, () => report('full', ++done, total));
    if (token.cancelled) return { cancelled: true };
    groups.sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1)); // most space to free first
    return { groups, files: entries.length, truncated };
  } finally {
    if (current === token) current = null;
  }
}

function cancel() {
  if (current) current.cancelled = true;
}

module.exports = { find, cancel };
