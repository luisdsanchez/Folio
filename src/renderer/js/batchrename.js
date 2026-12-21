'use strict';
/* Batch rename pop-up (F2 / menu with several selected). BatchRename.run(groups) → [[src, to]] | null.
   groups = [{ files: [entry…], root }] in grid order; a folded stack is one group (cover first)
   whose every version gets the new base name and keeps its own suffix and extension:
   piece.clip + piece_final.png → ellen 01.clip + ellen 01_final.png. Name + start number,
   numbers padded to the count's width (min 2); live before → after preview. Tags follow. */

window.BatchRename = (() => {
  const { h } = U;
  let dlg = null;
  let els = {};
  let st = null; // { groups, resolve }

  const BAD = /[<>:"/\\|?*\x00-\x1f]/;
  const SEP = /[ _\-.]/;
  const norm = (s) => s.toLowerCase().replace(/[ _\-.]+/g, '_');
  const stemOf = (e) => (e.isDir ? e.name : e.name.replace(/\.[^.]+$/, ''));

  /** What follows the stack's shared base in this version's name ("_final", " (2)", ""). */
  function suffixOf(e, root) {
    const stem = stemOf(e);
    if (!root) return '';
    for (let k = 1; k <= stem.length; k++) {
      if (norm(stem.slice(0, k)) === root && (k === stem.length || SEP.test(stem[k]))) return stem.slice(k);
    }
    return '';
  }

  /** Default name: the first item's base without a trailing number ("ellen joe 03" → "ellen joe"). */
  function guessName(groups) {
    const s = stemOf(groups[0].files[0]).replace(/[ _\-.(]*\d+\)?$/, '').trim();
    return s || stemOf(groups[0].files[0]);
  }

  /** → [{ e, to, member }] for the current fields. */
  function plan() {
    const name = els.name.value.trim();
    const start = Math.max(0, parseInt(els.start.value, 10) || 0);
    const width = Math.max(2, String(start + st.groups.length - 1).length);
    const out = [];
    const used = new Set();
    st.groups.forEach((g, i) => {
      const num = String(start + i).padStart(width, '0');
      g.files.forEach((e, j) => {
        const ext = e.isDir ? '' : e.name.slice(stemOf(e).length);
        let base = `${name} ${num}${suffixOf(e, g.root)}`; // the cover too: it's often "piece_final"
        let to = base + ext;
        for (let n = 2; used.has(to.toLowerCase()); n++) to = `${base} (${n})${ext}`; // a version whose suffix couldn't be read
        used.add(to.toLowerCase());
        out.push({ e, to, member: j > 0 });
      });
    });
    return out;
  }

  function preview() {
    els.err.textContent = '';
    const rows = plan();
    els.list.replaceChildren(...rows.map(({ e, to, member }) => h('li', { class: member ? 'member' : null },
      h('span', { class: 'br-old', title: e.name }, e.name), h('span', { class: 'br-arrow' }, '→'), h('span', { class: 'br-new', title: to }, to))));
    const n = rows.length;
    els.ok.textContent = `Rename ${n} file${n === 1 ? '' : 's'}`;
    const name = els.name.value.trim();
    els.ok.disabled = !name;
    if (name && (BAD.test(name) || /[. ]$/.test(name))) { els.err.textContent = 'A name can\'t contain < > : " / \\ | ? * or end with a dot or space.'; els.ok.disabled = true; }
  }

  function build() {
    els = {
      title: h('h2', {}),
      name: h('input', { type: 'text', class: 'rn-input', spellcheck: 'false', 'aria-label': 'New name' }),
      start: h('input', { type: 'number', class: 'br-start', min: '0', value: '1', 'aria-label': 'Start numbering at' }),
      list: h('ol', { class: 'br-list' }),
      err: h('p', { class: 'rn-err' }),
      ok: h('button', { type: 'submit', class: 'btn primary' }, 'Rename'),
    };
    const form = h('form', { method: 'dialog' },
      h('div', { class: 'dlg-head' }, els.title),
      h('div', { class: 'rn-body' },
        h('div', { class: 'br-fields' },
          h('label', { class: 'br-field grow' }, h('span', {}, 'Name'), els.name),
          h('label', { class: 'br-field' }, h('span', {}, 'Start at'), els.start)),
        h('p', { class: 'br-hint' }, 'Numbered in the order shown in the grid. Stacked versions keep their own endings.'),
        els.list, els.err),
      h('div', { class: 'dlg-foot' }, h('div', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'), els.ok));
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    dlg = h('dialog', { class: 'rename batch', 'aria-label': 'Rename several files' }, form);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); }); // Esc
    for (const i of [els.name, els.start]) {
      i.addEventListener('input', preview);
      i.addEventListener('keydown', (e) => e.stopPropagation()); // no grid shortcuts while typing
    }
    document.body.append(dlg);
  }

  function finish(pairs) {
    if (!st) return;
    const { resolve } = st;
    st = null;
    dlg.close();
    resolve(pairs);
  }

  async function submit() {
    if (els.ok.disabled) return;
    const rows = plan();
    els.ok.disabled = true;
    let r;
    try {
      r = await window.easel.renameMany(rows.map(({ e, to }) => [e.path, to]));
    } catch (err) {
      // An old main process (window reloaded, app not restarted) has no batch rename yet.
      r = { error: !window.easel.renameMany || /No handler registered/.test(String(err)) ? 'restart' : 'failed' };
    }
    els.ok.disabled = false;
    if (!st) return;
    if (r.error === 'restart') { els.err.textContent = 'Folio was updated: close it fully and open it again, then rename. Nothing was renamed.'; return; }
    if (r.error === 'failed') { els.err.textContent = 'Something went wrong. Nothing was renamed.'; return; }
    if (r.error === 'exists') { els.err.textContent = `Already taken here: ${r.names.slice(0, 3).join(', ')}${r.names.length > 3 ? '…' : ''}. Nothing was renamed.`; return; }
    if (r.error) { els.err.textContent = 'Those names aren\'t allowed. Nothing was renamed.'; return; }
    Tags.move(r.pairs);
    if (r.failed.length) U.toast(`Couldn't rename ${r.failed.join(', ')} (open in another app?)`);
    finish(r.pairs);
  }

  /** → Promise<[[src, to]] | null> */
  function run(groups) {
    if (!dlg) build();
    if (st) finish(null);
    return new Promise((resolve) => {
      st = { groups, resolve };
      const files = groups.reduce((n, g) => n + g.files.length, 0);
      els.title.textContent = `Rename ${groups.length} item${groups.length === 1 ? '' : 's'}${files > groups.length ? ` (${files} files with stacked versions)` : ''}`;
      els.name.value = guessName(groups);
      els.start.value = '1';
      preview();
      dlg.showModal();
      els.name.focus();
      els.name.select();
    });
  }

  return { run };
})();
