'use strict';
// Thumbnail cache bookkeeping: index.json maps cache key → [statKey, ext, bytes, lastUsed].
// - add(): a file's new version drops its older thumbnails right away (same path, other stat).
// - prune(): background pass that drops thumbs of deleted/changed files (unplugged drives are
//   skipped, never treated as deleted), then trims least-recently-used down to the size cap.
// Files cached before the index existed get indexed on their next hit; until then they only
// go under the size cap (oldest first).

const fs = require('fs/promises');
const path = require('path');
const { mapLimit } = require('./io');

const MAX_BYTES = 1024 ** 3; // 1 GB
const pathOf = (sk) => sk.slice(0, sk.lastIndexOf('|', sk.lastIndexOf('|') - 1));

class CacheIndex {
  constructor(dir) {
    Object.assign(this, { dir, file: path.join(dir, 'index.json'), map: new Map(), byPath: new Map() });
  }

  async load() {
    try {
      for (const [k, v] of Object.entries(JSON.parse(await fs.readFile(this.file, 'utf8')))) this._set(k, v);
    } catch { /* none yet */ }
  }

  _set(key, v) {
    this.map.set(key, v);
    const p = pathOf(v[0]);
    if (!this.byPath.has(p)) this.byPath.set(p, new Set());
    this.byPath.get(p).add(key);
  }

  _drop(key) {
    const v = this.map.get(key);
    if (!v) return;
    this.map.delete(key);
    const set = this.byPath.get(pathOf(v[0]));
    set?.delete(key);
    if (set && !set.size) this.byPath.delete(pathOf(v[0]));
    fs.rm(path.join(this.dir, `${key}.${v[1]}`), { force: true }).catch(() => {});
    this._saveSoon();
  }

  /** Cache hit: refresh last-used (and index files cached before the index existed). */
  touch(key, sk, ext, bytes) {
    const v = this.map.get(key);
    if (v) v[3] = Date.now(); else this._set(key, [sk, ext, bytes, Date.now()]);
    this._saveSoon();
  }

  /** New thumbnail written: index it and drop thumbnails of the file's older versions. */
  add(key, sk, ext, bytes) {
    for (const k of [...(this.byPath.get(pathOf(sk)) || [])]) if (this.map.get(k)[0] !== sk) this._drop(k);
    this._set(key, [sk, ext, bytes, Date.now()]);
    this._saveSoon();
  }

  _saveSoon() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.save(), 3000);
  }

  save() {
    clearTimeout(this._t);
    return fs.writeFile(this.file, JSON.stringify(Object.fromEntries(this.map))).catch(() => {});
  }

  clear() { this.map.clear(); this.byPath.clear(); return this.save(); }

  /** `current(p)` → the path's statKey now, null if gone, undefined if unknown (drive offline).
   *  Returns { stale, trimmed, bytes } for the debug log. */
  async prune(current, maxBytes = MAX_BYTES) {
    let stale = 0;
    for (const [p, keys] of [...this.byPath]) {
      const now = await current(p);
      if (now === undefined) continue;
      for (const k of [...keys]) if (this.map.get(k)[0] !== now) { this._drop(k); stale++; }
    }

    // Size cap over everything in the folder, indexed or not (unindexed: cache-file mtime).
    const all = await fs.readdir(this.dir);
    for (const n of all) if (n.endsWith('.tmp') && !n.endsWith(`.${process.pid}.tmp`)) fs.rm(path.join(this.dir, n), { force: true }).catch(() => {}); // past sessions' interrupted writes
    const names = all.filter((n) => /^[0-9a-f]{40}\.(jpg|png)$/.test(n));
    const files = (await mapLimit(names, 16, async (n) => {
      const key = n.slice(0, 40);
      const v = this.map.get(key);
      if (v) return { key, bytes: v[2], at: v[3] };
      try { const st = await fs.stat(path.join(this.dir, n)); return { key, name: n, bytes: st.size, at: st.mtimeMs }; } catch { return null; }
    })).filter(Boolean);
    let bytes = files.reduce((s, f) => s + f.bytes, 0);
    let trimmed = 0;
    if (bytes > maxBytes) {
      files.sort((a, b) => a.at - b.at);
      for (const f of files) {
        if (bytes <= maxBytes * 0.8) break; // trim to 80% so this doesn't run every time
        if (f.name) await fs.rm(path.join(this.dir, f.name), { force: true }).catch(() => {});
        else this._drop(f.key);
        bytes -= f.bytes;
        trimmed++;
      }
    }
    await this.save();
    return { stale, trimmed, bytes };
  }
}

module.exports = { CacheIndex, pathOf };
