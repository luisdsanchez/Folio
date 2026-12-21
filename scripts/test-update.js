'use strict';
// Local end-to-end test of auto-update, no GitHub needed:  npm run test:update
//   1. builds "Folio Test" 0.0.1 and 0.0.2 (own app id + install folder, so a real Folio install is
//      untouched) with the update feed pointing at http://127.0.0.1:47613/
//   2. serves 0.0.2 from test-update/server on that port
//   3. installs 0.0.1 (one-click, per user) and opens it
// Then in the app: after ~8 s a pill "Update ready · Folio 0.0.2 · Restart" appears in the top
// bar (Settings › What's new shows the progress). Click it: Folio closes, updates, reopens, and
// says "Updated to Folio 0.0.2". Ctrl+C here stops the server. Uninstall "Folio Test" from
// Windows Settings › Apps afterwards. Log: %APPDATA%\easel-test\update.log (test builds use their own data folder).
// Flags: --skip-build (reuse test-update/ builds), --no-install (only build + serve).

const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'test-update');
const PORT = 47613;
const FEED = `http://127.0.0.1:${PORT}/`;
const args = new Set(process.argv.slice(2));
const builder = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');

/** The real build config (package.json "build") with test overrides, as its own config file. */
function build(version, outDir) {
  console.log(`\n=== Building Folio Test ${version} ===`);
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build;
  const cfg = {
    ...base,
    appId: 'com.luisdsanchez.folio.test',
    productName: 'Folio Test',
    artifactName: 'FolioTest-Setup-${version}.${ext}',
    directories: { ...base.directories, output: outDir },
    nsis: { ...base.nsis, shortcutName: 'Folio Test' },
    publish: [{ provider: 'generic', url: FEED }],
    // productName inside the app = "Folio Test" → main.js uses %APPDATA%\easel-test
    extraMetadata: { version, name: 'folio-test', productName: 'Folio Test' }, // install folder Programs\folio-test
  };
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `builder-${version}.json`);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  execFileSync(process.execPath, [builder, '--win', '--publish', 'never', '--config', file], { cwd: ROOT, stdio: 'inherit' });
}

if (!args.has('--skip-build')) {
  fs.rmSync(OUT, { recursive: true, force: true });
  build('0.0.1', path.join(OUT, 'old'));
  build('0.0.2', path.join(OUT, 'server'));
}

const serverDir = path.join(OUT, 'server');
if (!fs.existsSync(path.join(serverDir, 'latest.yml'))) throw new Error('test-update/server/latest.yml missing: run without --skip-build');

http.createServer((req, res) => {
  const f = path.join(serverDir, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, ''));
  console.log(`[feed] ${req.method} ${req.url}`);
  if (!f.startsWith(serverDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`\nUpdate feed (Folio Test 0.0.2) at ${FEED}`);
  if (args.has('--no-install')) { console.log('Install test-update/old/FolioTest-Setup-0.0.1.exe yourself. Ctrl+C to stop.'); return; }
  const setup = path.join(OUT, 'old', 'FolioTest-Setup-0.0.1.exe');
  console.log('Installing Folio Test 0.0.1 (it opens by itself when done)…');
  spawn(setup, [], { detached: true, stdio: 'ignore' }).unref();
  console.log('\nWatch the top bar: "Update ready · Folio 0.0.2 · Restart" within ~10 s. Click it.\nCtrl+C here when done; then uninstall "Folio Test" in Windows Settings › Apps.');
});
