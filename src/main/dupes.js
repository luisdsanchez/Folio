'use strict';
// Duplicate finder: exact byte-identical copies only (never resized / re-exported versions).
// Numbered sequences (animation frames, ≥3 in a folder) never pair with each other.
// Open folder + all subfolders → group by size → hash head+tail → full hash of what's left.
// Reads stay few and sequential-ish (2 at a time): D: is a spinning disk.

const fs = require('fs/promises');
const path = require('path');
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

/** Animation frames / numbered sequences: same folder, same name except a trailing number
 *  (walk_0001.png, IDLE_up.png0001). Frames often come out byte-identical (held poses), but
 *  they are not duplicates. → path → sequence key, only for runs of ≥3 files. */
function sequences(entries) {
  const keyOf = (p) => {
    const dir = path.dirname(p).toLowerCase();
    const name = path.basename(p).toLowerCase();
    if (/\d$/.test(name)) return `${dir}|${name.replace(/\d+$/, '')}`; // number after the extension
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    return /\d$/.test(stem) ? `${dir}|${stem.replace(/\d+$/, '')}#${ext}` : null;
  };
  const keys = new Map(), count = new Map();
  for (const e of entries) {
    const k = keyOf(e.path);
    if (!k) continue;
    keys.set(e.path, k);
    count.set(k, (count.get(k) || 0) + 1);
  }
  for (const [p, k] of keys) if (count.get(k) < 3) keys.delete(p);
  return keys;
}

/** Keeps at most one frame per sequence in a group (a frame copied elsewhere still counts). */
function dropFrames(group, seq) {
  const seen = new Set();
  return group.filter((e) => {
    const k = seq.get(e.path);
    if (!k) return true;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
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
    const seq = sequences(entries);
    // Frames of one sequence never pair up. Before hashing: skip same-size groups that are all
    // one sequence (saves the reads); after: keep one frame per sequence in each group.
    const oneSeq = (g) => { const k = seq.get(g[0].path); return k && g.every((e) => seq.get(e.path) === k); };
    let groups = [...bySize.values()].filter((g) => g.length > 1 && !oneSeq(g));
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
    groups = groups.map((g) => dropFrames(g, seq)).filter((g) => g.length > 1);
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
