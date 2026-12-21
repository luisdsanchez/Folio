'use strict';
/* U.Masonry: virtualized Pinterest-style grid. Items with `header` span all columns.
 * Only tiles within `overscan` viewports are in the DOM; onSync() fires after each sync.
 * Strict sort order: shortest column, leftmost on ties (layout depends only on column count).
 * Rearranging never jumps:
 *  - FLIP glide: on column-count / aspect changes, mounted tiles animate (transform
 *    only, compositor-cheap) from where they visibly are to where they belong;
 *  - an anchor tile stays fixed on screen (U.smooth.shift);
 *  - frozen boxes: each item's place depends on every item before it, so once a tile has been
 *    mounted, it and everything before it keep their height (`_fz`) even if a real aspect
 *    arrives later (the picture is cropped to the box). Late aspects only reshape tiles
 *    nobody has seen. A different column width (zoom, resize) or thaw() lets real shapes in. */

U.Masonry = class {
  /**
   * @param o.scroller  scrolling element (gets data-scroller for U.loader)
   * @param o.container absolutely-positioned tiles live here
   * @param o.heightOf  (item, colW) => tile height in px
   * @param o.mount     (item, i) => element ; o.unmount(el, item)
   */
  constructor(o) {
    Object.assign(this, { gap: 12, overscan: 1, tile: 180, minCols: 1, headerH: 34, items: [], pos: [], mounted: new Map(), frozenTo: -1 }, o);
    this.scroller.dataset.scroller = '';
    this.scroller.addEventListener('scroll', () => this._syncSoon(), { passive: true });
    new ResizeObserver(() => this.layout(this.anchorAt())).observe(this.scroller);
  }

  /** `keep`: tiles whose item object is still in `items` stay mounted (no reload, no
   *  flicker) and everything glides to its new place; only new/changed items mount. */
  setItems(items, { keep = false, anchor = null } = {}) {
    const at = keep ? new Map(items.map((it, i) => [it, i])) : null;
    const old = this.mounted;
    this.mounted = new Map();
    for (const [i, el] of old) {
      const j = at?.get(this.items[i]);
      if (j == null || this.items[i].header) { this.unmount?.(el, this.items[i]); el.remove(); continue; }
      el.dataset.i = j;
      this.mounted.set(j, el);
    }
    if (!keep) for (const it of items) delete it._fz; // fresh view: real shapes
    this.items = items;
    this.frozenTo = -1; // indices moved; _freeze() re-walks up to the mounted tiles
    this.layout(anchor, { animate: keep });
  }

  setTile(px, anchor) { this.tile = px; this.layout(anchor); }

  colsFor(tile) { return Math.max(this.minCols, Math.floor((this.container.clientWidth + this.gap) / (tile + this.gap))); }
  /** Tile size that yields exactly `cols` columns (mid-band, so it's stable). */
  tileFor(cols) { return (this.container.clientWidth + this.gap) / (cols + 0.5) - this.gap; }

  /** Freeze items 0..(last mounted): their boxes stay as laid out (see header). */
  _freeze() {
    let max = -1;
    for (const i of this.mounted.keys()) if (i > max) max = i;
    for (let i = this.frozenTo + 1; i <= max; i++) {
      const it = this.items[i], p = this.pos[i];
      if (it && p && !it.header && !it._fz) it._fz = { w: p.w, h: p.h };
    }
    if (max > this.frozenTo) this.frozenTo = max;
  }
  /** Drop frozen boxes (heights changed for another reason: names row, square grid). */
  thaw() {
    for (const it of this.items) delete it._fz;
    this.frozenTo = -1;
  }

  /** Record an item's real aspect (h/w); relayout soon, anchored. */
  setAspect(i, aspect) {
    const it = this.items[i];
    if (!it || !aspect || Math.abs((it.aspect || 0) - aspect) < 0.01) return;
    it.aspect = aspect;
    if (it._fz) return; // seen: its box stays (the new shape shows after a zoom / refresh)
    // Unseen tile (nothing mounted moves): lay out next frame (a probe batch lands in one go).
    const soon = i > this.frozenTo;
    if (this._relayoutT && (!soon || this._relayoutSoon)) return;
    clearTimeout(this._relayoutT);
    this._relayoutSoon = soon;
    this._relayoutT = setTimeout(() => { this._relayoutT = 0; this.layout(this.anchorAt(), { animate: true }); }, soon ? 0 : 120);
  }

  _off() { return this.container.offsetTop; } // container's top inside the scroller content

  _rects() { return new Map([...this.mounted.values()].map((el) => [el, el.getBoundingClientRect()])); }
  colW(cols) { return (this.container.clientWidth - this.gap * (cols - 1)) / cols; }

  /** Live zoom: scale the whole grid toward `cols` around client point `pt` (fixed for
   *  the gesture), no reflow. Call zoomCommit() when the gesture settles. */
  zoomPreview(cols, pt) {
    const c = this.container;
    if (!this._zoom) {
      const cr = c.getBoundingClientRect();
      this._zoom = { pt };
      c.style.transformOrigin = `${pt.x - cr.left}px ${pt.y - cr.top}px`;
      void c.offsetWidth;
      c.classList.add('zooming');
    }
    const s = this.colW(cols) / this.colW(this.cols);
    this._zoom.s = s;
    c.style.transform = `scale(${s})`;
    this.overscan = Math.max(1, Math.ceil(1 / s)); // zoomed out: more rows are visible
    this.sync();
  }

  /** End a live zoom: reflow at `px`, keeping the tile under the gesture point fixed and
   *  gliding every tile from where it visibly is (scaled) to its new place. */
  zoomCommit(px) {
    const z = this._zoom;
    if (!z) return this.setTile(px, this.anchorAt(this.center()));
    this._zoom = null;
    const c = this.container;
    const before = this._rects(); // visual (scaled) rects
    const hit = document.elementFromPoint(z.pt.x, z.pt.y)?.closest('.tile');
    let anchor = null;
    if (hit && c.contains(hit) && this.pos[Number(hit.dataset.i)]) {
      const r = before.get(hit) || hit.getBoundingClientRect();
      anchor = { i: Number(hit.dataset.i), y: z.pt.y - this.scroller.getBoundingClientRect().top, fy: Math.min(1, Math.max(0, (z.pt.y - r.top) / r.height)) };
    }
    c.classList.remove('zooming');
    c.style.transform = c.style.transformOrigin = '';
    this.overscan = 1;
    this.tile = px;
    this.layout(anchor || this.anchorAt(this.center()), { before });
  }

  layout(anchor, { animate = false, before = null } = {}) {
    if (this._zoom) return; // mid live-zoom: zoomCommit() lays out
    const W = this.container.clientWidth;
    if (!W) return;
    const { gap } = this;
    const cols = this.colsFor(this.tile);
    const colW = (W - gap * (cols - 1)) / cols;
    const colH = new Array(cols).fill(0);
    const flip = this.mounted.size > 0 && (before || animate || (this.cols && cols !== this.cols));
    if (flip && !before) before = this._rects();
    this.cols = cols;

    // Strict order: each item goes to the shortest column (leftmost on ties), so a given
    // column count always yields the same layout, reading in sort order.
    this.pos = this.items.map((it) => {
      if (it.header) {
        const top = Math.max(...colH);
        const y = top ? top + 10 : 0;
        colH.fill(y + this.headerH + gap);
        return { x: 0, y, w: W, h: this.headerH, c: -1 };
      }
      let c = 0;
      for (let k = 1; k < cols; k++) if (colH[k] < colH[c] - 0.5) c = k;
      if (it._fz && Math.abs(it._fz.w - colW) > 0.5) delete it._fz; // new column width: real shapes
      const h = it._fz ? it._fz.h : Math.round(this.heightOf(it, colW));
      const p = { x: c * (colW + gap), y: colH[c], w: colW, h, c };
      colH[c] += h + gap;
      return p;
    });
    this.container.style.height = `${Math.max(0, Math.max(...colH) - gap)}px`;
    for (const [i, el] of this.mounted) this._place(el, this.pos[i]);

    const p = anchor && this.pos[anchor.i];
    if (p) U.smooth.shift(this.scroller, this._off() + p.y + anchor.fy * p.h - anchor.y - this.scroller.scrollTop);
    this.sync();
    if (flip) this._flip(before);
  }

  /** Animate mounted tiles from their visible rects (`before`) to their new places. */
  _flip(before) {
    const c = this.container;
    c.classList.remove('flip'); // start state must apply without transition
    const cr = c.getBoundingClientRect();
    const moves = [];
    for (const [i, el] of this.mounted) {
      const b = before.get(el);
      if (!b) continue; // newly mounted: appears in place
      const p = this.pos[i];
      const dx = b.left - (cr.left + p.x);
      const dy = b.top - (cr.top + p.y);
      const sx = b.width / p.w;
      const sy = b.height / p.h;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.004 && Math.abs(sy - 1) < 0.004) continue;
      el.style.transform = `translate(${p.x + dx}px,${p.y + dy}px) scale(${sx},${sy})`;
      moves.push([el, p]);
    }
    if (!moves.length) return;
    void c.offsetWidth; // commit start positions
    c.classList.add('flip');
    for (const [el, p] of moves) el.style.transform = `translate(${p.x}px,${p.y}px)`;
    clearTimeout(this._flipT);
    this._flipT = setTimeout(() => c.classList.remove('flip'), 300);
  }

  _place(el, p) {
    el.style.transform = `translate(${p.x}px,${p.y}px)`;
    el.style.width = `${p.w}px`;
    el.style.height = `${p.h}px`;
  }

  _syncSoon() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.sync(); });
  }

  sync() {
    const vh = this.scroller.clientHeight;
    const top = this.scroller.scrollTop - this._off() - vh * this.overscan;
    const bottom = top + vh * (1 + 2 * this.overscan);
    for (const [i, el] of this.mounted) {
      const p = this.pos[i];
      if (!p || p.y + p.h < top || p.y > bottom) { this.unmount?.(el, this.items[i]); el.remove(); this.mounted.delete(i); }
    }
    const frag = document.createDocumentFragment();
    this.pos.forEach((p, i) => {
      if (p.y + p.h < top || p.y > bottom || this.mounted.has(i)) return;
      const el = this.mount(this.items[i], i);
      el.dataset.i = i;
      this._place(el, p);
      this.mounted.set(i, el);
      frag.append(el);
    });
    this.container.append(frag);
    this._freeze();
    this.onSync?.();
  }

  /** Item indices overlapping [view - above, view + below] (in viewports), top to bottom. */
  range(above = 0, below = 0) {
    const vh = this.scroller.clientHeight;
    const top = this.scroller.scrollTop - this._off() - vh * above;
    const bottom = this.scroller.scrollTop - this._off() + vh * (1 + below);
    const out = [];
    this.pos.forEach((p, i) => { if (p.y + p.h >= top && p.y <= bottom) out.push(i); });
    return out.sort((a, b) => this.pos[a].y - this.pos[b].y);
  }

  el(i) { return this.mounted.get(i); }

  /** Anchor = tile under the point (client coords), else the tile nearest to it; with no
   *  point, the first visible tile. Computed from layout data, so gaps don't matter. */
  anchorAt(point) {
    const sRect = this.scroller.getBoundingClientRect();
    const off = this._off();
    const st = this.scroller.scrollTop;
    let i = -1;
    let y;
    if (point) {
      const cx = point.x - this.container.getBoundingClientRect().left;
      const cy = point.y - sRect.top + st - off; // content coords
      let best = Infinity;
      this.pos.forEach((p, k) => {
        if (p.c < 0) return; // skip section headers
        const dx = cx < p.x ? p.x - cx : cx > p.x + p.w ? cx - p.x - p.w : 0;
        const dy = cy < p.y ? p.y - cy : cy > p.y + p.h ? cy - p.y - p.h : 0;
        const d = dx * dx + dy * dy;
        if (d < best) { best = d; i = k; }
      });
      if (i >= 0) y = point.y - sRect.top;
    }
    if (i < 0) {
      let best = Infinity;
      this.pos.forEach((p, k) => { const vy = off + p.y - st; if (vy + p.h > 0 && vy < best) { best = vy; i = k; } });
      if (i < 0) return null;
      y = off + this.pos[i].y - st;
    }
    const p = this.pos[i];
    return { i, y, fy: Math.min(1, Math.max(0, (y + st - off - p.y) / p.h)) };
  }

  /** Client point at the centre of the visible area (zoom anchor). */
  center() {
    const r = this.scroller.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  /** Spatial neighbour for arrow keys. */
  neighbor(i, key) {
    const p = this.pos[i];
    if (!p || p.c < 0) return i;
    const cy = p.y + p.h / 2;
    let best = i;
    let bd = Infinity;
    this.pos.forEach((q, k) => {
      if (k === i || q.c < 0) return;
      let d;
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        if (q.c !== p.c || (key === 'ArrowUp' ? q.y >= p.y : q.y <= p.y)) return;
        d = Math.abs(q.y - p.y);
      } else {
        if (q.c !== p.c + (key === 'ArrowLeft' ? -1 : 1)) return;
        d = Math.abs(q.y + q.h / 2 - cy);
      }
      if (d < bd) { bd = d; best = k; }
    });
    return best;
  }

  /** Smoothly bring item i into view. */
  reveal(i, pad = 12) {
    const p = this.pos[i];
    if (!p) return;
    const sc = this.scroller;
    const y = this._off() + p.y;
    if (y - pad < sc.scrollTop) U.smooth.to(sc, { y: y - pad });
    else if (y + p.h + pad > sc.scrollTop + sc.clientHeight) U.smooth.to(sc, { y: y + p.h + pad - sc.clientHeight });
  }
};
