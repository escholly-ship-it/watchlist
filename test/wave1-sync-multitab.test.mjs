import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');
const SW = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function createHarness(initialStorage = {}, fetchImpl = null) {
  const storage = new Map(Object.entries(initialStorage));
  const els = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const toasts = [];
  const makeEl = (id = '') => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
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
      dispatchEvent: (ev) => {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      replaceChildren() {},
      remove() {},
      focus() {},
      append() {},
      appendChild() {},
      insertBefore() {},
    };
  };
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const keyA = 'a'.repeat(40);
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
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { onLine: true, platform: 'iPhone', maxTouchPoints: 5 },
    window: {
      location: { origin: 'https://example.test', pathname: '/', search: `?key=${keyA}`, hash: '', href: `https://example.test/?key=${keyA}` },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
      dispatchStorage: (key, newValue) => {
        for (const fn of winListeners.get('storage') || []) fn({ key, newValue });
      },
    },
    document: {
      documentElement: { dataset: {} },
      body: makeEl('body'),
      activeElement: null,
      visibilityState: 'visible',
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
      },
    },
    fetch: fetchImpl || (async () => ({ ok: true, json: async () => ({ items: [] }) })),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  ctx.showAutoAddToast = (msg, type) => toasts.push({ msg, type });
  return { ctx, storage, getEl, toasts, keyA };
}

test('w1: sw.js umgeht /sync, /sync/, /family-overlap und /family-overlap/', () => {
  assert.match(SW, /\/\^\\\/\(sync\|family-overlap\)\\\/\?\$\/\.test\(url\.pathname\)/);
  const re = /^\/(sync|family-overlap)\/?$/;
  assert.equal(re.test('/sync'), true);
  assert.equal(re.test('/sync/'), true);
  assert.equal(re.test('/family-overlap'), true);
  assert.equal(re.test('/family-overlap/'), true);
  assert.equal(re.test('/magazine'), false);
});

test('w1: prevSnapshot.familyOverlap sichert memberCount und Undo stellt es wieder her', async () => {
  const { ctx, keyA } = createHarness();
  const keyB = 'b'.repeat(40);
  let undoFn = null;
  ctx.showUndoBar = (_msg, fn) => { undoFn = fn; };
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    indexFamilyOverlap({ memberCount: 4, overlaps: [{ key: 'movie:7', tmdbId: 7, type: 'movie', count: 2, others: ['Person B'] }], sharedPicks: [] });
  `, ctx);
  assert.equal(vm.runInContext('familyMemberCount', ctx), 4);
  await ctx.applySyncKey(keyB);
  assert.equal(vm.runInContext('familyMemberCount', ctx), 0);
  assert.equal(typeof undoFn, 'function');
  undoFn();
  assert.equal(vm.runInContext('familyMemberCount', ctx), 4);
});

test('w1: Multi-Tab-Schutz blockiert saveItemsLocal und wechselt sauber bei fremdem Key', () => {
  const keyA = 'a'.repeat(40);
  const keyB = 'b'.repeat(40);
  const { ctx, storage } = createHarness({
    watchlist_sync_key: keyB,
    watchlist_items: JSON.stringify([{ id: 'b1', title: 'Liste B' }]),
    watchlist_deleted: '[]',
  });
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    items = [{ id: 'a1', title: 'Liste A' }];
  `, ctx);
  const saved = vm.runInContext('saveItemsLocal()', ctx);
  assert.equal(saved, false);
  const storedItems = JSON.parse(storage.get('watchlist_items'));
  assert.equal(storedItems[0].id, 'b1');

  ctx.setupOfflineAndInstallUi();
  ctx.window.dispatchStorage('watchlist_tab_sync_v1', JSON.stringify({
    key: keyB,
    items: [{ id: 'b1', title: 'Liste B' }],
    deleted: [],
    familyOverlap: { memberCount: 2, overlaps: [], sharedPicks: [] },
  }));
  assert.equal(vm.runInContext('SYNC_KEY', ctx), keyB);
  assert.equal(vm.runInContext('items[0].id', ctx), 'b1');
});

test('w1: HTTP 413 setzt syncProblem auf too_large und plant keinen Retry', async () => {
  let calls = 0;
  const { ctx, getEl } = createHarness({}, async (url, opts = {}) => {
    calls++;
    if (opts.method === 'PUT') return { ok: false, status: 413, json: async () => ({ error: 'too large' }) };
    return { ok: true, json: async () => ({ items: [] }) };
  });
  const keyA = 'a'.repeat(40);
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    items = [{ id: '1', title: 'Groß', updatedAt: 100 }];
    lsSet('watchlist_sync_key', '${keyA}');
    lsSet(UNSENT_KEY, '1');
  `, ctx);
  await ctx.syncWithServer();
  assert.equal(vm.runInContext('syncProblem', ctx), 'too_large');
  assert.equal(vm.runInContext('retryTimer', ctx), null);
  assert.match(getEl('syncBannerText').textContent, /zu groß/i);
  assert.equal(calls, 2);
});

test('w1: restorePreviousSyncList plant Retry wenn unsent=1 und stellt syncProblem & memberCount wieder her', async () => {
  const { ctx, keyA } = createHarness();
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    lsSet('watchlist_sync_key', '${keyA}');
    restorePreviousSyncList({
      key: '${keyA}',
      items: [{ id: '1', title: 'Offline Edit', updatedAt: 5 }],
      deletedItems: [],
      magazine: null,
      activeMagProvider: 'all',
      familyOverlap: { memberCount: 3, overlaps: [], sharedPicks: [] },
      syncProblem: 'fail',
      unsent: '1',
    });
  `, ctx);
  assert.notEqual(vm.runInContext('retryTimer', ctx), null);
  assert.equal(vm.runInContext('syncProblem', ctx), 'fail');
  assert.equal(vm.runInContext('familyMemberCount', ctx), 3);
  vm.runInContext('clearTimeout(retryTimer); retryTimer = null;', ctx);
});

test('w1: syncBannerBtn zeigt Busy-Zustand waehrend aktivem Retry', async () => {
  let releaseFetch = null;
  let first = true;
  const { ctx, getEl, keyA } = createHarness({}, () => {
    if (first) {
      first = false;
      return new Promise((resolve) => {
        releaseFetch = () => resolve({ ok: true, json: async () => ({ items: [] }) });
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({ items: [] }) });
  });
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    syncProblem = 'fail';
    lsSet('watchlist_sync_key', '${keyA}');
  `, ctx);
  ctx.setupOfflineAndInstallUi();
  const btn = getEl('syncBannerBtn');
  btn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  assert.match(getEl('syncBannerText').textContent, /Synchronisiere/i);
  releaseFetch();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('aria-busy'), 'false');
});

test('w1: Listenwechsel loest wartende syncWaiters und syncRetryBusy sauber auf (kein Deadlock)', async () => {
  const { ctx, getEl, keyA } = createHarness({}, () => new Promise(() => {}));
  const keyB = 'b'.repeat(40);
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    syncProblem = 'fail';
    lsSet('watchlist_sync_key', '${keyA}');
  `, ctx);
  ctx.setupOfflineAndInstallUi();
  const btn = getEl('syncBannerBtn');
  btn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(btn.disabled, true);
  assert.equal(vm.runInContext('syncRetryBusy', ctx), true);
  // Switch key while sync is stuck in-flight
  const p = ctx.applySyncKey(keyB);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(vm.runInContext('syncRetryBusy', ctx), false);
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('aria-busy'), 'false');
  void p;
});

test('w1: restorePreviousSyncList schreibt STORAGE_KEY vor watchlist_sync_key und plant keinen Retry bei auth/too_large', () => {
  const writeOrder = [];
  const { ctx, storage, keyA } = createHarness();
  const origSet = ctx.localStorage.setItem;
  ctx.localStorage.setItem = (k, v) => {
    writeOrder.push(k);
    origSet(k, v);
  };
  const keyB = 'b'.repeat(40);
  vm.runInContext(`
    SYNC_KEY = '${keyB}';
    SYNC_ENABLED = true;
    lsSet('watchlist_sync_key', '${keyB}');
    lsSet(STORAGE_KEY, JSON.stringify([{ id: 'b1', title: 'B' }]));
  `, ctx);
  writeOrder.length = 0;
  vm.runInContext(`
    restorePreviousSyncList({
      key: '${keyA}',
      items: [{ id: 'a1', title: 'A', updatedAt: 10 }],
      deletedItems: [],
      magazine: null,
      activeMagProvider: 'all',
      familyOverlap: { memberCount: 2, overlaps: [], sharedPicks: [] },
      syncProblem: 'too_large',
      unsent: '1',
    });
  `, ctx);
  const idxItems = writeOrder.indexOf('watchlist_items');
  const idxUnsent = writeOrder.indexOf('watchlist_unsent');
  const idxKey = writeOrder.indexOf('watchlist_sync_key');
  assert.ok(idxItems >= 0 && idxItems < idxKey, 'watchlist_items muss vor watchlist_sync_key geschrieben werden');
  assert.ok(idxUnsent >= 0 && idxUnsent < idxKey, 'watchlist_unsent muss vor watchlist_sync_key geschrieben werden');
  assert.equal(vm.runInContext('retryTimer', ctx), null, 'Kein Auto-Retry bei too_large');
  assert.equal(JSON.parse(storage.get('watchlist_items'))[0].id, 'a1');
});

test('w1: HTTP 403 setzt auth ohne Auto-Retry; saveItems in veraltetem Tab setzt keinen UNSENT_KEY', async () => {
  const { ctx, storage, keyA } = createHarness({}, async () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) }));
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    lsSet('watchlist_sync_key', '${keyA}');
  `, ctx);
  await ctx.syncWithServer();
  assert.equal(vm.runInContext('syncProblem', ctx), 'auth');
  assert.equal(vm.runInContext('retryTimer', ctx), null);

  const keyB = 'b'.repeat(40);
  storage.set('watchlist_sync_key', keyB);
  storage.delete('watchlist_unsent');
  vm.runInContext('saveItems();', ctx);
  assert.equal(storage.has('watchlist_unsent'), false, 'Veralteter Tab darf watchlist_unsent nicht setzen');
});

test('w1: Cross-Tab TAB_SYNC_KEY-Event uebernimmt fremde Aenderung ohne Rueckschreib-Schleife', () => {
  let setCalls = 0;
  const keyA = 'a'.repeat(40);
  const { ctx, storage } = createHarness({
    watchlist_sync_key: keyA,
    watchlist_items: JSON.stringify([{ id: '1', title: 'Alt', updatedAt: 10 }]),
    watchlist_deleted: '[]',
  });
  const origSet = ctx.localStorage.setItem;
  ctx.localStorage.setItem = (k, v) => {
    if (k === 'watchlist_items' || k === 'watchlist_deleted' || k === 'watchlist_tab_sync_v1') setCalls++;
    origSet(k, v);
  };
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    items = [{ id: '1', title: 'Alt', updatedAt: 10 }];
    deletedItems = [];
  `, ctx);
  ctx.setupOfflineAndInstallUi();
  const env = JSON.stringify({
    key: keyA,
    items: [{ id: '1', title: 'Neu', updatedAt: 20 }],
    deleted: [],
  });
  ctx.window.dispatchStorage('watchlist_tab_sync_v1', env);
  assert.equal(vm.runInContext('items[0].title', ctx), 'Neu');
  assert.equal(setCalls, 0, 'Reine Uebernahme identisch zu otherAll darf nichts zurueckschreiben');
  ctx.window.dispatchStorage('watchlist_tab_sync_v1', env);
  assert.equal(setCalls, 0);
});

test('w1: Race-Schutz — Zwischen-Events auf STORAGE_KEY/DELETED_KEY/FAMILY_OVERLAP_KEY werden ignoriert', () => {
  const keyA = 'a'.repeat(40);
  const keyB = 'b'.repeat(40);
  let writeCalls = 0;
  const { ctx, storage } = createHarness({
    watchlist_sync_key: keyB,
    watchlist_items: JSON.stringify([{ id: 'b1', title: 'Titel B', updatedAt: 10 }]),
    watchlist_deleted: '[]',
  });
  const origSet = ctx.localStorage.setItem;
  ctx.localStorage.setItem = (k, v) => {
    if (k === 'watchlist_items' || k === 'watchlist_deleted' || k === 'watchlist_tab_sync_v1') writeCalls++;
    origSet(k, v);
  };
  vm.runInContext(`
    SYNC_KEY = '${keyB}';
    SYNC_ENABLED = true;
    items = [{ id: 'b1', title: 'Titel B', updatedAt: 10 }];
    deletedItems = [];
    indexFamilyOverlap({ memberCount: 1, overlaps: [], sharedPicks: [] });
  `, ctx);
  ctx.setupOfflineAndInstallUi();

  // Tab 1 schreibt waehrend Undo lose Keys fuer Liste A, bevor watchlist_sync_key umgeschaltet wurde
  ctx.window.dispatchStorage('watchlist_items', JSON.stringify([{ id: 'a1', title: 'Geheim A', updatedAt: 99 }]));
  ctx.window.dispatchStorage('watchlist_deleted', JSON.stringify([{ id: 'a2', title: 'Del A', deleted: true, updatedAt: 99 }]));
  ctx.window.dispatchStorage('watchlist_family_overlap_v1', JSON.stringify({ memberCount: 4, overlaps: [{ key: 'movie:1', others: ['X'] }] }));
  assert.equal(vm.runInContext('SYNC_KEY', ctx), keyB);
  assert.equal(vm.runInContext('items.length', ctx), 1);
  assert.equal(vm.runInContext('items[0].id', ctx), 'b1');
  assert.equal(vm.runInContext('deletedItems.length', ctx), 0);
  assert.equal(vm.runInContext('familyMemberCount', ctx), 1);
  assert.equal(writeCalls, 0);

  // Erst das atomare TAB_SYNC_KEY-Event (nach lsSet('watchlist_sync_key', keyA)) wechselt sauber auf Liste A ohne B-Titel
  storage.set('watchlist_sync_key', keyA);
  ctx.window.dispatchStorage('watchlist_tab_sync_v1', JSON.stringify({
    key: keyA,
    items: [{ id: 'a1', title: 'Geheim A', updatedAt: 99 }],
    deleted: [],
    familyOverlap: { memberCount: 3, overlaps: [], sharedPicks: [] },
  }));
  assert.equal(vm.runInContext('SYNC_KEY', ctx), keyA);
  assert.equal(vm.runInContext('items.length', ctx), 1);
  assert.equal(vm.runInContext('items[0].id', ctx), 'a1');
  assert.equal(vm.runInContext('familyMemberCount', ctx), 3);
});

test('w1: syncRetryBusy bleibt waehrend eines syncAgain-Folgelaufs aktiv', async () => {
  let getCount = 0;
  let releaseSecond = null;
  const keyA = 'a'.repeat(40);
  const { ctx, getEl } = createHarness({}, async () => {
    getCount++;
    if (getCount === 1) return { ok: true, json: async () => ({ items: [] }) };
    return new Promise((resolve) => {
      releaseSecond = () => resolve({ ok: true, json: async () => ({ items: [] }) });
    });
  });
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    syncProblem = 'fail';
    lsSet('watchlist_sync_key', '${keyA}');
  `, ctx);
  ctx.setupOfflineAndInstallUi();
  const btn = getEl('syncBannerBtn');
  // Force an active first run that triggers a second run via syncAgain
  vm.runInContext('syncRunning = true;', ctx);
  btn.dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(vm.runInContext('syncRetryBusy', ctx), true);
  assert.equal(vm.runInContext('syncAgain', ctx), true);
  // Simulate first run finishing while syncAgain is set
  vm.runInContext('syncRunning = false; syncRunId = 1;', ctx);
  // Directly start second run like finally does
  const second = ctx.syncWithServer();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(vm.runInContext('syncRetryBusy', ctx), true);
  releaseSecond();
  await second;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(vm.runInContext('syncRetryBusy', ctx), false);
});
