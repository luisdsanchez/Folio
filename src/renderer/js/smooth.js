'use strict';
/* U.smooth: every scroll in the app goes through here (see CLAUDE.md).
 * One document wheel listener eases the nearest scrollable ancestor toward an
 * accumulated target. Programmatic: to / by / intoView. Layout compensation: shift. */

U.smooth = (() => {
  const EASE = 0.2; // share of remaining distance per 60 fps frame
  const states = new WeakMap();

  function state(el) {
    let s = states.get(el);
    if (!s) states.set(el, (s = { x: 0, y: 0, tx: 0, ty: 0, raf: 0, last: 0 }));
    if (!s.raf) { s.x = s.tx = el.scrollLeft; s.y = s.ty = el.scrollTop; } // idle: adopt scrollbar/keyboard moves
    return s;
  }
  const maxOf = (el, axis) => (axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth);

  function scrollable(el, axis, delta) {
    const ov = getComputedStyle(el)[axis === 'y' ? 'overflowY' : 'overflowX'];
    if ((ov !== 'auto' && ov !== 'scroll') || maxOf(el, axis) < 1) return false;
    const s = state(el);
    const pos = axis === 'y' ? s.ty : s.tx;
    return delta < 0 ? pos > 0.5 : pos < maxOf(el, axis) - 0.5;
  }

  function frame(el, s, now) {
    const dt = Math.min(64, now - (s.last || now - 16.7));
    s.last = now;
    const k = 1 - Math.pow(1 - EASE, dt / 16.7);
    s.x += (s.tx - s.x) * k;
    s.y += (s.ty - s.y) * k;
    if (Math.abs(s.tx - s.x) < 0.5 && Math.abs(s.ty - s.y) < 0.5) { s.x = s.tx; s.y = s.ty; }
    el.scrollLeft = s.x;
    el.scrollTop = s.y;
    if (s.x === s.tx && s.y === s.ty) { s.raf = 0; s.last = 0; return; }
    s.raf = requestAnimationFrame((t) => frame(el, s, t));
  }

  function to(el, { x, y } = {}) {
    const s = state(el);
    if (x != null) s.tx = Math.max(0, Math.min(maxOf(el, 'x'), x));
    if (y != null) s.ty = Math.max(0, Math.min(maxOf(el, 'y'), y));
    if (!s.raf) s.raf = requestAnimationFrame((t) => frame(el, s, t));
  }
  const by = (el, dx, dy) => { const s = state(el); to(el, { x: s.tx + dx, y: s.ty + dy }); };

  function stop(el) {
    const s = states.get(el);
    if (s?.raf) { cancelAnimationFrame(s.raf); s.raf = 0; s.last = 0; }
  }

  /** Move content by dy instantly without disturbing a running animation (relayout/zoom anchoring). */
  function shift(el, dy) {
    if (!dy) return;
    const s = state(el);
    el.scrollTop += dy;
    s.y += dy;
    s.ty += dy;
  }

  /** Smooth scrollIntoView({ block/inline: 'nearest' }). */
  function intoView(child, container, pad = 12) {
    const c = container.getBoundingClientRect();
    const r = child.getBoundingClientRect();
    const s = state(container);
    const offY = s.ty - container.scrollTop; // measure against where we're heading
    const offX = s.tx - container.scrollLeft;
    let y = s.ty;
    let x = s.tx;
    if (r.top - offY < c.top + pad) y += r.top - offY - c.top - pad;
    else if (r.bottom - offY > c.bottom - pad) y += r.bottom - offY - c.bottom + pad;
    if (r.left - offX < c.left + pad) x += r.left - offX - c.left - pad;
    else if (r.right - offX > c.right - pad) x += r.right - offX - c.right + pad;
    to(container, { x, y });
  }

  document.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.defaultPrevented) return; // Ctrl+wheel = zoom, handled by views
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1;
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const delta = (horizontal ? e.deltaX || e.deltaY : e.deltaY) * unit;
    if (!delta) return;
    // Vertical wheel falls back to horizontal (e.g. board's empty space).
    for (const axis of horizontal ? ['x'] : ['y', 'x']) {
      for (let el = e.target instanceof Element ? e.target : null; el && el !== document.documentElement; el = el.parentElement) {
        if (!scrollable(el, axis, delta)) continue;
        e.preventDefault();
        if (axis === 'y') by(el, 0, delta); else by(el, delta, 0);
        return;
      }
    }
  }, { passive: false });

  return { to, by, stop, shift, intoView };
})();
