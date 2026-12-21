'use strict';
/* Shelf: the left panel (nav, cards, then favorites/places/drives). This module: the cards. The open folder's subfolders as cards; one
 * panel with the tree, synced both ways (colors, order, hover, pick; navigation via Library).
 * Sits under the nav row. Header: current folder + sort + chain (links folder sort to the file sort),
 * double-click / chevron to fold. Cards fill the space above Favorites (which size to their list).
 * Folded → folders go back into the grid. */

window.Shelf = (() => {
  const { $, h, basename } = U;
  const SORTS = [['name', 'Name'], ['mtime', 'Modified'], ['ctime', 'Created']];
  let app;
  let lib; // { card(e), pick(e), open(e), menu(e), resort() }
  let tree;
  let el;
  let list;
  const cards = new Map(); // `${path}|${mtime}` -> element (kept across refreshes: no re-scan, no flash)
  let picked = null;
  let lit = null; // tree row lit by a hovered card

  const s = () => app.state.settings;
  const isOpen = () => s().fpaneOpen !== false;
  const key = U.FolderTree.key;

  function init(appRef, libRef, treeRef) {
    app = appRef;
    lib = libRef;
    tree = treeRef;
    s().fpaneOpen ??= true;
    delete s().fpaneH; delete s().fpaneSplit; delete s().shelfSplit; // older split settings
    s().folderSort ??= { key: 'name', dir: 'asc' };
    s().sortLinked ??= true;
    el = $('#fpane');
    list = $('#folderList');
    $('#folderSortKey').replaceChildren(...SORTS.map(([v, t]) => h('option', { value: v }, t)));
    $('#folderSortKey').onchange = (e) => setSort({ key: e.target.value });
    $('#folderSortDir').onclick = () => setSort({ dir: folderSort().dir === 'asc' ? 'desc' : 'asc' });
    $('#sortLink').onclick = () => {
      Object.assign(s().folderSort, s().sort); // unlink keeps the current order; relink: folders follow the grid
      s().sortLinked = !s().sortLinked;
      app.persist(); lib.resort();
    };
    $('#fpFold').onclick = () => setOpen(!isOpen());
    wireSeam($('#fpHead'));
    list.addEventListener('click', (e) => { const c = cardOf(e); if (c) lib.pick(c._entry); });
    list.addEventListener('dblclick', (e) => { const c = cardOf(e); if (c) lib.open(c._entry); });
    list.addEventListener('contextmenu', (e) => { const c = cardOf(e); if (!c) return; e.preventDefault(); lib.pick(c._entry); lib.menu(c._entry); });
    list.addEventListener('dragstart', (e) => { const c = cardOf(e); if (c) lib.drag(c._entry, c, e); else e.preventDefault(); });
    list.addEventListener('mouseover', (e) => light(cardOf(e)?._entry.path));
    list.addEventListener('mouseleave', () => light(null));
    render();
  }

  const cardOf = (e) => e.target.closest('.tile.folder');
  const isControl = (t) => t.closest('button, select');

  /** Header double-click folds (the chevron does too). */
  function wireSeam(head) {
    head.addEventListener('dblclick', (e) => { if (!isControl(e.target)) setOpen(!isOpen()); });
  }

  /** The folders' sort: the grid's while linked. */
  const folderSort = () => (s().sortLinked ? s().sort : s().folderSort);

  function setSort(patch) {
    Object.assign(s().sortLinked ? s().sort : s().folderSort, patch);
    app.persist(); lib.resort();
  }

  function setOpen(open) {
    s().fpaneOpen = open;
    app.persist(); lib.resort();
  }

  function render() {
    const open = isOpen();
    const linked = !!s().sortLinked;
    el.classList.toggle('folded', !open);
    $('#fpFold').setAttribute('aria-label', open ? 'Fold folder cards' : 'Show folder cards');
    const fs = folderSort();
    $('#folderSortKey').value = SORTS.some(([v]) => v === fs.key) ? fs.key : 'name'; // size/type sorts: folders fall back to name
    $('#folderSortDir').textContent = fs.dir === 'asc' ? '↑' : '↓';
    $('#folderSortDir').title = fs.dir === 'asc' ? 'Ascending' : 'Descending';
    const link = $('#sortLink');
    link.classList.toggle('on', linked);
    link.setAttribute('aria-pressed', String(linked));
    link.title = linked ? 'Folder and file sorting are linked: click to unlink' : 'Sorting is separate: click to link folders to the file sort';
  }

  /** Folders of `dir` (already filtered + sorted). Reuses cards whose folder didn't change. */
  function setFolders(dirs, dir) {
    render();
    $('#fpName').textContent = basename(dir) || dir.replace(/\\$/, '');
    $('#fpName').title = dir;
    $('#fpCount').textContent = dirs.length;
    tree.setOrder(dir, dirs.map((e) => e.path)); // tree lists them in the same order
    if (!isOpen()) dirs = []; // folded: they're in the grid
    const next = new Map();
    const nodes = dirs.map((e) => {
      const k = `${e.path}|${e.mtime}|${Tags.ver()}`; // ver: Safe mode changes rebuild the mosaics
      const c = cards.get(k) || lib.card(e);
      c._entry = e;
      c.classList.toggle('selected', picked?.path === e.path);
      next.set(k, c);
      return c;
    });
    for (const [k, c] of cards) if (!next.has(k)) c._cancels?.forEach((f) => f());
    cards.clear();
    for (const [k, c] of next) cards.set(k, c);
    if (picked && !dirs.some((e) => e.path === picked.path)) pick(null);
    list.replaceChildren(...nodes, isOpen() && !dirs.length ? h('p', { class: 'fp-empty' }, 'No subfolders here.') : ''); // not null: replaceChildren would print "null"
  }

  /** Highlight one folder: its card and its tree row (null clears). */
  function pick(e) {
    picked = e;
    for (const c of cards.values()) c.classList.toggle('selected', !!e && c._entry.path === e.path);
    document.querySelectorAll('.tree button.picked').forEach((b) => b.classList.remove('picked'));
    const row = e && tree.row(e.path);
    if (row) { row.classList.add('picked'); U.smooth.intoView(row, $('.side-top'), tree.pinH() + 8); } // clear of pinned favorites
    const card = e && [...cards.values()].find((c) => c._entry.path === e.path);
    if (card) U.smooth.intoView(card, list, 12);
  }

  /** Card hover lights its tree row. */
  function light(path) {
    const row = path ? tree.row(path) : null;
    if (row === lit) return;
    lit?.classList.remove('linked');
    lit = row;
    lit?.classList.add('linked');
  }

  /** Tree row hover lights its card. */
  function hoverFromTree(path) {
    const k = path && key(path);
    for (const c of cards.values()) c.classList.toggle('linked', !!k && key(c._entry.path) === k);
  }

  /** New folder: drop the cards from the last one. */
  function reset() {
    for (const c of cards.values()) c._cancels?.forEach((f) => f());
    cards.clear();
    pick(null);
    U.smooth.stop(list);
    list.scrollTop = 0; // new folder starts at the top (same exception as the grid)
  }

  return {
    init, setFolders, pick, reset, folderSort, hoverFromTree,
    showsFolders: isOpen, picked: () => picked,
  };
})();
