'use strict';
/* U.confirm({ message, detail, ok, danger }) → Promise<boolean>: Folio's own yes/no pop-up
   (replaces the Windows message box). Cancel has focus, so Enter alone never deletes;
   Esc / Cancel / clicking outside = no. `danger` (default: ok is Delete/Move) paints ok red. */

U.confirm = (() => {
  const { h } = U;
  let dlg = null;
  let els = {};
  let done = null;

  function build() {
    els = {
      msg: h('h2', {}),
      detail: h('p', { class: 'cf-detail' }),
      ok: h('button', { type: 'button', class: 'btn primary', onclick: () => finish(true) }),
      cancel: h('button', { type: 'button', class: 'btn', onclick: () => finish(false) }, 'Cancel'),
    };
    dlg = h('dialog', { class: 'confirm', 'aria-label': 'Confirm' },
      h('div', { class: 'dlg-head' }, els.msg),
      els.detail,
      h('div', { class: 'dlg-foot' }, h('div', { class: 'spacer' }), els.cancel, els.ok));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }); // Esc
    dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(false); }); // backdrop
    dlg.addEventListener('keydown', (e) => e.stopPropagation()); // no app shortcuts underneath
    document.body.append(dlg);
  }

  function finish(v) {
    if (!done) return;
    const r = done;
    done = null;
    dlg.close();
    r(v);
  }

  return ({ message, detail, ok = 'OK', danger } = {}) => {
    if (!dlg) build();
    if (done) finish(false);
    els.msg.textContent = message;
    els.detail.textContent = detail || '';
    els.detail.hidden = !detail;
    els.ok.textContent = ok;
    els.ok.classList.toggle('danger-fill', danger ?? /^(delete|move)/i.test(ok));
    return new Promise((resolve) => {
      done = resolve;
      dlg.showModal();
      els.cancel.focus();
    });
  };
})();
