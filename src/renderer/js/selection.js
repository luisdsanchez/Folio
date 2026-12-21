'use strict';
/* U.Selection: library multi-select. A Set of paths (survives refreshes / watcher updates),
 * a cursor (keyboard + inspector) and a range anchor, both kept as paths.
 * click(i, {toggle, range}) = click / Ctrl / Shift; marquee drag on empty space (Ctrl adds),
 * auto-scrolling near the edges via U.smooth. */

U.Selection = class {
  /** o.grid (U.Masonry), o.items () => items, o.onChange () => void (status / inspector) */
  constructor(o) {
    Object.assign(this, o, { paths: new Set(), curPath: null, anchorPath: null, dragged: false });
  }

  get size() { return this.paths.size; }
  has(e) { return !!e && this.paths.has(e.path); }
  /** Selected items in display order. */
  list() { return this.items().filter((e) => !e.header && this.paths.has(e.path)); }
  get cur() { return this.curPath == null ? -1 : this.items().findIndex((e) => e.path === this.curPath); }
  /** The item the inspector / Enter / Space act on: the cursor if selected, else the first selected. */
  current() { const e = this.items()[this.cur]; return this.has(e) ? e : this.list()[0] || null; }

  click(i, { toggle = false, range = false } = {}) {
    const items = this.items();
    const e = items[i];
    if (e?.header) return;
    if (!e) { this.clear(); return; }
    const a = range && this.anchorPath != null ? items.findIndex((x) => x.path === this.anchorPath) : -1;
    if (a >= 0) {
      if (!toggle) this.paths.clear(); // Ctrl+Shift adds the range
      for (let k = Math.min(a, i); k <= Math.max(a, i); k++) if (!items[k].header) this.paths.add(items[k].path);
    } else if (toggle) {
      if (!this.paths.delete(e.path)) this.paths.add(e.path);
      this.anchorPath = e.path;
    } else {
      this.paths = new Set([e.path]);
      this.anchorPath = e.path;
    }
    this.curPath = e.path;
    this._changed();
  }

  all() {
    const real = this.items().filter((e) => !e.header);
    this.paths = new Set(real.map((e) => e.path));
    this.curPath ??= real[0]?.path ?? null;
    this._changed();
  }

  clear() {
    this.paths.clear();
    this.curPath = this.anchorPath = null;
    this._changed();
  }

  /** After the items changed: drop paths that are gone (or everything, if !keep). */
  sync(keep) {
    if (!keep) { this.paths.clear(); this.curPath = this.anchorPath = null; return this._spot(); }
    const here = new Set(this.items().map((e) => e.path));
    for (const p of this.paths) if (!here.has(p)) this.paths.delete(p);
    if (!here.has(this.curPath)) this.curPath = null;
    if (!here.has(this.anchorPath)) this.anchorPath = null;
    this._spot();
  }

  paint() {
    const items = this.items();
    for (const [i, el] of this.grid.mounted) el.classList.toggle('selected', this.paths.has(items[i]?.path));
    this._spot();
  }

  /** .grid.spot dims the unselected tiles while anything is selected. */
  _spot() { this.grid.container.classList.toggle('spot', this.paths.size > 0); }

  _changed() { this.paint(); this.onChange?.(); }

  // ------------------------------------------------------------ marquee
  /** Drag on empty space inside `wrap` (the grid's scroller) to box-select. */
  marquee(wrap) {
    const c = this.grid.container;
    let start = null;
    let base = null;
    let box = null;
    let last = null;
    let raf = 0;
    const pt = (ev) => { const r = c.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };

    const update = () => {
      const p = pt(last);
      const x0 = Math.min(start.x, p.x); const x1 = Math.max(start.x, p.x);
      const y0 = Math.min(start.y, p.y); const y1 = Math.max(start.y, p.y);
      Object.assign(box.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      const items = this.items();
      this.paths = new Set(base);
      this.grid.pos.forEach((q, i) => {
        if (q.c >= 0 && q.x < x1 && q.x + q.w > x0 && q.y < y1 && q.y + q.h > y0) this.paths.add(items[i].path);
      });
      this.paint();
    };

    const edgeScroll = () => {
      raf = 0;
      if (!start) return;
      const r = wrap.getBoundingClientRect();
      const y = last.clientY;
      const v = y < r.top + 40 ? -(r.top + 40 - y) : y > r.bottom - 40 ? y - (r.bottom - 40) : 0;
      if (v) { U.smooth.by(wrap, 0, Math.max(-40, Math.min(40, v * 0.6))); update(); }
      raf = requestAnimationFrame(edgeScroll);
    };

    const move = (ev) => {
      last = ev;
      if (!box) {
        const p = pt(ev);
        if (Math.hypot(p.x - start.x, p.y - start.y) < 5) return;
        box = c.appendChild(document.createElement('div'));
        box.className = 'marquee';
        this.dragged = true;
        raf = requestAnimationFrame(edgeScroll);
      }
      update();
    };

    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      cancelAnimationFrame(raf);
      start = null;
      if (!box) return;
      box.remove();
      box = null;
      const hit = this.list();
      if (hit.length) { this.curPath = hit[0].path; this.anchorPath ??= hit[0].path; }
      this.onChange?.();
      setTimeout(() => { this.dragged = false; }, 0); // swallow the click that follows mouseup
    };

    wrap.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0 || ev.target.closest('.tile, .sec-head')) return;
      if (ev.clientX - wrap.getBoundingClientRect().left >= wrap.clientWidth) return; // scrollbar
      start = pt(ev);
      last = ev;
      base = ev.ctrlKey ? new Set(this.paths) : new Set();
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }
};
