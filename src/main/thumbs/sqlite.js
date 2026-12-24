'use strict';
// Minimal read-only SQLite table reader straight from a file handle: only the pages a query
// touches are read (no temp copy of the database). Used for PureRef 2 boards, which are SQLite
// databases behind a PureRef header. `base` = file offset of the database; `moved` = how many of
// its first bytes were moved elsewhere (PureRef puts them at `movedAt`, its header sits there).

const { readAt } = require('./io');

function varint(b, p) {
  let v = 0;
  for (let i = 0; i < 9; i++) {
    const c = b[p + i];
    if (i === 8) return [v * 256 + c, p + 9];
    v = v * 128 + (c & 0x7f);
    if (c < 0x80) return [v, p + i + 1];
  }
}

/** Values of one record (payload buffer). */
function record(b) {
  let [hl, p] = varint(b, 0);
  const types = [];
  while (p < hl) { const [t, q] = varint(b, p); types.push(t); p = q; }
  let o = hl;
  return types.map((t) => {
    if (t === 0 || t === 8 || t === 9) return t === 9 ? 1 : t === 8 ? 0 : null;
    if (t <= 6) {
      const n = [0, 1, 2, 3, 4, 6, 8][t];
      let v = 0;
      for (let i = 0; i < n; i++) v = v * 256 + b[o + i];
      if (b[o] & 0x80) v -= 2 ** (8 * n);
      o += n;
      return v;
    }
    if (t === 7) { o += 8; return b.readDoubleBE(o - 8); }
    const n = (t - (t % 2 ? 13 : 12)) / 2, v = b.subarray(o, o + n);
    o += n;
    return t % 2 ? v.toString('utf8') : v;
  });
}

/** Opens the database at `base` in `fh` → { rows(table, limit) } or null if it isn't one. */
async function open(fh, { base = 0, moved = 0, movedAt = 0 } = {}) {
  const head = await readAt(fh, moved ? movedAt : base, 100);
  if (head.length < 100 || head.toString('latin1', 0, 16) !== 'SQLite format 3\0') return null;
  let P = head.readUInt16BE(16);
  if (P === 1) P = 65536;
  const U = P - head[20];

  /** `len` bytes at database offset `off` (the moved prefix comes from its new place). */
  async function read(off, len) {
    if (off >= moved) return readAt(fh, base + off, len);
    const a = Math.min(len, moved - off);
    const first = await readAt(fh, movedAt + off, a);
    return a === len ? first : Buffer.concat([first, await readAt(fh, base + moved, len - a)]);
  }
  const page = (k) => read((k - 1) * P, P);

  /** Whole payload of a cell: local part + overflow chain (consecutive pages in one read). */
  async function payload(pg, p) {
    let size, q;
    [size, q] = varint(pg, p);
    [, q] = varint(pg, q); // rowid
    const X = U - 35;
    if (size <= X) return pg.subarray(q, q + size);
    const M = Math.floor(((U - 12) * 32) / 255) - 23, K = M + ((size - M) % (U - 4));
    const local = K <= X ? K : M;
    const parts = [pg.subarray(q, q + local)];
    let rem = size - local, next = pg.readUInt32BE(q + local);
    while (rem > 0 && next) {
      const n = Math.ceil(rem / (U - 4)), run = await read((next - 1) * P, n * P), at = next;
      for (let i = 0; i < n && rem > 0; i++) {
        const o = i * P, take = Math.min(rem, U - 4);
        if (o + 4 + take > run.length) return null; // truncated file
        parts.push(run.subarray(o + 4, o + 4 + take));
        rem -= take;
        next = run.readUInt32BE(o);
        if (next !== at + i + 1) break; // chain jumps: read on from there
      }
    }
    return rem === 0 ? Buffer.concat(parts) : null;
  }

  /** Records of the table b-tree at `root`, in rowid order, until `want` returns false. */
  async function walk(root, want) {
    const stack = [root];
    while (stack.length) {
      const k = stack.pop(), pg = await page(k), h = k === 1 ? 100 : 0, type = pg[h];
      const n = pg.readUInt16BE(h + 3), cells = h + (type === 5 ? 12 : 8);
      if (type === 5) { // interior: children left → right (stack: push reversed)
        const kids = [];
        for (let i = 0; i < n; i++) kids.push(pg.readUInt32BE(pg.readUInt16BE(cells + 2 * i)));
        kids.push(pg.readUInt32BE(h + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (type === 13) {
        for (let i = 0; i < n; i++) {
          const b = await payload(pg, pg.readUInt16BE(cells + 2 * i));
          if (b && (await want(record(b))) === false) return;
        }
      } else return;
    }
  }

  let tables;
  return {
    /** Column names + up to `limit` rows (arrays) of `table`. */
    async rows(table, limit = Infinity, keep = () => true) {
      if (!tables) {
        tables = {};
        await walk(1, ([type, name, , root, sql]) => { if (type === 'table') tables[name] = { root, sql }; });
      }
      const t = tables[table];
      if (!t) return null;
      const cols = t.sql.slice(t.sql.indexOf('(') + 1).split(',').map((c) => c.trim().split(/\s+/)[0]);
      const out = [];
      await walk(t.root, async (r) => {
        if (await keep(r, cols)) out.push(r);
        return out.length < limit;
      });
      return { cols, rows: out };
    },
  };
}

module.exports = { open };
