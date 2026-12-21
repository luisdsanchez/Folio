'use strict';
/* U.datePick(input): Folio's date picker, in place of the native one, for a hidden
   YYYY-MM-DD <input>. A button shows the date (× clears); its pop-up (top layer, closes on an
   outside click / Esc, anchored under the button, flips above when there's no room) has quick
   picks, a month grid (today ringed, past days dimmed, the chosen day filled) and keys:
   arrows = day/week, PageUp/PageDown = month, Enter = pick.
   Setting input.value from code updates the button; picking fires 'input' on the input. */
(() => {
  const { h, icon } = U;
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = (s || '').split('-').map(Number); return y ? new Date(y, m - 1, d) : null; };
  const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const addMonths = (d, n) => {
    const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
    return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
  };
  const same = (a, b) => !!a && !!b && a.getTime() === b.getTime();
  const labelFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const wdFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
  const firstDay = (() => { try { const l = new Intl.Locale(navigator.language); return ((l.getWeekInfo?.() || l.weekInfo)?.firstDay ?? 7) % 7; } catch { return 0; } })();
  const QUICK = [['Today', 0], ['Tomorrow', 1], ['In 1 week', 7], ['In 2 weeks', 14], ['In 1 month', 'm']];
  let seq = 0;

  function datePick(input, { placeholder = 'No date' } = {}) {
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const anchor = `--dp-${++seq}`;
    const label = h('span', { class: 'dp-label' });
    const pop = h('div', { class: 'dp-pop', popover: 'auto' });
    const trigger = h('button', { type: 'button', class: 'dp-trigger' }, icon('calendar'), label);
    trigger.style.anchorName = anchor;
    pop.style.positionAnchor = anchor;
    trigger.popoverTargetElement = pop;
    const clear = h('button', { type: 'button', class: 'dp-clear', title: 'Clear date', 'aria-label': 'Clear date', onclick: () => set(null) }, '×');
    const wrap = h('span', { class: 'dp' }, trigger, clear);
    input.after(wrap);
    (input.closest('dialog') || document.body).append(pop); // outside a modal dialog it would be inert

    let view; // 1st of the month shown
    let cursor; // keyboard position

    Object.defineProperty(input, 'value', { get: () => native.get.call(input), set: (v) => { native.set.call(input, v); show(); } });

    function show() {
      const d = parse(input.value);
      label.textContent = d ? labelFmt.format(d) : placeholder;
      wrap.classList.toggle('empty', !d);
    }
    function set(d) {
      native.set.call(input, d ? ymd(d) : '');
      show();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (pop.matches(':popover-open')) pop.hidePopover();
    }

    function render() {
      const sel = parse(input.value);
      const now = today();
      const start = addDays(view, -((view.getDay() - firstDay + 7) % 7));
      const quick = QUICK.map(([name, n]) => {
        const d = n === 'm' ? addMonths(now, 1) : addDays(now, n);
        return h('button', { type: 'button', class: `dp-chip${same(d, sel) ? ' on' : ''}`, title: fullFmt.format(d), onclick: () => set(d) }, name);
      });
      const days = [];
      for (let i = 0; i < 42; i++) {
        const d = addDays(start, i);
        const cls = ['dp-day'];
        if (d.getMonth() !== view.getMonth()) cls.push('out');
        if (d < now) cls.push('past');
        if (same(d, now)) cls.push('today');
        if (same(d, sel)) cls.push('sel');
        days.push(h('button', {
          type: 'button', class: cls.join(' '), tabindex: same(d, cursor) ? '0' : '-1', title: fullFmt.format(d),
          dataset: { d: ymd(d) }, onclick: () => set(d),
        }, d.getDate()));
      }
      pop.replaceChildren(
        h('div', { class: 'dp-quick' }, quick),
        h('div', { class: 'dp-head' },
          h('button', { type: 'button', class: 'dp-nav', 'aria-label': 'Previous month', onclick: () => go(-1) }, '‹'),
          h('b', {}, monthFmt.format(view)),
          h('button', { type: 'button', class: 'dp-nav', 'aria-label': 'Next month', onclick: () => go(1) }, '›')),
        h('div', { class: 'dp-grid' },
          Array.from({ length: 7 }, (_, i) => h('span', { class: 'dp-wd' }, wdFmt.format(addDays(start, i)).slice(0, 2))),
          days),
        h('div', { class: 'dp-foot' },
          h('span', {}, sel ? fullFmt.format(sel) : 'No date picked'),
          sel ? h('button', { type: 'button', class: 'dp-link', onclick: () => set(null) }, 'Clear') : null));
    }

    function go(months) {
      view = addMonths(view, months);
      cursor = addMonths(cursor, months);
      render();
    }
    function moveTo(d) {
      cursor = d;
      if (d.getMonth() !== view.getMonth() || d.getFullYear() !== view.getFullYear()) view = new Date(d.getFullYear(), d.getMonth(), 1);
      render();
      pop.querySelector(`[data-d="${ymd(d)}"]`)?.focus({ preventScroll: true });
    }

    pop.addEventListener('beforetoggle', (e) => {
      if (e.newState !== 'open') return;
      cursor = parse(input.value) || today();
      view = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      render();
    });
    pop.addEventListener('toggle', (e) => {
      if (e.newState === 'open') pop.querySelector('.dp-day[tabindex="0"]')?.focus({ preventScroll: true });
      else if (pop.contains(document.activeElement) || document.activeElement === document.body) trigger.focus({ preventScroll: true });
    });
    pop.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (step && e.target.classList.contains('dp-day')) moveTo(addDays(cursor, step));
      else if (e.key === 'PageUp' || e.key === 'PageDown') moveTo(addMonths(cursor, e.key === 'PageUp' ? -1 : 1));
      else if (e.key === 'Enter' && e.target.classList.contains('dp-day')) set(cursor);
      else return;
      e.preventDefault();
      e.stopPropagation(); // no editor shortcuts (Ctrl+Enter saves) while picking
    });

    show();
    return { open: () => pop.showPopover() };
  }

  U.datePick = datePick;
})();
