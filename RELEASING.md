# Releasing Folio

Installed copies of Folio update themselves from this repo's **GitHub Releases**
(`luisdsanchez/Folio`): they check 8 s after start and every 6 hours, download a newer version
in the background, then show **Update ready · Restart** in the top bar. Settings › What's new
shows the status and has **Check now**. If you ignore the pill, the update installs when Folio quits.

## One-time setup

1. Create the repo `luisdsanchez/Folio` on GitHub (public), then push this folder:
   ```
   git init -b main
   git add .
   git commit -m "Folio 0.2.0"
   git remote add origin https://github.com/luisdsanchez/Folio.git
   git push -u origin main
   ```
2. Font: Aktiv Grotesk comes from Adobe Fonts, which doesn't clearly allow shipping the font
   inside an app, so releases use Segoe UI for now. If that's ever cleared (or the font is swapped
   for a free one): `node scripts/fonts.js pack`, commit `build/fonts.enc` (remove it from
   .gitignore), and add the `fonts.key` value as the `FONTS_KEY` repo secret. The workflow
   already unpacks it when both exist.

## Every release

1. Bump `"version"` in `package.json` (e.g. `0.2.0` → `0.3.0`).
2. Add the entry at the top of `src/renderer/js/changelog.js` (same version number).
3. Commit, tag, push:
   ```
   git commit -am "Folio 0.3.0"
   git tag v0.3.0
   git push && git push --tags
   ```
4. GitHub Actions (`.github/workflows/release.yml`) builds `Folio-Setup-0.3.0.exe` on Windows and
   publishes the release (about 5 minutes; watch the **Actions** tab). The tag must match the
   version in package.json or the build stops.

That's it: every installed Folio picks it up on its next check.

**First install:** download `Folio-Setup-x.y.z.exe` from the Releases page. Windows SmartScreen
shows "Windows protected your PC" because the installer isn't code-signed: **More info › Run
anyway**. Updates after that install without the warning.

## Testing auto-update locally (no GitHub)

```
npm run test:update
```

It builds **Folio Test** 0.0.1 and 0.0.2, serves 0.0.2 from your PC, and installs and opens 0.0.1.
Folio Test has its own app id, install folder and data folder (`%APPDATA%\easel-test`), so your
real Folio and its data are untouched.

Within about 10 s the top bar shows **Update ready · Folio 0.0.2 · Restart**. Click it: Folio
closes, installs, reopens, and says **Updated to Folio 0.0.2**. Settings › What's new shows
version 0.0.2.

- Log: `%APPDATA%\easel-test\update.log`. One `error Cannot download differentially, fallback to full
  download` line is expected here: this little test server can't send partial files (GitHub can),
  so it downloads the whole installer instead.
- Rerun without rebuilding: `npm run test:update -- --skip-build`
- Afterwards: Ctrl+C in the terminal, then uninstall **Folio Test** in Windows Settings › Apps.

## Testing the real GitHub path

Publish `v0.2.0`, install it from the Releases page, then publish `v0.2.1`. Within a few seconds
of the next start (or **Check now** in Settings), the installed 0.2.0 offers 0.2.1.

## Notes

- Data (`%APPDATA%\easel`) lives outside the install folder: updating or uninstalling never touches it.
- Build locally without publishing: `npm run dist` (installer in `dist/`).
- Running from source (`npm start`) never updates. Settings says so.
