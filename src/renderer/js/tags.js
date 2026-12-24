'use strict';
/* Tags: data (state.tags, keyed by lowercased path) + filter state; the chips live on the Library
 * toolbar (js/quickbar.js). Left click = only these (picked), right click = hide these (excluded,
 * works like Safe mode: isHidden) → off; both session only.
 * Safe mode (eye in the top bar, settings.safe): files with a tag marked `hide` (or under a
 * folder with one) vanish everywhere. Reference tags (`ref`) work the same way with their own
 * switch (#btnRefs, settings.hideRefs, default on) and never blur Board cards (isUnsafe = Safe
 * mode only). isHidden()/visible() are the checks for both, ver() bumps on change.
 * Tag files by dropping them on a tag chip; Any/All for several picks; the folder toggle shows
 * this folder only or all its subfolders too. Library owns the grid: it hears changed(kind),
 * kind = 'filter' (picked tags / match / deep changed) or 'data' (assignments changed). */

window.Tags = (() => {
  const { $, h, icon, toast } = U;
  const COLORS = ['#5b9cf0', '#5fb870', '#e6c84f', '#ef9a4a', '#e5534b', '#c77dde', '#4fc1c9', '#a8a29a'];
  const COLOR_NAMES = ['Blue', 'Green', 'Yellow', 'Orange', 'Red', 'Purple', 'Teal', 'Gray'];
  let app, data, changed = () => {};
  const picked = new Set(); // "only these" (session only)
  const excluded = new Set(); // "hide these" (session only)
  let hideSet = { v: -1, s: null };
  let hideVer = 0; // bumps when what's hidden changes (safe toggled, hide tags (re)assigned)
  let dragging = null; // paths of an in-app drag (fallback when the drop carries no files)
  const els = {};

  const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 8.5 4.2 9.5 7-.4 1.1-1.2 2.5-2.4 3.7M6.6 6.6C4.6 7.9 3.1 9.9 2.5 12c1 2.8 4.5 7 9.5 7 1.9 0 3.6-.6 5-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const REF_ICON = '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 16l5-5 4 4 3-3 5 5"/><circle cx="15.5" cy="9.5" r="1.5"/></svg>';
  const key = (p) => p.replace(/\\$/, '').toLowerCase();
  const tagOf = (name) => data.list.find((t) => t.name === name);

  /** Runs first (app.js), so the Board's previews know Safe mode; Library listens via listen(). */
  function init(appRef) {
    app = appRef;
    data = app.state.tags;
    // Tags named "reference" made before the references switch existed (often set to "Hide in
    // Safe mode" as a stand-in) become reference tags, controlled by the Refs pill alone. Once.
    if (!app.state.settings.refTagsMigrated) {
      for (const t of data.list) if (/^ref(erence)?s?$/i.test(t.name) && t.ref === undefined) { t.ref = true; delete t.hide; }
      app.state.settings.refTagsMigrated = true;
      app.persist();
    }
    for (const id of ['deepMode', 'btnSafe', 'btnRefs']) els[id] = $(`#${id}`);
    els.btnSafe.onclick = () => setSafe(!safe());
    els.btnRefs.onclick = () => setHideRefs(!hideRefs());
    els.deepMode.onclick = (e) => {
      const d = e.target.closest('button')?.dataset.deep;
      if (d == null || (d === '1') === !!app.state.settings.deep) return;
      setDeep(d === '1');
      changed('filter');
    };
    renderSegs();
    renderSafe();
    render();
  }

  // ---------------------------------------------------------------- data
  const tagsOf = (p) => data.files[key(p)]?.t || [];
  function add(paths, name) {
    let n = 0;
    for (const p of paths) {
      const rec = (data.files[key(p)] ??= { p, t: [] });
      if (!rec.t.includes(name)) { rec.t.push(name); n++; }
    }
    if (n) commit(hides(tagOf(name)));
    return n;
  }
  function remove(paths, name) {
    for (const p of paths) {
      const k = key(p), rec = data.files[k];
      if (!rec) continue;
      rec.t = rec.t.filter((t) => t !== name);
      if (!rec.t.length) delete data.files[k];
    }
    commit(hides(tagOf(name)));
  }
  /** Files/folders moved or copied ([from, to] pairs): their tags (and those of everything
   *  under a moved folder) follow. */
  function move(pairs, copy = false) {
    // Read every old record before writing: a batch rename can swap names (01 ↔ 02).
    const moves = [];
    for (const [from, to] of pairs) {
      const f = key(from);
      for (const [k, rec] of Object.entries(data.files)) {
        if (k !== f && !k.startsWith(`${f}\\`)) continue;
        moves.push([k, to + rec.p.slice(from.replace(/\\$/, '').length), [...rec.t]]);
      }
    }
    if (!copy) for (const [k] of moves) delete data.files[k];
    for (const [, np, t] of moves) data.files[key(np)] = { p: np, t };
    if (moves.length) commit(true);
  }
  function forget(paths) {
    let hit = false;
    for (const p of paths) {
      const f = key(p);
      for (const k of Object.keys(data.files)) if (k === f || k.startsWith(`${f}\\`)) { delete data.files[k]; hit = true; }
    }
    if (hit) commit(true);
  }
  const hasAny = (p) => { const f = key(p); return Object.keys(data.files).some((k) => k === f || k.startsWith(`${f}\\`)); };
  /** Tagged paths below `dir` whose own tags match the filter → [{ p, direct }] (direct = right
   *  in `dir`). The filtered views fetch these (and walk the folders among them) instead of
   *  walking everything. */
  function taggedUnder(dir) {
    const f = `${key(dir)}\\`;
    return Object.entries(data.files)
      .filter(([k, rec]) => k.startsWith(f) && matchTags(rec.t))
      .map(([k, rec]) => ({ p: rec.p, direct: !k.slice(f.length).includes('\\') }));
  }

  const hides = (t) => !!(t?.hide || t?.ref);
  function commit(hiding = false) { app.persist(); if (hiding) hideVer++; render(); changed('data'); }

  // ---------------------------------------------------------------- safe mode
  const safe = () => !!app.state.settings.safe;
  function setSafe(on) { setSwitch('safe', on, 'hide'); }
  const hideRefs = () => app.state.settings.hideRefs !== false;
  function setHideRefs(on) { setSwitch('hideRefs', on, 'ref'); }
  /** Turning a switch on also drops "only these" picks of the tags it now hides (their chips go to hidden). */
  function setSwitch(key, on, flag) {
    app.state.settings[key] = on;
    let unpicked = false;
    if (on) for (const t of data.list) if (t[flag] && picked.delete(t.name)) unpicked = true;
    app.persist();
    hideVer++;
    renderSafe();
    render();
    changed('safe');
    if (unpicked) changed('filter');
  }
  /** Anything hidden right now (Safe mode, references and/or tags set to hide)? */
  const hiding = () => safe() || hideRefs() || excluded.size > 0;
  /** The path or one of its folders carries a tag in `names`. */
  function under(p, names) {
    if (!names.size) return false;
    for (let k = key(p); ; k = k.slice(0, k.lastIndexOf('\\'))) {
      if (data.files[k]?.t.some((t) => names.has(t))) return true;
      if (!k.includes('\\')) return false;
    }
  }
  function sets() {
    if (hideSet.v !== hideVer) {
      hideSet = { v: hideVer, safe: new Set(data.list.filter((t) => t.hide).map((t) => t.name)), ref: new Set(data.list.filter((t) => t.ref).map((t) => t.name)) };
    }
    return hideSet;
  }
  /** Hidden by Safe mode only (Board blurs these). */
  const isUnsafe = (p) => !!p && safe() && under(p, sets().safe);
  /** Hidden from the Library: Safe mode, a reference while references are hidden, or a tag set to hide. */
  const isHidden = (p) => !!p && (isUnsafe(p) || (hideRefs() && under(p, sets().ref)) || under(p, excluded));
  const visible = (files) => (hiding() ? files.filter((f) => !isHidden(f.path)) : files);
  function renderSafe() {
    const on = safe();
    els.btnSafe.setAttribute('aria-pressed', String(on));
    els.btnSafe.title = on ? 'Safe mode on: files with hidden tags are hidden (click to show them)' : 'Safe mode: hide files with tags marked "Hide in Safe mode"';
    const r = hideRefs();
    els.btnRefs.setAttribute('aria-pressed', String(r));
    els.btnRefs.title = r ? 'References hidden: files tagged as reference are hidden (click to show them)' : 'References shown (click to hide files tagged as reference)';
  }

  /** Tag (or untag) files as references: the first reference tag, made ("reference") if none. */
  function markRef(paths, on = true) {
    let t = data.list.find((x) => x.ref);
    if (!on) { for (const r of data.list.filter((x) => x.ref)) remove(paths, r.name); return 0; }
    if (!t) {
      t = data.list.find((x) => /^ref(erence)?s?$/i.test(x.name));
      if (t) t.ref = true;
      else data.list.push(t = { name: 'reference', color: COLORS[7], ref: true });
    }
    return add(paths, t.name) || (commit(true), 0);
  }
  const isRef = (p) => !!p && under(p, sets().ref);
  /** A name that says it's a reference: ref, refs, refe(s), reference(s), referencia(s) as a word
   *  of its own ("soojinx ref 01.png", "Refs", "pose_reference") — not "prefix", "refined". */
  const REF_NAME = /(?<![a-z])(refs?|refes?|references?|referencias?)(?![a-z])/i;
  const looksRef = (p) => REF_NAME.test(p.replace(/[\\/]+$/, '').split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));
  /** Renamed or new files/folders whose name says "ref" get the reference tag (never removed). */
  function autoRef(paths) {
    if (!Settings.get('autoRef')) return 0; // Settings › Tag references by name
    const hits = paths.filter((p) => p && looksRef(p) && !isRef(p));
    if (hits.length) markRef(hits);
    return hits.length;
  }

  // ---------------------------------------------------------------- filter
  const filtering = () => picked.size > 0;
  function matchTags(t) {
    if (!picked.size) return true;
    return app.state.settings.tagMatch === 'all' ? [...picked].every((x) => t.includes(x)) : t.some((x) => picked.has(x));
  }
  /** A file matches through its own tags or any of its folders' (a tagged folder = all of it). */
  function match(e) {
    const t = [];
    for (let k = key(e.path); ; k = k.slice(0, k.lastIndexOf('\\'))) {
      const rec = data.files[k];
      if (rec) t.push(...rec.t);
      if (!k.includes('\\')) break;
    }
    return matchTags(t);
  }
  const deep = () => !!app.state.settings.deep;
  function setDeep(on) { app.state.settings.deep = !!on; app.persist(); renderSegs(); } // caller reports the change
  function setMatch(m) {
    if (!m || m === app.state.settings.tagMatch) return;
    app.state.settings.tagMatch = m; app.persist(); renderSegs();
    if (picked.size > 1) changed('filter');
  }
  /** Saved views: set the picks without reporting (the caller refreshes once). */
  function setPicked(names) { picked.clear(); for (const n of names) if (tagOf(n)) picked.add(n); render(); }
  /** Own + inherited (folders above) tag names of a path. */
  function tagsFor(p) {
    const t = new Set();
    for (let k = key(p); ; k = k.slice(0, k.lastIndexOf('\\'))) {
      const rec = data.files[k];
      if (rec) for (const x of rec.t) t.add(x);
      if (!k.includes('\\')) break;
    }
    return t;
  }
  /** Tag counts for what the grid holds right now (entries before the tag/type filter); null =
   *  library-wide counts. A tagged folder in view counts as one item. */
  let viewCounts = null;
  function countView(entries) {
    if (!data.list.length) { viewCounts = null; return; }
    const c = {}, byDir = new Map();
    for (const e of entries) {
      const own = data.files[key(e.path)]?.t || [];
      const d = key(e.path).slice(0, key(e.path).lastIndexOf('\\'));
      let up = byDir.get(d);
      if (!up) byDir.set(d, up = tagsFor(d));
      const all = own.length ? new Set([...up, ...own]) : up;
      for (const x of all) c[x] = (c[x] || 0) + 1;
    }
    const sig = JSON.stringify(c);
    if (sig === viewCounts?.sig) return;
    viewCounts = { c, sig };
    render();
  }
  /** Colors of a path's own tags (tile dots), [] when dots are off. */
  const dotsOn = () => app.state.settings.tagDots !== false;
  const dots = (p) => (dotsOn() ? tagsOf(p).map((n) => tagOf(n)).filter(Boolean) : []);
  function toggle(name) {
    if (picked.has(name)) picked.delete(name); else picked.add(name);
    render();
    changed('filter');
  }
  function clear() { if (!picked.size && !excluded.size) return; picked.clear(); excluded.clear(); hideVer++; render(); changed('filter'); }
  const pickedNames = () => [...picked];
  const excludedNames = () => [...excluded];
  const excluding = () => excluded.size > 0;
  /** Which switch hides this tag right now: 'safe' (Safe mode), 'refs' (Refs pill) or null. */
  function hiddenBy(name) {
    const t = tagOf(name);
    return t?.hide && safe() ? 'safe' : t?.ref && hideRefs() ? 'refs' : null;
  }
  /** Tags marked "Hide in Safe mode" / "Reference" belong to their switch: 'safe' | 'refs' | null. */
  const group = (name) => { const t = tagOf(name); return t?.hide ? 'safe' : t?.ref ? 'refs' : null; };
  /** 'off' | 'on' (only these) | 'hide' (hide these: right-clicked, or its switch is on). */
  const state = (name) => (picked.has(name) ? 'on' : excluded.has(name) || hiddenBy(name) ? 'hide' : 'off');
  /** Toolbar chip: left click toggles 'on', right click toggles 'hide' (js/quickbar.js). A Safe-mode
   *  or reference tag's chip mirrors its switch: hiding it turns the switch on, showing it turns
   *  off every switch hiding it (so the other tags of that switch show again too). */
  function setState(name, st) {
    const was = state(name);
    if (was === st) return;
    if (group(name)) {
      const t = tagOf(name), s = app.state.settings, pick = picked.has(name) !== (st === 'on');
      picked.delete(name); excluded.delete(name);
      if (st === 'on') picked.add(name);
      if (was === 'hide' || st === 'hide') {
        if (st === 'hide') { if (t.hide) s.safe = true; else s.hideRefs = true; }
        else { if (t.hide) s.safe = false; if (t.ref) s.hideRefs = false; }
        app.persist(); hideVer++; renderSafe(); render(); changed('safe');
      } else render();
      if (pick) changed('filter');
      return;
    }
    picked.delete(name); excluded.delete(name);
    if (st === 'on') picked.add(name); else if (st === 'hide') excluded.add(name);
    if (was === 'hide' || st === 'hide') hideVer++;
    render();
    changed('filter');
  }
  /** Saved views: set the hides without reporting (the caller refreshes once). */
  function setExcluded(names) { excluded.clear(); for (const n of names) if (tagOf(n)) excluded.add(n); hideVer++; render(); }
  function setDots(on) { app.state.settings.tagDots = !!on; app.persist(); changed('dots'); }

  // ---------------------------------------------------------------- toolbar (js/quickbar.js draws the chips)
  function renderSegs() {
    const s = app.state.settings;
    els.deepMode.dataset.i = s.deep ? 1 : 0;
    for (const b of els.deepMode.children) b.setAttribute('aria-checked', (b.dataset.deep === '1') === !!s.deep);
    window.QuickBar?.render(); // picks / match mode changed
  }

  /** Tag → count: this view's (countView) or library-wide. */
  function counts() {
    if (viewCounts) return viewCounts.c;
    const c = {};
    for (const rec of Object.values(data.files)) for (const t of rec.t) c[t] = (c[t] || 0) + 1;
    return c;
  }

  function render() {
    for (const n of picked) if (!tagOf(n)) picked.delete(n);
    for (const n of excluded) if (!tagOf(n)) excluded.delete(n);
    renderSegs();
  }

  /** A tag's toolbar chip: drop files = tag them (the chip's own right-click = hide; Shift+right-click = tagMenu). */
  function wireTag(b, t) {
    wireDrop(b, (paths) => {
      const n = add(paths, t.name);
      toast(n ? `Tagged ${n} item${n === 1 ? '' : 's'} "${t.name}"` : `Already tagged "${t.name}"`);
    });
  }

  /** Accept file drops (in-app drags and Explorer) on `el`. */
  function wireDrop(el, onPaths) {
    el.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; el.classList.add('drop'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      el.classList.remove('drop');
      let paths = [...e.dataTransfer.files].map((f) => window.easel.pathForFile(f)).filter(Boolean);
      if (!paths.length && dragging) paths = dragging;
      dragging = null;
      if (paths.length) onPaths(paths);
    });
  }

  /** Inline name editor in place of `target`; resolves the trimmed name or null. */
  function askName(target, value = '') {
    return new Promise((resolve) => {
      const input = h('input', { class: 'tag-input', value, placeholder: 'Tag name', maxlength: 40 });
      target.hidden = true;
      target.after(input);
      input.focus(); input.select();
      let done = false;
      const end = (v) => { if (done) return; done = true; input.remove(); target.hidden = false; resolve(v?.trim() || null); };
      input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') end(input.value); if (e.key === 'Escape') end(null); };
      input.onblur = () => end(input.value);
    });
  }

  const taken = (name, except) => data.list.some((t) => t !== except && t.name.toLowerCase() === name.toLowerCase());

  /** "+" chip: name a new tag inline beside `anchor` (and put it on `paths`). */
  async function newTag(paths, anchor) {
    const name = await askName(anchor);
    if (!name) return;
    if (taken(name)) { toast(`"${name}" already exists`); return; }
    create(name, paths);
  }
  /** New tag (and put it on `paths`). → the tag. */
  function create(name, paths) {
    const t = { name, color: COLORS[data.list.length % COLORS.length], hide: /^nsfw$/i.test(name) || undefined, ref: /^ref(erence)?s?$/i.test(name) || undefined };
    data.list.push(t);
    if (paths?.length) add(paths, name); else commit();
    return t;
  }
  /** Tag on all of `paths` → remove it from them; else add it to the ones missing it. → true if added. */
  function flip(paths, name) {
    const on = paths.every((p) => tagsOf(p).includes(name));
    if (on) remove(paths, name); else add(paths, name);
    return !on;
  }

  async function tagMenu(t, row) {
    const id = await window.easel.menu([
      { id: 'rename', label: 'Rename…' },
      { label: 'Color', submenu: COLORS.map((c, i) => ({ id: `color:${c}`, label: COLOR_NAMES[i], swatch: c, type: 'radio', checked: t.color === c })) },
      { id: 'hide', label: 'Hide in Safe mode', type: 'checkbox', checked: !!t.hide },
      { id: 'ref', label: 'Reference (hide with the references switch)', type: 'checkbox', checked: !!t.ref },
      { type: 'separator' },
      { id: 'delete', label: 'Delete tag' },
    ]);
    if (id === 'hide' || id === 'ref') {
      if (t[id]) delete t[id]; else t[id] = true;
      commit(true);
      return;
    }
    if (id === 'rename') {
      const name = await askName(row, t.name);
      if (!name || name === t.name) return;
      if (taken(name, t)) { toast(`"${name}" already exists`); return; }
      for (const rec of Object.values(data.files)) rec.t = rec.t.map((x) => (x === t.name ? name : x));
      if (picked.delete(t.name)) picked.add(name);
      if (excluded.delete(t.name)) excluded.add(name);
      t.name = name;
      commit(hides(t));
    } else if (id?.startsWith('color:')) {
      t.color = id.slice(6);
      commit();
    } else if (id === 'delete') {
      const n = Object.values(data.files).filter((r) => r.t.includes(t.name)).length;
      if (n && !(await U.confirm({ message: `Delete tag "${t.name}"?`, detail: `It's on ${n} item${n === 1 ? '' : 's'}. The files themselves stay.`, ok: 'Delete' }))) return;
      for (const [k, rec] of Object.entries(data.files)) {
        rec.t = rec.t.filter((x) => x !== t.name);
        if (!rec.t.length) delete data.files[k];
      }
      data.list.splice(data.list.indexOf(t), 1);
      picked.delete(t.name);
      excluded.delete(t.name);
      commit(true);
      changed('filter');
    }
  }

  /** Chips for the Inspector: tags on any of `paths`, × removes from all of them. */
  function chips(paths) {
    const on = new Set(paths.flatMap(tagsOf));
    const list = data.list.filter((t) => on.has(t.name));
    const plus = h('button', { class: 'chip add', title: 'Add a tag  (T)', 'aria-label': 'Add a tag' }, list.length ? '+' : '+ Add tag');
    plus.onclick = () => TagPick.open(paths, plus);
    return h('div', { class: 'insp-tags' }, ...list.map((t) => h('span', { class: 'chip', style: `--c:${t.color}` },
      h('i', { class: 'dot' }), t.name,
      h('button', { title: `Remove "${t.name}"`, 'aria-label': `Remove tag ${t.name}`, onclick: () => remove(paths, t.name) }, '×'))), plus);
  }

  return {
    init, listen: (fn) => { changed = fn; }, counts, wireTag, wireDrop, newTag, state, setState, menu: tagMenu, hiddenBy, group, excludedNames, excluding, setExcluded, dotsOn, setDots, EYE_OFF, REF_ICON, tagsOf, tagsFor, list: () => data.list, tagOf, toggle, setPicked, setMatch, setDeep, create, flip, taken, countView, dots,
    matchMode: () => app.state.settings.tagMatch, safe, hiding, hideRefs, isHidden, isUnsafe, isRef, markRef, autoRef, visible, ver: () => hideVer, add, remove, move, forget, hasAny, taggedUnder, filtering, match, deep, clear, pickedNames, chips,
    setDragging: (paths) => { dragging = paths; },
  };
})();
