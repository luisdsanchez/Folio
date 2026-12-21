'use strict';
// Clip Studio Paint (.clip): a "CSFCHUNK" container whose CHNKSQLi chunk is a whole
// SQLite database. CanvasPreview.ImageData = PNG preview; Canvas = document size.

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { readAt } = require('./io');

async function findSqliteChunk(fh, fileSize) {
  const head = await readAt(fh, 0, 24);
  if (head.toString('latin1', 0, 8) !== 'CSFCHUNK') throw new Error('Not a Clip Studio file');
  let pos = Number(head.readBigUInt64BE(16)) || 24;
  while (pos + 16 <= fileSize) {
    const ch = await readAt(fh, pos, 16);
    const type = ch.toString('latin1', 0, 8);
    if (!type.startsWith('CHNK') || type === 'CHNKFoot') break;
    const len = Number(ch.readBigUInt64BE(8));
    if (type === 'CHNKSQLi') return { pos: pos + 16, len };
    pos += 16 + len;
  }
  throw new Error('No SQLite chunk in .clip');
}

// The SQLite chunk sits right before the 16-byte CHNKFoot. One sequential read of the tail
// finds it without walking every layer chunk (100+ seeks across a big file on a hard disk).
const TAIL = 8 * 1024 * 1024;
async function sqliteFromTail(fh, fileSize) {
  const n = Math.min(fileSize, TAIL);
  const tail = await readAt(fh, fileSize - n, n);
  const at = tail.lastIndexOf('CHNKSQLi', n - 16, 'latin1');
  if (at < 0 || at + 16 > n) return null;
  const len = Number(tail.readBigUInt64BE(at + 8));
  if (at + 16 + len !== n - 16 || tail.toString('latin1', n - 16, n - 8) !== 'CHNKFoot') return null;
  return tail.subarray(at + 16, at + 16 + len);
}

/** Run `fn(db)` against the embedded database (copied to a temp file, then removed). */
async function withDb(file, fn) {
  const fh = await fs.open(file, 'r');
  const tmp = path.join(os.tmpdir(), `easel-clip-${crypto.randomUUID()}.sqlite`);
  try {
    const { size } = await fh.stat();
    let data = await sqliteFromTail(fh, size);
    if (!data) { const chunk = await findSqliteChunk(fh, size); data = await readAt(fh, chunk.pos, chunk.len); }
    await fs.writeFile(tmp, data);
  } finally {
    await fh.close();
  }
  try {
    const db = new DatabaseSync(tmp, { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  } finally {
    fs.unlink(tmp).catch(() => {});
  }
}

function canvasDims(db) {
  try {
    const c = db.prepare('SELECT CanvasWidth, CanvasHeight FROM Canvas LIMIT 1').get();
    if (c) return { width: Math.round(c.CanvasWidth), height: Math.round(c.CanvasHeight) };
  } catch { /* older files */ }
  return {};
}

const extract = (file) => withDb(file, (db) => {
  const row = db.prepare('SELECT ImageData FROM CanvasPreview LIMIT 1').get();
  if (!row?.ImageData) throw new Error('No canvas preview in .clip');
  return { encoded: Buffer.from(row.ImageData), ...canvasDims(db) };
});

const dims = (file) => withDb(file, canvasDims);

module.exports = { extract, dims };
