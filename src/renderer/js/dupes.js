'use strict';
/* Dupes: duplicate finder pop-up (folder menu → "Find duplicates…"). Scans the open folder
   + all subfolders for byte-identical copies (src/main/dupes.js). In each group the oldest
   copy is kept; the others start ticked for the Recycle Bin. Click a copy to toggle it;
   at least one copy per group always stays. */

window.Dupes = (() => {
  const { h, thumbUrl, iconUrl, basename, dirname, fmtSize, fmtDate } = window.U;
  let dlg = null;
  let els = {};
  let st = null; // { dir, groups: [[entry…]], marked: Set<path>, scanning }

  function build() {
    els = {
      title: h('h2', {}),
      list: h('div'),
      info: h('div', { class: 'dp-info' }),
      trash: h('button', { type: 'button', class: 'btn primary', onclick: trash }, 'Move to Recycle Bin'),
    };
    const close = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: finish, html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' });
    dlg = h('dialog', { class: 'dupes', 'aria-label': 'Duplicates' },
      h('div', { class: 'dlg-head' }, els.title, close),
      els.list,
      h('div', { class: 'dlg-foot' }, els.info, h('div', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn', onclick: finish }, 'Close'), els.trash));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(); }); // Esc
    document.body.append(dlg);
  }

  function finish() {
    if (!st) return;
    if (st.scanning) window.easel.cancelDupes();
    st = null;
    dlg.close();
    els.list.replaceChildren(); // unmounts tiles: their loader jobs drop
  }

  /** Fresh scroller per scan (starts at the top without a bare scrollTop write). */
  function newList(...kids) {
    const list = h('div', { class: 'dp-list', 'data-scroller': '', tabindex: '-1' }, ...kids);
    els.list.replaceWith(list);
    els.list = list;
    return list;
  }

  const PHASE = { list: 'Listing files…', quick: 'Comparing files', full: 'Checking matches byte by byte' };
  function progress({ phase, done, total }) {
    if (!st?.scanning) return;
    const n = total ? ` ${done.toLocaleString()} / ${total.toLocaleString()}` : '';
    els.status.textContent = PHASE[phase] + n;
  }

  /** Oldest first: creation date, then modified date, then the shorter path. */
  const age = (a, b) => (a.ctime || a.mtime) - (b.ctime || b.mtime) || a.mtime - b.mtime || a.path.length - b.path.length;

  const rel = (p) => {
    const d = dirname(p);
    const root = st.dir.replace(/\\$/, '');
    return d.toLowerCase() === root.toLowerCase() ? '(this folder)' : d.slice(root.length + 1);
  };

  function copy(e, group) {
    const art = h('div', { class: 'pk-art' });
    if (e.visual) {
      const img = h('img', { alt: '', draggable: 'false', class: window.Tags?.isHidden?.(e.path) ? 'nsfw-blur' : null });
      art.append(img);
      U.loader.img(img, thumbUrl(e.path, e.mtime, 200), { anchor: art, onFail: () => img.replaceWith(h('img', { class: 'ico', src: iconUrl(e.path), alt: '' })) });
    } else { art.classList.add('icon'); art.append(h('img', { class: 'ico', src: iconUrl(e.path), alt: '' })); }
    const mark = h('span', { class: 'dp-mark' });
    const el = h('button', { type: 'button', class: 'dp-copy', title: e.path },
      art, mark,
      h('span', { class: 'pk-name' }, e.name),
      h('span', { class: 'pk-sub' }, rel(e.path)),
      h('span', { class: 'pk-sub' }, `Created ${fmtDate(e.ctime || e.mtime)}`));
    const paint = () => {
      const on = st.marked.has(e.path);
      el.classList.toggle('marked', on);
      mark.textContent = on ? 'Recycle' : 'Keep';
    };
    el.onclick = () => {
      if (st.marked.has(e.path)) st.marked.delete(e.path);
      else if (group.filter((x) => !st.marked.has(x.path)).length > 1) st.marked.add(e.path);
      else { U.toast('One copy always stays'); return; }
      paint();
      update();
    };
    paint();
    return el;
  }

  function render() {
    if (!st.groups.length) {
      newList(h('p', { class: 'pk-empty' }, 'No duplicates here: every file is unique.'));
      update();
      return;
    }
    newList(...st.groups.map((g) => h('section', { class: 'dp-group' },
      h('h3', {}, `${g.length} copies`, h('span', {}, ` · ${fmtSize(g[0].size)} each`)),
      h('div', { class: 'dp-row' }, g.map((e) => copy(e, g))))));
    update();
  }

  function update() {
    const sizes = new Map(st.groups.flat().map((e) => [e.path, e.size]));
    const n = st.marked.size;
    const bytes = [...st.marked].reduce((s, p) => s + (sizes.get(p) || 0), 0);
    els.trash.disabled = st.scanning || !n;
    if (st.scanning) return;
    const found = st.groups.length ? `${st.groups.length} group${st.groups.length > 1 ? 's' : ''} of copies` : '';
    els.info.textContent = n ? `${found} · ${n} selected · frees ${fmtSize(bytes)}` : found;
  }

  async function trash() {
    const paths = [...st.marked];
    if (!paths.length) return;
    if (!(await U.confirm({ message: `Move ${paths.length} duplicate${paths.length > 1 ? 's' : ''} to the Recycle Bin?`, detail: 'One copy of each file stays where it is.', ok: 'Move to Recycle Bin' }))) return;
    if (!st) return;
    const r = await window.easel.trash(paths);
    if (!st) return;
    const failed = new Set(r.failed); // names
    const gone = new Set(paths.filter((p) => !failed.has(basename(p))));
    window.Tags?.forget?.([...gone]);
    st.groups = st.groups.map((g) => g.filter((e) => !gone.has(e.path))).filter((g) => g.length > 1);
    st.marked = new Set(paths.filter((p) => !gone.has(p)));
    U.toast(r.failed.length ? `Moved ${r.done}, couldn't move ${r.failed.length}` : `Moved ${r.done} to the Recycle Bin`);
    render();
  }

  async function open(dir) {
    if (!dlg) build();
    if (st) finish();
    const me = (st = { dir, groups: [], marked: new Set(), scanning: true });
    els.title.textContent = `Duplicates in ${basename(dir) || dir}`;
    els.status = h('p', { class: 'pk-empty' }, PHASE.list);
    newList(els.status);
    els.info.textContent = 'Searching this folder and all subfolders';
    update();
    dlg.showModal();
    els.list.focus();
    let r;
    try { r = await window.easel.findDupes(dir, progress); } catch { r = null; }
    if (st !== me) return; // closed or restarted
    st.scanning = false;
    if (!r || r.cancelled) { newList(h('p', { class: 'pk-empty' }, "Couldn't search this folder.")); update(); return; }
    st.groups = r.groups.map((g) => g.slice().sort(age));
    for (const g of st.groups) for (const e of g.slice(1)) st.marked.add(e.path);
    if (r.truncated) U.toast('Stopped at 50,000 files: open a smaller folder to search the rest');
    render();
  }

  return { open };
})();
