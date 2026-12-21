'use strict';
/* QuickLook: full-window preview. open(items, i, onIndex) — items are listing entries. */

window.QuickLook = (() => {
  const { $, h, thumbUrl, fmtSize } = U;
  let items = [];
  let index = -1;
  let onIndex = null;
  const el = () => $('#quicklook');

  function show(i) {
    const e = items[i];
    if (!e?.visual) return;
    index = i;
    const img = $('#qlImg');
    img.removeAttribute('src');
    img.src = thumbUrl(e.path, e.mtime, 1600);
    $('#qlCaption').replaceChildren(h('strong', {}, e.name), `  ·  ${fmtSize(e.size)}  ·  ← → to browse, Space to close, Enter to open`);
    el().hidden = false;
    onIndex?.(i);
  }

  function step(dir) {
    for (let i = index + dir; i >= 0 && i < items.length; i += dir) if (items[i].visual) return show(i);
  }

  const close = () => { el().hidden = true; onIndex = null; };
  const isOpen = () => !el().hidden;

  /** Returns true if the key was handled. */
  function key(e, openFile) {
    if (!isOpen() || e.defaultPrevented) return false; // e.g. the Space that just opened it
    if (e.key === 'Escape' || e.key === ' ') close();
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'Enter') { openFile(items[index].path); close(); }
    else return false;
    e.preventDefault();
    return true;
  }

  document.addEventListener('DOMContentLoaded', () => el().addEventListener('click', close));

  return {
    open(list, i, cb) { items = list; onIndex = cb; show(i); },
    close, isOpen, key,
  };
})();
