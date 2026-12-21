'use strict';
/* TagPick.open(paths, anchor): small tag pop-up for the selection (T key, Inspector "+").
 * Type to search; ↑↓ move; Enter toggles the highlighted tag on all of `paths` (or creates the
 * typed name when nothing matches it exactly); Esc / click outside closes. Each row shows a
 * check (all have it), a dash (some do) or nothing, and its 1–9 shortcut. */

window.TagPick = (() => {
  const { h } = U;
  let pop = null, st = null;

  function close() {
    if (!pop) return;
    pop.remove(); pop = null; st = null;
    document.removeEventListener('pointerdown', outside, true);
  }
  const outside = (e) => { if (pop && !pop.contains(e.target)) close(); };

  function open(paths, anchor) {
    close();
    if (!paths?.length) return;
    const input = h('input', { class: 'tp-q', placeholder: 'Find or create a tag', maxlength: 40, 'aria-label': 'Tag name' });
    const list = h('ul', { class: 'tp-list', role: 'listbox' });
    pop = h('div', { class: 'tagpick', role: 'dialog', 'aria-label': 'Tags' },
      h('div', { class: 'tp-title' }, `Tags · ${paths.length} item${paths.length === 1 ? '' : 's'}`), input, list);
    st = { paths, input, list, i: 0, rows: [] };
    document.body.append(pop);
    place(anchor);
    input.oninput = () => { st.i = 0; render(); };
    input.onkeydown = key;
    render();
    input.focus();
    setTimeout(() => document.addEventListener('pointerdown', outside, true));
  }

  /** Under the anchor (element or {x, y}), kept on screen. */
  function place(anchor) {
    const r = anchor?.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor?.x ?? innerWidth / 2, bottom: anchor?.y ?? innerHeight / 3, top: anchor?.y ?? 0 };
    const w = pop.offsetWidth, hh = pop.offsetHeight;
    let x = Math.min(r.left, innerWidth - w - 8), y = r.bottom + 6;
    if (y + hh > innerHeight - 8) y = Math.max(8, r.top - hh - 6);
    pop.style.left = `${Math.max(8, x)}px`; pop.style.top = `${y}px`;
  }

  function render() {
    const q = st.input.value.trim().toLowerCase();
    const all = Tags.list();
    const rows = all.filter((t) => !q || t.name.toLowerCase().includes(q)).map((t) => ({ t }));
    if (q && !all.some((t) => t.name.toLowerCase() === q)) rows.push({ make: st.input.value.trim() });
    st.rows = rows;
    st.i = Math.min(st.i, Math.max(0, rows.length - 1));
    st.list.replaceChildren(...rows.map((r, i) => {
      let li;
      if (r.make) li = h('li', { class: 'make' }, h('i', { class: 'tp-mark' }, '+'), h('span', {}, `Create “${r.make}”`));
      else {
        const have = st.paths.filter((p) => Tags.tagsOf(p).includes(r.t.name)).length;
        const n = all.indexOf(r.t);
        li = h('li', {}, h('i', { class: `tp-mark${have === st.paths.length ? ' on' : have ? ' some' : ''}` }),
          h('i', { class: 'dot', style: `--c:${r.t.color}` }), h('span', {}, r.t.name), n < 9 ? h('kbd', {}, String(n + 1)) : null);
      }
      li.classList.toggle('hi', i === st.i);
      li.onmousemove = () => { if (st.i !== i) { st.i = i; render(); } };
      li.onclick = () => pick(i);
      return li;
    }));
    if (!rows.length) st.list.append(h('li', { class: 'empty' }, 'No tags yet: type a name'));
  }

  function pick(i) {
    const r = st.rows[i];
    if (!r) return;
    if (r.make) {
      if (Tags.taken(r.make)) return;
      Tags.create(r.make, st.paths);
      st.input.value = '';
    } else Tags.flip(st.paths, r.t.name);
    render();
    st.input.focus();
  }

  function key(e) {
    e.stopPropagation(); // Library keys (Delete, F2, digits…) stay out
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); st.i = Math.min(st.rows.length - 1, st.i + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); st.i = Math.max(0, st.i - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(st.i); }
  }

  return { open, close, isOpen: () => !!pop };
})();
