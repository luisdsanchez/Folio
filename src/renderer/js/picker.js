'use strict';
/* U.pick: Folio's own mini file browser (instead of the Windows dialog), opened over the
   commission editor. Favorites + drives on the side, breadcrumbs, a thumbnail grid.
     mode 'file'   → visual files (click = select, double-click = pick)
     mode 'folder' → click a folder to select it (double-click opens it), or link the open folder;
                     files are shown dimmed for context
   A search box filters what's shown by name (pur mode: subfolder paths too). File mode also
   offers "Link this folder" (a commission can be a whole folder), and chips under the bar
   filter by file type (.clip …) and by the Library's tags (both picker-local, any-of each).
     mode 'pur'    → PureRef boards
   Resolves the chosen path, or null when cancelled. */

(() => {
  const { h, icon, thumbUrl, iconUrl, basename, dirname, collator } = window.U;
  const TITLES = { file: 'Link artwork', folder: 'Link a commission folder', pur: 'Link a PureRef board' };

  let dlg = null;
  let els = {};
  let st = null; // { mode, dir, sel, resolve, seq, settings }

  function build() {
    els = {
      title: h('h2', {}),
      only: h('span', { class: 'pk-only', hidden: true }, 'PureRef boards in this folder + all subfolders'),
      up: h('button', { type: 'button', class: 'icon-btn', title: 'Up one folder', 'aria-label': 'Up one folder', html: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>' }),
      crumbs: h('div', { class: 'crumbs' }),
      side: h('div', { class: 'pk-side' }),
      grid: h('div', { class: 'pk-grid', tabindex: '-1' }),
      info: h('div', { class: 'pk-info' }),
      ok: h('button', { type: 'button', class: 'btn primary' }),
      useDir: h('button', { type: 'button', class: 'btn ghost', title: 'Link the folder that is open here instead of one file' }, 'Link this folder'),
      search: h('input', { type: 'search', class: 'pk-search', placeholder: 'Search this folder', 'aria-label': 'Search' }),
      chips: h('div', { class: 'pk-chips', hidden: true }),
    };
    els.useDir.onclick = () => finish(st.dir);
    els.search.oninput = filter;
    els.search.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && els.search.value) { e.preventDefault(); els.search.value = ''; filter(); }
    };
    els.up.onclick = () => { const p = dirname(st.dir); if (p !== st.dir) go(p); };
    els.ok.onclick = () => finish(st.mode === 'folder' ? st.sel || st.dir : st.sel);
    const close = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => finish(null), html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' });
    dlg = h('dialog', { class: 'picker', 'aria-label': 'Pick a file' },
      h('div', { class: 'dlg-head' }, els.title, close),
      h('div', { class: 'pk-body' }, els.side,
        h('div', { class: 'pk-main' }, h('div', { class: 'pk-nav' }, els.up, els.crumbs, els.only, els.search), els.chips, els.grid)),
      h('div', { class: 'dlg-foot' }, els.info, h('div', { class: 'spacer' }), els.useDir,
        h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'), els.ok));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); }); // Esc
    document.body.append(dlg);
  }

  function finish(p) {
    if (!st) return;
    const { resolve } = st;
    st = null;
    dlg.close();
    els.grid.replaceChildren(); // unmounts tiles: their loader jobs drop
    resolve(p || null);
  }

  async function side() {
    const favs = st.settings?.favorites || [];
    const drives = await window.easel.drives();
    const btn = (p, label, ic) => h('button', { type: 'button', class: st.dir === p ? 'active' : '', title: p, onclick: () => go(p) }, icon(ic), h('span', {}, label));
    els.side.replaceChildren(
      favs.length ? h('h3', {}, 'Favorites') : null,
      ...favs.map((p) => btn(p, basename(p), 'star')),
      h('h3', {}, 'Drives'),
      ...drives.map((d) => btn(d, d.replace(/\\$/, ''), 'drive')));
  }

  function crumbs(dir) {
    const parts = [];
    for (let p = dir; ; p = dirname(p)) { parts.unshift(p); if (dirname(p) === p) break; }
    els.crumbs.replaceChildren(...parts.flatMap((p, i) => [
      i ? h('span', { class: 'sep' }, '›') : null,
      h('button', { type: 'button', onclick: () => go(p) }, i ? basename(p) : p.replace(/\\$/, '')),
    ].filter(Boolean)));
  }

  /** Subfolder a deep (pur mode) result lives in, relative to the open folder. */
  const sub = (e) => {
    const d = dirname(e.path);
    return d.toLowerCase() === st.dir.toLowerCase() ? '' : d.slice(st.dir.replace(/\\$/, '').length + 1);
  };

  const wanted = (e) => (st.mode === 'pur' ? e.ext === 'pur' : e.visual);

  async function go(dir) {
    const seq = ++st.seq;
    let listing;
    try {
      listing = await window.easel.listDir(dir);
      if (st?.mode === 'pur') { // boards anywhere below: no folders to click through
        els.grid.replaceChildren(h('p', { class: 'pk-empty' }, 'Looking for PureRef boards…'));
        listing.entries = listing.entries.concat((await window.easel.listDeep(dir)).entries);
      }
    } catch {
      if (seq === st?.seq) U.toast(`Can't open ${dir}`);
      return;
    }
    if (!st || seq !== st.seq) return;
    st.dir = dir;
    st.sel = null;
    els.search.value = '';
    crumbs(dir);
    side();
    els.up.disabled = dirname(dir) === dir;

    const hidden = (p) => window.Tags?.isHidden?.(p);
    const dirs = st.mode === 'pur' ? [] : listing.entries.filter((e) => e.isDir).sort((a, b) => collator.compare(a.name, b.name));
    const files = listing.entries.filter((e) => !e.isDir && wanted(e)).sort((a, b) => b.mtime - a.mtime); // newest first
    // Folders: compact rows on top (navigation); files: thumbnails below.
    els.grid.replaceChildren(
      ...(dirs.length ? [h('div', { class: 'pk-dirs' }, dirs.map((e) => tile(e)))] : []),
      ...files.map((e) => tile(e, hidden(e.path))));
    if (!dirs.length && !files.length) els.grid.append(h('p', { class: 'pk-empty' }, st.mode === 'pur' ? 'No PureRef boards in this folder or its subfolders' : 'Nothing here'));
    els.grid.scrollTop = 0; // new folder → top (the one allowed bare scroll)
    chips(files);
    update();
  }

  function tile(e, blur) {
    const art = h('div', { class: 'pk-art' });
    if (e.isDir) { /* row, no art */ } else if (e.visual) {
      const img = h('img', { alt: '', draggable: 'false', class: blur ? 'nsfw-blur' : null });
      art.append(img);
      U.loader.img(img, thumbUrl(e.path, e.mtime, 200), { anchor: art, onFail: () => img.replaceWith(h('img', { class: 'ico', src: iconUrl(e.path), alt: '' })) });
    } else { art.classList.add('icon'); art.append(h('img', { class: 'ico', src: iconUrl(e.path), alt: '' })); }
    const inert = !e.isDir && st.mode === 'folder';
    const el = e.isDir
      ? h('button', { type: 'button', class: 'pk-dir', title: e.name }, icon('smallFolder'), h('span', {}, e.name))
      : h('button', { type: 'button', class: `pk-tile${inert ? ' inert' : ''}`, title: e.path }, art, h('span', { class: 'pk-name' }, e.name),
        sub(e) ? h('span', { class: 'pk-sub' }, sub(e)) : null);
    el.dataset.q = `${e.name} ${e.isDir ? '' : sub(e)}`.toLowerCase();
    if (!e.isDir) { el.dataset.ext = ext(e); el._tags = tagsOf(e.path); }
    if (e.isDir && st.mode === 'folder') { // select; double-click opens
      el.onclick = () => pickEl(el, e.path);
      el.ondblclick = () => go(e.path);
    } else if (e.isDir) el.onclick = () => go(e.path);
    else if (!inert) {
      el.onclick = () => pickEl(el, e.path);
      el.ondblclick = () => finish(e.path);
    }
    return el;
  }

  function pickEl(el, p) {
    st.sel = p;
    els.grid.querySelectorAll('.sel').forEach((t) => t.classList.remove('sel'));
    el.classList.add('sel');
    update();
  }

  const ALIAS = { jpeg: 'jpg', tif: 'tiff' };
  const ext = (e) => ALIAS[e.ext] || e.ext || '';
  const tagsOf = (p) => (window.Tags?.tagsFor ? window.Tags.tagsFor(p) : new Set());

  /** File mode: a chip per type and per tag found on the files here; picks are any-of within
   *  each group, both groups AND the search words. */
  function chips(files) {
    st.types = new Set(); st.tags = new Set();
    if (st.mode !== 'file' || !files.length) { els.chips.hidden = true; return; }
    const types = {}, tags = {};
    for (const e of files) {
      types[ext(e)] = (types[ext(e)] || 0) + 1;
      for (const t of tagsOf(e.path)) tags[t] = (tags[t] || 0) + 1;
    }
    const tagList = (window.Tags?.list?.() || []).filter((t) => tags[t.name]);
    const typeKeys = Object.keys(types).sort((a, b) => types[b] - types[a]);
    if (typeKeys.length < 2 && !tagList.length) { els.chips.hidden = true; return; }
    const chip = (label, n, set, key, color) => {
      const b = h('button', { type: 'button', class: 'type-chip', style: color ? `--c:${color}` : null }, color ? h('i', { class: 'dot' }) : null, label, h('b', {}, String(n)));
      b.onclick = () => { if (set.has(key)) set.delete(key); else set.add(key); b.classList.toggle('active', set.has(key)); filter(); };
      return b;
    };
    els.chips.replaceChildren(
      ...typeKeys.map((x) => chip(`.${x}`, types[x], st.types, x)),
      ...tagList.map((t) => chip(t.name, tags[t.name], st.tags, t.name, t.color)));
    els.chips.hidden = false;
  }

  /** Search box: hide tiles whose name (pur mode: + subfolder) doesn't contain every word. */
  function filter() {
    const words = els.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const el of els.grid.querySelectorAll('[data-q]')) {
      const ok = words.every((w) => el.dataset.q.includes(w))
        && (!st.types?.size || !el.dataset.ext || st.types.has(el.dataset.ext))
        && (!st.tags?.size || !el._tags || [...st.tags].some((t) => el._tags.has(t)))
        && (!(st.types?.size || st.tags?.size) || !!el.dataset.ext); // a type/tag pick hides folder rows
      el.hidden = !ok;
      if (ok) shown++;
    }
    const dirs = els.grid.querySelector('.pk-dirs');
    if (dirs) dirs.hidden = ![...dirs.children].some((c) => !c.hidden);
    let none = els.grid.querySelector('.pk-none');
    if (!shown && (words.length || st.types?.size || st.tags?.size)) {
      if (!none) els.grid.append(none = h('p', { class: 'pk-empty pk-none' }));
      none.textContent = words.length ? `Nothing here matches “${els.search.value.trim()}”` : 'Nothing here matches the picked chips';
    } else none?.remove();
  }

  function update() {
    els.useDir.hidden = st.mode !== 'file';
    if (st.mode === 'folder') {
      els.ok.textContent = st.sel ? `Link “${basename(st.sel)}”` : 'Link this folder';
      els.ok.disabled = false;
      els.info.textContent = st.sel ? 'Double-click a folder to open it' : st.dir;
    } else {
      els.ok.textContent = st.mode === 'pur' ? 'Link board' : 'Link file';
      els.ok.disabled = !st.sel;
      els.info.textContent = st.sel ? basename(st.sel) : st.mode === 'pur' ? 'Pick a .pur board' : 'Pick an artwork file (double-click to link)';
    }
  }

  /** → Promise<path | null> */
  U.pick = async ({ mode = 'file', start, settings } = {}) => {
    if (!dlg) build();
    if (st) finish(null);
    const s = settings;
    let dir = start || s?.lastFolder || s?.favorites?.[0];
    if (!dir) dir = (await window.easel.home()).pictures || 'C:\\';
    const done = new Promise((resolve) => { st = { mode, dir, sel: null, resolve, seq: 0, settings }; });
    els.title.textContent = TITLES[mode];
    els.only.hidden = mode !== 'pur';
    els.search.placeholder = mode === 'pur' ? 'Search boards' : 'Search this folder';
    els.grid.className = `pk-grid mode-${mode}`;
    dlg.showModal();
    els.search.focus(); // type to filter right away
    go(dir);
    return done;
  };
})();
