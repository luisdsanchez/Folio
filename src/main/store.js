'use strict';
// Tiny JSON store in the user's app-data folder. Writes are atomic (temp file +
// rename) and serialized so a crash mid-save can't corrupt the board.

const fs = require('fs/promises');
const path = require('path');

const DEFAULTS = () => ({
  version: 1,
  settings: {
    lastFolder: null,
    favorites: [],
    sort: { key: 'name', dir: 'asc' },
    tileSize: 180,
    showAllFiles: false,
    inspector: false,
    deep: false, // files of all subfolders too (subbar toggle next to the layout switch)
    tagMatch: 'any', // several tags picked: 'any' | 'all'
  },
  // Tags: list = [{ name, color }] in panel order; files = { lowercased path: { p: path, t: [names] } }.
  tags: { list: [], files: {} },
  board: {
    columns: [
      { id: 'col-inbox', name: 'Requests' },
      { id: 'col-sketch', name: 'Sketch' },
      { id: 'col-wip', name: 'In progress' },
      { id: 'col-review', name: 'Client review' },
      { id: 'col-done', name: 'Done' },
    ],
    cards: [],
  },
});

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'easel-data.json');
    this.chain = Promise.resolve();
  }

  async load() {
    const base = DEFAULTS();
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return {
        ...base,
        ...data,
        settings: { ...base.settings, ...(data.settings || {}) },
        board: { ...base.board, ...(data.board || {}) },
        tags: { ...base.tags, ...(data.tags || {}) },
      };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Keep the unreadable file around instead of silently overwriting it.
        await fs.copyFile(this.file, `${this.file}.broken-${Date.now()}`).catch(() => {});
      }
      return base;
    }
  }

  save(data) {
    this.chain = this.chain.then(async () => {
      const tmp = `${this.file}.tmp`;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      await fs.rename(tmp, this.file);
    });
    return this.chain;
  }
}

module.exports = { Store };
