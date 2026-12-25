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

function loadDrop423Context({ desktop = false } = {}) {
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
      style: {},
      children: [],
      disabled: false,
      open: false,
      focused: false,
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
      click() { el.dispatch('click'); },
      focus() { el.focused = true; },
      blur() { el.focused = false; },
      showModal() { el.open = true; },
      close() { el.open = false; },
      querySelector(sel) {
        if (sel === '.detail-modal') return getEl('detailModalInner');
        if (sel === '#detailProviders') return getEl('detailProviders');
        if (sel === '#detailHead') return getEl('detailHead');
        if (sel === '#detailPinNote') return getEl('detailPinNote');
        if (sel === '#detailPinSlot') return getEl('detailPinSlot');
        if (sel === '#detailUnpinSlot') return getEl('detailUnpinSlot');
        if (sel === '.detail-close') return null;
        return makeEl('', 'button');
      },
      querySelectorAll(sel) {
        if (sel.includes('.card') && sel.includes('.count-badge')) {
          return el.children.filter((c) => c.classList.contains('card') || c.classList.contains('count-badge') || c.classList.contains('watchlist-empty-filtered'));
        }
        return [];
      },
      append(...c) { el.children.push(...c); },
      appendChild(c) { c._parent = el; el.children.push(c); return c; },
      replaceChildren(...c) { el.children = [...c]; html = ''; },
      remove() {
        if (el._parent) {
          el._parent.children = el._parent.children.filter((c) => c !== el);
        }
      },
      closest() { return null; },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v); },
      get textContent() { return html; },
      set textContent(v) { html = String(v); },
    };
    return el;
  };

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const docListeners = new Map();
  const storage = new Map();
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap, AbortController,
    CSS: { escape: (s) => String(s) },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { platform: 'MacIntel', maxTouchPoints: desktop ? 0 : 5 },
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
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      dispatchDoc(type, evt = {}) {
        (docListeners.get(type) || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...evt }));
      },
    },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  ctx._getEl = getEl;
  getEl('detailInspector').classList.add('hidden');
  getEl('tonightFocusSection').classList.add('hidden');
  getEl('quickSearchClear').classList.add('hidden');

  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('Mobbin #423: HTML, CSS und SW enthalten W14-Inspektor, <dialog>, /-Suche, W16-Fokus-Karte, v22 und 48px-Touchziele', () => {
  assert.match(SW_SRC, /const CACHE_VERSION = 'v30';/);
  assert.match(HTML_SRC, /<dialog\s+class="detail-dialog"\s+id="detailModal"\s+closedby="any"/);
  assert.doesNotMatch(HTML_SRC, /<dialog[^>]*role="dialog"/);
  assert.match(HTML_SRC, /id="detailInspector"/);
  assert.match(HTML_SRC, /id="quickSearchInput"/);
  assert.match(HTML_SRC, /id="quickSearchClear"/);
  assert.match(HTML_SRC, /id="tonightFocusSection"/);

  assert.match(CSS_SRC, /\.header-search\s*\{[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /\.header-search-input\s*\{[^}]*font-size:\s*16px;/s);
  assert.match(CSS_SRC, /\.header-search-clear\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /\.tonight-open-btn,\s*\.tonight-next-btn\s*\{[^}]*min-width:\s*48px;\s*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /@media\s*\(min-width:\s*960px\)\s*\{[^]*\.list-workspace\.has-inspector\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*368px;/s);
  assert.match(CSS_SRC, /dialog\.detail-dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain;/s);
  assert.match(CSS_SRC, /dialog\.detail-dialog::backdrop\s*\{[^}]*overflow:\s*hidden;\s*overscroll-behavior:\s*contain;/s);
  assert.match(CSS_SRC, /body\s*\{[^}]*overflow-x:\s*clip;/s);
});

test('Mobbin #423: Desktop (>=960px) nutzt nicht-blockierenden Detail-Inspektor, Mobile (<960px) natives <dialog>', async () => {
  const desktopCtx = loadDrop423Context({ desktop: true });
  vm.runInContext(`
    items = [{ id: 'w1', tmdbId: 10, title: 'Dune', year: '2024', type: 'movie', serviceId: 'sky', watched: false, addedAt: 100, updatedAt: 100 }];
    openDetail(items[0]);
  `, desktopCtx);
  assert.equal(desktopCtx._getEl('detailInspector').classList.contains('hidden'), false);
  assert.equal(desktopCtx._getEl('listWorkspace').classList.contains('has-inspector'), true);
  assert.equal(desktopCtx._getEl('detailModal').open, false);

  const mobileCtx = loadDrop423Context({ desktop: false });
  vm.runInContext(`
    items = [{ id: 'w1', tmdbId: 10, title: 'Dune', year: '2024', type: 'movie', serviceId: 'sky', watched: false, addedAt: 100, updatedAt: 100 }];
    openDetail(items[0]);
  `, mobileCtx);
  assert.equal(mobileCtx._getEl('detailModal').open, true);
  assert.equal(mobileCtx._getEl('detailInspector').classList.contains('hidden'), true);
});

test('Mobbin #423: Header-Schnellsuche (/), Clear-Button und W16 Heute-Abend-Zyklus funktionieren', () => {
  const ctx = loadDrop423Context({ desktop: true });
  ctx.bindEvents();
  vm.runInContext(`
    const now = Date.now();
    items = [
      { id: 'w1', tmdbId: 10, title: 'Dune: Part Two', year: '2024', type: 'movie', runtime: 166, serviceId: 'sky', rating: 8.5, shortlist: 0, watched: false, addedAt: now, updatedAt: now },
      { id: 'w2', tmdbId: 20, title: 'The Bear', year: '2022', type: 'tv', runtime: 34, serviceId: 'disney', rating: 8.7, shortlist: null, watched: false, addedAt: now - 1000, updatedAt: now },
    ];
    renderWatchlist();
  `, ctx);

  // W16 focus card shows curated #1 pick and cycles to #2
  const focusCard = ctx._getEl('tonightFocusCard');
  assert.equal(ctx._getEl('tonightFocusSection').classList.contains('hidden'), false);
  assert.match(focusCard.innerHTML, /Dune: Part Two/);
  assert.match(focusCard.innerHTML, /166 Min\./);
  assert.match(focusCard.innerHTML, /Sky/);

  ctx._getEl('tonightNextBtn').click();
  assert.match(focusCard.innerHTML, /The Bear/);
  assert.match(focusCard.innerHTML, /34 Min\./);

  // '/' shortcut focuses quick search input
  let prevented = false;
  ctx.document.dispatchDoc('keydown', {
    key: '/',
    target: { tagName: 'BODY' },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(ctx._getEl('quickSearchInput').focused, true);

  // Typing filters by provider name ("Disney+")
  const input = ctx._getEl('quickSearchInput');
  input.value = 'Disney';
  input.dispatch('input');
  assert.equal(ctx._getEl('quickSearchClear').classList.contains('hidden'), false);
  const watchlist = ctx._getEl('watchlist');
  assert.equal(watchlist.children.filter((c) => c.tagName === 'ARTICLE').length, 1);

  // Clear restores full list
  ctx._getEl('quickSearchClear').click();
  assert.equal(input.value, '');
  assert.equal(watchlist.children.filter((c) => c.tagName === 'ARTICLE').length, 2);
});
