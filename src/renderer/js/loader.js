'use strict';
/* U.loader: the only way thumbnails/previews get requested (see CLAUDE.md).
 * Jobs are tied to an element and run in lanes (img: thumbnails, scan: folder
 * reads) so slow disk scans never block on-screen images. Nearest-to-viewport
 * first; jobs far off screen stay paused; jobs whose element left the DOM drop. */

U.loader = (() => {
  const LANES = { img: 6, scan: 2 }; // in flight per lane (main caps generation separately)
  const PAUSE_BEYOND = 1.5; // viewports away: queued but not started
  const SETTLE_MS = 100; // a job must exist this long before starting: flinging past tiles costs nothing
  const queue = new Set();
  const active = { img: 0, scan: 0 };
  let scheduled = false;
  let order = 0;
  const listeners = new Set(); // debug overlay: (type, job) with type queue|start|done|cancel|drop|pause
  const emit = (type, job) => { for (const fn of listeners) fn(type, job); };

  /** Distance in viewports from the element to its scroller's viewport (0 = visible). */
  function distance(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return Infinity;
    const sc = el.closest('[data-scroller]');
    const v = sc ? sc.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    const dy = r.bottom < v.top ? v.top - r.bottom : r.top > v.bottom ? r.top - v.bottom : 0;
    const dx = r.right < v.left ? v.left - r.right : r.left > v.right ? r.left - v.right : 0;
    return Math.max(dy, dx) / Math.max(1, v.bottom - v.top);
  }

  function start(job) {
    queue.delete(job);
    active[job.lane]++;
    job.running = true;
    emit('start', job);
    Promise.resolve().then(() => job.run(job)).catch(() => {}).finally(() => {
      if (!job.cancelled) { active[job.lane]--; emit('done', job); }
      job.running = false;
      schedule();
    });
  }

  let lastPump = 0;
  function pump() {
    scheduled = false;
    const now = (lastPump = performance.now());
    let settling = false;
    if (listeners.size) { // debug only: refresh paused/queued for every job, even in full lanes
      for (const j of queue) {
        if (!j.el.isConnected) continue;
        const p = distance(j.el) > PAUSE_BEYOND;
        if (p !== !!j.paused) { j.paused = p; emit(p ? 'pause' : 'queue', j); }
      }
    }
    for (const lane of Object.keys(LANES)) {
      while (active[lane] < LANES[lane]) {
        let best = null;
        let bd = Infinity;
        for (const j of queue) {
          if (j.lane !== lane) continue;
          if (!j.el.isConnected) { queue.delete(j); emit('drop', j); continue; }
          if (now - j.t < SETTLE_MS) { settling = true; continue; }
          const d = distance(j.el) + j.order * 1e-7; // ties: earlier first
          if (d < bd) { bd = d; best = j; }
        }
        if (!best || bd > PAUSE_BEYOND) break; // rest is far away: wait for scroll
        start(best);
      }
    }
    if (settling) setTimeout(schedule, SETTLE_MS);
  }
  // Throttled to ≤20 Hz: measuring tiles every scroll frame would compete with scrolling.
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => requestAnimationFrame(pump), Math.max(0, 50 - (performance.now() - lastPump)));
  }

  /** Queue `run(job)` for element `el` in `lane`. Returns cancel(). */
  function add(el, run, lane = 'img', label = '') {
    const job = { el, run, lane, label, t: performance.now(), order: order++, cancelled: false, running: false };
    queue.add(job);
    emit('queue', job);
    schedule();
    return () => {
      if (job.cancelled) return;
      job.cancelled = true;
      queue.delete(job);
      if (job.running) { active[job.lane]--; job.onCancel?.(); schedule(); }
      emit('cancel', job);
    };
  }

  /** Load `src` into `img` when its turn comes. `anchor` = element measured for priority
   *  (must have a size before load; default img works only when CSS sizes it). Returns cancel(). */
  // Thumbs shown this session come back instantly (no queue, no fade): leaving a folder and
  // returning must not reload it. The last HOT_MAX loaded <img>s are kept so their bytes stay
  // in Chromium's memory cache (small JPEGs: a few MB in all).
  const HOT_MAX = 1500;
  const hot = new Map(); // src -> loaded img
  function remember(src, el) {
    hot.delete(src);
    hot.set(src, el);
    if (hot.size > HOT_MAX) hot.delete(hot.keys().next().value);
  }

  function img(img, src, { onLoad, onFail, anchor = img } = {}) {
    if (hot.has(src)) {
      img.classList.add('loaded', 'instant');
      img.onload = () => { remember(src, img); onLoad?.(img); };
      img.onerror = () => { hot.delete(src); onFail?.(); };
      img.src = src;
      return () => { img.onload = img.onerror = null; };
    }
    const label = decodeURIComponent((/[?&]p=([^&]*)/.exec(src) || [])[1] || '').split(/[\\/]/).pop();
    return add(anchor, (job) => new Promise((resolve) => {
      job.onCancel = () => { img.onload = img.onerror = null; img.removeAttribute('src'); resolve(); };
      img.onload = () => { img.classList.add('loaded'); remember(src, img); onLoad?.(img); resolve(); };
      img.onerror = () => { onFail?.(); resolve(); };
      img.src = src;
    }), 'img', label);
  }

  document.addEventListener('scroll', schedule, { capture: true, passive: true });
  addEventListener('resize', schedule);

  /** Snapshot for the debug overlay. */
  const stats = () => {
    let paused = 0;
    for (const j of queue) if (j.paused) paused++;
    return { active: { ...active }, lanes: LANES, queued: queue.size - paused, paused };
  };

  return { add, img, kick: schedule, stats, on: (fn) => { listeners.add(fn); schedule(); return () => listeners.delete(fn); } };
})();
