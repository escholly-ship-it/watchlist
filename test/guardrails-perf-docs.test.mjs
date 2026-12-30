// Pillar 2/3/4 Guardrails: Security, Hygiene, Legacy-PWA, Asset-Budgets & Doc-Drift
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const rawBytes = (rel) => fs.readFileSync(path.join(ROOT, rel));
const gzipSize = (rel) => zlib.gzipSync(rawBytes(rel), { level: 9 }).length;

const HTML = read('index.html');
const CSS = read('style.css');
const APP = read('app.js');
const SW = read('sw.js');
const SERVER = read('server.js');
const WORKER = read('worker/src/index.js');
const WRANGLER = read('worker/wrangler.toml');
const MANIFEST = JSON.parse(read('manifest.json'));
const DESIGN = read('DESIGN.md');
const STITCH_DESIGN = read('.stitch/DESIGN.md');
const LLMS = read('llms.txt');
const GUARDRAILS_DOC = read('docs/CI-GUARDRAILS.md');

test('Hygiene: einzelnes Lockfile, keine Mac-Hostpfade, keine Alt-SDKs, keine Klartext-Secrets', () => {
  const lockCandidates = [
    'bun.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock',
    'worker/bun.lock', 'worker/package-lock.json', 'worker/pnpm-lock.yaml', 'worker/yarn.lock',
  ];
  const presentLocks = lockCandidates.filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  assert.deepEqual(presentLocks, ['bun.lock'], `Erwartet genau ein Lockfile (bun.lock), gefunden: ${presentLocks.join(', ')}`);

  const trackedFiles = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((f) => !/\.(png|jpg|jpeg|webp|ico|gif)$/i.test(f));

  const hostPathNeedle = '/' + 'Users/';
  const forbiddenSdks = ['google-' + 'generativeai', 'GEMINI_' + 'API_KEY', 'GOOGLE_' + 'API_KEY'];
  const secretPatterns = [
    new RegExp('hooks\\.slack\\.com/' + 'services/'),
    new RegExp('\\bgh' + 'p_[A-Za-z0-9]{20,}'),
    new RegExp('\\bgithub_' + 'pat_[A-Za-z0-9_]{20,}'),
    new RegExp('\\bAIza' + 'Sy[A-Za-z0-9_-]{25,}'),
    new RegExp('\\bsk' + '-[A-Za-z0-9]{24,}'),
    /TMDB_API_KEY\s*=\s*['"][A-Za-z0-9]{16,}['"]/,
  ];

  for (const rel of trackedFiles) {
    const content = read(rel);
    assert.equal(content.includes(hostPathNeedle), false, `Hostpfad in getrackter Datei: ${rel}`);
    for (const token of forbiddenSdks) {
      assert.equal(content.includes(token), false, `Verbotenes SDK/Key-Token (${token}) in: ${rel}`);
    }
    for (const re of secretPatterns) {
      assert.doesNotMatch(content, re, `Verdaechtiges Secret-Muster (${re}) in: ${rel}`);
    }
  }
});

test('Sicherheit & Konfiguration: Worker-Routen-Allowlist, keine Debug-Routen, Wrangler Free-Tier & server.js Header', () => {
  const allowedRoutes = [
    'GET /family-overlap',
    'GET /live-tv',
    'GET /magazine',
    'GET /sync',
    'GET /tmdb/details',
    'GET /tmdb/search',
    'POST /availability',
    'POST /magazine-build',
    'POST /magazine/feedback',
    'POST /magazine/refresh',
    'POST /rebuild-taste',
    'PUT /sync',
  ].sort();

  const foundRoutes = [...WORKER.matchAll(/url\.pathname\s*===\s*'([^']+)'\s*&&\s*request\.method\s*===\s*'([^']+)'/g)]
    .map((m) => `${m[2]} ${m[1]}`)
    .sort();
  assert.deepEqual(foundRoutes, allowedRoutes, 'Worker-Routen weichen von der Allowlist ab (keine Debug-/Test-Routen)');

  const cronsMatch = WRANGLER.match(/^crons\s*=\s*\[(.*?)\]/m);
  assert.ok(cronsMatch, 'wrangler.toml muss crons definieren');
  const cronList = cronsMatch[1].match(/"[^"]+"/g) || [];
  assert.ok(cronList.length <= 5, `Cloudflare Free Tier erlaubt max. 5 Crons, gefunden: ${cronList.length}`);
  assert.match(WRANGLER, /\[observability\.logs\][\s\S]*?persist\s*=\s*false/);

  assert.match(APP, /function esc\(/);
  assert.match(APP, /function escAttr\(/);

  assert.match(SERVER, /X-Content-Type-Options['"],\s*['"]nosniff/);
  assert.match(SERVER, /max-age=31536000,\s*immutable/);
  assert.match(SERVER, /searchParams\.has\('v'\)/);
});

test('SW-, PWA- & Legacy-WebView-Invarianten: Cache-Paritaet, /sync-Bypass, U+FE0E, color-mix & A11y', () => {
  const swVerMatch = SW.match(/const CACHE_VERSION\s*=\s*'v(\d+)'/);
  assert.ok(swVerMatch, 'sw.js muss CACHE_VERSION definieren');
  const ver = swVerMatch[1];

  const htmlVers = [...HTML.matchAll(/\?v=(\d+)/g)].map((m) => m[1]);
  assert.ok(htmlVers.length >= 3, 'index.html muss versionierte CSS/JS-Assets einbinden');
  assert.ok(htmlVers.every((v) => v === ver), `index.html ?v= (${htmlVers.join(',')}) != sw.js v${ver}`);

  const shellBlock = SW.match(/const APP_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(shellBlock);
  const shellVers = [...shellBlock[1].matchAll(/\?v=(\d+)/g)].map((m) => m[1]);
  assert.ok(shellVers.length >= 3);
  assert.ok(shellVers.every((v) => v === ver), `APP_SHELL_ASSETS ?v= (${shellVers.join(',')}) != sw.js v${ver}`);
  assert.match(SW, /url\.pathname === '\/sync' \|\| url\.pathname === '\/family-overlap'\)\)\s*return;/);

  assert.equal(MANIFEST.id, './');
  assert.equal(MANIFEST.start_url, './');
  assert.equal(MANIFEST.scope, './');

  assert.match(HTML, /<meta http-equiv="Content-Security-Policy"/);
  assert.match(HTML, /<script defer src="sync-merge\.js\?v=\d+"><\/script>/);
  assert.match(HTML, /<script defer src="app\.js\?v=\d+"><\/script>/);
  assert.doesNotMatch(HTML, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(\.0)?\b/i);
  assert.match(HTML, /class="logo-play">\u25B6\uFE0E<\/span>/);

  const cssLines = CSS.split(/\r?\n/);
  let colorMixDeclCount = 0;
  for (let i = 0; i < cssLines.length; i++) {
    const line = cssLines[i].trim();
    if (line.startsWith('/*') || line.startsWith('*')) continue;
    if (line.includes('color-mix(') && !line.startsWith('@supports')) {
      colorMixDeclCount++;
      const windowAbove = cssLines.slice(Math.max(0, i - 3), i).join('\n');
      assert.match(windowAbove, /@supports\s*\(\s*color:\s*color-mix\(/, `Ungeschuetztes color-mix() in style.css:${i + 1}`);
    }
  }
  assert.ok(colorMixDeclCount >= 1);
  assert.ok((CSS.match(/:focus-visible/g) || []).length >= 10);
  assert.ok((CSS.match(/prefers-reduced-motion/g) || []).length >= 4);
});

test('Asset- & Bundle-Budgets (+20-25% Puffer ueber optimiertem Ist-Stand)', () => {
  const rawBudgets = {
    'index.html': 43000,
    'style.css': 170000,
    'app.js': 330000,
    'sync-merge.js': 7300,
    'sw.js': 11200,
    'worker/src/index.js': 142000,
    'icon-192.png': 13000,
    'icon-512.png': 61000,
    'og-image.png': 118000,
    'favicon-16.png': 700,
    'favicon-32.png': 1400,
    'icon.svg': 1400,
  };
  for (const [rel, maxRaw] of Object.entries(rawBudgets)) {
    const actual = rawBytes(rel).length;
    assert.ok(actual <= maxRaw, `${rel} ueberschreitet Roh-Budget: ${actual} B > ${maxRaw} B`);
  }

  const gzBudgets = {
    'index.html': 9800,
    'style.css': 30500,
    'app.js': 90000,
    'sync-merge.js': 2800,
    'sw.js': 4500,
    'worker/src/index.js': 40000,
  };
  for (const [rel, maxGz] of Object.entries(gzBudgets)) {
    const actual = gzipSize(rel);
    assert.ok(actual <= maxGz, `${rel} ueberschreitet gzip-Budget: ${actual} B > ${maxGz} B`);
  }

  const criticalFiles = ['index.html', 'style.css', 'app.js', 'sync-merge.js'];
  const criticalRaw = criticalFiles.reduce((sum, rel) => sum + rawBytes(rel).length, 0);
  const criticalGz = criticalFiles.reduce((sum, rel) => sum + gzipSize(rel), 0);
  assert.ok(criticalRaw <= 550000, `Kritischer Pfad (roh): ${criticalRaw} B > 550000 B`);
  assert.ok(criticalGz <= 133000, `Kritischer Pfad (gzip): ${criticalGz} B > 133000 B`);
});

test('Doku-Paritaet: DESIGN.md, .stitch/DESIGN.md, llms.txt & docs/CI-GUARDRAILS.md bleiben aktuell', () => {
  const swVer = SW.match(/const CACHE_VERSION\s*=\s*'v(\d+)'/)[1];
  const dvhLines = CSS.split(/\r?\n/).filter((l) => /\d+dvh\b/.test(l)).length;
  const envCount = (CSS.match(/env\(safe-area-inset-/g) || []).length;

  assert.match(DESIGN, new RegExp(`sw\\.js\` \`v${swVer}\``));
  assert.doesNotMatch(DESIGN, /760\s*px/);
  assert.match(DESIGN, /640/);
  assert.match(DESIGN, /960/);
  assert.match(DESIGN, /Network-First/);

  assert.match(STITCH_DESIGN, new RegExp(`\`sw\\.js\` \`v${swVer}\``));
  assert.match(STITCH_DESIGN, new RegExp(`\\?v=${swVer}`));
  assert.match(STITCH_DESIGN, new RegExp(`\`${dvhLines}\` \`dvh\``));
  assert.match(STITCH_DESIGN, new RegExp(`Exakt ${envCount} zentrale Tokens`));

  for (const endpoint of ['/sync', '/magazine', '/magazine/feedback', '/magazine/refresh', '/availability', '/tmdb/*', '/live-tv', '/magazine-build', '/rebuild-taste']) {
    assert.ok(LLMS.includes(endpoint), `llms.txt fehlt Endpoint ${endpoint}`);
  }
  assert.match(LLMS, /https:\/\/escholly-ship-it\.github\.io\/watchlist\//);
  assert.doesNotMatch(LLMS, /key=[A-Za-z0-9]{20,}/);

  assert.match(GUARDRAILS_DOC, /39 \/ 42 = 92,9 %/);
  assert.match(GUARDRAILS_DOC, /scripts\/pruefen\.sh/);
});

test('Ladezeit: Schriften vom eigenen Server, Leer-Hinweis steht ohne app.js', () => {
  const html = read('index.html');
  const css = read('style.css');
  assert.equal(/fonts\.(googleapis|gstatic)\.com/.test(html), false, 'index.html lädt wieder fremde Schriften');
  const dateien = [...css.matchAll(/url\('(fonts\/[^']+\.woff2)'\)/g)].map((m) => m[1]);
  assert.equal(dateien.length, 4);
  for (const rel of dateien) assert.ok(fs.existsSync(path.join(ROOT, rel)), `Schriftdatei fehlt: ${rel}`);

  const skript = html.match(/id="emptyState"[\s\S]*?<script>([\s\S]*?)<\/script>/)[1];
  const sichtbar = (speicher, search = '', hash = '') => {
    let weg = false;
    const el = { classList: { remove: () => { weg = true; } } };
    new Function('localStorage', 'location', 'document', skript)(
      { getItem: (k) => (k in speicher ? speicher[k] : null) }, { search, hash }, { getElementById: () => el });
    return weg;
  };
  assert.equal(sichtbar({}), true);
  assert.equal(sichtbar({ watchlist_items: '[]' }), true);
  assert.equal(sichtbar({ watchlist_items: '[{"id":1}]' }), false);
  assert.equal(sichtbar({ watchlist_sync_key: 'x' }), false);
  assert.equal(sichtbar({}, '?key=x'), false);
  assert.equal(sichtbar({}, '', '#sync=x'), false);
});
