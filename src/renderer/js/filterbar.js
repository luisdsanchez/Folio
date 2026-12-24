'use strict';
/* FilterBar: the Library's one search box. Plain text filters names. Typing "#" suggests tags,
 * "." suggests types (also listed on focus when empty); ↑↓ + Enter/Tab picks. Picked tags/types
 * show as lit chips on the toolbar (js/quickbar.js), not in here (user: chips in the box were
 * hard to find). Esc clears the text, then every pick; × clears all. A bookmark button saves
 * the filtered view to Favorites (Library.saveView). */

window.FilterBar = (() => {
  const { $, h } = U;
  let els = {}, opts, sugg = [], hi = 0;

  function init(o) {
    opts = o;
    els = { bar: $('#filterBar'), chips: $('#fbChips'), input: $('#libSearch'), save: $('#fbSave'), clear: $('#fbClear'), list: $('#fbSuggest') };
    els.input.oninput = () => { suggest(); if (!token()) opts.onText(); };
    els.input.onfocus = suggest;
    els.input.onblur = () => setTimeout(hide, 120); // a click on a suggestion lands first
    els.input.onkeydown = key;
    els.bar.onclick = (e) => { if (e.target === els.bar || e.target === els.chips) els.input.focus(); };
    els.save.onclick = () => opts.onSave();
    els.clear.onclick = () => clearAll();
  }

  /** "#wi" / ".ps" being typed → { kind, q }, else null (plain name search). */
  function token() {
    const v = els.input.value.trimStart();
    if (v.startsWith('#')) return { kind: 'tag', q: v.slice(1).toLowerCase() };
    if (/^\.[a-z0-9]*$/i.test(v)) return { kind: 'type', q: v.slice(1).toLowerCase() };
    return null;
  }
  /** Name filter text ('' while a #tag / .type is being typed). */
  const text = () => (token() ? '' : els.input.value.trim().toLowerCase());
  const active = () => !!(text() || Tags.filtering() || Tags.excluding() || Types.active());

  function suggest() {
    const t = token(), empty = !els.input.value.trim();
    if (!t && !empty) return hide();
    const tags = Tags.list().filter((x) => !Tags.pickedNames().includes(x.name) && (!t || (t.kind === 'tag' && x.name.toLowerCase().includes(t.q))));
    const types = Types.available().filter(([x]) => !Types.picked().includes(x) && (!t || (t.kind === 'type' && x.startsWith(t.q))));
    sugg = [...tags.map((x) => ({ tag: x })), ...types.map(([x, n]) => ({ type: x, n }))].slice(0, 12);
    hi = 0;
    if (!sugg.length) return hide();
    paint();
  }
  function paint() {
    els.list.replaceChildren(...sugg.map((s, i) => {
      const li = s.tag
        ? h('li', {}, h('i', { class: 'dot', style: `--c:${s.tag.color}` }), h('span', {}, `#${s.tag.name}`))
        : h('li', { class: 'ty' }, h('span', {}, `.${s.type}`), h('b', {}, String(s.n)));
      li.classList.toggle('hi', i === hi);
      li.onmousedown = (e) => { e.preventDefault(); take(i); };
      return li;
    }));
    els.list.hidden = false;
  }
  function hide() { els.list.hidden = true; sugg = []; }

  function take(i) {
    const s = sugg[i];
    if (!s) return;
    els.input.value = '';
    hide();
    if (s.tag) Tags.toggle(s.tag.name); else Types.toggle(s.type);
    els.input.focus();
  }

  function clearAll() {
    els.input.value = '';
    hide();
    const had = Tags.filtering() || Tags.excluding() || Types.active();
    Types.setPicked([]); Types.setExcluded([]); Tags.setPicked([]); Tags.setExcluded([]);
    if (had) opts.onChips(); else opts.onText();
  }

  function key(e) {
    if (!els.list.hidden && sugg.length) {
      if (e.key === 'ArrowDown') { hi = (hi + 1) % sugg.length; paint(); e.preventDefault(); return; }
      if (e.key === 'ArrowUp') { hi = (hi + sugg.length - 1) % sugg.length; paint(); e.preventDefault(); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && token()) { take(hi); e.preventDefault(); return; }
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (!els.list.hidden && els.input.value) { els.input.value = ''; hide(); opts.onText(); }
      else if (els.input.value) { els.input.value = ''; opts.onText(); }
      else if (Tags.filtering() || Tags.excluding() || Types.active()) clearAll();
      else opts.onLeave();
    } else if (e.key === 'Enter') opts.onLeave();
  }

  /** Buttons + placeholder from the shared state; called on every Library refresh. */
  function render() {
    const on = active();
    els.save.hidden = !on;
    els.clear.hidden = !on;
    els.input.placeholder = Tags.deep() ? 'Search this folder + subfolders (#tag, .type)' : 'Search this folder (#tag, .type)';
    els.bar.classList.toggle('on', on);
  }

  const focus = () => { els.input.focus(); els.input.select(); };
  const setText = (q) => { els.input.value = q || ''; };
  const raw = () => (token() ? '' : els.input.value.trim()); // a half-typed #tag / .type isn't a name filter

  return { init, text, raw, render, focus, setText, active, clearAll, el: () => els.input };
})();
