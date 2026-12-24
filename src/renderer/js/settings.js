'use strict';
/* Settings: prefs (state.settings.prefs, defaults below) + the Settings pop-up (gear in the top bar,
 * Ctrl+,). Other modules read prefs at the moment they need them: Settings.get(key).
 * Pages: General, Appearance, Library, Commissions, Performance, Shortcuts (js/shortcuts.js),
 * What's new (js/changelog.js). Main-side prefs (cache cap, hidden files, UI scale) go through
 * window.easel.setPrefs; the thumbnail thread count is read by main at start (restart). */

window.Settings = (() => {
  const { h, $, toast, fmtSize, basename } = U;

  const DEFAULTS = {
    // General
    startFolder: 'last', // last | pictures | custom
    startPath: '',
    startView: 'library', // library | board | last
    confirmDelete: true,
    confirmOpenMany: true,
    // Appearance
    theme: 'clean', // clean | classic (css/theme-clean.css)
    accent: 'teal',
    uiScale: 1,
    reduceMotion: false,
    // Library
    showHidden: false,
    safeStart: 'remember', // remember | on | off
    refsStart: 'remember', // remember | hide | show
    autoRef: true,
    sharpThumbs: true, // thumbs sized for the screen's pixel density (false: 1×, lighter)
    // Commissions
    currency: 'USD',
    dueDays: 0, // new commissions: due in N days (0 = no due date)
    autoCollage: true,
    // Performance
    cacheMax: 1024 ** 3,
    workers: 0, // 0 = auto
  };

  // Accent swatches: [name, colour, ink on it]. Teal is the original.
  const ACCENTS = [
    ['teal', '#2a928f', '#061918'], ['blue', '#4a8fe7', '#06121f'], ['violet', '#9b7cf0', '#140d24'],
    ['pink', '#e46fa5', '#25081a'], ['orange', '#e8894a', '#261207'], ['gold', '#d6aa45', '#241a05'],
    ['green', '#5bb36f', '#08190d'], ['slate', '#8fa8a6', '#0e1615'],
  ];
  const SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.4];
  const GB = 1024 ** 3;

  let app, dlg, body, nav, info, page = 'general', restartNeeded = false;
  const P = () => (app.state.settings.prefs ||= {});
  const get = (k) => P()[k] ?? DEFAULTS[k];

  function set(k, v) {
    P()[k] = v;
    app.persist();
    apply(k);
  }

  /** Side effects of a pref change (also run once at start for the visual ones). */
  function apply(k) {
    const v = get(k);
    if (k === 'accent') {
      const [, c, ink] = ACCENTS.find((a) => a[0] === v) || ACCENTS[0];
      const rgb = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).join(', ');
      const s = document.documentElement.style;
      s.setProperty('--accent', c); s.setProperty('--accent-ink', ink);
      s.setProperty('--accent-rgb', rgb); s.setProperty('--accent-soft', `rgba(${rgb}, .2)`);
    } else if (k === 'theme') document.body.classList.toggle('theme-clean', v === 'clean');
    else if (k === 'reduceMotion') document.body.classList.toggle('reduce-motion', !!v);
    else if (k === 'uiScale') window.easel.setPrefs({ uiScale: v });
    else if (k === 'cacheMax') window.easel.setPrefs({ cacheMax: v });
    else if (k === 'showHidden') window.easel.setPrefs({ showHidden: v }).then(() => window.Library?.reload?.());
    else if (k === 'currency') { priceHint(); window.Board?.render?.(); }
    else if (k === 'workers') restartNeeded = true;
  }
  const priceHint = () => { const el = $('#cardForm [name=price]'); if (el) el.placeholder = `0 ${get('currency')}`; };

  /** Runs before Tags/Board/Library init: start-up overrides, look, main-side prefs. */
  function init(appRef) {
    app = appRef;
    const s = app.state.settings;
    if (get('safeStart') !== 'remember') s.safe = get('safeStart') === 'on';
    if (get('refsStart') !== 'remember') s.hideRefs = get('refsStart') === 'hide';
    apply('theme'); apply('accent'); apply('reduceMotion'); priceHint();
    window.easel.setPrefs({ uiScale: get('uiScale'), cacheMax: get('cacheMax'), showHidden: get('showHidden') });
    $('#btnSettings').onclick = () => open();
    window.easel.appInfo().then((i) => { info = i; paintGearDot(); });
  }

  /** Folder the Library opens at start (null = Pictures). */
  function startFolder() {
    const s = app.state.settings, how = get('startFolder');
    if (how === 'custom' && get('startPath')) return get('startPath');
    return how === 'last' ? s.lastFolder : null;
  }
  /** Due date for a new commission (YYYY-MM-DD) or ''. */
  function defaultDue() {
    const n = Number(get('dueDays'));
    if (!n) return '';
    const d = new Date(); d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // ---------------------------------------------------------------- UI scale keys (Ctrl + / − / 0)
  function stepScale(dir) {
    const cur = get('uiScale');
    const i = SCALES.indexOf(cur) < 0 ? SCALES.indexOf(1) : SCALES.indexOf(cur);
    const next = dir === 0 ? 1 : SCALES[Math.max(0, Math.min(SCALES.length - 1, i + dir))];
    if (next === cur) return;
    set('uiScale', next);
    toast(`UI scale ${Math.round(next * 100)}%`);
    if (dlg?.open && page === 'appearance') render();
  }
  /** Global keys (app.js, before view routing). True if handled. */
  function key(e) {
    if (!e.ctrlKey || e.altKey) return false;
    if (e.key === ',') { dlg?.open ? close() : open(); return true; }
    if (e.key === '+' || e.key === '=') { stepScale(1); return true; }
    if (e.key === '-' || e.key === '_') { stepScale(-1); return true; }
    if (e.key === '0' && !e.shiftKey) { stepScale(0); return true; }
    return false;
  }

  // ---------------------------------------------------------------- controls
  const row = (label, hint, control) => h('div', { class: 'st-row' },
    h('div', { class: 'st-label' }, h('b', {}, label), hint ? h('small', {}, hint) : null), h('div', { class: 'st-ctl' }, control));
  const section = (title, ...rows) => h('section', { class: 'st-sec' }, h('h3', {}, title), ...rows);

  function sw(k, onChange) {
    const input = h('input', { type: 'checkbox' });
    input.checked = !!get(k);
    input.onchange = () => { set(k, input.checked); onChange?.(input.checked); };
    return h('label', { class: 'switch' }, input, h('i'));
  }
  /** Segmented choice: opts = [[value, label], …]. */
  function seg(k, opts, onChange) {
    const wrap = h('div', { class: 'st-seg', role: 'radiogroup' });
    const paint = () => wrap.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b._v === get(k))));
    for (const [v, label] of opts) {
      const b = h('button', { type: 'button', role: 'radio' }, label);
      b._v = v;
      b.onclick = () => { set(k, v); paint(); onChange?.(v); };
      wrap.append(b);
    }
    paint();
    return wrap;
  }
  function select(k, opts, onChange) {
    const el = h('select', {}, ...opts.map(([v, label]) => h('option', { value: String(v) }, label)));
    el.value = String(get(k));
    el.onchange = () => { const o = opts.find(([v]) => String(v) === el.value); set(k, o[0]); onChange?.(o[0]); };
    return el;
  }
  const btn = (label, onclick, cls = 'btn small') => h('button', { type: 'button', class: cls, onclick }, label);

  // ---------------------------------------------------------------- pages
  const PAGES = [
    ['general', 'General', '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2.5 12h3M18.5 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>'],
    ['appearance', 'Appearance', '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.9-.6-1.3-.6-2.2 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10.5" cy="7" r="1.2"/><circle cx="15.5" cy="7.5" r="1.2"/></svg>'],
    ['library', 'Library', '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="9" rx="1.5"/><rect x="4" y="16" width="7" height="4" rx="1.5"/><rect x="13" y="4" width="7" height="5" rx="1.5"/><rect x="13" y="12" width="7" height="8" rx="1.5"/></svg>'],
    ['board', 'Commissions', '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="11" rx="1.5"/><rect x="15.5" y="4" width="5" height="7" rx="1.5"/></svg>'],
    ['perf', 'Performance', '<svg viewBox="0 0 24 24"><path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/></svg>'],
    ['keys', 'Shortcuts', '<svg viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>'],
    ['new', "What's new", '<svg viewBox="0 0 24 24"><path d="M12 3l2.2 5.6L20 9.3l-4.4 3.9 1.3 5.8L12 16l-4.9 3 1.3-5.8L4 9.3l5.8-.7z"/></svg>'],
  ];

  function general() {
    const pathEl = h('div', { class: 'link-path st-path' }, get('startPath') || 'No folder chosen');
    const browse = btn('Choose…', async () => {
      const p = await U.pick({ mode: 'folder', start: get('startPath') || app.state.settings.lastFolder, settings: app.state.settings });
      if (!p) return;
      set('startPath', p); set('startFolder', 'custom'); render();
    });
    const custom = h('div', { class: 'st-inline' }, pathEl, browse);
    custom.hidden = get('startFolder') !== 'custom';
    return [
      section('Start-up',
        row('Open the Library at', null, seg('startFolder', [['last', 'Last folder'], ['pictures', 'Pictures'], ['custom', 'This folder']], (v) => { custom.hidden = v !== 'custom'; })),
        h('div', { class: 'st-sub' }, custom),
        row('Start in', 'The view Folio. shows when it opens', seg('startView', [['library', 'Library'], ['board', 'Commissions'], ['last', 'Where I left off']]))),
      section('Confirmations',
        row('Ask before deleting', 'Deleted files always go to the Recycle Bin, so they can be restored', sw('confirmDelete')),
        row('Ask before opening many files', 'Enter with more than 8 files selected opens each one in its app', sw('confirmOpenMany'))),
      section('Your data',
        row('Data folder', 'Board, tags, settings, save snapshots and the thumbnail cache', h('div', { class: 'st-inline' },
          h('div', { class: 'link-path st-path', title: info?.userData || '' }, info?.userData || '…'),
          btn('Open', () => info && window.easel.open(info.userData))))),
    ];
  }

  function appearance() {
    const sw8 = h('div', { class: 'st-swatches', role: 'radiogroup', 'aria-label': 'Accent colour' });
    const paint = () => sw8.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b._v === get('accent'))));
    for (const [name, c] of ACCENTS) {
      const b = h('button', { type: 'button', role: 'radio', title: name[0].toUpperCase() + name.slice(1), 'aria-label': name, style: `--c:${c}` });
      b._v = name;
      b.onclick = () => { set('accent', name); paint(); };
      sw8.append(b);
    }
    paint();
    return [
      section('Look',
        row('Style', 'Clean: flat and minimal, small corners. Classic: the original rounded look', seg('theme', [['clean', 'Clean'], ['classic', 'Classic']]))),
      section('Colour', row('Accent', 'Selections, toggles, highlights', sw8)),
      section('Size & motion',
        row('UI scale', 'Also Ctrl + Plus / Minus, Ctrl+0 resets', seg('uiScale', SCALES.map((v) => [v, `${Math.round(v * 100)}%`]))),
        row('Reduce motion', 'No gliding tiles, fades or slides (scrolling stays smooth)', sw('reduceMotion'))),
    ];
  }

  /** Tag dots live in settings.tagDots (Tags owns them), not in prefs. */
  function dotsSwitch() {
    const input = h('input', { type: 'checkbox' });
    input.checked = window.Tags?.dotsOn() ?? true;
    input.onchange = () => window.Tags?.setDots(input.checked);
    return h('label', { class: 'switch' }, input, h('i'));
  }

  function library() {
    return [
      section('Files',
        row('Show hidden files', 'Names starting with a dot (.git, .DS_Store…). System junk like desktop.ini stays hidden', sw('showHidden')),
        row('Sharp thumbnails', 'Sized for your screen\'s pixel density. Off: lighter thumbnails, faster on big folders', sw('sharpThumbs'))),
      section('Safe mode & references',
        row('Safe mode when Folio. opens', 'Hides files with a "Hide in Safe mode" tag', seg('safeStart', [['remember', 'As I left it'], ['on', 'Always on'], ['off', 'Always off']])),
        row('References when Folio. opens', 'The Refs pill in the Library toolbar', seg('refsStart', [['remember', 'As I left it'], ['hide', 'Hidden'], ['show', 'Shown']])),
        row('Tag references by name', 'Files and folders named "ref", "refs", "reference"… get the reference tag when they arrive or are renamed', sw('autoRef'))),
      section('Tags', row('Tag dots on tiles', 'Little colour dots for a file\'s own tags', dotsSwitch())),
    ];
  }

  function board() {
    const w = (app.state.settings.watermark ||= { path: null, scale: 0.18, opacity: 0.6 });
    const cur = h('input', { maxlength: 8, value: get('currency'), class: 'st-short', 'aria-label': 'Currency', spellcheck: 'false' });
    cur.onchange = () => set('currency', cur.value.trim().toUpperCase() || DEFAULTS.currency);
    const logo = h('div', { class: 'link-path st-path' }, w.path ? basename(w.path) : 'No logo');
    const wmSeg = (field, opts) => {
      const wrap = h('div', { class: 'st-seg' });
      const paint = () => wrap.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b._v === w[field])));
      for (const [v, label] of opts) {
        const b = h('button', { type: 'button', role: 'radio', disabled: !w.path }, label);
        b._v = v;
        b.onclick = () => { w[field] = v; app.persist(); paint(); };
        wrap.append(b);
      }
      paint();
      return wrap;
    };
    return [
      section('New commissions',
        row('Currency', 'Shown on price tags and as the price hint', cur),
        row('Due date', 'Filled in when you create a commission', select('dueDays', [[0, 'None'], [3, 'In 3 days'], [7, 'In a week'], [14, 'In 2 weeks'], [30, 'In a month']]))),
      section('Finishing',
        row('Progress collage when done', 'Moving a card into the last column saves a collage of its save history to Exports', sw('autoCollage'))),
      section('Watermark (client previews)',
        row('Logo', 'PNG with transparency works best', h('div', { class: 'st-inline' }, logo,
          btn(w.path ? 'Change…' : 'Choose…', async () => {
            const p = await window.easel.pickImage({ title: 'Choose your watermark logo (PNG with transparency works best)' });
            if (p) { w.path = p; app.persist(); render(); }
          }),
          w.path ? btn('Remove', () => { w.path = null; app.persist(); render(); }, 'btn small ghost') : null)),
        row('Size', null, wmSeg('scale', [[0.12, 'Small'], [0.18, 'Medium'], [0.26, 'Large']])),
        row('Opacity', null, wmSeg('opacity', [[0.4, '40%'], [0.6, '60%'], [0.8, '80%'], [1, '100%']]))),
    ];
  }

  function perf() {
    const bar = h('i'), used = h('b', {}, 'Measuring…'), meter = h('div', { class: 'st-meter' }, bar);
    const refresh = async () => {
      const st = await window.easel.thumbStats();
      used.textContent = `${fmtSize(st.bytes)} of ${fmtSize(get('cacheMax'))} · ${st.files.toLocaleString()} thumbnails`;
      bar.style.width = `${Math.min(100, (st.bytes / get('cacheMax')) * 100)}%`;
    };
    refresh();
    const auto = info ? `Auto (${info.autoWorkers})` : 'Auto';
    const note = h('p', { class: 'st-note' }, 'Applies after a restart. ', btn('Restart now', () => window.easel.relaunch(), 'btn small primary'));
    note.hidden = !restartNeeded;
    return [
      section('Thumbnail cache',
        row('In use', null, h('div', { class: 'st-usage' }, used, meter)),
        row('Size limit', 'When the cache grows past this, the least recently seen thumbnails go first', select('cacheMax', [[GB / 4, '256 MB'], [GB / 2, '512 MB'], [GB, '1 GB'], [2 * GB, '2 GB'], [5 * GB, '5 GB'], [10 * GB, '10 GB']], refresh)),
        row('Maintenance', 'Clean up drops thumbnails of deleted or changed files. Clear starts over (thumbnails rebuild as you browse)', h('div', { class: 'st-inline' },
          btn('Clean up now', async (e) => { e.target.disabled = true; await window.easel.pruneThumbs(); await refresh(); e.target.disabled = false; toast('Cache cleaned up'); }),
          btn('Clear cache…', async () => {
            if (!(await U.confirm({ message: 'Clear the thumbnail cache?', detail: 'Every thumbnail is rebuilt from the source files as you browse. Your files are not touched.', ok: 'Clear', danger: true }))) return;
            await window.easel.clearThumbs(); await refresh(); toast('Thumbnail cache cleared');
          }),
          btn('Open folder', async () => { const st = await window.easel.thumbStats(); window.easel.open(st.dir); }, 'btn small ghost')))),
      section('Processing',
        row('Thumbnail threads', `Big PSD/CLIP files render in parallel on this many threads (${info?.cpus ?? '?'} CPU threads here). More = faster folders, busier machine`,
          select('workers', [[0, auto], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [6, '6']], () => { note.hidden = false; })),
        note),
    ];
  }

  function whatsNew() {
    const v = info || {};
    const lines = [['Folio.', v.version], ['Electron', v.electron], ['Chromium', v.chrome], ['Node', v.node], ['sharp', v.sharp], ['System', v.os && `${v.os} (${v.arch})`]];
    const copy = btn('Copy', async () => { await navigator.clipboard.writeText(lines.map(([k, x]) => `${k} ${x}`).join('\n')); toast('Versions copied'); }, 'btn small ghost');
    return [
      h('div', { class: 'st-versions' }, ...lines.map(([k, x]) => h('div', {}, h('span', {}, k), h('b', {}, x || '…'))), copy),
      ...(window.Update ? [window.Update.panel()] : []), // replaceChildren would print a null
      ...(window.Changelog || []).map((rel) => h('section', { class: 'st-sec st-rel' },
        h('h3', {}, h('span', { class: 'st-ver' }, rel.version), rel.title, rel.date ? h('small', {}, rel.date) : null),
        ...rel.groups.map(([name, items]) => h('div', { class: 'st-relgroup' }, h('h4', {}, name), h('ul', {}, ...items.map((t) => h('li', {}, t))))))),
    ];
  }

  const BUILD = { general, appearance, library, board, perf, keys: () => window.Shortcuts.page(), new: whatsNew };

  // ---------------------------------------------------------------- dialog
  function build() {
    nav = h('nav', { class: 'st-nav', role: 'tablist', 'aria-label': 'Settings sections' });
    for (const [id, label, svg] of PAGES) {
      const b = h('button', { type: 'button', role: 'tab', html: svg });
      b.append(h('span', {}, label));
      b._id = id;
      b.onclick = () => { page = id; render(); };
      nav.append(b);
    }
    body = h('div', { class: 'st-body', 'data-scroller': '' });
    dlg = h('dialog', { class: 'settings', 'aria-label': 'Settings' },
      h('div', { class: 'dlg-head' }, h('h2', {}, 'Settings'),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close, html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>' })),
      h('div', { class: 'st-wrap' }, nav, body));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // backdrop
    dlg.addEventListener('keydown', (e) => {
      e.stopPropagation(); // no app shortcuts underneath (Ctrl+, / scale keys still work here)
      if (key(e)) e.preventDefault();
    });
    document.body.append(dlg);
  }

  function render() {
    nav.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b._id === page)));
    body.replaceChildren(...BUILD[page]());
    body.scrollTop = 0; // new page starts at the top (like a new folder)
    if (page === 'new' && info) { app.state.settings.seenVersion = info.version; app.persist(); paintGearDot(); }
  }

  function open(to) {
    if (!dlg) build();
    if (to) page = to;
    render();
    dlg.showModal();
    nav.querySelector('[aria-selected="true"]')?.focus();
  }
  function close() { dlg?.close(); }

  /** Dot on the gear until the What's new page was seen for this version. */
  function paintGearDot() {
    const seen = app.state.settings.seenVersion;
    $('#btnSettings').classList.toggle('has-news', !!info && seen !== info.version);
  }

  return { init, get, set, key, open, close, startFolder, defaultDue, isOpen: () => !!dlg?.open, DEFAULTS };
})();
