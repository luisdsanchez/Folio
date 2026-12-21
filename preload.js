'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('easel', {
  listDir: (dir) => ipcRenderer.invoke('fs:list', dir),
  folderPreview: (dir) => ipcRenderer.invoke('fs:folderPreview', dir),
  probe: (paths) => ipcRenderer.invoke('thumbs:probe', paths),
  drives: () => ipcRenderer.invoke('fs:drives'),
  subdirs: (dir) => ipcRenderer.invoke('fs:subdirs', dir),
  home: () => ipcRenderer.invoke('fs:home'),
  /** Where a vanished link went: fp = { path, isDir, size, mtime, ctime } → path | null */
  findMoved: (fp) => ipcRenderer.invoke('fs:findMoved', fp),
  resolve: (paths) => ipcRenderer.invoke('fs:resolve', paths),
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  watch: (dir, deep) => ipcRenderer.invoke('fs:watch', dir, deep),
  listDeep: (dir, withTop) => ipcRenderer.invoke('fs:listDeep', dir, withTop),
  types: (dir) => ipcRenderer.invoke('fs:types', dir),
  entries: (paths) => ipcRenderer.invoke('fs:entries', paths),
  onFsChange: (fn) => ipcRenderer.on('fs:changed', (_e, msg) => fn(msg)),

  open: (p) => ipcRenderer.invoke('shell:open', p),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),
  pureref: (paths) => ipcRenderer.invoke('pureref:open', paths),
  transfer: (paths, dest, move) => ipcRenderer.invoke('fs:transfer', { paths, dest, move }),
  trash: (paths) => ipcRenderer.invoke('fs:trash', paths),
  /** → { to } | { error: 'invalid' | 'exists' | … } */
  rename: (src, name) => ipcRenderer.invoke('fs:rename', src, name),
  renameMany: (list) => ipcRenderer.invoke('fs:renameMany', list),
  /** Move into a new "New folder" in dir → { folder, done, failed, pairs } */
  group: (paths, dir) => ipcRenderer.invoke('fs:group', paths, dir),
  /** Exact duplicates in dir + all subfolders; onProgress({ phase: list|quick|full, done, total }). */
  findDupes: (dir, onProgress) => {
    ipcRenderer.removeAllListeners('dupes:progress');
    ipcRenderer.on('dupes:progress', (_e, p) => onProgress(p));
    return ipcRenderer.invoke('dupes:find', dir);
  },
  cancelDupes: () => ipcRenderer.invoke('dupes:cancel'),
  /** Paste / drop to save (src/main/incoming.js): always new files, never overwrites. */
  paste: () => ipcRenderer.invoke('edit:paste'),
  pasteInto: (dir) => ipcRenderer.invoke('in:paste', dir),
  saveBytes: (dir, name, bytes) => ipcRenderer.invoke('in:bytes', dir, name, bytes),
  saveUrl: (dir, url) => ipcRenderer.invoke('in:url', dir, url),
  /** OS drag of real files; px = thumb size the tile shows (drag image from cache). */
  startDrag: (paths, px) => ipcRenderer.send('drag:start', { paths, px }),

  pick: (opts) => ipcRenderer.invoke('dialog:pick', opts),
  confirm: (opts) => ipcRenderer.invoke('dialog:confirm', opts),
  menu: (items) => ipcRenderer.invoke('menu:popup', items),

  // Commissions (src/main/commissions.js)
  trackCards: (cards) => ipcRenderer.invoke('cards:track', cards),
  snapshots: (id) => ipcRenderer.invoke('cards:snapshots', id),
  forgetCard: (id) => ipcRenderer.invoke('cards:forget', id),
  exportWip: (job) => ipcRenderer.invoke('cards:exportWip', job),
  collage: (job) => ipcRenderer.invoke('cards:collage', job),
  onCardChange: (fn) => ipcRenderer.on('cards:changed', (_e, msg) => fn(msg)),
  pickImage: (opts) => ipcRenderer.invoke('dialog:pickImage', opts),

  load: () => ipcRenderer.invoke('store:load'),
  save: (data) => ipcRenderer.invoke('store:save', data),
  clearThumbs: () => ipcRenderer.invoke('thumbs:clear'),
  // Settings (js/settings.js)
  thumbStats: () => ipcRenderer.invoke('thumbs:stats'),
  pruneThumbs: () => ipcRenderer.invoke('thumbs:prune'),
  setPrefs: (p) => ipcRenderer.invoke('app:prefs', p),
  appInfo: () => ipcRenderer.invoke('app:info'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  // Auto-update (src/main/updater.js, js/update.js)
  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdate: (fn) => ipcRenderer.on('update:state', (_e, st) => fn(st)),

  /** Path of a File dropped from Explorer. */
  pathForFile: (file) => webUtils.getPathForFile(file),
  debugThumbs: (on, fn) => {
    ipcRenderer.removeAllListeners('thumb:event');
    if (on) ipcRenderer.on('thumb:event', (_e, ev) => fn(ev));
    return ipcRenderer.invoke('debug:thumbs', on);
  },
  onFocus: (fn) => ipcRenderer.on('app:focus', () => fn()),
});
