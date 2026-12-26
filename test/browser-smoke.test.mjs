import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const CHROME_BIN = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const target = path.resolve(rootDir, reqPath === '/' ? 'index.html' : `.${reqPath}`);
      if (!target.startsWith(rootDir + path.sep) && target !== path.join(rootDir, 'index.html')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
      fs.createReadStream(target).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function waitForWs(proc) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`Chrome CDP timeout: ${buf}`)), 12000);
    proc.stderr.on('data', (chunk) => {
      buf += chunk.toString();
      const match = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited ${code}: ${buf}`));
    });
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of (this.listeners.get(msg.method) || [])) fn(msg.params, msg.sessionId);
      }
    };
  }
  ready() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-smoke-'));
  const proc = spawn(
    CHROME_BIN,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-features=MacAppCodeSignClone',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const wsUrl = await waitForWs(proc);
  const cdp = new CDP(wsUrl);
  await cdp.ready();
  return {
    cdp,
    cleanup() {
      try { cdp.close(); } catch { /* ignore */ }
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function loadPage(cdp, sessionId, url, { seedScript } = {}) {
  let seedId = null;
  if (seedScript) {
    const res = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: seedScript }, sessionId);
    seedId = res.identifier;
  }
  const loaded = new Promise((resolve) => {
    const onLoad = (_p, sid) => {
      if (sid === sessionId) resolve();
    };
    cdp.on('Page.loadEventFired', onLoad);
    setTimeout(resolve, 3500);
  });
  await cdp.send('Page.navigate', { url }, sessionId);
  await loaded;
  await new Promise((r) => setTimeout(r, 300));
  if (seedId) {
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seedId }, sessionId).catch(() => {});
  }
}

test('Philips-TV ES2018-Syntax-Gate & SW-Cache-Paritaet ueber alle Client-Skripte', () => {
  for (const file of ['app.js', 'sync-merge.js', 'sw.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.equal(/\?\./.test(src), false, `${file} enthaelt ES2020 Optional Chaining (?.)`);
    assert.equal(/\?\?/.test(src), false, `${file} enthaelt ES2020 Nullish Coalescing (??)`);
    assert.equal(/(\?\?=|\|\|=|&&=)/.test(src), false, `${file} enthaelt ES2021 Logical Assignment`);
    assert.equal(/\.replaceAll\(/.test(src), false, `${file} enthaelt ES2021 String.replaceAll`);
    assert.equal(/\.at\(/.test(src), false, `${file} enthaelt ES2022 .at()`);
    assert.equal(/Object\.hasOwn\(/.test(src), false, `${file} enthaelt ES2022 Object.hasOwn`);
    assert.equal(/structuredClone\(/.test(src), false, `${file} enthaelt structuredClone`);
  }

  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const verMatch = sw.match(/const CACHE_VERSION = 'v(\d+)'/);
  assert.ok(verMatch, 'CACHE_VERSION in sw.js fehlt');
  const v = verMatch[1];
  for (const asset of [`style.css?v=${v}`, `sync-merge.js?v=${v}`, `app.js?v=${v}`]) {
    assert.ok(html.includes(asset), `index.html referenziert ${asset} nicht`);
    assert.ok(sw.includes(`./${asset}`), `sw.js cached ./${asset} nicht`);
  }
  assert.ok(html.includes('http-equiv="Content-Security-Policy"'), 'CSP-Meta fehlt in index.html');

  const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
  const tmdbCap = workerSrc.match(/const TMDB_CALL_CEILING = (\d+)/);
  const totalCap = workerSrc.match(/const FREE_TIER_SUBREQUEST_LIMIT = (\d+)/);
  assert.ok(tmdbCap && Number(tmdbCap[1]) <= 34, 'TMDB_CALL_CEILING darf 34 nicht ueberschreiten');
  assert.ok(totalCap && Number(totalCap[1]) <= 48, 'FREE_TIER_SUBREQUEST_LIMIT darf 48 nicht ueberschreiten');
});

test('Offline Headless-Chrome-Smoke: 3 Viewports, A11y, <mark>-Suche, XSS-Schutz & Shared-Link-Isolation', {
  skip: !CHROME_BIN ? 'Google Chrome nicht gefunden' : false,
  timeout: 45000,
}, async () => {
  const { server, url } = await startStaticServer(ROOT);
  const { cdp, cleanup } = await launchChrome();
  try {
    // 1. Service Worker Endpoint liefert 200 JS
    const swRes = await fetch(`${url}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('content-type') || '', /javascript/);

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const pageErrors = [];
    const cspErrors = [];
    cdp.on('Runtime.exceptionThrown', (p, sid) => {
      if (sid === sessionId) {
        pageErrors.push(`${p.exceptionDetails.text} ${p.exceptionDetails.exception?.description || ''}`);
      }
    });
    cdp.on('Log.entryAdded', (p, sid) => {
      if (sid === sessionId && /Content Security Policy/i.test(p.entry?.text || '')) {
        cspErrors.push(p.entry.text);
      }
    });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Log.enable', {}, sessionId);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] }, sessionId);
    cdp.on('Fetch.requestPaused', (p, sid) => {
      if (sid === sessionId) {
        cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }, sid).catch(() => {});
      }
    });

    // 2. 3-Viewport-Layout & A11y-Check (inkl. #syncBannerBtn)
    for (const vp of [
      { w: 390, h: 844, mobile: true },
      { w: 744, h: 1133, mobile: true },
      { w: 1440, h: 900, mobile: false },
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.w,
        height: vp.h,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      }, sessionId);
      await loadPage(cdp, sessionId, `${url}/`);
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const hasMain = !!document.querySelector('main');
          const hasH1 = !!document.querySelector('h1');
          const unnamed = [];
          for (const el of document.querySelectorAll('button, a')) {
            const txt = (el.innerText || el.textContent || '').trim();
            const label = el.getAttribute('aria-label') || el.getAttribute('title') || '';
            const labelledBy = el.getAttribute('aria-labelledby');
            const imgAlt = [...el.querySelectorAll('img')].map((i) => i.alt || '').join('').trim();
            if (!txt && !label && !labelledBy && !imgAlt) {
              unnamed.push({ tag: el.tagName, id: el.id, cls: el.className });
            }
          }
          return { overflow, hasMain, hasH1, unnamed };
        })()`,
        returnByValue: true,
      }, sessionId);
      assert.equal(result.value.overflow, 0, `Horizontaler Overflow bei ${vp.w}x${vp.h}: ${result.value.overflow}px`);
      assert.equal(result.value.hasMain, true, `<main> fehlt bei ${vp.w}x${vp.h}`);
      assert.equal(result.value.hasH1, true, `<h1> fehlt bei ${vp.w}x${vp.h}`);
      assert.deepEqual(result.value.unnamed, [], `Unbenannte Buttons/Links bei ${vp.w}x${vp.h}`);
    }

    // 3. Interaktive <mark>-Suche & XSS-Schutz im echten Browser-DOM
    const sampleItems = [
      {
        id: 'movie-101',
        tmdbId: 101,
        type: 'movie',
        title: 'Dune: Wüstenplanet',
        originalTitle: 'Dune',
        year: 2021,
        watched: false,
        providers: ['netflix'],
        addedAt: Date.now() - 2000,
        updatedAt: Date.now() - 1000,
      },
      {
        id: 'movie-202',
        tmdbId: 202,
        type: 'movie',
        title: 'Test <img src=x onerror="window.__wlXss=1"> Alpha',
        originalTitle: 'Alpha',
        year: 2024,
        watched: false,
        providers: ['arte'],
        addedAt: Date.now() - 1500,
        updatedAt: Date.now() - 500,
      },
    ];
    await loadPage(cdp, sessionId, `${url}/`, {
      seedScript: `
        localStorage.setItem('watchlist_items', ${JSON.stringify(JSON.stringify(sampleItems))});
        localStorage.setItem('watchlist_sync_key', '${'a'.repeat(40)}');
      `,
    });
    const markRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const input = document.getElementById('quickSearchInput');
        if (!input) return { ok: false, reason: 'no quickSearchInput' };
        input.value = 'Wüsten';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const marks = [...document.querySelectorAll('mark')].map((m) => m.textContent);
        const xssTriggered = !!window.__wlXss;
        const injectedImg = document.querySelector('#watchlist img[src="x"]');
        return { ok: true, marks, xssTriggered, hasInjectedImg: !!injectedImg };
      })()`,
      returnByValue: true,
    }, sessionId);
    assert.equal(markRes.result.value.ok, true);
    assert.ok(markRes.result.value.marks.some((m) => /wüsten/i.test(m)), `Kein <mark>-Treffer gefunden: ${JSON.stringify(markRes.result.value.marks)}`);
    assert.equal(markRes.result.value.xssTriggered, false, 'XSS in Titel wurde ausgefuehrt!');
    assert.equal(markRes.result.value.hasInjectedImg, false, 'Iniziertes <img>-Element wurde im DOM erzeugt!');

    // 4. Shared-Link-Isolation im echten Browser: fremder 40-stelliger ?key= darf lokale Liste nicht ueberschreiben
    await loadPage(cdp, sessionId, `${url}/?key=${'b'.repeat(40)}`);
    const isoRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const banner = document.getElementById('sharedLinkBanner');
        const keyAfter = localStorage.getItem('watchlist_sync_key');
        const itemsAfter = JSON.parse(localStorage.getItem('watchlist_items') || '[]');
        return {
          bannerVisible: !!banner && !banner.classList.contains('hidden'),
          keyAfter,
          itemCount: itemsAfter.length,
        };
      })()`,
      returnByValue: true,
    }, sessionId);
    assert.equal(isoRes.result.value.bannerVisible, true, '#sharedLinkBanner muss bei fremdem ?key= sichtbar sein');
    assert.equal(isoRes.result.value.keyAfter, 'a'.repeat(40), 'Lokaler watchlist_sync_key darf nicht still ueberschrieben werden');
    assert.equal(isoRes.result.value.itemCount, 2, 'Lokale Liste darf bei fremdem ?key= nicht geleert werden');

    assert.deepEqual(pageErrors, [], `Runtime pageErrors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(cspErrors, [], `CSP-Verstoesse: ${cspErrors.join(' | ')}`);
  } finally {
    cleanup();
    await new Promise((resolve) => server.close(resolve));
  }
});
