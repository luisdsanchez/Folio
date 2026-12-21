'use strict';
/* Commission deliverables (main side: src/main/commissions.js): watermark logo settings,
   watermarked client previews, progress collages from save snapshots, the history strip. */

window.Deliver = (() => {
  const { h, thumbUrl, basename, toast, fmtDateTime } = window.U;
  const SIZES = [['Small', 0.12], ['Medium', 0.18], ['Large', 0.26]];
  const OPACITY = [0.4, 0.6, 0.8, 1];
  let app;

  const wm = () => (app.state.settings.watermark ||= { path: null, scale: 0.18, opacity: 0.6 });

  function init(appRef) { app = appRef; }

  async function pickLogo() {
    const p = await window.easel.pickImage({ title: 'Choose your watermark logo (PNG with transparency works best)' });
    if (!p) return false;
    wm().path = p;
    app.persist();
    toast(`Watermark: ${basename(p)}`);
    return true;
  }

  /** Toolbar menu: logo, size, opacity. */
  async function watermarkMenu() {
    const w = wm();
    const id = await window.easel.menu([
      { id: 'pick', label: w.path ? `Change logo… (${basename(w.path)})` : 'Choose logo…' },
      { label: 'Size', enabled: !!w.path, submenu: SIZES.map(([n, v]) => ({ id: `size:${v}`, label: n, type: 'radio', checked: w.scale === v })) },
      { label: 'Opacity', enabled: !!w.path, submenu: OPACITY.map((v) => ({ id: `op:${v}`, label: `${v * 100}%`, type: 'radio', checked: w.opacity === v })) },
      { type: 'separator' },
      { id: 'clear', label: 'Remove logo', enabled: !!w.path },
    ]);
    if (id === 'pick') pickLogo();
    else if (id?.startsWith('size:')) { w.scale = Number(id.slice(5)); app.persist(); }
    else if (id?.startsWith('op:')) { w.opacity = Number(id.slice(3)); app.persist(); }
    else if (id === 'clear') { w.path = null; app.persist(); }
  }

  /** Watermarked client preview of the card's current artwork (Exports folder + clipboard). */
  async function exportWip(card) {
    if (!card.link) { toast('Link the artwork first'); return; }
    if (!wm().path && !(await pickLogo())) return;
    toast('Exporting client preview…');
    const r = await window.easel.exportWip({ link: card.link, title: card.title, logo: wm() });
    if (r.error) { toast(r.error); return; }
    toast(`Saved ${basename(r.out)} in Exports${r.copied ? ' · copied, ready to paste' : ''}`);
  }

  /** Progress collage from the save history. `auto`: the card just reached the last column. */
  async function collage(card, auto = false) {
    if (!card.link) { if (!auto) toast('Link the artwork first'); return; }
    const r = await window.easel.collage({ id: card.id, link: card.link, title: card.title, logo: wm().path ? wm() : null });
    if (r.error) { if (!auto) toast(r.error); return; }
    toast(`${auto ? 'Done! ' : ''}Progress collage saved: Exports › ${basename(r.out)}`);
  }

  /** Fill `el` with the card's save snapshots (oldest → newest); returns the count. */
  async function history(card, el) {
    const list = card.id ? await window.easel.snapshots(card.id) : [];
    const blur = Tags.isUnsafe(card.link) ? 'nsfw-blur' : null; // Safe mode: snapshots of hidden art
    el.replaceChildren(...list.map((s) => {
      const img = h('img', { alt: '', draggable: 'false', title: fmtDateTime(s.t), class: blur });
      const cell = h('div', { class: 'hist-shot' }, img);
      U.loader.img(img, thumbUrl(s.path, s.t, 200), { anchor: cell });
      cell.ondblclick = () => window.easel.open(s.path);
      return cell;
    }));
    if (!list.length) el.append(h('p', { class: 'hint' }, card.link ? 'Each time you save the linked artwork, Folio keeps a snapshot here.' : 'Link the artwork to start keeping its save history.'));
    else U.smooth.to(el, { x: el.scrollWidth });
    return list.length;
  }

  return { init, watermarkMenu, exportWip, collage, history };
})();
