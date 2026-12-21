'use strict';
/* U.FolderTree: sidebar folder tree rooted at the drives. Children load on expand (one
 * readdir, no stats); expanded paths persist; reveal(path) opens the chain down to the
 * current folder and smooth-scrolls it to the top; refresh(path) re-reads one node (watcher).
 * Synced with the Shelf cards (js/shelf.js): rows carry folder colors (o.color), the open folder's children follow
 * the cards' order (setOrder), hover is mirrored (o.hover / row()). */

U.FolderTree = class {
  /** o.el <ul>, o.scroller, o.open(path), o.menu(path, event), o.expanded: string[] (persisted), o.persist(),
   *  o.color(path) → color name | undefined, o.hover(path | null) */
  constructor(o) {
    Object.assign(this, o, { nodes: new Map(), active: null, order: null });
    this.open_ = new Set(this.expanded.map(U.FolderTree.key));
  }

  /** Case-insensitive, no trailing slash: 'D:\\' → 'd:'. */
  static key(p) { return p?.replace(/[\\/]+$/, '').toLowerCase(); }

  setRoots(paths) {
    this.nodes.clear();
    this.el.replaceChildren(...paths.map((p) => this._node(p, p.replace(/\\$/, ''), 0, 'drive')));
    for (const li of this.nodes.values()) if (this.open_.has(li._key)) this._expand(li, false);
  }

  _node(path, label, depth, ic = 'smallFolder') {
    const chev = U.h('span', { class: 'chev', title: 'Expand' });
    const row = U.h('button', { title: path, dataset: { path }, style: `padding-left:${4 + depth * 12}px` }, chev, U.icon(ic), U.h('span', {}, label));
    const c = this.color?.(path);
    if (c) row.dataset.color = c;
    row.onmouseenter = () => this.hover?.(path);
    row.onmouseleave = () => this.hover?.(null);
    const li = U.h('li', {}, row);
    Object.assign(li, { _path: path, _key: U.FolderTree.key(path), _depth: depth, _kids: null, _row: row });
    chev.onclick = (e) => { e.stopPropagation(); this.toggle(li); };
    row.onclick = () => this.open(path);
    row.ondblclick = () => this.toggle(li);
    row.oncontextmenu = (e) => { e.preventDefault(); this.menu?.(path, e); };
    this.nodes.set(li._key, li);
    return li;
  }

  async toggle(li) {
    if (li.classList.contains('open')) this._collapse(li); else await this._expand(li);
  }

  /** Drop a node's rendered children (their expanded state stays remembered). */
  _dropKids(li) {
    li._kids?.querySelectorAll('li').forEach((k) => this.nodes.delete(k._key));
    li._kids?.remove();
    li._kids = null;
  }

  _collapse(li) {
    li.classList.remove('open');
    this._dropKids(li);
    this.open_.delete(li._key);
    this._save();
  }

  async _expand(li, save = true) {
    li.classList.add('open', 'loading');
    const subs = await window.easel.subdirs(li._path);
    li.classList.remove('loading');
    if (!li.classList.contains('open')) return; // collapsed meanwhile
    subs.sort((a, b) => U.collator.compare(a.name, b.name));
    this._dropKids(li);
    li._kids = U.h('ul', {}, ...subs.map((s) => this._node(s.path, s.name, li._depth + 1)));
    this._applyOrder(li);
    li.classList.toggle('leaf', !subs.length);
    li.append(li._kids);
    this.open_.add(li._key);
    if (save) this._save();
    this._mark();
    // Restore expanded descendants (persisted state), lazily per level.
    for (const kid of li._kids.children) if (this.open_.has(kid._key)) this._expand(kid, false);
  }

  /** The open folder's children follow the cards' order (paths); other levels stay by name. */
  setOrder(path, paths) {
    const prev = this.order?.key;
    this.order = { key: U.FolderTree.key(path), idx: new Map(paths.map((p, i) => [U.FolderTree.key(p), i])) };
    if (prev && prev !== this.order.key) { // the previous folder goes back to name order
      const old = this.nodes.get(prev);
      old?._kids?.append(...[...old._kids.children].sort((a, b) => U.collator.compare(a._path, b._path)));
    }
    this._applyOrder(this.nodes.get(this.order.key));
  }

  _applyOrder(li) {
    if (!li?._kids || li._key !== this.order?.key) return;
    const { idx } = this.order;
    const at = (k) => idx.get(k._key) ?? Infinity; // filtered out of the cards: after, by name
    const kids = [...li._kids.children];
    const sorted = [...kids].sort((a, b) => at(a) - at(b) || U.collator.compare(a._path, b._path));
    if (sorted.some((k, i) => k !== kids[i])) li._kids.append(...sorted);
  }

  /** Row button for a path, if it's rendered. */
  row(path) { return this.nodes.get(U.FolderTree.key(path))?._row; }

  /** Re-read one expanded node's children (a subfolder was added / removed / renamed). */
  refresh(path) {
    const li = this.nodes.get(U.FolderTree.key(path));
    if (li?.classList.contains('open')) this._expand(li, false);
  }

  /** Open the chain from its drive down to `path`'s parent, mark `path`, glide it to the top. */
  async reveal(path) {
    this.active = U.FolderTree.key(path);
    const chain = [];
    for (let p = path; ; p = U.dirname(p)) { chain.unshift(p); if (U.dirname(p) === p) break; }
    for (const p of chain.slice(0, -1)) {
      const li = this.nodes.get(U.FolderTree.key(p));
      if (!li) break;
      if (!li.classList.contains('open') || !li._kids) await this._expand(li);
    }
    this._mark();
    const row = this.nodes.get(this.active)?._row;
    if (!row) return;
    // The open folder glides to the top of the tree area (just under the pinned favorites).
    const top = row.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top;
    U.smooth.to(this.scroller, { y: this.scroller.scrollTop + top - this.pinH() - 6 });
  }

  /** Height of the sticky block (favorites) covering the top of the scroller. */
  pinH() {
    return this.scroller.querySelector(':scope > .pinned')?.offsetHeight || 0;
  }

  _mark() {
    for (const li of this.nodes.values()) li._row.classList.toggle('active', li._key === this.active);
  }

  _save() {
    this.expanded.length = 0;
    this.expanded.push(...this.open_);
    this.persist();
  }
};
