import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

test('v33: Ruhige Kopfzeile mit #moreMenu, 3 Haupt-Tabs & 4er-Dock', () => {
  const headerHtml = HTML.match(/<header class="header">[\s\S]*?<\/header>/)[0];
  assert.match(headerHtml, /id="btnSearchExpand"/);
  assert.match(headerHtml, /id="btnMoreMenu"/);
  assert.match(headerHtml, /id="btnAdd"/);
  assert.doesNotMatch(headerHtml, /id="btnThemeToggle"/);
  assert.doesNotMatch(headerHtml, /id="btnSyncKey"/);
  assert.doesNotMatch(headerHtml, /id="btnInstallPwa"/);

  const menuHtml = HTML.match(/<dialog[^>]*id="moreMenu"[\s\S]*?<\/dialog>/)[0];
  assert.match(menuHtml, /id="btnThemeToggle"/);
  assert.match(menuHtml, /id="btnListDensity"/);
  assert.match(menuHtml, /id="btnSyncKey"/);
  assert.match(menuHtml, /id="btnInstallPwa"/);

  assert.match(HTML, /id="tabList"/);
  assert.match(HTML, /id="tabDiscover"/);
  assert.match(HTML, /id="tabLiveNow"/);
  assert.doesNotMatch(HTML, /id="tabLivePrime"/);
  assert.match(HTML, /id="occSharedBtn"/);
  assert.match(CSS, /\.tonight-picks-grid/);
  assert.match(CSS, /\.live-mode-switch/);
  assert.match(CSS, /grid-template-columns:\s*1fr 1fr auto 1fr;/);
});

test('v33: 3-Vorschläge-Abendwahl & Gemeinsam-Schnittmenge in renderTonightFocus', () => {
  const els = new Map();
  const makeEl = (id = '') => {
    const classes = new Set();
    const attrs = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      dataset: {},
      style: {},
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f === undefined ? (classes.has(k) ? (classes.delete(k), false) : (classes.add(k), true)) : (f ? classes.add(k) : classes.delete(k), !!f)),
        contains: (k) => classes.has(k),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) || null,
      addEventListener() {},
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      replaceChildren() {},
    };
  };
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap, AbortController,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { platform: 'iPhone', maxTouchPoints: 5 },
    window: { location: { origin: 'https://example.test', pathname: '/', search: '?key=' + 'k'.repeat(32), hash: '', href: 'https://example.test/' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: {
      documentElement: { dataset: {} },
      activeElement: null,
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => {
        const el = makeEl();
        let raw = '';
        Object.defineProperty(el, 'textContent', {
          get: () => raw,
          set: (v) => { raw = String(v); el.innerHTML = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
        });
        return el;
      },
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);

  vm.runInContext(`
    items = [
      { id: 'a', tmdbId: 1, type: 'movie', title: 'Alpha', runtime: 95, rating: 7.2, serviceId: 'ard', watched: false, addedAt: 10 },
      { id: 'b', tmdbId: 2, type: 'movie', title: 'Beta Shared', runtime: 130, rating: 8.1, serviceId: 'netflix', watched: false, addedAt: 20 },
      { id: 'c', tmdbId: 3, type: 'movie', title: 'Gamma', runtime: 88, rating: 7.9, serviceId: 'prime', watched: false, addedAt: 30 },
      { id: 'd', tmdbId: 4, type: 'movie', title: 'Delta', runtime: 150, rating: 8.5, serviceId: 'disney', watched: false, addedAt: 40 },
    ];
    indexFamilyOverlap({ memberCount: 2, overlaps: [{ key: 'movie:2', tmdbId: 2, type: 'movie', count: 2, others: ['Person B'] }] });
    renderTonightFocus();
  `, ctx);

  const html = getEl('tonightFocusCard').innerHTML;
  assert.match(html, /Heute Abend/);
  assert.match(html, /Gemeinsam \(1\)/);
  assert.match(html, /Beta Shared/);
  assert.match(html, /Mit Person B/);
  assert.equal((html.match(/class="tonight-pick-card"/g) || []).length, 3);
  assert.equal(getEl('occSharedBtn').classList.contains('hidden'), false);
  // Shared item comes first!
  assert.ok(html.indexOf('Beta Shared') < html.indexOf('Delta'));
});

test('v33: sw.js umgeht /family-overlap und Antworten mit private/no-store', () => {
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.match(swSrc, /url\.pathname === '\/sync' \|\| url\.pathname === '\/family-overlap'\)\)\s*return;/);
  assert.match(swSrc, /\\b\(no-store\|private\)\\b\/i\.test\(cc\)/);
});

test('v33: applySyncKey leert familyOverlap-State & localStorage und Undo stellt ihn wieder her', async () => {
  const storage = new Map();
  const els = new Map();
  const makeEl = (id = '') => {
    const classes = new Set();
    const attrs = new Map();
    return {
      id,
      innerHTML: '',
      textContent: '',
      dataset: {},
      style: {},
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f === undefined ? (classes.has(k) ? (classes.delete(k), false) : (classes.add(k), true)) : (f ? classes.add(k) : classes.delete(k), !!f)),
        contains: (k) => classes.has(k),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) || null,
      addEventListener() {},
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      replaceChildren() {},
      remove() {},
      focus() {},
    };
  };
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const keyA = 'a'.repeat(40);
  const keyB = 'b'.repeat(40);
  const fetchedKeys = [];
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap, AbortController,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { platform: 'iPhone', maxTouchPoints: 5 },
    window: { location: { origin: 'https://example.test', pathname: '/', search: `?key=${keyA}`, hash: '', href: `https://example.test/?key=${keyA}` }, history: { replaceState() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: { documentElement: { dataset: {} }, body: makeEl('body'), activeElement: null, getElementById: getEl, querySelector: () => makeEl(), querySelectorAll: () => [], createElement: () => makeEl(), addEventListener() {} },
    fetch: async (url, opts = {}) => {
      fetchedKeys.push({ url: String(url), key: opts.headers && opts.headers['X-API-Key'] });
      if (String(url).includes('/family-overlap')) {
        return { ok: true, json: async () => ({ memberCount: 2, overlaps: [], sharedPicks: [] }) };
      }
      return { ok: true, json: async () => ({ items: [] }) };
    },
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);

  let undoFn = null;
  ctx.showUndoBar = (_msg, fn) => { undoFn = fn; };
  vm.runInContext(`
    SYNC_KEY = '${keyA}';
    SYNC_ENABLED = true;
    indexFamilyOverlap({ memberCount: 2, overlaps: [{ key: 'movie:7', tmdbId: 7, type: 'movie', count: 2, others: ['Person B'] }], sharedPicks: [] });
    lsSet(FAMILY_OVERLAP_KEY, JSON.stringify({ overlaps: [{ key: 'movie:7' }] }));
  `, ctx);
  assert.equal(vm.runInContext('familyOverlapMap.size', ctx), 1);

  await ctx.applySyncKey(keyB);
  assert.equal(vm.runInContext('familyOverlapMap.size', ctx), 0);
  assert.equal(storage.has('watchlist_family_overlap_v1'), false);
  assert.ok(fetchedKeys.some((f) => f.url.includes('/family-overlap') && f.key === keyB));

  assert.equal(typeof undoFn, 'function');
  undoFn();
  assert.equal(vm.runInContext('familyOverlapMap.size', ctx), 1);
  assert.equal(storage.has('watchlist_family_overlap_v1'), true);
});
