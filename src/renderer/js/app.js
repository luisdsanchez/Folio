'use strict';
/* App shell: loads saved state, switches views, routes keys. */

(async () => {
  const { $ } = window.U;

  const state = await window.easel.load();
  let saveTimer;
  const app = {
    state,
    persist() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.easel.save(state), 250);
    },
    board: window.Board,
    view: 'library',
    showView(name) {
      app.view = name;
      if (state.settings.lastView !== name) { state.settings.lastView = name; app.persist(); } // Settings › Start in: where I left off
      $('#viewLibrary').hidden = name !== 'library';
      $('#viewBoard').hidden = name !== 'board';
      $('#tabLibrary').setAttribute('aria-selected', String(name === 'library'));
      $('#tabBoard').setAttribute('aria-selected', String(name === 'board'));
      U.loader.kick(); // jobs queued while this view was hidden measured as off-screen
      if (name === 'board') window.Board.refreshLinks();
      if (name === 'library') window.Library.focus();
    },
  };
  window.addEventListener('beforeunload', () => { clearTimeout(saveTimer); window.easel.save(state); });

  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => app.showView(t.dataset.view); });

  document.addEventListener('keydown', (e) => {
    if (window.Settings.key(e)) { e.preventDefault(); return; } // Ctrl+, and UI scale (Ctrl + / − / 0)
    if (e.ctrlKey && (e.key === '1' || e.key === '2')) {
      app.showView(e.key === '1' ? 'library' : 'board');
      e.preventDefault();
      return;
    }
    if (window.Board.isEditing()) return;
    if (app.view === 'library') window.Library.onKey(e);
  });

  // The library watches its folder (no rescan on focus); the board re-resolves its links.
  window.easel.onFocus(() => {
    if (window.Board.isEditing()) return;
    window.Board.refreshLinks();
  });

  // Don't let stray file drops navigate the window.
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  window.Settings.init(app); // first: start-up overrides (Safe mode, refs) before Tags reads them
  window.Tags.init(app);
  window.Update.init(app);
  window.Types.init(app);
  window.QuickBar.init();
  window.Board.init(app);
  window.Inspector.init(app);
  const sv = window.Settings.get('startView');
  if (sv === 'board' || (sv === 'last' && state.settings.lastView === 'board')) app.showView('board');
  await window.Library.init(app);
})();
