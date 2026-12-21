'use strict';
/* Types: built-in file-type filter chips at the top of the Tags panel (always there, can't be
 * renamed/deleted). Listed from the open folder AND every folder below it (fs:types: names only,
 * no stats), counted, most common first; non-image types only with "Show all files". jpeg→jpg,
 * tif→tiff. Picked types (session only) are OR'd together and AND'd with the tag filter; they
 * filter whatever the grid holds (this folder, or all subfolders). The last chip, "Other files",
 * is the old "Show all files" switch (settings.showAllFiles): on, non-image types get chips too.
 * Library hears changed(kind): 'types' | 'showAll'. */

window.Types = (() => {
  const { $, h } = U;
  const ALIAS = { jpeg: 'jpg', tif: 'tiff' };
  const norm = (x) => ALIAS[x] || x;
  let app, changed = () => {}, el;
  let counts = {}; // ext → [n, visual] for the open folder + subfolders
  let dir = null, job = 0, timer = 0;
  const picked = new Set();

  function init(appRef) {
    app = appRef;
    el = $('#typeList');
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

  const active = () => picked.size > 0;
  const ok = (e) => !picked.size || picked.has(norm(e.ext || ''));
  const names = () => [...picked].map((x) => `.${x}`);
  function toggle(x) {
    if (picked.has(x)) picked.delete(x); else picked.add(x);
    render(); changed('types');
  }
  function clear() { if (!picked.size) return; picked.clear(); render(); changed('types'); }
  /** Saved views: set the picks without reporting (the caller refreshes once). */
  function setPicked(list) { picked.clear(); for (const x of list) picked.add(norm(x)); render(); }
  const showAll = () => !!app.state.settings.showAllFiles;
  function setShowAll(on) {
    app.state.settings.showAllFiles = !!on; app.persist();
    if (!on) for (const x of picked) if (counts[x] && !counts[x][1]) picked.delete(x);
    render(); changed('showAll');
  }
  /** Chips the search box can suggest: [ext, count], most common first. */
  const available = () => Object.entries(counts).filter(([, [, vis]]) => vis || showAll()).map(([x, [n]]) => [x, n]).sort((a, b) => b[1] - a[1]);

  function render() {
    if (!el) return;
    const all = showAll();
    const list = Object.entries(counts).filter(([x, [, vis]]) => all || vis || picked.has(x)).sort((a, b) => b[1][0] - a[1][0] || a[0].localeCompare(b[0]));
    for (const x of picked) if (!counts[x]) list.push([x, [0, true]]); // picked but none here: stays visible (explains an empty grid)
    const other = Object.values(counts).reduce((s, [n, vis]) => s + (vis ? 0 : n), 0);
    const more = h('button', { class: `type-chip other${all ? ' on' : ''}`, 'aria-pressed': String(all),
      title: all ? 'Other files shown: non-image files appear in the grid (click to hide them)' : 'Show other files too (text, PureRef boards, archives…)' },
    all ? 'Hide other files' : 'Other files', other ? h('b', {}, String(other)) : null);
    more.onclick = () => setShowAll(!all);
    el.replaceChildren(...list.map(([x, [n]]) => {
      const b = h('button', { class: `type-chip${picked.has(x) ? ' active' : ''}`, title: `Only .${x} files${n ? ` (${n} here and in subfolders)` : ''}` },
        `.${x}`, h('b', {}, n ? String(n) : '0'));
      b.onclick = () => toggle(x);
      return b;
    }), more);
    el.hidden = !list.length && !other;
  }

  return { init, listen: (fn) => { changed = fn; }, scan, active, ok, names, picked: () => [...picked], clear, toggle, setPicked, available, showAll, setShowAll, render };
})();
