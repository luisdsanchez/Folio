'use strict';
/* Commissions: a bare-bones kanban board whose cards show your actual files. */

window.Board = (() => {
  const { $, h, icon, thumbUrl, iconUrl, basename, stem, extOf, ago, daysUntil, fmtYmd, fmtDate, uid, toast } = window.U;
  const CARD_MIME = 'application/x-easel-card';

  let app;
  const resolved = new Map(); // link path -> { exists, isDir, preview }
  let editing = null; // card being edited (or a draft)
  let editingLink = null;
  let editingPur; // undefined = auto (a .pur beside the art), '' = none, else a path
  let dragId = null;

  const els = {};
  const board = () => app.state.board;
  const lastColumnId = () => board().columns[board().columns.length - 1]?.id;

  // ---------------------------------------------------------------- setup
  function init(appRef) {
    app = appRef;
    Object.assign(els, {
      columns: $('#columns'), search: $('#boardSearch'), sub: $('#boardSub'), count: $('#boardCount'),
      dlg: $('#cardDialog'), form: $('#cardForm'), dlgTitle: $('#cardDialogTitle'),
      preview: $('#cardPreview'), linkPath: $('#cardLinkPath'), del: $('#btnDeleteCard'),
      purPath: $('#cardPurPath'), hist: $('#histStrip'), histCount: $('#histCount'),
      linkIco: $('#cardLinkIco'), linkSub: $('#cardLinkSub'), purIco: $('#cardPurIco'), status: $('#edStatus'), when: $('#edWhen'),
    });
    U.datePick(els.form.elements.due, { placeholder: 'No due date' });
    els.form.elements.due.addEventListener('input', showWhen);
    U.datePick(els.form.elements.started, { placeholder: 'Not set' });
    els.form.elements.started.addEventListener('input', showAge);
    els.form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); saveEditor(); }
    });
    window.Deliver.init(app);
    $('#btnWatermark').onclick = () => window.Deliver.watermarkMenu();
    $('#btnPurPick').onclick = pickPur;
    $('#btnPurOpen').onclick = () => { const p = editorPur(); if (p) openPath(p); };
    $('#btnPurClear').onclick = () => { editingPur = ''; showEditorPur(); };
    $('#btnExportWip').onclick = () => window.Deliver.exportWip({ ...editing, link: editingLink });
    $('#btnCollage').onclick = () => window.Deliver.collage({ ...editing, link: editingLink });

    // A linked file was saved (main watches it and keeps a snapshot): refresh that card.
    window.easel.onCardChange(async ({ id }) => {
      const c = board().cards.find((x) => x.id === id);
      if (!c?.link) return;
      await resolveOne(c.link);
      renderSoon();
      if (els.dlg.open && editing?.id === id) refreshHistory();
    });

    // Card size: full art cards, or condensed (small preview / colour glow / text only).
    const DENSITY = ['full', 'glow', 'text'];
    const seg = $('#boardDensity');
    const showDensity = () => {
      const d = density();
      seg.dataset.i = DENSITY.indexOf(d);
      seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.d === d)));
    };
    seg.onclick = (e) => {
      const d = e.target.closest('button')?.dataset.d;
      if (!d || d === density()) return;
      app.state.settings.boardDensity = d;
      app.persist();
      showDensity();
      render();
    };
    showDensity();

    $('#btnNewCard').onclick = () => openEditor(null, {});
    $('#btnAddColumn').onclick = addColumn;
    els.search.oninput = render;

    els.form.addEventListener('submit', (e) => { e.preventDefault(); saveEditor(); });
    els.dlg.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => els.dlg.close(); });
    els.del.onclick = deleteEditing;
    $('#btnLinkFile').onclick = () => pickLink('file');
    $('#btnLinkFolder').onclick = () => pickLink('folder');
    $('#btnLinkClear').onclick = () => setEditorLink(null);

    render();
    refreshLinks();
  }

  // ---------------------------------------------------------------- links
  /** Re-stat every linked path (art + hand-picked PureRef boards); re-render if anything
   *  changed. Found links refresh their fingerprint; missing ones are looked for (relocate). */
  async function refreshLinks() {
    const paths = [...new Set(board().cards.flatMap((c) => [c.link, c.pur]).filter(Boolean))];
    if (!paths.length) return;
    const results = await window.easel.resolve(paths);
    let changed = false;
    for (const r of results) {
      const before = JSON.stringify(resolved.get(r.path));
      if (before !== JSON.stringify(r)) changed = true;
      resolved.set(r.path, r);
    }
    if (remember()) app.persist();
    if (changed) render();
    relocate();
  }

  // ---------------------------------------------------------------- moved / renamed links
  // Each link keeps a fingerprint (size, dates) so it can be found again after a rename or
  // move outside Folio. Moves inside Folio (rename, Ctrl+G, Move to…, Explorer renames the
  // Library watcher sees) update cards directly through relink().
  const FIELDS = [['link', 'linkFp'], ['pur', 'purFp']];
  const fpOf = (r) => ({ isDir: !!r.isDir, size: r.size, mtime: r.mtime, ctime: r.ctime });

  /** Store fingerprints of links that resolved. → true if any changed */
  function remember() {
    let dirty = false;
    for (const c of board().cards) {
      for (const [f, k] of FIELDS) {
        const r = c[f] && resolved.get(c[f]);
        if (!r?.exists) continue;
        const fp = fpOf(r);
        if (JSON.stringify(c[k]) !== JSON.stringify(fp)) { c[k] = fp; dirty = true; }
      }
    }
    return dirty;
  }

  /** Paths moved or renamed by Folio ([from, to], folders carry everything inside). */
  function relink(pairs) {
    let hit = false;
    for (const [from, to] of pairs) {
      const f = from.replace(/\\$/, '').toLowerCase();
      for (const c of board().cards) {
        for (const [k] of FIELDS) {
          const p = c[k];
          if (!p) continue;
          const lp = p.toLowerCase();
          if (lp === f || lp.startsWith(`${f}\\`)) { c[k] = to + p.slice(f.length); hit = true; }
        }
      }
    }
    if (!hit) return;
    app.persist();
    refreshLinks();
  }

  const looked = new Map(); // missing path -> last search time (searching walks folders)
  async function relocate() {
    let found = 0;
    for (const c of board().cards) {
      for (const [f, k] of FIELDS) {
        const p = c[f];
        if (!p || resolved.get(p)?.exists !== false) continue;
        if (Date.now() - (looked.get(p) || 0) < 60000) continue;
        looked.set(p, Date.now());
        const to = await window.easel.findMoved({ path: p, ...(c[k] || {}) });
        if (!to || c[f] !== p) continue;
        c[f] = to;
        found++;
        if (f === 'link') toast(`Found “${c.title || 'Untitled'}”: ${basename(to)}`);
      }
    }
    if (!found) return;
    app.persist();
    refreshLinks();
  }

  async function resolveOne(p) {
    const [r] = await window.easel.resolve([p]);
    resolved.set(p, r);
    return r;
  }

  // ---------------------------------------------------------------- render
  function render() {
    const q = els.search.value.trim().toLowerCase();
    const cols = board().columns;
    const done = lastColumnId();
    const nodes = cols.map((col) => {
      const cards = board().cards.filter((c) => c.columnId === col.id);
      const shown = q ? cards.filter((c) => `${c.title} ${c.client} ${c.notes}`.toLowerCase().includes(q)) : cards;
      return columnEl(col, shown, cards.length, col.id === done);
    });
    els.columns.replaceChildren(...nodes);
    renderSummary();
    syncTracking();
  }

  let renderT;
  function renderSoon() { clearTimeout(renderT); renderT = setTimeout(render, 50); }

  /** Main watches the linked art of every unfinished card and snapshots each save. */
  let trackedKey = '';
  function syncTracking() {
    const done = lastColumnId();
    const list = board().cards.filter((c) => c.link && c.columnId !== done).map((c) => ({ id: c.id, link: c.link }));
    const key = JSON.stringify(list);
    if (key === trackedKey) return;
    trackedKey = key;
    window.easel.trackCards(list);
  }

  /** The card's PureRef board: chosen by hand, or found beside the art. */
  const purOf = (c) => (c.pur != null ? c.pur || null : resolved.get(c.link)?.pur?.path || null);

  function renderSummary() {
    const done = lastColumnId();
    const active = board().cards.filter((c) => c.columnId !== done);
    const dated = active.filter((c) => c.due);
    const overdue = dated.filter((c) => daysUntil(c.due) < 0).length;
    const week = dated.filter((c) => { const d = daysUntil(c.due); return d >= 0 && d <= 7; }).length;
    els.count.textContent = active.length || '';
    const bits = [`${active.length} active`];
    if (week) bits.push(`${week} due this week`);
    if (overdue) bits.push(`${overdue} overdue`);
    els.sub.textContent = bits.join(' · ');
  }

  function columnEl(col, cards, total, isDone) {
    const list = h('div', { class: 'cards' });
    if (!cards.length) list.append(h('div', { class: 'col-empty' }, els.search.value ? 'No matches' : 'Drop commissions here'));
    for (const c of cards) list.append(cardEl(c, isDone));

    const title = h('h3', { title: 'Double-click to rename' }, col.name);
    title.ondblclick = () => renameColumn(col, title);

    const addBtn = h('button', { class: 'icon-btn', title: 'Add commission', 'aria-label': `Add commission to ${col.name}` }, icon('plus'));
    addBtn.onclick = () => openEditor(null, { columnId: col.id });
    const moreBtn = h('button', { class: 'icon-btn', title: 'Column options', 'aria-label': `${col.name} options` }, icon('more'));
    moreBtn.onclick = () => columnMenu(col, title);

    const el = h('section', { class: 'column', dataset: { col: col.id } },
      h('header', { class: 'col-head' }, title, h('span', { class: 'count' }, total), addBtn, moreBtn),
      list,
      h('button', { class: 'add-card', onclick: () => openEditor(null, { columnId: col.id }) }, '+ Add commission'));

    el.addEventListener('dragover', (e) => onDragOver(e, el, list));
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) clearDrop(); });
    el.addEventListener('drop', (e) => onDrop(e, col.id, list));
    return el;
  }

  /** Art-first tile (like the Library's): artwork full-bleed with the type badge top-left,
   *  hover actions top-right (open in its app, PureRef refs); name, client, price, due below. */
  const density = () => (['glow', 'text'].includes(app.state.settings.boardDensity) ? app.state.settings.boardDensity : 'full');

  function cardEl(c, isDone) {
    const r = c.link ? resolved.get(c.link) : null;
    const mode = density();
    const art = h('div', { class: 'card-art' });
    let note = null;

    if (r?.preview) {
      const img = h('img', { alt: '', draggable: 'false', decoding: 'async', class: Tags.isUnsafe(r.preview.path) ? 'nsfw-blur' : null });
      // The whole artwork, uncropped: the box takes the art's own shape. The last known shape
      // is kept on the card so the box is final before the picture arrives (no jump).
      if (c.artAspect) art.style.aspectRatio = c.artAspect;
      U.loader.img(img, thumbUrl(r.preview.path, r.preview.mtime), {
        anchor: art, onFail: () => { art.classList.add('none'); art.style.aspectRatio = ''; img.remove(); },
        onLoad: () => {
          if (!img.naturalWidth) return;
          const a = Math.round((img.naturalWidth / img.naturalHeight) * 1000) / 1000;
          art.style.aspectRatio = a;
          if (c.artAspect !== a) { c.artAspect = a; app.persist(); }
        },
      });
      art.append(img);
    } else {
      art.classList.add('none');
      if (!c.link) art.append(icon('link'), h('span', {}, 'No artwork linked'));
      else if (r && !r.exists) { art.classList.add('missing'); art.append(h('span', {}, 'Linked file not found')); }
      else if (r?.isDir) art.append(icon('smallFolder'), h('span', {}, 'No artwork in folder yet'));
      else art.append(h('span', {}, r ? 'No preview for this file' : '…'));
    }
    if (r?.preview) note = `${r.isDir ? `${basename(r.preview.path)} · ` : ''}saved ${ago(r.preview.mtime)}`;

    // Hover actions.
    const acts = h('div', { class: 'card-acts' });
    if (r?.exists && (r.source || r.preview || !r.isDir)) {
      const target = workFile(c, r);
      acts.append(h('button', {
        class: 'act', title: `Open ${basename(target)}`, 'aria-label': 'Open in its app',
        onclick: (e) => { e.stopPropagation(); openPath(target); },
      }, h('img', { src: iconUrl(target), alt: '' })));
    }
    const pur = purOf(c);
    if (pur) {
      acts.append(h('button', {
        class: 'act', title: `References: ${basename(pur)}`, 'aria-label': 'Open PureRef board',
        onclick: (e) => { e.stopPropagation(); openPath(pur); },
      }, h('img', { src: iconUrl(pur), alt: '' }))); // PureRef's own icon (what Explorer shows)
    }

    // File type of what the card is about (the working file when there is one), top-left.
    const typed = r?.source || r?.preview?.path;
    const ext = typed ? extOf(typed) : '';
    if (ext) art.append(h('span', { class: `card-type ext ext-${ext}` }, ext));
    art.append(acts);

    // Info under the art: name, client, then price (big) and due date.
    // Price pill in USD, coloured by payment: green paid, grey unpaid, red unpaid and late or delivered.
    const money = [];
    if (c.price || c.paid) {
      const late = !c.paid && (isDone || (c.due && daysUntil(c.due) < 0));
      const state = c.paid ? 'paid' : late ? 'late' : 'unpaid';
      const cur = Settings.get('currency'); // Settings › Currency: typed symbols/codes are dropped, the label shows it
      const amount = (c.price || '').replace(/[$€£¥]/g, '').replace(new RegExp(`\\b(usd|${cur.replace(/[^a-z]/gi, '')})\\b`, 'gi'), '').trim();
      money.push(h('span', { class: `card-price ${state}`, title: c.paid ? 'Paid' : late ? 'Not paid yet: overdue or delivered' : 'Not paid yet' },
        amount ? [amount, h('small', {}, cur)] : 'Paid'));
    }
    let due = null;
    if (c.due) {
      const d = daysUntil(c.due);
      let cls = 'card-due', when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 0 ? `${d} days` : `${-d} day${d === -1 ? '' : 's'} late`;
      if (isDone) cls += ' done';
      else if (d < 0) cls += ' overdue';
      else if (d <= 3) cls += ' soon';
      due = h('span', { class: cls, title: `Due ${fmtYmd(c.due)}` }, icon('calendar'), h('b', {}, fmtYmd(c.due)), isDone ? null : h('span', {}, when));
    }
    const info = h('div', { class: 'card-info' },
      h('div', { class: 'card-title' }, c.title || 'Untitled'),
      c.client ? h('div', { class: 'card-client' }, c.client) : null,
      ageEl(c, isDone),
      money.length || due ? h('div', { class: 'card-deal' }, ...money, h('span', { class: 'spacer' }), due) : null,
      note ? h('div', { class: 'card-saved' }, note) : null);

    const el = mode === 'full'
      ? h('article', { class: 'card', draggable: 'true', tabindex: '0', dataset: { id: c.id }, title: c.link || '' }, art, info)
      : compactCard(c, r, mode, { ext, acts, money, due, age: ageEl(c, isDone) });

    el.onclick = () => openEditor(c);
    el.onkeydown = (e) => { if (e.key === 'Enter') openEditor(c); };
    if (mode === 'full') art.addEventListener('dblclick', (e) => { e.stopPropagation(); openLinked(c); });
    el.oncontextmenu = (e) => { e.preventDefault(); cardMenu(c); };
    el.ondragstart = (e) => {
      dragId = c.id;
      e.dataTransfer.setData(CARD_MIME, c.id);
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => el.classList.add('dragging'));
    };
    el.ondragend = () => { dragId = null; el.classList.remove('dragging'); clearDrop(); };
    return el;
  }

  /** Condensed card (VGen-like): badges + actions, name, client, price + due. `glow` adds the
   *  art blurred into a colour wash behind the text, `text` shows no art. */
  function compactCard(c, r, mode, { ext, acts, money, due, age }) {
    const pic = r?.preview && mode !== 'text'
      ? h('img', { alt: '', draggable: 'false', decoding: 'async', class: Tags.isUnsafe(r.preview.path) ? 'nsfw-blur' : null })
      : null;
    const glow = pic ? h('div', { class: 'card-glow', 'aria-hidden': 'true' }, pic) : null;
    if (pic) U.loader.img(pic, thumbUrl(r.preview.path, r.preview.mtime), { anchor: glow, onFail: () => pic.remove() });
    const body = h('div', { class: 'card-body' },
      ext ? h('div', { class: 'card-top' }, h('span', { class: `card-type ext ext-${ext}` }, ext)) : null,
      h('div', { class: 'card-title' }, c.title || 'Untitled'),
      c.client ? h('div', { class: 'card-client' }, c.client) : null,
      age,
      money.length || due ? h('div', { class: 'card-deal' }, ...money, h('span', { class: 'spacer' }), due) : null);
    return h('article', { class: `card compact m-${mode}`, draggable: 'true', tabindex: '0', dataset: { id: c.id }, title: c.link || '' },
      glow, body, acts);
  }

  async function openPath(p) {
    const err = await window.easel.open(p);
    if (err) toast(err);
  }

  // ---------------------------------------------------------------- drag & drop
  let marker = null;
  function clearDrop() {
    marker?.remove();
    marker = null;
    document.querySelectorAll('.column.drop-target').forEach((c) => c.classList.remove('drop-target'));
  }

  function dropIndex(list, y) {
    const cards = [...list.querySelectorAll('.card:not(.dragging)')];
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return { before: cards[i], index: i };
    }
    return { before: null, index: cards.length };
  }

  function onDragOver(e, colEl, list) {
    const types = [...e.dataTransfer.types];
    const isCard = types.includes(CARD_MIME);
    if (!isCard && !types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = isCard ? 'move' : 'copy';
    if (!colEl.classList.contains('drop-target')) {
      clearDrop();
      colEl.classList.add('drop-target');
    }
    if (isCard) {
      const { before } = dropIndex(list, e.clientY);
      if (!marker) marker = h('div', { class: 'drop-marker' });
      if (before) list.insertBefore(marker, before); else list.append(marker);
    }
  }

  function onDrop(e, columnId, list) {
    e.preventDefault();
    const id = e.dataTransfer.getData(CARD_MIME) || dragId;
    const { before } = dropIndex(list, e.clientY);
    clearDrop();

    if (id) {
      moveCard(id, columnId, before?.dataset.id || null);
      return;
    }

    const paths = [...e.dataTransfer.files].map((f) => window.easel.pathForFile(f)).filter(Boolean);
    if (paths.length === 1) newFromPath(paths[0], columnId);
    else if (paths.length > 1) {
      for (const p of paths) board().cards.push(makeCard({ title: stem(p), link: p, columnId }));
      app.persist();
      render();
      refreshLinks();
      toast(`Added ${paths.length} commissions`);
    }
  }

  /** Move card `id` into `columnId`, placed before card `beforeId` (or at the end). */
  function moveCard(id, columnId, beforeId) {
    const cards = board().cards;
    const from = cards.findIndex((c) => c.id === id);
    if (from < 0) return;
    const [card] = cards.splice(from, 1);
    const finished = columnId === lastColumnId() && card.columnId !== columnId;
    card.columnId = columnId;
    if (columnId === lastColumnId()) card.doneAt ??= Date.now(); else delete card.doneAt; // stops the day count
    if (finished && Settings.get('autoCollage')) window.Deliver.collage(card, true); // before tracking stops: snapshots the final save
    let at = beforeId ? cards.findIndex((c) => c.id === beforeId) : -1;
    if (at < 0) {
      // After the last card of that column, or at the very end.
      let last = -1;
      cards.forEach((c, i) => { if (c.columnId === columnId) last = i; });
      at = last < 0 ? cards.length : last + 1;
    }
    cards.splice(at, 0, card);
    app.persist();
    render();
  }

  // ---------------------------------------------------------------- columns
  function renameColumn(col, titleEl) {
    const input = h('input', { value: col.name, maxlength: '60', 'aria-label': 'Column name' });
    titleEl.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save) => {
      if (done) return;
      done = true;
      if (save && input.value.trim()) { col.name = input.value.trim(); app.persist(); }
      render();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') commit(true);
      if (e.key === 'Escape') commit(false);
      e.stopPropagation();
    };
    input.onblur = () => commit(true);
  }

  function addColumn() {
    const col = { id: `col-${uid()}`, name: 'New column' };
    board().columns.push(col);
    app.persist();
    render();
    const el = els.columns.lastElementChild;
    U.smooth.to(els.columns, { x: els.columns.scrollWidth });
    renameColumn(col, el.querySelector('h3'));
  }

  async function columnMenu(col, titleEl) {
    const cols = board().columns;
    const i = cols.indexOf(col);
    const count = board().cards.filter((c) => c.columnId === col.id).length;
    const id = await window.easel.menu([
      { id: 'rename', label: 'Rename' },
      { id: 'left', label: 'Move left', enabled: i > 0 },
      { id: 'right', label: 'Move right', enabled: i < cols.length - 1 },
      { type: 'separator' },
      { id: 'delete', label: count ? `Delete (move its ${count} commission${count === 1 ? '' : 's'} first)` : 'Delete column', enabled: !count && cols.length > 1 },
    ]);
    if (id === 'rename') renameColumn(col, titleEl);
    if (id === 'left' || id === 'right') {
      const j = id === 'left' ? i - 1 : i + 1;
      [cols[i], cols[j]] = [cols[j], cols[i]];
      app.persist();
      render();
    }
    if (id === 'delete') {
      cols.splice(i, 1);
      app.persist();
      render();
    }
  }

  // ---------------------------------------------------------------- cards
  function makeCard(fields) {
    return {
      id: uid(), title: '', client: '', due: Settings.defaultDue(), price: '', paid: false, notes: '', link: null,
      columnId: board().columns[0].id, created: Date.now(), ...fields,
    };
  }

  async function openLinked(c) {
    if (!c.link) { openEditor(c); return; }
    const r = resolved.get(c.link) || await resolveOne(c.link);
    if (!r.exists) { toast('The linked file or folder has moved or been deleted.'); return; }
    const err = await window.easel.open(workFile(c, r));
    if (err) toast(err);
  }

  /** What "open" opens: the newest .clip/.psd/.kra/.moko… (never an exported image); only
   *  when there is none, the linked file or the folder's newest image. */
  const workFile = (c, r) => r.source || (r.isDir && r.preview ? r.preview.path : c.link);

  async function cardMenu(c) {
    const r = c.link ? resolved.get(c.link) : null;
    const folder = c.link ? (r?.isDir ? c.link : U.dirname(c.link)) : null;
    const others = board().columns.filter((col) => col.id !== c.columnId);
    const id = await window.easel.menu([
      { id: 'edit', label: 'Edit…' },
      { id: 'open', label: r?.isDir ? 'Open newest artwork' : 'Open file', enabled: !!r?.exists && !!(r.preview || !r.isDir) },
      { id: 'library', label: 'Show in Library', enabled: !!r?.exists },
      { id: 'reveal', label: 'Show in Explorer', enabled: !!r?.exists },
      { id: 'refs', label: 'Open PureRef board', enabled: !!purOf(c) },
      { type: 'separator' },
      { id: 'wip', label: 'Export client preview', enabled: !!r?.preview },
      { id: 'collage', label: 'Make progress collage', enabled: !!c.link },
      { type: 'separator' },
      { label: 'Move to', submenu: others.map((col) => ({ id: `move:${col.id}`, label: col.name })) },
      { type: 'separator' },
      { id: 'delete', label: 'Delete commission' },
    ]);
    if (id === 'edit') openEditor(c);
    else if (id === 'open') openLinked(c);
    else if (id === 'library') { app.showView('library'); window.Library.navigate(folder); }
    else if (id === 'reveal') window.easel.reveal(r.isDir && r.preview ? r.preview.path : c.link);
    else if (id === 'refs') openPath(purOf(c));
    else if (id === 'wip') window.Deliver.exportWip(c);
    else if (id === 'collage') window.Deliver.collage(c);
    else if (id?.startsWith('move:')) moveCard(c.id, id.slice(5), null);
    else if (id === 'delete') deleteCard(c);
  }

  async function deleteCard(c) {
    const ok = await U.confirm({
      message: `Delete “${c.title || 'Untitled'}”?`,
      detail: 'This removes the card from your board. Your files are not touched.',
      ok: 'Delete',
    });
    if (!ok) return false;
    board().cards = board().cards.filter((x) => x.id !== c.id);
    window.easel.forgetCard(c.id); // its save snapshots
    app.persist();
    render();
    return true;
  }

  // ---------------------------------------------------------------- editor
  function openEditor(card, defaults = {}) {
    editing = card || makeCard(defaults);
    const isNew = !card;
    els.dlgTitle.textContent = isNew ? 'New commission' : 'Edit commission';
    els.del.hidden = isNew;

    const f = els.form.elements;
    f.title.value = editing.title;
    f.client.value = editing.client;
    f.due.value = editing.due;
    f.started.value = editing.created ? ymdOf(editing.created) : '';
    showAge();
    f.price.value = editing.price;
    f.paid.checked = editing.paid;
    f.notes.value = editing.notes;
    f.column.replaceChildren(...board().columns.map((col) => h('option', { value: col.id }, col.name)));
    f.column.value = editing.columnId || board().columns[0]?.id;
    renderStatus();
    showWhen();
    editingPur = editing.pur ?? undefined;
    setEditorLink(editing.link);
    refreshHistory();

    if (!els.dlg.open) els.dlg.showModal();
    (isNew && !f.title.value ? f.title : f.client.value ? f.title : f.client).focus();
  }

  /** Status = the board's columns as buttons (the hidden select keeps the value). */
  function renderStatus() {
    const f = els.form.elements;
    els.status.replaceChildren(...board().columns.map((col) => {
      const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(f.column.value === col.id) }, col.name);
      b.onclick = () => { f.column.value = col.id; renderStatus(); };
      return b;
    }));
  }

  // ---- Days since the commission started (card.created; the editor's Started date can move it).
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymdOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
  /** Started date picked in the editor → ms (same day keeps the original time). */
  function startedMs(ymd, old) {
    if (!ymd) return old;
    if (old && ymdOf(old) === ymd) return old;
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d, 12).getTime();
  }
  /** Whole days from start to finish (done cards) or to today. */
  function daysIn(c) {
    if (!c.created) return null;
    const end = c.doneAt ? -daysUntil(ymdOf(c.doneAt)) : 0;
    return Math.max(0, -daysUntil(ymdOf(c.created)) - end);
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  function ageEl(c, isDone) {
    const n = daysIn(c);
    if (n == null) return null;
    const done = isDone && c.doneAt;
    const text = done ? `Took ${plural(n, 'day')}` : n === 0 ? 'Started today' : `Day ${n + 1} · ${plural(n, 'day')} in`;
    return h('div', { class: 'card-age', title: `Started ${fmtDate(c.created)}${done ? ` · finished ${fmtDate(c.doneAt)}` : ''}` }, icon('clock'), text);
  }
  function showAge() {
    const v = els.form.elements.started.value;
    const n = v ? Math.max(0, -daysUntil(v)) : null;
    $('#edAge').textContent = n == null ? '' : n === 0 ? 'today' : `${plural(n, 'day')} ago`;
  }

  /** "in 59 days" / "3 days late" beside the due date. */
  function showWhen() {
    const v = els.form.elements.due.value;
    const d = v ? daysUntil(v) : null;
    els.when.textContent = d == null ? '' : d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 0 ? `in ${d} days` : `${-d} day${d === -1 ? '' : 's'} late`;
    els.when.className = `ed-when${d != null && d < 0 ? ' late' : d != null && d <= 3 ? ' soon' : ''}`;
  }

  function editorPur() {
    if (editingPur !== undefined) return editingPur || null;
    return editingLink ? resolved.get(editingLink)?.pur?.path || null : null;
  }

  function showEditorPur() {
    const p = editorPur();
    els.purPath.textContent = p ? basename(p) : editingPur === '' ? 'None' : 'None found';
    els.purPath.title = p || '';
    els.purPath.classList.toggle('empty-link', !p);
    els.purIco.src = p ? iconUrl(p, 'large') : '';
    els.purIco.style.visibility = p ? '' : 'hidden'; // keeps its column
    $('#btnPurOpen').disabled = !p;
    $('#btnPurClear').disabled = !p;
  }

  async function pickPur() {
    const cur = editorPur() || editingLink;
    const p = await U.pick({ mode: 'pur', start: cur && linkDir(cur), settings: app.state.settings }); // lists only .pur
    if (!p) return;
    editingPur = p;
    showEditorPur();
  }

  async function refreshHistory() {
    const n = await window.Deliver.history({ ...editing, link: editingLink }, els.hist);
    els.histCount.textContent = n ? `${n} snapshot${n === 1 ? '' : 's'}` : '';
    $('#btnCollage').disabled = n < 2;
    $('#btnExportWip').disabled = !editingLink;
  }

  async function setEditorLink(p) {
    editingLink = p;
    showEditorPur();
    if (els.dlg.open) refreshHistory();
    els.linkPath.textContent = p ? basename(p) || p : 'Nothing linked yet';
    els.linkPath.classList.toggle('empty-link', !p);
    els.linkPath.title = p || '';
    els.linkSub.textContent = p ? U.dirname(p) : 'Link a file, or a folder to follow its newest artwork';
    els.linkIco.style.visibility = p ? '' : 'hidden';
    els.linkIco.src = p ? iconUrl(p, 'large') : '';
    $('#btnLinkClear').disabled = !p;
    els.preview.classList.remove('has-img');
    els.preview.replaceChildren(p ? 'Loading preview…' : 'Link a file or folder to see your artwork here.');
    if (!p) return;
    const r = await resolveOne(p);
    if (editingLink !== p) return;
    showEditorPur();
    if (r.exists && r.isDir) {
      els.linkSub.textContent = r.source ? `Folder · opens ${basename(r.source)}` : `Folder · ${U.dirname(p)}`;
      if (r.source) els.linkIco.src = iconUrl(r.source, 'large'); // the art file's type (clip, psd, moko…), not a folder
    }
    if (!r.exists) { els.preview.replaceChildren('That path no longer exists.'); return; }
    if (!r.preview) { els.preview.replaceChildren(r.isDir ? 'No artwork in this folder yet.' : 'No preview for this file type.'); return; }
    const img = h('img', { alt: '', class: Tags.isUnsafe(r.preview.path) ? 'nsfw-blur' : null }); // Safe mode
    els.preview.classList.add('has-img');
    els.preview.replaceChildren(img);
    U.loader.img(img, thumbUrl(r.preview.path, r.preview.mtime, 800), { anchor: els.preview });
  }

  /** Folder to open the picker at for a linked path (a folder link is its own folder). */
  const linkDir = (p) => (resolved.get(p)?.isDir ? p : U.dirname(p));

  async function pickLink(kind) {
    const current = editingLink ? linkDir(editingLink) : app.state.settings.lastFolder;
    const p = await U.pick({ mode: kind, start: current, settings: app.state.settings }); // Folio's own browser
    if (!p) return;
    setEditorLink(p);
    const t = els.form.elements.title;
    if (!t.value.trim()) t.value = kind === 'folder' ? basename(p) : stem(p);
  }

  function saveEditor() {
    const f = els.form.elements;
    const title = f.title.value.trim();
    if (!title) { f.title.focus(); toast('Give the commission a title'); return; }
    Object.assign(editing, {
      title,
      client: f.client.value.trim(),
      due: f.due.value,
      price: f.price.value.trim(),
      paid: f.paid.checked,
      notes: f.notes.value,
      created: startedMs(f.started.value, editing.created),
      link: editingLink,
      pur: editingPur,
    });
    const targetCol = f.column.value;
    const cards = board().cards;
    if (!cards.includes(editing)) {
      editing.columnId = targetCol;
      cards.push(editing);
      app.persist();
      render();
    } else if (editing.columnId !== targetCol) {
      moveCard(editing.id, targetCol, null);
    } else {
      app.persist();
      render();
    }
    els.dlg.close();
    refreshLinks();
  }

  async function deleteEditing() {
    if (await deleteCard(editing)) els.dlg.close();
  }

  // ---------------------------------------------------------------- API used by the Library
  function newFromPath(p, columnId) {
    app.showView('board');
    openEditor(null, { title: stem(p), link: p, columnId: columnId || board().columns[0].id });
  }

  function linkPath(cardId, p) {
    const c = board().cards.find((x) => x.id === cardId);
    if (!c) return;
    c.link = p;
    app.persist();
    resolveOne(p).then(render);
    toast(`Linked to “${c.title}”`);
  }

  return {
    init, render, refreshLinks, newFromPath, linkPath, relink,
    cards: () => board().cards,
    isEditing: () => els.dlg.open,
  };
})();
