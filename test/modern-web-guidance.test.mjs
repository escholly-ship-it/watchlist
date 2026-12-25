import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const MERGE_SRC = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function loadAppContext() {
  const elementsById = new Map();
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
      style: {},
      children: [],
      replaceChildrenCalls: 0,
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
      dispatch(type, evt) {
        for (const fn of listeners.get(type) || []) fn(evt);
      },
      focus() {},
      select() {},
      remove() {},
      closest() { return null; },
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      appendChild(child) {
        if (child && child.id) elementsById.set(child.id, child);
        el.children.push(child);
        return child;
      },
      append(...nodes) {
        el.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        el.replaceChildrenCalls += 1;
        el.children = [...nodes];
        html = '';
        for (const child of nodes) {
          if (child && child.id) elementsById.set(child.id, child);
        }
      },
      get textContent() { return html; },
      set textContent(v) {
        html = String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v ?? ''); },
    };
    return el;
  };

  const getEl = (id) => {
    if (!elementsById.has(id)) elementsById.set(id, makeEl(id));
    return elementsById.get(id);
  };

  const nav = {
    onLine: true,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0',
    platform: 'MacIntel',
    maxTouchPoints: 0,
    serviceWorker: { register: () => Promise.resolve({ update: () => Promise.resolve() }) },
  };
  const storage = new Map();
  const ctx = vm.createContext({
    console,
    URL,
    URLSearchParams,
    AbortController,
    Event: class Event { constructor(type) { this.type = type; } },
    setTimeout,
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
    crypto: { getRandomValues: (a) => a },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: nav,
    window: {
      navigator: nav,
      location: { search: '', hash: '', origin: 'https://example.test', pathname: '/' },
      history: { replaceState() {} },
      addEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: {
      body: makeEl('body'),
      activeElement: null,
      visibilityState: 'visible',
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: (t) => makeEl('', t),
      execCommand: () => true,
    },
    IntersectionObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }),
  });
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx._getEl = getEl;
  ctx._makeEl = makeEl;
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('Statischer Modern-Web-Guidance-Vertrag: replaceChildren(), IME-Schutz, sibling-index() mit Fallback und sw.js v22', () => {
  assert.doesNotMatch(APP_SRC, /\.innerHTML\s*=\s*['"]['"]/);
  const replaceMatches = APP_SRC.match(/\.replaceChildren\(\)/g) || [];
  assert.equal(replaceMatches.length, 9, `Erwartet 9 .replaceChildren()-Stellen in app.js, gefunden: ${replaceMatches.length}`);

  assert.match(
    APP_SRC,
    /\$syncKeyInput\.addEventListener\('keydown',\s*\(e\)\s*=>\s*\{[\s\S]*?e\.key === 'Enter' && !e\.isComposing && e\.keyCode !== 229/,
  );

  const cssClean = CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, '');
  const supportsModern = cssClean.match(
    /@supports\s*\(animation-delay:\s*calc\(sibling-index\(\)\s*\*\s*0\.02s\)\)\s*\{\s*\.card\s*\{[^}]*sibling-index\(\)[^}]*\}\s*\}/,
  );
  assert.ok(supportsModern, 'style.css fehlt @supports-Block mit sibling-index() fuer .card');

  const supportsFallback = cssClean.match(
    /@supports\s+not\s*\(animation-delay:\s*calc\(sibling-index\(\)\s*\*\s*0\.02s\)\)\s*\{([\s\S]*?)\n\}/,
  );
  assert.ok(supportsFallback, 'style.css fehlt @supports-not-Fallback fuer .card:nth-child(2..9)');
  for (let n = 2; n <= 9; n++) {
    assert.match(supportsFallback[1], new RegExp(`\\.card:nth-child\\(${n}\\)`));
  }

  const withoutSupportsNot = cssClean.replace(supportsFallback[0], '');
  assert.doesNotMatch(withoutSupportsNot, /\.card:nth-child\(/, 'Keine ungeschuetzten .card:nth-child-Regeln ausserhalb @supports not');

  assert.match(SW_SRC, /const CACHE_VERSION = 'v28';/);
  assert.match(SW_SRC, /trimCache/);
});

test('IME-Schutz im Sync-Key-Input ignoriert Enter waehrend Komposition (isComposing / keyCode 229)', () => {
  const ctx = loadAppContext();
  ctx.bindEvents();
  vm.runInContext('globalThis._appliedKeys = []; applySyncKey = async (v) => { globalThis._appliedKeys.push(v); };', ctx);

  const input = ctx._getEl('syncKeyInput');
  input.value = 'k'.repeat(32);

  let preventedComposing = false;
  input.dispatch('keydown', {
    key: 'Enter',
    isComposing: true,
    keyCode: 13,
    preventDefault() { preventedComposing = true; },
  });
  assert.equal(preventedComposing, false);
  assert.equal(ctx._appliedKeys.length, 0);

  let prevented229 = false;
  input.dispatch('keydown', {
    key: 'Enter',
    isComposing: false,
    keyCode: 229,
    preventDefault() { prevented229 = true; },
  });
  assert.equal(prevented229, false);
  assert.equal(ctx._appliedKeys.length, 0);

  let preventedReal = false;
  input.dispatch('keydown', {
    key: 'Enter',
    isComposing: false,
    keyCode: 13,
    preventDefault() { preventedReal = true; },
  });
  assert.equal(preventedReal, true);
  assert.deepEqual(Array.from(ctx._appliedKeys), ['k'.repeat(32)]);
});

test('Alle 6 DOM-Leerungsstellen nutzen parserfreies .replaceChildren()', async () => {
  const ctx = loadAppContext();
  ctx.bindEvents();

  vm.runInContext(`
    items = [{ id: 's1', tmdbId: 603, title: 'Matrix', year: '1999', type: 'movie', serviceId: 'netflix', watched: false, shortlist: 0, addedAt: 100, updatedAt: 100 }];
  `, ctx);

  const shortlistTrack = ctx._getEl('shortlistTrack');
  shortlistTrack.innerHTML = '<div>alt</div>';
  ctx.renderShortlist();
  assert.equal(shortlistTrack.replaceChildrenCalls, 1);
  assert.equal(shortlistTrack.innerHTML, '');
  assert.equal(shortlistTrack.children.length, 1);

  const searchResults = ctx._getEl('searchResults');
  searchResults.innerHTML = '<div>treffer</div>';
  ctx.resetAddModal();
  assert.equal(searchResults.replaceChildrenCalls, 1);
  assert.equal(searchResults.innerHTML, '');

  searchResults.innerHTML = '<div>treffer</div>';
  ctx._getEl('searchInput').dispatch('input', { target: { value: 'a' } });
  assert.equal(searchResults.replaceChildrenCalls, 2);
  assert.equal(searchResults.innerHTML, '');

  searchResults.innerHTML = '<div>treffer</div>';
  ctx._getEl('searchClear').dispatch('click', {});
  assert.equal(searchResults.replaceChildrenCalls, 3);
  assert.equal(searchResults.innerHTML, '');

  const trailerStage = ctx._getEl('trailerStage');
  const trailerFooter = ctx._getEl('trailerFooter');
  trailerFooter.innerHTML = '<button>alt</button>';
  await ctx.openTrailerModal({
    title: 'Andor',
    year: '2025',
    type: 'tv',
    tmdbId: 101,
    trailerKey: 'cKOegEuCcfw',
    magItem: null,
  });
  assert.equal(trailerFooter.replaceChildrenCalls, 1);
  assert.match(trailerStage.innerHTML, /youtube-nocookie\.com\/embed\/cKOegEuCcfw/);

  ctx.closeTrailerModal();
  assert.equal(trailerStage.replaceChildrenCalls, 1);
  assert.equal(trailerStage.innerHTML, '');
  assert.equal(trailerStage.children.length, 0);
});
