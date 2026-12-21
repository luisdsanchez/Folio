'use strict';
/* Rename pop-up (F2 / menu "Rename" / after Ctrl+G). Rename.run(entry) → new path | null.
   Selects the name without its extension; Enter renames, Esc cancels. Never overwrites:
   a taken name shows an error in the box. Tags follow the file. */

window.Rename = (() => {
  const { h, basename } = U;
  let dlg = null;
  let els = {};
  let st = null; // { entry, resolve }

  const BAD = /[<>:"/\\|?*\x00-\x1f]/;
  const ERRORS = {
    invalid: 'A name can\'t contain < > : " / \\ | ? * or end with a dot or space.',
    exists: 'Something with that name is already here.',
  };

  function build() {
    els = {
      title: h('h2', {}),
      input: h('input', { type: 'text', class: 'rn-input', spellcheck: 'false' }),
      err: h('p', { class: 'rn-err' }),
      ok: h('button', { type: 'submit', class: 'btn primary' }, 'Rename'),
    };
    const form = h('form', { method: 'dialog' },
      h('div', { class: 'dlg-head' }, els.title),
      h('div', { class: 'rn-body' }, els.input, els.err),
      h('div', { class: 'dlg-foot' }, h('div', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'), els.ok));
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    dlg = h('dialog', { class: 'rename', 'aria-label': 'Rename' }, form);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); }); // Esc
    els.input.addEventListener('input', () => { els.err.textContent = ''; });
    els.input.addEventListener('keydown', (e) => e.stopPropagation()); // no grid shortcuts while typing
    document.body.append(dlg);
  }

  function finish(path) {
    if (!st) return;
    const { resolve } = st;
    st = null;
    dlg.close();
    resolve(path);
  }

  async function submit() {
    const name = els.input.value.trim();
    const { entry } = st;
    if (!name || name === entry.name) return finish(null);
    if (BAD.test(name) || /[. ]$/.test(name)) { els.err.textContent = ERRORS.invalid; return; }
    els.ok.disabled = true;
    const r = await window.easel.rename(entry.path, name);
    els.ok.disabled = false;
    if (!st) return;
    if (r.error) {
      els.err.textContent = ERRORS[r.error] || (/EBUSY|EPERM|EACCES/.test(r.error) ? 'It\'s open in another app (close it there first).' : 'Couldn\'t rename it.');
      return;
    }
    Tags.move([[entry.path, r.to]]);
    finish(r.to);
  }

  /** → Promise<new path | null> */
  function run(entry) {
    if (!dlg) build();
    if (st) finish(null);
    return new Promise((resolve) => {
      st = { entry, resolve };
      els.title.textContent = entry.isDir ? 'Rename folder' : 'Rename file';
      els.input.value = entry.name || basename(entry.path);
      els.err.textContent = '';
      dlg.showModal();
      els.input.focus();
      const dot = entry.isDir ? -1 : els.input.value.lastIndexOf('.');
      els.input.setSelectionRange(0, dot > 0 ? dot : els.input.value.length);
    });
  }

  return { run };
})();
