'use strict';
// Auto-update (electron-updater, GitHub Releases of luisdsanchez/Folio; the feed is baked into
// the installed app as resources/app-update.yml by electron-builder). Only runs in an installed
// build. Checks 8 s after start and every 6 h, downloads in the background, installs when the
// user clicks Restart or quits. Everything is logged to <userData>/update.log.
// State goes to the renderer as 'update:state' { status, version, percent, error, current }.
//   status: idle | checking | none | available | downloading | ready | error | dev

const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const FIRST_CHECK = 8000;
const EVERY = 6 * 3600 * 1000;

function start(send) {
  const state = { status: app.isPackaged ? 'idle' : 'dev', current: app.getVersion() };
  const push = (patch) => { Object.assign(state, patch); send('update:state', { ...state }); };
  ipcMain.handle('update:state', () => ({ ...state }));
  if (!app.isPackaged) { // npm start: nothing to update
    ipcMain.handle('update:check', () => ({ ...state }));
    ipcMain.handle('update:install', () => false);
    return;
  }

  const { autoUpdater } = require('electron-updater');
  const logFile = path.join(app.getPath('userData'), 'update.log');
  const log = (lvl) => (...a) => {
    const line = `${new Date().toISOString()} ${lvl} ${a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`;
    fs.appendFile(logFile, line, () => {});
    if (process.env.EASEL_DEBUG) process.stdout.write(`[update] ${line}`);
  };
  autoUpdater.logger = { info: log('info'), warn: log('warn'), error: log('error'), debug: () => {} };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableWebInstaller = true; // full NSIS installer only

  autoUpdater.on('checking-for-update', () => push({ status: 'checking', error: null }));
  autoUpdater.on('update-not-available', () => push({ status: 'none', checkedAt: Date.now() }));
  autoUpdater.on('update-available', (i) => push({ status: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => push({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => push({ status: 'ready', version: i.version, percent: 100 }));
  autoUpdater.on('error', (e) => push({ status: state.status === 'ready' ? 'ready' : 'error', error: String(e?.message || e).split('\n')[0] }));

  const check = () => {
    if (state.status === 'downloading' || state.status === 'ready') return;
    autoUpdater.checkForUpdates().catch(() => {}); // 'error' event reports it
  };
  ipcMain.handle('update:check', () => { check(); return { ...state }; });
  ipcMain.handle('update:install', () => {
    if (state.status !== 'ready') return false;
    setImmediate(() => autoUpdater.quitAndInstall(true, true)); // silent installer, relaunch after
    return true;
  });
  log('info')(`Folio ${state.current} started; update checks on`);
  setTimeout(check, FIRST_CHECK);
  setInterval(check, EVERY).unref?.();
}

module.exports = { start };
