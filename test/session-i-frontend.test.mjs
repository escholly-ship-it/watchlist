// Session I Stitch Audit — Frontend, Sync-Merge, Legacy-WebView, A11y & GEO Tests
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const MERGE_SRC = fs.readFileSync(path.join(ROOT, 'sync-merge.js'), 'utf8');
const MANIFEST_SRC = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const DESIGN_MD = fs.readFileSync(path.join(ROOT, '.stitch', 'DESIGN.md'), 'utf8');
const LLMS_TXT = fs.readFileSync(path.join(ROOT, 'llms.txt'), 'utf8');

function createCtx({ search = '', hash = '', stored = {}, fetchImpl } = {}) {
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
      parentNode: null,
      get firstChild() { return el.children[0] || null; },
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
      focus() { el._focused = true; },
      select() {},
      blur() {},
      showModal() { el.open = true; },
      close() { el.open = false; },
      append(...nodes) {
        nodes.forEach((n) => {
          if (!n) return;
          if (n.id) elements.set(n.id, n);
          n.parentNode = el;
          el.children.push(n);
        });
      },
      appendChild(n) { el.append(n); return n; },
      insertBefore(n) { el.append(n); return n; },
      removeChild(n) { el.children = el.children.filter((c) => c !== n); return n; },
      replaceChildren(...nodes) { el.children = []; html = ''; el.append(...nodes); },
      remove() {
        if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
      },
      querySelector(sel) {
        if (sel === '.service-btn') return el.children.find((c) => c.classList && c.classList.contains('service-btn')) || null;
        if (sel === '.shortlist-remove') return makeEl('', 'button');
        return null;
      },
      querySelectorAll() { return []; },
      closest() { return null; },
      get innerHTML() { return html; },
      set innerHTML(v) { html = String(v == null ? '' : v); },
      get textContent() { return html; },
      set textContent(v) { html = String(v == null ? '' : v); },
    };
    return el;
  };
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const storage = new Map(Object.entries(stored));
  let replacedUrl = null;
  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Intl, Map, Set, WeakMap, AbortController,
    CSS: { escape: (s) => String(s) },
    crypto: { getRandomValues: (a) => a },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    navigator: { onLine: true, platform: 'MacIntel', maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (Macintosh)' },
    window: {
      location: { origin: 'https://example.test', pathname: '/', search, hash, href: `https://example.test/${search}${hash}` },
      history: { replaceState(_s, _t, u) { replacedUrl = u; } },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
    },
    document: {
      activeElement: null,
      body: makeEl('body'),
      documentElement: { dataset: {} },
      getElementById: getEl,
      querySelector: (sel) => (sel === '.header' ? getEl('header') : null),
      querySelectorAll: () => [],
      createElement: (t) => makeEl('', t),
      addEventListener() {},
      execCommand: () => true,
    },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })),
  };
  ctx.window.navigator = ctx.navigator;
  ctx.window.document = ctx.document;
  ctx.window.localStorage = ctx.localStorage;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx._getEl = getEl;
  ctx._storage = storage;
  ctx._getReplacedUrl = () => replacedUrl;
  vm.createContext(ctx);
  vm.runInContext(MERGE_SRC, ctx);
  vm.runInContext(APP_SRC.replace(/\ninit\(\);\s*$/, '\n'), ctx);
  return ctx;
}

test('ES2018-Kompatibilitaet: 0 ?./?? in app.js, manifest Obsidian #000000, badgeTextColor #090a0d', () => {
  assert.doesNotMatch(APP_SRC, /\?\./);
  assert.doesNotMatch(APP_SRC, /\?\?/);
  assert.equal(MANIFEST_SRC.background_color, '#000000');
  assert.equal(MANIFEST_SRC.theme_color, '#000000');
  assert.match(APP_SRC, /Element\.prototype\.replaceChildren\s*=\s*function/);
  const ctx = createCtx();
  assert.equal(ctx.badgeTextColor('#fbbf24'), '#090a0d');
});

test('sync-merge: neuerer Tombstone unterdrueckt altes Duplikat, Shortlist-Tie-Breaker deterministisch, fehlendes providers wird sicher ergaenzt', () => {
  const ctx = { self: {} };
  vm.runInNewContext(MERGE_SRC, ctx);
  const { mergeItems } = ctx.self.SyncMerge;
  const NOW = 1_800_000_000_000;

  // Tombstone (id x2, t=NOW-5) schlaegt aelteres Duplikat (id x1, t=NOW-500)
  const dupMerged = JSON.parse(JSON.stringify(mergeItems(
    [{ id: 'x1', tmdbId: 77, type: 'movie', addedAt: NOW - 500, updatedAt: NOW - 500 }],
    [{ id: 'x2', tmdbId: 77, type: 'movie', deleted: true, addedAt: NOW - 500, updatedAt: NOW - 5 }],
    NOW,
  )));
  assert.equal(dupMerged.filter((x) => !x.deleted).length, 0);

  // Deterministischer Tie-Breaker bei gleichem Shortlist-Slot und Zeitstempel
  const a = { id: 'id_a', tmdbId: 1, type: 'movie', shortlist: 0, addedAt: NOW, updatedAt: NOW };
  const b = { id: 'id_b', tmdbId: 2, type: 'movie', shortlist: 0, addedAt: NOW, updatedAt: NOW };
  const m1 = Array.from(mergeItems([a, b], [], NOW).filter((x) => x.shortlist != null).sort((x, y) => x.shortlist - y.shortlist).map((x) => x.id));
  const m2 = Array.from(mergeItems([b, a], [], NOW).filter((x) => x.shortlist != null).sort((x, y) => x.shortlist - y.shortlist).map((x) => x.id));
  assert.deepEqual(m1, ['id_a', 'id_b']);
  assert.deepEqual(m2, ['id_a', 'id_b']);

  // Remote ohne providers erhaelt providers.flat = [] statt undefined
  const kept = JSON.parse(JSON.stringify(mergeItems(
    [{ id: 'p1', tmdbId: 9, type: 'movie', updatedAt: NOW, providers: { checkedAt: NOW - 1 } }],
    [{ id: 'p1', tmdbId: 9, type: 'movie', updatedAt: NOW }],
    NOW,
  )));
  assert.deepEqual(kept[0].providers.flat, []);
  assert.equal(kept[0].providers.checkedAt, NOW - 1);
});

test('Shared-Link-Isolation: fremdes ?key= mischt lokale Liste nicht und fragt per #sharedLinkBanner nach', async () => {
  const KEY_A = 'a'.repeat(40);
  const KEY_B = 'b'.repeat(40);
  const storedItems = JSON.stringify([{ id: 'local1', tmdbId: 10, type: 'movie', title: 'Privat A', watched: false, addedAt: 1, updatedAt: 1 }]);
  const ctx = createCtx({
    search: `?key=${KEY_B}`,
    stored: {
      watchlist_sync_key: KEY_A,
      watchlist_items: storedItems,
      watchlist_unsent: '1',
    },
  });
  assert.equal(vm.runInContext('SYNC_KEY', ctx), KEY_A);
  assert.equal(vm.runInContext('pendingSharedSyncKey', ctx), KEY_B);
  assert.equal(ctx._storage.get('watchlist_sync_key'), KEY_A);
  assert.equal(ctx._storage.get('watchlist_items'), storedItems);
  assert.equal(ctx._storage.get('watchlist_unsent'), '1');

  ctx.promptSharedKeySwitch(KEY_B);
  const banner = ctx._getEl('sharedLinkBanner');
  assert.equal(banner.classList.contains('hidden'), false);
  assert.equal(ctx._getReplacedUrl(), '/');
});

test('Shortlist-Undo setzt updatedAt hoch, addToShortlist sperrt watched, Tonight achtet auf Slot-Reihenfolge', () => {
  const ctx = createCtx({ stored: { watchlist_sync_key: 'k'.repeat(40) } });
  const now = Date.now();
  vm.runInContext(`
    items = [
      { id: 'w1', tmdbId: 1, type: 'movie', title: 'Watched', watched: true, shortlist: null, addedAt: ${now}, updatedAt: ${now} },
      { id: 's1', tmdbId: 2, type: 'movie', title: 'Slot 1', serviceId: 'netflix', watched: false, shortlist: 1, addedAt: ${now}, updatedAt: ${now} },
      { id: 's0', tmdbId: 3, type: 'movie', title: 'Slot 0', serviceId: 'ard', watched: false, shortlist: 0, addedAt: ${now}, updatedAt: ${now} },
    ];
  `, ctx);
  assert.equal(ctx.addToShortlist('w1'), false);
  const order = JSON.parse(JSON.stringify(ctx.getTonightCandidates().map((i) => i.id)));
  assert.equal(order[0], 's0');
  assert.equal(order[1], 's1');

  const beforeTs = vm.runInContext(`items.find(i => i.id === 's0').updatedAt`, ctx);
  vm.runInContext(`const it = items.find(i => i.id === 's0'); it.shortlist = null; restoreShortlistSlot(it, 0);`, ctx);
  const afterTs = vm.runInContext(`items.find(i => i.id === 's0').updatedAt`, ctx);
  assert.ok(afterTs > beforeTs, `updatedAt haette steigen muessen: ${beforeTs} -> ${afterTs}`);
});

test('Runtime-Episode-Filter, resetAllFilters loescht Schnellsuche, Copy nutzt body, Refresh-Toast ehrlich & Dismiss-Rollback', async () => {
  const ctx = createCtx({
    stored: { watchlist_sync_key: 'k'.repeat(40) },
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });

  // Episode-Filter lehnt Serien ohne Runtime ab
  assert.equal(ctx.matchesRuntimeFacet({ type: 'tv', runtime: 0 }, 'episode'), false);
  assert.equal(ctx.matchesRuntimeFacet({ type: 'tv', runtime: 35 }, 'episode'), true);

  // resetAllFilters leert quickSearchQuery
  vm.runInContext(`quickSearchQuery = 'Matrix';`, ctx);
  ctx.resetAllFilters();
  assert.equal(vm.runInContext('quickSearchQuery', ctx), '');

  // copyTextToClipboard haengt Fallback-Textarea an document.body (nie ans versteckte detailModal)
  ctx.navigator.clipboard = undefined;
  ctx.copyTextToClipboard('Testtitel');
  assert.equal(ctx._getEl('detailModal').children.length, 0);

  // Dismiss-Rollback bei HTTP 500
  vm.runInContext(`
    magazine = {
      counts: { neu: 1 },
      sections: [{ id: 'neu', items: [{ key: 'movie_5', tmdb_id: 5, type: 'movie', title: 'Rollback-Test', genre_ids: [28] }] }],
    };
  `, ctx);
  ctx.dismissMagazineItemByKey('movie_5');
  assert.equal(vm.runInContext('magazine.sections[0].items.length', ctx), 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(vm.runInContext('magazine.sections[0].items.length', ctx), 1);

  // refreshMagazineNow mit refreshed:false zeigt keinen Erfolgs-Toast
  ctx.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, refreshed: false, cooldown: true, magazine: { sections: [] } }),
  });
  await ctx.refreshMagazineNow();
  assert.doesNotMatch(ctx._getEl('autoAddToast').textContent, /Frische Empfehlungen/);
});

test('ARIA aria-pressed & Label-in-Name (SC 2.5.3) auf Dienst-, Pin-, Magazin- und Live-Controls', () => {
  const ctx = createCtx({ stored: { watchlist_sync_key: 'k'.repeat(40) } });
  ctx.renderServiceGrid({ flat: ['ard'] });
  assert.match(ctx._getEl('serviceGrid').innerHTML, /aria-pressed="false"/);
  assert.match(ctx._getEl('serviceGrid').innerHTML, /visually-hidden">\(verfügbar\)/);

  const pinHtml = ctx.pinChipHtml({ id: 'ard', name: 'ARD', logo: '' }, 'ard');
  assert.match(pinHtml, /aria-pressed="true"/);

  const liveAnchor = ctx.renderLiveOpenAnchorHtml({ channel: 'Das Erste', webUrl: 'https://www.ardmediathek.de/' });
  assert.match(liveAnchor, /aria-label="Das Erste Live/);
  assert.match(liveAnchor, /Das Erste Live ↗/);

  const provBar = ctx.buildProviderFilterBarHtml([{ key: 'movie_1', tmdb_id: 1, type: 'movie', providers_app: ['ard'] }]);
  assert.match(provBar, /aria-pressed="true"/);
});

test('CSS Legacy-WebView-, Daylight-Kontrast-, Focus-, Hover-Dismiss-Vertrag, llms.txt & 6-Sektionen-DESIGN.md', () => {
  assert.doesNotMatch(CSS_SRC, /font-family:\s*'Outfit'/);
  assert.doesNotMatch(CSS_SRC, /rgba\(6,\s*14,\s*32,/);
  assert.doesNotMatch(CSS_SRC, /:where\(/);
  assert.doesNotMatch(CSS_SRC, /backdrop-filter/);
  assert.match(CSS_SRC, /\.shortlist-remove:focus-visible/);
  assert.match(CSS_SRC, /\.card\.is-hover-dismissed:focus-within\s*\.card-quick-actions/);
  assert.match(CSS_SRC, /\.card\.is-hover-dismissed:focus-within\s*\.card-overlay/);
  assert.doesNotMatch(CSS_SRC, /#171f33|#131b2e|#222a3d/i);
  assert.match(CSS_SRC, /html\[data-theme="light"\]\s+\.live-sec-btn\.on-list\s*\{[^}]*background:\s*#fef3c7;/);
  assert.match(CSS_SRC, /@supports selector\(:has\(\*\)\)/);
  assert.match(CSS_SRC, /@supports not \(container-type:\s*inline-size\)/);

  const lines = CSS_SRC.splitlines ? CSS_SRC.splitlines() : CSS_SRC.split(/\r?\n/);
  let dvhCount = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/\d+dvh\b/.test(lines[i])) {
      dvhCount++;
      assert.ok(i > 0 && /vh\b/.test(lines[i - 1]) && !/dvh\b/.test(lines[i - 1]), `Fehlender vh-Fallback vor Zeile ${i + 1}: ${lines[i]}`);
    }
  }
  assert.equal(dvhCount, 14);

  assert.match(LLMS_TXT, /https:\/\/escholly-ship-it\.github\.io\/watchlist\//);
  assert.doesNotMatch(LLMS_TXT, /key=[A-Za-z0-9]{20,}/);
  const designSections = (DESIGN_MD.match(/^## \d+\./gm) || []).length;
  assert.equal(designSections, 6);
  assert.ok(DESIGN_MD.split(/\r?\n/).length >= 60);
});

test('Review-B Fixes: #sync=KEY&foo=1, magFeedback Cross-List-Epoch, LIFO-Anchor-Rollback, javascript:-Href-Block, Overlay-Timer & refocusOpenerCard', async () => {
  // 1. cleanUrlSyncKeyParams erhaelt #foo=1 bei #sync=KEY&foo=1
  const KEY_A = 'a'.repeat(40);
  const hashCtx = createCtx({ hash: `#sync=${KEY_A}&foo=1`, stored: { watchlist_sync_key: KEY_A } });
  hashCtx.cleanUrlSyncKeyParams();
  assert.equal(hashCtx._getReplacedUrl(), '/#foo=1');

  // 2. renderLiveOpenAnchorHtml blockt javascript:-URLs
  const secAnchor = hashCtx.renderLiveOpenAnchorHtml({ channel: 'Test', track: 'sat', webUrl: 'javascript:alert(1)' });
  assert.equal(secAnchor, '');

  // 3. Feedback captured reqKey/epoch: bei Listenwechsel wird veralteter Call verworfen & kein Cross-List-Rollback
  const sentHeaders = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  const fbCtx = createCtx({
    stored: { watchlist_sync_key: KEY_A },
    fetchImpl: async (_url, init) => {
      sentHeaders.push(init && init.headers && init.headers['X-API-Key']);
      if (sentHeaders.length === 1) await firstGate;
      return { ok: false, status: 500, json: async () => ({}) };
    },
  });
  vm.runInContext(`
    magazine = {
      counts: { neu: 3 },
      sections: [{
        id: 'neu',
        items: [
          { key: 'movie_1', tmdb_id: 1, type: 'movie', title: 'A' },
          { key: 'movie_2', tmdb_id: 2, type: 'movie', title: 'B' },
          { key: 'movie_3', tmdb_id: 3, type: 'movie', title: 'C' },
        ],
      }],
    };
  `, fbCtx);
  fbCtx.dismissMagazineItemByKey('movie_1');
  fbCtx.dismissMagazineItemByKey('movie_2');
  releaseFirst();
  await new Promise((r) => setTimeout(r, 30));
  const restoredOrder = Array.from(vm.runInContext(`magazine.sections[0].items.map(x => x.key)`, fbCtx));
  assert.deepEqual(restoredOrder, ['movie_1', 'movie_2', 'movie_3']);

  // Cross-List-Switch waehrend In-Flight-Queue: 2. Call darf neuen Key nicht nutzen
  const KEY_B = 'b'.repeat(40);
  sentHeaders.length = 0;
  let releaseSwitch;
  fbCtx.fetch = async (_url, init) => {
    sentHeaders.push(init && init.headers && init.headers['X-API-Key']);
    await new Promise((r) => { releaseSwitch = r; });
    return { ok: false, status: 500, json: async () => ({}) };
  };
  const p1 = fbCtx.sendMagazineFeedback('movie_10', 'dismiss', 'Old');
  const p2 = fbCtx.sendMagazineFeedback('movie_11', 'dismiss', 'Stale');
  vm.runInContext(`SYNC_KEY = ${JSON.stringify(KEY_B)}; syncSwitchEpoch++;`, fbCtx);
  releaseSwitch();
  await Promise.all([p1, p2]);
  assert.deepEqual(sentHeaders, [KEY_A], 'Veralteter Feedback-Call darf weder alten noch neuen Key senden');

  // 4. openOverlay-Timer wird in closeOverlay abgebrochen (kein Fokus-Klau nach schnellem Schliessen)
  let focusedAfterClose = false;
  const ov = fbCtx._getEl('syncModal');
  ov.classList.add('open');
  fbCtx.openOverlay(ov, () => { focusedAfterClose = true; });
  ov.classList.remove('open');
  fbCtx.closeOverlay(ov, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(focusedAfterClose, false);

  // 5. refocusOpenerCard aktualisiert _overlayFocusMap fuer $detailModal + pinPrevFocus bleibt erhalten
  const opener = fbCtx._getEl('openerBtn');
  opener.isConnected = false;
  const cardEl = fbCtx._getEl('newCard');
  fbCtx.document.querySelector = (sel) => (sel === '.card[data-id="i1"]' ? cardEl : null);
  vm.runInContext(`lastFocused = document.getElementById('openerBtn'); refocusOpenerCard({ id: 'i1' });`, fbCtx);
  assert.equal(vm.runInContext(`_overlayFocusMap.get($detailModal) === document.getElementById('newCard')`, fbCtx), true);

  // 6. setBackgroundInert schliesst #sharedLinkBanner ein & CSS hat keine toten border-color-Zeilen in .btn-mag-refresh / .btn-spot-shortlist
  assert.match(APP_SRC, /#app > #sharedLinkBanner/);
  assert.doesNotMatch(CSS_SRC, /\.btn-mag-refresh:hover:not\(:disabled\)\s*\{[^}]*border-color:/);
  assert.doesNotMatch(CSS_SRC, /\.btn-spot-shortlist\.active\s*\{[^}]*border-color:/);
  assert.match(CSS_SRC, /html\[data-theme="light"\]\s+\.btn-spot-add\.added\s*\{\s*background:\s*#15803d;/);
  // Prime-ID-Spiegel konsistent (119)
  assert.match(APP_SRC, /id:\s*'prime'.*tmdbIds:\s*\[9,\s*119,\s*2100\]/);
});

test('Stitch Loop WCAG/Legacy Fixes (v31): SC 2.5.3 Label-in-Name (Mini-Bar & Week-Strip), SC 1.4.13 Escape bei :focus-within, SC 4.1.2 Modal-.btn-shortlist aria-pressed', () => {
  const ctx = createCtx({ stored: { watchlist_sync_key: 'k'.repeat(40) } });
  const now = Date.now();
  vm.runInContext(`
    activeMainView = 'list';
    items = [
      { id: 'w1', tmdbId: 101, type: 'movie', title: 'Abendfilm', year: 2025, serviceId: 'ard', watched: false, shortlist: 0, addedAt: ${now}, updatedAt: ${now} },
      { id: 'w2', tmdbId: 102, type: 'tv', title: 'Serientipp', year: 2024, serviceId: 'zdf', watched: true, shortlist: null, addedAt: ${now - 10 * 86400 * 1000}, updatedAt: ${now} },
    ];
    uiState.miniActive = { itemId: 'w1', tmdbId: 101, type: 'movie', title: 'Abendfilm', year: 2025, serviceId: 'ard', mode: 'watching' };
  `, ctx);

  // SC 2.5.3: Mini-Active-Bar aria-label enthaelt Eyebrow, Titel und Meta
  ctx.renderMiniActiveBar();
  const miniAria = ctx._getEl('miniActiveOpenBtn').getAttribute('aria-label');
  assert.match(miniAria, /Weiter schauen/);
  assert.match(miniAria, /Abendfilm/);
  assert.match(miniAria, /ARD/);
  assert.match(miniAria, /Film/);

  // SC 2.5.3: Week-Strip-Karten enthalten sichtbare Status-Pill und Titel
  ctx.renderWeekStrip();
  const weekTrack = ctx._getEl('weekStripTrack');
  assert.equal(weekTrack.children.length, 3);
  assert.match(weekTrack.children[0].getAttribute('aria-label'), /^Neu Abendfilm öffnen$/);
  assert.match(weekTrack.children[1].getAttribute('aria-label'), /^Gesehen Serientipp öffnen$/);

  // SC 1.4.13: Escape-Handler erfasst .card:focus-within und focusout raeumt Klasse
  assert.match(APP_SRC, /querySelectorAll\('\.card:hover, \.card:focus-within'\)/);
  assert.match(APP_SRC, /addEventListener\('focusout', clearDismissed\)/);

  // SC 4.1.2: Detail- und Magazin-Modal .btn-shortlist tragen aria-pressed
  const detailShortMatch = APP_SRC.match(/<button class="btn-shortlist[^"]*" data-id="\$\{item\.id\}" aria-pressed="\$\{isOnShortlist\(item\.id\)\}"/);
  const magShortMatch = APP_SRC.match(/<button class="btn-shortlist[^"]*" type="button" data-mag-modal-action="shortlist" data-mag-key="[^"]*" aria-pressed="\$\{onShort\}"/);
  assert.ok(detailShortMatch, 'Detail-Modal .btn-shortlist braucht aria-pressed');
  assert.ok(magShortMatch, 'Magazin-Modal .btn-shortlist braucht aria-pressed');
});
