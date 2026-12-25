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

test('index.html setzt viewport-fit=cover fuer iOS/Android Safe-Area', () => {
  assert.match(HTML_SRC, /<meta\s+name="viewport"\s+content="[^"]*viewport-fit=cover[^"]*"/);
});

test('style.css hebt 560/600px Deckel auf >=960px Desktop auf und sichert >=48px Touch-Quick-Actions', () => {
  assert.match(CSS_SRC, /@media\s*\(min-width:\s*960px\)[\s\S]*\.detail-modal/);
  assert.match(CSS_SRC, /@media\s*\(min-width:\s*960px\)[\s\S]*\.mag-card/);
  assert.match(CSS_SRC, /@media\s*\(min-width:\s*960px\)[\s\S]*\.magazine-modal/);
  assert.match(CSS_SRC, /@media\s*\(max-width:\s*639px\)[\s\S]*\.occasion-strip/);
  assert.match(CSS_SRC, /\.card-qbtn\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)/);
});

test('createCard rendert Shortlist-, Geschaut- und Trailer-Schnellaktionen und schaltet sie um', () => {
  const makeEl = (id = '', tagName = 'div') => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    let html = '';
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      dataset: {},
      style: {},
      children: [],
      disabled: false,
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
      querySelector(sel) {
        if (sel === '.card-qbtn-shortlist' && !html.includes('card-qbtn-shortlist')) return null;
        return makeEl('', 'button');
      },
      querySelectorAll() { return []; },
      appendChild(c) { el.children.push(c); return c; },
      append(...c) { el.children.push(...c); },
      replaceChildren(...c) { el.children = [...c]; html = ''; },
      remove() {},
      closest() { return null; },
      focus() {},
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
  const storage = new Map();
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { platform: 'MacIntel', maxTouchPoints: 0 },
    window: { location: { origin: 'https://example.test', pathname: '/', search: '', hash: '', href: 'https://example.test/' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: { activeElement: null, body: makeEl('body'), getElementById: getEl, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => makeEl('', t), createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }), addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;

  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);

  vm.runInContext(`
    items = [{ id: 'a1', tmdbId: 603, title: 'Matrix', year: '1999', type: 'movie', serviceId: 'netflix', watched: false, shortlist: null, addedAt: 100, updatedAt: 100 }];
  `, ctx);

  const openCard = vm.runInContext(`createCard(items[0])`, ctx);
  assert.equal(openCard.tagName, 'ARTICLE');
  assert.match(openCard.innerHTML, /card-open-trigger/);
  assert.match(openCard.innerHTML, /data-card-action="shortlist"/);
  assert.match(openCard.innerHTML, /data-card-action="watched"/);
  assert.match(openCard.innerHTML, /data-card-action="trailer"/);

  vm.runInContext(`toggleCardShortlist(items[0]);`, ctx);
  assert.equal(vm.runInContext(`items[0].shortlist`, ctx), 0);

  vm.runInContext(`toggleItemWatched(items[0]);`, ctx);
  assert.equal(vm.runInContext(`items[0].watched`, ctx), true);
  assert.equal(vm.runInContext(`items[0].shortlist`, ctx), null);

  const watchedCard = vm.runInContext(`createCard(items[0])`, ctx);
  assert.doesNotMatch(watchedCard.innerHTML, /data-card-action="shortlist"/);
  assert.match(watchedCard.innerHTML, /data-card-action="watched"/);
  assert.match(watchedCard.innerHTML, /data-card-action="trailer"/);
});
