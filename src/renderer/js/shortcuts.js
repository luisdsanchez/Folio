'use strict';
/* Shortcuts: the Settings › Shortcuts page (read-only). Keys + mouse gestures per area, and what
 * each toolbar button does, drawn with the button's own icon (cloned from the live DOM, so it
 * never drifts from the real toolbar). Keep in step with the key handlers when adding one:
 * app.js, library.js onKey/onGridKey, quicklook.js, filterbar.js, tagpick.js, board.js, datepick.js. */

window.Shortcuts = (() => {
  const { h } = U;

  // [keys, what it does]. Keys: "+" joins a chord, " / " separates alternatives.
  const KEYS = [
    ['Everywhere', [
      ['Ctrl+1', 'Library'],
      ['Ctrl+2', 'Commissions'],
      ['Ctrl+,', 'Settings'],
      ['Ctrl+Plus / Ctrl+Minus', 'Bigger / smaller interface'],
      ['Ctrl+0', 'Interface back to 100%'],
      ['F11', 'Full screen'],
      ['Ctrl+Shift+D', 'Thumbnail load debugger'],
      ['Ctrl+R', 'Reload the window'],
    ]],
    ['Library · moving around', [
      ['Enter / Double-click', 'Open: go into a folder, or open the file in its app (several selected: opens each)'],
      ['Backspace', 'Up one folder'],
      ['Alt+← / Alt+→', 'Back / forward'],
      ['F5', 'Re-list the folder and refresh previews'],
      ['Ctrl+F', 'Search this folder'],
      ['I', 'Info panel (details of the selection)'],
      ['Ctrl+Wheel', 'Zoom thumbnails, one column per notch, around the cursor'],
    ]],
    ['Library · selecting', [
      ['Arrow keys', 'Move the selection'],
      ['Shift+Arrow keys', 'Extend the selection'],
      ['Home / End', 'First / last file'],
      ['Click / Ctrl+Click / Shift+Click', 'Select one / add or remove / select a range'],
      ['Drag on empty space', 'Draw a box to select (Ctrl keeps the current selection)'],
      ['Ctrl+A', 'Select everything'],
      ['Esc', 'Clear the selection'],
    ]],
    ['Library · files', [
      ['Space', 'Quick look (big preview)'],
      ['F2', 'Rename (several selected: batch rename with numbers)'],
      ['Delete', 'Move to the Recycle Bin'],
      ['Ctrl+G', 'Put the selection in a new folder'],
      ['Ctrl+V', 'Paste images or files into this folder'],
      ['T', 'Tag the selection (type to find or create a tag)'],
      ['1 – 9', 'Toggle the tag in that place of the toolbar\'s tag chips'],
      ['Click a tag / type chip', 'Show only these (click again: everything)'],
      ['Right-click a tag / type chip', 'Hide these (right-click again: show them)'],
      ['Shift+click a tag chip', 'Rename, colour, Safe mode, reference, delete'],
      ['Drop files on a tag chip', 'Tag them (on "+": a new tag)'],
      ['Drop from Explorer / a browser', 'Copy into this folder (onto a folder card: into that folder)'],
      ['Drag tiles out', 'Into Explorer, Photoshop, Discord… (always a copy)'],
      ['Right-click', 'Menu for the file, folder, favorite or tag'],
    ]],
    ['Quick look', [
      ['← / →', 'Previous / next file'],
      ['Enter', 'Open in its app'],
      ['Space / Esc', 'Close'],
    ]],
    ['Search box', [
      ['#', 'Suggest tags'],
      ['.', 'Suggest file types'],
      ['↑ / ↓, Enter / Tab', 'Pick a suggestion'],
      ['Esc', 'Clear the text, then every tag / type filter'],
      ['Enter', 'Back to the files'],
    ]],
    ['Commissions', [
      ['Enter (on a card)', 'Edit the commission'],
      ['Double-click the art', 'Open the linked artwork in its app'],
      ['Ctrl+Enter', 'Save the commission (in the editor)'],
      ['Esc', 'Close the editor without saving'],
      ['Drag a card', 'Move it between columns (into the last one: marks it done)'],
      ['Double-click a column title', 'Rename the column'],
      ['Drop a file or folder from Explorer', 'New commission linked to it, in that column'],
      ['Right-click a card', 'Card menu: edit, show in Library or Explorer, client preview, collage, move, delete'],
    ]],
    ['Date picker', [
      ['← / →', 'Previous / next day'],
      ['↑ / ↓', 'Previous / next week'],
      ['PgUp / PgDn', 'Previous / next month'],
      ['Enter', 'Pick the day'],
    ]],
  ];

  // [element id, name, what it does]. The icon is cloned from the element.
  const BUTTONS = [
    ['Library · navigation', [
      ['btnBack', 'Back', 'Previous folder (Alt+←)'],
      ['btnForward', 'Forward', 'Next folder (Alt+→)'],
      ['btnUp', 'Up', 'Parent folder (Backspace)'],
      ['btnStar', 'Favorite', 'Pin this folder to Favorites, bottom left'],
      ['fbSave', 'Save view', 'Save the current search (tags, types, text) to Favorites'],
      ['btnInspector', 'Info panel', 'Details of the selection (I)'],
      ['sortLink', 'Link sorting', 'Folder cards follow the file sort order'],
    ]],
    ['Library · what shows', [
      ['btnRefs', 'Hide refs', 'Lit: files tagged as references are hidden (the reference tag chips show hidden too)'],
      ['btnSafe', 'Safe mode', 'Lit: files with a "Hide in Safe mode" tag are hidden (their chips show hidden) and commission art is blurred'],
      ['btnDupes', 'Duplicates', 'Find exact copies in this folder and all subfolders, and clear them out'],
      ['btnStacks', 'Stacks', 'Versions of one piece (sketch_v2, final…) fold behind the newest one'],
      ['btnNames', 'Names', 'Always show file names under the tiles'],
      ['deepMode', 'Folder / all subfolders', 'Show only this folder\'s files, or every file below it'],
      ['viewMode', 'Layout', 'Masonry (natural shapes) or square grid'],
    ]],
    ['Commissions', [
      ['boardDensity', 'Card style', 'Full artwork, condensed with a colour glow, or text only'],
      ['btnWatermark', 'Watermark', 'Logo, size and opacity for client previews'],
    ]],
    ['Top bar', [
      ['btnSettings', 'Settings', 'This window (Ctrl+,). A dot means there\'s something new to read'],
    ]],
  ];

  const kbd = (keys) => h('span', { class: 'kc' }, ...keys.split(' / ').flatMap((alt, i) => [
    i ? h('span', { class: 'kc-or' }, 'or') : null,
    ...alt.split(/\+(?!$)/).flatMap((k, j) => [j ? h('span', { class: 'kc-plus' }, '+') : null, h('kbd', {}, k)]),
  ]));

  function iconOf(id) {
    const el = document.getElementById(id);
    // Works while that view is hidden too: no computed styles. Segmented controls show each
    // option; buttons their main icon (eye toggles: the open eye).
    const svgs = el ? [...el.querySelectorAll('svg:not(.eye-shut)')] : [];
    const box = h('span', { class: 'sc-ico' });
    for (const s of el?.classList.contains('seg') ? svgs : svgs.slice(0, 1)) box.append(s.cloneNode(true));
    if (!box.childNodes.length) box.append('·');
    return box;
  }

  function page() {
    const q = h('input', { type: 'search', class: 'st-search', placeholder: 'Find a shortcut or button', 'aria-label': 'Find a shortcut' });
    const list = h('div', { class: 'sc-list' });
    const fill = () => {
      const t = q.value.trim().toLowerCase();
      const hit = (...s) => !t || s.join(' ').toLowerCase().includes(t);
      const out = [];
      for (const [area, rows] of KEYS) {
        const r = rows.filter(([k, d]) => hit(area, k, d));
        if (r.length) out.push(h('section', { class: 'st-sec' }, h('h3', {}, area), ...r.map(([k, d]) => h('div', { class: 'sc-row' }, kbd(k), h('span', {}, d)))));
      }
      for (const [area, rows] of BUTTONS) {
        const r = rows.filter(([, n, d]) => hit('button', area, n, d));
        if (r.length) out.push(h('section', { class: 'st-sec' }, h('h3', {}, `Buttons · ${area}`),
          ...r.map(([id, n, d]) => h('div', { class: 'sc-row sc-btn' }, h('span', { class: 'sc-name' }, iconOf(id), h('b', {}, n)), h('span', {}, d)))));
      }
      list.replaceChildren(...(out.length ? out : [h('p', { class: 'st-note' }, 'Nothing matches.')]));
    };
    q.oninput = fill;
    fill();
    setTimeout(() => q.focus());
    return [q, list];
  }

  return { page };
})();
