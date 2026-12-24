'use strict';
/* Types: built-in file-type filters (always there, can't be renamed/deleted); chips drawn on the
 * Library toolbar by js/quickbar.js. Left click = only these, right click = hide these. Listed from the open folder AND every folder below it (fs:types: names only,
 * no stats), counted, most common first; non-image types only with "Show all files". jpeg→jpg,
 * tif→tiff. Picked / hidden types persist (settings.typeFilter {on, hide}); picked are OR'd together and AND'd with the tag filter; they
 * filter whatever the grid holds (this folder, or all subfolders); hidden types drop out after.
 * The last chip, "Other files", is the old "Show all files" switch (settings.showAllFiles): on, non-image types get chips too.
 * Library hears changed(kind): 'types' | 'showAll'. */

window.Types = (() => {
  const ALIAS = { jpeg: 'jpg', tif: 'tiff' };
  const norm = (x) => ALIAS[x] || x;
  let app, changed = () => {};
  let counts = {}; // ext → [n, listed (images, art, .pur)] for the open folder + subfolders
  let dir = null, job = 0, timer = 0;
  const picked = new Set(); // only these
  const excluded = new Set(); // hide these
  /** Remember the chips' state across restarts. */
  function save() { app.state.settings.typeFilter = { on: [...picked], hide: [...excluded] }; app.persist(); }

  function init(appRef) {
    app = appRef;
    app.state.settings.showAllFiles = false; // every start: other files hidden (session-only switch)
    const tf = app.state.settings.typeFilter;
    for (const x of tf?.on || []) picked.add(x);
    for (const x of tf?.hide || []) excluded.add(x);
    render();
  }

  /** Re-count `d` (folder opened, or files arrived/left: debounced so a big copy counts once). */
  function scan(d, soon = false) {
    clearTimeout(timer);
    if (d !== dir) { dir = d; counts = {}; render(); soon = false; }
    timer = setTimeout(async () => {
      const j = ++job;
      const r = await window.easel.types(d).catch(() => null);
      if (j !== job || d !== dir || !r) return;
      counts = r;
      render();
    }, soon ? 1500 : 0);
  }

  const active = () => picked.size > 0 || excluded.size > 0;
  const ok = (e) => { const x = norm(e.ext || ''); return !excluded.has(x) && (!picked.size || picked.has(x)); };
  const state = (x) => (picked.has(x) ? 'on' : excluded.has(x) ? 'hide' : 'off');
  /** Toolbar chip: left click toggles 'on', right click toggles 'hide'. */
  function setState(x, st) {
    if (state(x) === st) return;
    picked.delete(x); excluded.delete(x);
    if (st === 'on') picked.add(x); else if (st === 'hide') excluded.add(x);
    save(); render(); changed('types');
  }
  const names = () => [...picked].map((x) => `.${x}`);
  function toggle(x) {
    if (picked.has(x)) picked.delete(x); else picked.add(x);
    save(); render(); changed('types');
  }
  function clear() { if (!active()) return; picked.clear(); excluded.clear(); save(); render(); changed('types'); }
  /** Saved views: set the picks without reporting (the caller refreshes once). */
  function setPicked(list) { picked.clear(); for (const x of list) picked.add(norm(x)); save(); render(); }
  function setExcluded(list) { excluded.clear(); for (const x of list) excluded.add(norm(x)); save(); render(); }
  const showAll = () => !!app.state.settings.showAllFiles;
  function setShowAll(on) {
    app.state.settings.showAllFiles = !!on; app.persist();
    if (!on) for (const x of picked) if (counts[x] && !counts[x][1]) picked.delete(x);
    save(); render(); changed('showAll');
  }
  /** Chips the search box can suggest: [ext, count], most common first. */
  const available = () => Object.entries(counts).filter(([, [, vis]]) => vis || showAll()).map(([x, [n]]) => [x, n]).sort((a, b) => b[1] - a[1]);
  /** Listed (image/art/pur) type? Unknown (picked, none here) counts as listed. */
  const listed = (x) => counts[x]?.[1] ?? true;

  const render = () => window.QuickBar?.render();

  /** How many non-image files the open folder + subfolders hold (the "Other files" chip). */
  const otherCount = () => Object.values(counts).reduce((s, [n, vis]) => s + (vis ? 0 : n), 0);

  return { init, otherCount, listed, listen: (fn) => { changed = fn; }, scan, active, ok, names, state, setState, excluded: () => [...excluded], setExcluded, picked: () => [...picked], clear, toggle, setPicked, available, showAll, setShowAll, render };
})();
