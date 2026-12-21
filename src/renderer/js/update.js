'use strict';
/* Update: the renderer side of auto-update (src/main/updater.js). A pill appears in the top bar
 * once a new version is downloaded ("Update ready · Restart"); it also installs on quit. After
 * an update, a toast says "Updated to x.y.z" once (settings.lastVersion). Settings › What's new
 * shows the status + Check now / Restart via Update.panel(). */

window.Update = (() => {
  const { $, h, toast } = U;
  let st = { status: 'idle' }, pill = null, listeners = new Set();

  async function init(app) {
    st = await window.easel.updateState();
    window.easel.onUpdate((next) => { st = next; paint(); for (const fn of listeners) fn(st); });
    const s = app.state.settings;
    if (s.lastVersion && s.lastVersion !== st.current) setTimeout(() => toast(`Updated to Folio ${st.current} · see What's new in Settings`), 1200);
    if (s.lastVersion !== st.current) { s.lastVersion = st.current; app.persist(); }
    paint();
  }

  function paint() {
    const ready = st.status === 'ready';
    if (ready && !pill) {
      pill = h('button', { class: 'update-pill', title: 'A new version is downloaded. Restart to install it (or it installs when you quit).' });
      pill.onclick = install;
      const gear = $('#btnSettings');
      if (gear) gear.before(pill); else $('.topbar')?.append(pill);
    }
    if (pill) {
      pill.hidden = !ready;
      pill.textContent = `Update ready · Folio ${st.version || ''} · Restart`;
    }
  }

  async function install() {
    if (!(await window.easel.updateInstall())) toast('The update is not ready yet');
  }

  const TEXT = {
    dev: () => 'Updates are off while running from source (npm start).',
    idle: () => 'Checks for updates shortly after start and every 6 hours.',
    checking: () => 'Checking for updates…',
    none: () => 'Folio is up to date.',
    downloading: () => `Downloading Folio ${st.version || ''}… ${st.percent || 0}%`,
    ready: () => `Folio ${st.version} is ready. Restart to install it (or it installs when you quit).`,
    error: () => `Couldn't check for updates: ${st.error || 'unknown error'}`,
  };

  /** Settings block: status line + button (Check now / Restart now). Live while shown. */
  function panel() {
    const line = h('span', {});
    const btn = h('button', { type: 'button', class: 'btn small' });
    const el = h('div', { class: 'st-update' }, h('b', {}, 'Updates'), line, btn);
    const draw = () => {
      line.textContent = (TEXT[st.status] || TEXT.idle)();
      btn.hidden = st.status === 'dev';
      btn.disabled = st.status === 'checking' || st.status === 'downloading';
      btn.textContent = st.status === 'ready' ? 'Restart now' : 'Check now';
    };
    btn.onclick = () => (st.status === 'ready' ? install() : window.easel.updateCheck());
    const fn = () => { if (!el.isConnected) listeners.delete(fn); else draw(); };
    listeners.add(fn);
    draw();
    return el;
  }

  return { init, panel, state: () => st };
})();
