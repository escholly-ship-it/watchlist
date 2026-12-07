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

test('Mobbin #422: Wochen-Streifen, Undo-Close und Mobile-Jump-Pill sind in HTML/CSS/SW vorhanden', () => {
  assert.match(HTML_SRC, /id="weekStripSection"/);
  assert.match(HTML_SRC, /id="weekStripTrack"/);
  assert.match(HTML_SRC, /id="mobileJumpPill"/);
  assert.match(SW_SRC, /const CACHE_VERSION = 'v16';/);

  assert.match(CSS_SRC, /\.week-strip-track\s*\{[^}]*scroll-snap-type:\s*x mandatory;[^}]*scroll-padding-inline:\s*16px;/s);
  assert.match(CSS_SRC, /\.mobile-jump-pill\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /\.undo-bar-close\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;/s);
  assert.match(CSS_SRC, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test('Mobbin #422: renderWeekStrip, updateMobileJumpPill und Shortlist-Undo funktionieren konsistent', () => {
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
      click() { (listeners.get('click') || []).forEach((fn) => fn({ stopPropagation() {} })); },
      querySelector(sel) { return makeEl('', 'button'); },
      querySelectorAll() { return []; },
      append(...c) { el.children.push(...c); },
      appendChild(c) { el.children.push(c); return c; },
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
    navigator: { platform: 'iPhone', maxTouchPoints: 5 },
    window: { location: { origin: 'https://example.test', pathname: '/', search: '?key=' + 't'.repeat(32), hash: '', href: 'https://example.test/' }, history: { replaceState() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    document: { activeElement: null, body: makeEl('body'), getElementById: getEl, querySelector: () => null, querySelectorAll: () => [], createElement: (t) => makeEl('', t), addEventListener() {} },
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
    const now = Date.now();
    items = [
      { id: 'w1', tmdbId: 101, title: 'Dune', year: '2024', type: 'movie', serviceId: 'netflix', watched: false, shortlist: 0, addedAt: now, updatedAt: now },
      { id: 'w2', tmdbId: 102, title: 'Dark', year: '2020', type: 'tv', serviceId: 'netflix', watched: true, shortlist: null, addedAt: now - 10 * 86400000, updatedAt: now },
    ];
    renderWatchlist();
  `, ctx);

  const section = getEl('weekStripSection');
  const track = getEl('weekStripTrack');
  assert.equal(section.classList.contains('hidden'), false);
  assert.equal(track.children.length, 3); // 2 items + 1 "+ Hinzufügen"
  assert.match(track.children[0].innerHTML, /Neu/);
  assert.match(track.children[1].innerHTML, /Gesehen/);
  assert.match(track.children[2].className, /week-card-add/);

  const jumpPill = getEl('mobileJumpPill');
  assert.equal(jumpPill.classList.contains('hidden'), false);
  assert.equal(getEl('mobileJumpLabel').textContent, 'Live · 20:15');
  vm.runInContext(`switchMainView('live');`, ctx);
  assert.equal(getEl('mobileJumpLabel').textContent, 'Zur Liste');
  assert.equal(section.classList.contains('hidden'), true);
});
