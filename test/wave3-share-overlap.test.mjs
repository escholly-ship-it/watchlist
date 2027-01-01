import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function createHarness(initialStorage = {}, urlSearch = '', fetchImpl = null) {
  const storage = new Map(Object.entries(initialStorage));
  const els = new Map();
  const makeEl = (id = '') => {
    const classes = new Set();
    const attrs = new Map();
    return {
      id,
      _txt: '',
      innerHTML: '',
      get textContent() { return this._txt; },
      set textContent(v) { this._txt = String(v); this.innerHTML = String(v); },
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
      addEventListener() {},
      removeChild() {},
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
      location: { origin: 'https://example.test', pathname: '/', search: urlSearch, hash: '', href: `https://example.test/${urlSearch}` },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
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
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return { ctx, getEl, storage };
}

test('w3: unverbundene lokale Liste mit ?key= wird geschuetzt und nicht still uebernommen', () => {
  const incomingKey = 'b'.repeat(40);
  const { ctx } = createHarness(
    { watchlist_items: JSON.stringify([{ id: 'loc1', title: 'Meine Offline-Liste' }]) },
    `?key=${incomingKey}`
  );
  assert.equal(vm.runInContext('SYNC_KEY', ctx), null);
  assert.equal(vm.runInContext('pendingSharedSyncKey', ctx), incomingKey);
});

test('w3: promptAutoAddConfirm nennt keine rohe TMDB-ID mehr', () => {
  assert.equal(/\(TMDB \$\{tmdbId\}\)/.test(APP), false);
  assert.match(APP, /Diese geteilte Serie|Diesen geteilten Film/);
});

test('w3: ?share= startet vor pullFromServer und addFromMagazine vermeidet Doppel-Availability-Abruf', async () => {
  const initMatch = APP.match(/async function init\(\) \{[\s\S]*?\n\}/);
  assert.ok(initMatch);
  const shareIdx = initMatch[0].indexOf('handleSharedItemParam(shareParams)');
  const pullIdx = initMatch[0].indexOf('await pullFromServer()');
  assert.ok(shareIdx > 0 && shareIdx < pullIdx, '?share= muss vor await pullFromServer() starten');

  let availabilityCalls = 0;
  const { ctx } = createHarness({}, '', async (url) => {
    if (String(url).includes('/availability')) availabilityCalls++;
    return { ok: true, status: 200, json: async () => ({}) };
  });
  await ctx.addFromMagazine({
    tmdb_id: 603,
    type: 'movie',
    title: 'Matrix',
    year: '1999',
    _resolvedProviders: { flat: ['netflix'], rent: [], buy: [], checkedAt: Date.now() },
  }, { silent: true });
  assert.equal(availabilityCalls, 0, 'Bereits geladene Availability muss wiederverwendet werden');
  assert.equal(vm.runInContext('items.length', ctx), 1);
});

test('w3: syncSharedOccasionButton setzt leere shared-Filter in Liste und Heute Abend zurueck', () => {
  const { ctx } = createHarness();
  vm.runInContext(`
    items = [{ id: '1', tmdbId: 1, type: 'movie', title: 'Solo', watched: false }];
    activeListOccasion = 'shared';
    tonightMood = 'shared';
    tonightFilters.add('shared');
    indexFamilyOverlap({ memberCount: 2, overlaps: [], sharedPicks: [] });
    syncSharedOccasionButton();
  `, ctx);
  assert.equal(vm.runInContext('activeListOccasion', ctx), 'all');
  assert.equal(vm.runInContext('tonightMood', ctx), 'all');
  assert.equal(vm.runInContext("tonightFilters.has('shared')", ctx), false);
});

test('w3: Graceful Wave-7-Hooks fuer PUT /sync rev/items und Magazine-Undo restored=false', async () => {
  assert.match(APP, /if \(lastSyncRev\) putBody\.baseRev = lastSyncRev;/);
  assert.match(APP, /if \(Array\.isArray\(putData\.items\)\)/);
  assert.match(APP, /if \(body && body\.restored === false\) return false;/);

  const key = 'a'.repeat(40);
  const { ctx } = createHarness({ watchlist_sync_key: key }, `?key=${key}`, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, restored: false }),
  }));
  const ok = await ctx.sendMagazineFeedback('movie_1', 'undo', 'Test', { type: 'movie' });
  assert.equal(ok, false);
});

test('w3: applySyncKey trennt unverbundene lokale Liste sauber und stellt sie per Undo wieder her', async () => {
  const incomingKey = 'c'.repeat(40);
  const putPayloads = [];
  let overlapCalls = 0;
  const { ctx, storage } = createHarness(
    { watchlist_items: JSON.stringify([{ id: 'loc1', tmdbId: 99, type: 'movie', title: 'Offline-Titel', watched: false }]) },
    `?key=${incomingKey}`,
    async (url, opts = {}) => {
      if (String(url).includes('/family-overlap')) {
        overlapCalls++;
        return { ok: true, status: 200, json: async () => ({ memberCount: 2, overlaps: [], sharedPicks: [] }) };
      }
      if (String(url).includes('/sync') && opts.method === 'PUT') {
        putPayloads.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, rev: 'rev-new' }) };
      }
      if (String(url).includes('/sync')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ id: 'srv1', tmdbId: 100, type: 'movie', title: 'Server-Titel', watched: false }], rev: 'rev-srv' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  );
  vm.runInContext(`
    loadItemsLocal();
    lastSyncRev = 'rev-stale';
    lastOverlapFetchAt = Date.now();
    globalThis.__capturedUndo = null;
    const __origShowUndoBar = showUndoBar;
    showUndoBar = (msg, fn, opts) => { globalThis.__capturedUndo = fn; return __origShowUndoBar(msg, fn, opts); };
  `, ctx);
  await ctx.applySyncKey(incomingKey);
  assert.equal(putPayloads.length, 0, 'Offline-Liste darf nicht in fremde Watchlist hochgeladen werden');
  const activeIds = vm.runInContext('items.map(it => it.id)', ctx);
  assert.deepEqual(Array.from(activeIds), ['srv1']);
  assert.equal(vm.runInContext('lastSyncRev', ctx), 'rev-srv');
  assert.ok(overlapCalls >= 1, 'lastOverlapFetchAt-Throttle muss beim Listenwechsel zurueckgesetzt werden');

  // Undo muss die unverbundene lokale Liste wiederherstellen und den Key entfernen
  assert.equal(typeof ctx.__capturedUndo, 'function');
  ctx.__capturedUndo();
  assert.equal(vm.runInContext('SYNC_KEY', ctx), null);
  assert.equal(vm.runInContext('SYNC_ENABLED', ctx), false);
  assert.equal(storage.has('watchlist_sync_key'), false);
  assert.deepEqual(Array.from(vm.runInContext('items.map(it => it.id)', ctx)), ['loc1']);
  assert.equal(vm.runInContext('lastSyncRev', ctx), 'rev-stale');
});

test('w3: syncFromOtherTabKey setzt lastSyncRev und lastOverlapFetchAt zurueck', () => {
  const keyA = 'a'.repeat(40);
  const keyB = 'b'.repeat(40);
  const { ctx, storage } = createHarness({ watchlist_sync_key: keyA }, `?key=${keyA}`);
  storage.set('watchlist_sync_key', keyB);
  vm.runInContext(`
    lastSyncRev = 'rev-a';
    lastOverlapFetchAt = Date.now() - 1000;
    syncFromOtherTabKey(${JSON.stringify(keyB)}, { key: ${JSON.stringify(keyB)}, items: [], deleted: [] });
  `, ctx);
  assert.equal(vm.runInContext('SYNC_KEY', ctx), keyB);
  assert.equal(vm.runInContext('lastSyncRev', ctx), null);
});
