'use strict';
// Folder listing, drives, folder previews, commission link resolution.

const fs = require('fs/promises');
const path = require('path');
const { mapLimit } = require('./thumbs/io');
const { isVisual, isBoard, extOf, ART_EXTS } = require('./thumbs');

const JUNK = new Set(['desktop.ini', 'thumbs.db', '$recycle.bin', 'system volume information']);
// Dot-files (".git", ".DS_Store") are hidden unless Settings › Library › Show hidden files is on.
let showDot = false;
const setShowHidden = (on) => { showDot = !!on; };
// Main types (shown without "Other files"): images + art files + PureRef boards (they sit beside
// the art), minus the image types the user files under "other" (tiff).
const LISTED = new Set(['pur']);
const UNLISTED = new Set(['tif', 'tiff']);
const isListed = (name) => { const x = extOf(name); return !UNLISTED.has(x) && (isVisual(name) || LISTED.has(x)); };
const hidden = (name) => (!showDot && name.startsWith('.')) || JUNK.has(name.toLowerCase());

/** One listing entry, or null if hidden / locked / gone. `dimsOf(file, stat)` → cached
 *  [w, h, exact] so the masonry layout is final before thumbs load. */
async function entryFor(dir, name, dimsOf) {
  if (hidden(path.basename(name))) return null; // name may be relative ("sub\\a.png") from a recursive watch
  const full = path.join(dir, name);
  try {
    const st = await fs.stat(full);
    const isDir = st.isDirectory();
    const visual = !isDir && isVisual(name);
    const dm = visual ? dimsOf?.(full, st) : null;
    return {
      name: path.basename(name), path: full, isDir, visual, listed: !isDir && isListed(name),
      size: isDir ? 0 : st.size, mtime: st.mtimeMs, ctime: st.birthtimeMs, ext: isDir ? '' : extOf(name),
      aspect: dm?.[0] ? dm[1] / dm[0] : undefined,
      dims: dm?.[2] ? [dm[0], dm[1]] : undefined,
      color: dm?.[3] >= 0 ? `#${dm[3].toString(16).padStart(6, '0')}` : undefined, // placeholder until the thumb loads
    };
  } catch {
    return null; // locked / vanished
  }
}

async function listDir(dir, dimsOf) {
  const names = (await fs.readdir(dir)).filter((n) => !hidden(n));
  const entries = await mapLimit(names, 48, (n) => entryFor(dir, n, dimsOf));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, entries: entries.filter(Boolean) };
}

/** Every file in the subfolders of `dir` (not `dir` itself: the renderer has that listing),
 *  for the "all subfolders" view. Each folder is one readdir + its stats; capped at `cap`. */
async function listDeep(dir, dimsOf, withTop = false, cap = 50000) { // withTop: dir's own files too
  const files = [];
  let truncated = false;
  async function walk(d, top) {
    let dirents;
    try { dirents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    const subs = [];
    const names = [];
    for (const de of dirents) {
      if (hidden(de.name)) continue;
      if (de.isDirectory()) subs.push(path.join(d, de.name));
      else if (!top) names.push(de.name);
    }
    if (files.length + names.length > cap) { truncated = true; names.length = Math.max(0, cap - files.length); }
    for (const e of await mapLimit(names, 48, (n) => entryFor(d, n, dimsOf))) if (e && !e.isDir) files.push(e);
    for (const s of subs) if (files.length < cap) await walk(s, false);
  }
  await walk(dir, !withTop);
  return { path: dir, entries: files, truncated };
}

/** File types in `dir` and every folder below it → { ext: [count, listed] }. Names only (one
 *  readdir per folder, no stats), so it's cheap enough to run on every folder open. jpeg→jpg,
 *  tif→tiff. Capped at `cap` files. */
const TYPE_ALIAS = { jpeg: 'jpg', tif: 'tiff' };
async function typesBelow(dir, cap = 200000) {
  const out = {};
  let n = 0;
  async function walk(d) {
    let dirents;
    try { dirents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    const subs = [];
    for (const de of dirents) {
      if (hidden(de.name)) continue;
      if (de.isDirectory()) { subs.push(path.join(d, de.name)); continue; }
      let x = extOf(de.name);
      if (!x) continue;
      x = TYPE_ALIAS[x] || x;
      (out[x] ??= [0, isListed(de.name)])[0]++;
      if (++n >= cap) return;
    }
    for (const s of subs) if (n < cap) await walk(s);
  }
  await walk(dir);
  return out;
}

/** Entries for known paths (tagged files under a folder): no walk needed. */
async function entriesFor(paths, dimsOf) {
  return (await mapLimit(paths, 32, (p) => entryFor(path.dirname(p), path.basename(p), dimsOf))).filter(Boolean);
}

/** Subfolder names of `dir` for the sidebar tree: one readdir, no stats. */
async function subdirs(dir) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && !hidden(d.name))
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }));
  } catch {
    return [];
  }
}

async function listDrives() {
  const found = await Promise.all('CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) =>
    fs.access(`${l}:\\`).then(() => `${l}:\\`, () => null)));
  return found.filter(Boolean);
}

/** Visual files directly in `d` with mtimes (no recursion). `cap` limits stat calls (slow disks).
 *  Boards (.pur) are left out: folder mosaics and commission art are pictures, not boards. */
async function visualsIn(d, cap = Infinity) {
  let dirents;
  try { dirents = await fs.readdir(d, { withFileTypes: true }); } catch { return { files: [], dirs: [], total: 0 }; }
  const dirs = [];
  const candidates = [];
  let total = 0;
  for (const de of dirents) {
    if (hidden(de.name)) continue;
    total++;
    const full = path.join(d, de.name);
    if (de.isDirectory()) dirs.push(full);
    else if (isVisual(de.name) && !isBoard(de.name) && candidates.length < cap) candidates.push(full);
  }
  const files = (await mapLimit(candidates, 8, async (full) => {
    try { const st = await fs.stat(full); return { path: full, mtime: st.mtimeMs, size: st.size }; } catch { return null; }
  })).filter(Boolean);
  return { files, dirs, total };
}

/** Up to `count` newest images in a folder. Cheap on purpose: one readdir, ≤60 stats,
 *  and only peeks into 3 subfolders when the folder has no images of its own. */
async function folderPreview(dir, count = 12) { // renderer shows 4, after Safe mode skips hidden ones
  const top = await visualsIn(dir, 60);
  let files = top.files;
  if (!files.length) for (const sub of top.dirs.slice(0, 3)) files = files.concat((await visualsIn(sub, 20)).files);
  return { count: top.total, files: files.sort((a, b) => b.mtime - a.mtime).slice(0, count) };
}

/** Newest visual file under `dir`, a few levels down (commission folders). */
async function newestVisual(dir, depth = 3) {
  let best = null;
  async function walk(d, level) {
    const { files, dirs } = await visualsIn(d);
    for (const f of files) if (!best || f.mtime > best.mtime) best = f;
    // Exports (client previews, collages: commissions.js) are output, not the artwork.
    if (level < depth) for (const s of dirs) if (path.basename(s).toLowerCase() !== 'exports') await walk(s, level + 1);
  }
  await walk(dir, 0);
  return best;
}

/** The working file to open for a commission ("Open in app"): the newest art-app file
 *  (.clip .psd .kra .moko …), never an exported image. Folder link: anywhere a few levels
 *  down (Exports skipped). File link: itself if it's an art file; for an image, the art file
 *  with the same name beside it, else the newest art file in its folder. → { path, mtime, size } | null */
async function findSource(p, isDir) {
  if (!isDir && ART_EXTS.has(extOf(p))) return { path: p };
  const norm = (n) => n.replace(/\.[^.]+$/, '').toLowerCase().replace(/[ _\-.]+/g, '_');
  const want = isDir ? null : norm(path.basename(p));
  let best = null, same = null;
  async function walk(d, level) {
    let ents;
    try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    const arts = ents.filter((de) => de.isFile() && !hidden(de.name) && ART_EXTS.has(extOf(de.name)));
    for (const de of arts) {
      const full = path.join(d, de.name);
      let st;
      try { st = await fs.stat(full); } catch { continue; }
      const f = { path: full, mtime: st.mtimeMs, size: st.size };
      if (!best || f.mtime > best.mtime) best = f;
      if (want && norm(de.name) === want && (!same || f.mtime > same.mtime)) same = f;
    }
    if (isDir && level < 3) {
      for (const de of ents) if (de.isDirectory() && !hidden(de.name) && de.name.toLowerCase() !== 'exports') await walk(path.join(d, de.name), level + 1);
    }
  }
  await walk(isDir ? p : path.dirname(p), 0);
  return same || best;
}

/** PureRef board for a commission: in a linked folder the newest .pur at its top level; beside a
 *  linked file the one with the same name, or the only .pur in that folder. */
async function findPur(p, isDir) {
  const dir = isDir ? p : path.dirname(p);
  let names;
  try { names = (await fs.readdir(dir)).filter((n) => extOf(n) === 'pur'); } catch { return null; }
  if (!isDir) {
    const same = names.find((n) => n.slice(0, -4).toLowerCase() === path.basename(p, path.extname(p)).toLowerCase());
    names = same ? [same] : names.length === 1 ? names : [];
  }
  let best = null;
  for (const n of names) {
    try { const st = await fs.stat(path.join(dir, n)); if (!best || st.mtimeMs > best.mtime) best = { path: path.join(dir, n), mtime: st.mtimeMs }; } catch { /* gone */ }
  }
  return best;
}

async function resolveLink(p) {
  try {
    const st = await fs.stat(p);
    if (st.isDirectory()) { // the card shows the working file (exports/WIPs beside it are output)
      const src = await findSource(p, true);
      return { path: p, exists: true, isDir: true, ctime: st.birthtimeMs, preview: src || await newestVisual(p), source: src?.path || null, pur: await findPur(p, true) };
    }
    return {
      path: p, exists: true, isDir: false, mtime: st.mtimeMs, size: st.size, ctime: st.birthtimeMs,
      preview: isVisual(p) ? { path: p, mtime: st.mtimeMs, size: st.size } : null,
      source: (await findSource(p, false))?.path || null,
      pur: await findPur(p, false),
    };
  } catch {
    return { path: p, exists: false };
  }
}

/** A linked file/folder that vanished: look for it near where it was (renamed in place, moved
 *  into a new subfolder by Ctrl+G, moved to a sibling folder…). `fp` = what was known about it:
 *  { path, isDir, size, mtime, ctime }. Walks the old folder, then up to 2 parents (≤30k entries
 *  each, 6 levels deep). Match: same birth time (kept by renames/moves on one drive) or same
 *  size + modified time; else a unique same-name item. → new path | null */
async function findMoved(fp) {
  const name = path.basename(fp.path).toLowerCase();
  const ext = fp.isDir ? '' : extOf(fp.path);
  const seen = new Set();
  let dir = path.dirname(fp.path);
  for (let up = 0; up < 3; up++) {
    let ok = true;
    try { await fs.access(dir); } catch { ok = false; }
    if (ok) {
      const same = [], cands = [];
      let n = 0;
      const walk = async (d, depth) => {
        if (seen.has(d.toLowerCase()) || n > 30000) return;
        seen.add(d.toLowerCase());
        let ents;
        try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        n += ents.length;
        const subs = [];
        for (const de of ents) {
          if (hidden(de.name)) continue;
          const full = path.join(d, de.name), isDir = de.isDirectory();
          if (isDir) subs.push(full);
          if (isDir !== !!fp.isDir) continue;
          if (de.name.toLowerCase() === name) same.push(full);
          else if (fp.isDir || extOf(de.name) === ext) cands.push(full);
        }
        if (depth < 6) for (const s of subs) await walk(s, depth + 1);
      };
      await walk(dir, 0);
      const stat = (p) => fs.stat(p).then((st) => ({ p, st })).catch(() => null);
      const hit = (x) => x && ((fp.ctime && Math.abs(x.st.birthtimeMs - fp.ctime) < 2)
        || (!fp.isDir && fp.size != null && x.st.size === fp.size && Math.abs(x.st.mtimeMs - fp.mtime) < 2));
      const sameSt = (await mapLimit(same, 8, stat)).filter(Boolean);
      const exact = sameSt.find(hit);
      if (exact) return exact.p;
      if (fp.ctime || fp.size != null) {
        for (const x of await mapLimit(cands.slice(0, 5000), 8, stat)) if (hit(x)) return x.p;
      }
      if (sameSt.length === 1) return sameSt[0].p; // only one thing with that name around
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

module.exports = { setShowHidden, findMoved, listDir, listDeep, typesBelow, entriesFor, entryFor, subdirs, listDrives, folderPreview, resolveLink, findPur };
