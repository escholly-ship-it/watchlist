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

function loadDrop424Context({ desktop = false } = {}) {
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
        if (sel === '.sort-divider') return getEl('sortDivider');
        if (sel === '.service-divider') return getEl('serviceDivider');
        if (sel === '.detail-close') return null;
        if (sel.startsWith('[data-facet-count=')) {
          const k = sel.match(/="([^"]+)"/)?.[1] || '';
          return getEl(`facetDot_${k}`);
        }
        return makeEl('', 'button');
      },
      querySelectorAll(sel) {
        if (sel === '[data-facet]') {
          return ['anbieter', 'genre', 'laufzeit', 'stimmung'].map((k) => {
            const b = getEl(`facetTab_${k}`);
            b.dataset.facet = k;
            return b;
          });
        }
        if (sel === '[data-facet-panel]') {
          return ['anbieter', 'genre', 'laufzeit', 'stimmung'].map((k) => {
            const p = getEl(`facetPanel_${k}`);
            p.dataset.facetPanel = k;
            return p;
          });
        }
        if (sel === '[data-genre]') {
          return ['all', 'scifi', 'drama'].map((k) => {
            const b = getEl(`genreChip_${k}`);
            b.setAttribute('data-genre', k);
            return b;
          });
        }
        if (sel === '[data-runtime]') {
          return ['all', 'short', 'medium', 'long', 'episode'].map((k) => {
            const b = getEl(`runtimeChip_${k}`);
            b.setAttribute('data-runtime', k);
            return b;
          });
        }
        if (sel === '[data-mood]') {
          return ['all', 'top', 'mediathek', 'tense', 'light', 'epic'].map((k) => {
            const b = getEl(`moodChip_${k}`);
            b.setAttribute('data-mood', k);
            return b;
          });
        }
        if (sel.includes('.card') && sel.includes('.count-badge')) {
          return el.children.filter((c) => c.classList.contains('card') || c.classList.contains('count-badge') || c.classList.contains('watchlist-empty-filtered'));
        }
        return [];
      },
      insertBefore(node) { el.children.push(node); return node; },
      append(...c) { c.forEach((x) => { if (x) x._parent = el; }); el.children.push(...c); },
      appendChild(c) { if (c) c._parent = el; el.children.push(c); return c; },
      replaceChildren(...c) { c.forEach((x) => { if (x) x._parent = el; }); el.children = [...c]; html = ''; },
      remove() {
        if (el._parent) {
          el._parent.children = el._parent.children.filter((c) => c !== el);
        }
      },
      closest() { return null; },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v ?? ''); },
      get textContent() { return html; },
      set textContent(v) {
        html = String(v ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      },
    };
    return el;
  };

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const storage = new Map();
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
      activeElement: null,
      body: makeEl('body'),
      getElementById: getEl,
      querySelector: (sel) => (sel === '.search-wrapper' ? makeEl('', 'div') : null),
      querySelectorAll: () => [],
      createElement: (t) => makeEl('', t),
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  ctx._getEl = getEl;

  getEl('miniActiveBar').classList.add('hidden');
  getEl('detailInspector').classList.add('hidden');
  getEl('filterResetBtn').classList.add('hidden');

  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('Mobbin #424: HTML und CSS enthalten M13 2-Pane-<dialog>, M14 Mini-Bar und M11 Kontext-Rahmen ohne rohe env()-Streufunde', () => {
  assert.match(SW_SRC, /const CACHE_VERSION = 'v28';/);
  assert.match(HTML_SRC, /<dialog\s+class="filter-dialog"\s+id="filterModal"\s+closedby="any"/);
  assert.doesNotMatch(HTML_SRC, /<dialog[^>]*id="filterModal"[^>]*role="dialog"/);
  assert.match(HTML_SRC, /id="filterFacetRail"/);
  assert.match(HTML_SRC, /data-facet="anbieter"/);
  assert.match(HTML_SRC, /data-facet="genre"/);
  assert.match(HTML_SRC, /data-facet="laufzeit"/);
  assert.match(HTML_SRC, /data-facet="stimmung"/);
  assert.match(HTML_SRC, /id="filterApplyBtn"/);
  assert.match(HTML_SRC, /id="miniActiveBar"/);
  assert.match(HTML_SRC, /id="miniActiveTrailerBtn"/);

  assert.match(CSS_SRC, /dialog\.filter-dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain;/s);
  assert.match(CSS_SRC, /dialog\.filter-dialog::backdrop\s*\{[^}]*overflow:\s*hidden;\s*overscroll-behavior:\s*contain;/s);
  assert.match(CSS_SRC, /\.filter-2pane\s*\{[^}]*grid-template-columns:\s*118px\s+minmax\(0,\s*1fr\);/s);
  assert.match(CSS_SRC, /\.filter-apply-btn\s*\{[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /\.mini-active-bar\s*\{[^}]*bottom:\s*calc\(var\(--safe-bottom\)\s*\+\s*12px\);/s);
  assert.match(CSS_SRC, /\.mini-active-trailer\s*\{[^}]*min-width:\s*48px;\s*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /\.mag-context-frame\s*\{/);
});

test('Mobbin #424 M13: 2-Pane Facetten-Filter (<dialog>, Anbieter/Genre/Laufzeit/Stimmung, N Titel anzeigen, Reset)', () => {
  const ctx = loadDrop424Context({ desktop: false });
  ctx.bindEvents();
  vm.runInContext(`
    const now = Date.now();
    items = [
      { id: 'f1', tmdbId: 1, title: 'Dune', year: '2024', type: 'movie', runtime: 166, genres: ['Sci-Fi', 'Abenteuer'], rating: 8.5, serviceId: 'sky', watched: false, addedAt: now, updatedAt: now },
      { id: 'f2', tmdbId: 2, title: 'Kurzfilm Test', year: '2025', type: 'movie', runtime: 75, genres: ['Komödie'], rating: 7.1, serviceId: 'ard', watched: false, addedAt: now - 100, updatedAt: now },
      { id: 'f3', tmdbId: 3, title: 'The Bear', year: '2023', type: 'tv', runtime: 32, genres: ['Drama'], rating: 8.6, serviceId: 'disney', watched: false, addedAt: now - 200, updatedAt: now },
    ];
    renderWatchlist();
  `, ctx);

  assert.equal(ctx._getEl('filterApplyBtn').textContent, '3 Titel anzeigen');
  ctx.openFilterSheet();
  assert.equal(ctx._getEl('filterModal').open, true);

  ctx.setActiveFilterFacet('genre');
  assert.equal(ctx._getEl('facetTab_genre').getAttribute('aria-selected'), 'true');
  assert.equal(ctx._getEl('facetPanel_genre').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('facetPanel_anbieter').classList.contains('hidden'), true);

  vm.runInContext(`activeGenre = 'scifi'; renderWatchlist();`, ctx);
  assert.equal(ctx._getEl('filterApplyBtn').textContent, '1 Titel anzeigen');
  assert.equal(ctx._getEl('filterResetBtn').classList.contains('hidden'), false);
  assert.equal(ctx._getEl('facetDot_genre').classList.contains('hidden'), false);
  assert.match(ctx._getEl('pillFilterValue').textContent, /Sci-Fi/);

  vm.runInContext(`activeGenre = 'all'; activeRuntime = 'short'; renderWatchlist();`, ctx);
  assert.equal(ctx._getEl('filterApplyBtn').textContent, '2 Titel anzeigen');
  assert.equal(ctx._getEl('watchlist').children.filter((c) => c.tagName === 'ARTICLE').length, 2);

  vm.runInContext(`activeRuntime = 'episode'; renderWatchlist();`, ctx);
  assert.equal(ctx._getEl('filterApplyBtn').textContent, '1 Titel anzeigen');
  assert.equal(ctx._getEl('watchlist').children.filter((c) => c.tagName === 'ARTICLE').length, 1);

  vm.runInContext(`activeRuntime = 'all'; activeMood = 'mediathek'; renderWatchlist();`, ctx);
  assert.equal(ctx._getEl('filterApplyBtn').textContent, '1 Titel anzeigen');

  ctx.resetAllFilters();
  assert.equal(ctx._getEl('filterApplyBtn').textContent, '3 Titel anzeigen');
  assert.equal(ctx._getEl('filterResetBtn').classList.contains('hidden'), true);

  ctx.closeFilterSheet();
  assert.equal(ctx._getEl('filterModal').open, false);
});

test('Mobbin #424 M14 & M11: Floating Mini Active-Item Bar bei aktivem/angepinntem Titel + Favoriten-Kontextzeile im Magazin', async () => {
  const ctx = loadDrop424Context({ desktop: false });
  ctx.bindEvents();
  vm.runInContext(`
    const now = Date.now();
    items = [
      { id: 'm1', tmdbId: 501, title: 'Severance', year: '2025', type: 'tv', serviceId: 'apple', pinnedServiceId: 'apple', watched: false, addedAt: now, updatedAt: now },
    ];
    renderWatchlist();
  `, ctx);

  // Angehefteter Titel aktiviert Mini-Bar
  const miniBar = ctx._getEl('miniActiveBar');
  assert.equal(miniBar.classList.contains('hidden'), false);
  assert.equal(ctx._getEl('app').classList.contains('has-mini-bar'), true);
  assert.equal(ctx._getEl('miniActiveTitle').textContent, 'Severance');
  assert.match(ctx._getEl('miniActiveEyebrow').textContent, /Angeheftet/);

  // Schliessen blendet aus; Trailer-Start holt sie als Trailer-Modus zurueck
  ctx._getEl('miniActiveCloseBtn').click();
  assert.equal(miniBar.classList.contains('hidden'), true);
  assert.equal(ctx._getEl('app').classList.contains('has-mini-bar'), false);

  await ctx.openTrailerModal({
    title: 'Andor',
    year: '2025',
    type: 'tv',
    tmdbId: 101,
    trailerKey: 'cKOegEuCcfw',
    magItem: null,
  });
  assert.equal(miniBar.classList.contains('hidden'), false);
  assert.equal(ctx._getEl('miniActiveTitle').textContent, 'Andor');
  assert.match(ctx._getEl('miniActiveEyebrow').textContent, /Trailer/);

  // M11: Kontext-gerahmte Empfehlungszeile im Magazin ("Passend zu deinen Favoriten")
  vm.runInContext(`
    magazine = {
      engine: 3,
      taste_summary: { watchlist_count: 12, top_genres: ['Sci-Fi', 'Thriller'], seed_titles: ['Severance', 'Dune'] },
      sections: [{
        id: 'entdeckt',
        items: [{ key: 'tv_202', tmdb_id: 202, type: 'tv', title: 'Silo', year: '2024', providers_app: ['apple'], reason: 'Dystopischer Serienhit' }]
      }]
    };
    switchMainView('discover');
  `, ctx);
  const discoverHtml = ctx._getEl('discoverView').innerHTML;
  assert.match(discoverHtml, /mag-context-frame/);
  assert.match(discoverHtml, /Passend zu deinen Favoriten/);
  assert.match(discoverHtml, /Severance &amp; Dune/);
});
