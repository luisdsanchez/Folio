# Folio.

Art file browser + commission board for Windows.

**Install:** download `Folio-Setup-x.y.z.exe` from [Releases](https://github.com/luisdsanchez/Folio/releases/latest).
It updates itself after that. The installer isn't code-signed, so Windows may say "Windows
protected your PC": click **More info › Run anyway**.

- **Library**: masonry grid of your art (PSD/PSB, Clip Studio, Krita, OpenRaster, Procreate, Moko, images). Folders preview their newest pieces. Tags, file-type filters and one search box (`#tag`, `.type`, names); saved views in Favorites.
- **Commissions**: kanban board; cards show artwork straight from a linked file or folder, with save history, watermarked previews and progress collages.

Keys: arrows · Enter open · Space quick look · I info panel · T tag · 1–9 toggle tags · Backspace up · Alt+←/→ history · Ctrl+F search · Ctrl+wheel zoom · F5 refresh · Ctrl+1/2 tabs · Ctrl+, settings. Every key is listed in Settings › Shortcuts.

Data: `%APPDATA%\easel` (board in `easel-data.json`, thumbnails in `thumb-cache`; the folder keeps the app's old name, Easel). Updates and uninstalls leave it alone.

## Run from source

```
npm install
npm start          (or Run Folio.bat)
```

The brand font (Aktiv Grotesk, from Adobe Fonts) isn't in the repo or the releases: they show Segoe UI.

Releasing, auto-update and testing it: [RELEASING.md](RELEASING.md).
