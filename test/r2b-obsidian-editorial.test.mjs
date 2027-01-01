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
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const MERGE_SRC = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function loadR2bContext({ desktop = false } = {}) {
  const elements = new Map();
  const makeEl = (id = '', tagName = 'div') => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    let html = '';
    let value = '';
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      dataset: {},
      style: { setProperty() {} },
      children: [],
      disabled: false,
      open: false,
      get value() { return value; },
      set value(v) { value = String(v); },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((k) => classes.add(k));
      },
      classList: {
        add(...c) { c.forEach((k) => classes.add(k)); },
        remove(...c) { c.forEach((k) => classes.delete(k)); },
        toggle(k, force) {
          if (force === undefined) {
            if (classes.has(k)) { classes.delete(k); return false; }
            classes.add(k); return true;
          }
          if (force) classes.add(k); else classes.delete(k);
          return !!force;
        },
        contains(k) { return classes.has(k); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      dispatch(type, evt = {}) {
        (listeners.get(type) || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...evt }));
      },
      click() { el.dispatch('click', { target: el }); },
      focus() {},
      blur() {},
      showModal() { el.open = true; },
      close() { el.open = false; },
      querySelector(sel) {
        if (sel === '.detail-modal') return getEl('detailModalInner');
        if (sel === '#detailProviders') return getEl('detailProviders');
        if (sel === '#detailHead') return getEl('detailHead');
        if (sel === '#detailPinNote') return getEl('detailPinNote');
        if (sel === '#detailPinSlot') return getEl('detailPinSlot');
        if (sel === '#detailUnpinSlot') return getEl('detailUnpinSlot');
        if (sel === '#detailInlinePinPanel') return getEl('detailInlinePinPanel');
        if (sel === '.detail-close') return null;
        if (sel.startsWith('[data-facet-count=')) {
          const k = sel.match(/="([^"]+)"/)?.[1] || '';
          return getEl(`facetDot_${k}`);
        }
        return makeEl('', 'button');
      },
      querySelectorAll(sel) {
        if (sel === '[data-dock-view]') {
          return ['list', 'discover', 'live', 'primetime'].map((v) => {
            const b = getEl(`dockTab_${v}`);
            b.dataset.dockView = v;
            return b;
          });
        }
        if (sel === '.card, .count-badge') {
          return el.children.filter((c) => c.classList.contains('card') || c.classList.contains('count-badge'));
        }
        return [];
      },
      insertBefore(node) { if (node) node._parent = el; el.children.push(node); return node; },
      append(...c) { c.forEach((x) => { if (x) x._parent = el; }); el.children.push(...c); },
      appendChild(c) { if (c) c._parent = el; el.children.push(c); return c; },
      replaceChildren(...c) { c.forEach((x) => { if (x) x._parent = el; }); el.children = [...c]; html = ''; },
      remove() {
        if (el._parent) el._parent.children = el._parent.children.filter((c) => c !== el);
      },
      closest() { return null; },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v ?? ''); },
      get textContent() { return html; },
      set textContent(v) { html = String(v ?? ''); },
    };
    return el;
  };
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const storage = new Map();
  const docEl = { dataset: {} };
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap, AbortController,
    CSS: { escape: (s) => String(s) },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { platform: desktop ? 'MacIntel' : 'iPhone', maxTouchPoints: desktop ? 0 : 5 },
    window: {
      location: { origin: 'https://example.test', pathname: '/', search: '?key=' + 't'.repeat(32), hash: '', href: 'https://example.test/' },
      history: { replaceState() {} },
      matchMedia: (q) => ({ matches: q === '(min-width: 960px)' ? desktop : false, addEventListener() {} }),
    },
    document: {
      documentElement: docEl,
      activeElement: null,
      body: makeEl('body'),
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: (t) => makeEl('', t),
      addEventListener() {},
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        results: {
          'movie:999': {
            best: { service: 'netflix', link: 'https://www.netflix.com/title/1', direct: true },
            alternatives: [],
            rentOnly: [],
          },
        },
      }),
    }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  ctx._getEl = getEl;

  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('R2b: HTML/CSS/SW setzen Zero-CLS, Zero-Blur, defer, Daumen-Dock & SWR v22 um', () => {
  assert.match(HTML_SRC, /<div class="empty-state hidden" id="emptyState">/);
  assert.match(HTML_SRC, /<link rel="stylesheet" href="style\.css\?v=36">/);
  assert.match(HTML_SRC, /<script defer src="sync-merge\.js\?v=36"><\/script>/);
  assert.match(HTML_SRC, /<script defer src="app\.js\?v=36"><\/script>/);
  assert.match(HTML_SRC, /id="btnSearchExpand"/);
  assert.match(HTML_SRC, /id="scrollTopBtn"/);
  assert.match(HTML_SRC, /id="scrollTopLabel"/);
  assert.match(HTML_SRC, /id="mobileBottomDock"/);
  assert.match(HTML_SRC, /id="btnThemeToggle"/);
  assert.match(HTML_SRC, /id="btnListDensity"/);
  assert.match(HTML_SRC, /id="activeFilterChips"/);
  assert.doesNotMatch(CSS_SRC, /backdrop-filter/);
  assert.match(CSS_SRC, /\.mobile-bottom-dock/);
  assert.match(CSS_SRC, /\.watchlist\.is-compact/);
  assert.match(SW_SRC, /const CACHE_VERSION = 'v36';/);
  assert.match(SW_SRC, /\/\\\.\(\?:css\|js\)\$\/i\.test\(url\.pathname\)/);
  assert.match(SW_SRC, /event\.waitUntil\(networkPromise\)/);
  assert.match(SW_SRC, /trimCache\(cache, MAX_RUNTIME_ENTRIES\)/);
  assert.match(CSS_SRC, /--content-pad:\s*var\(--content-gutter\);/);
  assert.doesNotMatch(CSS_SRC, /--content-pad:[^\n]*calc\(\(100% - var\(--content-max\)\) \/ 2\)/);
  assert.match(CSS_SRC, /\.tonight-focus-section\s*\{[^}]*max-width:\s*none;/s);
  assert.match(CSS_SRC, /\.occasion-strip\s*\{[^}]*max-width:\s*none;/s);
  assert.match(CSS_SRC, /@container workspace\s*\(min-width:\s*320px\)[\s\S]*?repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(CSS_SRC, /\.card-quick-actions\s*\{[^}]*display:\s*none;/s);
  assert.match(CSS_SRC, /\.watchlist\.is-compact\s+\.card-quick-actions\s*\{[^}]*display:\s*grid;/s);
  assert.match(CSS_SRC, /\.scroll-top-btn\s*\{/);
  assert.match(CSS_SRC, /\.header\.is-search-open/);
  assert.match(CSS_SRC, /\.mobile-bottom-dock\s*\{[^}]*max-width:\s*440px;/s);
  assert.match(CSS_SRC, /\.mini-active-bar\.is-scroll-hidden\s*\{/);
  assert.doesNotMatch(CSS_SRC, /@media\s*\((?:min|max)-width:\s*(?:759|760)px\)/);
  assert.match(CSS_SRC, /dialog\.detail-dialog\s+\.detail-modal\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;[^}]*transform:\s*none;/s);
  assert.match(CSS_SRC, /dialog\.detail-dialog\s*\{[^}]*calc\(100dvh - var\(--safe-top\)/s);
  assert.match(CSS_SRC, /\.modal\s*\{[^}]*calc\(100dvh - var\(--safe-top\)/s);
  assert.match(CSS_SRC, /\.detail-actions-row\s*>\s*button,[\s\S]*min-width:\s*max-content;[\s\S]*white-space:\s*nowrap;/);
  assert.match(CSS_SRC, /\.mag-detail-row\s*>\s*button,[\s\S]*min-width:\s*max-content;[\s\S]*white-space:\s*nowrap;/);
  assert.match(APP_SRC, /function resetOverlayScroll\(/);
  assert.match(APP_SRC, /function isListFiltered\(/);
  assert.match(CSS_SRC, /\.watchlist\s*\{\s*padding:\s*0 0 16px;/);
  assert.match(CSS_SRC, /#app\.has-mini-bar \.list-workspace/);
  assert.doesNotMatch(CSS_SRC, /#app\.has-mini-bar \.watchlist/);
  assert.match(APP_SRC, /is-scroll-hidden/);
  assert.match(APP_SRC, /updateViaCache:\s*'none'/);
  assert.match(APP_SRC, /controllerchange/);
  assert.match(APP_SRC, /function updateScrollTopBtn\(/);
});

test('R2b: Theme-Umschalter, Kompakt-Liste, 1-Tap-Quick-Add, Inline-Pin & Dock synchronisieren sauber', async () => {
  const ctx = loadR2bContext({ desktop: false });
  ctx.bindEvents();

  assert.equal(ctx.getActiveTheme(), 'dark');
  ctx.toggleTheme();
  assert.equal(ctx.getActiveTheme(), 'light');
  assert.equal(ctx.document.documentElement.dataset.theme, 'light');
  assert.equal(ctx._getEl('themeColorMeta').getAttribute('content'), '#f6f5f1');
  ctx.toggleTheme();
  assert.equal(ctx.getActiveTheme(), 'dark');
  assert.equal(ctx._getEl('themeColorMeta').getAttribute('content'), '#000000');

  ctx._getEl('btnListDensity').click();
  assert.equal(ctx._getEl('watchlist').classList.contains('is-compact'), true);
  assert.equal(ctx._getEl('densityToggleState').textContent, 'Liste');

  await ctx.quickAddSearchResult({
    id: 999,
    media_type: 'movie',
    title: 'Schnelltest',
    release_date: '2025-05-01',
    poster_path: '/p.jpg',
    vote_average: 8.2,
  });
  const saved = vm.runInContext(`items.find(i => i.tmdbId === 999)`, ctx);
  assert.ok(saved);
  assert.equal(saved.serviceId, 'netflix');

  ctx.refreshDetailPin(saved);
  assert.match(ctx._getEl('detailPinSlot').innerHTML, /detailInlinePinPanel/);

  ctx.switchMainView('live');
  assert.equal(ctx._getEl('dockTab_live').classList.contains('active'), true);
  assert.equal(ctx._getEl('dockTab_list').classList.contains('active'), false);

  // v27: Sekundaere Schienen bei aktivem Filter ausgeblendet, nach Reset wieder sichtbar
  ctx.switchMainView('list');
  vm.runInContext(`
    items = [
      { id: 'f1', tmdbId: 101, title: 'Batman', year: '2022', type: 'movie', serviceId: 'prime', shortlist: 0, watched: false, addedAt: 200, updatedAt: 200 },
      { id: 'f2', tmdbId: 102, title: 'Oppenheimer', year: '2023', type: 'movie', serviceId: 'apple', shortlist: null, watched: false, addedAt: 100, updatedAt: 100 },
    ];
    activeListOccasion = 'shortlist';
    renderWatchlist();
  `, ctx);
  assert.equal(ctx._getEl('shortlistSection').classList.contains('hidden'), true);
  assert.equal(ctx._getEl('weekStripSection').classList.contains('hidden'), true);
  assert.equal(ctx._getEl('tonightFocusSection').classList.contains('hidden'), true);
  vm.runInContext(`
    activeListOccasion = 'all';
    renderWatchlist();
  `, ctx);
  assert.equal(ctx._getEl('shortlistSection').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('weekStripSection').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('tonightFocusSection').classList.contains('hidden'), false);
});

test('R2c: Container Queries, Build-Share ohne Sync-Key-Leak, getShareParams & Live-Resize-Sync', () => {
  assert.match(CSS_SRC, /container:\s*workspace\s*\/\s*inline-size;/);
  assert.match(CSS_SRC, /container:\s*discover\s*\/\s*inline-size;/);
  assert.match(CSS_SRC, /container:\s*live\s*\/\s*inline-size;/);
  assert.match(CSS_SRC, /@container workspace\s*\(/);
  assert.match(CSS_SRC, /\.mobile-jump-pill\s*\{\s*display:\s*none\s*!important;\s*\}/);

  const mqListeners = [];
  let matchesDesktop = true;
  const ctx = loadR2bContext({ desktop: true });
  ctx.window.matchMedia = (q) => ({
    get matches() { return q === '(min-width: 960px)' ? matchesDesktop : false; },
    addEventListener(evt, fn) { if (q === '(min-width: 960px)' && evt === 'change') mqListeners.push(fn); },
  });
  ctx.window.location.href = 'https://escholly-ship-it.github.io/watchlist/?key=SECRET_SYNC_KEY_123456789012345678901234&share=movie:501&yt=dQw4w9WgXcQ&send=1';
  ctx.window.location.origin = 'https://escholly-ship-it.github.io';
  ctx.window.location.pathname = '/watchlist/';
  ctx.window.location.search = '?key=SECRET_SYNC_KEY_123456789012345678901234&share=movie:501&yt=dQw4w9WgXcQ&send=1';

  const payload = ctx.buildSharePayload({
    title: 'Give Me Some Sugar',
    year: '2025',
    type: 'movie',
    tmdbId: 501,
    serviceLabel: 'ARD Mediathek',
    trailerKey: 'dQw4w9WgXcQ',
  });
  assert.match(payload.trailerUrl, /^https:\/\/youtu\.be\/dQw4w9WgXcQ$/);
  assert.equal(payload.shareUrl, 'https://escholly-ship-it.github.io/watchlist/?share=movie%3A501');
  assert.doesNotMatch(payload.text, /SECRET_SYNC_KEY/);
  assert.doesNotMatch(payload.shareUrl, /key=/);
  assert.match(payload.text, /Give Me Some Sugar/);

  const parsedShare = ctx.getShareParams();
  assert.deepEqual(JSON.parse(JSON.stringify(parsedShare)), {
    mediaType: 'movie',
    tmdbId: 501,
    ytKey: 'dQw4w9WgXcQ',
    shareTitle: null,
    sendMode: true,
  });

  ctx.bindEvents();
  vm.runInContext(`
    SYNC_ENABLED = true;
    items = [{ id: 's1', tmdbId: 501, title: 'Give Me Some Sugar', year: '2025', type: 'movie', serviceId: 'ard', watched: false, addedAt: 100, updatedAt: 100 }];
    openDetail(items[0]);
  `, ctx);
  assert.equal(ctx._getEl('detailInspector').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('detailModal').open, false);

  matchesDesktop = false;
  mqListeners.forEach((fn) => fn({ matches: false }));
  assert.equal(ctx._getEl('detailInspector').classList.contains('hidden'), true);
  assert.equal(ctx._getEl('listWorkspace').classList.contains('has-inspector'), false);
  assert.equal(ctx._getEl('detailModal').open, true);

  matchesDesktop = true;
  mqListeners.forEach((fn) => fn({ matches: true }));
  assert.equal(ctx._getEl('detailModal').open, false);
  assert.equal(ctx._getEl('detailInspector').classList.contains('hidden'), false);
});
