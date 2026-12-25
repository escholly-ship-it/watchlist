// Mobbin M20 — XSS-sichere DOM-<mark>-Suchtreffer-Hervorhebung (ES2018, Dark & Daylight Kontrast)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const MERGE_SRC = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function createDomEnv() {
  const makeTextNode = (txt) => ({ nodeType: 3, textContent: String(txt) });
  const makeEl = (id = '', tagName = 'div') => {
    const classes = new Set();
    const attrs = new Map();
    let html = '';
    const el = {
      id,
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      dataset: {},
      style: { setProperty() {} },
      children: [],
      disabled: false,
      innerHTMLSetCount: 0,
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
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((k) => classes.add(k));
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener() {},
      removeEventListener() {},
      appendChild(c) { el.children.push(c); return c; },
      append(...c) { el.children.push(...c); },
      replaceChildren(...c) { el.children = [...c]; html = ''; },
      remove() {},
      closest() { return null; },
      focus() {},
      querySelector(sel) {
        if (sel === '.card-title') {
          if (!el._cardTitle) el._cardTitle = makeEl('', 'div');
          return el._cardTitle;
        }
        return makeEl('', 'button');
      },
      querySelectorAll() { return []; },
      get innerHTML() { return html; },
      set innerHTML(v) { el.innerHTMLSetCount += 1; html = String(v); },
      get textContent() {
        if (el.children.length > 0) return el.children.map((c) => c.textContent).join('');
        return html;
      },
      set textContent(v) {
        el.children = [];
        html = String(v);
      },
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
    window: {
      location: { origin: 'https://example.test', pathname: '/', search: '', hash: '', href: 'https://example.test/' },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
    },
    document: {
      activeElement: null,
      body: makeEl('body'),
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (t) => makeEl('', t),
      createTextNode: makeTextNode,
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;

  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return { ctx, makeEl };
}

function relLum(hex) {
  const c = hex.replace('#', '');
  const vals = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2];
}

function contrastRatio(a, b) {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('M20: applySearchHighlight nutzt nur createElement/createTextNode (kein innerHTML) und hebt Treffer mehrfach hervor', () => {
  const { ctx, makeEl } = createDomEnv();
  const el = makeEl('', 'div');
  ctx.target = el;
  vm.runInContext(`applySearchHighlight(target, 'Die Nacht der dieben', 'die')`, ctx);
  assert.equal(el.innerHTMLSetCount, 0);
  const marks = el.children.filter((c) => c.tagName === 'MARK');
  assert.equal(marks.length, 2);
  assert.equal(marks[0].className, 'search-mark');
  assert.equal(marks[0].textContent, 'Die');
  assert.equal(marks[1].textContent, 'die');
  assert.equal(el.textContent, 'Die Nacht der dieben');
});

test('M20: XSS-Sonderzeichen im Titel und Suchbegriff werden strikt als Textknoten gerendert', () => {
  const { ctx, makeEl } = createDomEnv();
  const el = makeEl('', 'div');
  ctx.target = el;
  vm.runInContext(`applySearchHighlight(target, '<img src=x onerror=alert(1)>', '<img')`, ctx);
  assert.equal(el.innerHTMLSetCount, 0);
  assert.equal(el.children.length, 2);
  assert.equal(el.children[0].tagName, 'MARK');
  assert.equal(el.children[0].textContent, '<img');
  assert.equal(el.children[1].nodeType, 3);
  assert.equal(el.children[1].textContent, ' src=x onerror=alert(1)>');
});

test('M20: Regex-Sonderzeichen, Umlaute und leere Suche funktionieren sauber', () => {
  const { ctx, makeEl } = createDomEnv();
  const el = makeEl('', 'div');
  ctx.target = el;

  vm.runInContext(`applySearchHighlight(target, 'Dune (2026) [4K] + C++', '(2026) [4K] + C++')`, ctx);
  const reMarks = el.children.filter((c) => c.tagName === 'MARK');
  assert.equal(reMarks.length, 1);
  assert.equal(reMarks[0].textContent, '(2026) [4K] + C++');

  vm.runInContext(`applySearchHighlight(target, 'Über die Größe der Bären', 'über')`, ctx);
  assert.equal(el.children.filter((c) => c.tagName === 'MARK')[0].textContent, 'Über');

  vm.runInContext(`applySearchHighlight(target, 'Über die Größe der Bären', 'größe')`, ctx);
  assert.equal(el.children.filter((c) => c.tagName === 'MARK')[0].textContent, 'Größe');

  vm.runInContext(`applySearchHighlight(target, 'Matrix', '   ')`, ctx);
  assert.equal(el.children.length, 0);
  assert.equal(el.textContent, 'Matrix');

  vm.runInContext(`applySearchHighlight(target, 'Matrix', '')`, ctx);
  assert.equal(el.children.length, 0);
  assert.equal(el.textContent, 'Matrix');

  vm.runInContext(`applySearchHighlight(target, 'Mr. Robot', '.*')`, ctx);
  assert.equal(el.children.filter((c) => c.tagName === 'MARK').length, 0);
  assert.equal(el.textContent, 'Mr. Robot');

  vm.runInContext(`applySearchHighlight(null, 'X', 'X')`, ctx);
  vm.runInContext(`applySearchHighlight(target, null, 'abc')`, ctx);
  assert.equal(el.textContent, '');
});

test('M20: createCard setzt <mark> bei aktivem quickSearchQuery und lässt ES2018-/SW-v30-Vertrag intakt', () => {
  const { ctx } = createDomEnv();
  vm.runInContext(`
    quickSearchQuery = 'stranger';
    items = [{ id: 's1', tmdbId: 66732, title: 'Stranger Things', year: '2016', type: 'tv', serviceId: 'netflix', watched: false, shortlist: null, addedAt: 100, updatedAt: 100 }];
  `, ctx);
  const card = vm.runInContext(`createCard(items[0])`, ctx);
  const titleEl = card.querySelector('.card-title');
  const marks = titleEl.children.filter((c) => c.tagName === 'MARK');
  assert.equal(marks.length, 1);
  assert.equal(marks[0].textContent, 'Stranger');
  assert.equal(titleEl.textContent, 'Stranger Things');
  assert.match(card.innerHTML, /<div class="card-title"><\/div>/);

  assert.match(SW_SRC, /const CACHE_VERSION = 'v30';/);
  assert.match(HTML_SRC, /style\.css\?v=30/);
  assert.match(HTML_SRC, /sync-merge\.js\?v=30/);
  assert.match(HTML_SRC, /app\.js\?v=30/);
  assert.match(SW_SRC, /\.\/style\.css\?v=30/);
  assert.match(SW_SRC, /\.\/sync-merge\.js\?v=30/);
  assert.match(SW_SRC, /\.\/app\.js\?v=30/);
  // Kein ES2020/ES2022/ES2023 in den neuen Helfern
  const helperBlock = APP_SRC.slice(APP_SRC.indexOf('function escapeRegExp'), APP_SRC.indexOf('function createCard'));
  assert.doesNotMatch(helperBlock, /\?\.|\?\?|replaceAll|matchAll|fromEntries|\.at\(|toSorted|toReversed|toSpliced|findLast|Object\.hasOwn/);
  assert.doesNotMatch(helperBlock, /innerHTML/);
});

test('M20: Obsidian-Editorial-CSS ohne Rahmenlinie und mit WCAG-Kontrast >= 4,5:1 in Dark & Light', () => {
  const darkBlock = CSS_SRC.match(/\.card-title\s+\.search-mark\s*\{([^}]*)\}/);
  assert.ok(darkBlock, 'CSS-Regel .card-title .search-mark fehlt');
  const darkBg = darkBlock[1].match(/background-color:\s*(#[0-9a-fA-F]{6})/);
  const darkFg = darkBlock[1].match(/(?:^|[\s;])color:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(darkBg && darkFg, 'Dark bg/color hex fehlt');
  assert.match(darkBlock[1], /border:\s*none;/);
  assert.ok(contrastRatio(darkFg[1], darkBg[1]) >= 4.5, `Dark Kontrast < 4.5: ${darkFg[1]} auf ${darkBg[1]}`);

  const lightBlock = CSS_SRC.match(/html\[data-theme="light"\]\s+\.watchlist\.is-compact\s+\.card-title\s+\.search-mark\s*\{([^}]*)\}/);
  assert.ok(lightBlock, 'CSS-Regel für Light-Compact .search-mark fehlt');
  const lightBg = lightBlock[1].match(/background-color:\s*(#[0-9a-fA-F]{6})/);
  const lightFg = lightBlock[1].match(/(?:^|[\s;])color:\s*(#[0-9a-fA-F]{6})/);
  assert.ok(lightBg && lightFg, 'Light bg/color hex fehlt');
  assert.ok(contrastRatio(lightFg[1], lightBg[1]) >= 4.5, `Light Kontrast < 4.5: ${lightFg[1]} auf ${lightBg[1]}`);
});
