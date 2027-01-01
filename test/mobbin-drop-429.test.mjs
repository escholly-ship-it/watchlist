import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const SW = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function createHarness() {
  const storage = new Map();
  const els = new Map();

  function makeEl(tag = 'div', id = '') {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    let html = '';
    let txt = '';
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: '',
      className: '',
      disabled: false,
      open: false,
      dataset: {},
      children,
      style: { setProperty() {} },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f === undefined ? (classes.has(k) ? (classes.delete(k), false) : (classes.add(k), true)) : (f ? classes.add(k) : classes.delete(k), !!f)),
        contains: (k) => classes.has(k),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn({ preventDefault() {}, stopPropagation() {} });
      },
      get textContent() { return txt; },
      set textContent(v) { txt = String(v); html = txt; },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v); },
      replaceChildren(...nodes) { children.length = 0; children.push(...nodes); html = ''; },
      append(...nodes) { children.push(...nodes); },
      appendChild(node) { children.push(node); return node; },
      insertBefore(node) { children.unshift(node); return node; },
      insertAdjacentHTML() {},
      removeChild() {},
      remove() {},
      contains: () => false,
      querySelector(sel) {
        if (sel === '.detail-close') return null;
        if (sel === '.detail-bookmark-anchor') return el._bookmark || null;
        if (sel === '.btn-shortlist') return el._shortlist || null;
        if (sel === '.detail-bookmark-icon') return el._bmIcon || (el._bmIcon = makeEl('span'));
        if (sel === '.detail-bookmark-label') return el._bmLabel || (el._bmLabel = makeEl('span'));
        if (sel === '#detailProviders') return el._providers || (el._providers = makeEl('div', 'detailProviders'));
        if (sel === '#detailHead') return el._head || (el._head = makeEl('div', 'detailHead'));
        return makeEl('div');
      },
      querySelectorAll: () => [],
      focus() {},
      close() { el.open = false; },
      showModal() { el.open = true; },
    };
    return el;
  }

  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl('div', id));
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
      innerWidth: 390,
      location: { origin: 'https://example.test', pathname: '/', search: '', hash: '', href: 'https://example.test/' },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
    },
    document: {
      documentElement: { dataset: {} },
      body: makeEl('body', 'body'),
      activeElement: null,
      getElementById: getEl,
      querySelector: () => makeEl('div'),
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ flat: [], rent: [], buy: [] }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return { ctx, getEl };
}

test('Mobbin #429 (W28): Zähler-Badge und 1-Klick „Alle zurücksetzen“ leeren alle aktiven Filter', () => {
  const { ctx, getEl } = createHarness();
  vm.runInContext(`
    activeMainView = 'list';
    quickSearchQuery = 'Dune';
    activeFilter = 'movie';
    activeService = 'netflix';
    activeGenre = 'scifi';
    activeRuntime = 'short';
    activeMood = 'tense';
    activeListOccasion = 'top';
    activeSort = 'rating';
    renderActiveFilterChips();
  `, ctx);

  const host = getEl('activeFilterChips');
  assert.equal(host.classList.contains('hidden'), false);
  const badge = host.children.find((el) => el.className === 'active-filter-count');
  assert.ok(badge, 'Filter-Zähler-Badge fehlt');
  assert.equal(badge.textContent, '8 Filter aktiv');
  assert.equal(badge.getAttribute('data-active-filter-count'), '8');

  const resetBtn = host.children.find((el) => el.className === 'active-filter-reset');
  assert.ok(resetBtn, '„Alle zurücksetzen“-Button fehlt');
  assert.equal(resetBtn.textContent, 'Alle zurücksetzen');
  assert.equal(resetBtn.getAttribute('data-reset-all-filters'), '1');

  resetBtn.click();
  assert.equal(vm.runInContext('quickSearchQuery', ctx), '');
  assert.equal(vm.runInContext('activeFilter', ctx), 'all');
  assert.equal(vm.runInContext('activeService', ctx), null);
  assert.equal(vm.runInContext('activeGenre', ctx), 'all');
  assert.equal(vm.runInContext('activeRuntime', ctx), 'all');
  assert.equal(vm.runInContext('activeMood', ctx), 'all');
  assert.equal(vm.runInContext('activeListOccasion', ctx), 'all');
  assert.equal(vm.runInContext('activeSort', ctx), 'added');
  assert.equal(host.classList.contains('hidden'), true);
});

test('Mobbin #429 (W29): Ruhiger Merk-Randanker im Detail-Kopf synchronisiert sich mit Shortlist', () => {
  const { ctx } = createHarness();
  const htmlUnwatched = vm.runInContext(`
    items = [{ id: 'i1', tmdbId: 10, type: 'movie', title: 'Testfilm', watched: false, shortlist: null }];
    detailBookmarkAnchorHtml(items[0]);
  `, ctx);
  assert.match(htmlUnwatched, /class="detail-bookmark-anchor"/);
  assert.match(htmlUnwatched, /aria-pressed="false"/);
  assert.match(htmlUnwatched, /Merken/);

  const htmlSaved = vm.runInContext(`
    items[0].shortlist = 0;
    detailBookmarkAnchorHtml(items[0]);
  `, ctx);
  assert.match(htmlSaved, /class="detail-bookmark-anchor is-saved"/);
  assert.match(htmlSaved, /aria-pressed="true"/);
  assert.match(htmlSaved, /Gemerkt/);

  // syncDetailBookmarkUi haelt Anker und .btn-shortlist synchron
  const synced = vm.runInContext(`
    const c = document.createElement('div');
    c._bookmark = document.createElement('button');
    c._shortlist = document.createElement('button');
    items[0].shortlist = 0;
    syncDetailBookmarkUi(c, items[0]);
    ({ bmPressed: c._bookmark.getAttribute('aria-pressed'), bmSaved: c._bookmark.classList.contains('is-saved'), slPressed: c._shortlist.getAttribute('aria-pressed'), slText: c._shortlist.textContent });
  `, ctx);
  assert.equal(synced.bmPressed, 'true');
  assert.equal(synced.bmSaved, true);
  assert.equal(synced.slPressed, 'true');
  assert.equal(synced.slText, '★ Shortlist');

  // openDetail platziert den Anker in .detail-top-bar (getrennt von #detailHead, damit refreshDetailPin ihn nie loescht)
  assert.match(APP, /<div class="detail-top-bar">\s*<div class="detail-head" id="detailHead">[\s\S]*?!item\.watched \? detailBookmarkAnchorHtml\(item\) : ''/);
});

test('Mobbin #429: CSS, Daylight-Kontrast, Touch-Ziele (>=48px) und SW v39 Paritaet', () => {
  assert.match(SW, /const CACHE_VERSION = 'v39';/);
  assert.match(HTML, /style\.css\?v=39/);
  assert.match(HTML, /sync-merge\.js\?v=39/);
  assert.match(HTML, /app\.js\?v=39/);

  assert.match(CSS, /\.active-filter-reset\s*\{[\s\S]*?min-height:\s*48px;/);
  assert.match(CSS, /\.detail-bookmark-anchor\s*\{[\s\S]*?min-width:\s*48px;[\s\S]*?min-height:\s*48px;/);
  assert.match(CSS, /html\[data-theme="light"\]\s+\.active-filter-reset/);
  assert.match(CSS, /html\[data-theme="light"\]\s+\.detail-bookmark-anchor\.is-saved/);
  assert.match(CSS, /#detailModal\s+\.detail-top-bar\s*\{\s*padding-right:\s*56px;/);
});
