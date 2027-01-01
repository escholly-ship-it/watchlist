import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const MERGE = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');

function createHarness() {
  const storage = new Map();
  const els = new Map();
  const focused = [];
  let activeEl = null;
  const makeEl = (id = '', attrsInit = {}) => {
    const classes = new Set();
    const attrs = new Map(Object.entries(attrsInit));
    const listeners = new Map();
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      className: '',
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
      contains: () => true,
      querySelector: () => null,
      querySelectorAll: () => [],
      replaceChildren() {},
      append() {},
      appendChild() {},
      insertBefore() {},
      remove() {},
      focus: (opts) => { focused.push({ id: el.id, attrs: Object.fromEntries(attrs), opts }); activeEl = el; },
    };
    return el;
  };
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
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
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { onLine: true, platform: 'iPhone', maxTouchPoints: 5 },
    window: {
      location: { origin: 'https://example.test', pathname: '/', search: '', hash: '', href: 'https://example.test/' },
      history: { replaceState() {} },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
    },
    document: {
      documentElement: { dataset: {} },
      body: makeEl('body'),
      get activeElement() { return activeEl; },
      set activeElement(v) { activeEl = v; },
      getElementById: getEl,
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener() {},
    },
    fetch: async () => ({ ok: true, json: async () => ({ items: [] }) }),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.location = ctx.window.location;
  vm.createContext(ctx);
  vm.runInContext(MERGE, ctx);
  vm.runInContext(APP.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return { ctx, getEl, focused, makeEl };
}

test('w4: matchesGenreFacet faellt bei vorhandenen genreIds nie in den Overview-Text', () => {
  const { ctx } = createHarness();
  const thrillerWithFamilyOverview = {
    title: 'Nachtjagd',
    genreIds: [53, 80],
    overview: 'Ein Ermittler rettet seine Familie und Kinder vor einem Entführer.',
  };
  assert.equal(ctx.matchesGenreFacet(thrillerWithFamilyOverview, 'thriller'), true);
  assert.equal(ctx.matchesGenreFacet(thrillerWithFamilyOverview, 'family'), false);
  assert.equal(ctx.matchesMoodFacet(thrillerWithFamilyOverview, 'light'), false);
  assert.equal(ctx.matchesMoodFacet(thrillerWithFamilyOverview, 'tense'), true);

  // Ohne genreIds greifen flektierte deutsche Begriffe
  const fallbackNoIds = {
    title: 'Sommerhaus',
    overview: 'Zwei Freundinnen geraten in eine witzige Situation voller Lachen.',
  };
  assert.equal(ctx.matchesGenreFacet(fallbackNoIds, 'comedy'), true);
  assert.equal(ctx.matchesMoodFacet(fallbackNoIds, 'light'), true);
});

test('w4: kombinierbare Heute-Abend-Chips (shared + short + free + Stimmung)', () => {
  const { ctx } = createHarness();
  vm.runInContext(`
    items = [
      { id: '1', tmdbId: 1, type: 'movie', title: 'Arte Kurz Leicht', runtime: 92, serviceId: 'arte', genreIds: [35], watched: false },
      { id: '2', tmdbId: 2, type: 'movie', title: 'Netflix Kurz Leicht', runtime: 90, serviceId: 'netflix', genreIds: [35], watched: false },
      { id: '3', tmdbId: 3, type: 'movie', title: 'Arte Lang Spannend', runtime: 140, serviceId: 'arte', genreIds: [53], watched: false },
    ];
    indexFamilyOverlap({ memberCount: 2, overlaps: [{ key: 'movie:1', others: ['Tine'] }, { key: 'movie:2', others: ['Tine'] }], sharedPicks: [] });
  `, ctx);
  ctx.toggleTonightFilter('shared');
  ctx.toggleTonightFilter('short');
  ctx.toggleTonightFilter('free');
  ctx.toggleTonightFilter('light');
  const res = vm.runInContext('getTonightCandidates().map(i => i.id)', ctx);
  assert.deepEqual(Array.from(res), ['1']);

  // Exklusive Stimmung wechselt von light zu tense
  ctx.toggleTonightFilter('tense');
  const resEmpty = vm.runInContext('getTonightCandidates().map(i => i.id)', ctx);
  assert.deepEqual(Array.from(resEmpty), []);

  // 'all' setzt alle Filter zurueck
  ctx.toggleTonightFilter('all');
  const resAll = vm.runInContext('getTonightCandidates().length', ctx);
  assert.equal(resAll, 3);
});

test('w4: Empty-State nutzt grid-column: 1 / -1 und enthaelt Reset-Button + Fokus-Erhalt', () => {
  assert.match(CSS, /\.tonight-empty-note\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  assert.match(APP, /data-tonight-reset="1"/);
  assert.match(APP, /captureContainerFocus\(\$tonightFocusCard/);
  assert.match(APP, /restoreContainerFocus\(\$tonightFocusCard/);
  assert.match(APP, /captureContainerFocus\(\$liveView/);
  assert.match(APP, /restoreContainerFocus\(\$liveView/);

  // Funktionaler Fokus-Erhalt-Check fuer renderTonightFocus
  const { ctx, getEl, focused, makeEl } = createHarness();
  const card = getEl('tonightFocusCard');
  const chip = makeEl('', { 'data-tonight-mood': 'short' });
  ctx.document.activeElement = chip;
  let restoredChip = makeEl('', { 'data-tonight-mood': 'short' });
  card.querySelector = (sel) => (sel === '[data-tonight-mood="short"]' ? restoredChip : null);
  vm.runInContext(`
    items = [{ id: '1', tmdbId: 1, type: 'movie', title: 'Kurzfilm', runtime: 85, serviceId: 'arte', watched: false }];
    activeMainView = 'list';
    renderTonightFocus();
  `, ctx);
  assert.equal(focused.length, 1);
  assert.equal(focused[0].attrs['data-tonight-mood'], 'short');
  assert.equal(focused[0].opts.preventScroll, true);
});
