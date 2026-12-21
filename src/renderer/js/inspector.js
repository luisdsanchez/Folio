'use strict';
/* Inspector: top of the hideable right panel (I; the Tags panel sits under it) with a
 * big preview + file details + tag chips. */

window.Inspector = (() => {
  const { $, h, icon, thumbUrl, iconUrl, basename, fmtSize, fmtDateTime, toast } = U;
  const TYPES = {
    psd: 'Photoshop document', psb: 'Photoshop large document', clip: 'Clip Studio Paint file', kra: 'Krita document',
    krz: 'Krita archive', ora: 'OpenRaster image', procreate: 'Procreate file', moko: 'Moko file', pur: 'PureRef board',
    png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', jfif: 'JPEG image', gif: 'GIF image', webp: 'WebP image',
    bmp: 'Bitmap image', tif: 'TIFF image', tiff: 'TIFF image', heic: 'HEIC image', avif: 'AVIF image',
  };
  let app;
  let el, panel;
  let tagsEl = null, tagPaths = null; // chips, re-rendered alone when tags change
  let cancel = null;
  let current = null;

  function init(appRef) {
    app = appRef;
    el = $('#inspector');
    panel = $('#rpanel');
    apply();
    $('#btnInspector').onclick = toggle;
  }

  function apply() {
    const open = app.state.settings.inspector === true; // starts closed
    panel.classList.toggle('closed', !open);
    $('#btnInspector').setAttribute('aria-pressed', String(open));
  }

  function toggle() {
    app.state.settings.inspector = !app.state.settings.inspector;
    app.persist();
    apply();
    if (app.state.settings.inspector) current?.list ? showMany(current.list, current.folder) : show(current?.e, current?.folder);
  }

  const hidden = () => !panel || panel.classList.contains('closed');
  function tags(paths) {
    tagPaths = paths;
    tagsEl = paths ? Tags.chips(paths) : null;
    return tagsEl;
  }
  function refreshTags() {
    if (tagsEl?.isConnected) tagsEl.replaceWith(tags(tagPaths));
  }

  const row = (k, v) => v == null ? null : h('div', { class: 'insp-row' }, h('span', {}, k), h('strong', {}, v));

  /** e = selected entry (or null for the folder itself); folder = { path, count, preview(e) }. */
  function show(e, folder) {
    current = { e, folder };
    if (hidden()) return;
    cancel?.();
    cancel = null;
    if (!e) {
      tags(null);
      el.replaceChildren(h('div', { class: 'insp-empty' }, icon('smallFolder'), h('strong', {}, basename(folder.path)),
        h('span', {}, `${folder.count} item${folder.count === 1 ? '' : 's'}`), h('p', {}, 'Select something to see its details.')));
      return;
    }

    const preview = h('div', { class: 'insp-preview' });
    if (e.visual) {
      const img = h('img', { alt: '' });
      preview.append(img);
      cancel = U.loader.img(img, thumbUrl(e.path, e.mtime, 800), { anchor: preview, onFail: () => preview.replaceChildren(icon('file')) });
    } else if (e.isDir) {
      preview.classList.add('folder');
      preview.append(icon('folder'));
      folder.preview(e).then(({ files }) => {
        files = Tags.visible(files).slice(0, 4);
        if (current?.e !== e || !files.length) return;
        preview.className = `insp-preview mosaic n${files.length}`;
        preview.replaceChildren(...files.map((f) => {
          const img = h('img', { alt: '' });
          U.loader.img(img, thumbUrl(f.path, f.mtime), { anchor: preview });
          return img;
        }));
      });
    } else {
      preview.append(h('img', { class: 'insp-bigicon', src: iconUrl(e.path), alt: '' }));
    }

    const dims = h('strong', {}, e.dims ? `${e.dims[0]} × ${e.dims[1]} px` : e.visual ? '…' : '—');
    if (e.visual && !e.dims) {
      window.easel.probe([e.path]).then(([r]) => {
        if (current?.e !== e) return;
        if (r?.width && r.exact) { e.dims = [r.width, r.height]; dims.textContent = `${r.width} × ${r.height} px`; }
        else dims.textContent = r?.width ? 'Preview only' : 'Unknown';
      });
    }

    const pathEl = h('button', { class: 'insp-path', title: 'Copy path' }, e.path);
    pathEl.onclick = async () => { await navigator.clipboard.writeText(e.path); toast('Path copied'); };

    el.replaceChildren(
      preview,
      h('div', { class: 'insp-title' }, e.isDir ? null : h('img', { class: 'insp-icon', src: iconUrl(e.path), alt: '' }), h('span', {}, e.name)),
      h('div', { class: 'insp-rows' },
        row('Type', e.isDir ? 'Folder' : TYPES[e.ext] || `${(e.ext || 'file').toUpperCase()} file`),
        e.isDir ? row('Items', e.count != null ? String(e.count) : '…') : h('div', { class: 'insp-row' }, h('span', {}, 'Dimensions'), dims),
        e.isDir ? null : row('Size', fmtSize(e.size)),
        row('Created', e.ctime ? fmtDateTime(e.ctime) : null),
        row('Modified', fmtDateTime(e.mtime))),
      tags([e.path]),
      pathEl,
      h('div', { class: 'insp-actions' },
        h('button', { class: 'btn small', onclick: () => (e.isDir ? window.Library.navigate(e.path) : window.easel.open(e.path)) }, 'Open'),
        h('button', { class: 'btn small ghost', onclick: () => window.easel.reveal(e.path) }, 'Show in Explorer')),
    );
  }

  /** Several selected entries: mosaic of up to 4 + totals. */
  function showMany(list, folder) {
    current = { e: null, folder, list };
    if (hidden()) return;
    cancel?.();
    const cancels = [];
    cancel = () => cancels.forEach((c) => c());
    const pics = list.filter((e) => e.visual).slice(0, 4);
    const preview = h('div', { class: pics.length ? `insp-preview mosaic n${pics.length}` : 'insp-preview folder' });
    if (pics.length) {
      preview.append(...pics.map((e) => {
        const img = h('img', { alt: '' });
        cancels.push(U.loader.img(img, thumbUrl(e.path, e.mtime), { anchor: preview }));
        return img;
      }));
    } else preview.append(icon('folder'));
    const dirs = list.filter((e) => e.isDir).length;
    const files = list.length - dirs;
    const types = {};
    for (const e of list) if (!e.isDir) types[e.ext || 'file'] = (types[e.ext || 'file'] || 0) + 1;
    const newest = Math.max(...list.map((e) => e.mtime));
    el.replaceChildren(
      preview,
      h('div', { class: 'insp-title' }, h('span', {}, `${list.length} items selected`)),
      h('div', { class: 'insp-rows' },
        row('Files', files ? String(files) : null),
        row('Folders', dirs ? String(dirs) : null),
        row('Types', Object.entries(types).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k.toUpperCase()} ${n}`).join(' · ') || null),
        row('Total size', files ? fmtSize(list.reduce((s, e) => s + (e.size || 0), 0)) : null),
        row('Newest', fmtDateTime(newest))),
      tags(list.map((x) => x.path)),
    );
  }

  return { init, show, showMany, toggle, refreshTags };
})();
