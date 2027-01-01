import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function createHarness(fetchImpl) {
  const storage = new Map();
  const els = new Map();
  const winListeners = new Map();
  const undos = [];
  const makeEl = (id = '') => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      id,
      _txt: '',
      innerHTML: '',
      get textContent() { return this._txt; },
      set textContent(v) { this._txt = String(v); this.innerHTML = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
      className: '',
      disabled: false,
      dataset: {},
      style: { setProperty() {} },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f === undefined ? (classes.has(k) ? (classes.delete(k), false) : (classes.add(k), true)) : (f ? classes.add(k) : classes.delete(k), !!f)),
        contains: (k) => classes.has(k),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) || null,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      contains: () => false,
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      replaceChildren() {},
      append() {},
      appendChild() {},
      insertBefore() {},
      insertAdjacentHTML() {},
      remove() {},
      focus() {},
      close() {},
      removeAttribute() {},
    };
  };
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); if (id && typeof id.unref === 'function') id.unref(); return id; },
    clearTimeout,
    URL,
    URLSearchParams,
    Intl,
    Map,
    Set,
    WeakMap,
    AbortController,
    CSS: { escape: (s) => String(s) },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { onLine: true, platform: 'iPhone', maxTouchPoints: 5 },
    window: {
      location: { origin: 'https://example.test', pathname: '/', search: '', hash: '', href: 'https://example.test/' },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
    },
    document: {
      documentElement: { dataset: {} },
      body: makeEl('body'),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener() {},
    },
    fetch: fetchImpl || (async () => ({ ok: false, status: 500, json: async () => ({}) })),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  ctx.showUndoBar = (msg, fn) => undos.push({ msg, fn });
  return { ctx, getEl, undos, winListeners };
}

test('w5: Discover und Live-TV zeigen Fehlerstatus mit Erneut-versuchen statt falschem Platzhalter', async () => {
  const { ctx, getEl } = createHarness(async () => ({ ok: false, status: 503, json: async () => ({}) }));
  const key = 'a'.repeat(40);
  vm.runInContext(`SYNC_KEY = '${key}'; SYNC_ENABLED = true; lsSet('watchlist_sync_key', '${key}');`, ctx);

  await ctx.fetchMagazine();
  assert.equal(vm.runInContext('magazineLoadError', ctx), true);
  vm.runInContext(`activeMainView = 'discover'; renderDiscoverView();`, ctx);
  assert.match(getEl('discoverView').innerHTML, /konnten gerade nicht geladen werden/);
  assert.match(getEl('discoverView').innerHTML, /data-mag-retry="1"/);

  await ctx.fetchLiveTv();
  assert.equal(vm.runInContext('liveTvLoadError', ctx), true);
  vm.runInContext(`activeMainView = 'live'; renderLiveView();`, ctx);
  assert.match(getEl('liveView').innerHTML, /konnte gerade nicht geladen werden/);
  assert.match(getEl('liveView').innerHTML, /Erneut versuchen/);
});

test('w5: Alle 7 fehlenden Familien-Aktionen bieten Instant-Undo', async () => {
  const { ctx, undos } = createHarness(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }));

  // 1. quickAddSearchResult + Undo entfernt Titel wieder
  await ctx.quickAddSearchResult({ id: 101, media_type: 'movie', title: 'QuickFilm' });
  assert.equal(vm.runInContext('items.length', ctx), 1);
  assert.equal(undos.length, 1);
  undos[0].fn();
  assert.equal(vm.runInContext('items.length', ctx), 0);

  // 2. pinService & unpinService
  vm.runInContext(`items = [{ id: 'p1', tmdbId: 2, type: 'movie', title: 'PinFilm', serviceId: 'arte', watched: false, shortlist: null, providers: { flat: ['arte'] } }];`, ctx);
  const item = vm.runInContext('items[0]', ctx);
  ctx.pinService(item, 'netflix');
  assert.equal(item.pinnedServiceId, 'netflix');
  undos[undos.length - 1].fn();
  assert.equal(item.pinnedServiceId, undefined);
  assert.equal(item.serviceId, 'arte');

  // 3. toggleItemWatched (auch beim Zuruecknehmen von geschaut -> offen)
  item.watched = true;
  ctx.toggleItemWatched(item);
  assert.equal(item.watched, false);
  assert.match(undos[undos.length - 1].msg, /wieder offen/);
  undos[undos.length - 1].fn();
  assert.equal(item.watched, true);

  // 4. CSS-Regeln und Handler fuer die uebrigen Undo-Wege & #undoBar/#miniActiveBar Overlap-Fix
  assert.match(APP, /showUndoBar\(`„\$\{item\.title\}“ hinzugefügt`, \(\) => undoAddedItem\(item\.id\)\)/);
  assert.match(APP, /showUndoBar\(`✓ „\$\{it\.title\}" hinzugefügt`, \(\) => undoAddedItem\(item\.id\)\)/);
  assert.match(APP, /showUndoBar\('Leiste ausgeblendet'/);
  assert.match(APP, /document\.body\.classList\.add\('has-mini-bar'\)/);
  assert.match(CSS, /body\.has-mini-bar \.undo-bar/);
});

test('w5: online-Event laedt fehlende Discover- und Live-TV-Daten automatisch nach', () => {
  assert.match(APP, /window\.addEventListener\('online', async \(\) => \{[\s\S]*if \(magazineLoadError \|\| !magazine\) fetchMagazine\(\);[\s\S]*if \(liveTvLoadError \|\| !liveTvData\) fetchLiveTv\(\);/);
});
