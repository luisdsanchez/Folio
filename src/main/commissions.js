'use strict';
// Commission deliverables: save snapshots (WIP history) of each card's linked artwork,
// watermarked client previews, and the progress collage. Image work runs on the thumb workers.
//
// Snapshots: %APPDATA%\easel\snapshots\<cardId>\<mtime>.<jpg|png>, each a copy of the 800px
// master the thumbnail cache renders anyway (no extra source read). Saves closer than GAP to
// the previous kept snapshot replace the newest one, so a session of Ctrl+S keeps one frame
// per ~10 minutes plus the latest state.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { resolveLink } = require('./files');
const { freeName } = require('./ops');

const MASTER = 800;
const GAP = 10 * 60 * 1000;
const SETTLE = 2500; // art apps write in several steps (temp file, rename)
const EXPORTS = 'Exports';
const WIP_PX = 1600;

const safe = (s) => (s || 'Untitled').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim().slice(0, 120) || 'Untitled';
const ymd = () => new Date().toISOString().slice(0, 10);

class Commissions {
  constructor(thumbs, userData, send) {
    Object.assign(this, { thumbs, send, dir: path.join(userData, 'snapshots'), tracked: new Map() });
  }

  _cardDir(id) { return path.join(this.dir, id.replace(/[^\w-]/g, '')); }

  /** Where exports go: an Exports folder beside the file, or inside the linked folder. */
  async _exportDir(link) {
    const st = await fsp.stat(link);
    const d = path.join(st.isDirectory() ? link : path.dirname(link), EXPORTS);
    await fsp.mkdir(d, { recursive: true });
    return d;
  }

  /** The artwork a link currently points at (folder → newest visual), or null. */
  async _art(link) {
    const r = await resolveLink(link);
    return r.exists && r.preview ? r.preview : null;
  }

  // ---------------------------------------------------------------- tracking
  /** Watch these cards' links ([{ id, link }]); untracked cards stop being watched. */
  track(cards) {
    const want = new Map(cards.filter((c) => c.id && c.link).map((c) => [c.id, c.link]));
    for (const [id, t] of this.tracked) {
      if (want.get(id) !== t.link) { t.watcher?.close(); clearTimeout(t.timer); this.tracked.delete(id); }
    }
    for (const [id, link] of want) {
      if (this.tracked.has(id)) continue;
      const t = { link, watcher: null, timer: null };
      this.tracked.set(id, t);
      this._watch(id, t);
      this.snap(id, link).catch(() => {}); // saves made while Folio was closed
    }
  }

  _watch(id, t) {
    let isDir;
    try { isDir = fs.statSync(t.link).isDirectory(); } catch { return; }
    const dir = isDir ? t.link : path.dirname(t.link);
    const name = path.basename(t.link).toLowerCase();
    try {
      t.watcher = fs.watch(dir, { persistent: false, recursive: isDir }, (_ev, file) => {
        if (!file) return;
        const f = String(file).toLowerCase();
        if (isDir ? f.split(/[\\/]/)[0] === EXPORTS.toLowerCase() || f.endsWith('.pur') : f !== name) return;
        clearTimeout(t.timer);
        t.timer = setTimeout(() => this._changed(id, t.link), SETTLE);
      });
      t.watcher.on('error', () => {});
    } catch { /* drive gone */ }
  }

  async _changed(id, link) {
    await this.snap(id, link).catch(() => {});
    this.send('cards:changed', { id });
  }

  // ---------------------------------------------------------------- snapshots
  async snapshots(id) {
    const d = this._cardDir(id);
    let names = [];
    try { names = await fsp.readdir(d); } catch { return []; }
    return names.map((n) => ({ path: path.join(d, n), t: Number(n.split('.')[0]) }))
      .filter((s) => s.t > 0).sort((a, b) => a.t - b.t);
  }

  /** Keep a snapshot of the card's current artwork if it changed since the last one. */
  async snap(id, link) {
    const art = await this._art(link);
    if (!art) return null;
    const t = Math.round(art.mtime);
    const list = await this.snapshots(id);
    const last = list[list.length - 1];
    if (last && last.t >= t) return null;
    const out = await this.thumbs.get(art.path, MASTER);
    const d = this._cardDir(id);
    await fsp.mkdir(d, { recursive: true });
    const file = path.join(d, `${t}.${out.type === 'image/png' ? 'png' : 'jpg'}`);
    await fsp.writeFile(`${file}.tmp`, out.data);
    await fsp.rename(`${file}.tmp`, file);
    const prev = list[list.length - 2];
    if (last && prev && last.t - prev.t < GAP) await fsp.rm(last.path, { force: true }); // floating newest
    return file;
  }

  async forget(id) {
    const t = this.tracked.get(id);
    if (t) { t.watcher?.close(); clearTimeout(t.timer); this.tracked.delete(id); }
    await fsp.rm(this._cardDir(id), { recursive: true, force: true });
  }

  // ---------------------------------------------------------------- deliverables
  /** Watermarked client preview → { out } */
  async exportWip({ link, title, logo }) {
    const art = await this._art(link);
    if (!art) throw new Error('No artwork linked to export');
    const out = await freeName(await this._exportDir(link), `${safe(title)} WIP ${ymd()}.jpg`);
    return this.thumbs.pool.run({ op: 'export', job: { file: art.path, size: WIP_PX, out, logo: await this._logo(logo) } });
  }

  /** Progress collage from the card's snapshots (4 evenly spaced, newest last) → { out } */
  async collage({ id, link, title, logo }) {
    await this.snap(id, link).catch(() => {});
    const list = await this.snapshots(id);
    if (list.length < 2) throw new Error('Not enough save history yet for a progress collage');
    const n = Math.min(4, list.length);
    const picks = [...new Set(Array.from({ length: n }, (_, k) => Math.round((k * (list.length - 1)) / (n - 1))))];
    const out = path.join(await this._exportDir(link), `${safe(title)} progress.jpg`);
    return this.thumbs.pool.run({ op: 'collage', job: { frames: picks.map((i) => list[i].path), out, logo: await this._logo(logo) } });
  }

  /** The watermark logo if it's set and still exists, else null (export without one). */
  async _logo(logo) {
    if (!logo?.path) return null;
    try { await fsp.access(logo.path); } catch { return null; }
    return { path: logo.path, scale: Number(logo.scale) || 0.2, opacity: Number(logo.opacity) || 0.6 };
  }
}

module.exports = { Commissions };
