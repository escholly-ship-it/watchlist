import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const MERGE_SRC = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function createDomEnv(opts = {}) {
  const elementsById = new Map();
  const focusLog = [];
  const makeEl = (id = '', tagName = 'div') => {
    let html = '';
    const classes = new Set();
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      value: '',
      dataset: {},
      style: { setProperty() {} },
      children: [],
      parentNode: null,
      disabled: false,
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c); return true;
          }
          if (force) classes.add(c); else classes.delete(c);
          return !!force;
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        const arr = listeners.get(type) || [];
        arr.push(fn);
        listeners.set(type, arr);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type) || [];
        listeners.set(type, arr.filter((f) => f !== fn));
      },
      dispatch(type, evt = {}) {
        for (const fn of listeners.get(type) || []) fn(evt);
      },
      focus() { focusLog.push(el.id || el.className || el.tagName); },
      select() {},
      remove() {
        if (el.parentNode && Array.isArray(el.parentNode.children)) {
          el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
        }
        if (el.id) elementsById.delete(el.id);
      },
      closest() { return null; },
      querySelector(sel) {
        if (sel === '.service-btn') return el.children.find((c) => c.className && c.className.includes('service-btn')) || null;
        return makeEl('', 'button');
      },
      querySelectorAll(sel) {
        const wanted = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        return el.children.filter((c) => {
          const cls = String(c.className || '').split(/\s+/);
          return wanted.some((w) => cls.includes(w));
        });
      },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = el;
        if (child.id) elementsById.set(child.id, child);
        el.children.push(child);
        return child;
      },
      insertBefore(child) {
        return el.appendChild(child);
      },
      append(...nodes) {
        nodes.forEach((n) => el.appendChild(n));
      },
      replaceChildren(...nodes) {
        el.children = [];
        nodes.forEach((n) => el.appendChild(n));
      },
      get textContent() { return html; },
      set textContent(v) { html = String(v ?? ''); },
      get innerHTML() { return html; },
      set innerHTML(v) {
        html = String(v ?? '');
        if (id === 'serviceGrid' && html.includes('service-btn')) {
          el.children = [];
          const btn = makeEl('', 'button');
          btn.className = 'service-btn';
          el.appendChild(btn);
        }
      },
    };
    return el;
  };

  const getEl = (id) => {
    if (!elementsById.has(id)) {
      const el = makeEl(id);
      if (id === 'syncGenConfirmBox') el.classList.add('hidden');
      elementsById.set(id, el);
    }
    return elementsById.get(id);
  };

  const storage = new Map();
  const clipboardLog = [];
  const nav = {
    onLine: true,
    userAgent: opts.userAgent || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0',
    platform: opts.platform || 'MacIntel',
    maxTouchPoints: opts.maxTouchPoints ?? 0,
    clipboard: { writeText: async (t) => { clipboardLog.push(t); } },
    serviceWorker: { register: () => Promise.resolve({ update: () => Promise.resolve() }) },
  };
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    AbortController,
    Event: class Event { constructor(type) { this.type = type; } },
    setTimeout: (fn) => { if (opts.syncTimers) { fn(); return 0; } return 0; },
    clearTimeout,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    Number,
    String,
    Promise,
    RegExp,
    Intl,
    encodeURIComponent,
    decodeURIComponent,
    crypto: {
      getRandomValues: (a) => {
        for (let i = 0; i < a.length; i++) a[i] = (i * 17 + 5) & 255;
        return a;
      },
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: nav,
    window: {
      navigator: nav,
      location: { search: '', hash: '', origin: 'https://example.test', pathname: '/watchlist/' },
      history: { replaceState() {} },
      addEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: {
      body: makeEl('body'),
      activeElement: null,
      visibilityState: 'visible',
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('search-wrapper'),
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: (t) => makeEl('', t),
      execCommand: () => true,
    },
    IntersectionObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ items: [], deleted: [] }) }),
  });
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx._getEl = getEl;
  ctx._focusLog = focusLog;
  ctx._clipboardLog = clipboardLog;
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('WL-1: Neue leere Liste anlegen verlangt Bestaetigung, kopiert alten Link und bietet Undo', async () => {
  assert.match(HTML_SRC, /id="btnSyncGenerate"[^>]*>Neue leere Liste anlegen<\/button>/);
  assert.match(HTML_SRC, /Du wechselst zu einer neuen, leeren Liste\./);
  assert.match(HTML_SRC, /Link der jetzigen Liste kopieren/);
  assert.match(HTML_SRC, /id="btnSyncGenConfirm"[^>]*>Wechseln<\/button>/);
  assert.match(HTML_SRC, /id="btnSyncGenCancel"[^>]*>Abbrechen<\/button>/);

  const ctx = createDomEnv();
  ctx.bindEvents();
  const OLD_KEY = 'old-mock-list-'.padEnd(40, 'x');
  vm.runInContext(`
    SYNC_KEY = ${JSON.stringify(OLD_KEY)};
    SYNC_ENABLED = true;
    items = [{ id: 'x1', tmdbId: 603, title: 'Matrix', type: 'movie', watched: false, addedAt: 1, updatedAt: 1 }];
  `, ctx);

  // Klick auf "Neue leere Liste anlegen" oeffnet erst die Rueckfrage statt sofort zu leeren
  ctx._getEl('btnSyncGenerate').dispatch('click');
  assert.equal(ctx._getEl('syncGenConfirmBox').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('btnSyncGenerate').classList.contains('hidden'), true);
  assert.equal(vm.runInContext('SYNC_KEY', ctx), OLD_KEY);
  assert.equal(vm.runInContext('items.length', ctx), 1);

  // Alten Link kopieren
  ctx._getEl('btnSyncGenCopyOld').dispatch('click');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx._clipboardLog.length, 1);
  assert.ok(ctx._clipboardLog[0].includes(`?key=${OLD_KEY}`));

  // Abbrechen laesst alles unveraendert
  ctx._getEl('btnSyncGenCancel').dispatch('click');
  assert.equal(ctx._getEl('syncGenConfirmBox').classList.contains('hidden'), true);
  assert.equal(vm.runInContext('SYNC_KEY', ctx), OLD_KEY);

  // Wechseln legt neue Liste an und bietet "Zurück zur alten Liste" in der Undo-Leiste
  ctx._getEl('btnSyncGenerate').dispatch('click');
  ctx._getEl('btnSyncGenConfirm').dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  const newKey = vm.runInContext('SYNC_KEY', ctx);
  assert.notEqual(newKey, OLD_KEY);
  const undoBar = ctx._getEl('undoBar');
  const undoBtn = undoBar.children.find((c) => c.className === 'undo-bar-btn');
  assert.ok(undoBtn, 'Undo-Leiste muss erscheinen');
  assert.equal(undoBtn.textContent, 'Zurück zur alten Liste');

  // Undo stellt alte Liste + alten Schluessel sofort wieder her
  undoBtn.dispatch('click');
  assert.equal(vm.runInContext('SYNC_KEY', ctx), OLD_KEY);
  assert.equal(vm.runInContext('items.length', ctx), 1);
  assert.equal(vm.runInContext('items[0].title', ctx), 'Matrix');
});

test('WL-2: Einheitliche deutsche Begriffe (Listen-Link / Schlüssel)', () => {
  assert.match(HTML_SRC, /<h2 id="syncModalTitle">Liste verbinden<\/h2>/);
  assert.match(HTML_SRC, /Füge den Link eurer Liste ein, dann erscheint sie auf diesem Gerät\./);
  assert.match(HTML_SRC, /id="btnSyncSave"[^>]*>Liste laden<\/button>/);
  assert.match(HTML_SRC, /Schon eine Liste\? Link einfügen/);
  assert.doesNotMatch(HTML_SRC, /Sync-Key \(URL-Key\)/);
  assert.doesNotMatch(HTML_SRC, /Speichern &amp; Synchronisieren|Speichern & Synchronisieren/);
  assert.doesNotMatch(APP_SRC, /Sync fehlgeschlagen — bitte Key prüfen/);
  assert.match(APP_SRC, /Die Liste ließ sich nicht laden\. Stimmt der Link\?/);
});

test('WL-3: Suche vs Filter im Leerzustand getrennt mit eigenem Ausweg', () => {
  const ctx = createDomEnv();
  ctx.bindEvents();
  vm.runInContext(`
    items = [{ id: 'm1', tmdbId: 603, title: 'Matrix', year: '1999', type: 'movie', serviceId: 'netflix', watched: false, addedAt: 1, updatedAt: 1 }];
    quickSearchQuery = 'Dune';
    activeFilter = 'all';
    renderWatchlist();
  `, ctx);

  let emptyBox = ctx._getEl('watchlist').children.find((c) => c.className === 'watchlist-empty-filtered');
  assert.ok(emptyBox, 'Leerer Such-Zustand muss gerendert werden');
  assert.equal(emptyBox.children[0].textContent, '„Dune“ steht nicht auf eurer Liste.');
  const addBtn = emptyBox.children[1].children[0];
  assert.equal(addBtn.textContent, '„Dune“ suchen und hinzufügen');

  // Filter-Leerzustand ohne Suche
  vm.runInContext(`
    quickSearchQuery = '';
    activeFilter = 'tv';
    renderWatchlist();
  `, ctx);
  emptyBox = ctx._getEl('watchlist').children.find((c) => c.className === 'watchlist-empty-filtered');
  assert.ok(emptyBox, 'Leerer Filter-Zustand muss gerendert werden');
  assert.equal(emptyBox.children[0].textContent, 'Kein Titel passt zu diesen Filtern.');
  const resetBtn = emptyBox.children[1].children[0];
  assert.equal(resetBtn.textContent, 'Filter zurücksetzen');
  resetBtn.dispatch('click');
  assert.equal(vm.runInContext('activeFilter', ctx), 'all');
});

test('WL-4: Schritt 2 hat "‹ Anderer Titel" und setzt Fokus sinnvoll', () => {
  assert.match(HTML_SRC, /id="btnAddBack"[^>]*>‹ Anderer Titel<\/button>/);
  const ctx = createDomEnv({ syncTimers: true });
  ctx.bindEvents();
  vm.runInContext(`
    runAvailabilityCheck = async () => {};
    selectResult({ id: 438631, media_type: 'movie', title: 'Dune', release_date: '2021-09-15' });
  `, ctx);
  assert.ok(ctx._focusLog.includes('service-btn'), 'Fokus muss in Schritt 2 auf ersten Dienst gehen');

  ctx._focusLog.length = 0;
  ctx._getEl('btnAddBack').dispatch('click');
  assert.equal(ctx._getEl('serviceSelect').classList.contains('hidden'), true);
  assert.equal(ctx._getEl('searchResults').classList.contains('hidden'), false);
  assert.ok(ctx._focusLog.includes('searchInput'), 'Fokus muss beim Zurueckgehen aufs Suchfeld');
});

test('WL-5: Einzahl bei Filter mit genau 1 Film / 1 Serie', () => {
  const ctx = createDomEnv();
  vm.runInContext(`
    items = [
      { id: 'm1', tmdbId: 1, title: 'Matrix', type: 'movie', serviceId: 'netflix', watched: false, addedAt: 2, updatedAt: 2 },
      { id: 's1', tmdbId: 2, title: 'Breaking Bad', type: 'tv', serviceId: 'netflix', watched: false, addedAt: 1, updatedAt: 1 },
    ];
    activeFilter = 'movie';
    renderWatchlist();
  `, ctx);
  let badge = ctx._getEl('watchlist').children.find((c) => c.className === 'count-badge');
  assert.equal(badge.textContent, '1 offen · 1 Film');

  vm.runInContext(`
    activeFilter = 'tv';
    renderWatchlist();
  `, ctx);
  badge = ctx._getEl('watchlist').children.find((c) => c.className === 'count-badge');
  assert.equal(badge.textContent, '1 offen · 1 Serie');

  vm.runInContext(`
    items.push({ id: 'm2', tmdbId: 3, title: 'Inception', type: 'movie', serviceId: 'prime', watched: false, addedAt: 3, updatedAt: 3 });
    activeFilter = 'movie';
    renderWatchlist();
  `, ctx);
  badge = ctx._getEl('watchlist').children.find((c) => c.className === 'count-badge');
  assert.equal(badge.textContent, '2 offen · 2 Filme');
});

test('WL-6: Tastenkürzel (⌘V) nur am Mac, nicht auf iPhone/TV', () => {
  const macCtx = createDomEnv({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  });
  assert.match(vm.runInContext('skyCopyToastMessage("Dune")', macCtx), /⌘V/);

  const iosCtx = createDomEnv({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  });
  const iosMsg = vm.runInContext('skyCopyToastMessage("Dune")', iosCtx);
  assert.equal(iosMsg, '„Dune" kopiert. In Sky Go ins Suchfeld einfügen.');
  assert.doesNotMatch(iosMsg, /⌘V/);

  const tvCtx = createDomEnv({
    userAgent: 'Mozilla/5.0 (Linux; Android 11; Philips 55OLED706) AppleWebKit/537.36 Chrome/94.0.4606.85 Safari/537.36',
    platform: 'Linux armv8l',
    maxTouchPoints: 0,
  });
  assert.doesNotMatch(vm.runInContext('skyCopyToastMessage("RTL")', tvCtx), /⌘V/);
});

test('WL-7 & SW: 16 px Schluesselfeld, 48x48 px Ziele, Cache v28', () => {
  assert.match(CSS_SRC, /\.sync-key-input\s*\{[^}]*font-size:\s*max\(16px,\s*1em\);/);
  assert.match(CSS_SRC, /\.btn-hub-add\s*\{[^}]*min-height:\s*48px;/);
  assert.match(CSS_SRC, /\.btn-hub-dismiss\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/);
  assert.match(CSS_SRC, /\.copy-confirm-pill-close\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/);
  assert.match(SW_SRC, /const CACHE_VERSION = 'v28';/);
});
