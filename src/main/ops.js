'use strict';
// Bulk file operations for multi-select. Never overwrites: name clashes get " (2)", " (3)"….
// The folder watcher picks up the results, so callers don't need to refresh.

const fs = require('fs/promises');
const path = require('path');
const { shell } = require('electron');

async function freeName(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n++) {
    const p = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    try { await fs.access(p); } catch { return p; }
  }
}

/** Copy or move `paths` into `dest`. → { done, failed: [name], pairs: [[src, to]] } (pairs carry tags) */
async function transfer(paths, dest, move) {
  let done = 0;
  const failed = [];
  const pairs = [];
  for (const src of paths) {
    try {
      if (path.dirname(src).toLowerCase() === dest.toLowerCase() && move) { done++; continue; } // already there
      const to = await freeName(dest, path.basename(src));
      if (move) {
        try { await fs.rename(src, to); } catch (e) {
          if (e.code !== 'EXDEV') throw e; // other drive: copy, then remove
          await fs.cp(src, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
          await fs.rm(src, { recursive: true });
        }
      } else {
        await fs.cp(src, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      }
      pairs.push([src, to]);
      done++;
    } catch {
      failed.push(path.basename(src));
    }
  }
  return { done, failed, pairs };
}

/** Send to the Recycle Bin. → { done, failed: [name] } */
async function trash(paths) {
  let done = 0;
  const failed = [];
  for (const p of paths) {
    try { await shell.trashItem(p); done++; } catch { failed.push(path.basename(p)); }
  }
  return { done, failed };
}

/** Rename in place; never overwrites (a case-only change is allowed). → new path */
async function rename(src, name) {
  if (!name || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name)) throw new Error('invalid');
  const to = path.join(path.dirname(src), name);
  if (to.toLowerCase() !== src.toLowerCase()) {
    try { await fs.access(to); throw new Error('exists'); } catch (e) { if (e.message === 'exists') throw e; }
  }
  await fs.rename(src, to);
  return to;
}

/** Batch rename: [[src, newName]…] in place. Checks every name first (invalid, taken by a file
 *  outside the batch, or twice in it → nothing happens), then src → temp → final so names can
 *  swap (01 ↔ 02). A file that can't move (open elsewhere) keeps its old name.
 *  → { pairs: [[src, to]], failed: [name] } | { error, names } */
async function renameMany(list) {
  const BAD = (n) => !n || /[<>:"/\\|?*\x00-\x1f]/.test(n) || /[. ]$/.test(n);
  const bad = list.filter(([, n]) => BAD(n)).map(([, n]) => n);
  if (bad.length) return { error: 'invalid', names: bad };
  const jobs = list.map(([src, n]) => ({ src, to: path.join(path.dirname(src), n) })).filter((j) => j.to !== j.src);
  const srcs = new Set(jobs.map((j) => j.src.toLowerCase()));
  const seen = new Set(), taken = [];
  for (const j of jobs) {
    const k = j.to.toLowerCase();
    if (seen.has(k)) { taken.push(path.basename(j.to)); continue; }
    seen.add(k);
    if (!srcs.has(k) && (await fs.access(j.to).then(() => true, () => false))) taken.push(path.basename(j.to));
  }
  if (taken.length) return { error: 'exists', names: taken };
  const failed = [], pairs = [];
  const tag = `.folio-rn-${process.pid}-${Date.now()}`;
  for (const [i, j] of jobs.entries()) {
    j.tmp = path.join(path.dirname(j.src), `${tag}-${i}`);
    try { await fs.rename(j.src, j.tmp); } catch { j.tmp = null; failed.push(path.basename(j.src)); }
  }
  for (const j of jobs) {
    if (!j.tmp) continue;
    try { await fs.rename(j.tmp, j.to); pairs.push([j.src, j.to]); } catch {
      failed.push(path.basename(j.src));
      await fs.rename(j.tmp, j.src).catch(() => {});
    }
  }
  return { pairs, failed };
}

/** Ctrl+G: move `paths` into a new "New folder" (" (2)"… if taken) inside `dir`. → { folder, ...transfer } */
async function group(paths, dir) {
  const folder = await freeName(dir, 'New folder');
  await fs.mkdir(folder);
  return { folder, ...(await transfer(paths, folder, true)) };
}

module.exports = { transfer, trash, freeName, rename, renameMany, group };
