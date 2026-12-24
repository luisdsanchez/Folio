'use strict';
/* QuickBar: the Library's tag chips, on the toolbar between the crumbs and the star (#quickBar),
 * and file-type chips in the bar at the bottom of the Library (#typeBar) (they replaced the Tags panel). Every tag first (Safe-mode / reference ones too), "+" = new tag,
 * then types (most common) and "Other files" (Types.setShowAll, the old Show all files).
 * Left click toggles only these (solid accent), right click toggles hide these (eye-off, struck
 * through); session only (Tags/Types.setState). Tag chips: drop files = tag them (Tags.wireTag),
 * Shift+click or Shift+right-click = tag menu. Several "only" tags: any/all switch. Tags/Types call render() after
 * every change. Overflow scrolls sideways: wheel (U.smooth) or drag; a fade marks each side with more. */

window.QuickBar = (() => {
  const { $, h } = U;
  let el, typeEl;

  function init() {
    el = $('#quickBar');
    typeEl = $('#typeBar');
    for (const bar of [el, typeEl]) scroller(bar);
    render();
  }

  /** Fades on the sides with more chips + drag to scroll (a drag never clicks the chip under it). */
  function scroller(bar) {
    const fades = () => {
      const max = bar.scrollWidth - bar.clientWidth;
      bar.classList.toggle('more-l', bar.scrollLeft > 1);
      bar.classList.toggle('more-r', bar.scrollLeft < max - 1);
    };
    bar._fades = fades;
    bar.addEventListener('scroll', fades, { passive: true });
    new ResizeObserver(fades).observe(bar);
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('input') || bar.scrollWidth <= bar.clientWidth) return;
      drag = { x: e.clientX, left: bar.scrollLeft, id: e.pointerId, moved: false };
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(dx) < 5) return;
        drag.moved = true;
        bar.setPointerCapture(drag.id);
        bar.classList.add('dragging');
        U.smooth.stop(bar);
      }
      bar.scrollLeft = drag.left - dx; // direct manipulation: follows the pointer 1:1 (U.smooth adopts it when idle)
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) { // swallow the click that ends the drag
        bar.addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true });
        setTimeout(() => bar.classList.remove('dragging'), 0);
      }
      drag = null;
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  }

  const NEXT = {
    off: 'Click: show only these · right-click: hide these',
    on: 'Showing only these · click: show everything · right-click: hide these',
    hide: 'Hidden · right-click: show them again · click: show only these',
  };
  /** Left click toggles 'on', right click toggles 'hide'. */
  function wireStates(b, get, set, menu) {
    b.addEventListener('mousedown', (e) => e.preventDefault()); // no focus ring after a click (Shift shows it)
    b.onclick = (e) => { if (!(menu && e.shiftKey)) set(get() === 'on' ? 'off' : 'on'); };
    b.addEventListener('contextmenu', (e) => { if (menu && e.shiftKey) return; e.preventDefault(); set(get() === 'hide' ? 'off' : 'hide'); });
  }
  /** A chip in state `st`: on = solid, hide = eye-off icon + struck-through label. */
  function chip(cls, st, title, lead, label, n) {
    return h('button', { class: `qb-chip ${cls}${st === 'off' ? '' : ` ${st}`}`, 'aria-pressed': st === 'off' ? 'false' : st === 'on' ? 'true' : 'mixed', title: `${title}\n${NEXT[st]}` },
      st === 'hide' ? h('i', { class: 'qb-eye', html: Tags.EYE_OFF }) : lead, h('span', { class: 'qb-label' }, label), h('b', {}, n ? String(n) : ''));
  }

  function render() {
    if (!el || !window.Types || !window.Tags) return;
    const counts = Tags.counts();
    const tagChips = Tags.list().map((t) => {
      const n = counts[t.name] || 0;
      const b = chip('qb-tag', Tags.state(t.name), `${t.name}${n ? ` · ${n} here` : ''} · drop files to tag them`,
        h('i', { class: 'dot', style: `--c:${t.color}` }), t.name, n);
      wireStates(b, () => Tags.state(t.name), (st) => Tags.setState(t.name, st), true);
      const menu = (e) => { if (e.shiftKey) { e.preventDefault(); e.stopPropagation(); Tags.menu(t, b); } };
      b.addEventListener('click', menu); // Shift+click or Shift+right-click: tag menu
      b.addEventListener('contextmenu', menu);
      const g = Tags.group(t.name);
      if (g) b.title += g === 'safe' ? '\nRight-click hides it with Safe mode on (all Safe-mode tags); showing it turns Safe mode off'
        : '\nRight-click hides it with Hide refs (all reference tags); showing it turns Hide refs off';
      b.title += '\nShift+click: rename, colour, delete…';
      Tags.wireTag(b, t); // drop files = tag
      return b;
    });
    if (Tags.list().length > 1) { // Any/All for several "only these" tags: always there, first in the row
      const every = Tags.matchMode() === 'all', live = Tags.pickedNames().length > 1;
      const opt = (m, label, title) => {
        const b = h('button', { class: `qb-seg-b${(m === 'all') === every ? ' on' : ''}`, title, 'aria-pressed': String((m === 'all') === every) }, label);
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.onclick = () => Tags.setMatch(m);
        return b;
      };
      tagChips.unshift(h('div', { class: `qb-seg${live ? '' : ' idle'}`, role: 'group', 'aria-label': 'Match tags' },
        opt('any', 'Any', 'With several tags picked: files with ANY of them'),
        opt('all', 'All', 'With several tags picked: only files with ALL of them')));
    }
    const add = h('button', { class: 'qb-chip qb-new', title: 'New tag (drop files here to tag them with it)', 'aria-label': 'New tag' }, '+');
    add.onclick = () => Tags.newTag(null, add);
    Tags.wireDrop(add, (paths) => Tags.newTag(paths, add));
    tagChips.push(add);

    const types = Types.available();
    for (const x of [...Types.picked(), ...Types.excluded()]) if (!types.some(([t]) => t === x)) types.push([x, 0]);
    const typeChip = ([x, n]) => {
      const b = chip('qb-type', Types.state(x), `.${x} files${n ? ` · ${n} here and in subfolders` : ''}`, null, h('span', { class: `ext ext-${x}` }, x), n);
      wireStates(b, () => Types.state(x), (st) => Types.setState(x, st));
      return b;
    };
    // Art/image types, then the Other files chip, then (when shown) the other types it reveals.
    const typeChips = types.filter(([x]) => Types.listed(x)).map(typeChip);
    const others = types.filter(([x]) => !Types.listed(x)).map(typeChip);
    const all = Types.showAll(), nOther = Types.otherCount();
    if (nOther || all) {
      const b = h('button', { class: `qb-chip qb-other${all ? ' on' : ''}`, 'aria-pressed': String(all),
        title: all ? 'Non-image files shown in the grid (click to hide them)' : 'Show other files too (text, PureRef boards, archives…)' },
      h('span', {}, all ? 'Hide other files' : 'Other files'), h('b', {}, nOther ? String(nOther) : ''));
      b.onclick = () => Types.setShowAll(!all);
      typeChips.push(b);
    }
    typeChips.push(...others);
    el.replaceChildren(...tagChips);
    typeEl.replaceChildren(...typeChips);
    el._fades(); typeEl._fades();
  }

  return { init, render };
})();
