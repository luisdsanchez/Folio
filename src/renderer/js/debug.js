'use strict';
/* Load debugger (Ctrl+Shift+D): floating panel + tile outlines showing what U.loader
 * is doing. Orange = loading, yellow = queued, grey dashed = paused (off screen),
 * green flash = done. Remembers on/off in localStorage. */

(() => {
  const { h } = U;
  const MAX_LOG = 16;
  let off = null; // unsubscribe
  let panel;
  let log = [];
  const totals = { hits: 0, gen: 0, genMs: 0, cancelled: 0 };
  let gen = null;

  const target = (job) => job.el.closest?.('.tile, .card') || job.el;

  function onLoader(type, job) {
    const el = target(job);
    const state = { queue: 'queued', pause: 'paused', start: 'running', done: 'done', cancel: 'cancelled', drop: 'cancelled' }[type];
    if (el?.dataset) {
      el.dataset.load = state;
      if (type === 'done') setTimeout(() => { if (el.dataset.load === 'done') delete el.dataset.load; }, 700);
    }
    if (type === 'cancel') totals.cancelled++;
    if (type === 'start' || type === 'cancel') push(type === 'start' ? '▶' : '✕', job.label || job.lane, type);
    render();
  }

  function onThumb(ev) {
    const name = ev.file.split(/[\\/]/).pop();
    if (ev.cached) { totals.hits++; push('◆', `cache  ${name}`, 'hit'); }
    else {
      totals.gen++; totals.genMs += ev.ms; gen = ev.gen;
      push('⚙', `${String(ev.ms).padStart(4)}ms  ${name}`, ev.ms > 500 ? 'slow' : 'gen');
    }
    render();
  }

  function push(sym, text, cls) {
    log.unshift({ sym, text, cls });
    if (log.length > MAX_LOG) log.length = MAX_LOG;
  }

  const bar = (n, max) => h('span', { class: 'dbg-bar' }, ...Array.from({ length: max }, (_, i) => h('i', { class: i < n ? 'on' : '' })));

  let raf = 0;
  function render() {
    if (raf || !panel) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const s = U.loader.stats();
      panel.replaceChildren(
        h('div', { class: 'dbg-head' }, h('strong', {}, 'Load debugger'), h('span', {}, 'Ctrl+Shift+D')),
        h('div', { class: 'dbg-row' }, h('span', {}, 'images'), bar(s.active.img, s.lanes.img), `${s.active.img}/${s.lanes.img}`),
        h('div', { class: 'dbg-row' }, h('span', {}, 'folder scans'), bar(s.active.scan, s.lanes.scan), `${s.active.scan}/${s.lanes.scan}`),
        gen && h('div', { class: 'dbg-row' }, h('span', {}, 'generating'), bar(gen.active, gen.max), `${gen.active}/${gen.max} +${gen.waiting} waiting`),
        h('div', { class: 'dbg-stats' },
          h('span', { class: 'q' }, `${s.queued} queued`), h('span', { class: 'p' }, `${s.paused} paused`),
          h('span', {}, `${totals.hits} cache hits`), h('span', {}, `${totals.gen} generated${totals.gen ? ` · avg ${Math.round(totals.genMs / totals.gen)}ms` : ''}`),
          h('span', {}, `${totals.cancelled} cancelled`)),
        h('div', { class: 'dbg-log' }, ...log.map((l) => h('div', { class: l.cls }, h('b', {}, l.sym), l.text))),
      );
    });
  }

  function toggle(on) {
    document.body.classList.toggle('debug-load', on);
    localStorage.setItem('easel-debug', on ? '1' : '');
    if (on && !off) {
      panel = h('div', { class: 'dbg-panel' });
      document.body.append(panel);
      off = U.loader.on(onLoader);
      window.easel.debugThumbs(true, onThumb);
      render();
    } else if (!on && off) {
      off(); off = null;
      window.easel.debugThumbs(false);
      panel.remove(); panel = null;
      document.querySelectorAll('[data-load]').forEach((el) => delete el.dataset.load);
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') { toggle(!off); e.preventDefault(); }
  });
  setInterval(() => off && render(), 500); // pick up scroll-driven queue changes
  if (localStorage.getItem('easel-debug')) toggle(true);
  window.EaselDebug = { toggle };
})();
