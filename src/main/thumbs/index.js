'use strict';
// Thumbnail service (main thread): disk cache, generation queue, worker pool,
// dims index, shell-thumbnail fallback. Heavy work happens in worker.js.

const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { nativeImage } = require('electron');
const { CacheIndex, pathOf } = require('./cacheindex');
const { mapLimit } = require('./io');

const CACHE_VERSION = 5;
// Per-format output version: bump one when only that reader changes (re-renders just those files).
const FORMAT_VERSION = { moko: 2, pur: 3 };
const ART_EXTS = new Set(['psd', 'psb', 'clip', 'kra', 'krz', 'ora', 'procreate', 'moko']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif', 'ico']);
const PREVIEW_ONLY = new Set(['procreate']); // dims come from a small preview, not the canvas (moko: reader returns the canvas size)
// Sources are read and decoded once, at MASTER px; smaller sizes are scaled from that cached
// master (~10 ms) instead of re-reading a huge file (slow on spinning disks). Larger sizes
// (QuickLook) still come from the source.
const MASTER = 800;

const extOf = (file) => path.extname(file).slice(1).toLowerCase();
// Boards (PureRef): get a thumbnail (mosaic of their images, thumbs/pur.js) but are never "the artwork".
const BOARD_EXTS = new Set(['pur']);
const isBoard = (file) => BOARD_EXTS.has(extOf(file));
const isVisual = (file) => IMAGE_EXTS.has(extOf(file)) || ART_EXTS.has(extOf(file)) || isBoard(file);
const statKey = (file, st) => `${path.resolve(file).toLowerCase()}|${st.mtimeMs}|${st.size}`;

class Pool {
  constructor(n) {
    this.workers = Array.from({ length: n }, () => this._spawn());
    this.load = new Map(this.workers.map((w) => [w, 0])); // jobs in flight per worker
    this.pending = new Map();
    this.seq = 0;
  }

  _spawn() {
    const w = new Worker(path.join(__dirname, 'worker.js'));
    w.on('message', ({ id, result, error }) => {
      const p = this.pending.get(id);
      this.pending.delete(id);
      this.load.set(w, this.load.get(w) - 1);
      if (p) error ? p.reject(new Error(error)) : p.resolve(result);
    });
    w.on('error', (e) => console.error('[thumb worker]', e));
    w.unref();
    return w;
  }

  run(msg) {
    const id = ++this.seq;
    // Least busy worker: round-robin could queue a job behind a 10 s render while another idles.
    const w = this.workers.reduce((a, b) => (this.load.get(b) < this.load.get(a) ? b : a));
    this.load.set(w, this.load.get(w) + 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ id, ...msg });
    });
  }
}

/** Windows shell thumbnail (async, off-thread in Chromium); small, so encoding here is cheap. */
async function shellThumb(file, size) {
  let img = await nativeImage.createThumbnailFromPath(path.resolve(file), { width: size, height: size });
  if (img.isEmpty()) throw new Error('No thumbnail');
  const s = img.getSize();
  if (Math.max(s.width, s.height) > size) img = img.resize(s.width >= s.height ? { width: size } : { height: size });
  const t = img.getSize();
  const bmp = img.toBitmap();
  let alpha = false;
  for (let i = 3; i < bmp.length; i += 4) if (bmp[i] !== 255) { alpha = true; break; }
  return { data: alpha ? img.toPNG() : img.toJPEG(88), type: alpha ? 'image/png' : 'image/jpeg', aspect: t.height / t.width };
}

class ThumbService {
  // Generation stays modest so a folder of 100+ PSDs never swamps the machine.
  constructor(cacheDir, concurrency = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4)))) {
    Object.assign(this, { cacheDir, concurrency, active: 0, waiting: [], inflight: new Map(), dims: new Map(), none: new Set() }); // none: statKeys with no picture (this session)
    this.pool = new Pool(concurrency);
    this.fast = new Pool(1); // probes + master scaling: never stuck behind a slow render
    this.dimsFile = path.join(cacheDir, 'dims.json');
    this.index = new CacheIndex(cacheDir);
    this.ready = fs.mkdir(cacheDir, { recursive: true }).then(async () => {
      try { this.dims = new Map(Object.entries(JSON.parse(await fs.readFile(this.dimsFile, 'utf8')))); } catch { /* none yet */ }
      await this.index.load();
    });
  }

  /** [w, h, exact, color?] for a stat'd file, if known (w = 0: only the colour is known;
   *  color = 0xRRGGBB placeholder, -1 = transparent, missing = not worked out yet). */
  dimsOf(file, st) { return this.dims.get(statKey(file, st)); }

  _rememberDims(key, w, h, exact) {
    if (!w || !h) return;
    const prev = this.dims.get(key);
    if (prev?.[0] && (prev[2] || !exact)) return;
    this.dims.set(key, [w, h, exact ? 1 : 0, ...(prev?.[3] != null ? [prev[3]] : [])]);
    this._saveDimsSoon();
  }

  _rememberColor(key, color) {
    if (color == null) return;
    const prev = this.dims.get(key);
    if (prev?.[3] === color) return;
    this.dims.set(key, prev ? [prev[0], prev[1], prev[2], color] : [0, 0, 0, color]);
    this._saveDimsSoon();
  }

  /** Thumb cached before colours existed: work its colour out once, in the background. */
  _colorFromCache(sk, data) {
    if (this.dims.get(sk)?.[3] != null || this._coloring?.has(sk)) return;
    (this._coloring ??= new Set()).add(sk);
    this.fast.run({ op: 'color', data }).then((c) => this._rememberColor(sk, c), () => {})
      .finally(() => this._coloring.delete(sk));
  }

  _saveDimsSoon() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => fs.writeFile(this.dimsFile, JSON.stringify(Object.fromEntries(this.dims))).catch(() => {}), 2000);
  }

  async _slot() {
    if (this.active < this.concurrency) { this.active++; return; }
    await new Promise((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  _release() {
    this.active--;
    this.waiting.pop()?.(); // LIFO: the newest request is what's on screen now
  }

  /** { data, type } for `file`, at most `size` px on its long side. */
  async get(file, size) {
    await this.ready;
    const st = await fs.stat(file);
    const sk = statKey(file, st);
    if (this.none.has(sk)) throw new Error('No thumbnail'); // other files: tried once, Explorer icon instead
    const key = crypto.createHash('sha1').update(`${CACHE_VERSION}|${FORMAT_VERSION[extOf(file)] || ''}|${sk}|${size}`).digest('hex');
    if (this.inflight.has(key)) return this.inflight.get(key);

    const job = (async () => {
      for (const [ext, type] of [['jpg', 'image/jpeg'], ['png', 'image/png']]) {
        try {
          const data = await fs.readFile(path.join(this.cacheDir, `${key}.${ext}`));
          if (!data.length) continue; // empty = an interrupted write from an older version: regenerate
          this.index.touch(key, sk, ext, data.length);
          this._colorFromCache(sk, data);
          this.onEvent?.({ file, cached: true });
          return { data, type };
        } catch { /* miss */ }
      }
      if (size < MASTER) return this._fromMaster(file, size, key, sk);
      await this._slot();
      const t0 = Date.now();
      try {
        let out = null;
        try { out = await this.pool.run({ op: 'render', file, size }); } catch (e) {
          if (process.env.EASEL_DEBUG) console.warn(`[thumb] ${file}: ${e.message}`);
        }
        if (out) {
          out.data = Buffer.from(out.data);
          this._rememberDims(sk, out.width, out.height, !PREVIEW_ONLY.has(extOf(file)));
          this._rememberColor(sk, out.color);
        } else {
          out = await shellThumb(file, size).catch((e) => { this.none.add(sk); throw e; }); // e.g. videos: Windows' frame
        }
        const ms = Date.now() - t0;
        if (process.env.EASEL_DEBUG) console.log(`[thumb] ${ms}ms ${path.basename(file)}`);
        this.onEvent?.({ file, ms, size, gen: { active: this.active, waiting: this.waiting.length, max: this.concurrency } });
        this._write(key, sk, out);
        return out;
      } finally {
        this._release();
      }
    })();

    this.inflight.set(key, job);
    try { return await job; } finally { this.inflight.delete(key); }
  }

  async _fromMaster(file, size, key, sk) {
    const master = await this.get(file, MASTER);
    const t0 = Date.now();
    const out = await this.fast.run({ op: 'scale', data: master.data, size });
    out.data = Buffer.from(out.data);
    this._rememberColor(sk, out.color);
    if (process.env.EASEL_DEBUG) console.log(`[thumb] ${Date.now() - t0}ms ${path.basename(file)} @${size} (from master)`);
    this._write(key, sk, out);
    return out;
  }

  _write(key, sk, out) {
    // Temp file + rename: quitting mid-write can't leave a truncated thumb that breaks the tile for good.
    const ext = out.type === 'image/png' ? 'png' : 'jpg';
    const file = path.join(this.cacheDir, `${key}.${ext}`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFile(tmp, out.data).then(() => fs.rename(tmp, file))
      .then(() => this.index.add(key, sk, ext, out.data.length), () => fs.rm(tmp, { force: true }).catch(() => {}));
  }

  /** Header-only dimension reads: [{ path, width, height, exact } | { path }]. */
  async probe(paths) {
    await this.ready;
    return Promise.all(paths.map(async (p) => {
      try {
        const st = await fs.stat(p);
        const sk = statKey(p, st);
        const known = this.dims.get(sk);
        if (known?.[0]) return { path: p, width: known[0], height: known[1], exact: !!known[2] };
        const d = await this.fast.run({ op: 'probe', file: p });
        if (!d) return { path: p };
        this._rememberDims(sk, d.width, d.height, d.exact);
        return { path: p, ...d };
      } catch {
        return { path: p };
      }
    }));
  }

  /** Background cleanup: thumbs + dims of deleted/changed files, then the size cap.
   *  Files on drives that aren't reachable right now are left alone. */
  async prune(maxBytes) {
    await this.ready;
    const roots = new Map();
    const seen = new Map();
    const current = async (p) => {
      if (seen.has(p)) return seen.get(p);
      const root = path.parse(p).root;
      if (!roots.has(root)) roots.set(root, await fs.access(root).then(() => true, () => false));
      let v;
      if (roots.get(root)) {
        try { v = statKey(p, await fs.stat(p)); } catch (e) { v = e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : undefined; }
      }
      seen.set(p, v);
      return v;
    };
    const res = await this.index.prune(current, maxBytes || undefined);
    let dims = 0;
    for (const sk of [...this.dims.keys()]) {
      const now = await current(pathOf(sk));
      if (now !== undefined && now !== sk) { this.dims.delete(sk); dims++; }
    }
    if (dims) this._saveDimsSoon();
    return { ...res, dims };
  }

  /** Settings › Performance: what the cache holds on disk right now. */
  async stats() {
    await this.ready;
    const names = (await fs.readdir(this.cacheDir).catch(() => [])).filter((n) => /\.(jpg|png)$/.test(n));
    const sizes = await mapLimit(names, 16, (n) => fs.stat(path.join(this.cacheDir, n)).then((s) => s.size, () => 0));
    return { files: names.length, bytes: sizes.reduce((a, b) => a + b, 0), dir: this.cacheDir, workers: this.concurrency };
  }

  async clear() {
    await fs.rm(this.cacheDir, { recursive: true, force: true });
    this.dims.clear();
    this.ready = fs.mkdir(this.cacheDir, { recursive: true }).then(() => this.index.clear());
  }
}

const AUTO_WORKERS = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4)));

module.exports = { AUTO_WORKERS, ThumbService, isVisual, isBoard, extOf, ART_EXTS };
