'use strict';
// Watches the one open folder (Windows ReadDirectoryChangesW via fs.watch; recursive in the
// "all subfolders" view, where names arrive relative, e.g. "sub\\a.png") and
// reports per-file changes, so the library never rescans a folder to find what changed.
// Saves fire bursts of events (PSD/CLIP write in chunks), so each name settles for SETTLE ms
// before it's stat'd once.

const fs = require('fs');
const { entryFor } = require('./files');

const SETTLE = 400;

class FolderWatch {
  /** `send({ dir, changes:[{ name, entry|null }] } | { dir, relist:true })` */
  constructor(send, dimsOf) { Object.assign(this, { send, dimsOf, dir: null, w: null, pending: new Set(), t: 0 }); }

  watch(dir, deep = false) {
    if (dir === this.dir && deep === this.deep && this.w) return;
    this.stop();
    this.dir = dir;
    this.deep = deep;
    try {
      this.w = fs.watch(dir, { persistent: false, recursive: deep }, (_ev, name) => {
        if (!name) return this._relist(); // overflow / unknown: renderer re-lists once
        this.pending.add(name);
        clearTimeout(this.t);
        this.t = setTimeout(() => this._flush(), SETTLE);
      });
      this.w.on('error', () => this._relist());
    } catch { this.w = null; }
  }

  stop() {
    this.w?.close();
    clearTimeout(this.t);
    Object.assign(this, { w: null, dir: null, deep: false, pending: new Set() });
  }

  async _flush() {
    const dir = this.dir;
    const names = [...this.pending];
    this.pending.clear();
    const changes = await Promise.all(names.map(async (name) => ({ name, entry: await entryFor(dir, name, this.dimsOf) })));
    if (dir === this.dir) this.send({ dir, changes });
  }

  _relist() {
    const dir = this.dir;
    this.stop();
    if (dir) this.send({ dir, relist: true });
  }
}

module.exports = { FolderWatch };
