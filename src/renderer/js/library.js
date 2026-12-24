'use strict';
/* Library: folder browser. Sidebar + nav + masonry grid + menus + keys + zoom. */

window.Library = (() => {
  const { $, h, icon, thumbUrl, basename, dirname, fmtSize, fmtDateTime, collator, toast } = U;
  const MIN_TILE = 110;
  const MIN_COLS = 3; // max zoom: tiles never get wider than a 3-column grid
  // Sidebar folder tree (U.FolderTree) is shelved: navigation = favorites + Shelf cards + breadcrumbs.
  // Flip to true to bring it back (code, styles and Shelf sync are all kept).
  const SHOW_TREE = false;
  const NO_TREE = { setRoots() {}, reveal() {}, refresh() {}, setOrder() {}, row: () => null, pinH: () => 0 };

  let app;
  let listing = null; // { path, parent, entries }
  let deep = null; // "all subfolders": { dir, entries (files below subfolders), full (walked) | tagged subset }
  let deepJob = 0;
  let hiddenN = 0; // items Safe mode is hiding in the current view
  let hideSeen = 0; // Tags.ver() the tiles were built with
  let scanning = false; // a subfolder walk is running (status bar says so)
  let items = []; // grid rows after filter + sort
  let folders = []; // subfolders after filter + sort (the Shelf cards while it's unfolded, else in the grid)
  let sel; // U.Selection
  let tree; // U.FolderTree
  const history = { back: [], fwd: [] };
  const previews = new Map(); // `${dir}|${mtime}` -> Promise<{ count, files }>
  let places = {};
  let grid;
  const els = {};

  // ---------------------------------------------------------------- setup
  async function init(appRef) {
    app = appRef;
    for (const id of ['grid', 'gridWrap', 'libEmpty', 'crumbs', 'status', 'libSearch', 'sortKey', 'sortDir', 'tileSize', 'btnStar', 'btnBack', 'btnForward', 'btnUp', 'btnNames', 'gridFade', 'btnStacks', 'btnDupes']) els[id] = $(`#${id}`);
    const s = app.state.settings;
    els.sortKey.value = s.sort.key;
    els.btnNames.setAttribute('aria-pressed', String(!!s.alwaysNames));
    s.views ??= [];
    paintStacksBtn();
    els.grid.classList.toggle('names', !!s.alwaysNames);
    els.tileSize.min = MIN_TILE;
    els.tileSize.value = s.tileSize;
    renderSortDir();

    grid = new U.Masonry({
      scroller: els.gridWrap, container: els.grid, tile: s.tileSize, minCols: MIN_COLS,
      heightOf, mount: tile, unmount: (el) => el._cancels?.forEach((c) => c()), onSync: () => { probeAhead(); sharpen(); updateFade(); },
    });
    // Slider top = 3 columns; depends on width, so only touch it on resize (writing it per sync stalled the page).
    new ResizeObserver(() => {
      const max = String(Math.round(maxTile()));
      if (els.grid.clientWidth && els.tileSize.max !== max) els.tileSize.max = max;
    }).observe(els.gridWrap);
    els.gridWrap.addEventListener('scroll', updateFade, { passive: true });
    sel = new U.Selection({ grid, items: () => items, onChange: () => { if (sel.size) Shelf.pick(null); renderStatus(); showInspector(); } });
    s.folderColors ??= {};

    wire();
    Incoming.init({ dir: () => (app.view === 'library' ? listing?.path : null), arrived });
    Tags.listen(tagsChanged);
    Types.listen((kind) => { if (listing) refresh(true, grid.anchorAt(), false, kind === 'types'); });
    FilterBar.init({ onText: () => refresh(), onChips: () => tagsChanged('filter'), onSave: saveView, onLeave: () => els.gridWrap.focus() });
    window.easel.onFsChange(onFsChange);
    places = await window.easel.home();
    const drives = await window.easel.drives();
    renderFavorites();
    $('#treeGroup').hidden = !SHOW_TREE;
    tree = !SHOW_TREE ? NO_TREE : new U.FolderTree({
      el: $('#folderTree'), scroller: $('.side-top'), open: (p) => navigate(p), menu: sideMenu,
      expanded: (app.state.settings.treeOpen ??= []), persist: () => app.persist(),
      color: colorOf, hover: (p) => Shelf.hoverFromTree(p),
    });
    Shelf.init(app, { card: folderCard, pick: pickFolder, open: (e) => navigate(e.path), menu: itemMenu, resort: sortChanged, drag: (e, el, ev) => dragOut(e, el, ev, [e.path]) }, tree);
    tree.setRoots(drives);
    const want = Settings.startFolder(); // Settings › Open the Library at (null = Pictures)
    const start = want && (await window.easel.exists(want)) === 'dir' ? want : places.pictures;
    await navigate(start, { push: false });
  }

  function wire() {
    els.btnBack.onclick = back;
    els.btnForward.onclick = forward;
    els.btnUp.onclick = up;
    els.btnStar.onclick = () => listing && setFavorite(listing.path, !isFav(listing.path));
    els.sortKey.onchange = () => { app.state.settings.sort.key = els.sortKey.value; sortChanged(); };
    els.sortDir.onclick = () => {
      const sort = app.state.settings.sort;
      sort.dir = sort.dir === 'asc' ? 'desc' : 'asc';
      sortChanged();
    };
    els.btnNames.onclick = () => {
      const on = !app.state.settings.alwaysNames;
      app.state.settings.alwaysNames = on;
      app.persist();
      els.btnNames.setAttribute('aria-pressed', String(on));
      els.grid.classList.toggle('names', on);
      grid.thaw(); // every height changes anyway
      grid.layout(grid.anchorAt());
    };
    els.btnStacks.onclick = () => { app.state.settings.stacks = app.state.settings.stacks === false; paintStacksBtn(); app.persist(); refresh(true, grid.anchorAt(grid.center()), false, true); };
    els.btnDupes.onclick = () => listing && Dupes.open(listing.path);
    els.tileSize.oninput = () => zoomTo(Number(els.tileSize.value));
    els.viewMode = $('#viewMode');
    setView(app.state.settings.view || 'masonry');
    els.viewMode.onclick = (e) => {
      const st = app.state.settings, v = e.target.closest('button')?.dataset.view;
      if (!v || v === (st.view || 'masonry')) return;
      st.view = v; app.persist(); setView(v, true);
    };

    const idx = (e) => { const t = e.target.closest('.tile'); return t ? Number(t.dataset.i) : -1; };
    els.grid.addEventListener('click', (e) => { const i = idx(e); if (i >= 0) select(i, { toggle: e.ctrlKey, range: e.shiftKey }); });
    els.gridWrap.addEventListener('click', (e) => {
      if (!sel.dragged && !e.ctrlKey && (e.target === els.gridWrap || e.target === els.grid)) select(-1);
    });
    els.grid.addEventListener('dblclick', (e) => { const i = idx(e); if (i >= 0) activate(i); });
    els.grid.addEventListener('dragstart', (e) => {
      const i = idx(e);
      if (i < 0 || !items[i] || items[i].header) return e.preventDefault();
      if (!sel.has(items[i])) select(i); // like Explorer: dragging an unselected tile picks it
      dragOut(items[i], e.target.closest('.tile'), e);
    });
    els.gridWrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const i = idx(e);
      if (i < 0) return folderMenu();
      if (!sel.has(items[i])) select(i);
      if (sel.size > 1) multiMenu(); else itemMenu(items[i]);
    });
    sel.marquee(els.gridWrap);
    els.gridWrap.addEventListener('keydown', onGridKey);
    // Ctrl+wheel zoom: one column per notch; touchpad pinch accumulates to a notch.
    els.gridWrap.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      wheelAcc += e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      while (Math.abs(wheelAcc) >= 100) {
        const dir = Math.sign(wheelAcc); // +1 = zoom out = one more column
        wheelAcc -= dir * 100;
        const base = zoomPending ? zoomPending.cols : grid.cols;
        const cols = Math.max(MIN_COLS, Math.min(grid.colsFor(MIN_TILE), base + dir));
        if (cols !== base) zoomBurst(cols, e);
      }
    }, { passive: false });
  }

  const renderSortDir = () => { els.sortDir.textContent = app.state.settings.sort.dir === 'asc' ? '↑ Asc' : '↓ Desc'; };
  /** Either sort changed (or the chain / panel toggled): both controls show the truth, rows rebuild. */
  function sortChanged() {
    app.persist();
    els.sortKey.value = app.state.settings.sort.key;
    renderSortDir();
    refresh(true, grid.anchorAt(), false, true);
  }

  // ---------------------------------------------------------------- zoom (column steps, anchored)
  // Ctrl+wheel is a live gesture: each notch scales the whole grid around the cursor (or the
  // screen centre when not over a tile) — no reflow, GPU-cheap. ZOOM_SETTLE ms after the last
  // notch it reflows once; the tile under that point stays put and the rest glide (FLIP).
  const ZOOM_SETTLE = 150;
  let wheelAcc = 0;
  let zoomT = 0;
  let zoomPending = null; // { cols } target of the running gesture
  function zoomBurst(cols, e) {
    if (!zoomPending) {
      const hover = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tile');
      zoomPending = { pt: hover && els.grid.contains(hover) ? { x: e.clientX, y: e.clientY } : grid.center() };
    }
    zoomPending.cols = cols;
    els.tileSize.value = Math.round(grid.tileFor(cols)); // slider follows live
    grid.zoomPreview(cols, zoomPending.pt);
    clearTimeout(zoomT);
    zoomT = setTimeout(() => {
      const p = zoomPending;
      zoomPending = null;
      const px = grid.tileFor(p.cols);
      app.state.settings.tileSize = Math.round(px);
      app.persist();
      grid.zoomCommit(px);
    }, ZOOM_SETTLE);
  }
  const maxTile = () => grid.tileFor(MIN_COLS);
  function zoomTo(px) { // slider
    px = Math.max(MIN_TILE, Math.min(maxTile(), px));
    app.state.settings.tileSize = Math.round(px);
    app.persist();
    grid.setTile(px, grid.anchorAt(grid.center()));
  }

  // ---------------------------------------------------------------- sidebar
  const isFav = (p) => app.state.settings.favorites.includes(p);

  function sideButton(label, ic, path) {
    const b = h('button', { title: path, dataset: { path } }, icon(ic), h('span', {}, label));
    b.onclick = () => navigate(path);
    b.oncontextmenu = (e) => { e.preventDefault(); sideMenu(path); };
    return h('li', {}, b);
  }

  async function sideMenu(path) {
    const fav = isFav(path);
    const id = await window.easel.menu([
      { id: 'open', label: 'Open' }, { id: 'reveal', label: 'Show in Explorer' }, { type: 'separator' },
      { id: 'fav', label: fav ? 'Remove from favorites' : 'Add to favorites' },
    ]);
    if (id === 'open') navigate(path);
    if (id === 'reveal') window.easel.open(path);
    if (id === 'fav') setFavorite(path, !fav);
  }

  /** Places + drives live in the breadcrumb root's menu (drives re-read on open: USB sticks come and go). */
  async function rootMenu() {
    const drives = await window.easel.drives();
    const cur = listing.path.slice(0, 2).toUpperCase();
    const go = (label, path) => path && { id: `go:${path}`, label };
    const id = await window.easel.menu([
      go('Home', places.home), go('Pictures', places.pictures), go('Desktop', places.desktop), go('Documents', places.documents),
      { type: 'separator' },
      ...drives.map((d) => ({ id: `go:${d}`, label: d.replace(/\\$/, ''), type: 'radio', checked: d.slice(0, 2).toUpperCase() === cur })),
    ].filter(Boolean));
    if (id?.startsWith('go:')) navigate(id.slice(3));
  }

  function renderFavorites() {
    const favs = app.state.settings.favorites, views = app.state.settings.views;
    $('#favList').replaceChildren(...favs.map((p) => sideButton(basename(p), 'star', p)), ...views.map(viewButton));
    $('#favEmpty').hidden = favs.length + views.length > 0;
    markActiveSide();
  }

  // ---------------------------------------------------------------- saved views (filtered favorites)
  /** The filter as it stands: folder + subfolders switch + tags (any/all) + types + name text. */
  function currentView() {
    return { path: listing.path, deep: Tags.deep(), tags: Tags.pickedNames(), match: Tags.matchMode(), types: Types.picked(), hideTags: Tags.excludedNames(), hideTypes: Types.excluded(), q: FilterBar.raw() };
  }
  const viewLabel = (v) => [basename(v.path), ...v.tags.map((t) => `#${t}`), ...v.types.map((x) => `.${x}`), ...(v.hideTags || []).map((t) => `−#${t}`), ...(v.hideTypes || []).map((x) => `−.${x}`), v.q && `“${v.q}”`].filter(Boolean).join(' ');
  function saveView() {
    if (!listing) return;
    const v = currentView();
    const views = app.state.settings.views;
    const same = (a) => JSON.stringify({ ...a, name: 0 }) === JSON.stringify({ ...v, name: 0 });
    if (views.some(same)) { toast('This view is already in Favorites'); return; }
    views.push({ name: viewLabel(v), ...v });
    app.persist();
    renderFavorites();
    toast('Saved to Favorites · right-click it to rename');
  }
  function viewButton(v) {
    const b = h('button', { class: 'view-fav', title: `${v.path}${v.deep ? ' + subfolders' : ''}\n${viewLabel(v)}` }, icon('filter'), h('span', {}, v.name));
    b.onclick = () => applyView(v);
    b.oncontextmenu = async (e) => {
      e.preventDefault();
      const id = await window.easel.menu([{ id: 'open', label: 'Open' }, { id: 'rename', label: 'Rename…' }, { type: 'separator' }, { id: 'remove', label: 'Remove from favorites' }]);
      if (id === 'open') applyView(v);
      else if (id === 'remove') { app.state.settings.views.splice(app.state.settings.views.indexOf(v), 1); app.persist(); renderFavorites(); }
      else if (id === 'rename') renameView(v, b);
    };
    return h('li', {}, b);
  }
  function renameView(v, b) {
    const span = b.querySelector('span');
    const input = h('input', { class: 'tag-input', value: v.name, maxlength: 60 });
    span.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const end = (ok) => {
      if (done) return; done = true;
      if (ok && input.value.trim()) { v.name = input.value.trim(); app.persist(); }
      renderFavorites();
    };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
    input.onblur = () => end(true);
    input.onclick = (e) => e.stopPropagation();
  }
  /** Open a saved view: set every filter quietly, then one navigation shows it. */
  async function applyView(v) {
    Tags.setDeep(v.deep);
    if (v.match) app.state.settings.tagMatch = v.match;
    Tags.setPicked(v.tags || []);
    Types.setPicked(v.types || []);
    Tags.setExcluded(v.hideTags || []);
    Types.setExcluded(v.hideTypes || []);
    const same = listing?.path === v.path;
    if (!same && !(await navigate(v.path))) return;
    FilterBar.setText(v.q || '');
    if (same) { deep = null; tagsChanged('filter'); } else if (v.q) refresh();
    markActiveSide();
  }
  const isView = (v) => !!listing && JSON.stringify({ ...currentView() }) === JSON.stringify({ path: v.path, deep: v.deep, tags: v.tags, match: v.match, types: v.types, hideTags: v.hideTags || [], hideTypes: v.hideTypes || [], q: v.q });

  function markActiveSide() {
    const norm = (p) => p?.replace(/\\$/, '').toLowerCase();
    const filtered = FilterBar.active();
    document.querySelectorAll('.side-list:not(.tree) button[data-path]').forEach((b) => b.classList.toggle('active', !filtered && norm(b.dataset.path) === norm(listing?.path)));
    const views = app.state.settings.views;
    document.querySelectorAll('#favList .view-fav').forEach((b, i) => b.classList.toggle('active', !!views[i] && isView(views[i])));
    const fav = !!listing && isFav(listing.path);
    els.btnStar.setAttribute('aria-pressed', String(fav));
    els.btnStar.title = fav ? 'Remove folder from favorites' : 'Add folder to favorites';
  }

  function setFavorite(path, on) {
    const favs = app.state.settings.favorites;
    const i = favs.indexOf(path);
    if (on && i < 0) favs.push(path);
    if (!on && i >= 0) favs.splice(i, 1);
    app.persist();
    renderFavorites();
  }

  // ---------------------------------------------------------------- navigation
  async function navigate(dir, { push = true, keepState = false } = {}) {
    let next;
    try { next = await window.easel.listDir(dir); } catch { toast(`Couldn't open ${dir}`); return false; }
    const sig = (l) => l.entries.map((e) => `${e.name}|${e.mtime}|${e.size}`).join('\n');
    if (keepState && listing?.path === next.path && sig(listing) === sig(next) && (deep || !Tags.deep())) return true;
    if (push && listing && listing.path !== next.path) { history.back.push(listing.path); history.fwd.length = 0; }
    // Keep aspects learned this session (from loaded thumbs) across refreshes.
    if (listing) {
      const known = new Map(listing.entries.map((e) => [e.path + e.mtime, e.aspect]));
      for (const e of next.entries) e.aspect ??= known.get(e.path + e.mtime);
    }
    const prevSel = keepState;
    const anchor = keepState ? grid.anchorAt() : null;
    if (listing?.path !== next.path) deep = null;
    if (!keepState || listing?.path !== next.path) Types.scan(next.path);
    listing = next;
    window.easel.watch(next.path, Tags.deep()); // from here on, changes arrive per file (onFsChange)
    app.state.settings.lastFolder = next.path;
    app.persist();
    if (!keepState) {
      Shelf.reset();
      FilterBar.setText('');
      U.smooth.stop(els.gridWrap);
      els.gridWrap.scrollTop = 0; // new folder starts at the top (the one non-smooth scroll)
    }
    await showDeepThen(() => refresh(prevSel, anchor, !keepState));
    renderCrumbs();
    markActiveSide();
    tree.reveal(listing.path);
    els.btnBack.disabled = !history.back.length;
    els.btnForward.disabled = !history.fwd.length;
    els.btnUp.disabled = !listing.parent;
    return true;
  }

  async function back() {
    if (!history.back.length) return;
    const p = history.back.pop();
    history.fwd.push(listing.path);
    if (!(await navigate(p, { push: false }))) history.fwd.pop();
  }
  async function forward() {
    if (!history.fwd.length) return;
    const p = history.fwd.pop();
    history.back.push(listing.path);
    if (!(await navigate(p, { push: false }))) history.back.pop();
  }
  /** Per-file changes from the folder watcher: patch the listing in place; untouched
   *  tiles stay mounted, new/changed ones mount, the rest glide. No folder rescan.
   *  In the "all subfolders" view the watch is recursive: nested names patch `deep`. */
  function onFsChange(msg) {
    if (!listing || msg.dir !== listing.path) return;
    if (msg.relist) { deep = null; return reload(); } // watcher lost track (overflow / folder gone): re-list once
    const lk = (e) => e.path.toLowerCase();
    const top = new Map(listing.entries.map((e) => [lk(e), e]));
    const sub = deep ? new Map(deep.entries.map((e) => [lk(e), e])) : null;
    const base = listing.path.replace(/\\$/, '');
    const gone = [], added = [];
    let dirs = false;
    for (const { name, entry } of msg.changes) {
      const nested = name.includes('\\');
      const map = nested ? sub : top;
      if (!map) continue;
      const k = `${base}\\${name}`.toLowerCase();
      const old = map.get(k);
      if (nested && entry?.isDir) continue; // subfolder touched; new folders show after F5
      if (!entry) {
        if (old) { map.delete(k); gone.push(old); } else if (nested) for (const sk of [...map.keys()]) if (sk.startsWith(`${k}\\`)) map.delete(sk); // folder removed
        if (!nested) dirs = true;
        continue;
      }
      if (old && old.mtime === entry.mtime && old.size === entry.size && old.isDir === entry.isDir) continue; // no real change
      if (old) entry.aspect ??= old.aspect; // good guess until the new thumb says otherwise
      else { added.push(entry); if (nested && !deep.full) continue; } // tagged subset: untagged newcomers stay out
      if (entry.isDir) dirs = true;
      map.set(k, entry);
    }
    carryTags(gone, added);
    if (gone.length || added.length) Types.scan(listing.path, true); // counts follow arrivals/deletions
    autoRefs(added.map((e) => e.path));
    const same = (m, list) => m.size === list.length && [...m.values()].every((e, i) => e === list[i]);
    if (same(top, listing.entries) && (!sub || same(sub, deep.entries))) return;
    listing.entries = [...top.values()];
    if (sub) deep.entries = [...sub.values()];
    if (dirs) tree.refresh(listing.path); // subfolder added/removed/renamed
    refresh(true, grid.anchorAt(), false, true);
  }

  /** Named like a reference ("… ref 01", "refs" folder) after a rename / arrival: tag it. */
  function autoRefs(paths) {
    const n = Tags.autoRef(paths);
    if (n) toast(`Tagged ${plural(n, 'item')} as reference (the name says so)${Tags.hideRefs() ? ' · hidden' : ''}`);
  }

  /** Renamed in Explorer = one vanished + one new entry with the same size and mtime: tags follow. */
  function carryTags(gone, added) {
    const pairs = [];
    for (const g of gone) {
      const m = added.filter((a) => a.isDir === g.isDir && a.size === g.size && a.mtime === g.mtime);
      if (m.length === 1) pairs.push([g.path, m[0].path]);
    }
    if (!pairs.length) return;
    Tags.move(pairs.filter(([p]) => Tags.hasAny(p)));
    app.board.relink(pairs); // commission links follow Explorer renames too
  }

  /** Tags panel changed something. 'filter': picked tags / match / deep toggle; 'data': assignments. */
  function tagsChanged(kind) {
    if (!listing) return;
    Inspector.refreshTags();
    if (kind === 'dots' || kind === 'data') repaintDots();
    if (kind === 'dots') return;
    if (kind === 'data') countView();
    if (kind === 'safe' || (kind === 'data' && Tags.hiding() && hideSeen !== Tags.ver())) {
      hideSeen = Tags.ver();
      app.board.render();
      return refresh(true, grid.anchorAt(), false, false).then(showInspector);
    }
    if (kind === 'filter') window.easel.watch(listing.path, Tags.deep());
    if (deep && !deep.full) deep = null; // tagged subset is stale
    if (kind === 'data' && !Tags.filtering()) return;
    showDeepThen(() => refresh(true, grid.anchorAt(), false, true));
  }

  /** Run `show` once the subfolder files are in, or after DEEP_WAIT ms with what's there (a big
   *  walk then lands later as one gliding update rather than holding the folder back). */
  const DEEP_WAIT = 600;
  async function showDeepThen(show) {
    let late = false;
    const load = loadDeep().then((fresh) => { if (late && fresh) refresh(true, grid.anchorAt(), false, true); });
    await Promise.race([load, new Promise((r) => setTimeout(r, DEEP_WAIT))]);
    late = true;
    return show();
  }

  /** Files beyond this folder's own: for the "all subfolders" view a full walk; while
   *  filtering by tag only the tagged files and the contents of tagged folders (this-folder
   *  view: tagged subfolders right here; all-subfolders view: at any depth). */
  async function loadDeep() {
    const dir = listing.path, want = Tags.deep(), filt = Tags.filtering();
    if (!want && !filt) return false;
    if (deep?.dir === dir && (deep.full ? want : filt && deep.wide === want)) return false;
    const job = ++deepJob;
    let next;
    if (filt && !(deep?.dir === dir && deep.full && want)) {
      next = { dir, full: false, wide: want, entries: await taggedContents(dir, want).catch(() => []) };
    } else {
      scanning = true;
      renderStatus();
      const r = await window.easel.listDeep(dir).catch(() => ({ entries: [] })).finally(() => { if (job === deepJob) scanning = false; });
      if (r.truncated) toast(`Showing the first ${r.entries.length} files under this folder`);
      next = { dir, full: true, entries: r.entries };
    }
    if (job !== deepJob || listing?.path !== dir) return false;
    deep = next;
    return true;
  }

  async function taggedContents(dir, wide) {
    const recs = Tags.taggedUnder(dir).filter((r) => wide || r.direct);
    const seen = new Set(listing.entries.map((e) => e.path.toLowerCase()));
    const out = [];
    const put = (e) => { const k = e.path.toLowerCase(); if (!e.isDir && !seen.has(k)) { seen.add(k); out.push(e); } };
    for (const e of await window.easel.entries(recs.map((r) => r.p))) {
      if (e.isDir) (await window.easel.listDeep(e.path, true)).entries.forEach(put); // a tagged folder = all of it
      else put(e);
    }
    return out;
  }

  const up = () => listing?.parent && navigate(listing.parent);
  const reload = () => listing && (Types.scan(listing.path), navigate(listing.path, { push: false, keepState: true }));

  function renderCrumbs() {
    const parts = [];
    for (let p = listing.path; ; p = dirname(p)) { parts.unshift(p); if (dirname(p) === p) break; }
    els.crumbs.replaceChildren(...parts.flatMap((part, i) => [
      i ? h('span', { class: 'sep' }, '›') : null,
      i ? h('button', { title: part, onclick: () => navigate(part) }, basename(part))
        : h('button', { class: 'root', title: 'Places and drives', onclick: rootMenu }, part.replace(/\\$/, ''), h('span', { class: 'caret' })),
    ].filter(Boolean)));
    els.crumbs.scrollLeft = els.crumbs.scrollWidth;
  }

  // ---------------------------------------------------------------- grid
  const CAP_H = 26; // caption row height when names are always shown
  const FOLDER_CHROME = 8 + 12 + 30; // tab + padding + name bar

  const square = () => app.state.settings.view === 'grid';
  /** Picture box h/w: 1 in the square grid, else the image's aspect, clamped. */
  const boxAspect = (e) => (square() ? 1 : Math.min(2.6, Math.max(0.35, e.aspect || e.guess || 1)));

  function heightOf(e, w) {
    if (e.isDir) return Math.round(w * 0.6) + FOLDER_CHROME;
    const names = app.state.settings.alwaysNames ? CAP_H : 0;
    if (e.visual || square()) return w * boxAspect(e) + names;
    return w * 0.62 + names;
  }

  function setView(v, relayout) {
    els.viewMode.dataset.view = v;
    els.grid.classList.toggle('square', v === 'grid');
    for (const b of els.viewMode.children) b.setAttribute('aria-checked', b.dataset.view === v);
    if (relayout) { grid.thaw(); grid.layout(grid.anchorAt(grid.center()), { animate: true }); }
  }

  /** Rebuild rows (folders section, then files section). `prime` waits briefly for
   *  on-screen dimensions so the first layout is already final. */
  async function refresh(keepSel, anchor, prime = false, keep = false) {
    if (!listing) return;
    const q = FilterBar.text();
    const showAll = Types.showAll();
    const tagged = Tags.filtering() ? Tags.match : null;
    const pool = deep?.dir === listing.path && (deep.full ? Tags.deep() : Tags.filtering()) ? listing.entries.concat(deep.entries) : listing.entries;
    hiddenN = 0;
    const shown = pool.filter((e) => (showAll || e.isDir || e.listed) &&(!q || e.name.toLowerCase().includes(q))
      && (e.isDir || ((!tagged || tagged(e)) && Types.ok(e))) // folders stay: they're navigation
      && !(Tags.isHidden(e.path) && ++hiddenN)); // Safe mode
    countView();
    FilterBar.render();
    markActiveSide();
    const files = stackify(shown.filter((e) => !e.isDir).sort(sorter(app.state.settings.sort)));
    const inPanel = Shelf.showsFolders();
    const dirs = shown.filter((e) => e.isDir).sort(sorter(inPanel ? Shelf.folderSort() : app.state.settings.sort));
    folders = dirs;
    Shelf.setFolders(dirs, listing.path);
    const rows = inPanel ? files
      : dirs.length && files.length
        ? [{ header: 'Folders', count: dirs.length }, ...dirs, { header: 'Files', count: files.length }, ...files]
        : [...dirs, ...files];

    if (prime) {
      const need = files.filter((e) => e.visual && e.aspect == null).slice(0, 40);
      if (need.length) await Promise.race([applyProbe(need), new Promise((r) => setTimeout(r, 300))]);
    }
    guessAspects(rows);
    items = rows;
    sel.sync(keepSel);
    grid.setItems(items, { keep, anchor });
    for (const [i, el] of grid.mounted) { paintStack(el, items[i]); paintDots(el, items[i]); } // kept tiles: counts/tags may have changed
    renderEmpty();
    renderStatus();
    showInspector();
    selectArrived();
  }

  /** Tag counts in the panel = what this view holds before the tag/type filter (idle: big views). */
  let countJob = 0;
  function countView() {
    const job = ++countJob;
    (window.requestIdleCallback || setTimeout)(() => {
      if (job !== countJob || !listing) return;
      const full = deep?.dir === listing.path && deep.full && Tags.deep();
      const base = (full ? listing.entries.concat(deep.entries) : listing.entries)
        .filter((e) => (Types.showAll() || e.isDir || e.listed) && !Tags.isHidden(e.path));
      Tags.countView(base);
    });
  }

  /** Tag dots (own tags' colors) in a tile's corner. */
  function paintDots(el, e) {
    if (!el || !e || e.header) return;
    const tags = Tags.dots(e.path);
    let box = el.querySelector(':scope .tdots');
    if (!tags.length) { box?.remove(); return; }
    if (!box) { box = h('div', { class: 'tdots' }); (el.querySelector('.fbody') || el).append(box); }
    box.title = tags.map((t) => t.name).join(', ');
    box.replaceChildren(...tags.slice(0, 5).map((t) => h('i', { style: `--c:${t.color}` })));
  }
  function repaintDots() {
    const byPath = new Map([...items, ...folders].filter((x) => !x.header).map((x) => [x.path, x]));
    document.querySelectorAll('#viewLibrary .tile[data-path]').forEach((el) => paintDots(el, byPath.get(el.dataset.path) || { path: el.dataset.path }));
  }

  // Pasted / dropped files: select them once the watcher brings them in (within a few seconds).
  let expected = null; // { paths: Set<lowercased>, until }
  function arrived(paths) {
    expected = { paths: new Set(paths.map((p) => p.toLowerCase())), until: Date.now() + 5000 };
    selectArrived();
  }
  function selectArrived() {
    if (!expected) return;
    if (Date.now() > expected.until) { expected = null; return; }
    const at = [];
    items.forEach((e, i) => { if (!e.header && expected.paths.has(e.path.toLowerCase())) at.push(i); });
    if (!at.length) return;
    expected = null;
    at.forEach((i, k) => select(i, { toggle: k > 0, scroll: k === 0 }));
  }

  // ---------------------------------------------------------------- stacks
  // Versions of one piece fold into one tile: same folder, and a name that is another file's
  // name plus a suffix after _ - . ( or a space (piece.clip, piece.png, piece_final.jpg,
  // piece (2).png → "piece"), or numbered frames differing only by the trailing number
  // (IDLE_up.png0001 … 0035). Cover = newest. The badge unfolds the rest right after it.
  const openStacks = new Set(); // stack keys unfolded this session
  const STACK_SEP = /[ _\-(.]/;

  /** Sorted files → rows with stacks folded (cover only) or unfolded (cover, then the rest). */
  function stackify(files) {
    for (const e of files) { delete e.stack; delete e.stackOf; }
    if (app.state.settings.stacks === false) return files;
    // Separators count as one: "ishowspeed - shiny" = "ishowspeed_shiny" = "ishowspeed.shiny".
    const keyOf = (e) => `${dirname(e.path).toLowerCase()}|${U.stem(e.name).toLowerCase().replace(/[ _\-.]+/g, '_')}`;
    const names = new Set(files.map(keyOf));
    const groups = new Map();
    for (const e of files) {
      const k = keyOf(e), cut = k.indexOf('|') + 1;
      let root = k;
      for (let i = cut + 1; i < k.length; i++) { // shortest existing name this one extends
        if (!STACK_SEP.test(k[i])) continue;
        const pre = k.slice(0, i).trimEnd();
        if (pre.length > cut && names.has(pre)) { root = pre; break; }
      }
      if (root === k && /\d$/.test(k)) { // numbered frames without a base file: IDLE_up.png0001 … 0035
        const base = k.replace(/\d+$/, '').replace(/[ _\-(.]+$/, '');
        if (base.length > cut) root = `${base}#seq`;
      }
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(e);
    }
    const out = [];
    for (const [key, g] of groups) {
      if (g.length < 2) continue;
      const cover = g.reduce((a, b) => (b.mtime > a.mtime ? b : a));
      cover.stack = { key, n: g.length, rest: g.filter((x) => x !== cover).sort((a, b) => b.mtime - a.mtime) };
      for (const x of cover.stack.rest) x.stackOf = key;
    }
    for (const e of files) {
      if (e.stackOf) continue; // placed after its cover
      out.push(e);
      if (e.stack && openStacks.has(e.stack.key)) out.push(...e.stack.rest);
    }
    return out;
  }

  function paintStacksBtn() {
    const on = app.state.settings.stacks !== false;
    els.btnStacks.setAttribute('aria-pressed', String(on));
    els.btnStacks.title = on ? 'Stacks on: versions of a piece (piece.clip, piece_final.png…) share one tile (click to show them all)' : 'Stack versions: fold piece.clip, piece_final.png… into one tile';
  }

  /** A folded stack stands for all its files (drag-out): add the hidden versions after each cover. */
  function withStacks(paths) {
    const byPath = new Map(items.filter((x) => x.stack && !openStacks.has(x.stack.key)).map((x) => [x.path, x]));
    if (!byPath.size) return paths;
    return [...new Set(paths.flatMap((p) => [p, ...(byPath.get(p)?.stack.rest.map((x) => x.path) || [])]))];
  }

  function toggleStack(e) {
    const k = e.stack.key;
    if (openStacks.has(k)) openStacks.delete(k); else openStacks.add(k);
    refresh(true, grid.anchorAt(grid.center()), false, true);
  }

  /** Stack look on a tile: badge (count, click = unfold/fold) on covers, a tint on members. */
  function paintStack(el, e) {
    if (!el || !e || e.isDir || e.header) return;
    const open = !!e.stack && openStacks.has(e.stack.key);
    el.classList.toggle('stack', !!e.stack);
    el.classList.toggle('open', open);
    el.classList.toggle('in-stack', !!e.stackOf);
    let b = el.querySelector(':scope > .stack-badge');
    if (!e.stack) { b?.remove(); return; }
    if (!b) {
      b = h('button', { type: 'button', class: 'stack-badge' });
      b.addEventListener('pointerdown', (ev) => ev.stopPropagation()); // no marquee / select
      b.addEventListener('dblclick', (ev) => ev.stopPropagation());
      el.append(b);
    }
    b.onclick = (ev) => { ev.stopPropagation(); toggleStack(e); };
    b.title = open ? 'Fold the versions back' : `Show all ${e.stack.n} versions`;
    b.replaceChildren(icon('stack'), h('span', {}, e.stack.n));
  }

  function sorter({ key, dir }) {
    const mul = dir === 'asc' ? 1 : -1;
    const num = key === 'mtime' || key === 'size' || key === 'ctime';
    const v = (e) => (key === 'ctime' ? e.ctime || e.mtime : e[key]);
    return (a, b) => {
      const c = num ? v(a) - v(b) : key === 'ext' ? collator.compare(a.ext, b.ext) : 0;
      return (c || collator.compare(a.name, b.name) * (key === 'name' ? 1 : mul)) * mul;
    };
  }

  /** Best-guess shape for files not measured yet: the median of the ~9 measured files just
   *  before it (a folder of refs or pages tends to share a shape). Used until measured, and
   *  kept for good if the tile is shown first (frozen box). */
  function guessAspects(rows) {
    const recent = [];
    for (const e of rows) {
      if (!e.visual) continue;
      if (e.aspect) { recent.push(e.aspect); if (recent.length > 9) recent.shift(); continue; }
      e.guess = recent.length ? [...recent].sort((a, b) => a - b)[recent.length >> 1] : undefined;
    }
  }

  /** Read dimensions for entries (header-only reads in a worker) and feed the layout. */
  async function applyProbe(entries) {
    entries.forEach((e) => { e.probing = true; });
    const res = await window.easel.probe(entries.map((e) => e.path)).catch(() => []);
    entries.forEach((e) => { e.probed = true; });
    let moved = false;
    res.forEach((r, k) => {
      const e = entries[k];
      if (!r.width) return;
      if (r.exact) e.dims = [r.width, r.height];
      const i = items.indexOf(e);
      if (i >= 0) { grid.setAspect(i, r.height / r.width); moved = true; } else e.aspect = r.height / r.width;
    });
  }

  // Dimensions are read in sort order just past the tiles already shown (whose boxes are
  // frozen, see U.Masonry) up to ~4 screens below the view, so tiles usually appear in
  // their real shape; one scrolled to before its answer keeps a guessed box. Results are
  // cached (dims.json): the next visit lays out at once.
  let probing = false;
  function probeAhead() {
    if (probing) return;
    const end = grid.range(0, 4).at(-1) ?? -1;
    const need = [];
    for (let i = Math.max(0, grid.frozenTo + 1); i <= end && need.length < 64; i++) {
      const e = items[i];
      if (e.visual && e.aspect == null && !e.probed && !e.probing) need.push(e);
    }
    if (!need.length) return;
    probing = true;
    applyProbe(need).catch(() => {}).finally(() => { probing = false; probeAhead(); });
  }

  function folderPreview(e) {
    const key = `${e.path}|${e.mtime}`;
    if (!previews.has(key)) {
      const p = window.easel.folderPreview(e.path).catch(() => ({ count: 0, files: [] }))
        .then((r) => { e.count = r.count; p.done = r; return r; }); // .done: result, once known
      previews.set(key, p);
    }
    return previews.get(key);
  }

  function tile(e, i) {
    if (e.header) return h('div', { class: 'sec-head' }, h('span', {}, e.header), h('b', {}, e.count));
    if (e.isDir) {
      const el = folderCard(e);
      el.classList.toggle('selected', sel.has(e));
      return el;
    }
    const el = h('div', { class: `tile${e.visual ? '' : ' noimg'}${sel.has(e) ? ' selected' : ''}`, title: e.name, draggable: 'true', dataset: { path: e.path } });
    el._cancels = [];
    const art = h('div', { class: 'art' });
    if (e.color) art.style.background = e.color; // Pinterest-style placeholder until the thumb fades in
    if (e.visual) {
      const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
      art.append(img);
      el._img = img;
      el._px = thumbPx(e, i);
      el._cancels.push(U.loader.img(img, thumbUrl(e.path, e.mtime, el._px), {
        onLoad: () => grid.setAspect(items.indexOf(e), img.naturalHeight / img.naturalWidth), // index may have moved
        onFail: () => { img.remove(); art.style.background = ''; el.classList.add('noimg'); art.append(icon('file')); },
      }));
    } else {
      // Other files: a picture when there is one (Blender preview, Aseprite frame, Windows'
      // video frame…), else the Explorer icon for the type (Blender, Notepad, PDF reader…).
      const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
      const ico = h('img', { class: 'type-ico', alt: '', draggable: 'false', src: U.iconUrl(e.path, 'large') }); // easel://icon: exempt from the loader
      art.append(ico);
      el._cancels.push(U.loader.img(img, thumbUrl(e.path, e.mtime, thumbPx(e, i)), {
        onLoad: () => { ico.remove(); art.append(img); el.classList.remove('noimg'); el._img = img; },
        onFail: () => img.remove(),
        anchor: art, // img isn't in the page until it loads
      }));
    }
    el.append(art,
      h('div', { class: 'cap' }, h('span', { class: `ext ext-${e.ext}` }, e.ext || 'file'), h('span', { class: 'nm' }, e.name)));
    paintStack(el, e);
    paintDots(el, e);
    return el;
  }

  /** OS drag-out of `e` (plus the rest of the selection when `e` is in it), `e` first so its
   *  thumbnail becomes the drag image. Drops land as copies (Windows never offers move). */
  function dragOut(e, el, ev, paths = sel.has(e) ? items.filter((x) => !x.header && sel.has(x)).map((x) => x.path) : [e.path]) {
    ev.preventDefault();
    paths = withStacks(paths);
    const img = el?._img, shown = img?.complete && img.naturalWidth > 0;
    Tags.setDragging(paths); // a drop on a tag reads the files; this is the fallback
    Incoming.outgoing(paths); // dropped back on the grid: ignored
    window.easel.startDrag([e.path, ...paths.filter((p) => p !== e.path)], shown ? el._px : 0);
  }

  /** Folder card (grid tile or Shelf card): mosaic of its newest images + name bar (the
   *  bar carries the folder's color, so selection outlines stay readable). */
  function folderCard(e) {
    const el = h('div', { class: 'tile folder', title: e.name, draggable: 'true', dataset: { path: e.path } });
    const c = colorOf(e.path);
    if (c) el.dataset.color = c;
    el._cancels = [];
    const mosaic = h('div', { class: 'art mosaic' }, icon('folder'));
    const count = h('span', { class: 'n' }, e.count != null ? e.count : '');
    el.append(h('div', { class: 'fbody' }, mosaic, h('div', { class: 'fname' }, icon('smallFolder'), h('span', { class: 'nm' }, e.name), count)));
    const known = previews.get(`${e.path}|${e.mtime}`)?.done; // seen this session: fill now, no queue
    paintDots(el, e);
    if (known) fillMosaic(known, mosaic, el, count);
    else el._cancels.push(U.loader.add(el, () => folderMosaic(e, mosaic, el, count), 'scan', `📁 ${e.name}`));
    return el;
  }

  // ---------------------------------------------------------------- folder colors (name bar only)
  const COLORS = [['red', 'Red', '#e5534b'], ['orange', 'Orange', '#ef9a4a'], ['yellow', 'Yellow', '#e6c84f'], ['green', 'Green', '#5fb870'], ['blue', 'Blue', '#5b9cf0']];
  const colorKey = (p) => p.replace(/\\$/, '').toLowerCase();
  const colorOf = (p) => app.state.settings.folderColors[colorKey(p)];
  function colorMenu(e) {
    const cur = colorOf(e.path);
    return [{ id: 'color:', label: 'None', type: 'radio', checked: !cur },
      ...COLORS.map(([id, label, swatch]) => ({ id: `color:${id}`, label, swatch, type: 'radio', checked: cur === id }))];
  }
  function setColor(path, c) {
    const k = colorKey(path);
    const m = app.state.settings.folderColors;
    if (c) m[k] = c; else delete m[k];
    app.persist();
    document.querySelectorAll('.tile.folder, .tree button').forEach((el) => { // cards + tree rows
      if (colorKey(el.dataset.path) !== k) return;
      if (c) el.dataset.color = c; else delete el.dataset.color;
    });
  }

  /** Thumbnail long side (device px, bucketed so zooming reuses cache) that fills tile `i`
   *  without upscaling: the img is object-fit: cover, aspect clamped like heightOf.
   *  Capped at 800 = main's master size (each file is read once, smaller sizes scaled from it):
   *  on HiDPI screens max zoom may be a touch soft; full detail is QuickLook's job. */
  const THUMB_STEPS = [400, 600, 800];
  function thumbPx(e, i) {
    const p = grid.pos[i];
    if (!p) return THUMB_STEPS[0];
    const w = Math.min(p.w, grid.colW(MIN_COLS));
    const a = e.aspect || 1;
    const boxH = w * boxAspect(e);
    const imgW = Math.max(w, boxH / a); // cover-scaled image width
    const need = imgW * Math.max(1, a) * (Settings.get('sharpThumbs') ? devicePixelRatio : 1); // Settings › Sharp thumbnails
    return THUMB_STEPS.find((s) => s >= need * 0.9) || THUMB_STEPS.at(-1);
  }

  /** After zoom/resize/aspect changes: swap mounted tiles whose thumb is now too small
   *  for a sharper one (loaded in the background, swapped in without a fade). Never downsizes. */
  function sharpen() {
    for (const [i, el] of grid.mounted) {
      const e = items[i];
      if (!el._img?.isConnected || !e?.visual) continue;
      const px = thumbPx(e, i);
      if (px <= el._px) continue;
      el._px = px;
      const next = h('img', { alt: '', draggable: 'false', decoding: 'async', class: 'swap' });
      el._cancels.push(U.loader.img(next, thumbUrl(e.path, e.mtime, px), {
        anchor: el,
        onLoad: () => { if (el._img.isConnected) { el._img.replaceWith(next); el._img = next; } },
      }));
    }
  }

  /** Fill a folder tile with up to 4 of its newest images (each image is its own loader job). */
  async function folderMosaic(e, mosaic, el, countEl) {
    const r = await folderPreview(e);
    if (el.isConnected) fillMosaic(r, mosaic, el, countEl);
  }
  function fillMosaic({ files, count }, mosaic, el, countEl) {
    countEl.textContent = count;
    files = Tags.visible(files).slice(0, 4);
    if (!files.length) return;
    mosaic.className = `art mosaic n${files.length}`;
    mosaic.replaceChildren(...files.map((f) => {
      const img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
      el._cancels.push(U.loader.img(img, thumbUrl(f.path, f.mtime), { anchor: el }));
      return img;
    }));
  }

  /** Bottom fade = "more below"; hidden at the end. Touches the DOM only when it flips. */
  let fadeOn = false;
  function updateFade() {
    const w = els.gridWrap;
    const on = w.scrollTop + w.clientHeight < w.scrollHeight - 4;
    if (on !== fadeOn) { fadeOn = on; els.gridFade.classList.toggle('off', !on); }
  }

  function renderEmpty() {
    const none = items.length === 0;
    els.libEmpty.hidden = !none;
    if (!none) return;
    const n = listing.entries.length;
    const q = FilterBar.raw();
    if (Tags.filtering() || Types.active()) {
      const what = [Tags.filtering() && 'the picked tags', Types.active() && Types.names().join(' / ')].filter(Boolean).join(' and ');
      els.libEmpty.replaceChildren(h('h2', {}, 'No matching files here'),
        h('p', {}, Tags.deep() ? `Nothing in this folder or its subfolders matches ${what}.` : `Nothing in this folder matches ${what}.`),
        ...(Tags.deep() ? [] : [h('button', { class: 'btn', onclick: () => $('#deepMode [data-deep="1"]').click() }, 'Include subfolders')])); // replaceChildren(null) would print "null"
      return;
    }
    els.libEmpty.replaceChildren(
      h('h2', {}, q ? 'No matches' : folders.length ? 'No files here' : 'Nothing to show here'),
      h('p', {}, q ? 'Try a different filter.' : folders.length && n === folders.length ? 'Only subfolders: see the folder cards under the tree.'
        : n ? `This folder has ${n - folders.length} file${n - folders.length === 1 ? '' : 's'}, but none are images or art files.` : 'This folder is empty.'),
      !q && n > folders.length && !Types.showAll()
        ? h('button', { class: 'btn', onclick: () => Types.setShowAll(true) }, 'Show other files') : '');
  }

  const showInspector = () => {
    const inPanel = Shelf.showsFolders();
    const folder = { path: listing.path, count: items.filter((e) => !e.header).length + (inPanel ? folders.length : 0), preview: folderPreview };
    if (sel.size > 1) Inspector.showMany(sel.list(), folder); else Inspector.show(sel.current() || Shelf.picked(), folder);
  };

  /** A folder card on the Shelf was clicked: it becomes the selection (the grid's clears). */
  function pickFolder(e) {
    if (sel.size) sel.click(-1);
    Shelf.pick(e);
    showInspector();
    renderStatus();
  }

  /** Click semantics: plain = only this, toggle = Ctrl, range = Shift (both = add range). */
  function select(i, { scroll = false, toggle = false, range = false } = {}) {
    if (i < 0) Shelf.pick(null);
    sel.click(i, { toggle, range });
    if (scroll && i >= 0) grid.reveal(i);
  }

  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function renderStatus() {
    const dirs = folders.length;
    const files = items.filter((e) => !e.isDir && !e.header).length;
    const many = sel.size > 1 ? sel.list() : null;
    const e = many ? null : sel.current() || Shelf.picked();
    els.status.replaceChildren(...[ // replaceChildren would print a null as "null"
      h('span', {}, `${plural(files, 'file')}${dirs ? `, ${plural(dirs, 'folder')}` : ''}${Tags.deep() ? scanning ? ' · scanning subfolders…' : ' · with subfolders' : ''}`),
      hiddenN ? h('span', { class: 'st-hidden', title: 'Hidden by Safe mode, the references switch or tags set to hide' }, `${hiddenN} hidden`) : null,
      ...(many ? [h('strong', {}, `${many.length} selected`), h('span', {}, fmtSize(many.reduce((s, x) => s + (x.size || 0), 0)))]
        : e ? [h('strong', {}, e.name), e.isDir ? null : h('span', {}, fmtSize(e.size)), h('span', {}, `Modified ${fmtDateTime(e.mtime)}`)] : []),
    ].filter(Boolean));
  }

  // ---------------------------------------------------------------- bulk actions (selection)
  async function openMany(list) {
    const files = list.filter((e) => !e.isDir);
    if (files.length > 8 && Settings.get('confirmOpenMany') && !(await U.confirm({ message: `Open ${files.length} files?`, ok: 'Open' }))) return;
    files.forEach((e) => openFile(e.path));
  }

  async function transferSel(move, list = sel.list()) {
    if (!list.length) return;
    const dest = await window.easel.pick({ kind: 'folder', title: `${move ? 'Move' : 'Copy'} ${plural(list.length, 'item')} to…`, defaultPath: listing.path });
    if (!dest) return;
    const r = await window.easel.transfer(list.map((e) => e.path), dest, move);
    Tags.move(r.pairs, !move);
    if (move) app.board.relink(r.pairs);
    toast(`${move ? 'Moved' : 'Copied'} ${plural(r.done, 'item')}${r.failed.length ? ` · couldn't ${move ? 'move' : 'copy'}: ${r.failed.join(', ')}` : ''}`);
  }

  async function trashSel(list = sel.list()) {
    if (!list.length) return;
    const dirs = list.filter((e) => e.isDir).length;
    const one = list.length === 1;
    const what = one ? `"${list[0].name}"` : plural(list.length, dirs === list.length ? 'folder' : 'item');
    const detail = !dirs ? (one ? 'It goes to the Recycle Bin.' : 'They go to the Recycle Bin.')
      : one ? 'The folder and everything in it go to the Recycle Bin.'
      : 'They go to the Recycle Bin, folders with everything in them.';
    if (Settings.get('confirmDelete') && !(await U.confirm({ message: `Delete ${what}?`, detail, ok: 'Delete' }))) return;
    const paths = list.map((e) => e.path);
    // Deleting the open folder (or one above it): step out first, the watcher holds it open.
    const inside = (p, d) => { p = p.toLowerCase(); d = d.toLowerCase().replace(/[\\/]+$/, ''); return p === d || p.startsWith(`${d}\\`); };
    const outer = listing && paths.find((d) => inside(listing.path, d));
    if (outer && !(await navigate(dirname(outer)))) return;
    const r = await window.easel.trash(paths);
    const gone = list.filter((e) => !r.failed.includes(e.name)).map((e) => e.path);
    Tags.forget(gone);
    for (const f of app.state.settings.favorites.filter((f) => gone.some((d) => inside(f, d)))) setFavorite(f, false);
    if (r.failed.length) toast(`Couldn't delete: ${r.failed.join(', ')}${dirs ? ' (a file inside may be open in another app)' : ''}`);
  }

  async function openFile(p) {
    const err = await window.easel.open(p);
    if (err) toast(err);
  }
  function activate(i) {
    const e = items[i];
    if (e && !e.header) e.isDir ? navigate(e.path) : openFile(e.path);
  }
  const quickLook = (i) => i >= 0 && QuickLook.open(items, i, (k) => select(k, { scroll: true }));

  function onGridKey(e) {
    if (QuickLook.isOpen()) return;
    const real = items.map((it, i) => (it.header ? -1 : i)).filter((i) => i >= 0);
    const cur = sel.cur;
    const ci = items.indexOf(sel.current());
    let next;
    if (e.key.startsWith('Arrow')) next = cur < 0 ? real[0] : grid.neighbor(cur, e.key);
    else if (e.key === 'Home') next = real[0];
    else if (e.key === 'End') next = real[real.length - 1];
    else if (e.key === 'Enter') { if (sel.size > 1) openMany(sel.list()); else activate(ci); }
    else if (e.key === ' ') { if (items[ci]?.visual) quickLook(ci); }
    else if (e.key === 'Backspace') up();
    else if (e.key === 'Delete') { if (sel.size) trashSel(); else if (Shelf.picked()) trashSel([Shelf.picked()]); }
    else if (e.key === 'Escape') select(-1);
    else if (e.ctrlKey && e.key.toLowerCase() === 'a') sel.all();
    else return;
    e.preventDefault(); // also stops the document handler from re-handling this key
    if (next != null) select(next, { scroll: true, range: e.shiftKey });
  }

  // ---------------------------------------------------------------- menus
  function commissionSubmenu() {
    const cards = app.board.cards();
    if (!cards.length) return [{ id: 'noop', label: 'No commissions yet', enabled: false }];
    return cards.map((c) => ({ id: `link:${c.id}`, label: c.client ? `${c.title} — ${c.client}` : c.title }));
  }

  async function handleCommon(id, e) {
    if (id === 'new-card') app.board.newFromPath(e.path);
    else if (id?.startsWith('link:')) app.board.linkPath(id.slice(5), e.path);
    else if (id === 'copy') { await navigator.clipboard.writeText(e.path); toast('Path copied'); }
  }

  async function itemMenu(e) {
    const fav = isFav(e.path);
    const list = sel.has(e) ? sel.list() : [e]; // Shelf cards aren't in the grid selection
    const id = await window.easel.menu([
      { id: 'open', label: e.isDir ? 'Open' : 'Open in default app' },
      e.visual && { id: 'ql', label: 'Quick look  (Space)' },
      { id: 'reveal', label: 'Show in Explorer' },
      forPureRef(e) && { id: 'pureref', label: 'Open in PureRef' },
      { id: 'ref', label: Tags.isRef(e.path) ? 'Unmark as reference' : 'Mark as reference' },
      { label: 'Tags', submenu: tagSubmenu(list) },
      { type: 'separator' },
      { id: 'rename', label: 'Rename  (F2)' },
      { id: 'group', label: 'Group into new folder  (Ctrl+G)' },
      { id: 'copyto', label: 'Copy to…' },
      { id: 'moveto', label: 'Move to…' },
      { id: 'trash', label: 'Delete  (Del)' },
      { type: 'separator' },
      { id: 'new-card', label: `New commission from this ${e.isDir ? 'folder' : 'file'}` },
      { label: 'Link to commission', submenu: commissionSubmenu() },
      { type: 'separator' },
      e.isDir && { label: 'Color', submenu: colorMenu(e) },
      e.isDir && { id: 'fav', label: fav ? 'Remove from favorites' : 'Add to favorites' },
      { id: 'copy', label: 'Copy path' },
    ].filter(Boolean));
    if (id === 'open') e.isDir ? navigate(e.path) : openFile(e.path);
    else if (id === 'ql') quickLook(items.indexOf(e));
    else if (id === 'reveal') window.easel.reveal(e.path);
    else if (id === 'pureref') openInPureRef([e]);
    else if (id === 'ref') markRefs(list, !Tags.isRef(e.path));
    else if (id?.startsWith('tag')) tagFromMenu(id, list);
    else if (id === 'rename') renameItem(e);
    else if (id === 'group') groupItems(list);
    else if (id === 'copyto' || id === 'moveto') transferSel(id === 'moveto', list);
    else if (id === 'trash') trashSel(list);
    else if (id === 'fav') setFavorite(e.path, !fav);
    else if (id?.startsWith('color:')) setColor(e.path, id.slice(6));
    else handleCommon(id, e);
  }

  /** F2: rename one file or folder (a folded stack: only its cover). */
  async function renameItem(e) {
    if (!e || e.header) return;
    const to = await Rename.run(e);
    els.gridWrap.focus();
    if (to) { app.board.relink([[e.path, to]]); autoRefs([to]); arrived([to]); }
  }

  /** Open the selected images on a new PureRef board (PureRef lays them out; you save it).
   *  Art files (clip, psd…) and folders are skipped: PureRef can't read them. */
  /** Tag the items (folded stacks: all versions) as references, or untag them. */
  function markRefs(list, on) {
    const paths = withStacks(list.map((e) => e.path));
    Tags.markRef(paths, on);
    if (on) toast(`Marked ${plural(list.length, 'item')} as reference${Tags.hideRefs() ? ' · hidden (the picture switch in the toolbar shows them)' : ''}`);
    else toast(`${plural(list.length, 'item')} no longer marked as reference`);
  }

  const forPureRef = (e) => !e.isDir && /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(e.name);
  async function openInPureRef(list = sel.list()) {
    const files = list.filter((e) => !e.isDir && !e.header);
    if (!files.length) return toast('Select some images first');
    let r;
    try { r = await window.easel.pureref(files.map((e) => e.path)); } catch { return toast('Folio was updated: close it fully and open it again'); }
    if (r.error === 'missing') return toast("Couldn't find PureRef. Is it installed?");
    if (r.error === 'none') return toast("PureRef can only open images (png, jpg, webp, gif…), not art files");
    toast(`Opening ${plural(r.opened, 'image')} in PureRef${r.skipped.length ? ` · skipped ${plural(r.skipped.length, 'file')} it can't open` : ''}`);
  }

  /** F2 with several selected: name + number each item in grid order; a stack (folded or not)
   *  renames all its versions so they stay stacked. */
  async function batchRename(list = sel.list()) {
    list = list.filter((e) => e && !e.header);
    if (list.length < 2) return renameItem(list[0]);
    const at = new Map(items.map((x, i) => [x, i]));
    list.sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0));
    const covers = new Map(items.filter((x) => x.stack).map((x) => [x.stack.key, x]));
    const done = new Set(), groups = [];
    for (const e of list) {
      const cover = e.stackOf ? covers.get(e.stackOf) : e; // a selected version stands for its stack
      if (!cover || done.has(cover)) continue;
      done.add(cover);
      const key = cover.stack?.key;
      groups.push({ files: cover.stack ? [cover, ...cover.stack.rest] : [cover], root: key ? key.slice(key.indexOf('|') + 1).replace(/#seq$/, '') : null });
    }
    if (groups.length < 2 && groups[0]?.files.length === 1) return renameItem(groups[0].files[0]);
    const pairs = await BatchRename.run(groups);
    els.gridWrap.focus();
    if (pairs?.length) { app.board.relink(pairs); autoRefs(pairs.map(([, to]) => to)); arrived(pairs.map(([, to]) => to)); }
  }

  /** Ctrl+G: move the items (folded stacks with all their versions) into a new folder here,
   *  then name it. */
  async function groupItems(list = sel.list()) {
    if (!list.length || !listing) return;
    const dir = listing.path;
    const r = await window.easel.group(withStacks(list.map((e) => e.path)), dir).catch(() => null);
    if (!r) return toast("Couldn't create a folder here");
    Tags.move(r.pairs);
    app.board.relink(r.pairs);
    if (r.failed.length) toast(`Couldn't move ${r.failed.join(', ')} (open in another app?)`);
    const to = await Rename.run({ path: r.folder, name: basename(r.folder), isDir: true });
    els.gridWrap.focus();
    if (to) app.board.relink([[r.folder, to]]);
    arrived([to || r.folder]);
  }

  /** "Tags ▸" in the item menus: a checkbox per tag (checked = all of `list` has it) + the picker. */
  function tagSubmenu(list) {
    const paths = list.map((x) => x.path);
    return [
      ...Tags.list().map((t, i) => ({ id: `tag:${i}`, label: `${t.name}${i < 9 ? `  (${i + 1})` : ''}`, swatch: t.color, type: 'checkbox', checked: paths.every((p) => Tags.tagsOf(p).includes(t.name)) })),
      Tags.list().length ? { type: 'separator' } : null,
      { id: 'tagpick', label: 'Edit tags…  (T)' },
    ].filter(Boolean);
  }
  function tagFromMenu(id, list) {
    const paths = withStacks(list.map((x) => x.path));
    if (id === 'tagpick') return TagPick.open(paths, sel.has(list[0]) ? tileEl(list[0]) : null);
    const t = Tags.list()[Number(id.slice(4))];
    if (t) flipTag(paths, t);
  }
  function flipTag(paths, t) {
    const added = Tags.flip(paths, t.name);
    toast(`${added ? 'Tagged' : 'Untagged'} ${plural(paths.length, 'item')} "${t.name}"`);
  }
  const tileEl = (e) => { const i = items.indexOf(e); return i >= 0 ? grid.mounted.get(i) : null; };
  /** Paths the keyboard acts on: grid selection, else the picked Shelf card. */
  const keyPaths = () => (sel.size ? withStacks(sel.list().map((x) => x.path)) : Shelf.picked() ? [Shelf.picked().path] : []);

  async function multiMenu() {
    const list = sel.list();
    const files = list.filter((e) => !e.isDir).length;
    const id = await window.easel.menu([
      files && { id: 'open', label: `Open ${plural(files, 'file')}` },
      { id: 'reveal', label: 'Show in Explorer' },
      { id: 'ref', label: list.every((x) => Tags.isRef(x.path)) ? `Unmark ${plural(list.length, 'item')} as reference` : `Mark ${plural(list.length, 'item')} as reference` },
      list.some(forPureRef) && { id: 'pureref', label: `Open ${plural(list.filter(forPureRef).length, 'image')} in PureRef` },
      { label: 'Tags', submenu: tagSubmenu(list) },
      { type: 'separator' },
      { id: 'rename', label: `Rename ${plural(list.length, 'item')}…  (F2)` },
      { id: 'group', label: `Group ${plural(list.length, 'item')} into new folder  (Ctrl+G)` },
      { id: 'copyto', label: `Copy ${plural(list.length, 'item')} to…` },
      { id: 'moveto', label: `Move ${plural(list.length, 'item')} to…` },
      { id: 'trash', label: `Delete ${plural(list.length, 'item')}  (Del)` },
      { type: 'separator' },
      { id: 'copy', label: 'Copy paths' },
    ].filter(Boolean));
    if (id === 'open') openMany(list);
    else if (id === 'reveal') window.easel.reveal(list[0].path);
    else if (id === 'pureref') openInPureRef(list);
    else if (id === 'ref') markRefs(list, !list.every((x) => Tags.isRef(x.path)));
    else if (id?.startsWith('tag')) tagFromMenu(id, list);
    else if (id === 'group') groupItems(list);
    else if (id === 'rename') batchRename(list);
    else if (id === 'copyto' || id === 'moveto') transferSel(id === 'moveto');
    else if (id === 'trash') trashSel();
    else if (id === 'copy') { await navigator.clipboard.writeText(list.map((e) => e.path).join('\r\n')); toast(`${plural(list.length, 'path')} copied`); }
  }

  async function folderMenu() {
    if (!listing) return;
    const id = await window.easel.menu([
      { id: 'refresh', label: 'Refresh  (F5)' }, { id: 'explorer', label: 'Open folder in Explorer' }, { type: 'separator' },
      { id: 'new-card', label: 'New commission from this folder' },
      { label: 'Link this folder to commission', submenu: commissionSubmenu() }, { type: 'separator' },
      { id: 'paste', label: 'Paste  (Ctrl+V)' },
      { id: 'copy', label: 'Copy path' }, { type: 'separator' },
      { id: 'trash', label: 'Delete this folder', enabled: dirname(listing.path) !== listing.path },
    ]);
    if (id === 'refresh') reload();
    else if (id === 'trash') trashSel([{ path: listing.path, name: basename(listing.path), isDir: true }]);
    else if (id === 'paste') { els.gridWrap.focus(); window.easel.paste(); }
    else if (id === 'explorer') window.easel.open(listing.path);
    else handleCommon(id, { path: listing.path, isDir: true });
  }

  const typing = () => document.activeElement?.matches?.('input, textarea, select') || !!document.querySelector('dialog[open]');

  /** Global keys while the Library is visible. */
  function onKey(e) {
    if (QuickLook.key(e, openFile)) return;
    if (e.altKey && e.key === 'ArrowLeft') { back(); e.preventDefault(); }
    else if (e.altKey && e.key === 'ArrowRight') { forward(); e.preventDefault(); }
    else if (e.key === 'F5') { previews.clear(); deep = null; reload(); e.preventDefault(); }
    else if (!e.ctrlKey && !e.altKey && !typing() && e.key.toLowerCase() === 'i') { Inspector.toggle(); e.preventDefault(); }
    else if (e.key === 'Delete' && !typing() && !e.defaultPrevented) { if (sel.size) trashSel(); else if (Shelf.picked()) trashSel([Shelf.picked()]); e.preventDefault(); }
    else if (e.key === 'F2' && !typing()) { if (sel.size > 1) batchRename(); else if (sel.size === 1) renameItem(sel.current()); else if (Shelf.picked()) renameItem(Shelf.picked()); e.preventDefault(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'g' && !typing()) { if (sel.size) groupItems(); e.preventDefault(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'f') { FilterBar.focus(); e.preventDefault(); }
    else if (!e.ctrlKey && !e.altKey && !typing() && !TagPick.isOpen() && e.key.toLowerCase() === 't') {
      const paths = keyPaths();
      if (paths.length) { TagPick.open(paths, sel.size ? tileEl(sel.current()) : null); e.preventDefault(); }
    } else if (!e.ctrlKey && !e.altKey && !typing() && /^[1-9]$/.test(e.key)) {
      const paths = keyPaths(), t = Tags.list()[Number(e.key) - 1];
      if (paths.length && t) { flipTag(paths, t); e.preventDefault(); }
    }
  }

  return { init, navigate, reload, onKey, focus: () => els.gridWrap?.focus() };
})();
