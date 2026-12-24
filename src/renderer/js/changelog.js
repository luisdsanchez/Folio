'use strict';
/* Changelog: Settings › What's new. Newest first. When you bump "version" in package.json, add an
 * entry here: the gear shows a dot until the page is opened for the new version (settings.seenVersion). */

window.Changelog = [
  {
    version: '0.3.0', title: 'Tag chips and more thumbnails', date: 'Dec 25, 2026',
    groups: [
      ['New', [
        'Tags are chips on the toolbar beside the folder path: click = show only these, right-click = hide these, drop files on one to tag them, "+" makes a new tag',
        'File types have their own bar at the bottom of the Library, and remember what you picked or hid between restarts',
        'Both chip rows scroll sideways with the wheel or by dragging; a fade shows when there are more',
        'PureRef boards (.pur) get a thumbnail: a mosaic of the board\'s first images, and a PUR type chip without turning on Other files',
        'Thumbnails for Blender (.blend) and Aseprite files; Moko files show their layers instead of the small preview',
      ]],
      ['Changed', [
        'Bigger search box',
        'Info panel shows only the selection\'s details; tag dots switch moved to Settings › Library',
      ]],
    ],
  },
  {
    version: '0.2.2', title: 'Smarter duplicate finder', date: 'Dec 23, 2026',
    groups: [
      ['Changed', [
        'Duplicate finder ignores animation frames and other numbered sequences (walk_0001, walk_0002…): identical frames in the same folder are no longer flagged as duplicates. A frame copied somewhere else still is',
      ]],
    ],
  },
  {
    version: '0.2.1', title: 'Colour placeholders', date: 'Dec 22, 2026',
    groups: [
      ['Changed', [
        'Tiles show the picture\'s main colour while the thumbnail loads, then fade into the image (transparent art keeps the checkerboard)',
      ]],
    ],
  },
  {
    version: '0.2.0', title: 'Settings', date: 'Dec 21, 2026',
    groups: [
      ['New', [
        'Settings window: gear in the top bar or Ctrl+,',
        'Start-up: open at the last folder, Pictures or a folder you pick; start in Library, Commissions or where you left off',
        'Accent colour, UI scale (also Ctrl + Plus / Minus / 0) and Reduce motion',
        'Show hidden (dot) files; Safe mode and References can start always on or off',
        'Turn off automatic reference tagging by name',
        'Commission defaults: currency, a due date for new commissions, progress collage on finishing, watermark logo',
        'Thumbnail cache: see what it uses, pick its size limit, clean up or clear it; choose how many threads render thumbnails',
        'Shortcuts page: every key, mouse gesture and toolbar button, searchable',
        'This page',
      ]],
      ['Changed', [
        'Confirmations for deleting and for opening many files can be turned off',
        'Sharp thumbnails (screen pixel density) can be switched off for lighter, faster folders',
      ]],
    ],
  },
  {
    version: '0.1.0', title: 'First version',
    groups: [
      ['Library', [
        'Fast masonry or square grid of every art file: PSD/PSB, CLIP, Krita, OpenRaster, Procreate, Moko and common images',
        'Thumbnails load where you look first and stay put while you scroll, even in 20 000-file views',
        'Shelf of folder cards, favorites, saved searches, breadcrumbs with drives',
        'This folder or all subfolders, sort by name, date, size or type',
        'Stacks: versions of one piece fold behind the newest',
        'Tags with colours, Any/All matching, file-type chips, search with #tags and .types',
        'Safe mode and hidden references',
        'Quick look, info panel, rename and batch rename, new folder from selection, Recycle Bin delete',
        'Paste and drop images to save them, drag files out to other apps',
        'Duplicate finder',
        'Open in PureRef',
      ]],
      ['Commissions', [
        'Board with your own columns, art-first cards in three densities',
        'Link a file or folder: the card follows your newest save, even after renames and moves',
        'Client, price and paid, due date countdown, days in progress',
        'Save history snapshots, watermarked client previews (copied, ready to paste), progress collages',
        'Open the artwork or its PureRef board straight from the card',
      ]],
    ],
  },
];
