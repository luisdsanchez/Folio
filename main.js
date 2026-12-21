'use strict';

const { app, BrowserWindow, ipcMain, protocol, shell, dialog, Menu, nativeTheme, nativeImage, clipboard, ClipboardItem } = require('electron');
const path = require('path');
const fs = require('fs');
const { ThumbService, AUTO_WORKERS } = require('./src/main/thumbs');
const { Store } = require('./src/main/store');
const { FolderWatch } = require('./src/main/watch');
const ops = require('./src/main/ops');
const dupes = require('./src/main/dupes');
const incoming = require('./src/main/incoming');
const pureref = require('./src/main/pureref');
const { Commissions } = require('./src/main/commissions');
const updater = require('./src/main/updater');
const { setShowHidden, findMoved, listDir, listDeep, typesBelow, entriesFor, subdirs, listDrives, folderPreview, resolveLink } = require('./src/main/files');

// Logging must never crash the app: when the terminal that launched it closes, writes to
// stdout/stderr fail with EPIPE (an uncaught exception dialog otherwise).
for (const s of [process.stdout, process.stderr]) s?.on?.('error', (e) => { if (e.code !== 'EPIPE') throw e; });

protocol.registerSchemesAsPrivileged([
  { scheme: 'easel', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Dev hooks: isolated data folder + automatic screenshot (see scripts/README).
// Data stays in %APPDATA%\easel (the app's name before the Folio. rebrand): productName would move it.
// "Folio Test" builds (npm run test:update) keep their own data folder, so update tests never touch the real one.
app.setPath('userData', process.env.EASEL_USERDATA || path.join(app.getPath('appData'), app.getName() === 'Folio Test' ? 'easel-test' : 'easel'));

if (process.env.EASEL_SCREENSHOT) {
  // Test runs: keep rendering even when the window is behind others.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
} else if (!app.requestSingleInstanceLock()) app.quit();

let win;
let thumbs;
let store;
let commissions;
// Settings the main process acts on (renderer: js/settings.js → app:prefs). Read from the store at start.
const prefs = { cacheMax: 1024 ** 3, uiScale: 1 };
const boundsFile = () => path.join(app.getPath('userData'), 'window.json');

function loadBounds() {
  try {
    return JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
  } catch {
    return { width: 1400, height: 900 };
  }
}

function createWindow() {
  const b = loadBounds();
  win = new BrowserWindow({
    width: b.width,
    height: b.height,
    x: b.x,
    y: b.y,
    minWidth: 820,
    minHeight: 540,
    backgroundColor: '#141416',
    title: 'Folio.', // taskbar / Alt+Tab only: the in-app header is the title bar
    icon: path.join(__dirname, 'build/icon.png'),
    // No native title bar: min/max/close are drawn over the app header (.topbar, 48px incl. its 1px
    // bottom line, so the overlay is 47px). Colors = --panel / --text in base.css: keep in sync.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1f2223', symbolColor: '#ebe9e6', height: Math.round(48 * prefs.uiScale) - 1 }, // 47 at 100% (Settings › UI scale)
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (b.maximized) win.maximize();
  win.webContents.on('dom-ready', () => win.webContents.setZoomFactor(prefs.uiScale));
  win.once('ready-to-show', () => win.show());

  if (process.env.EASEL_DEBUG) {
    // Main-thread lag monitor: input is routed through this thread, so lag here = scroll stutter.
    let last = Date.now(); let worst = 0;
    setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last - 20); last = now; }, 20);
    setInterval(() => { if (worst > 30) console.log(`[main lag] worst ${worst}ms`); worst = 0; }, 1000);
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`));
  }

  if (process.env.EASEL_SCREENSHOT) {
    // EASEL_SCREENSHOT=out.png[,js-to-run-first]; waits for thumbnails, then quits.
    const spec = process.env.EASEL_SCREENSHOT;
    const comma = spec.indexOf(',');
    const out = comma < 0 ? spec : spec.slice(0, comma);
    const script = comma < 0 ? '' : spec.slice(comma + 1);
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2500));
      if (script) {
        await win.webContents.executeJavaScript(script);
        await new Promise((r) => setTimeout(r, 2500));
      }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(out, img.toPNG());
      app.quit();
    });
  }
  win.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));

  const saveBounds = () => {
    if (win.isDestroyed()) return;
    const data = { ...(win.isMaximized() ? loadBounds() : win.getBounds()), maximized: win.isMaximized() };
    fs.writeFileSync(boundsFile(), JSON.stringify(data));
  };
  win.on('close', saveBounds);

  // Links never navigate the app window; open them in the browser instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Focus changes let the board refresh thumbnails after you save in your art app.
  win.on('focus', () => win.webContents.send('app:focus'));
}

// Windows file-type icons (what Explorer shows), cached per extension.
const icons = new Map();
async function fileIcon(p, size) {
  size = size === 'large' ? 'large' : 'normal'; // large = 48 px (sharp on hi-dpi at 40 px)
  const ext = path.extname(p).toLowerCase();
  const key = `${size}|${['.exe', '.lnk', '.ico', '.url', ''].includes(ext) ? p : ext}`;
  if (!icons.has(key)) icons.set(key, app.getFileIcon(p, { size }).then((img) => img.toPNG()).catch(() => null));
  const png = await icons.get(key);
  return png ? new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': 'max-age=86400' } }) : new Response('', { status: 404 });
}

function registerThumbProtocol() {
  protocol.handle('easel', async (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'icon') return fileIcon(url.searchParams.get('p'), url.searchParams.get('s'));
    if (url.hostname !== 'thumb') return new Response('Not found', { status: 404 });
    const file = url.searchParams.get('p');
    const size = Math.min(2048, Math.max(64, Number(url.searchParams.get('s')) || 400));
    try {
      const out = await thumbs.get(file, size);
      return new Response(out.data, {
        headers: { 'content-type': out.type, 'cache-control': 'max-age=31536000, immutable' },
      });
    } catch {
      return new Response('No thumbnail', { status: 404 });
    }
  });
}

function registerIpc() {
  const dimsOf = (f, st) => thumbs.dimsOf(f, st);
  ipcMain.handle('fs:list', (_e, dir) => listDir(dir, dimsOf));
  // The open folder is watched; the renderer gets per-file changes instead of rescanning.
  const watcher = new FolderWatch((msg) => win && !win.isDestroyed() && win.webContents.send('fs:changed', msg), dimsOf);
  ipcMain.handle('fs:watch', (_e, dir, deep) => watcher.watch(dir, !!deep));
  ipcMain.handle('fs:listDeep', (_e, dir, withTop) => listDeep(dir, dimsOf, !!withTop));
  ipcMain.handle('fs:types', (_e, dir) => typesBelow(dir));
  ipcMain.handle('fs:entries', (_e, paths) => entriesFor(paths, dimsOf));
  ipcMain.handle('thumbs:probe', (_e, paths) => thumbs.probe(paths));
  ipcMain.handle('fs:folderPreview', (_e, dir) => folderPreview(dir));
  ipcMain.handle('fs:drives', () => listDrives());
  ipcMain.handle('fs:subdirs', (_e, dir) => subdirs(dir));
  ipcMain.handle('fs:home', () => ({
    home: app.getPath('home'),
    pictures: app.getPath('pictures'),
    desktop: app.getPath('desktop'),
    documents: app.getPath('documents'),
  }));
  ipcMain.handle('fs:findMoved', (_e, fp) => findMoved(fp).catch(() => null));
  ipcMain.handle('fs:resolve', (_e, paths) => Promise.all(paths.map(resolveLink)));
  ipcMain.handle('fs:exists', (_e, p) => fs.promises.stat(p).then((s) => (s.isDirectory() ? 'dir' : 'file')).catch(() => null));

  ipcMain.handle('shell:open', async (_e, p) => {
    const err = await shell.openPath(p);
    return err || null;
  });
  ipcMain.handle('pureref:open', (_e, paths) => pureref.openImages(paths));
  ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));
  ipcMain.handle('fs:transfer', (_e, { paths, dest, move }) => ops.transfer(paths, dest, move));
  ipcMain.handle('fs:trash', (_e, paths) => ops.trash(paths));
  ipcMain.handle('fs:renameMany', (_e, list) => ops.renameMany(list));
  ipcMain.handle('fs:rename', (_e, src, name) => ops.rename(src, name).then((to) => ({ to }), (e) => ({ error: e.message })));
  ipcMain.handle('fs:group', (_e, paths, dir) => ops.group(paths, dir));
  ipcMain.handle('dupes:find', (e, dir) => dupes.find(dir, (p) => !e.sender.isDestroyed() && e.sender.send('dupes:progress', p)));
  ipcMain.handle('dupes:cancel', () => dupes.cancel());
  ipcMain.handle('edit:paste', (e) => e.sender.paste()); // menu "Paste": a real paste event in the page
  ipcMain.handle('in:paste', (_e, dir) => incoming.paste(dir));
  ipcMain.handle('in:bytes', (_e, dir, name, bytes) => incoming.saveBytes(dir, name, bytes));
  ipcMain.handle('in:url', (_e, dir, url) => incoming.download(dir, url));
  // Drag files out to other apps (Explorer, Photoshop, Discord...). Windows offers copy/link
  // only, so a drop never moves the original. Drag image = the tile's cached thumbnail.
  ipcMain.on('drag:start', async (e, { paths, px }) => {
    let icon = null;
    try {
      if (!px) throw 0; // folder / non-image: Explorer icon
      const out = await thumbs.get(paths[0], px); // cache hit: the tile already shows it
      icon = nativeImage.createFromBuffer(out.data);
      const { width, height } = icon.getSize();
      icon = icon.resize(width >= height ? { width: Math.min(width, 128) } : { height: Math.min(height, 128) });
    } catch {
      icon = await app.getFileIcon(paths[0], { size: 'large' }).catch(() => nativeImage.createEmpty());
    }
    if (!e.sender.isDestroyed()) e.sender.startDrag({ file: paths[0], files: paths, icon });
  });

  ipcMain.handle('dialog:pick', async (_e, { kind, defaultPath, title }) => {
    const res = await dialog.showOpenDialog(win, {
      title,
      defaultPath: defaultPath || undefined,
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile'],
    });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('dialog:confirm', async (_e, { message, detail, ok }) => {
    const res = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: [ok || 'OK', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message,
      detail,
    });
    return res.response === 0;
  });

  // Commissions: save snapshots of linked art, client previews, progress collages.
  ipcMain.handle('cards:track', (_e, cards) => commissions.track(cards));
  ipcMain.handle('cards:snapshots', (_e, id) => commissions.snapshots(id));
  ipcMain.handle('cards:forget', (_e, id) => commissions.forget(id));
  const result = (p) => p.then((r) => ({ out: r.out, copied: !!r.copied }), (e) => ({ error: e.message }));
  // Client preview is also put on the clipboard: paste straight into Discord / email.
  // (Electron 45's clipboard takes ClipboardItems; writeImage is gone.)
  ipcMain.handle('cards:exportWip', (_e, job) => result(commissions.exportWip(job).then(async (r) => {
    try {
      const png = nativeImage.createFromPath(r.out).toPNG();
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
      r.copied = true;
    } catch { /* file only */ }
    return r;
  })));
  ipcMain.handle('cards:collage', (_e, job) => result(commissions.collage(job)));
  ipcMain.handle('dialog:pickImage', async (_e, { title }) => {
    const res = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'webp', 'jpg', 'jpeg'] }] });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('store:load', () => store.load());
  ipcMain.handle('store:save', (_e, data) => store.save(data));
  ipcMain.handle('thumbs:clear', () => thumbs.clear());
  // Settings dialog (js/settings.js).
  ipcMain.handle('thumbs:stats', () => thumbs.stats());
  ipcMain.handle('thumbs:prune', () => thumbs.prune(prefs.cacheMax));
  ipcMain.handle('app:prefs', (_e, p) => applyPrefs(p));
  ipcMain.handle('app:relaunch', () => { app.relaunch(); app.quit(); });
  ipcMain.handle('app:info', () => {
    let sharp = '?';
    try { sharp = JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve('sharp')), '..', 'package.json'), 'utf8')).version; } catch { /* not installed */ }
    return {
      name: 'Folio.', version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
      node: process.versions.node, v8: process.versions.v8, sharp, os: `Windows ${require('os').release()}`, arch: process.arch,
      cpus: require('os').cpus().length, autoWorkers: AUTO_WORKERS, userData: app.getPath('userData'),
    };
  });
  // Debug overlay (Ctrl+Shift+D) subscribes to cache hits / generation timings.
  ipcMain.handle('debug:thumbs', (e, on) => {
    thumbs.onEvent = on ? (ev) => !e.sender.isDestroyed() && e.sender.send('thumb:event', ev) : null;
  });

  // Native context menus. The renderer sends a plain template; we resolve
  // with the id of the clicked item, or null if the menu was dismissed.
  /** 16px anti-aliased colour dot for menu items (e.g. folder colours). */
  const swatches = new Map();
  const swatch = (hex) => {
    if (swatches.has(hex)) return swatches.get(hex);
    const n = 16;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const buf = Buffer.alloc(n * n * 4);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const a = Math.max(0, Math.min(1, 5.5 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2))); // r = 5px
        const o = (y * n + x) * 4; // BGRA, premultiplied
        buf[o] = b * a; buf[o + 1] = g * a; buf[o + 2] = r * a; buf[o + 3] = 255 * a;
      }
    }
    const img = nativeImage.createFromBitmap(buf, { width: n, height: n });
    swatches.set(hex, img);
    return img;
  };
  ipcMain.handle('menu:popup', (e, items) => new Promise((resolve) => {
    let picked = null;
    const build = (list) => list.map((it) => {
      if (it.type === 'separator') return { type: 'separator' };
      return {
        label: it.label,
        enabled: it.enabled !== false,
        type: it.type === 'radio' || it.type === 'checkbox' ? it.type : undefined,
        checked: it.type === 'radio' || it.type === 'checkbox' ? !!it.checked : undefined,
        icon: it.swatch ? swatch(it.swatch) : undefined,
        submenu: it.submenu ? build(it.submenu) : undefined,
        click: it.submenu ? undefined : () => { picked = it.id; resolve(it.id); },
      };
    });
    const menu = Menu.buildFromTemplate(build(items));
    menu.popup({
      window: BrowserWindow.fromWebContents(e.sender),
      callback: () => setTimeout(() => resolve(picked), 0),
    });
  }));
}

/** Settings main acts on. uiScale also resizes the title-bar overlay (the header grows with the zoom). */
function applyPrefs(p = {}) {
  if (p.cacheMax > 0) prefs.cacheMax = p.cacheMax;
  if (p.showHidden != null) setShowHidden(p.showHidden);
  if (p.uiScale > 0) prefs.uiScale = p.uiScale;
  if (p.uiScale > 0 && win && !win.isDestroyed()) {
    win.webContents.setZoomFactor(p.uiScale);
    win.setTitleBarOverlay({ height: Math.round(48 * p.uiScale) - 1 });
  }
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark';
  const userData = app.getPath('userData');
  store = new Store(userData);
  // Startup-only settings (thread count needs a restart; the rest the renderer re-sends via app:prefs).
  const saved = (await store.load()).settings?.prefs || {};
  applyPrefs({ cacheMax: saved.cacheMax, showHidden: saved.showHidden, uiScale: saved.uiScale });
  thumbs = new ThumbService(path.join(userData, 'thumb-cache'), saved.workers > 0 ? saved.workers : undefined);
  commissions = new Commissions(thumbs, userData, (ch, msg) => win && !win.isDestroyed() && win.webContents.send(ch, msg));

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'View',
      // No zoom roles: Ctrl + / − / 0 = Settings › UI scale (js/settings.js), which also resizes the title-bar overlay.
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
  ]));

  registerThumbProtocol();
  registerIpc();
  createWindow();
  updater.start((ch, msg) => win && !win.isDestroyed() && win.webContents.send(ch, msg));

  // Cache cleanup in the background, well after startup (stats only; never blocks input).
  const prune = () => thumbs.prune(prefs.cacheMax)
    .then((r) => process.env.EASEL_DEBUG && console.log(`[cache] prune: ${r.stale} stale, ${r.trimmed} trimmed, ${r.dims} dims, ${(r.bytes / 1048576).toFixed(1)} MB`))
    .catch((e) => process.env.EASEL_DEBUG && console.warn(`[cache] prune failed: ${e.message}`));
  setTimeout(prune, Number(process.env.EASEL_PRUNE_DELAY) || 20000);
  setInterval(prune, 6 * 3600 * 1000);
});

app.on('window-all-closed', () => app.quit());
