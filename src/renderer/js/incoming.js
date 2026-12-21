'use strict';
/* Incoming: paste / drop to save (main side: src/main/incoming.js).
   Ctrl+V in the Library → copied files are copied into the open folder, a copied image is
   saved as "Pasted <date time>.png". Drop files (Explorer) or images (browser) on the grid →
   into the open folder; on a folder card (grid or Shelf) → into that folder. Always copies:
   originals stay where they were. Tiles dragged out of Folio and dropped back on the grid
   are ignored (a folder card still takes them). */

window.Incoming = (() => {
  const { basename, dirname, toast } = U;
  let lib; // { dir(): open folder | null, arrived(paths) }
  let lit = null; // element showing the drop highlight
  // Folio's own drag-out (an OS drag: no dragend here). `own` = its paths, matched at drop;
  // `ownLive` hides the grid highlight until the mouse moves again after the drag.
  let own = new Set();
  let ownLive = 0;
  function outgoing(paths) {
    own = new Set(paths.map((p) => p.toLowerCase()));
    ownLive = performance.now();
  }
  const endOwn = (e) => { if (ownLive && e.timeStamp - ownLive > 500) ownLive = 0; };
  const isOwn = (paths) => paths.length > 0 && paths.every((p) => own.has(p.toLowerCase()));

  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const same = (a, b) => a.replace(/\\$/, '').toLowerCase() === b.replace(/\\$/, '').toLowerCase();
  const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp' };

  /** Where a drop at `el` goes: a folder card's folder, else the open folder (over the grid). */
  function destOf(el) {
    const card = el?.closest?.('.tile.folder[data-path]');
    if (card) return { dir: card.dataset.path, el: card, card: true };
    const wrap = el?.closest?.('#gridWrap');
    const dir = lib.dir();
    return wrap && dir ? { dir, el: wrap, card: false } : null;
  }

  function light(el) {
    if (lit === el) return;
    lit?.classList.remove('drop-in');
    lit = el;
    lit?.classList.add('drop-in');
  }

  /** Everything usable in a DataTransfer, read now (it empties after the event). */
  function grab(dt) {
    const files = [...(dt.files || [])];
    const paths = files.map((f) => window.easel.pathForFile(f) || '');
    let url = '';
    if (!files.length) {
      url = (dt.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#')) || '';
      const html = dt.getData('text/html');
      const src = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.src;
      if (src && (!url || !/\.(png|jpe?g|webp|gif|avif|bmp)(\?|$)/i.test(url))) url = src; // a link around an image: take the image
    }
    return { paths: paths.filter(Boolean), blobs: files.filter((_, i) => !paths[i]), url };
  }

  async function bytesOf(blob) { return new Uint8Array(await blob.arrayBuffer()); }

  function nameFor(blob) {
    if (blob.name && blob.name !== 'image.png') return blob.name;
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `Pasted ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${EXT[blob.type] || 'png'}`;
  }

  /** Save what arrived into `dir`. → number of new files */
  async function save({ paths, blobs, url }, dir) {
    const made = [];
    const failed = [];
    const outside = paths.filter((p) => !same(dirname(p), dir)); // copying a file onto its own folder: nothing to do
    if (outside.length) {
      const r = await window.easel.transfer(outside, dir, false);
      Tags.move(r.pairs, true); // Folio's own files keep their tags in the copy
      made.push(...r.pairs.map((p) => p[1]));
      failed.push(...r.failed);
    }
    for (const b of blobs) {
      try { made.push(await window.easel.saveBytes(dir, nameFor(b), await bytesOf(b))); } catch { failed.push(b.name || 'image'); }
    }
    if (url) {
      try {
        if (url.startsWith('data:')) {
          const blob = await (await fetch(url)).blob();
          made.push(await window.easel.saveBytes(dir, nameFor(blob), await bytesOf(blob)));
        } else made.push(await window.easel.saveUrl(dir, url));
      } catch { failed.push('the image (the site may not allow downloads)'); }
    }
    report(made, failed, dir);
    return made.length;
  }

  function report(made, failed, dir) {
    if (made.length) {
      const where = lib.dir() && same(dir, lib.dir()) ? '' : ` into ${basename(dir)}`;
      toast(`${made.length === 1 ? `Saved ${basename(made[0])}` : `Saved ${plural(made.length, 'file')}`}${where}${failed.length ? ` · couldn't save ${failed.join(', ')}` : ''}`);
      lib.arrived(made);
    } else if (failed.length) toast(`Couldn't save ${failed.join(', ')}`);
  }

  function typing(t) {
    return t?.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"]') || document.querySelector('dialog[open]');
  }

  function init(opts) {
    lib = opts;

    document.addEventListener('paste', async (e) => {
      const dir = lib.dir();
      if (!dir || typing(e.target)) return;
      e.preventDefault();
      const got = grab(e.clipboardData);
      got.url = ''; // pasted text is not a download request
      if (got.paths.length || got.blobs.length) return save(got, dir);
      const r = await window.easel.pasteInto(dir).catch(() => null); // fallback: main reads the clipboard
      if (!r) return toast('Nothing to paste: copy an image or files first');
      report(r.files || [r.saved], r.failed || [], dir);
    });

    document.addEventListener('dragover', (e) => {
      if (!lib.dir()) return;
      const d = destOf(e.target);
      if (!d || (ownLive && !d.card)) { light(null); return; }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      light(d.el);
    });
    document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) light(null); }); // left the window
    document.addEventListener('dragend', () => light(null));
    document.addEventListener('pointermove', endOwn, true);
    document.addEventListener('pointerdown', endOwn, true);
    document.addEventListener('drop', (e) => {
      light(null);
      if (!lib.dir()) return;
      const d = destOf(e.target);
      if (!d) return;
      e.preventDefault();
      const got = grab(e.dataTransfer);
      if (!got.paths.length && !got.blobs.length && !got.url && ownLive) got.paths = [...own];
      const mine = isOwn(got.paths);
      ownLive = 0;
      if (mine && !d.card) return; // a Folio tile dropped back on its own grid
      save(got, d.dir);
    });
  }

  return { init, outgoing };
})();
