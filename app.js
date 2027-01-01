/* ============================================
   WATCHLIST — App Logic (v2: auto-providers)
   ============================================ */

// Legacy WebView (< Chromium 86): Polyfill fuer Element.prototype.replaceChildren
if (typeof Element !== 'undefined' && Element.prototype && !Element.prototype.replaceChildren) {
  Element.prototype.replaceChildren = function () {
    while (this.firstChild) this.removeChild(this.firstChild);
    for (var i = 0; i < arguments.length; i++) {
      var node = arguments[i];
      if (node == null) continue;
      this.appendChild(typeof node === 'object' ? node : document.createTextNode(String(node)));
    }
  };
}

// ---- Configuration ----
// WL-27: TMDB nur noch ueber den Worker — kein Schluessel im Browser.
const WORKER_BASE = 'https://watchlist-sync.escholly.workers.dev';
const TMDB_IMG = 'https://image.tmdb.org/t/p';
const STORAGE_KEY = 'watchlist_items';
// WL-33: Loesch-Marker und Markierung "ungesendet" fuer den Sync
const DELETED_KEY = 'watchlist_deleted';
const UNSENT_KEY = 'watchlist_unsent';
const WATCH_REGION = 'DE';

// ---- Sync Configuration ----
/**
 * @design SYNC_KEY: Bewusst URL-exponiertes Bearer-Token, kein httpOnly-Cookie.
 * Begruendung: Share-URL-Pattern ('?key=...'), niedrig-sensible Daten (nur
 * Watchlist-Filmtitel, kein PII/Finance). httpOnly-Cookie-Migration wuerde
 * Share-Pattern brechen. localStorage-Persistenz nur als UX-Fallback fuer
 * iOS-Homescreen-Bookmarks.
 * Cross-Ref: Sprint 304 sessionStorage-Audit (4 SYNC_KEY-Hits), Sprint 305 WL-8.
 */
const SYNC_URL = `${WORKER_BASE}/sync`;

// WL-39: jeder Netzaufruf der App bekommt eine Zeitgrenze. Bei Ablauf wirft
// fetchT einen Fehler mit kind 'timeout'; andere Netzfehler tragen kind 'error'.
const FETCH_TIMEOUT_MS = 8000;
async function fetchT(url, opts = {}, ms = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    err.kind = timedOut ? 'timeout' : 'error';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
let syncStatus = 'idle'; // idle | syncing | synced | error

// WL-41: localStorage kann werfen (Safari privat, Speicher voll) — Schreiben
// darf das Speichern/Senden nie abbrechen, Lesen faellt auf null zurueck.
function lsSet(key, value) { try { localStorage.setItem(key, value); } catch (_) {} }
function lsGet(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
function lsRemove(key) { try { localStorage.removeItem(key); } catch (_) {} }

function readUrlSyncKey() {
  const params = new URLSearchParams(window.location.search);
  const qKey = params.get('key');
  if (qKey && qKey.trim()) return qKey.trim();
  const hash = window.location.hash || '';
  const match = hash.match(/sync=([^&]+)/);
  if (match && match[1]) {
    try { return decodeURIComponent(match[1]).trim(); } catch (_) { return match[1].trim(); }
  }
  return null;
}

function hasStoredLocalItems() {
  try {
    const raw = lsGet(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch (_) {
    return false;
  }
}

// Read sync key without clobbering an existing stored list when a shared link
// carries a different key (prevents cross-watchlist merges & silent hijacking).
function getSyncKey() {
  const urlKey = readUrlSyncKey();
  const storedKey = lsGet('watchlist_sync_key');
  if (urlKey && storedKey && urlKey !== storedKey) return storedKey;
  if (urlKey && !storedKey && hasStoredLocalItems()) return null;
  return urlKey || storedKey;
}

const BOOT_URL_SYNC_KEY = readUrlSyncKey();
const BOOT_STORED_SYNC_KEY = lsGet('watchlist_sync_key');
let pendingSharedSyncKey = (BOOT_URL_SYNC_KEY && ((BOOT_STORED_SYNC_KEY && BOOT_URL_SYNC_KEY !== BOOT_STORED_SYNC_KEY) || (!BOOT_STORED_SYNC_KEY && hasStoredLocalItems())))
  ? BOOT_URL_SYNC_KEY
  : null;

let SYNC_KEY = getSyncKey();
let SYNC_ENABLED = !!SYNC_KEY;

// Persist key to localStorage only when no conflicting stored list is protected.
if (SYNC_KEY && !pendingSharedSyncKey) {
  lsSet('watchlist_sync_key', SYNC_KEY);
}

// Extract key from either a raw key string or a full URL (?key=... or #sync=...)
function parseInputSyncKey(raw) {
  const val = (raw || '').trim();
  if (!val) return '';
  try {
    if (val.includes('?') || val.includes('#') || val.startsWith('http')) {
      const u = new URL(val, window.location.origin);
      const qKey = u.searchParams.get('key');
      if (qKey) return qKey.trim();
      const match = (u.hash || '').match(/sync=([^&]+)/);
      if (match) return match[1].trim();
    }
  } catch (_) {}
  const qMatch = val.match(/[?&]key=([^&#\s]+)/);
  if (qMatch) return decodeURIComponent(qMatch[1]);
  const hMatch = val.match(/sync=([^&#\s]+)/);
  if (hMatch) return decodeURIComponent(hMatch[1]);
  return val;
}

function generateRandomSyncKey() {
  const arr = new Uint8Array(20);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

// ---- Streaming Services with TMDB provider IDs ----
// WL-24 (2026-08-14): logo = TMDB logo_path (Quelle /watch/providers, Region DE,
// gemessen 2026-08-14). Sky zeigt bewusst das Sky-Go-Logo (Customer hat Sky Go;
// die Erkennung fasst WOW=30 + Sky Go=29 weiter unter 'sky' zusammen).
// WL-28 (2026-09-28): IDs neu gemessen (/watch/providers, watch_region=DE):
// Sky nur noch Sky Go 29 (WOW 30 zaehlt nicht, Customer hat Sky Go); ARTE 234,
// 3sat 2211, KiKA 2081 neu als freie Mediatheken (free: true); Prime behaelt
// den Legacy-Alias 119 synchron zu worker/src/index.js (AVAILABILITY_SERVICES);
// SkyShowtime 1773 und ungemessene Alt-IDs 384/536 bleiben raus. Spiegel der
// Worker-Liste AVAILABILITY_SERVICES — dort wird entschieden, hier nur angezeigt.
// RTL: [2750] ist die heutige RTL+-ID (Gratis-Stufe traegt dieselbe ID via
// ads-Merge); die frueheren 298/1771 sind stale — 1771 gehoert heute Takflix
// (Falsch-Positiv-Risiko). Amazon-Channel-Varianten bewusst nicht gemappt.
const SERVICES = [
  { id: 'netflix',   name: 'Netflix',     color: '#e50914', tmdbIds: [8, 1796],     logo: '/pbpMk2JmcoNnQwx5JGpXngfoWtp.jpg' },
  { id: 'prime',     name: 'Prime Video', color: '#00a8e1', tmdbIds: [9, 119, 2100], logo: '/pvske1MyAoymrs5bguRfVqYiM9a.jpg' },
  { id: 'disney',    name: 'Disney+',     color: '#113ccf', tmdbIds: [337],         logo: '/97yvRBw1GzX7fXprcF80er19ot.jpg' },
  { id: 'apple',     name: 'Apple TV+',   color: '#555',    tmdbIds: [350],         logo: '/mcbz1LgtErU9p4UdbZ0rG6RTWHX.jpg' },
  { id: 'sky',       name: 'Sky',         color: '#002f5f', tmdbIds: [29],          logo: '/vDdk3LyjWkYlfCtkrhkjFKFK1Hg.jpg' },
  { id: 'hbo',       name: 'HBO Max',     color: '#b91ad1', tmdbIds: [1899],        logo: '/jbe4gVSfRlbPTdESXhEKpornsfu.jpg' },
  { id: 'paramount', name: 'Paramount+',  color: '#0064ff', tmdbIds: [531],         logo: '/h5DcR0J2EESLitnhR8xLG1QymTE.jpg' },
  { id: 'magenta',   name: 'Magenta TV',  color: '#e20074', tmdbIds: [178],         logo: '/nCsFBTEmlCMc5NA4fwPuluTz6AO.jpg' },
  { id: 'joyn',      name: 'Joyn',        color: '#169b62', tmdbIds: [304, 421],    logo: '/3tKojIkk9QpkDUeU8HgpHQ9Jb2v.jpg' },
  { id: 'ard',       name: 'ARD',         color: '#004e8a', tmdbIds: [219],         logo: '/avItehPq07h5nKCJgwNTxl6OD0y.jpg', free: true },
  { id: 'zdf',       name: 'ZDF',         color: '#fa7d19', tmdbIds: [537],         logo: '/ugus0p8BGGhE8sxhwAjJz2o8jyy.jpg', free: true },
  { id: 'rtl',       name: 'RTL+',        color: '#e3001b', tmdbIds: [2750],        logo: '/acZuR8b9gDqMQnNFoNn82NYk72X.jpg' },
  { id: 'arte',      name: 'ARTE',        color: '#fa4b19', tmdbIds: [234],         logo: '/ieo2l4zOaljYqJNGxWY8jWryld5.png', free: true },
  { id: '3sat',      name: '3sat',        color: '#c8102e', tmdbIds: [2211],        logo: '/8JXyCxapBAF4lnsFmEKDkay60u9.png', free: true },
  { id: 'kika',      name: 'KiKA',        color: '#6cb33f', tmdbIds: [2081],        logo: '/duwuE5tiQeoLsFEAVWUTwpfnBJw.png', free: true },
];

// WL-30: Kopie der Such-Vorlagen aus worker/src/index.js (AVAILABILITY_SERVICES[].search).
// Gebraucht nur fuer einen von Hand gesetzten Dienst, zu dem der Worker keinen Link
// liefert (TMDB kennt dort kein Angebot). Aendert sich eine Vorlage im Worker: hier nachziehen.
const SERVICE_SEARCH = {
  arte: 'https://www.arte.tv/de/search/?q={q}',
  ard: 'https://www.ardmediathek.de/suche/{q}',
  zdf: 'https://www.zdf.de/suche?q={q}',
  '3sat': 'https://www.3sat.de/suche?q={q}',
  kika: 'https://www.kika.de/suche?q={q}',
  netflix: 'https://www.netflix.com/search?q={q}',
  prime: 'https://www.primevideo.com/search/ref=atv_nb_sug?phrase={q}',
  disney: 'https://www.disneyplus.com/de-de/browse/search',
  apple: 'https://tv.apple.com/de/search?term={q}',
  sky: 'https://www.sky.de/suche?query={q}',
  hbo: 'https://play.hbomax.com/search',
  paramount: 'https://www.paramountplus.com/de/search/',
  magenta: 'https://web.magentatv.de/suche/vod_more_web/{q}',
  joyn: 'https://www.joyn.de/suche?q={q}',
  rtl: 'https://plus.rtl.de/suche?query={q}',
};

// WL-30: von Hand gesetzter Dienst ("Ich sehe es bei …"). Feld pinnedServiceId im
// Item, laeuft mit dem Sync; aeltere Clients lassen es stehen. Unbekannte IDs zaehlen nicht.
function pinnedService(item) {
  const id = item && item.pinnedServiceId;
  return id && SERVICES.some(s => s.id === id) ? id : null;
}

const PIN_ICON = '<svg class="pin-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4z"/><line x1="12" y1="13" x2="12" y2="21"/></svg>';

// WL-24: eine Quelle fuer den Anbieter-Marker auf Karten — Logo-Kachel,
// bei fehlendem Logo direkt der Text-Badge.
function svcMarkerHtml(svc) {
  if (!svc) return '';
  if (svc.logo) {
    return `<img class="service-logo" src="${tmdbPoster(svc.logo, 'w92')}" alt="${escAttr(svc.name)}" data-svc="${svc.id}" onerror="svcLogoFallback(this)">`;
  }
  return `<div class="service-badge" style="background:${svc.color};color:${badgeTextColor(svc.color)}">${esc(svc.name)}</div>`;
}

// WL-24: laedt ein Logo nicht (CDN-Ausfall/offline-Cache), ersetzt der
// Fallback das Bild durch den netzlosen Text-Badge — nie ein Bruchbild.
function svcLogoFallback(img) {
  const svc = SERVICES.find(s => s.id === img.dataset.svc);
  if (!svc) { img.remove(); return; }
  const badge = document.createElement('div');
  badge.className = 'service-badge';
  badge.style.background = svc.color;
  badge.style.color = badgeTextColor(svc.color);
  badge.textContent = svc.name;
  img.replaceWith(badge);
}

// WL-25: Inline-Logo NEBEN dem Namen (dekorativ — der Name traegt die
// Information, daher alt="" + aria-hidden). Eine Quelle fuer alle Flaechen:
// Filter-Chips, Detail-Badge, "Im Abo verfuegbar", Add-Flow.
function svcInlineLogoHtml(svc, cls = '') {
  if (!svc || !svc.logo) return '';
  return `<img class="svc-inline-logo${cls ? ' ' + cls : ''}" src="${tmdbPoster(svc.logo, 'w92')}" alt="" aria-hidden="true" data-svc="${svc.id}" onerror="svcInlineLogoFallback(this)">`;
}

// WL-25: stellt bei Ladefehler den Vor-Logo-Zustand AKTIV wieder her —
// der Chip bekommt seinen Marken-Punkt zurueck (has-logo weg), die
// Detail-Badges ihre Markenfarben (with-logo weg + Inline-Style, Nicht-
// Current behaelt seine 0.7-Deckkraft via is-current-Marker), der
// service-btn braucht nur die img-Entfernung (Name + --svc-color bleiben).
function svcInlineLogoFallback(img) {
  const svc = SERVICES.find(s => s.id === img.dataset.svc);
  const host = img.closest('.service-chip, .detail-service-badge, .detail-provider-badge, .service-btn');
  if (host && svc) {
    if (host.classList.contains('service-chip')) {
      host.classList.remove('has-logo');
    } else if (host.classList.contains('detail-service-badge') || host.classList.contains('detail-provider-badge')) {
      host.classList.remove('with-logo');
      host.style.background = svc.color;
      if (host.classList.contains('detail-provider-badge') && !host.classList.contains('is-current')) {
        host.style.opacity = '0.7';
      } else {
        host.style.color = badgeTextColor(svc.color);
      }
    }
  }
  img.remove();
}

// WL-25: eine Quelle fuer das Detail-Anbieter-Badge (Erst-Render UND
// Promote-Update) — mit Logo neutrale Pille, ohne Logo (heute unerreichbar,
// Vorsorge) die bisherige Farb-Pille.
function detailServiceBadgeHtml(svc) {
  if (!svc) return '';
  return svc.logo
    ? `<div class="detail-service-badge with-logo">${svcInlineLogoHtml(svc, 'lg')}${esc(svc.name)}</div>`
    : `<div class="detail-service-badge" style="background:${svc.color};color:${badgeTextColor(svc.color)}">${esc(svc.name)}</div>`;
}


// ---- Sanitize (XSS protection) ----
// esc(): Text-Kontext (innerHTML zwischen Tags) — escaped &<>.
function esc(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

// WL-21: escAttr() für Attribut-Werte in doppelt-gequoteten Attributen
// (alt/aria-label/data-*/src). esc() escaped NICHT " oder ' → ein Wert mit
// ASCII-" bräche das Attribut. escAttr ergänzt "→&quot; + '→&#39;.
function escAttr(str) {
  return esc(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---- A11y: WCAG-konforme Text-Farbe (dunkel/hell) fuer solide Badges ----
function badgeTextColor(hex){
  const c=(hex||'').replace('#','');
  const f=c.length===3?c.split('').map(x=>x+x).join(''):c;
  if(f.length<6) return '#fff';
  const lin=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};
  const L=0.2126*lin(parseInt(f.substr(0,2),16))+0.7152*lin(parseInt(f.substr(2,2),16))+0.0722*lin(parseInt(f.substr(4,2),16));
  return L>0.18?'#090a0d':'#fff';
}

// ---- State ----
let items = [];
// WL-33: Loesch-Marker (sync-merge.js) — nie angezeigt, nur fuer den Sync
let deletedItems = [];
let activeFilter = 'all';
let activeService = null;
let activeSort = 'added';
let activeListOccasion = 'all';
let activeGenre = 'all';
let activeRuntime = 'all';
let activeMood = 'all';
let activeFilterFacet = 'anbieter';
let activeMagCollection = null;
let quickSearchQuery = '';
let tonightPickIndex = 0;
let inspectedItemId = null;
let activeDetailItem = null;
let detailReopenItem = null;
const FREE_SERVICE_IDS = new Set(SERVICES.filter(s => s.free).map(s => s.id));
const FREE_PROMPT_DISMISS_KEY = 'watchlist_free_prompt_dismissed_v1';
let selectedTmdb = null;
let selectedService = null;
let availableServices = [];
let searchTimeout = null;
let searchSeq = 0;  // WL-41: nur die juengste Suchanfrage darf rendern

const SHORTLIST_MAX = 5;

// ---- DOM ----
const $app = document.getElementById('app');
const $watchlist = document.getElementById('watchlist');
const $weekStripSection = document.getElementById('weekStripSection');
const $weekStripTrack = document.getElementById('weekStripTrack');
const $weekStripCount = document.getElementById('weekStripCount');
const $mobileJumpPill = document.getElementById('mobileJumpPill');
const $mobileJumpLabel = document.getElementById('mobileJumpLabel');
const $shortlistSection = document.getElementById('shortlistSection');
const $shortlistTrack = document.getElementById('shortlistTrack');
const $tonightFocusSection = document.getElementById('tonightFocusSection');
const $tonightFocusCard = document.getElementById('tonightFocusCard');
const $listWorkspace = document.getElementById('listWorkspace');
const $detailInspector = document.getElementById('detailInspector');
const $detailInspectorClose = document.getElementById('detailInspectorClose');
const $detailInspectorBackdrop = document.getElementById('detailInspectorBackdrop');
const $detailInspectorContent = document.getElementById('detailInspectorContent');
const $headerEl = typeof document.querySelector === 'function' ? document.querySelector('.header') : null;
const $btnSearchExpand = document.getElementById('btnSearchExpand');
const $quickSearchInput = document.getElementById('quickSearchInput');
const $quickSearchClear = document.getElementById('quickSearchClear');
const $quickSearchKbd = document.getElementById('quickSearchKbd');
const $emptyState = document.getElementById('emptyState');
const $loadingState = document.getElementById('loadingState');
const $filterBar = document.getElementById('filterBar');
// WL-23 + V1 4-Tab-Navigation (Meine Liste | Für dich | Live | 20:15)
const $pillFilter = document.getElementById('pillFilter');
const $pillFilterValue = document.getElementById('pillFilterValue');
const $pillWoche = document.getElementById('pillWoche');
const $pillWocheLabel = document.getElementById('pillWocheLabel');
const $pillWocheValue = document.getElementById('pillWocheValue');
const $tabList = document.getElementById('tabList');
const $tabDiscover = document.getElementById('tabDiscover');
const $tabLiveNow = document.getElementById('tabLiveNow');
const $tabLivePrime = document.getElementById('tabLivePrime');
const $tabListCount = document.getElementById('tabListCount');
const $tabDiscoverCount = document.getElementById('tabDiscoverCount');
const $tabLiveCount = document.getElementById('tabLiveCount');
const $tabPrimeCount = document.getElementById('tabPrimeCount');
const $discoverView = document.getElementById('discoverView');
const $liveView = document.getElementById('liveView');
const $filterModal = document.getElementById('filterModal');
const $filterFacetRail = document.getElementById('filterFacetRail');
const $filterFacetPanels = document.getElementById('filterFacetPanels');
const $filterResetBtn = document.getElementById('filterResetBtn');
const $filterApplyBtn = document.getElementById('filterApplyBtn');
const $miniActiveBar = document.getElementById('miniActiveBar');
const $miniActiveOpenBtn = document.getElementById('miniActiveOpenBtn');
const $miniActiveThumb = document.getElementById('miniActiveThumb');
const $miniActiveEyebrow = document.getElementById('miniActiveEyebrow');
const $miniActiveTitle = document.getElementById('miniActiveTitle');
const $miniActiveMeta = document.getElementById('miniActiveMeta');
const $miniActiveTrailerBtn = document.getElementById('miniActiveTrailerBtn');
const $miniActiveCloseBtn = document.getElementById('miniActiveCloseBtn');
const $btnThemeToggle = document.getElementById('btnThemeToggle');
const $btnFilterMob = document.getElementById('btnFilterMob');
const $btnListDensity = document.getElementById('btnListDensity');
const $btnMoreMenu = document.getElementById('btnMoreMenu');
const $moreMenu = document.getElementById('moreMenu');
const $moreMenuClose = document.getElementById('moreMenuClose');
const $themeToggleState = document.getElementById('themeToggleState');
const $densityToggleState = document.getElementById('densityToggleState');
const $syncKeyMenuState = document.getElementById('syncKeyMenuState');
const $occSharedBtn = document.getElementById('occSharedBtn');
const $activeFilterChips = document.getElementById('activeFilterChips');
const $mobileBottomDock = document.getElementById('mobileBottomDock');
const $btnDockAdd = document.getElementById('btnDockAdd');
const $scrollTopBtn = document.getElementById('scrollTopBtn');
const $scrollTopLabel = document.getElementById('scrollTopLabel');
const $magazineModal = document.getElementById('magazineModal');
const $magazineModalBody = document.getElementById('magazineModalBody');
const $trailerModal = document.getElementById('trailerModal');
const $seenSection = document.getElementById('seenSection');
const $seenBar = document.getElementById('seenBar');
const $seenCount = document.getElementById('seenCount');
const $seenGrid = document.getElementById('seenGrid');

// WL-23: UI-Zustand nur lokal je Geraet — bewusst NICHT im Sync
// (pushToServer serialisiert ausschliesslich { items }).
const UI_KEY = 'watchlist_ui';
const THEME_KEY = 'watchlist_theme';
function loadUiState() {
  try {
    return { seenOpen: false, compactList: false, ...JSON.parse(lsGet(UI_KEY) || '{}') };
  } catch (_) {
    return { seenOpen: false, compactList: false };
  }
}
let uiState = loadUiState();
function saveUiState() {
  lsSet(UI_KEY, JSON.stringify(uiState));
}

function getActiveTheme() {
  return lsGet(THEME_KEY) === 'light' ? 'light' : 'dark';
}

function applyTheme(theme = getActiveTheme()) {
  const isLight = theme === 'light';
  if (document.documentElement) {
    if (document.documentElement.dataset) {
      if (isLight) document.documentElement.dataset.theme = 'light';
      else delete document.documentElement.dataset.theme;
    }
  }
  const meta = document.getElementById('themeColorMeta');
  if (meta && typeof meta.setAttribute === 'function') {
    meta.setAttribute('content', isLight ? '#f6f5f1' : '#000000');
  }
  if ($btnThemeToggle) {
    $btnThemeToggle.setAttribute('aria-pressed', String(isLight));
    $btnThemeToggle.title = isLight ? 'Zum Obsidian-Dunkelmodus wechseln' : 'Zum Tageslicht-Modus wechseln';
  }
  if ($themeToggleState) {
    $themeToggleState.textContent = isLight ? 'Hell' : 'Dunkel';
  }
}

function toggleTheme() {
  const next = getActiveTheme() === 'light' ? 'dark' : 'light';
  lsSet(THEME_KEY, next);
  applyTheme(next);
}

function applyListDensity() {
  const compact = !!uiState.compactList;
  if ($watchlist) $watchlist.classList.toggle('is-compact', compact);
  if ($seenGrid) $seenGrid.classList.toggle('is-compact', compact);
  if ($btnListDensity) {
    $btnListDensity.setAttribute('aria-pressed', String(compact));
    if ($densityToggleState) {
      $densityToggleState.textContent = compact ? 'Liste' : 'Poster';
    } else {
      $btnListDensity.textContent = compact ? 'Poster' : 'Liste';
    }
    $btnListDensity.title = compact ? 'Zur Poster-Wand wechseln' : 'Zur Kompakt-Liste wechseln';
  }
}
const $addModal = document.getElementById('addModal');
const $detailModal = document.getElementById('detailModal');
const $pinModal = document.getElementById('pinModal');
const $syncModal = document.getElementById('syncModal');
const $syncKeyInput = document.getElementById('syncKeyInput');
const $syncKeyError = document.getElementById('syncKeyError');
const $btnSyncKey = document.getElementById('btnSyncKey');
const $btnEmptySyncKey = document.getElementById('btnEmptySyncKey');
const $btnSyncShare = document.getElementById('btnSyncShare');
const $btnSyncCopyUrl = document.getElementById('btnSyncCopyUrl');
const $searchInput = document.getElementById('searchInput');
const $searchClear = document.getElementById('searchClear');
const $searchResults = document.getElementById('searchResults');
const $serviceSelect = document.getElementById('serviceSelect');
const $selectedTitle = document.getElementById('selectedTitle');
const $serviceGrid = document.getElementById('serviceGrid');
const $btnSave = document.getElementById('btnSave');

// ---- A11y: Overlay-Fokus-Management (Focus-Trap + inert + Fokus-Restore) ----
let lastFocused = null;
const _trapHandlers = new WeakMap(); // overlayEl -> keydown handler (for clean removal)
const _overlayFocusMap = new WeakMap(); // overlayEl -> opener element
const _overlayFocusTimers = new WeakMap(); // overlayEl -> setTimeout handle

function resetOverlayScroll(overlayEl) {
  if (!overlayEl) return;
  overlayEl.scrollTop = 0;
  if (typeof overlayEl.querySelector === 'function') {
    const $inner = overlayEl.querySelector('.modal');
    if ($inner) $inner.scrollTop = 0;
  }
}

// Overlay oeffnen: Hintergrund inert, Trap-Listener registrieren, Fokus setzen.
function openOverlay(overlayEl, focusTarget){
  const opener = document.activeElement;
  lastFocused = opener;
  if (overlayEl) {
    _overlayFocusMap.set(overlayEl, opener);
    const prevTimer = _overlayFocusTimers.get(overlayEl);
    if (prevTimer) clearTimeout(prevTimer);
  }
  setBackgroundInert(true);
  const handler = (e) => trapTab(e, overlayEl);
  _trapHandlers.set(overlayEl, handler);
  overlayEl.addEventListener('keydown', handler);
  if(focusTarget) {
    const timer = setTimeout(() => {
      if (overlayEl) _overlayFocusTimers.delete(overlayEl);
      if (overlayEl && overlayEl.classList && !overlayEl.classList.contains('open')) return;
      try { focusTarget(); } catch(_){}
    }, 0);
    if (overlayEl) _overlayFocusTimers.set(overlayEl, timer);
  }
}

// Overlay schliessen: inert weg, Trap-Listener entfernen, Fokus zuruecksetzen.
// restoreFocus=false fuer Uebergaenge Overlay->Overlay (WL-23: Woche->Reader),
// sonst reisst die Rueckgabe den Fokus in das gerade geschlossene Overlay.
function closeOverlay(overlayEl, restoreFocus = true){
  setBackgroundInert(false);
  if (overlayEl) {
    const timer = _overlayFocusTimers.get(overlayEl);
    if (timer) {
      clearTimeout(timer);
      _overlayFocusTimers.delete(overlayEl);
    }
  }
  const handler = _trapHandlers.get(overlayEl);
  if(handler){ overlayEl.removeEventListener('keydown', handler); _trapHandlers.delete(overlayEl); }
  const opener = (overlayEl && _overlayFocusMap.get(overlayEl)) || lastFocused;
  if (overlayEl) _overlayFocusMap.delete(overlayEl);
  if(restoreFocus && opener && typeof opener.focus === 'function'){ opener.focus(); }
  lastFocused = null;
}

function setBackgroundInert(on){
  document.querySelectorAll('#app > header, #app > #sharedLinkBanner, #app > #pillRow, #app > #discoverView, #app > #liveView, #app > #tonightFocusSection, #app > #weekStripSection, #app > #shortlistSection, #app > #listWorkspace, #app > #watchlist, #app > #seenSection, #app > #miniActiveBar, #app > #scrollTopBtn, #app > #mobileJumpPill, #app > #mobileBottomDock').forEach(el => { if(on) el.setAttribute('inert',''); else el.removeAttribute('inert'); });
}

function focusables(root){
  return [...root.querySelectorAll('a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(el => el.offsetParent !== null || el === document.activeElement);
}

function trapTab(e, root){
  if(e.key !== 'Tab') return;
  const f = focusables(root); if(!f.length) return;
  const first = f[0], last = f[f.length-1];
  if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
  else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
}

// ---- Init ----
async function init() {
  applyTheme();
  applyListDensity();
  registerServiceWorker();
  setupOfflineAndInstallUi();
  loadItemsLocal();
  loadFamilyOverlapLocal();
  updateSyncKeyUi();
  firstSyncPending = SYNC_ENABLED && items.length === 0;
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
  bindEvents();
  // WL-41: Magazin, Live-TV & Familien-Schnittmenge parallel holen (unabhaengig von der Liste)
  const magazineReady = fetchMagazine();
  const liveTvReady = fetchLiveTv();
  fetchFamilyOverlap();
  // Fremden Listen-Link (?key=/#sync=), ?add= und ?share= sofort verarbeiten, nicht erst nach Netzwerk-Pull
  const autoAdd = getAutoAddParams();
  const shareParams = (!(autoAdd.tmdbId && autoAdd.mediaType)) ? getShareParams() : null;
  if (pendingSharedSyncKey) {
    promptSharedKeySwitch(pendingSharedSyncKey);
    // Kombinierte URL ?key=B&add=...: #sharedLinkBanner nicht ueberschreiben; ?add= bleibt sauber entfernt.
    if (autoAdd.tmdbId && autoAdd.mediaType) cleanAutoAddParams();
  } else if (autoAdd.tmdbId && autoAdd.mediaType) {
    promptAutoAddConfirm(autoAdd.tmdbId, autoAdd.mediaType);
  } else if (shareParams) {
    handleSharedItemParam(shareParams);
  }
  // Sync from server (non-blocking)
  const pulled = await pullFromServer();
  if (typeof updateViewCounts === 'function') updateViewCounts();
  // WL-28: Neupruefung nur nach erfolgreichem Pull — sonst wuerde der Push der
  // Neupruefung den Server-Stand mit der alten lokalen Liste ueberschreiben.
  if (pulled) await resolveVorgemerkt();
  // Wochen-Magazin (WL-5; WL-23: Pille statt Teaser im Fluss)
  await magazineReady;
  renderMagazinePill();
  maybeAutoOpenMagazine();
}

function updateSyncKeyUi() {
  if ($btnSyncKey) {
    $btnSyncKey.classList.toggle('has-key', SYNC_ENABLED);
    $btnSyncKey.title = SYNC_ENABLED ? 'Listen-Link aktiv (klicken zum Verwalten)' : 'Noch keine Liste verbunden — Link einfügen';
  }
  if ($syncKeyMenuState) {
    $syncKeyMenuState.textContent = SYNC_ENABLED ? 'Aktiv' : 'Gerät verknüpfen';
  }
  if ($btnEmptySyncKey) {
    $btnEmptySyncKey.classList.toggle('hidden', SYNC_ENABLED);
  }
  if ($btnSyncShare) {
    $btnSyncShare.classList.toggle('hidden', !SYNC_ENABLED);
  }
  if ($btnSyncCopyUrl) {
    $btnSyncCopyUrl.classList.toggle('hidden', !SYNC_ENABLED);
  }
}

function setSyncGenConfirmOpen(open) {
  const $box = document.getElementById('syncGenConfirmBox');
  const $gen = document.getElementById('btnSyncGenerate');
  if ($box) $box.classList.toggle('hidden', !open);
  if ($gen) $gen.classList.toggle('hidden', open);
  if (open) {
    const $cancel = document.getElementById('btnSyncGenCancel');
    if ($cancel && typeof $cancel.focus === 'function') $cancel.focus();
  }
}

function openSyncModal() {
  if (!$syncModal) return;
  $syncKeyInput.value = SYNC_KEY || '';
  $syncKeyError.classList.add('hidden');
  setSyncGenConfirmOpen(false);
  updateSyncKeyUi();
  $syncModal.classList.add('open');
  resetOverlayScroll($syncModal);
  openOverlay($syncModal, () => $syncKeyInput.focus());
}

function closeSyncModal() {
  if (!$syncModal) return;
  setSyncGenConfirmOpen(false);
  $syncModal.classList.remove('open');
  closeOverlay($syncModal);
}

function restorePreviousSyncList(snapshot) {
  if (!snapshot || (!snapshot.key && !snapshot.unlinked)) return;
  syncSwitchEpoch++;
  syncRunId++;
  syncRunning = false;
  syncAgain = false;
  syncRetryBusy = false;
  clearTimeout(retryTimer);
  retryTimer = null;
  clearTimeout(syncSpinTimer);
  if (syncStatus === 'syncing') setSyncStatus('idle');
  resolveSyncWaiters(false);
  SYNC_KEY = snapshot.key || null;
  SYNC_ENABLED = Boolean(SYNC_KEY);
  lastSyncRev = snapshot.lastSyncRev || null;
  lastOverlapFetchAt = 0;
  items = Array.isArray(snapshot.items) ? snapshot.items.map((it) => ({ ...it })) : [];
  deletedItems = Array.isArray(snapshot.deletedItems) ? snapshot.deletedItems.map((it) => ({ ...it })) : [];
  magazine = snapshot.magazine || null;
  activeMagProvider = snapshot.activeMagProvider || 'all';
  if (snapshot.familyOverlap) {
    indexFamilyOverlap(snapshot.familyOverlap);
    lsSet(FAMILY_OVERLAP_KEY, JSON.stringify(snapshot.familyOverlap));
  } else {
    indexFamilyOverlap(null);
    lsRemove(FAMILY_OVERLAP_KEY);
  }
  if (tonightMood === 'shared' && familyOverlapMap.size === 0) tonightMood = 'all';
  if (activeListOccasion === 'shared' && familyOverlapMap.size === 0) activeListOccasion = 'all';
  // Reihenfolge (Cross-Tab-Datenschutz): zuerst Daten & UNSENT_KEY fuer die
  // wiederhergestellte Liste schreiben, erst danach watchlist_sync_key umschalten,
  // damit kein zweiter Tab B-Eintraege unter Key A uebernimmt.
  lsSet(STORAGE_KEY, JSON.stringify(items));
  lsSet(DELETED_KEY, JSON.stringify(deletedItems));
  if (snapshot.unsent != null) lsSet(UNSENT_KEY, snapshot.unsent);
  else lsRemove(UNSENT_KEY);
  if (SYNC_KEY) lsSet('watchlist_sync_key', SYNC_KEY);
  else lsRemove('watchlist_sync_key');

  const params = new URLSearchParams(window.location.search);
  if (SYNC_KEY) params.set('key', SYNC_KEY);
  else params.delete('key');
  const nextQuery = params.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}`);

  syncProblem = snapshot.syncProblem || null;
  firstSyncPending = false;
  publishTabSyncEnvelope();
  renderSyncBanner();
  updateSyncKeyUi();
  renderFilterBar();
  renderWatchlist();
  renderMagazinePill();
  if (SYNC_ENABLED && snapshot.unsent === '1' && syncProblem !== 'auth' && syncProblem !== 'too_large') {
    retryIndex = 0;
    scheduleRetry();
  }
  showAutoAddToast('✓ Zurück zur alten Liste', 'success');
}

async function applySyncKey(rawInput, opts = {}) {
  const parsed = parseInputSyncKey(rawInput);
  if (!parsed || parsed.length < 32) {
    $syncKeyError.classList.remove('hidden');
    return;
  }
  $syncKeyError.classList.add('hidden');
  // WL-33: Wechsel auf einen anderen Schluessel (auch von unverbundener lokaler Liste!) —
  // die bisherige lokale Liste darf nicht in die neue Liste hineingemischt werden.
  const hadUnlinkedLocal = !SYNC_KEY && (items.length > 0 || deletedItems.length > 0 || hasStoredLocalItems());
  const switching = Boolean((SYNC_KEY && SYNC_KEY !== parsed) || hadUnlinkedLocal);
  const prevSnapshot = switching
    ? {
        key: SYNC_KEY || null,
        unlinked: !SYNC_KEY,
        lastSyncRev,
        items: items.map((it) => ({ ...it })),
        deletedItems: deletedItems.map((it) => ({ ...it })),
        magazine,
        activeMagProvider,
        familyOverlap: {
          memberCount: familyMemberCount,
          overlaps: familyOverlaps.map((o) => ({ ...o, others: Array.isArray(o.others) ? [...o.others] : [] })),
          sharedPicks: familySharedPicks.map((p) => ({ ...p, others: Array.isArray(p.others) ? [...p.others] : [] })),
        },
        syncProblem,
        unsent: lsGet(UNSENT_KEY),
      }
    : null;
  if (switching) {
    syncSwitchEpoch++;
    syncRunId++;
    syncRunning = false;
    syncAgain = false;
    syncRetryBusy = false;
    lastSyncRev = null;
    lastOverlapFetchAt = 0;
    clearTimeout(retryTimer);
    retryTimer = null;
    clearTimeout(syncSpinTimer);
    if (syncStatus === 'syncing') setSyncStatus('idle');
    resolveSyncWaiters(false);
    items = [];
    deletedItems = [];
    magazine = null;
    activeMagProvider = 'all';
    indexFamilyOverlap(null);
    lsRemove(FAMILY_OVERLAP_KEY);
    if (tonightMood === 'shared') tonightMood = 'all';
    if (activeListOccasion === 'shared') activeListOccasion = 'all';
    lsRemove(UNSENT_KEY);
    saveItemsLocal({ publish: false });
  }
  SYNC_KEY = parsed;
  SYNC_ENABLED = true;
  lsSet('watchlist_sync_key', SYNC_KEY);
  if (switching) publishTabSyncEnvelope();

  const params = new URLSearchParams(window.location.search);
  params.set('key', SYNC_KEY);
  window.history.replaceState({}, '', `${window.location.pathname}?${params.toString()}`);

  updateSyncKeyUi();
  closeSyncModal();
  syncProblem = null;
  renderSyncBanner();
  firstSyncPending = items.length === 0;
  renderWatchlist();
  showAutoAddToast(opts.fromGenerate ? 'Neue leere Liste wird angelegt…' : 'Liste wird geladen…', 'loading');

  if (prevSnapshot) {
    const undoMsg = opts.fromGenerate
      ? 'Neue leere Liste aktiv.'
      : 'Zu einer anderen Liste gewechselt.';
    showUndoBar(undoMsg, () => restorePreviousSyncList(prevSnapshot), {
      buttonLabel: 'Zurück zur alten Liste',
      durationMs: 12000,
      wrap: true,
    });
  }

  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  let pulled = false;
  if (syncRunning) {
    syncAgain = true;
    pulled = await waitForActiveSync();
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    if (!pulled && !syncRunning) {
      pulled = await pullFromServer();
    }
  } else {
    pulled = await pullFromServer();
  }
  if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
  if (pulled) {
    await resolveVorgemerkt();
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    await fetchMagazine();
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    fetchFamilyOverlap();
    renderMagazinePill();
    showAutoAddToast(`✓ Liste geladen (${items.length} Titel)`, 'success');
  } else if (syncRunning) {
    showAutoAddToast('Abgleich läuft noch…', 'info');
  } else {
    showAutoAddToast('Die Liste ließ sich nicht laden. Stimmt der Link?', 'error');
  }
}

// ---- Auto-Add via URL ----
function getAutoAddParams() {
  const params = new URLSearchParams(window.location.search);
  const add = params.get('add');
  const type = params.get('type');
  return {
    tmdbId: add ? parseInt(add, 10) : null,
    mediaType: type || null,
  };
}

async function handleAutoAdd(tmdbId, mediaType) {
  // Already on watchlist?
  const existing = items.find(i => i.tmdbId === tmdbId && i.type === mediaType);
  if (existing) {
    showAutoAddToast(`„${existing.title}" ist bereits auf deiner Watchlist`, 'info');
    cleanAutoAddParams();
    return;
  }

  showAutoAddToast('Wird hinzugefügt…', 'loading');

  try {
    // Fetch TMDB details
    const detailRes = await fetchT(`${WORKER_BASE}/tmdb/details?type=${encodeURIComponent(mediaType)}&id=${encodeURIComponent(tmdbId)}`, { headers: { 'X-API-Key': SYNC_KEY } });
    if (!detailRes.ok) throw new Error(`TMDB ${detailRes.status}`);
    const detail = await detailRes.json();

    // Fetch providers
    const providers = (await fetchProviders(tmdbId, mediaType, detail.title || detail.name)) || { ...EMPTY_PROVIDERS };

    // Build result object (same shape as search results)
    const result = {
      id: tmdbId,
      title: detail.title || detail.name,
      name: detail.name,
      media_type: mediaType,
      poster_path: detail.poster_path,
      backdrop_path: detail.backdrop_path,
      overview: detail.overview || '',
      vote_average: detail.vote_average,
      release_date: detail.release_date,
      first_air_date: detail.first_air_date,
    };

    // WL-28: nur der beste Anbieter ohne Zusatzkosten; nur leihbar → vorgemerkt
    const serviceId = providers.flat[0] || null;

    if (!serviceId) {
      // No provider yet (upcoming title) — bookmark as "vorgemerkt" instead of
      // failing. It auto-promotes to a service once one becomes available.
      const added = addVorgemerkt({
        tmdbId,
        title: getTitle(result),
        year: (result.release_date || result.first_air_date || '').slice(0, 4),
        type: mediaType,
        poster: result.poster_path,
        backdrop: result.backdrop_path,
        overview: result.overview,
        rating: result.vote_average,
        releaseDate: result.release_date || result.first_air_date || null,
        providers,
      });
      showAutoAddToast(`„${getTitle(result)}" ${added ? 'vorgemerkt' : 'ist bereits auf deiner Watchlist'}`, added ? 'success' : 'info');
      cleanAutoAddParams();
      return;
    }

    // Set state and add
    selectedTmdb = result;
    selectedService = serviceId;
    availableServices = providers;
    addItem();

    const svc = SERVICES.find(s => s.id === serviceId);
    showAutoAddToast(`✓ „${getTitle(result)}" hinzugefügt (${(svc && svc.name) || serviceId})`, 'success');
  } catch (err) {
    console.error('Auto-add error:', err);
    showAutoAddToast('Fehler beim Hinzufügen', 'error');
  }

  cleanAutoAddParams();
}

function showCopyConfirmPill(message) {
  let pill = document.getElementById('copyConfirmPill');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'copyConfirmPill';
    pill.className = 'copy-confirm-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');

    const text = document.createElement('span');
    text.className = 'copy-confirm-pill-text';
    pill.appendChild(text);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'copy-confirm-pill-close';
    closeBtn.setAttribute('aria-label', 'Hinweis schließen');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      pill.classList.remove('open');
      if (pill._timer) {
        clearTimeout(pill._timer);
        pill._timer = null;
      }
    });
    pill.appendChild(closeBtn);
    document.body.appendChild(pill);
  }
  const textEl = pill.querySelector('.copy-confirm-pill-text');
  if (textEl) textEl.textContent = message;
  pill.classList.add('open');
  if (pill._timer) clearTimeout(pill._timer);
  pill._timer = setTimeout(() => {
    pill.classList.remove('open');
    pill._timer = null;
  }, 4000);
}

function showAutoAddToast(message, type) {
  let toast = document.getElementById('autoAddToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'autoAddToast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    Object.assign(toast.style, {
      position: 'fixed', top: '20px', left: '50%', transform: 'translateX(-50%)',
      padding: '14px 24px', borderRadius: '12px', fontSize: '15px', fontWeight: '500',
      zIndex: '9999', color: '#fff', textAlign: 'center', maxWidth: '90vw',
      boxShadow: '0 4px 20px rgba(0,0,0,0.4)', transition: 'opacity 0.3s',
    });
    document.body.appendChild(toast);
  }
  // WL-18: dunklere Status-BG, damit der weisse Text WCAG-AA (>=4.5:1) erreicht.
  // success #15803d 5.0:1 · info #1565c0 5.8:1 · error #c62828 5.6:1 · loading #555 7.1:1.
  const colors = { loading: '#555', success: '#15803d', error: '#c62828', info: '#1565c0' };
  toast.style.background = colors[type] || '#555';
  toast.textContent = message;
  toast.style.opacity = '1';
  toast.style.display = 'block';

  if (type !== 'loading') {
    setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => { toast.style.display = 'none'; }, 300); }, 3500);
  }
}

// WL-37: Rueckgaengig-Leiste unten, nur nach "Entfernen" und "Geschaut".
// Eine Leiste zugleich; eine neue ersetzt die alte, ohne deren Aktion zu
// widerrufen. Laeuft nach UNDO_BAR_MS aus.
const UNDO_BAR_MS = 6000;
let undoBarTimer = null;

function hideUndoBar() {
  clearTimeout(undoBarTimer);
  undoBarTimer = null;
  const bar = document.getElementById('undoBar');
  if (bar) bar.remove();
}

function showUndoBar(message, onUndo, options = {}) {
  hideUndoBar();
  const bar = document.createElement('div');
  bar.id = 'undoBar';
  bar.className = options.wrap ? 'undo-bar undo-bar--wrap' : 'undo-bar';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  const text = document.createElement('span');
  text.className = 'undo-bar-text';
  text.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'undo-bar-btn';
  btn.textContent = options.buttonLabel || 'Rückgängig';
  btn.addEventListener('click', () => {
    hideUndoBar();
    onUndo();
  });
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'undo-bar-close';
  closeBtn.setAttribute('aria-label', 'Hinweis schließen');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', hideUndoBar);
  bar.append(text, btn, closeBtn);
  document.body.appendChild(bar);
  const ms = Number(options.durationMs) > 0 ? Number(options.durationMs) : UNDO_BAR_MS;
  undoBarTimer = setTimeout(hideUndoBar, ms);
}

function cleanUrlSyncKeyParams() {
  if (typeof window === 'undefined' || !window.history || !window.location) return;
  const params = new URLSearchParams(window.location.search);
  params.delete('key');
  const rawHash = window.location.hash || '';
  let cleanHash = '';
  if (rawHash.startsWith('#')) {
    const keptParts = rawHash.slice(1).split('&').filter((part) => part && !/^sync=/.test(part));
    cleanHash = keptParts.length > 0 ? `#${keptParts.join('&')}` : '';
  }
  const nextQuery = params.toString();
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${cleanHash}`;
  window.history.replaceState({}, '', nextUrl);
}

function getOrCreateSharedLinkBanner() {
  let banner = document.getElementById('sharedLinkBanner');
  if (banner) return banner;
  banner = document.createElement('div');
  banner.id = 'sharedLinkBanner';
  banner.className = 'shared-link-banner hidden';
  banner.setAttribute('role', 'alertdialog');
  banner.setAttribute('aria-label', 'Link-Hinweis');
  banner.setAttribute('aria-live', 'assertive');
  const header = document.querySelector && document.querySelector('.header');
  if (header && header.parentNode && typeof header.parentNode.insertBefore === 'function') {
    header.parentNode.insertBefore(banner, header.nextSibling);
  } else if (document.body && typeof document.body.appendChild === 'function') {
    document.body.appendChild(banner);
  }
  return banner;
}

function hideSharedLinkBanner() {
  const banner = document.getElementById('sharedLinkBanner');
  if (banner) banner.classList.add('hidden');
}

function promptSharedKeySwitch(newKey) {
  cleanUrlSyncKeyParams();
  if (!newKey || newKey.length < 32) {
    pendingSharedSyncKey = null;
    showAutoAddToast('Der geteilte Listen-Link ist ungültig.', 'error');
    return;
  }
  const banner = getOrCreateSharedLinkBanner();
  while (banner.firstChild) banner.removeChild(banner.firstChild);
  banner.setAttribute('aria-label', 'Geteilter Listen-Link');
  banner.classList.remove('hidden');

  const msg = document.createElement('p');
  msg.className = 'shared-link-text';
  msg.textContent = 'Ein Link zu einer anderen Watchlist wurde geöffnet. Deine aktuelle Liste bleibt getrennt und wird nicht gemischt.';

  const actions = document.createElement('div');
  actions.className = 'shared-link-actions';

  const keepBtn = document.createElement('button');
  keepBtn.type = 'button';
  keepBtn.className = 'shared-link-btn shared-link-keep';
  keepBtn.textContent = 'Meine Liste behalten';
  keepBtn.addEventListener('click', () => {
    pendingSharedSyncKey = null;
    hideSharedLinkBanner();
  });

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'shared-link-btn shared-link-open';
  openBtn.textContent = 'Andere Liste öffnen';
  openBtn.addEventListener('click', () => {
    const keyToOpen = pendingSharedSyncKey;
    pendingSharedSyncKey = null;
    hideSharedLinkBanner();
    if (keyToOpen) applySyncKey(keyToOpen);
  });

  actions.append(keepBtn, openBtn);
  banner.append(msg, actions);
  if (typeof keepBtn.focus === 'function') keepBtn.focus();
}

function promptAutoAddConfirm(tmdbId, mediaType) {
  cleanAutoAddParams();
  if (!tmdbId || (mediaType !== 'movie' && mediaType !== 'tv')) return;
  if (!SYNC_ENABLED) {
    showAutoAddToast('Verbinde zuerst eine Liste, um Titel aus einem Link hinzuzufügen.', 'info');
    return;
  }
  const banner = getOrCreateSharedLinkBanner();
  while (banner.firstChild) banner.removeChild(banner.firstChild);
  banner.setAttribute('aria-label', 'Titel hinzufügen bestätigen');
  banner.classList.remove('hidden');

  const msg = document.createElement('p');
  msg.className = 'shared-link-text';
  msg.textContent = `${mediaType === 'tv' ? 'Diese geteilte Serie' : 'Diesen geteilten Film'} zur Watchlist hinzufügen?`;

  const actions = document.createElement('div');
  actions.className = 'shared-link-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'shared-link-btn shared-link-keep';
  cancelBtn.textContent = 'Abbrechen';
  cancelBtn.addEventListener('click', hideSharedLinkBanner);

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'shared-link-btn shared-link-open';
  addBtn.textContent = 'Hinzufügen';
  addBtn.addEventListener('click', () => {
    hideSharedLinkBanner();
    handleAutoAdd(tmdbId, mediaType);
  });

  actions.append(cancelBtn, addBtn);
  banner.append(msg, actions);
  if (typeof cancelBtn.focus === 'function') cancelBtn.focus();
}

function cleanAutoAddParams() {
  const params = new URLSearchParams(window.location.search);
  params.delete('add');
  params.delete('type');
  const nextQuery = params.toString();
  const newUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
  window.history.replaceState({}, '', newUrl);
}

// ---- Weiterleiten & Teilen (?share=<movie|tv>:<tmdbId>[&yt=...][&t=...][&send=1]) ----
let sharedPreviewEntry = null;

function buildSharePayload({ title, year, type, tmdbId, serviceLabel, trailerKey }) {
  const mediaType = type === 'tv' ? 'tv' : 'movie';
  const cleanKey = typeof trailerKey === 'string' && /^[A-Za-z0-9_-]{6,}$/.test(trailerKey.trim())
    ? trailerKey.trim()
    : '';
  const trailerUrl = cleanKey
    ? `https://youtu.be/${encodeURIComponent(cleanKey)}`
    : youtubeSearchUrl(title, year);
  const origin = typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'https://escholly-ship-it.github.io';
  const pathname = typeof window !== 'undefined' && window.location && window.location.pathname
    ? window.location.pathname
    : '/watchlist/';
  const baseUrl = `${origin}${pathname}`;
  const shareUrl = tmdbId
    ? `${baseUrl}?share=${encodeURIComponent(`${mediaType}:${tmdbId}`)}`
    : baseUrl;
  const metaParts = [];
  if (year) metaParts.push(year);
  if (serviceLabel) metaParts.push(serviceLabel);
  const header = `🎬 ${title || 'Watchlist-Tipp'}${metaParts.length ? ` (${metaParts.join(' · ')})` : ''}`;
  const text = `${header}\nTrailer: ${trailerUrl}\nWatchlist: ${shareUrl}`;
  return { title: title || 'Watchlist-Tipp', trailerUrl, shareUrl, text };
}

async function shareWatchlistContent({ title, year, type, tmdbId, serviceLabel, trailerKey }) {
  const resolvedKey = (!trailerKey && tmdbId)
    ? await resolveTrailerKey(type === 'tv' ? 'tv' : 'movie', tmdbId, null)
    : trailerKey;
  const payload = buildSharePayload({
    title,
    year,
    type,
    tmdbId,
    serviceLabel,
    trailerKey: resolvedKey || null,
  });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: payload.title, text: payload.text });
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
    }
  }
  copyTextToClipboard(payload.text);
  showAutoAddToast('✓ Trailer- & Watchlist-Link für iMessage kopiert', 'success');
  return true;
}

function getShareParams() {
  if (typeof window === 'undefined' || !window.location) return null;
  const params = new URLSearchParams(window.location.search);
  const rawShare = (params.get('share') || '').trim();
  if (!rawShare) return null;
  const m = rawShare.match(/^(movie|tv)[:_](\d+)$/i);
  if (!m) return null;
  const yt = (params.get('yt') || '').trim();
  const title = (params.get('t') || '').trim();
  const sendMode = params.get('send') === '1' || params.get('send') === 'true';
  return {
    mediaType: m[1].toLowerCase(),
    tmdbId: parseInt(m[2], 10),
    ytKey: /^[A-Za-z0-9_-]{6,}$/.test(yt) ? yt : null,
    shareTitle: title || null,
    sendMode,
  };
}

function cleanShareParams() {
  if (typeof window === 'undefined' || !window.history || !window.location) return;
  const params = new URLSearchParams(window.location.search);
  params.delete('share');
  params.delete('yt');
  params.delete('t');
  params.delete('send');
  const newUrl = params.toString()
    ? `${window.location.pathname}?${params.toString()}`
    : window.location.pathname;
  window.history.replaceState({}, '', newUrl);
}

async function handleSharedItemParam(shareParams) {
  cleanShareParams();
  if (!shareParams || !shareParams.tmdbId) return;
  const { mediaType, tmdbId, ytKey, shareTitle, sendMode } = shareParams;
  const existing = items.find((i) => Number(i.tmdbId) === tmdbId && i.type === mediaType);
  if (existing) {
    openDetail(existing);
    if (sendMode) {
      showAutoAddToast(`„${existing.title}" bereit — tippe auf ↗ Teilen für iMessage`, 'info');
    }
    return;
  }

  const cachedMag = magazineItems().find((it) => Number(it.tmdb_id) === tmdbId && it.type === mediaType) || null;
  let detail = null;
  let resolvedProviders = { flat: cachedMag && Array.isArray(cachedMag.providers_app) ? cachedMag.providers_app : [] };
  if (SYNC_ENABLED && !cachedMag) {
    try {
      const detailRes = await fetchT(
        `${WORKER_BASE}/tmdb/details?type=${encodeURIComponent(mediaType)}&id=${encodeURIComponent(tmdbId)}&videos=1`,
        { headers: { 'X-API-Key': SYNC_KEY } },
      );
      if (detailRes.ok) detail = await detailRes.json();
      const prov = await fetchProviders(tmdbId, mediaType, (detail && (detail.title || detail.name)) || shareTitle || '');
      if (prov) resolvedProviders = prov;
    } catch { /* Graceful fallback below */ }
  }

  const vids = detail && detail.videos && detail.videos.results;
  let autoYt = ytKey || (cachedMag && cachedMag.trailer_key) || null;
  if (!autoYt && Array.isArray(vids)) {
    const picked = vids.find((v) => v.site === 'YouTube' && /trailer|teaser/i.test(v.type || ''))
      || vids.find((v) => v.site === 'YouTube');
    if (picked && picked.key) autoYt = picked.key;
  }

  const resolvedTitle = (detail && (detail.title || detail.name)) || (cachedMag && cachedMag.title) || shareTitle || 'Empfohlener Titel';
  const year = ((detail && (detail.release_date || detail.first_air_date)) || (cachedMag && cachedMag.year) || '').slice(0, 4);
  const key = (cachedMag && cachedMag.key) || `${mediaType}_${tmdbId}`;
  sharedPreviewEntry = {
    ...(cachedMag || {}),
    key,
    tmdb_id: tmdbId,
    type: mediaType,
    title: resolvedTitle,
    year,
    overview: (detail && detail.overview) || (cachedMag && cachedMag.overview) || '',
    poster_path: (detail && detail.poster_path) || (cachedMag && cachedMag.poster_path) || null,
    backdrop_path: (detail && detail.backdrop_path) || (cachedMag && cachedMag.backdrop_path) || null,
    rating: (detail && detail.vote_average) ? Math.round(detail.vote_average * 10) / 10 : ((cachedMag && cachedMag.rating) || null),
    runtime: (detail && detail.runtime) || (detail && Array.isArray(detail.episode_run_time) ? detail.episode_run_time[0] : null) || (cachedMag && cachedMag.runtime) || null,
    genres: (detail && Array.isArray(detail.genres)) ? detail.genres.map((g) => g.name).filter(Boolean) : ((cachedMag && cachedMag.genres) || []),
    providers_app: Array.isArray(resolvedProviders.flat) ? resolvedProviders.flat : [],
    _resolvedProviders: (resolvedProviders && resolvedProviders.checkedAt) ? resolvedProviders : null,
    trailer_key: autoYt || null,
    tagline: (detail && detail.tagline) || (cachedMag && cachedMag.tagline) || '',
    reason: sendMode ? 'Vom Philips TV zum Weiterleiten geöffnet' : (!SYNC_ENABLED ? 'Geteilte Empfehlung — verbinde eine Liste zum Synchronisieren' : ((cachedMag && cachedMag.reason) || 'Über Link geteilte Watchlist-Empfehlung')),
    _fromShareSend: !!sendMode,
    _section: 'shared',
  };
  openMagazineItemDetail(key);
}

// ---- Storage (Local) ----
function loadItemsLocal() {
  try {
    const data = lsGet(STORAGE_KEY);
    items = data ? JSON.parse(data) : [];
    deletedItems = JSON.parse(lsGet(DELETED_KEY) || '[]');
    // Migrate old 'joyne' -> 'joyn'
    items.forEach(item => {
      if (item.serviceId === 'joyne') item.serviceId = 'joyn';
      if (item.providers) {
        item.providers.flat = Array.isArray(item.providers.flat) ? item.providers.flat.map(id => id === 'joyne' ? 'joyn' : id) : [];
      }
    });
  } catch {
    items = [];
    deletedItems = [];
  }
}

const TAB_SYNC_KEY = 'watchlist_tab_sync_v1';

function isStorageKeyOwner() {
  if (!SYNC_ENABLED) return true;
  const storedKey = lsGet('watchlist_sync_key');
  return !storedKey || storedKey === SYNC_KEY;
}

function publishTabSyncEnvelope() {
  if (!isStorageKeyOwner()) return false;
  try {
    lsSet(TAB_SYNC_KEY, JSON.stringify({
      key: SYNC_KEY || '',
      items,
      deleted: deletedItems,
      familyOverlap: {
        memberCount: familyMemberCount,
        overlaps: familyOverlaps,
        sharedPicks: familySharedPicks,
      },
      unsent: lsGet(UNSENT_KEY),
      ts: Date.now(),
    }));
    return true;
  } catch (_) {
    return false;
  }
}

function syncFromOtherTabKey(nextKeyArg, env) {
  const nextKey = nextKeyArg || lsGet('watchlist_sync_key');
  if (!nextKey || nextKey.length < 32 || nextKey === SYNC_KEY) return;
  syncSwitchEpoch++;
  syncRunId++;
  syncRunning = false;
  syncAgain = false;
  syncRetryBusy = false;
  clearTimeout(retryTimer);
  retryTimer = null;
  clearTimeout(syncSpinTimer);
  if (syncStatus === 'syncing') setSyncStatus('idle');
  resolveSyncWaiters(false);
  SYNC_KEY = nextKey;
  SYNC_ENABLED = true;
  lastSyncRev = null;
  lastOverlapFetchAt = 0;
  items = [];
  deletedItems = [];
  magazine = null;
  activeMagProvider = 'all';
  indexFamilyOverlap(null);
  if (tonightMood === 'shared') tonightMood = 'all';
  if (activeListOccasion === 'shared') activeListOccasion = 'all';
  // Datenschutz: Nur Daten aus demselben atomaren Umschlag uebernehmen —
  // niemals lose Legacy-Keys aus localStorage, die noch zur alten Liste gehoeren koennten.
  if (env && env.key === nextKey) {
    if (Array.isArray(env.items)) items = env.items.map((it) => ({ ...it }));
    if (Array.isArray(env.deleted)) deletedItems = env.deleted.map((it) => ({ ...it }));
    if (env.familyOverlap) indexFamilyOverlap(env.familyOverlap);
  }
  if (typeof window !== 'undefined' && window.history && window.location) {
    const params = new URLSearchParams(window.location.search);
    params.set('key', SYNC_KEY);
    window.history.replaceState({}, '', `${window.location.pathname}?${params.toString()}`);
  }
  syncProblem = null;
  renderSyncBanner();
  updateSyncKeyUi();
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
  renderMagazinePill();
  showAutoAddToast('In einem anderen Tab wurde die Liste gewechselt.', 'info');
  pullFromServer();
  fetchFamilyOverlap();
}

function saveItemsLocal(opts = {}) {
  // Multi-Tab-Schutz: Wenn ein anderer Tab den Sync-Schluessel gewechselt hat,
  // duerfen veraltete Tabs dessen localStorage nicht ueberschreiben.
  if (!isStorageKeyOwner()) return false;
  lsSet(STORAGE_KEY, JSON.stringify(items));
  lsSet(DELETED_KEY, JSON.stringify(deletedItems));
  if (opts.publish !== false) publishTabSyncEnvelope();
  return true;
}

// ---- Sync ----
// WL-40: Fehlerhinweis als Banner unter der Kopfzeile. syncProblem ist null,
// 'fail' (Abgleich fehlgeschlagen) oder 'auth' (Worker: 401, Schluessel nicht
// freigeschaltet). Offline sagt das schon der Offline-Streifen.
let syncProblem = null;
let syncRetryBusy = false;
let firstSyncPending = false;
let syncSpinTimer = null;
let syncSpinShown = false;
let syncWaiters = [];

function resolveSyncWaiters(ok) {
  if (!syncWaiters.length) return;
  const list = syncWaiters.splice(0, syncWaiters.length);
  for (let i = 0; i < list.length; i++) {
    try { list[i](!!ok); } catch (_) {}
  }
}

function waitForActiveSync() {
  if (!syncRunning) return Promise.resolve(!syncProblem);
  return new Promise((resolve) => {
    syncWaiters.push(resolve);
  });
}

function setSyncRetryBusy(busy) {
  syncRetryBusy = !!busy;
  renderSyncBanner();
}

function renderSyncBanner() {
  const el = document.getElementById('syncBanner');
  if (!el) return;
  const show = (!!syncProblem || syncRetryBusy) && SYNC_ENABLED && navigator.onLine !== false;
  const btnEl = document.getElementById('syncBannerBtn');
  if (btnEl) {
    btnEl.disabled = syncRetryBusy;
    btnEl.setAttribute('aria-busy', syncRetryBusy ? 'true' : 'false');
  }
  if (show) {
    const auth = syncProblem === 'auth';
    const tooLarge = syncProblem === 'too_large';
    const textEl = document.getElementById('syncBannerText');
    if (textEl) {
      if (syncRetryBusy) textEl.textContent = 'Synchronisiere…';
      else if (auth) textEl.textContent = 'Schlüssel nicht aktiv';
      else if (tooLarge) textEl.textContent = 'Liste zu groß zum Synchronisieren';
      else textEl.textContent = 'Nicht synchron';
    }
    if (btnEl) {
      if (syncRetryBusy) btnEl.textContent = 'Lädt…';
      else if (auth) btnEl.textContent = 'Link prüfen';
      else btnEl.textContent = 'Erneut versuchen';
    }
    el.classList.toggle('auth', auth || tooLarge);
  }
  el.classList.toggle('hidden', !show);
}

function endFirstSync() {
  if (!firstSyncPending) return;
  firstSyncPending = false;
  renderWatchlist();
}

function setSyncStatus(status) {
  syncStatus = status;
  const el = document.getElementById('syncIndicator');
  if (!el) return;
  el.className = 'sync-indicator ' + (status === 'error' ? 'idle' : status);
  // Fehler zeigt der Banner mit Text; das Kopf-Zeichen bleibt aus.
  el.textContent = { idle: '', syncing: '↻', synced: '✓', error: '' }[status] || '';
  if (status === 'synced') {
    setTimeout(() => { if (syncStatus === 'synced') setSyncStatus('idle'); }, 2000);
  }
}

// WL-33: Jeder Sync liest erst den Server-Stand, fuehrt je Titel zusammen
// (sync-merge.js) und schreibt nur dann zurueck, wenn sich etwas
// unterscheidet oder lokal etwas ungesendet ist. Ungesendetes bleibt in
// localStorage markiert und wird nach 5 s, 30 s und 2 min sowie bei
// "online", beim Wieder-Sichtbarwerden und beim App-Start nachgesendet.
const RETRY_DELAYS_MS = [5000, 30000, 120000];
let syncRunning = false;
let syncAgain = false;
let retryTimer = null;
let retryIndex = 0;
let localChangeSeq = 0;
let syncSwitchEpoch = 0;
let syncRunId = 0;

function hasMerge() {
  return typeof SyncMerge !== 'undefined';
}

function hasUnsent() {
  return lsGet(UNSENT_KEY) === '1';
}

function allLocalItems() {
  return items.concat(deletedItems);
}

// Uebernimmt das Ergebnis, behaelt aber die vorhandenen Objekte: offene
// Ansichten (Detail-Modal) halten Referenzen auf sie.
function applyMerged(merged, opts = {}) {
  const byId = new Map(allLocalItems().map(it => [String(it.id), it]));
  const reused = merged.map(m => {
    const o = byId.get(String(m.id));
    if (!o) return m;
    for (const k of Object.keys(o)) if (!(k in m)) delete o[k];
    return Object.assign(o, m);
  });
  const { live, deleted } = SyncMerge.splitItems(reused);
  items = live;
  deletedItems = deleted;
  if (opts.persist !== false) saveItemsLocal();
}

function scheduleRetry() {
  if (retryTimer || retryIndex >= RETRY_DELAYS_MS.length) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    syncWithServer();
  }, RETRY_DELAYS_MS[retryIndex++]);
}

function isNonRetryableSyncStatus(status) {
  return status === 401 || status === 403 || status === 413;
}

let lastSyncRev = null;
let lastOverlapFetchAt = 0;

// true = Server-Stand gelesen und zusammengefuehrt; false = Fehler.
async function syncWithServer() {
  if (!SYNC_ENABLED) return false;
  if (!isStorageKeyOwner()) {
    syncFromOtherTabKey();
    return false;
  }
  if (!hasMerge()) {
    // Alte index.html aus dem Cache ohne sync-merge.js: lieber nicht syncen
    // als ersetzen. Lokale Aenderungen bleiben markiert.
    syncProblem = 'fail';
    setSyncStatus('error');
    renderSyncBanner();
    endFirstSync();
    return false;
  }
  if (syncRunning) { syncAgain = true; return false; }
  syncRunning = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  const myRun = ++syncRunId;
  const isStale = () => reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY || !isStorageKeyOwner();
  let pulled = false;
  try {
    // WL-40: Ladezeichen erst bei spuerbarer Dauer; kurzes Holen bleibt still.
    syncSpinShown = false;
    clearTimeout(syncSpinTimer);
    syncSpinTimer = setTimeout(() => { syncSpinShown = true; setSyncStatus('syncing'); }, 800);
    const res = await fetchT(SYNC_URL, { headers: { 'X-API-Key': reqKey }, cache: 'no-store' });
    if (isStale()) return false;
    if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
    const data = await res.json();
    if (isStale()) return false;
    if (data && typeof data.rev === 'string') lastSyncRev = data.rev;
    const remote = Array.isArray(data.items) ? data.items : [];

    const before = JSON.stringify(allLocalItems());
    applyMerged(SyncMerge.mergeItems(allLocalItems(), remote));
    pulled = true;
    const mergedChanged = JSON.stringify(allLocalItems()) !== before;
    if (mergedChanged) {
      renderFilterBar();
      renderShortlist();
      renderWatchlist();
    }
    lsSet('watchlist_last_sync', Date.now().toString());

    let pushedChanges = false;
    if (hasUnsent() || !SyncMerge.sameState(allLocalItems(), remote)) {
      const seq = localChangeSeq;
      const putBody = { items: allLocalItems() };
      if (lastSyncRev) putBody.baseRev = lastSyncRev;
      const put = await fetchT(SYNC_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': reqKey },
        body: JSON.stringify(putBody),
      });
      if (isStale()) return false;
      if (!put.ok) { const e = new Error(`HTTP ${put.status}`); e.status = put.status; throw e; }
      pushedChanges = true;
      const putData = (put && typeof put.json === 'function') ? await put.json().catch(() => null) : null;
      if (!isStale() && putData && typeof putData === 'object') {
        if (typeof putData.rev === 'string') lastSyncRev = putData.rev;
        if (Array.isArray(putData.items)) {
          const reconciled = SyncMerge.mergeItems(allLocalItems(), putData.items);
          if (!SyncMerge.sameState(allLocalItems(), reconciled)) {
            applyMerged(reconciled);
            renderFilterBar();
            renderShortlist();
            renderWatchlist();
          }
        }
      }
      // Aenderungen waehrend des Sendens bleiben ungesendet -> Folgelauf.
      if (seq === localChangeSeq) lsRemove(UNSENT_KEY);
      else syncAgain = true;
    }
    retryIndex = 0;
    const recovered = syncProblem !== null;
    syncProblem = null;
    renderSyncBanner();
    if (syncSpinShown || recovered) setSyncStatus('synced');
    else if (syncStatus === 'syncing') setSyncStatus('idle');
    if (pushedChanges || mergedChanged) maybeRefreshFamilyOverlap({ minIntervalMs: pushedChanges ? 0 : 15000 });
  } catch (err) {
    if (isStale()) return false;
    console.error('Sync error:', err);
    const status = err && Number(err.status);
    if (status === 401 || status === 403) syncProblem = 'auth';
    else if (status === 413) syncProblem = 'too_large';
    else syncProblem = 'fail';
    setSyncStatus('error');
    renderSyncBanner();
    // 401/403/413 heilen nicht von selbst: kein Wiederholen im Hintergrund.
    if (!isNonRetryableSyncStatus(status)) scheduleRetry();
  } finally {
    clearTimeout(syncSpinTimer);
    const wasThisRun = myRun === syncRunId;
    if (wasThisRun) syncRunning = false;
    const willRunAgain = !isStale() && syncAgain;
    if (!isStale()) endFirstSync();
    if (willRunAgain) {
      syncAgain = false;
      syncWithServer();
    } else if (wasThisRun) {
      syncRetryBusy = false;
      resolveSyncWaiters(pulled);
      if (!isStale()) renderSyncBanner();
    }
  }
  return pulled;
}

function pushToServer() {
  return syncWithServer();
}

function pullFromServer() {
  return syncWithServer();
}

function saveItems() {
  localChangeSeq++;
  if (!isStorageKeyOwner()) {
    syncFromOtherTabKey();
    return;
  }
  if (SYNC_ENABLED) lsSet(UNSENT_KEY, '1');
  saveItemsLocal();
  retryIndex = 0;
  syncWithServer(); // async, non-blocking
}

// ---- Shortlist Logic ----
function getShortlistItems() {
  return items
    .filter(i => i.shortlist != null)
    .sort((a, b) => a.shortlist - b.shortlist);
}

function touchItemField(item, field, now = Date.now()) {
  if (!item) return;
  item.updatedAt = now;
  item.fieldUpdatedAt = { ...(item.fieldUpdatedAt && typeof item.fieldUpdatedAt === 'object' ? item.fieldUpdatedAt : {}), [field]: now };
}

function addToShortlist(itemId) {
  const current = getShortlistItems();
  if (current.length >= SHORTLIST_MAX) return false;
  const item = items.find(i => i.id === itemId);
  if (!item || item.watched || item.shortlist != null) return false;
  item.shortlist = current.length;
  touchItemField(item, 'shortlist');
  saveItems();
  renderShortlist();
  return true;
}

function removeFromShortlist(itemId) {
  const item = items.find(i => i.id === itemId);
  if (!item || item.shortlist == null) return;
  item.shortlist = null;
  touchItemField(item, 'shortlist');
  // Re-index remaining positions
  reindexShortlist();
  saveItems();
  renderShortlist();
}

// WL-37: Rueckgaengig. Beide Wege schreiben den Titel mit frischem updatedAt
// zurueck, damit Last-write-wins (sync-merge.js) ihn auch auf anderen Geraeten
// gegen Marker bzw. Geschaut-Stand gewinnen laesst.
function restoreShortlistSlot(item, slot) {
  if (slot == null || item.watched) return;
  const free = getShortlistItems().filter(i => i !== item);
  if (free.length >= SHORTLIST_MAX) return;
  const bumpNow = Date.now();
  item.shortlist = Math.min(slot, free.length);
  item.updatedAt = Math.max(bumpNow, (Number(item.updatedAt) || 0) + 1);
  free.splice(item.shortlist, 0, item);
  free.forEach((it, idx) => {
    if (it.shortlist !== idx) {
      it.shortlist = idx;
      it.updatedAt = Math.max(bumpNow, (Number(it.updatedAt) || 0) + 1);
    }
  });
}

function undoRemove(snapshot, index) {
  if (items.some(i => String(i.id) === String(snapshot.id))) return;
  deletedItems = deletedItems.filter(i => String(i.id) !== String(snapshot.id));
  const restored = { ...snapshot, shortlist: null, updatedAt: Date.now() };
  delete restored.deleted;
  items.splice(Math.max(0, Math.min(index, items.length)), 0, restored);
  restoreShortlistSlot(restored, snapshot.shortlist);
  saveItems();
  renderShortlist();
  renderFilterBar();
  renderWatchlist();
}

function undoWatched(id, before) {
  const item = items.find(i => String(i.id) === String(id));
  if (!item) return;
  item.watched = before.watched;
  touchItemField(item, 'watched');
  restoreShortlistSlot(item, before.shortlist);
  saveItems();
  renderShortlist();
  renderWatchlist();
}

// WL-33: Positionswechsel ist eine Aenderung — ohne neues updatedAt wuerde
// der folgende Sync die alte Reihenfolge vom Server zurueckholen.
function reindexShortlist(list = getShortlistItems()) {
  const now = Date.now();
  list.forEach((it, idx) => {
    if (it.shortlist !== idx) { it.shortlist = idx; touchItemField(it, 'shortlist', now); }
  });
}

function reorderShortlist(fromIndex, toIndex) {
  const list = getShortlistItems();
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
  if (fromIndex >= list.length || toIndex >= list.length) return;
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  reindexShortlist(list);
  saveItems();
  renderShortlist();
}

function isOnShortlist(itemId) {
  const item = items.find(i => i.id === itemId);
  return item && item.shortlist != null;
}

function isShortlistFull() {
  return getShortlistItems().length >= SHORTLIST_MAX;
}

// ---- Render: Shortlist ----
function renderShortlist() {
  if (!$shortlistSection || !$shortlistTrack) return;
  const list = getShortlistItems();

  // Empty-State-Strategie (WL-17/REQ-P3-K): sekundaere Schienen (Shortlist,
  // Magazin-Teaser) blenden leer oder bei aktivem Filter komplett aus —
  // verhindert doppelte/ungefilterte Schienen unter gefilterter Liste.
  if (list.length === 0 || isListFiltered()) {
    $shortlistSection.classList.add('hidden');
    return;
  }

  $shortlistSection.classList.remove('hidden');
  $shortlistTrack.replaceChildren();

  list.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'shortlist-card';
    card.dataset.id = item.id;
    card.dataset.index = idx;
    card.draggable = true;

    const svc = SERVICES.find(s => s.id === item.serviceId);

    card.innerHTML = `
      ${item.poster
        ? `<img class="shortlist-poster" src="${tmdbPoster(item.poster, 'w185')}" srcset="${posterSrcset(item.poster)}" sizes="${POSTER_SIZES}" alt="${escAttr(item.title)}" loading="lazy">`
        : `<div class="shortlist-no-poster">🎬</div>`
      }
      ${svcMarkerHtml(svc)}
      <button class="shortlist-remove" aria-label="${escAttr(item.title)} entfernen">×</button>
      <div class="shortlist-overlay">
        <div class="shortlist-card-title">${esc(item.title)}</div>
      </div>
    `;

    // Remove button
    card.querySelector('.shortlist-remove').addEventListener('click', (e) => {
      e.stopPropagation();
      const prevSlot = item.shortlist;
      removeFromShortlist(item.id);
      renderWatchlist();
      if (inspectedItemId === item.id) openDetail(item);
      showUndoBar(`„${item.title}" von Shortlist entfernt`, () => {
        restoreShortlistSlot(item, prevSlot);
        saveItems();
        renderShortlist();
        renderWatchlist();
        if (inspectedItemId === item.id) openDetail(item);
      });
    });

    // Open detail on click
    card.addEventListener('click', (e) => {
      if (e.target.closest('.shortlist-remove')) return;
      openDetail(item);
    });

    $shortlistTrack.appendChild(card);
  });

  bindShortlistDragDrop();
}

// ---- Shortlist Drag & Drop ----
function bindShortlistDragDrop() {
  let dragIdx = null;
  let dragGhost = null;
  let touchStartX = 0;
  let touchStartY = 0;
  let isDragging = false;

  const cards = $shortlistTrack.querySelectorAll('.shortlist-card');

  cards.forEach(card => {
    // --- Desktop drag ---
    card.addEventListener('dragstart', (e) => {
      dragIdx = parseInt(card.dataset.index);
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      // Transparent drag image (we style via CSS)
      const img = new Image();
      img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      e.dataTransfer.setDragImage(img, 0, 0);
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragIdx = null;
      cards.forEach(c => c.classList.remove('drag-over'));
    });

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      cards.forEach(c => c.classList.remove('drag-over'));
      card.classList.add('drag-over');
    });

    card.addEventListener('drop', (e) => {
      e.preventDefault();
      const toIdx = parseInt(card.dataset.index);
      if (dragIdx != null && dragIdx !== toIdx) {
        reorderShortlist(dragIdx, toIdx);
      }
      cards.forEach(c => c.classList.remove('drag-over'));
    });

    // --- Touch drag ---
    card.addEventListener('touchstart', (e) => {
      const touch = e.touches[0];
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      isDragging = false;
      dragIdx = parseInt(card.dataset.index);

      // Start drag after a small hold
      card._holdTimer = setTimeout(() => {
        isDragging = true;
        card.classList.add('dragging');
        // Create ghost
        dragGhost = card.cloneNode(true);
        dragGhost.classList.add('shortlist-ghost');
        dragGhost.style.width = card.offsetWidth + 'px';
        dragGhost.style.height = card.offsetHeight + 'px';
        document.body.appendChild(dragGhost);
        positionGhost(touch);
      }, 200);
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (!isDragging) {
        // Cancel hold if finger moved too far before drag started
        const touch = e.touches[0];
        const dx = Math.abs(touch.clientX - touchStartX);
        const dy = Math.abs(touch.clientY - touchStartY);
        if (dx > 10 || dy > 10) {
          clearTimeout(card._holdTimer);
        }
        return;
      }
      e.preventDefault();
      const touch = e.touches[0];
      positionGhost(touch);

      // Highlight target card
      cards.forEach(c => c.classList.remove('drag-over'));
      const hitEl = document.elementFromPoint(touch.clientX, touch.clientY);
      const target = hitEl && typeof hitEl.closest === 'function' ? hitEl.closest('.shortlist-card') : null;
      if (target && target !== card) {
        target.classList.add('drag-over');
      }
    }, { passive: false });

    card.addEventListener('touchend', (e) => {
      clearTimeout(card._holdTimer);
      if (!isDragging) { dragIdx = null; return; }

      const touch = e.changedTouches[0];
      const hitEl = document.elementFromPoint(touch.clientX, touch.clientY);
      const target = hitEl && typeof hitEl.closest === 'function' ? hitEl.closest('.shortlist-card') : null;

      if (dragGhost) { dragGhost.remove(); dragGhost = null; }
      card.classList.remove('dragging');
      cards.forEach(c => c.classList.remove('drag-over'));

      if (target && target !== card) {
        const toIdx = parseInt(target.dataset.index);
        if (dragIdx != null && dragIdx !== toIdx) {
          reorderShortlist(dragIdx, toIdx);
        }
      }

      isDragging = false;
      dragIdx = null;
    });
  });

  function positionGhost(touch) {
    if (!dragGhost) return;
    dragGhost.style.left = (touch.clientX - dragGhost.offsetWidth / 2) + 'px';
    dragGhost.style.top = (touch.clientY - dragGhost.offsetHeight / 2) + 'px';
  }
}

function exportData() {
  return JSON.stringify(items, null, 2);
}

function importData(json) {
  try {
    const data = JSON.parse(json);
    if (Array.isArray(data)) {
      // WL-33: Import fuegt hinzu und aktualisiert, loescht aber nichts.
      const now = Date.now();
      const stamped = data.filter(it => it && it.id != null && !it.deleted).map(it => ({ ...it, updatedAt: now }));
      if (typeof SyncMerge !== 'undefined') applyMerged(SyncMerge.mergeItems(allLocalItems(), stamped));
      else items = stamped;
      saveItems();
      renderFilterBar();
      renderWatchlist();
      return true;
    }
  } catch {}
  return false;
}

// ---- TMDB API ----
async function searchTmdb(query) {
  if (!SYNC_ENABLED || !query.trim()) return [];
  const url = `${WORKER_BASE}/tmdb/search?q=${encodeURIComponent(query)}`;
  // WL-39: Ausfall ist kein „keine Treffer" — der Fehler geht an den Aufrufer.
  try {
    const res = await fetchT(url, { headers: { 'X-API-Key': SYNC_KEY } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data.results || [];
  } catch (err) {
    console.error('TMDB search error:', err);
    if (!err.kind) err.kind = 'error';
    throw err;
  }
}

// WL-28: Urteil des Workers → das bisherige providers-Format. flat = Dienste
// ohne Zusatzkosten in Rangfolge (freie Mediathek zuerst, dann Abos im Profil);
// rent/buy bleiben leer, Leih-Angebote stehen nur als Namen in rentOnly.
function providersFromVerdict(v) {
  if (!v || v.error) return null;
  const list = [v.best, ...(v.alternatives || [])].filter(Boolean);
  const links = {};
  const direct = {};
  const prefilled = {};
  list.forEach(o => {
    // nur http(s)-Links vom Worker uebernehmen
    if (typeof o.link === 'string' && /^https:\/\//.test(o.link)) links[o.service] = o.link;
    direct[o.service] = !!o.direct && !!links[o.service];
    // aeltere Worker-Antworten ohne Feld gelten als vorbefuellt
    prefilled[o.service] = direct[o.service] && o.prefilled !== false;
  });
  return {
    flat: list.map(o => o.service),
    rent: [],
    buy: [],
    rentOnly: v.rentOnly || [],
    links,
    direct,
    prefilled,
    checkedAt: v.checkedAt || Date.now(),
  };
}

const EMPTY_PROVIDERS = { flat: [], rent: [], buy: [], rentOnly: [], links: {} };
const AVAILABILITY_BATCH = 40;          // = AVAILABILITY_BATCH_MAX im Worker
const AVAILABILITY_STALE_MS = 12 * 3600 * 1000;

// Eine Liste {type,id,title} → Map "type:id" → providers (fehlt bei Fehler).
async function fetchAvailability(list) {
  const out = new Map();
  out.failKind = null; // WL-39: 'timeout' | 'error', wenn ein Teilaufruf scheiterte
  if (!SYNC_ENABLED || list.length === 0) return out;
  for (let i = 0; i < list.length; i += AVAILABILITY_BATCH) {
    const chunk = list.slice(i, i + AVAILABILITY_BATCH);
    try {
      const res = await fetchT(`${WORKER_BASE}/availability`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': SYNC_KEY },
        body: JSON.stringify({ items: chunk }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      for (const [key, v] of Object.entries(data.results || {})) {
        const p = providersFromVerdict(v);
        if (p) out.set(key, p);
      }
    } catch (err) {
      console.error('Availability error:', err);
      out.failKind = out.failKind === 'timeout' ? 'timeout' : (err.kind || 'error');
    }
  }
  return out;
}

// null = Pruefung fehlgeschlagen (Netz, Worker) — nie als "kein Angebot" lesen.
// info (optional) bekommt failKind: 'timeout' | 'error' (WL-39).
async function fetchProviders(tmdbId, mediaType, title, info) {
  const map = await fetchAvailability([{ type: mediaType, id: tmdbId, title: title || '' }]);
  if (info) info.failKind = map.failKind || 'error';
  return map.get(`${mediaType}:${tmdbId}`) || null;
}

function tmdbPoster(path, size = 'w342') {
  return path ? `${TMDB_IMG}/${size}${path}` : null;
}

// Kachelbreite fuer srcset — spiegelt die fluide Spaltenformel von .watchlist
// UND .shortlist-card (style.css, dort der Gegen-Verweis): 3/4/5/6 Spalten;
// Paddings 2*8/2*12/2*20 px + gaps 2*6/3*8/4*8/5*10 px. min() deckelt ab
// --content-max (1440 px). Border-los seit WL-26b, kein Slot-Abzug noetig.
// Annahme 20 px = --margin-outer (1.25rem bei 16-px-Wurzelschrift); bei
// vergroesserter Browser-Schrift ueberschaetzt sizes nur (kostet Bytes,
// keine Unschaerfe).
const POSTER_SIZES = '(min-width: 1200px) min(calc((100vw - 90px) / 6), 232px), (min-width: 960px) calc((100vw - 80px) / 5), (min-width: 760px) calc((100vw - 64px) / 4), (min-width: 520px) calc((100vw - 44px) / 3), calc((100vw - 42px) / 2)';

function posterSrcset(path) {
  return `${tmdbPoster(path, 'w185')} 185w, ${tmdbPoster(path, 'w342')} 342w, ${tmdbPoster(path, 'w500')} 500w`;
}

function tmdbBackdrop(path) {
  return path ? `${TMDB_IMG}/w780${path}` : null;
}

function tmdbProfile(path, size = 'w185') {
  return path ? `${TMDB_IMG}/${size}${path}` : null;
}

const LANG_MAP = {
  en: 'Englisch', de: 'Deutsch', sv: 'Schwedisch', fr: 'Französisch',
  es: 'Spanisch', it: 'Italienisch', ja: 'Japanisch', ko: 'Koreanisch',
  da: 'Dänisch', no: 'Norwegisch', nl: 'Niederländisch', pt: 'Portugiesisch',
};

// WL-13: kuratierte EN→DE-Map für die häufigsten TMDB-Keywords (kein KI). TMDB
// liefert Keywords NUR englisch; im deutschen Magazin wirken sie fremd. Nicht
// gemappte Keywords werden ausgeblendet (deKeyword→null), damit NIE ein
// englischer Mood-Tag im Heft steht — lieber weniger Tags als gemischte Sprache.
const KEYWORD_DE = {
  'based on novel or book': 'Romanverfilmung', 'based on novel': 'Romanverfilmung',
  'based on book': 'Romanverfilmung', 'based on young adult novel': 'Jugendbuchverfilmung',
  'based on true story': 'Nach wahrer Begebenheit', 'based on a true story': 'Nach wahrer Begebenheit',
  'based on real events': 'Nach wahren Ereignissen', 'based on comic': 'Comicverfilmung',
  'based on comic book': 'Comicverfilmung', 'based on video game': 'Videospielverfilmung',
  'based on play': 'Nach einem Theaterstück', 'based on tv series': 'Nach einer Serie',
  'biography': 'Biografie', 'first love': 'Erste Liebe', 'forbidden love': 'Verbotene Liebe',
  'love triangle': 'Dreiecksbeziehung', 'romance': 'Romanze', 'wedding': 'Hochzeit',
  'divorce': 'Scheidung', 'pregnancy': 'Schwangerschaft', 'friendship': 'Freundschaft',
  'family': 'Familie', 'dysfunctional family': 'Zerrüttete Familie',
  'father son relationship': 'Vater-Sohn-Beziehung', 'mother daughter relationship': 'Mutter-Tochter-Beziehung',
  'coming of age': 'Erwachsenwerden', 'high school': 'Highschool', 'teenager': 'Jugendliche',
  'murder': 'Mord', 'witness to murder': 'Zeuge eines Mordes', 'serial killer': 'Serienmörder',
  'revenge': 'Rache', 'betrayal': 'Verrat', 'kidnapping': 'Entführung', 'heist': 'Raubüberfall',
  'robbery': 'Raubüberfall', 'conspiracy': 'Verschwörung', 'corruption': 'Korruption',
  'investigation': 'Ermittlung', 'detective': 'Detektiv', 'police': 'Polizei',
  'crime': 'Verbrechen', 'mafia': 'Mafia', 'gangster': 'Gangster', 'prison': 'Gefängnis',
  'drugs': 'Drogen', 'drug cartel': 'Drogenkartell', 'spy': 'Spionage', 'espionage': 'Spionage',
  'assassin': 'Auftragskiller', 'terrorism': 'Terrorismus', 'survival': 'Überleben',
  'time travel': 'Zeitreise', 'dystopia': 'Dystopie', 'apocalypse': 'Apokalypse',
  'post-apocalyptic future': 'Postapokalypse', 'artificial intelligence': 'Künstliche Intelligenz',
  'robot': 'Roboter', 'space travel': 'Raumfahrt', 'alien': 'Außerirdische',
  'outer space': 'Weltraum', 'virtual reality': 'Virtuelle Realität', 'hacker': 'Hacker',
  'dinosaur': 'Dinosaurier', 'superhero': 'Superheld', 'supervillain': 'Superschurke',
  'magic': 'Magie', 'witch': 'Hexe', 'vampire': 'Vampir', 'werewolf': 'Werwolf',
  'zombie': 'Zombie', 'ghost': 'Geist', 'haunted house': 'Spukhaus', 'supernatural': 'Übernatürlich',
  'dragon': 'Drache', 'monster': 'Monster', 'fairy tale': 'Märchen', 'mythology': 'Mythologie',
  'world war ii': 'Zweiter Weltkrieg', 'world war i': 'Erster Weltkrieg', 'cold war': 'Kalter Krieg',
  'war': 'Krieg', 'soldier': 'Soldat', 'military': 'Militär', 'holocaust': 'Holocaust',
  'slavery': 'Sklaverei', 'racism': 'Rassismus', 'politics': 'Politik', 'pandemic': 'Pandemie',
  'death': 'Tod', 'grief': 'Trauer', 'mental illness': 'Psychische Erkrankung',
  'depression': 'Depression', 'addiction': 'Sucht', 'alcoholism': 'Alkoholismus',
  'music': 'Musik', 'musician': 'Musiker', 'dance': 'Tanz', 'sport': 'Sport', 'boxing': 'Boxen',
  'martial arts': 'Kampfkunst', 'road trip': 'Roadtrip', 'treasure hunt': 'Schatzsuche',
  'car chase': 'Verfolgungsjagd', 'small town': 'Kleinstadt', 'island': 'Insel',
  'christmas': 'Weihnachten', 'halloween': 'Halloween', 'immigrant': 'Einwanderer',
  'religion': 'Religion', 'lgbt': 'LGBTQ', 'coming out': 'Coming-out', 'amnesia': 'Amnesie',
  'secret identity': 'Geheime Identität', 'twist ending': 'Überraschendes Ende',
  'sequel': 'Fortsetzung', 'prequel': 'Vorgeschichte', 'remake': 'Neuverfilmung',
  'anime': 'Anime', 'anthology': 'Anthologie', 'nonlinear timeline': 'Nichtlineare Erzählung',
  // Coverage-Ausbau (Live-Magazin-Verify 2026-06-16): beobachtete reale + weitere häufige Keywords
  'space': 'Weltraum', 'astronaut': 'Astronaut', 'spacecraft': 'Raumschiff', 'musical': 'Musical',
  'based on play or musical': 'Nach Bühnenvorlage', 'impostor': 'Hochstapler', 'con artist': 'Trickbetrüger',
  'sword fight': 'Schwertkampf', 'gunslinger': 'Revolverheld', 'showdown': 'Showdown', 'fistfight': 'Faustkampf',
  'western': 'Western', 'cowboy': 'Cowboy', 'pirate': 'Pirat', 'medieval': 'Mittelalter',
  'undercover': 'Undercover', 'hostage': 'Geiselnahme', 'bank robbery': 'Bankraub', 'escape': 'Flucht',
  'rescue': 'Rettung', 'gambling': 'Glücksspiel', 'casino': 'Casino', 'twins': 'Zwillinge', 'orphan': 'Waise',
  'father daughter relationship': 'Vater-Tochter-Beziehung', 'school': 'Schule', 'college': 'Studium',
  'courtroom': 'Gerichtssaal', 'trial': 'Gerichtsprozess', 'hospital': 'Krankenhaus', 'cancer': 'Krebs',
  'submarine': 'U-Boot', 'airplane': 'Flugzeug', 'train': 'Zug', 'rebellion': 'Rebellion',
  'revolution': 'Revolution', 'dictatorship': 'Diktatur', 'royalty': 'Königshaus', 'king': 'König',
  'queen': 'Königin', 'time loop': 'Zeitschleife', 'parallel world': 'Parallelwelt', 'clone': 'Klon',
  'experiment': 'Experiment', 'curse': 'Fluch', 'demon': 'Dämon', 'exorcism': 'Exorzismus', 'cult': 'Sekte',
  'dog': 'Hund', 'horse': 'Pferd', 'animal': 'Tier', 'climate change': 'Klimawandel',
};

// EN-Keyword → kuratiertes Deutsch, oder null wenn nicht gemappt (→ ausgeblendet).
function deKeyword(k) {
  return KEYWORD_DE[(k || '').toLowerCase().trim()] || null;
}

function initials(name) {
  return (name || '').split(/\s+/).filter(Boolean).slice(0, 2)
    .map((w) => w[0]).join('').toUpperCase() || '?';
}

function getTitle(item) {
  return item.title || item.name || 'Unbekannt';
}

function getYear(item) {
  const date = item.release_date || item.first_air_date || '';
  return date ? date.substring(0, 4) : '';
}

function getType(item) {
  return item.media_type === 'tv' ? 'Serie' : 'Film';
}

function getTypeTag(item) {
  return item.media_type === 'tv' ? 'tv' : 'movie';
}

// ---- Render: Filter Bar ----
function renderFilterBar() {
  // .filter(Boolean) drops the null serviceId of vorgemerkt items — they get
  // their own chip below, not a broken service chip.
  const usedServices = [...new Set(items.map(i => i.serviceId))].filter(Boolean);
  const hasVorgemerkt = items.some(i => i.serviceId == null);
  // WL-19: war ein Service-/Vorgemerkt-Filter aktiv, dessen Gruppe jetzt KEIN Item
  // mehr hat (letztes entfernt/geschaut/promoted), gibt es seinen Chip nicht mehr —
  // der Filter zeigte sonst einen toten „Keine Ergebnisse"-Zustand ohne Ausweg.
  // Zurueck auf „Alle", BEVOR renderWatchlist filtert.
  if (activeService === '__vorgemerkt__' ? !hasVorgemerkt : (activeService && !usedServices.includes(activeService))) {
    activeService = null;
  }
  // REQ-P2-Q: Service-Chips gehoeren ZWISCHEN die Divider (Typ | Service | Sort),
  // darum vor der .sort-divider einfuegen statt ans Ende anzuhaengen.
  const sortDivider = $filterBar.querySelector('.sort-divider');
  const serviceDivider = $filterBar.querySelector('.service-divider');
  $filterBar.querySelectorAll('.service-chip').forEach(c => c.remove());

  usedServices.forEach(svcId => {
    const svc = SERVICES.find(s => s.id === svcId);
    if (!svc) return;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'filter-chip service-chip';
    chip.dataset.service = svc.id;
    chip.style.setProperty('--chip-color', svc.color);
    chip.style.setProperty('--chip-text', badgeTextColor(svc.color));
    // WL-25: Logo + Name (Namens-span statt textContent; Logo via derselben
    // Helfer-Quelle). Ohne logo-Feld bleibt der heutige Punkt+Text-Chip.
    const nameSpan = document.createElement('span');
    nameSpan.textContent = svc.name;
    chip.appendChild(nameSpan);
    if (svc.logo) {
      chip.classList.add('has-logo');
      chip.insertAdjacentHTML('afterbegin', svcInlineLogoHtml(svc));
    }
    const isSel = activeService === svc.id;
    if (isSel) chip.classList.add('active');
    chip.setAttribute('aria-pressed', String(isSel));
    $filterBar.insertBefore(chip, sortDivider);
  });

  // "Vorgemerkt" chip for service-less (upcoming) items
  if (hasVorgemerkt) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'filter-chip service-chip chip-vorgemerkt';
    chip.dataset.service = '__vorgemerkt__';
    chip.style.setProperty('--chip-color', 'var(--tertiary)');
    chip.style.setProperty('--chip-text', badgeTextColor('#ffb786'));
    chip.textContent = 'Vorgemerkt';
    const isSel = activeService === '__vorgemerkt__';
    if (isSel) chip.classList.add('active');
    chip.setAttribute('aria-pressed', String(isSel));
    $filterBar.insertBefore(chip, sortDivider);
  }

  // REQ-P2-Q: zwei Divider nie nebeneinander — Service-Divider nur zeigen, wenn
  // rechts davon wirklich Service-Chips stehen (sonst kollabiert er auf .hidden).
  if (serviceDivider) serviceDivider.classList.toggle('hidden', usedServices.length === 0 && !hasVorgemerkt);
  updateFilterSheetUi();
}
// WL-23: updateFilterFade ist ersatzlos entfernt — im Sheet wrappt die Bar
// viewport-unabhaengig (.filter-sheet .filter-bar), nichts scrollt horizontal.

// ---- Mobbin #424 M13: 2-Pane Facetten-Filter (Anbieter | Genre | Laufzeit | Stimmung) ----
const GENRE_FACET_META = {
  action: { label: 'Action', ids: [28, 12, 10759], re: /\b(action\w*|abenteuer\w*|adventure|mission\w*|kämpf\w*|kampf\w*|agent\w*|spion\w*)\b/i },
  drama: { label: 'Drama', ids: [18], re: /\b(drama\w*|dramatisch\w*|schicksal\w*|familiendrama\w*|biografi\w*|history|geschichte\w*)\b/i },
  comedy: { label: 'Komödie', ids: [35], re: /\b(komödi\w*|komisch\w*|comedy|humor\w*|satir\w*|witzig\w*|lach\w*)\b/i },
  thriller: { label: 'Thriller', ids: [80, 53, 9648, 27], re: /\b(thriller\w*|krimi\w*|crime|mystery|mord\w*|ermittl\w*|horror\w*|düster\w*|suspense|spannung\w*|spannend\w*)\b/i },
  scifi: { label: 'Sci-Fi', ids: [878, 14, 10765], re: /\b(sci-?fi|science[- ]fiction|fantasy|weltraum\w*|zukunft\w*|dystopi\w*|magi\w*)\b/i },
  doc: { label: 'Doku', ids: [99, 36], re: /\b(doku\w*|documentar\w*|wissen\w*|reportag\w*|natur\w*|histor\w*)\b/i },
  family: { label: 'Familie', ids: [10751, 16, 10762], re: /\b(familienfilm\w*|family|animation\w*|animiert\w*|kinderfilm\w*|kinder\w*|kids|trickfilm\w*)\b/i },
};

const RUNTIME_FACET_LABELS = {
  short: '< 90 Min.',
  medium: '90–130 Min.',
  long: '> 130 Min.',
  episode: '≤ 40 Min.',
};

const MOOD_FACET_LABELS = {
  top: 'Top ★',
  mediathek: 'Mediathek',
  tense: 'Spannend',
  light: 'Leicht',
  epic: 'Großes Kino',
};

function matchesGenreFacet(item, genreKey) {
  if (!genreKey || genreKey === 'all') return true;
  const spec = GENRE_FACET_META[genreKey];
  if (!spec) return true;
  const genreIds = Array.isArray(item.genreIds) ? item.genreIds : (Array.isArray(item.genre_ids) ? item.genre_ids : []);
  // Strukturierte TMDB-Genre-IDs sind maßgeblich — nie in den Overview-Text fallen
  // (verhindert z. B. Thriller über eine Familie unter „Leicht“).
  if (genreIds.length > 0) return genreIds.some(id => spec.ids.includes(Number(id)));
  const genres = Array.isArray(item.genres)
    ? item.genres.map(g => (typeof g === 'string' ? g : (g && g.name ? g.name : ''))).filter(Boolean).join(' ')
    : '';
  if (genres) return spec.re.test(genres);
  const hay = `${item.title || ''} ${item.overview || ''}`;
  return spec.re.test(hay);
}

function matchesRuntimeFacet(item, runtimeKey) {
  if (!runtimeKey || runtimeKey === 'all') return true;
  const rt = Number(item.runtime) || 0;
  if (runtimeKey === 'short') return rt > 0 && rt < 90;
  if (runtimeKey === 'medium') return rt >= 90 && rt <= 130;
  if (runtimeKey === 'long') return rt > 130;
  if (runtimeKey === 'episode') return item.type === 'tv' && rt > 0 && rt <= 40;
  return true;
}

function matchesMoodFacet(item, moodKey) {
  if (!moodKey || moodKey === 'all') return true;
  if (moodKey === 'top') return (Number(item.rating) || 0) >= 7.5;
  if (moodKey === 'mediathek') return FREE_SERVICE_IDS.has(item.serviceId);
  if (moodKey === 'tense') return matchesGenreFacet(item, 'thriller') || matchesGenreFacet(item, 'action');
  if (moodKey === 'light') return matchesGenreFacet(item, 'comedy') || matchesGenreFacet(item, 'family');
  if (moodKey === 'epic') {
    return (item.type === 'movie' && (Number(item.runtime) || 0) >= 120)
      || matchesGenreFacet(item, 'scifi')
      || matchesGenreFacet(item, 'drama')
      || (Number(item.rating) || 0) >= 8.0;
  }
  return true;
}

function getFilteredWatchlistItems() {
  let filtered = items;

  if (activeFilter === 'movie') {
    filtered = filtered.filter(i => i.type === 'movie');
  } else if (activeFilter === 'tv') {
    filtered = filtered.filter(i => i.type === 'tv');
  }

  if (activeService === '__vorgemerkt__') {
    filtered = filtered.filter(i => i.serviceId == null);
  } else if (activeService) {
    filtered = filtered.filter(i => i.serviceId === activeService);
  }

  if (activeListOccasion === 'shortlist') {
    filtered = filtered.filter(i => isOnShortlist(i.id));
  } else if (activeListOccasion === 'shared') {
    filtered = filtered.filter(i => !!getOverlapForItem(i));
  } else if (activeListOccasion === 'mediathek') {
    filtered = filtered.filter(i => FREE_SERVICE_IDS.has(i.serviceId));
  } else if (activeListOccasion === 'top') {
    filtered = filtered.filter(i => (Number(i.rating) || 0) >= 7.5);
  }

  if (activeGenre !== 'all') {
    filtered = filtered.filter(i => matchesGenreFacet(i, activeGenre));
  }
  if (activeRuntime !== 'all') {
    filtered = filtered.filter(i => matchesRuntimeFacet(i, activeRuntime));
  }
  if (activeMood !== 'all') {
    filtered = filtered.filter(i => matchesMoodFacet(i, activeMood));
  }

  const trimmedQuick = quickSearchQuery.trim().toLowerCase();
  if (trimmedQuick) {
    filtered = filtered.filter(i => matchesQuickSearch(i, trimmedQuick));
  }
  return filtered;
}

function setActiveFilterFacet(facet) {
  const valid = ['anbieter', 'genre', 'laufzeit', 'stimmung'];
  activeFilterFacet = valid.includes(facet) ? facet : 'anbieter';
  if ($filterFacetRail) {
    $filterFacetRail.querySelectorAll('[data-facet]').forEach((tab) => {
      const isSel = tab.dataset.facet === activeFilterFacet;
      tab.classList.toggle('active', isSel);
      tab.setAttribute('aria-selected', String(isSel));
    });
  }
  if ($filterFacetPanels) {
    $filterFacetPanels.querySelectorAll('[data-facet-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.facetPanel !== activeFilterFacet);
    });
  }
}

function updateFilterSheetUi() {
  if ($filterBar) {
    $filterBar.querySelectorAll('[data-filter]').forEach((c) => {
      const on = c.dataset.filter === activeFilter;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    });
    $filterBar.querySelectorAll('.sort-chip').forEach((c) => {
      const on = c.dataset.sort === activeSort;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    });
    $filterBar.querySelectorAll('.service-chip').forEach((c) => {
      const on = c.dataset.service === activeService;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    });
  }

  const syncChipGroup = (containerId, attr, activeVal) => {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.querySelectorAll(`[${attr}]`).forEach((btn) => {
      const key = btn.getAttribute(attr);
      const on = key === activeVal;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };
  syncChipGroup('filterGenreChips', 'data-genre', activeGenre);
  syncChipGroup('filterRuntimeChips', 'data-runtime', activeRuntime);
  syncChipGroup('filterMoodChips', 'data-mood', activeMood);

  const facetCounts = {
    anbieter: (activeFilter !== 'all' ? 1 : 0) + (activeService ? 1 : 0) + (activeSort !== 'added' ? 1 : 0),
    genre: activeGenre !== 'all' ? 1 : 0,
    laufzeit: activeRuntime !== 'all' ? 1 : 0,
    stimmung: activeMood !== 'all' ? 1 : 0,
  };
  if ($filterFacetRail) {
    Object.entries(facetCounts).forEach(([key, count]) => {
      const dot = $filterFacetRail.querySelector(`[data-facet-count="${key}"]`);
      if (dot) {
        dot.textContent = count > 0 ? String(count) : '';
        dot.classList.toggle('hidden', count === 0);
      }
    });
  }

  const totalActiveCount = Object.values(facetCounts).reduce((a, b) => a + b, 0) + (activeListOccasion !== 'all' ? 1 : 0);
  const hasAnyFilter = totalActiveCount > 0 || Boolean(quickSearchQuery.trim());
  if ($filterResetBtn) $filterResetBtn.classList.toggle('hidden', !hasAnyFilter);
  if ($btnFilterMob) {
    $btnFilterMob.textContent = totalActiveCount > 0 ? `Filter (${totalActiveCount})` : 'Filter';
    $btnFilterMob.setAttribute('aria-label', totalActiveCount > 0 ? `Filter (${totalActiveCount}) öffnen` : 'Filter öffnen');
    $btnFilterMob.classList.toggle('is-filtered', totalActiveCount > 0);
  }

  if ($filterApplyBtn) {
    const count = getFilteredWatchlistItems().length;
    $filterApplyBtn.textContent = `${count} Titel anzeigen`;
  }
}

function resetAllFilters() {
  activeFilter = 'all';
  activeService = null;
  activeSort = 'added';
  activeListOccasion = 'all';
  activeGenre = 'all';
  activeRuntime = 'all';
  activeMood = 'all';
  quickSearchQuery = '';
  if ($quickSearchInput) $quickSearchInput.value = '';
  if ($quickSearchClear) $quickSearchClear.classList.add('hidden');
  if ($quickSearchKbd) $quickSearchKbd.classList.remove('hidden');
  renderWatchlist();
}

// ---- Render: Watchlist ----
function renderWatchlist() {
  // WL-23 Raeum-Vertrag: BEIDE Card-Ziele raeumen, sonst stapeln Re-Renders.
  $watchlist.querySelectorAll('.card, .count-badge, .watchlist-empty-filtered').forEach(el => el.remove());
  $seenGrid.querySelectorAll('.card').forEach(el => el.remove());

  const filtered = getFilteredWatchlistItems();

  // WL-23: strikt zweiwertiger Split — truthy watched -> gesehen, alles
  // andere (auch undefined) bleibt offen. Kein drittes Bucket.
  const bySort = (a, b) => {
    if (activeSort === 'rating') return (b.rating || 0) - (a.rating || 0);
    if (activeSort === 'alpha') return (a.title || '').localeCompare(b.title || '', 'de');
    return (b.addedAt || 0) - (a.addedAt || 0);
  };
  const open = filtered.filter(i => !i.watched).sort(bySort);
  const seen = filtered.filter(i => i.watched).sort(bySort);

  // WL-40: solange der erste Abgleich laeuft, zeigt eine leere Liste den
  // Ladezustand statt "leer".
  const loadingFirst = items.length === 0 && firstSyncPending;
  if ($loadingState) $loadingState.classList.toggle('hidden', !loadingFirst);
  if (loadingFirst) {
    $emptyState.classList.add('hidden');
  } else if (items.length === 0) {
    $emptyState.classList.remove('hidden');
  } else {
    $emptyState.classList.add('hidden');

    if (filtered.length === 0) {
      const searchTerm = quickSearchQuery.trim();
      const hasOtherFilters = activeFilter !== 'all'
        || Boolean(activeService)
        || activeListOccasion !== 'all'
        || activeGenre !== 'all'
        || activeRuntime !== 'all'
        || activeMood !== 'all';
      const box = document.createElement('div');
      box.className = 'watchlist-empty-filtered';
      const msg = document.createElement('p');
      msg.className = 'watchlist-empty-msg';
      const actions = document.createElement('div');
      actions.className = 'watchlist-empty-actions';
      if (searchTerm) {
        msg.textContent = `„${searchTerm}“ steht nicht auf eurer Liste.`;
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn-empty-action btn-empty-action-primary';
        addBtn.textContent = `„${searchTerm}“ suchen und hinzufügen`;
        addBtn.addEventListener('click', () => openAddModal(searchTerm));
        actions.appendChild(addBtn);
        if (hasOtherFilters) {
          const resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.className = 'btn-empty-action';
          resetBtn.textContent = 'Filter zurücksetzen';
          resetBtn.addEventListener('click', resetAllFilters);
          actions.appendChild(resetBtn);
        }
      } else {
        msg.textContent = 'Kein Titel passt zu diesen Filtern.';
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'btn-empty-action btn-empty-action-primary';
        resetBtn.textContent = 'Filter zurücksetzen';
        resetBtn.addEventListener('click', resetAllFilters);
        actions.appendChild(resetBtn);
      }
      box.append(msg, actions);
      $watchlist.appendChild(box);
    } else {
      const badge = document.createElement('div');
      badge.className = 'count-badge';
      // REQ-P2-R: Filterkontext explizit machen — "gesamt" war bei aktivem
      // Filter irrefuehrend (es zeigte die gefilterte Teilmenge). Typ UND Service
      // koennen gleichzeitig aktiv sein (Service-Klick setzt activeFilter nicht
      // zurueck) -> beide Dimensionen kombiniert nennen.
      const count = filtered.length;
      const typeLabel = activeFilter === 'movie'
        ? (count === 1 ? 'Film' : 'Filme')
        : activeFilter === 'tv'
          ? (count === 1 ? 'Serie' : 'Serien')
          : '';
      const typePrefix = typeLabel ? `${typeLabel} ` : '';
      let scope;
      if (activeService === '__vorgemerkt__') scope = `${typePrefix}vorgemerkt`;
      else if (activeService) { const _svc = SERVICES.find(s => s.id === activeService); scope = `${typePrefix}bei ${(_svc && _svc.name) || 'Dienst'}`; }
      else scope = typeLabel || 'Titel';
      badge.textContent = `${open.length} offen · ${count} ${scope}`;
      $watchlist.appendChild(badge);

      // WL-23 Leerlauf-Vertrag: alles Gefilterte ist gesehen -> sagen, wo es liegt,
      // statt eine leere Mitte zu zeigen.
      if (open.length === 0 && seen.length > 0) {
        const hint = document.createElement('div');
        hint.className = 'count-badge seen-hint';
        hint.textContent = seen.length === 1
          ? 'Keine offenen Titel — 1 gesehener liegt unter „Gesehen"'
          : `Keine offenen Titel — ${seen.length} gesehene liegen unter „Gesehen"`;
        $watchlist.appendChild(hint);
      }
    }

    open.forEach((item, idx) => {
      $watchlist.appendChild(createCard(item, idx));
    });
  }

  applyListDensity();
  renderActiveFilterChips();
  renderSeenSection(seen);
  renderTonightFocus();
  renderShortlist();
  renderWeekStrip();
  updateFilterPill();
  updateFilterSheetUi();
  syncOccasionStrip();
  updateViewCounts();
  updateMobileJumpPill();
  renderMiniActiveBar();
  if (inspectedItemId) {
    const currentInspected = items.find(i => i.id === inspectedItemId);
    if (!currentInspected) closeDesktopInspector();
  }
  if (activeMainView === 'discover') refreshDiscoverButtonStates();
  if (activeMainView === 'live' || activeMainView === 'primetime') renderLiveView();
}

function matchesQuickSearch(item, queryLower) {
  if (!queryLower) return true;
  if ((item.title || '').toLowerCase().includes(queryLower)) return true;
  if ((item.year || '').toString().toLowerCase().includes(queryLower)) return true;
  if ((item.overview || '').toLowerCase().includes(queryLower)) return true;
  const svc = SERVICES.find(s => s.id === item.serviceId);
  if (svc && svc.name.toLowerCase().includes(queryLower)) return true;
  const flatIds = item.providers && Array.isArray(item.providers.flat) ? item.providers.flat : [];
  return flatIds.some(id => {
    const s = SERVICES.find(x => x.id === id);
    return s ? s.name.toLowerCase().includes(queryLower) : false;
  });
}

function overlapItemKeyLocal(item) {
  if (!item || typeof item !== 'object') return '';
  const type = item.type === 'tv' ? 'tv' : 'movie';
  const tmdbId = Number(item.tmdbId || item.tmdb_id || 0);
  if (tmdbId > 0) return `${type}:${tmdbId}`;
  const title = String(item.title || '').trim().toLowerCase().replace(/[^a-z0-9äöüß]+/gi, ' ').trim();
  return title ? `${type}:t:${title}` : '';
}

const FAMILY_OVERLAP_URL = `${WORKER_BASE}/family-overlap`;
const FAMILY_OVERLAP_KEY = 'watchlist_family_overlap_v1';
let familyMemberCount = 0;
let familyOverlaps = [];
let familyOverlapMap = new Map();
let familySharedPicks = [];
let tonightMood = 'all'; // Rueckwaertskompatibler Einzel-Status
const tonightFilters = new Set(); // Kombinierbare Filter: shared, short, free + exklusiv light | tense
let liveSubMode = 'live'; // 'live' | 'primetime'
let liveSubModeManual = false;

function indexFamilyOverlap(data) {
  familyMemberCount = (data && Number.isFinite(Number(data.memberCount))) ? Math.max(0, Number(data.memberCount)) : 0;
  familyOverlaps = (data && Array.isArray(data.overlaps)) ? data.overlaps : [];
  familySharedPicks = (data && Array.isArray(data.sharedPicks)) ? data.sharedPicks : [];
  const nextMap = new Map();
  for (let i = 0; i < familyOverlaps.length; i++) {
    const entry = familyOverlaps[i];
    if (entry && entry.key) nextMap.set(entry.key, entry);
  }
  familyOverlapMap = nextMap;
  syncSharedOccasionButton();
}

function loadFamilyOverlapLocal() {
  try {
    const raw = lsGet(FAMILY_OVERLAP_KEY);
    if (!raw) return;
    indexFamilyOverlap(JSON.parse(raw));
  } catch (_) {}
}

function getOverlapForItem(item) {
  const key = overlapItemKeyLocal(item);
  return key ? (familyOverlapMap.get(key) || null) : null;
}

function formatSharedLabel(overlap) {
  if (!overlap || !Array.isArray(overlap.others) || overlap.others.length === 0) return 'Gemeinsam';
  const names = overlap.others.slice(0, 2).join(' & ');
  return overlap.others.length > 2 ? `Mit ${names} +${overlap.others.length - 2}` : `Mit ${names}`;
}

function syncSharedOccasionButton() {
  let sharedCount = 0;
  for (let i = 0; i < items.length; i++) {
    if (!items[i].watched && getOverlapForItem(items[i])) sharedCount++;
  }
  if (sharedCount === 0) {
    if (activeListOccasion === 'shared') activeListOccasion = 'all';
    if (typeof tonightFilters !== 'undefined' && tonightFilters.has('shared')) tonightFilters.delete('shared');
    if (tonightMood === 'shared') tonightMood = (typeof tonightFilters !== 'undefined' && tonightFilters.size === 1) ? [...tonightFilters][0] : 'all';
  }
  if (!$occSharedBtn) return;
  $occSharedBtn.classList.toggle('hidden', sharedCount === 0);
  const lbl = $occSharedBtn.querySelector ? $occSharedBtn.querySelector('.occ-lbl') : null;
  if (lbl) lbl.textContent = sharedCount > 0 ? `Gemeinsam (${sharedCount})` : 'Gemeinsam';
}

function maybeRefreshFamilyOverlap({ force = false, minIntervalMs = 60000 } = {}) {
  if (!SYNC_ENABLED) return null;
  if (!force && lastOverlapFetchAt > 0 && Date.now() - lastOverlapFetchAt < minIntervalMs) return null;
  return fetchFamilyOverlap();
}

async function fetchFamilyOverlap() {
  if (!SYNC_ENABLED) return null;
  lastOverlapFetchAt = Date.now();
  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  try {
    const res = await fetchT(FAMILY_OVERLAP_URL, { headers: { 'X-API-Key': reqKey }, cache: 'no-store' });
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY || !res.ok) return null;
    const data = await res.json();
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY || !data || !isStorageKeyOwner()) return null;
    lsSet(FAMILY_OVERLAP_KEY, JSON.stringify(data));
    indexFamilyOverlap(data);
    publishTabSyncEnvelope();
    renderTonightFocus();
    if (activeMainView === 'list') renderWatchlist();
    return data;
  } catch (_) {
    return null;
  }
}

function toggleTonightFilter(filterId) {
  if (!filterId || filterId === 'all') {
    tonightFilters.clear();
    tonightMood = 'all';
    tonightPickIndex = 0;
    return;
  }
  if (tonightFilters.has(filterId)) {
    tonightFilters.delete(filterId);
  } else {
    if (filterId === 'light') tonightFilters.delete('tense');
    else if (filterId === 'tense') tonightFilters.delete('light');
    tonightFilters.add(filterId);
  }
  tonightMood = tonightFilters.size === 1 ? [...tonightFilters][0] : (tonightFilters.size === 0 ? 'all' : 'multi');
  tonightPickIndex = 0;
}

function getTonightCandidates(mood) {
  const openItems = items.filter(i => !i.watched);
  if (openItems.length === 0) return [];
  const activeSet = new Set();
  if (typeof mood === 'string' && mood && mood !== 'all' && mood !== 'multi') {
    activeSet.add(mood);
  } else if (tonightFilters.size > 0) {
    tonightFilters.forEach((f) => activeSet.add(f));
  } else if (tonightMood && tonightMood !== 'all' && tonightMood !== 'multi') {
    activeSet.add(tonightMood);
  }
  let pool = openItems;
  if (activeSet.has('shared')) {
    pool = pool.filter(i => !!getOverlapForItem(i));
  }
  if (activeSet.has('short')) {
    pool = pool.filter(i => (Number(i.runtime) || 0) > 0 && Number(i.runtime) <= 105);
  }
  if (activeSet.has('light')) {
    pool = pool.filter(i => matchesMoodFacet(i, 'light'));
  }
  if (activeSet.has('tense')) {
    pool = pool.filter(i => matchesMoodFacet(i, 'tense'));
  }
  if (activeSet.has('free')) {
    pool = pool.filter(i => FREE_SERVICE_IDS.has(i.serviceId));
  }
  return [...pool].sort((a, b) => {
    const aShared = getOverlapForItem(a) ? 1 : 0;
    const bShared = getOverlapForItem(b) ? 1 : 0;
    if (bShared !== aShared) return bShared - aShared;
    const aShort = isOnShortlist(a.id) ? 1 : 0;
    const bShort = isOnShortlist(b.id) ? 1 : 0;
    if (bShort !== aShort) return bShort - aShort;
    if (aShort && bShort && a.shortlist !== b.shortlist) {
      return Number(a.shortlist) - Number(b.shortlist);
    }
    const aAvail = a.serviceId ? 1 : 0;
    const bAvail = b.serviceId ? 1 : 0;
    if (bAvail !== aAvail) return bAvail - aAvail;
    const rDiff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
    if (rDiff !== 0) return rDiff;
    return (b.addedAt || 0) - (a.addedAt || 0);
  });
}

function isListFiltered() {
  return Boolean(
    quickSearchQuery.trim()
    || activeFilter !== 'all'
    || activeService
    || activeListOccasion !== 'all'
    || activeGenre !== 'all'
    || activeRuntime !== 'all'
    || activeMood !== 'all'
  );
}

function resetAllListFilters() {
  quickSearchQuery = '';
  if ($quickSearchInput) $quickSearchInput.value = '';
  if ($quickSearchClear) $quickSearchClear.classList.add('hidden');
  if ($quickSearchKbd) $quickSearchKbd.classList.remove('hidden');
  activeFilter = 'all';
  activeService = null;
  activeListOccasion = 'all';
  activeGenre = 'all';
  activeRuntime = 'all';
  activeMood = 'all';
  activeSort = 'added';
  renderFilterBar();
  renderWatchlist();
}

function renderActiveFilterChips() {
  if (!$activeFilterChips) return;
  $activeFilterChips.replaceChildren();
  if (activeMainView !== 'list') {
    $activeFilterChips.classList.add('hidden');
    return;
  }
  const chips = [];
  if (quickSearchQuery.trim()) {
    chips.push({
      label: `Suche: „${quickSearchQuery.trim()}“`,
      clear: () => {
        quickSearchQuery = '';
        if ($quickSearchInput) $quickSearchInput.value = '';
        if ($quickSearchClear) $quickSearchClear.classList.add('hidden');
        if ($quickSearchKbd) $quickSearchKbd.classList.remove('hidden');
      },
    });
  }
  if (activeFilter !== 'all') {
    chips.push({
      label: activeFilter === 'movie' ? 'Filme' : 'Serien',
      clear: () => { activeFilter = 'all'; },
    });
  }
  if (activeService) {
    const svcName = activeService === '__vorgemerkt__'
      ? 'Vorgemerkt'
      : (((SERVICES.find((s) => s.id === activeService)) || {}).name || activeService);
    chips.push({ label: svcName, clear: () => { activeService = null; } });
  }
  if (activeListOccasion === 'shortlist') {
    chips.push({ label: '★ Shortlist', clear: () => { activeListOccasion = 'all'; } });
  } else if (activeListOccasion === 'shared') {
    chips.push({ label: 'Gemeinsam', clear: () => { activeListOccasion = 'all'; } });
  } else if (activeListOccasion === 'mediathek') {
    chips.push({ label: 'Mediathek', clear: () => { activeListOccasion = 'all'; } });
  } else if (activeListOccasion === 'top') {
    chips.push({ label: 'Top ★', clear: () => { activeListOccasion = 'all'; } });
  }
  if (activeGenre !== 'all') {
    chips.push({ label: (typeof GENRE_FACET_META !== 'undefined' && GENRE_FACET_META[activeGenre] && GENRE_FACET_META[activeGenre].label) || activeGenre, clear: () => { activeGenre = 'all'; } });
  }
  if (activeRuntime !== 'all') {
    chips.push({ label: (typeof RUNTIME_FACET_LABELS !== 'undefined' && RUNTIME_FACET_LABELS[activeRuntime]) || activeRuntime, clear: () => { activeRuntime = 'all'; } });
  }
  if (activeMood !== 'all') {
    chips.push({ label: (typeof MOOD_FACET_LABELS !== 'undefined' && MOOD_FACET_LABELS[activeMood]) || activeMood, clear: () => { activeMood = 'all'; } });
  }
  if (activeSort !== 'added') {
    chips.push({
      label: activeSort === 'rating' ? 'Bewertung' : 'A–Z',
      clear: () => { activeSort = 'added'; },
    });
  }
  if (chips.length === 0) {
    $activeFilterChips.classList.add('hidden');
    return;
  }
  $activeFilterChips.classList.remove('hidden');
  // W28: Kompaktes Filter-Zähler-Badge + 1-Klick „Alle zurücksetzen“
  const countBadge = document.createElement('span');
  countBadge.className = 'active-filter-count';
  countBadge.setAttribute('data-active-filter-count', String(chips.length));
  countBadge.setAttribute('role', 'status');
  countBadge.setAttribute('aria-live', 'polite');
  countBadge.textContent = `${chips.length} Filter aktiv`;
  $activeFilterChips.appendChild(countBadge);

  chips.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'active-filter-chip';
    btn.setAttribute('aria-label', `${c.label} entfernen`);
    btn.innerHTML = `<span>${esc(c.label)}</span><span class="active-filter-chip-x" aria-hidden="true">×</span>`;
    btn.addEventListener('click', () => {
      c.clear();
      renderWatchlist();
    });
    $activeFilterChips.appendChild(btn);
  });

  if (chips.length >= 1) {
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'active-filter-reset';
    resetBtn.setAttribute('data-reset-all-filters', '1');
    resetBtn.textContent = 'Alle zurücksetzen';
    resetBtn.addEventListener('click', () => resetAllListFilters());
    $activeFilterChips.appendChild(resetBtn);
  }
}

function captureContainerFocus(container, attrList) {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active || !container || typeof container.contains !== 'function' || !container.contains(active)) return null;
  if (active.id) return `#${active.id}`;
  for (let i = 0; i < attrList.length; i++) {
    const attr = attrList[i];
    const val = active.getAttribute && active.getAttribute(attr);
    if (val != null) return `[${attr}="${val}"]`;
  }
  return null;
}

function restoreContainerFocus(container, selector, fallbackSelector) {
  if (!selector || !container || typeof container.querySelector !== 'function') return;
  let target = container.querySelector(selector);
  if (!target || target.disabled) {
    target = fallbackSelector ? container.querySelector(fallbackSelector) : null;
  }
  if (target && !target.disabled && typeof target.focus === 'function') {
    try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
  }
}

// W16 / v33 / w4: Ruhige 3-Vorschläge-Abendwahl (kombinierbare Filter & Fokus-Erhalt)
function renderTonightFocus() {
  if (!$tonightFocusSection || !$tonightFocusCard) return;
  const focusSel = captureContainerFocus($tonightFocusCard, ['data-tonight-mood', 'data-tonight-id', 'data-tonight-reset']);
  syncSharedOccasionButton();
  const allOpen = items.filter(i => !i.watched);
  if (activeMainView !== 'list' || allOpen.length === 0 || isListFiltered()) {
    $tonightFocusSection.classList.add('hidden');
    return;
  }
  const sharedTotal = allOpen.filter(i => !!getOverlapForItem(i)).length;
  if (sharedTotal === 0) {
    tonightFilters.delete('shared');
    if (tonightMood === 'shared') tonightMood = tonightFilters.size === 1 ? [...tonightFilters][0] : (tonightFilters.size === 0 ? 'all' : 'multi');
  }

  const candidates = getTonightCandidates();
  const pageSize = 3;
  const maxStart = candidates.length > pageSize ? candidates.length : 1;
  const startIdx = candidates.length > 0 ? (tonightPickIndex % maxStart) : 0;
  const picks = [];
  for (let i = 0; i < Math.min(pageSize, candidates.length); i++) {
    picks.push(candidates[(startIdx + i) % candidates.length]);
  }

  const moodDefs = [
    { id: 'all', label: 'Alle' },
  ];
  if (sharedTotal > 0) moodDefs.push({ id: 'shared', label: `Gemeinsam (${sharedTotal})` });
  moodDefs.push(
    { id: 'short', label: 'Kurz ≤ 105m' },
    { id: 'light', label: 'Leicht' },
    { id: 'tense', label: 'Spannend' },
    { id: 'free', label: 'Gratis' },
  );

  const anyActive = tonightFilters.size > 0 || (tonightMood && tonightMood !== 'all' && tonightMood !== 'multi');
  const moodHtml = moodDefs.map((m) => {
    const active = m.id === 'all' ? !anyActive : (tonightFilters.has(m.id) || tonightMood === m.id);
    return `<button type="button" class="tonight-mood-chip${active ? ' active' : ''}" data-tonight-mood="${m.id}" aria-pressed="${String(active)}">${esc(m.label)}</button>`;
  }).join('');

  const picksHtml = picks.length > 0
    ? `<div class="tonight-picks-grid">${picks.map((pick) => {
      const svc = SERVICES.find(s => s.id === pick.serviceId);
      const durationBadge = pick.runtime
        ? `${pick.runtime} Min.`
        : (pick.type === 'tv' ? 'Serie' : 'Film');
      const svcName = svc ? svc.name : vorgemerktBadgeText(pick);
      const overlap = getOverlapForItem(pick);
      const thumb = pick.poster
        ? `<img class="tonight-pick-thumb" src="${tmdbPoster(pick.poster, 'w185')}" alt="" loading="lazy">`
        : `<div class="tonight-pick-thumb" aria-hidden="true">🎬</div>`;
      return `
        <button type="button" class="tonight-pick-card" data-tonight-id="${escAttr(pick.id)}" aria-label="${escAttr(pick.title)} öffnen">
          ${thumb}
          <span class="tonight-pick-info">
            <span class="tonight-pick-title">${esc(pick.title)}</span>
            <span class="tonight-pick-meta">${esc(durationBadge)} · ${esc(svcName)}</span>
            ${overlap ? `<span class="tonight-pick-shared">${esc(formatSharedLabel(overlap))}</span>` : ''}
          </span>
        </button>`;
    }).join('')}</div>`
    : `<div class="tonight-picks-grid"><div class="tonight-empty-note"><span>Kein passender Titel für diese Auswahl.</span> <button type="button" class="tonight-reset-btn" data-tonight-reset="1">Filter zurücksetzen</button></div></div>`;

  const subText = candidates.length > 3
    ? `${candidates.length} passende Titel`
    : (candidates.length === 1 ? '1 passender Titel' : `${candidates.length} passende Titel`);

  $tonightFocusSection.classList.remove('hidden');
  $tonightFocusCard.className = 'tonight-panel';
  $tonightFocusCard.innerHTML = `
    <div class="tonight-panel-head">
      <div class="tonight-panel-title-wrap">
        <h2 class="tonight-panel-title">Heute Abend</h2>
        <span class="tonight-panel-sub">${esc(subText)}</span>
      </div>
      <button type="button" class="tonight-shuffle-btn" id="tonightNextBtn" aria-label="Neue 3 Vorschläge"${candidates.length <= 3 ? ' disabled' : ''}>↻ 3 neue</button>
    </div>
    <div class="tonight-mood-bar" role="group" aria-label="Abend-Filter kombinieren">${moodHtml}</div>
    ${picksHtml}
  `;

  if ($tonightFocusCard.querySelectorAll) {
    $tonightFocusCard.querySelectorAll('[data-tonight-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = items.find((i) => i.id === btn.dataset.tonightId);
        if (target) openDetail(target);
      });
    });
    $tonightFocusCard.querySelectorAll('[data-tonight-mood]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleTonightFilter(btn.dataset.tonightMood || 'all');
        renderTonightFocus();
      });
    });
    $tonightFocusCard.querySelectorAll('[data-tonight-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleTonightFilter('all');
        renderTonightFocus();
        const allChip = $tonightFocusCard.querySelector && $tonightFocusCard.querySelector('[data-tonight-mood="all"]');
        if (allChip && typeof allChip.focus === 'function') {
          try { allChip.focus({ preventScroll: true }); } catch (_) { allChip.focus(); }
        }
      });
    });
  }
  const $nextBtn = document.getElementById('tonightNextBtn');
  if ($nextBtn && candidates.length > 3) {
    $nextBtn.addEventListener('click', () => {
      tonightPickIndex = (tonightPickIndex + 3) % candidates.length;
      renderTonightFocus();
    });
  }
  restoreContainerFocus($tonightFocusCard, focusSel, '[data-tonight-reset="1"]');
}

// Mobbin #422 M5: Retro/Tiimo horizontaler Wochen-Chronologie-Streifen
function renderWeekStrip() {
  if (!$weekStripSection || !$weekStripTrack) return;
  if (activeMainView !== 'list' || !Array.isArray(items) || items.length < 2 || isListFiltered()) {
    $weekStripSection.classList.add('hidden');
    return;
  }
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const sorted = [...items].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  const weekItems = sorted.slice(0, 6);
  $weekStripSection.classList.remove('hidden');
  if ($weekStripCount) {
    const recentCount = sorted.filter((i) => (i.addedAt || 0) >= sevenDaysAgo).length;
    $weekStripCount.textContent = recentCount > 0 ? `${recentCount} neu` : `${items.length} Titel`;
  }
  $weekStripTrack.replaceChildren();
  weekItems.forEach((item) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'week-card';
    const svc = SERVICES.find((s) => s.id === item.serviceId);
    const statusLabel = item.watched ? 'Gesehen' : ((item.addedAt || 0) >= sevenDaysAgo ? 'Neu' : (svc ? svc.name : 'Offen'));
    const statusClass = item.watched ? ' is-seen' : ((item.addedAt || 0) >= sevenDaysAgo ? ' is-new' : '');
    tile.setAttribute('aria-label', `${statusLabel} ${item.title} öffnen`);
    tile.innerHTML = `
      <div class="week-card-media">
        ${item.poster
          ? `<img class="week-card-poster" src="${tmdbPoster(item.poster, 'w185')}" alt="" loading="lazy">`
          : `<div class="week-card-no-poster">🎬</div>`
        }
        <span class="week-card-pill${statusClass}">${esc(statusLabel)}</span>
      </div>
      <span class="week-card-title">${esc(item.title)}</span>
    `;
    tile.addEventListener('click', () => openDetail(item));
    $weekStripTrack.appendChild(tile);
  });
  const addTile = document.createElement('button');
  addTile.type = 'button';
  addTile.className = 'week-card week-card-add';
  addTile.setAttribute('aria-label', 'Hinzufügen: neuen Titel');
  addTile.innerHTML = `
    <span class="week-card-add-plus" aria-hidden="true">+</span>
    <span class="week-card-title">Hinzufügen</span>
  `;
  addTile.addEventListener('click', () => {
    const $add = document.getElementById('btnAdd');
    if ($add) $add.click();
  });
  $weekStripTrack.appendChild(addTile);
}

// Mobbin #422 M3: Turo/Instagram schwebende Daumen-Schnell-Sprung-Pill mobil
function updateMobileJumpPill() {
  if (!$mobileJumpPill) return;
  $mobileJumpPill.classList.add('hidden');
}

// WL-23: Gesehen-Sektion — Leiste immer (ab 1 Titel), Raster nur aufgeklappt.
function renderSeenSection(seen) {
  if (seen.length === 0) {
    $seenSection.classList.add('hidden');
    return;
  }
  $seenSection.classList.remove('hidden');
  $seenCount.textContent = `${seen.length} Titel`;
  const isOpen = !!uiState.seenOpen;
  $seenBar.setAttribute('aria-expanded', String(isOpen));
  $seenBar.classList.toggle('open', isOpen);
  $seenGrid.classList.toggle('hidden', !isOpen);
  if (isOpen) {
    seen.forEach(item => $seenGrid.appendChild(createCard(item)));
  }
}

// WL-23 + #424 M13: Filter-Pille zeigt den aktiven Stand kompakt; Akzent bei Abweichung
// vom Default (Alle · Neu).
function updateFilterPill() {
  const typeLabel = activeFilter === 'movie' ? 'Filme' : activeFilter === 'tv' ? 'Serien' : 'Alle';
  let svcLabel = null;
  if (activeService === '__vorgemerkt__') svcLabel = 'Vorgemerkt';
  else if (activeService) { const _s = SERVICES.find(s => s.id === activeService); svcLabel = (_s && _s.name) || null; }
  const genreLabel = activeGenre !== 'all' ? ((GENRE_FACET_META[activeGenre] && GENRE_FACET_META[activeGenre].label) || null) : null;
  const runtimeLabel = activeRuntime !== 'all' ? (RUNTIME_FACET_LABELS[activeRuntime] || null) : null;
  const moodLabel = activeMood !== 'all' ? (MOOD_FACET_LABELS[activeMood] || null) : null;
  const sortLabel = activeSort === 'rating' ? 'Bewertung' : activeSort === 'alpha' ? 'A–Z' : 'Neu';
  $pillFilterValue.textContent = [typeLabel, svcLabel, genreLabel, runtimeLabel, moodLabel, sortLabel].filter(Boolean).join(' · ');
  const isDefault = activeFilter === 'all'
    && !activeService
    && activeSort === 'added'
    && activeGenre === 'all'
    && activeRuntime === 'all'
    && activeMood === 'all';
  $pillFilter.classList.toggle('pill-active', !isDefault);
}

// Mobbin #424 M14: Floating Mini Active-Item Bar ("Weiter schauen / Trailer")
function miniEntryKey(entry) {
  if (!entry) return '';
  return entry.itemId ? `item:${entry.itemId}` : `tmdb:${entry.type || 'movie'}:${entry.tmdbId || entry.title || ''}`;
}

function setMiniActiveItem(entry) {
  if (!entry || !entry.title) return;
  const normalized = {
    itemId: entry.itemId || null,
    tmdbId: entry.tmdbId || null,
    type: entry.type || 'movie',
    title: entry.title,
    year: entry.year || '',
    poster: entry.poster || null,
    serviceId: entry.serviceId || null,
    trailerKey: entry.trailerKey || null,
    searchQuery: entry.searchQuery || null,
    mode: entry.mode || 'watching',
    updatedAt: Date.now(),
  };
  uiState.miniActive = normalized;
  if (uiState.miniDismissedKey === miniEntryKey(normalized)) {
    delete uiState.miniDismissedKey;
  }
  saveUiState();
  renderMiniActiveBar();
}

function resolveMiniActiveCandidate() {
  const saved = uiState && uiState.miniActive ? uiState.miniActive : null;
  if (saved && saved.title) {
    if (saved.itemId) {
      const liveItem = items.find(i => i.id === saved.itemId);
      if (liveItem && !liveItem.watched) {
        return {
          ...saved,
          title: liveItem.title,
          year: liveItem.year || saved.year,
          poster: liveItem.poster || saved.poster,
          serviceId: liveItem.serviceId != null ? liveItem.serviceId : saved.serviceId,
          mode: pinnedService(liveItem) ? 'pinned' : saved.mode,
          _item: liveItem,
        };
      }
      if (!liveItem && !saved.tmdbId) return null;
    }
    if (uiState.miniDismissedKey !== miniEntryKey(saved)) {
      return saved;
    }
  }

  const pinnedItem = items.find(i => !i.watched && !!pinnedService(i));
  if (pinnedItem) {
    const candidate = {
      itemId: pinnedItem.id,
      tmdbId: pinnedItem.tmdbId,
      type: pinnedItem.type,
      title: pinnedItem.title,
      year: pinnedItem.year || '',
      poster: pinnedItem.poster || null,
      serviceId: pinnedItem.serviceId || null,
      mode: 'pinned',
      _item: pinnedItem,
    };
    if (uiState.miniDismissedKey !== miniEntryKey(candidate)) {
      return candidate;
    }
  }
  return null;
}

function renderMiniActiveBar() {
  if (!$miniActiveBar) return;
  const candidate = resolveMiniActiveCandidate();
  // Toggle body class for mobile #undoBar offset so it never overlaps #miniActiveBar
  if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.remove('has-mini-bar');
  }
  if (!candidate) {
    $miniActiveBar.classList.add('hidden');
    if ($app) $app.classList.remove('has-mini-bar');
    return;
  }

  $miniActiveBar.classList.remove('hidden');
  if ($app) $app.classList.add('has-mini-bar');
  if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.add('has-mini-bar');
  }

  const svc = candidate.serviceId ? SERVICES.find(s => s.id === candidate.serviceId) : null;
  const eyebrowText = candidate.mode === 'trailer'
    ? 'Trailer · Weiter'
    : (candidate.mode === 'pinned' ? 'Angeheftet' : 'Weiter schauen');
  const metaText = [
    svc ? svc.name : null,
    candidate.year || null,
    candidate.type === 'tv' ? 'Serie' : 'Film',
  ].filter(Boolean).join(' · ');
  if ($miniActiveEyebrow) $miniActiveEyebrow.textContent = eyebrowText;
  if ($miniActiveTitle) $miniActiveTitle.textContent = candidate.title;
  if ($miniActiveMeta) $miniActiveMeta.textContent = metaText;
  if ($miniActiveOpenBtn && typeof $miniActiveOpenBtn.setAttribute === 'function') {
    const fullName = [eyebrowText, candidate.title, metaText].filter(Boolean).join(' ');
    $miniActiveOpenBtn.setAttribute('aria-label', `${fullName} öffnen`);
  }
  if ($miniActiveThumb) {
    if (candidate.poster && typeof document.createElement === 'function') {
      const img = document.createElement('img');
      img.src = tmdbPoster(candidate.poster, 'w92');
      img.alt = '';
      img.loading = 'lazy';
      $miniActiveThumb.replaceChildren(img);
    } else {
      $miniActiveThumb.textContent = '🎬';
    }
  }
}

function toggleCardShortlist(item) {
  if (!item || item.watched) return;
  if (isOnShortlist(item.id)) {
    const prevSlot = item.shortlist;
    removeFromShortlist(item.id);
    showUndoBar(`„${item.title}" von Shortlist entfernt`, () => {
      restoreShortlistSlot(item, prevSlot);
      saveItems();
      renderShortlist();
      renderWatchlist();
    });
  } else {
    if (!addToShortlist(item.id)) {
      showAutoAddToast(`Shortlist ist voll (max ${SHORTLIST_MAX})`, 'info');
      return;
    }
    showAutoAddToast(`★ „${item.title}" auf Shortlist`, 'success');
  }
  renderWatchlist();
}

function toggleItemWatched(item) {
  if (!item) return;
  const before = { watched: item.watched, shortlist: item.shortlist };
  item.watched = !item.watched;
  touchItemField(item, 'watched');
  if (item.watched && item.shortlist != null) {
    item.shortlist = null;
    touchItemField(item, 'shortlist');
    reindexShortlist();
  }
  saveItems();
  renderShortlist();
  renderWatchlist();
  if (item.watched) showUndoBar(`„${item.title}" als geschaut markiert`, () => undoWatched(item.id, before));
  else showUndoBar(`„${item.title}" wieder offen`, () => undoWatched(item.id, before));
}

// Mobbin M20: XSS-sichere, ES2018-kompatible <mark>-Hervorhebung ohne innerHTML
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applySearchHighlight(targetEl, rawText, query) {
  if (!targetEl) return;
  const text = rawText == null ? '' : String(rawText);
  const q = query == null ? '' : String(query).trim();
  targetEl.textContent = '';
  if (!q) {
    targetEl.textContent = text;
    return;
  }
  const re = new RegExp(escapeRegExp(q), 'gi');
  let lastIdx = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > lastIdx) {
      targetEl.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
    }
    const mark = document.createElement('mark');
    mark.className = 'search-mark';
    mark.textContent = match[0];
    targetEl.appendChild(mark);
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    targetEl.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function createCard(item, index = 99) {
  const card = document.createElement('article');
  card.className = 'card' + (item.watched ? ' watched' : '') + (inspectedItemId === item.id ? ' is-selected' : '');
  card.dataset.id = item.id;
  const svc = SERVICES.find(s => s.id === item.serviceId);
  // WL-30: Merkmal "manuell", wenn der gezeigte Dienst von Hand gesetzt ist
  const pinned = !!svc && pinnedService(item) === svc.id;
  const overlap = !item.watched ? getOverlapForItem(item) : null;
  const onShort = !item.watched && isOnShortlist(item.id);
  const shortFull = !onShort && isShortlistFull();
  const openLabel = `${item.title} öffnen${pinned ? ', Dienst von dir gesetzt' : ''}${overlap ? `, ${formatSharedLabel(overlap)}` : ''}`;
  const shortLabel = onShort ? `${item.title} von Shortlist entfernen` : `${item.title} zur Shortlist hinzufügen`;
  const watchedLabel = item.watched ? `${item.title} als nicht gesehen markieren` : `${item.title} als geschaut markieren`;
  const posterLoadAttrs = index < 4
    ? 'loading="eager" fetchpriority="high"'
    : 'loading="lazy" decoding="async"';

  card.innerHTML = `
    <div class="card-media">
      ${item.poster
        ? `<img class="card-poster" src="${tmdbPoster(item.poster)}" srcset="${posterSrcset(item.poster)}" sizes="${POSTER_SIZES}" alt="${escAttr(item.title)}" ${posterLoadAttrs}>`
        : `<div class="card-no-poster">🎬</div>`
      }
      <button type="button" class="card-open-trigger" aria-label="${escAttr(openLabel)}"></button>
      <div class="card-overlay">
        <div class="card-title"></div>
        <div class="card-meta">
          <span class="card-year">${esc(item.year)}</span>
          <span class="card-type">${item.type === 'tv' ? 'Serie' : 'Film'}</span>
          ${overlap ? `<span class="card-shared-tag">Gemeinsam</span>` : ''}
        </div>
      </div>
      ${svc
        ? (pinned ? `<div class="card-marker-row">${svcMarkerHtml(svc)}<span class="card-pin-tag">${PIN_ICON}<span class="card-pin-text">manuell</span></span></div>` : svcMarkerHtml(svc))
        : (item.serviceId == null ? `<div class="card-badge-vorgemerkt">${vorgemerktBadgeText(item)}</div>` : '')}
    </div>
    <div class="card-quick-actions" role="group" aria-label="Schnellaktionen für ${escAttr(item.title)}">
      ${!item.watched ? `<button type="button" class="card-qbtn card-qbtn-shortlist${onShort ? ' active' : ''}" data-card-action="shortlist" aria-pressed="${onShort}" aria-label="${escAttr(shortLabel)}" title="${shortFull ? 'Shortlist voll (max 5)' : (onShort ? 'Von Shortlist entfernen' : 'Shortlist')}"${shortFull ? ' disabled' : ''}>
        <span class="card-qbtn-ico" aria-hidden="true">${onShort ? '★' : '☆'}</span>
        <span class="card-qbtn-lbl">Shortlist</span>
      </button>` : ''}
      <button type="button" class="card-qbtn card-qbtn-watched${item.watched ? ' active' : ''}" data-card-action="watched" aria-pressed="${!!item.watched}" aria-label="${escAttr(watchedLabel)}" title="${item.watched ? 'Nicht gesehen' : 'Geschaut'}">
        <span class="card-qbtn-ico" aria-hidden="true">${item.watched ? '↩' : '✓'}</span>
        <span class="card-qbtn-lbl">${item.watched ? 'Offen' : 'Geschaut'}</span>
      </button>
      <button type="button" class="card-qbtn card-qbtn-trailer" data-card-action="trailer" aria-label="Trailer für ${escAttr(item.title)} ansehen" title="Trailer">
        <span class="card-qbtn-ico" aria-hidden="true">▶</span>
        <span class="card-qbtn-lbl">Trailer</span>
      </button>
    </div>
  `;

  applySearchHighlight(card.querySelector('.card-title'), item.title, quickSearchQuery);
  card.querySelector('.card-open-trigger').addEventListener('click', () => openDetail(item));
  const $shortBtn = card.querySelector('.card-qbtn-shortlist');
  if ($shortBtn) {
    $shortBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCardShortlist(item);
    });
  }
  card.querySelector('.card-qbtn-watched').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleItemWatched(item);
  });
  card.querySelector('.card-qbtn-trailer').addEventListener('click', (e) => {
    e.stopPropagation();
    openTrailerForWatchlistItem(item);
  });
  return card;
}

// ---- Render: Search Results ----
// WL-39 Design A: Such-Ausfall steht dort, wo die Ergebnisse stünden.
function outageTitle(kind, base) {
  return kind === 'timeout' ? 'Antwortet gerade zu langsam' : base;
}
function renderSearchError(kind, retry) {
  $searchResults.innerHTML = `
    <div class="outage-box" role="alert">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"></path><path d="M8.5 8.6A5 5 0 0 0 6 18h11"></path><path d="M10.4 5.2A6 6 0 0 1 18 10a4 4 0 0 1 2.7 6.9"></path></svg>
      <div class="outage-title">${outageTitle(kind, 'Suche gerade nicht erreichbar')}</div>
      <div class="outage-text">Der Dienst antwortet nicht. Deine Liste ist davon nicht betroffen.</div>
      <button type="button" class="btn-outage-primary">Nochmal versuchen</button>
    </div>`;
  const btn = $searchResults.querySelector('.btn-outage-primary');
  btn.addEventListener('click', retry);
  btn.focus();
}

function undoAddedItem(itemId) {
  const idx = items.findIndex((i) => String(i.id) === String(itemId));
  if (idx === -1) return;
  const removed = items.splice(idx, 1)[0];
  if (typeof SyncMerge !== 'undefined') {
    deletedItems.push(SyncMerge.makeTombstone(removed));
  }
  saveItems();
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
}

async function quickAddSearchResult(result) {
  if (!result) return;
  const tmdbType = getTypeTag(result);
  const exists = items.find(i => i.tmdbId === result.id && i.type === tmdbType);
  if (exists) {
    closeAddModal();
    openDetail(exists);
    return;
  }
  const title = getTitle(result);
  const now = Date.now();
  const item = {
    id: now.toString(36) + Math.random().toString(36).substring(2, 6),
    tmdbId: result.id,
    title,
    year: getYear(result),
    type: tmdbType,
    poster: result.poster_path || null,
    backdrop: result.backdrop_path || null,
    overview: result.overview || '',
    rating: result.vote_average ? Math.round(result.vote_average * 10) / 10 : null,
    genreIds: Array.isArray(result.genre_ids) ? result.genre_ids : undefined,
    serviceId: null,
    watched: false,
    addedAt: now,
    updatedAt: now,
    providers: null,
  };
  items.unshift(item);
  saveItems();
  closeAddModal();
  renderFilterBar();
  renderWatchlist();
  showUndoBar(`„${title}“ gemerkt`, () => undoAddedItem(item.id));

  try {
    const prov = await fetchProviders(item.tmdbId, item.type, item.title);
    if (prov && items.includes(item)) {
      const changed = applyProviders(item, prov);
      if (changed) {
        saveItems();
        renderFilterBar();
        renderWatchlist();
      }
    }
  } catch (_) {}
}

function renderSearchResults(results) {
  if (results === null) {
    $searchResults.innerHTML = '<div class="search-loading">Suche...</div>';
    return;
  }

  if (results.length === 0) {
    $searchResults.innerHTML = '<div class="search-empty">Keine Ergebnisse</div>';
    return;
  }

  $searchResults.innerHTML = results.map(r => {
    const tmdbType = getTypeTag(r);
    const onList = items.some(i => i.tmdbId === r.id && i.type === tmdbType);
    const title = getTitle(r);
    return `
    <div class="search-result" role="button" tabindex="0" data-id="${r.id}" data-type="${r.media_type}">
      <img class="result-poster"
           src="${tmdbPoster(r.poster_path, 'w92') || ''}"
           alt=""
           onerror="this.src='';this.style.background='#222'">
      <div class="result-info">
        <div class="result-title">${esc(title)}</div>
        <div class="result-meta">${esc(getYear(r))} · ${getType(r)}</div>
        ${r.overview ? `<div class="result-overview">${esc(r.overview)}</div>` : ''}
      </div>
      <button type="button" class="result-quick-add${onList ? ' is-on-list' : ''}" data-quick-add="${r.id}" aria-label="${escAttr(onList ? title + ' öffnen' : title + ' direkt merken')}">${onList ? '✓' : '+'}</button>
    </div>`;
  }).join('');

  $searchResults.querySelectorAll('.search-result').forEach(el => {
    const tmdbId = parseInt(el.dataset.id, 10);
    const result = results.find(r => r.id === tmdbId);
    const choose = () => {
      if (result) selectResult(result);
    };
    const quickBtn = el.querySelector('.result-quick-add');
    if (quickBtn) {
      quickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (result) quickAddSearchResult(result);
      });
    }
    el.addEventListener('click', choose);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); }
    });
  });
}

// ---- Render: Service Grid with Availability ----
function renderServiceGrid(available) {
  const flatSet = new Set((available && available.flat) || []);
  const allAvailable = new Set([
    ...((available && available.flat) || []),
    ...((available && available.rent) || []),
    ...((available && available.buy) || []),
  ]);

  $serviceGrid.innerHTML = SERVICES.map(svc => {
    const isFlat = flatSet.has(svc.id);
    const isAvail = allAvailable.has(svc.id);
    const classes = ['service-btn'];
    if (isFlat) classes.push('available');
    else if (!isAvail && allAvailable.size > 0) classes.push('unavailable');
    const availCue = isFlat ? ' <span class="visually-hidden">(verfügbar)</span>' : '';

    return `<button type="button" class="${classes.join(' ')}" data-service="${svc.id}" aria-pressed="false" style="--svc-color:${svc.color}">
      ${svcInlineLogoHtml(svc)}<span>${esc(svc.name)}${availCue}</span>
    </button>`;
  }).join('');

  $serviceGrid.querySelectorAll('.service-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      $serviceGrid.querySelectorAll('.service-btn').forEach(b => {
        b.classList.remove('selected');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('selected');
      btn.setAttribute('aria-pressed', 'true');
      selectedService = btn.dataset.service;
      $btnSave.disabled = false;
    });
  });

  // WL-28: den besten Anbieter vorwaehlen (flat ist nach Rang sortiert)
  if (flatSet.size > 0) {
    const autoId = available.flat[0];
    const autoBtn = $serviceGrid.querySelector(`[data-service="${autoId}"]`);
    if (autoBtn) {
      autoBtn.classList.add('selected');
      autoBtn.setAttribute('aria-pressed', 'true');
      selectedService = autoId;
      $btnSave.disabled = false;
    }
  }
}

// ---- Select TMDB Result ----
async function selectResult(result) {
  selectedTmdb = result;
  selectedService = null;
  availableServices = [];

  // Show service selection
  $searchResults.classList.add('hidden');
  $serviceSelect.classList.remove('hidden');
  document.querySelector('.search-wrapper').classList.add('hidden');

  $selectedTitle.innerHTML = `
    <img src="${tmdbPoster(result.poster_path, 'w92') || ''}" alt="">
    <div>
      <div class="selected-title-text">${esc(getTitle(result))}</div>
      <div class="selected-title-sub">${esc(getYear(result))} · ${getType(result)}</div>
    </div>
  `;

  // Render grid without availability first
  renderServiceGrid({});
  $btnSave.disabled = true;

  // WL-4: Fokus auf den ersten Dienst setzen (Tastatur / Fernbedienung)
  setTimeout(() => {
    if (selectedTmdb !== result) return;
    const firstBtn = $serviceGrid.querySelector('.service-btn');
    if (firstBtn && typeof firstBtn.focus === 'function') firstBtn.focus();
  }, 0);

  runAvailabilityCheck(result);
}

// WL-4: Aus Schritt 2 zurück zu den Suchtreffern, ohne die Suche zu verlieren
function returnToAddSearch() {
  selectedTmdb = null;
  selectedService = null;
  availableServices = [];
  const availEl = document.getElementById('availabilityInfo');
  if (availEl) availEl.remove();
  $serviceSelect.classList.add('hidden');
  document.querySelector('.search-wrapper').classList.remove('hidden');
  $searchResults.classList.remove('hidden');
  if ($searchInput && typeof $searchInput.focus === 'function') $searchInput.focus();
}

// WL-39 Design A: Ausfall der Prüfung ≠ „keine Verfügbarkeit". Das Raster bleibt
// wählbar, Speichern geht nach manueller Wahl; „Nochmal prüfen" wiederholt.
async function runAvailabilityCheck(result) {
  const availContainer = document.getElementById('availabilityInfo');
  if (availContainer) availContainer.remove();
  const loadingEl = document.createElement('div');
  loadingEl.id = 'availabilityInfo';
  loadingEl.className = 'availability-loading';
  loadingEl.innerHTML = '<div class="spinner"></div> Verfügbarkeit wird geprüft...';
  $serviceGrid.parentNode.insertBefore(loadingEl, $serviceGrid);

  const info = {};
  const providers = await fetchProviders(result.id, result.media_type, getTitle(result), info);
  if (selectedTmdb !== result) return; // anderer Titel gewählt oder Dialog geschlossen

  const infoEl = document.getElementById('availabilityInfo');
  if (!providers) {
    availableServices = { ...EMPTY_PROVIDERS };
    if (infoEl) {
      infoEl.className = 'availability-info availability-outage';
      infoEl.innerHTML = `
        <div class="outage-title amber">${outageTitle(info.failKind, 'Verfügbarkeit konnte nicht geprüft werden')}</div>
        <div class="outage-text">Wähle den Dienst selbst oder prüfe es gleich noch einmal.</div>
        <button type="button" class="btn-outage-outline">Nochmal prüfen</button>`;
      infoEl.setAttribute('role', 'alert');
      infoEl.querySelector('.btn-outage-outline').addEventListener('click', () => runAvailabilityCheck(result));
    }
    return; // Raster unverändert wählbar; ein schon gewählter Dienst bleibt
  }
  availableServices = providers;

  if (infoEl) {
    if (providers.flat.length > 0) {
      const names = providers.flat.map(id => { const _s = SERVICES.find(s => s.id === id); return _s && _s.name; }).filter(Boolean);
      infoEl.className = 'availability-info';
      infoEl.innerHTML = `✓ Ohne Zusatzkosten bei: ${esc(names.join(', '))}`;
    } else if ((providers.rentOnly || []).length > 0) {
      infoEl.className = 'availability-info not-found';
      infoEl.innerHTML = `⚡ Nur leihbar: ${esc(providers.rentOnly.join(', '))}`;
    } else {
      infoEl.className = 'availability-info not-found';
      infoEl.innerHTML = '⚠ Keine Streaming-Verfügbarkeit in DE gefunden';
    }
  }

  // Re-render grid with availability
  const keep = selectedService;
  renderServiceGrid(providers);
  if (keep && !providers.flat.length) {
    const btn = $serviceGrid.querySelector(`[data-service="${keep}"]`);
    if (btn) { btn.classList.add('selected'); btn.setAttribute('aria-pressed', 'true'); selectedService = keep; $btnSave.disabled = false; }
  }
}

// ---- Add Item ----
function addItem() {
  if (!selectedTmdb || !selectedService) return;

  // Check for duplicate
  const exists = items.find(i => i.tmdbId === selectedTmdb.id && i.type === getTypeTag(selectedTmdb));
  if (exists) {
    closeAddModal();
    openDetail(exists);
    return;
  }

  const item = {
    id: Date.now().toString(36) + Math.random().toString(36).substring(2, 6),
    tmdbId: selectedTmdb.id,
    title: getTitle(selectedTmdb),
    year: getYear(selectedTmdb),
    type: getTypeTag(selectedTmdb),
    poster: selectedTmdb.poster_path,
    backdrop: selectedTmdb.backdrop_path,
    overview: selectedTmdb.overview || '',
    rating: selectedTmdb.vote_average ? Math.round(selectedTmdb.vote_average * 10) / 10 : null,
    genreIds: Array.isArray(selectedTmdb.genre_ids) ? selectedTmdb.genre_ids : undefined,
    serviceId: selectedService,
    watched: false,
    addedAt: Date.now(),
    updatedAt: Date.now(),
    providers: availableServices,
  };

  items.unshift(item);
  saveItems();
  closeAddModal();
  renderFilterBar();
  renderWatchlist();
  showUndoBar(`„${item.title}“ hinzugefügt`, () => undoAddedItem(item.id));
}

// ---- Detail View (W14: Desktop-Inspektor >=960px + Natives <dialog> Bottom-Sheet <960px) ----
let detailRequestId = 0; // race condition guard

function isDesktopInspectorMode() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(min-width: 960px)').matches
    && activeMainView === 'list'
    && !!$detailInspector
    && !!$listWorkspace;
}

function getDetailTargets() {
  if (inspectedItemId && $detailInspector && !$detailInspector.classList.contains('hidden')) {
    return {
      mode: 'inspector',
      root: $detailInspector,
      backdrop: $detailInspectorBackdrop,
      content: $detailInspectorContent,
    };
  }
  return {
    mode: 'dialog',
    root: $detailModal,
    backdrop: document.getElementById('detailBackdrop'),
    content: document.getElementById('detailContent'),
  };
}

function closeDesktopInspector(opts = {}) {
  inspectedItemId = null;
  if (!opts.keepActiveItem && !detailReopenItem) {
    activeDetailItem = null;
  }
  if (!$detailInspector || !$listWorkspace) return;
  $detailInspector.classList.add('hidden');
  $listWorkspace.classList.remove('has-inspector');
  document.querySelectorAll('.card.is-selected').forEach((el) => el.classList.remove('is-selected'));
}

function detailBookmarkAnchorHtml(item) {
  const onSl = isOnShortlist(item.id);
  const full = !onSl && isShortlistFull();
  const label = onSl ? 'Gemerkt' : 'Merken';
  const aria = onSl ? 'Gemerkt — von Shortlist entfernen' : 'Merken — auf Shortlist setzen';
  return `<button type="button" class="detail-bookmark-anchor${onSl ? ' is-saved' : ''}" data-detail-bookmark="1" data-id="${escAttr(item.id)}" aria-pressed="${onSl}" aria-label="${escAttr(aria)}"${full ? ' disabled title="Shortlist voll (max 5)"' : ''}><span class="detail-bookmark-icon" aria-hidden="true">${onSl ? '★' : '☆'}</span><span class="detail-bookmark-label">${label}</span></button>`;
}

function syncDetailBookmarkUi(container, item) {
  if (!container || !item) return;
  const onSl = isOnShortlist(item.id);
  const full = !onSl && isShortlistFull();
  const anchor = container.querySelector('.detail-bookmark-anchor');
  if (anchor) {
    anchor.classList.toggle('is-saved', onSl);
    anchor.setAttribute('aria-pressed', String(onSl));
    anchor.setAttribute('aria-label', onSl ? 'Gemerkt — von Shortlist entfernen' : 'Merken — auf Shortlist setzen');
    anchor.disabled = full;
    if (full) anchor.setAttribute('title', 'Shortlist voll (max 5)');
    else anchor.removeAttribute('title');
    const iconEl = anchor.querySelector('.detail-bookmark-icon');
    const labelEl = anchor.querySelector('.detail-bookmark-label');
    if (iconEl) iconEl.textContent = onSl ? '★' : '☆';
    if (labelEl) labelEl.textContent = onSl ? 'Gemerkt' : 'Merken';
  }
  const slBtn = container.querySelector('.btn-shortlist');
  if (slBtn) {
    slBtn.classList.toggle('on-shortlist', onSl);
    slBtn.setAttribute('aria-pressed', String(onSl));
    slBtn.disabled = full;
    if (full) slBtn.setAttribute('title', 'Shortlist voll (max 5)');
    else slBtn.removeAttribute('title');
    slBtn.textContent = onSl ? '★ Shortlist' : '☆ Shortlist';
  }
}

async function openDetail(item) {
  const requestId = ++detailRequestId;
  activeDetailItem = item;
  let svc = SERVICES.find(s => s.id === item.serviceId);
  const useInspector = isDesktopInspectorMode();

  setMiniActiveItem({
    itemId: item.id,
    tmdbId: item.tmdbId,
    type: item.type,
    title: item.title,
    year: item.year,
    poster: item.poster,
    serviceId: item.serviceId,
    mode: pinnedService(item) ? 'pinned' : 'watching',
  });

  if (useInspector && $detailModal.classList.contains('open')) {
    closeDetailModal({ keepActiveItem: true });
  }
  if (!useInspector && inspectedItemId) {
    closeDesktopInspector({ keepActiveItem: true });
  }

  const $backdrop = useInspector ? $detailInspectorBackdrop : document.getElementById('detailBackdrop');
  const $content = useInspector ? $detailInspectorContent : document.getElementById('detailContent');
  if (!$backdrop || !$content) return;

  if (item.backdrop) {
    $backdrop.style.backgroundImage = `url(${tmdbBackdrop(item.backdrop)})`;
  } else if (item.poster) {
    $backdrop.style.backgroundImage = `url(${tmdbPoster(item.poster, 'w780')})`;
  } else {
    $backdrop.style.backgroundImage = 'none';
    $backdrop.style.background = 'linear-gradient(135deg, #222, #333)';
  }
  if (item.poster) {
    $backdrop.innerHTML = `<img class="detail-poster-img" src="${tmdbPoster(item.poster, 'w500')}" alt="${escAttr(item.title)}" loading="eager">`;
  } else {
    $backdrop.textContent = '';
  }

  const ratingPct = item.rating ? Math.round(item.rating * 10) : null;
  let $closeBtn = null;
  if (!useInspector) {
    const $modal = $detailModal.querySelector('.detail-modal');
    $closeBtn = $modal.querySelector('.detail-close');
    if (!$closeBtn) {
      $closeBtn = document.createElement('button');
      $closeBtn.className = 'detail-close';
      $closeBtn.setAttribute('aria-label', 'Schließen');
      $closeBtn.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      $modal.appendChild($closeBtn);
    }
    $closeBtn.onclick = closeDetailModal;
  }

  const titleId = useInspector ? 'detailInspectorTitle' : 'detailModalTitle';
  const overlap = !item.watched ? getOverlapForItem(item) : null;
  $content.innerHTML = `
    <div class="detail-top-bar">
      <div class="detail-head" id="detailHead">${detailHeadHtml(item, svc)}</div>
      ${!item.watched ? detailBookmarkAnchorHtml(item) : ''}
    </div>
    <h2 class="detail-title" id="${titleId}">${esc(item.title)}</h2>
    <div class="detail-meta">
      ${ratingPct ? `<span class="detail-match">${ratingPct}% Match</span>` : ''}
      <span>${esc(item.year)}</span>
      <span>·</span>
      <span>${item.type === 'tv' ? 'Serie' : 'Film'}</span>
      ${item.recommendedBy ? `<span>·</span><span>Empfohlen von ${esc(item.recommendedBy)}</span>` : ''}
    </div>
    ${overlap ? `<div class="detail-shared-note">Gemeinsam · ${esc(formatSharedLabel(overlap))}</div>` : ''}
    ${item.overview ? `<p class="detail-overview">${esc(item.overview)}</p>` : ''}
    <div id="detailPinNote"></div>
    <div id="detailProviders"></div>
    <div class="detail-actions">
      ${detailCtaHtml(item, svc)}
      <div class="detail-pin-slot" id="detailPinSlot"></div>
      <div class="detail-actions-row">
        <button class="btn-trailer" type="button" data-id="${item.id}">▶ Trailer</button>
        <button class="btn-share" type="button" data-id="${item.id}">↗ Teilen</button>
        ${!item.watched ? `<button class="btn-shortlist${isOnShortlist(item.id) ? ' on-shortlist' : ''}" data-id="${item.id}" aria-pressed="${isOnShortlist(item.id)}"${!isOnShortlist(item.id) && isShortlistFull() ? ' disabled title="Shortlist voll (max 5)"' : ''}>
          ${isOnShortlist(item.id) ? '★ Shortlist' : '☆ Shortlist'}
        </button>` : ''}
        <button class="btn-watched" data-id="${item.id}">
          ${item.watched ? '↩ Nicht gesehen' : '✓ Geschaut'}
        </button>
        <button class="btn-remove" data-id="${item.id}">Entfernen</button>
      </div>
      <div class="detail-pin-slot" id="detailUnpinSlot"></div>
      <div class="detail-source">
        <span>Verfügbarkeit: JustWatch</span>
        <a href="${tmdbWatchUrl(item)}" target="_blank" rel="noopener" aria-label="${item.serviceId ? 'Auf TMDB ansehen' : 'Angebote auf TMDB'} (öffnet neuen Tab)">${item.serviceId ? 'Auf TMDB ansehen' : 'Angebote auf TMDB'} ↗</a>
      </div>
    </div>
  `;

  const closeCurrentDetail = () => {
    if (useInspector) closeDesktopInspector();
    else closeDetailModal();
  };

  // Bind actions
  const $trailerBtn = $content.querySelector('.btn-trailer');
  if ($trailerBtn) {
    $trailerBtn.addEventListener('click', () => openTrailerForWatchlistItem(item));
  }
  const $shareBtn = $content.querySelector('.btn-share');
  if ($shareBtn) {
    $shareBtn.addEventListener('click', () => {
      shareWatchlistContent({
        title: item.title,
        year: item.year,
        type: item.type,
        tmdbId: item.tmdbId,
        serviceLabel: svc ? svc.name : '',
        trailerKey: null,
      });
    });
  }

  const $bookmarkAnchor = $content.querySelector('.detail-bookmark-anchor');
  if ($bookmarkAnchor) {
    $bookmarkAnchor.addEventListener('click', () => {
      toggleCardShortlist(item);
      syncDetailBookmarkUi($content, item);
    });
  }

  const $shortlistBtn = $content.querySelector('.btn-shortlist');
  if ($shortlistBtn) {
    $shortlistBtn.addEventListener('click', () => {
      if (!useInspector) closeDetailModal();
      toggleCardShortlist(item);
      syncDetailBookmarkUi($content, item);
      if (useInspector && inspectedItemId === item.id) openDetail(item);
    });
  }

  $content.querySelector('.btn-watched').addEventListener('click', () => {
    closeCurrentDetail();
    toggleItemWatched(item);
  });

  $content.querySelector('.btn-remove').addEventListener('click', () => {
    const snapshot = { ...item };
    const index = items.indexOf(item);
    // WL-33: Marker statt nur entfernen, damit andere Geraete mitloeschen
    if (typeof SyncMerge !== 'undefined') deletedItems.push(SyncMerge.makeTombstone(item));
    items = items.filter(i => i.id !== item.id);
    // Re-index shortlist after removal
    reindexShortlist();
    saveItems();
    closeCurrentDetail();
    renderShortlist();
    renderFilterBar();
    renderWatchlist();
    showUndoBar(`„${item.title}" entfernt`, () => undoRemove(snapshot, index));
  });

  if (useInspector) {
    inspectedItemId = item.id;
    $detailInspector.classList.remove('hidden');
    $listWorkspace.classList.add('has-inspector');
    if ($detailInspectorContent) $detailInspectorContent.scrollTop = 0;
    document.querySelectorAll('.card.is-selected').forEach((el) => el.classList.remove('is-selected'));
    document.querySelectorAll(`.card[data-id="${CSS.escape(item.id)}"]`).forEach((el) => el.classList.add('is-selected'));
  } else {
    $detailModal.classList.add('open');
    if (typeof $detailModal.showModal === 'function') {
      if (!$detailModal.open) $detailModal.showModal();
    } else {
      $detailModal.setAttribute('open', '');
    }
    resetOverlayScroll($detailModal);
    openOverlay($detailModal, () => { if ($closeBtn) $closeBtn.focus(); });
  }

  refreshDetailPin(item);

  // Fetch fresh providers in background
  const $providers = $content.querySelector('#detailProviders');
  $providers.innerHTML = '<div class="availability-loading"><div class="spinner"></div> Verfügbarkeit prüfen...</div>';

  const providers = await fetchProviders(item.tmdbId, item.type, item.title);

  // Race condition guard: only update if this is still the active detail view
  if (requestId !== detailRequestId) return;

  // A vorgemerkt item may now have a provider — promote it. Re-bind svc and
  // re-render the header badge (which was absent while service-less).
  if (!providers) {
    $providers.innerHTML = '<div class="availability-info not-found">⚠ Verfügbarkeit gerade nicht prüfbar</div>';
    return;
  }

  // WL-28: frischer Stand gilt — bester Anbieter, oder vorgemerkt ohne Angebot.
  // WL-30: ein von Hand gesetzter Dienst bleibt (applyProviders).
  const change = applyProviders(item, providers);
  if (change) saveItems();
  else saveItemsLocal();  // nur checkedAt neu — kein PUT /sync je Oeffnen
  $providers.dataset.loaded = '1';
  refreshDetailPin(item);
  if (change && change !== 'updated') {
    renderFilterBar();
    renderWatchlist();
  }
}

// WL-30: Kopf der Detailansicht — Dienst-Badge, bei Pin mit Merkmal "manuell".
function detailHeadHtml(item, svc) {
  if (!svc) return '';
  const tag = pinnedService(item) === svc.id
    ? `<span class="detail-pin-tag">${PIN_ICON}manuell</span>` : '';
  return detailServiceBadgeHtml(svc) + tag;
}

// WL-30: Hinweis, warum der Dienst bleibt — je nach dem, was JustWatch fuer DE kennt.
function pinNoteText(item) {
  const id = pinnedService(item);
  const _pinSvc = SERVICES.find(s => s.id === id); const name = (_pinSvc && _pinSvc.name) || id;
  const flat = (item.providers && item.providers.flat) || [];
  if (flat.includes(id)) return `Von dir gesetzt: ${name}. JustWatch führt den Titel dort ebenfalls.`;
  if (flat.length === 0) return `Von dir gesetzt: ${name}. JustWatch kennt für Deutschland kein Streaming-Angebot bei deinen Diensten, die automatische Prüfung ändert den Dienst deshalb nicht.`;
  return `Von dir gesetzt: ${name}. JustWatch führt den Titel für Deutschland bei einem anderen deiner Dienste, die automatische Prüfung ändert deinen Dienst trotzdem nicht.`;
}

// Anbieter-Liste der Detailansicht aus item.providers — WL-28: getrennt nach
// freier Mediathek und Abo.
function detailProvidersHtml(item) {
  const providers = item.providers || EMPTY_PROVIDERS;
  const pinned = !item.watched && pinnedService(item);
  let providerHtml = '';
  const chip = (svcId) => {
    const s = SERVICES.find(x => x.id === svcId);
    if (!s) return '';
    const isCurrent = svcId === item.serviceId;
    if (s.logo) {
      // WL-25: neutrale Mini-Chips mit Kachel + Name; is-current als
      // DOM-Marker, damit der Logo-Fallback die Deckkraft korrekt
      // restaurieren kann. Nicht-current dimmt via CSS auf 0.7.
      return `<div class="detail-provider-badge with-logo${isCurrent ? ' is-current' : ''}">${svcInlineLogoHtml(s)}${esc(s.name)}</div>`;
    }
    const provColor = isCurrent ? `;color:${badgeTextColor(s.color)}` : ';opacity:0.7';
    return `<div class="detail-provider-badge${isCurrent ? ' is-current' : ''}" style="background:${s.color}${provColor}">${esc(s.name)}</div>`;
  };
  const freeIds = providers.flat.filter(id => { const _x = SERVICES.find(x => x.id === id); return _x && _x.free; });
  const aboIds = providers.flat.filter(id => { const _x = SERVICES.find(x => x.id === id); return !(_x && _x.free); });
  if (freeIds.length > 0) {
    providerHtml += `<div class="detail-provider-type">Kostenlos in der Mediathek:</div><div class="detail-providers">${freeIds.map(chip).join('')}</div>`;
  }
  if (aboIds.length > 0) {
    providerHtml += `<div class="detail-provider-type">In deinen Abos:</div><div class="detail-providers">${aboIds.map(chip).join('')}</div>`;
  }

  // WL-30: bei Pin sagt die Hinweiszeile, was JustWatch kennt — keine Warnung doppelt
  if (providers.flat.length === 0 && (providers.rentOnly || []).length > 0) {
    const waitNote = item.watched || pinned ? '' : ' Kein Abo und keine Mediathek hat den Titel gerade, er bleibt vorgemerkt und wird bei jedem Öffnen der App neu geprüft.';
    providerHtml += `<div class="availability-info not-found" style="margin-top:8px">Nur leihbar: ${esc(providers.rentOnly.join(', '))}.${waitNote}</div>`;
  } else if (providers.flat.length === 0 && !pinned) {
    providerHtml += `<div class="availability-info not-found" style="margin-top:8px">⚠ Aktuell keine Streaming-Verfügbarkeit in DE gefunden</div>`;
  }
  return providerHtml;
}

// WL-30: alles, was am Pin haengt, neu zeichnen — Kopf, Hinweis, CTA, Pin-Knoepfe
// und (nach der Pruefung) die Anbieter-Liste. Liest nur item.
function refreshDetailPin(item) {
  const { content: $content } = getDetailTargets();
  if (!$content) return;
  const svc = SERVICES.find(s => s.id === item.serviceId);
  const pinned = pinnedService(item);
  const open = !item.watched;
  const $head = $content.querySelector('#detailHead');
  if ($head) $head.innerHTML = detailHeadHtml(item, svc);
  const $note = $content.querySelector('#detailPinNote');
  if ($note) $note.innerHTML = open && pinned ? `<div class="detail-pin-note">${esc(pinNoteText(item))}</div>` : '';
  const $cta = $content.querySelector('.btn-primary-cta, .detail-cta-slot');
  if ($cta) $cta.outerHTML = detailCtaHtml(item, svc);
  const $pinSlot = $content.querySelector('#detailPinSlot');
  if ($pinSlot) {
    if (open && !pinned) {
      const cur = item.serviceId;
      const aboChips = SERVICES.filter(s => !s.free).map(s => pinChipHtml(s, cur)).join('');
      const freeChips = SERVICES.filter(s => s.free).map(s => pinChipHtml(s, cur)).join('');
      $pinSlot.innerHTML = `
        <button class="btn-pin" type="button" aria-expanded="false">${PIN_ICON}Ich sehe es bei …</button>
        <div class="detail-inline-pin-panel hidden" id="detailInlinePinPanel">
          <div class="pin-group-label">Deine Abos</div>
          <div class="pin-grid">${aboChips}</div>
          <div class="pin-group-label">Mediatheken</div>
          <div class="pin-grid">${freeChips}</div>
        </div>`;
      const $b = $pinSlot.querySelector('.btn-pin');
      const $panel = $pinSlot.querySelector('.detail-inline-pin-panel');
      if ($b) {
        $b.addEventListener('click', () => {
          if (!$panel || !$panel.classList) {
            openPinSheet(item);
            return;
          }
          const hidden = $panel.classList.toggle('hidden');
          $b.setAttribute('aria-expanded', String(!hidden));
        });
      }
      if (typeof $pinSlot.querySelectorAll === 'function') {
        $pinSlot.querySelectorAll('.pin-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            if (chip.dataset && chip.dataset.svc) pinService(item, chip.dataset.svc);
          });
        });
      }
    } else {
      $pinSlot.replaceChildren();
    }
  }
  const $unpinSlot = $content.querySelector('#detailUnpinSlot');
  if ($unpinSlot) {
    $unpinSlot.innerHTML = open && pinned ? '<button class="btn-unpin" type="button">Automatisch prüfen lassen</button>' : '';
    const $b = $unpinSlot.querySelector('.btn-unpin');
    if ($b) $b.addEventListener('click', () => unpinService(item));
  }
  const $providers = $content.querySelector('#detailProviders');
  if ($providers && $providers.dataset.loaded) $providers.innerHTML = detailProvidersHtml(item);
}

// ---- Pin-Sheet (WL-30) ----
let pinItem = null;
let pinPrevFocus = null;  // Opener der Detailansicht — ueberlebt das Sheet

function pinChipHtml(s, current) {
  const isCurrent = current === s.id;
  return `<button class="pin-chip${isCurrent ? ' is-current' : ''}" type="button" data-svc="${s.id}" aria-pressed="${isCurrent}">${svcInlineLogoHtml(s)}<span>${esc(s.name)}</span></button>`;
}

function openPinSheet(item) {
  pinItem = item;
  const prevFocus = ($detailModal && _overlayFocusMap.get($detailModal)) || lastFocused;
  if ($detailModal && $detailModal.open) {
    detailReopenItem = item;
    closeDetailModal();
  }
  const current = pinnedService(item) || item.serviceId;
  document.getElementById('pinGridAbo').innerHTML = SERVICES.filter(s => !s.free).map(s => pinChipHtml(s, current)).join('');
  document.getElementById('pinGridFree').innerHTML = SERVICES.filter(s => s.free).map(s => pinChipHtml(s, current)).join('');
  pinPrevFocus = prevFocus;
  $pinModal.classList.add('open');
  resetOverlayScroll($pinModal);
  openOverlay($pinModal, () => { const c = $pinModal.querySelector('.pin-chip'); if (c) c.focus(); });
}

function closePinSheet() {
  $pinModal.classList.remove('open');
  closeOverlay($pinModal);
  pinItem = null;
  if (detailReopenItem) {
    const itemToReopen = detailReopenItem;
    detailReopenItem = null;
    openDetail(itemToReopen);
  } else if ($detailModal.classList.contains('open')) {
    setBackgroundInert(true);
    lastFocused = pinPrevFocus;
    _overlayFocusMap.set($detailModal, pinPrevFocus);
  }
  pinPrevFocus = null;
}

// Die Karten werden neu gezeichnet, waehrend die Detailansicht offen ist: den
// gemerkten Opener auf die neue Karte umhaengen, sonst faellt der Fokus beim
// Schliessen auf body (qa#1-Hinweis b).
function refocusOpenerCard(item) {
  if (lastFocused && lastFocused.isConnected) return;
  const card = document.querySelector(`.card[data-id="${CSS.escape(item.id)}"]`);
  if (card) {
    lastFocused = card;
    if ($detailModal) _overlayFocusMap.set($detailModal, card);
  }
}

function restorePinState(item, prevPinned, prevServiceId) {
  if (!item) return;
  if (prevPinned) item.pinnedServiceId = prevPinned;
  else delete item.pinnedServiceId;
  item.serviceId = prevServiceId;
  item.updatedAt = Date.now();
  saveItems();
  refreshDetailPin(item);
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
}

function pinService(item, id) {
  if (!SERVICES.some(s => s.id === id)) return;
  const prevPinned = item.pinnedServiceId || null;
  const prevServiceId = item.serviceId != null ? item.serviceId : null;
  item.pinnedServiceId = id;
  item.serviceId = id;
  touchItemField(item, 'pinnedServiceId');
  saveItems();
  refreshDetailPin(item);
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
  setMiniActiveItem({
    itemId: item.id,
    tmdbId: item.tmdbId,
    type: item.type,
    title: item.title,
    year: item.year,
    poster: item.poster,
    serviceId: item.serviceId,
    mode: 'pinned',
  });
  const svcObj = SERVICES.find(s => s.id === id);
  showUndoBar(`Dienst auf ${(svcObj && svcObj.name) || id} gesetzt`, () => restorePinState(item, prevPinned, prevServiceId));
  refocusOpenerCard(item);
}

// Pin loesen: sofort nach dem zuletzt geprueften Stand einstufen (WL-28-Regeln).
function unpinService(item) {
  const prevPinned = item.pinnedServiceId || null;
  const prevServiceId = item.serviceId != null ? item.serviceId : null;
  delete item.pinnedServiceId;
  touchItemField(item, 'pinnedServiceId');
  applyProviders(item, item.providers || { ...EMPTY_PROVIDERS });
  saveItems();
  refreshDetailPin(item);
  renderFilterBar();
  renderShortlist();
  renderWatchlist();
  showUndoBar('Dienst-Fixierung gelöst', () => restorePinState(item, prevPinned, prevServiceId));
  refocusOpenerCard(item);
  const $pin = document.querySelector('#detailPinSlot .btn-pin');
  if ($pin) $pin.focus();
}

function closeDetailModal(opts = {}) {
  if ($detailModal.open && typeof $detailModal.close === 'function') {
    $detailModal.close();
  } else if (typeof $detailModal.removeAttribute === 'function') {
    $detailModal.removeAttribute('open');
  }
  if ($detailModal.classList.contains('open')) {
    $detailModal.classList.remove('open');
    closeOverlay($detailModal);
  }
  if (!opts.keepActiveItem && !detailReopenItem) {
    activeDetailItem = null;
  }
}

// ---- Add Modal ----
function openAddModal(prefillQuery) {
  if (!SYNC_ENABLED) {
    openSyncModal();
    return;
  }
  resetAddModal();
  $addModal.classList.add('open');
  resetOverlayScroll($addModal);
  openOverlay($addModal, null);
  if (typeof prefillQuery === 'string' && prefillQuery.trim()) {
    const q = prefillQuery.trim();
    $searchInput.value = q;
    $searchClear.classList.remove('hidden');
    $searchInput.dispatchEvent(new Event('input'));
  }
  setTimeout(() => $searchInput.focus(), 300);
}

function closeAddModal() {
  $addModal.classList.remove('open');
  closeOverlay($addModal);
  resetAddModal();
}

function resetAddModal() {
  searchSeq++;
  clearTimeout(searchTimeout);
  $searchInput.value = '';
  $searchClear.classList.add('hidden');
  $searchResults.replaceChildren();
  $searchResults.classList.remove('hidden');
  $serviceSelect.classList.add('hidden');
  document.querySelector('.search-wrapper').classList.remove('hidden');
  const availEl = document.getElementById('availabilityInfo');
  if (availEl) availEl.remove();
  selectedTmdb = null;
  selectedService = null;
  availableServices = [];
}

// ---- Events ----
function bindEvents() {
  document.getElementById('btnAdd').addEventListener('click', openAddModal);

  document.getElementById('modalClose').addEventListener('click', closeAddModal);
  $addModal.addEventListener('click', (e) => {
    if (e.target === $addModal) closeAddModal();
  });
  const handleSkyCtaClick = (e) => {
    const skyCta = e.target.closest('a.btn-primary-cta[data-sky-copy]');
    if (skyCta) {
      const title = skyCta.getAttribute('data-sky-copy') || '';
      if (title) copyTextToClipboard(title);
      showAutoAddToast(skyCopyToastMessage(title), 'info');
    }
  };

  $detailModal.addEventListener('click', (e) => {
    if (e.target === $detailModal) { closeDetailModal(); return; }
    handleSkyCtaClick(e);
  });
  $detailModal.addEventListener('close', () => {
    if ($detailModal.classList.contains('open')) {
      $detailModal.classList.remove('open');
      closeOverlay($detailModal);
    }
  });
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = $detailModal.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    $detailModal.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
    $detailModal.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e)) closeDetailModal(); });
  }
  if ($detailInspector) {
    $detailInspector.addEventListener('click', handleSkyCtaClick);
  }
  if ($detailInspectorClose) {
    $detailInspectorClose.addEventListener('click', () => closeDesktopInspector());
  }

  // Live-Resize Inspector <-> Dialog-Sheet synchronisieren (>= 960px Breakpoint)
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const desktopMq = window.matchMedia('(min-width: 960px)');
    const onDesktopBreakChange = (e) => {
      if (activeMainView !== 'list') {
        if (!e.matches) closeDesktopInspector({ keepActiveItem: true });
        return;
      }
      if (!e.matches && $detailInspector && !$detailInspector.classList.contains('hidden') && activeDetailItem) {
        const item = activeDetailItem;
        closeDesktopInspector({ keepActiveItem: true });
        openDetail(item);
      } else if (e.matches && $detailModal && ($detailModal.open || $detailModal.classList.contains('open')) && activeDetailItem) {
        const item = activeDetailItem;
        closeDetailModal({ keepActiveItem: true });
        openDetail(item);
      } else if (!e.matches) {
        closeDesktopInspector({ keepActiveItem: true });
      }
    };
    if (typeof desktopMq.addEventListener === 'function') {
      desktopMq.addEventListener('change', onDesktopBreakChange);
    } else if (typeof desktopMq.addListener === 'function') {
      desktopMq.addListener(onDesktopBreakChange);
    }
  }

  if ($quickSearchInput) {
    const isMobileSearchOpen = () => Boolean($headerEl && $headerEl.classList && $headerEl.classList.contains('is-search-open'));
    const syncQuickSearchUi = () => {
      const hasVal = !!$quickSearchInput.value;
      if ($quickSearchClear) $quickSearchClear.classList.toggle('hidden', !hasVal && !isMobileSearchOpen());
      if ($quickSearchKbd) $quickSearchKbd.classList.toggle('hidden', hasVal);
    };
    const openMobileHeaderSearch = () => {
      if ($headerEl && $headerEl.classList) $headerEl.classList.add('is-search-open');
      if ($btnSearchExpand) $btnSearchExpand.setAttribute('aria-expanded', 'true');
      syncQuickSearchUi();
    };
    const closeMobileHeaderSearch = () => {
      if ($headerEl && $headerEl.classList) $headerEl.classList.remove('is-search-open');
      if ($btnSearchExpand) $btnSearchExpand.setAttribute('aria-expanded', 'false');
      syncQuickSearchUi();
    };
    if ($btnSearchExpand) {
      $btnSearchExpand.addEventListener('click', () => {
        openMobileHeaderSearch();
        if (typeof $quickSearchInput.focus === 'function') $quickSearchInput.focus();
      });
    }
    $quickSearchInput.addEventListener('input', () => {
      quickSearchQuery = $quickSearchInput.value;
      syncQuickSearchUi();
      if (activeMainView !== 'list') switchMainView('list');
      renderWatchlist();
    });
    $quickSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if ($quickSearchInput.value) {
          e.stopPropagation();
          quickSearchQuery = '';
          $quickSearchInput.value = '';
          syncQuickSearchUi();
          renderWatchlist();
        } else {
          closeMobileHeaderSearch();
          if (typeof $quickSearchInput.blur === 'function') $quickSearchInput.blur();
        }
      }
    });
    $quickSearchInput.addEventListener('blur', () => {
      if (!$quickSearchInput.value.trim()) closeMobileHeaderSearch();
    });
    if ($quickSearchClear) {
      $quickSearchClear.addEventListener('click', () => {
        const wasMobileOpen = isMobileSearchOpen();
        quickSearchQuery = '';
        $quickSearchInput.value = '';
        if (wasMobileOpen) {
          closeMobileHeaderSearch();
          renderWatchlist();
          if (typeof $quickSearchInput.blur === 'function') $quickSearchInput.blur();
        } else {
          syncQuickSearchUi();
          renderWatchlist();
          if (typeof $quickSearchInput.focus === 'function') $quickSearchInput.focus();
        }
      });
    }
  }

  // Search input
  $searchInput.addEventListener('input', (e) => {
    const q = e.target.value;
    $searchClear.classList.toggle('hidden', !q);

    clearTimeout(searchTimeout);
    const mySearch = ++searchSeq;
    if (q.length < 2) {
      $searchResults.replaceChildren();
      return;
    }

    renderSearchResults(null);
    const run = async () => {
      let results;
      try {
        results = await searchTmdb(q);
      } catch (err) {
        if (mySearch !== searchSeq) return;
        renderSearchError(err.kind, () => { renderSearchResults(null); run(); });
        return;
      }
      if (mySearch !== searchSeq) return; // WL-41: veraltete Antwort verwerfen
      renderSearchResults(results);
    };
    searchTimeout = setTimeout(run, 250);
  });

  $searchClear.addEventListener('click', () => {
    searchSeq++;
    clearTimeout(searchTimeout);
    $searchInput.value = '';
    $searchClear.classList.add('hidden');
    $searchResults.replaceChildren();
    $searchInput.focus();
  });

  $btnSave.addEventListener('click', addItem);
  const $btnAddBack = document.getElementById('btnAddBack');
  if ($btnAddBack) $btnAddBack.addEventListener('click', returnToAddSearch);

  // ---- WL-23 + #424 M13: Kompakt-Kopf, 2-Pane <dialog> Sheet, Overlay, Gesehen ----
  const bindDialogLightDismiss = (dlg, closeFn) => {
    if (!dlg || typeof dlg.addEventListener !== 'function') return;
    dlg.addEventListener('close', () => {
      if (dlg.classList.contains('open')) {
        dlg.classList.remove('open');
        closeOverlay(dlg);
      }
    });
    if (typeof HTMLDialogElement === 'undefined' || !('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        if (typeof dlg.getBoundingClientRect !== 'function') return false;
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
      dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) closeFn(); });
    }
  };

  const openMoreMenu = () => {
    if (!$moreMenu) return;
    if (typeof $moreMenu.showModal === 'function') {
      if (!$moreMenu.open) $moreMenu.showModal();
    } else {
      $moreMenu.setAttribute('open', '');
    }
    if ($btnMoreMenu) $btnMoreMenu.setAttribute('aria-expanded', 'true');
  };
  const closeMoreMenu = () => {
    if (!$moreMenu) return;
    if (typeof $moreMenu.close === 'function' && $moreMenu.open) {
      $moreMenu.close();
    } else {
      $moreMenu.removeAttribute('open');
    }
    if ($btnMoreMenu) {
      $btnMoreMenu.setAttribute('aria-expanded', 'false');
      if (typeof $btnMoreMenu.focus === 'function') $btnMoreMenu.focus();
    }
  };
  if ($btnMoreMenu) $btnMoreMenu.addEventListener('click', () => {
    if ($moreMenu && $moreMenu.open) closeMoreMenu();
    else openMoreMenu();
  });
  if ($moreMenuClose) $moreMenuClose.addEventListener('click', closeMoreMenu);
  if ($moreMenu) {
    $moreMenu.addEventListener('close', () => {
      if ($btnMoreMenu) $btnMoreMenu.setAttribute('aria-expanded', 'false');
    });
    $moreMenu.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const itemsList = [...$moreMenu.querySelectorAll('.more-menu-item')].filter((el) => !el.classList.contains('hidden'));
      if (!itemsList.length) return;
      const idx = itemsList.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown'
        ? (idx + 1) % itemsList.length
        : (idx - 1 + itemsList.length) % itemsList.length;
      e.preventDefault();
      itemsList[next].focus();
    });
  }
  bindDialogLightDismiss($moreMenu, closeMoreMenu);

  $pillFilter.addEventListener('click', openFilterSheet);
  if ($btnFilterMob) $btnFilterMob.addEventListener('click', openFilterSheet);
  if ($btnThemeToggle) $btnThemeToggle.addEventListener('click', toggleTheme);
  if ($btnListDensity) {
    $btnListDensity.addEventListener('click', () => {
      uiState.compactList = !uiState.compactList;
      saveUiState();
      applyListDensity();
    });
  }
  if ($mobileBottomDock) {
    $mobileBottomDock.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-dock-view]');
      if (tab) {
        switchMainView(tab.dataset.dockView);
        return;
      }
    });
  }
  if ($btnDockAdd) $btnDockAdd.addEventListener('click', () => openAddModal());
  setupScrollTopUi();
  const $filterClose = document.getElementById('filterClose');
  if ($filterClose) $filterClose.addEventListener('click', closeFilterSheet);
  bindDialogLightDismiss($filterModal, closeFilterSheet);
  bindDialogLightDismiss($detailModal, closeDetailModal);

  if ($filterFacetRail) {
    $filterFacetRail.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-facet]');
      if (tab) setActiveFilterFacet(tab.dataset.facet);
    });
  }
  if ($filterResetBtn) {
    $filterResetBtn.addEventListener('click', resetAllFilters);
  }
  if ($filterApplyBtn) {
    $filterApplyBtn.addEventListener('click', closeFilterSheet);
  }
  const $genreChips = document.getElementById('filterGenreChips');
  if ($genreChips) {
    $genreChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-genre]');
      if (!btn) return;
      const g = btn.dataset.genre || 'all';
      activeGenre = g === 'all' ? 'all' : (activeGenre === g ? 'all' : g);
      renderWatchlist();
    });
  }
  const $runtimeChips = document.getElementById('filterRuntimeChips');
  if ($runtimeChips) {
    $runtimeChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-runtime]');
      if (!btn) return;
      const r = btn.dataset.runtime || 'all';
      activeRuntime = r === 'all' ? 'all' : (activeRuntime === r ? 'all' : r);
      renderWatchlist();
    });
  }
  const $moodChips = document.getElementById('filterMoodChips');
  if ($moodChips) {
    $moodChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mood]');
      if (!btn) return;
      const m = btn.dataset.mood || 'all';
      activeMood = m === 'all' ? 'all' : (activeMood === m ? 'all' : m);
      renderWatchlist();
    });
  }

  if ($miniActiveOpenBtn) {
    $miniActiveOpenBtn.addEventListener('click', () => {
      const cand = resolveMiniActiveCandidate();
      if (!cand) return;
      if (cand._item) {
        openDetail(cand._item);
      } else if (cand.tmdbId) {
        openTrailerModal({
          title: cand.title,
          year: cand.year,
          type: cand.type,
          tmdbId: cand.tmdbId,
          trailerKey: cand.trailerKey || null,
          searchQuery: cand.searchQuery || null,
          magItem: findMagazineItem(`${cand.type}_${cand.tmdbId}`) || null,
        });
      }
    });
  }
  if ($miniActiveTrailerBtn) {
    $miniActiveTrailerBtn.addEventListener('click', () => {
      const cand = resolveMiniActiveCandidate();
      if (!cand) return;
      if (cand._item) {
        openTrailerForWatchlistItem(cand._item);
      } else {
        openTrailerModal({
          title: cand.title,
          year: cand.year,
          type: cand.type,
          tmdbId: cand.tmdbId,
          trailerKey: cand.trailerKey || null,
          searchQuery: cand.searchQuery || null,
          magItem: findMagazineItem(`${cand.type}_${cand.tmdbId}`) || null,
        });
      }
    });
  }
  if ($miniActiveCloseBtn) {
    $miniActiveCloseBtn.addEventListener('click', () => {
      const prevEntry = uiState.miniActive ? { ...uiState.miniActive } : null;
      const prevDismissed = uiState.miniDismissedKey;
      const cand = resolveMiniActiveCandidate();
      if (cand) uiState.miniDismissedKey = miniEntryKey(cand);
      delete uiState.miniActive;
      saveUiState();
      renderMiniActiveBar();
      showUndoBar('Leiste ausgeblendet', () => {
        if (prevDismissed !== undefined) uiState.miniDismissedKey = prevDismissed;
        else delete uiState.miniDismissedKey;
        if (prevEntry) uiState.miniActive = prevEntry;
        saveUiState();
        renderMiniActiveBar();
      });
    });
  }

  $pillWoche.addEventListener('click', () => switchMainView('discover'));
  if ($tabList) $tabList.addEventListener('click', () => switchMainView('list'));
  if ($tabDiscover) $tabDiscover.addEventListener('click', () => switchMainView('discover'));
  if ($tabLiveNow) $tabLiveNow.addEventListener('click', () => {
    const mode = liveSubModeManual
      ? liveSubMode
      : (isPrimetimeTunableNow(new Date()) ? 'primetime' : 'live');
    switchMainView(mode);
  });
  if ($tabLivePrime) $tabLivePrime.addEventListener('click', () => {
    liveSubModeManual = true;
    liveSubMode = 'primetime';
    switchMainView('primetime');
  });
  if ($mobileJumpPill) {
    $mobileJumpPill.addEventListener('click', () => {
      if (activeMainView === 'live' || activeMainView === 'primetime') {
        switchMainView('list');
      } else {
        switchMainView('live');
      }
    });
  }
  document.getElementById('magazineModalClose').addEventListener('click', () => closeMagazineModal());
  $magazineModal.addEventListener('click', (e) => {
    if (e.target === $magazineModal) { closeMagazineModal(); return; }
    const skyCta = e.target.closest('a[data-sky-copy]');
    if (skyCta) {
      const title = skyCta.getAttribute('data-sky-copy') || '';
      if (title) copyTextToClipboard(title);
      showAutoAddToast(skyCopyToastMessage(title), 'info');
    }
  });
  const $trailerClose = document.getElementById('trailerModalClose');
  if ($trailerClose) $trailerClose.addEventListener('click', closeTrailerModal);
  if ($trailerModal) {
    $trailerModal.addEventListener('click', (e) => {
      if (e.target === $trailerModal) closeTrailerModal();
    });
  }

  // V1 Live & 20:15 delegierte Events
  if ($liveView) {
    $liveView.addEventListener('click', (e) => {
      const modeBtn = e.target.closest('[data-live-mode]');
      if (modeBtn) {
        const nextMode = modeBtn.dataset.liveMode === 'primetime' ? 'primetime' : 'live';
        liveSubModeManual = true;
        liveSubMode = nextMode;
        switchMainView(nextMode);
        return;
      }
      const refreshBtn = e.target.closest('[data-live-refresh]');
      if (refreshBtn) {
        fetchLiveTv({ force: true });
        return;
      }
      const trackChip = e.target.closest('[data-live-track]');
      if (trackChip) {
        activeLiveTrackFilter = trackChip.dataset.liveTrack || 'all';
        renderLiveView();
        return;
      }
      const skyCta = e.target.closest('a[data-sky-copy]');
      if (skyCta) {
        const title = skyCta.getAttribute('data-sky-copy') || '';
        if (title) copyTextToClipboard(title);
        showAutoAddToast(skyCopyToastMessage(title), 'info');
        return;
      }
      const actBtn = e.target.closest('[data-live-act][data-live-id]');
      if (actBtn) handleLiveCardEvent(actBtn.dataset.liveAct, actBtn.dataset.liveId);
    });
  }

  $seenBar.addEventListener('click', () => {
    uiState.seenOpen = !uiState.seenOpen;
    saveUiState();
    renderWatchlist();
  });

  // Filter chips
  $filterBar.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;

    if (chip.dataset.filter) {
      activeFilter = chip.dataset.filter;
      $filterBar.querySelectorAll('[data-filter]').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeService = null;
      $filterBar.querySelectorAll('.service-chip').forEach(c => c.classList.remove('active'));
    } else if (chip.dataset.sort) {
      activeSort = chip.dataset.sort;
      $filterBar.querySelectorAll('.sort-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
    } else if (chip.dataset.service) {
      if (activeService === chip.dataset.service) {
        activeService = null;
        chip.classList.remove('active');
      } else {
        activeService = chip.dataset.service;
        $filterBar.querySelectorAll('.service-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
      }
    }

    renderWatchlist();
  });

  // WL-30: Pin-Sheet — Tipp daneben oder "Abbrechen" schliesst, ein Dienst pinnt
  $pinModal.addEventListener('click', (e) => {
    if (e.target === $pinModal) { closePinSheet(); return; }
    const chip = e.target.closest('.pin-chip');
    if (chip && pinItem) {
      const item = pinItem;
      closePinSheet();
      pinService(item, chip.dataset.svc);
      const $unpin = document.querySelector('#detailUnpinSlot .btn-unpin');
      if ($unpin) $unpin.focus();
    }
  });
  document.getElementById('pinCancel').addEventListener('click', closePinSheet);

  // Sync-Key Modal
  if ($btnSyncKey) $btnSyncKey.addEventListener('click', () => {
    if ($moreMenu && $moreMenu.open) closeMoreMenu();
    openSyncModal();
  });
  if ($btnEmptySyncKey) $btnEmptySyncKey.addEventListener('click', openSyncModal);
  const $syncClose = document.getElementById('syncModalClose');
  if ($syncClose) $syncClose.addEventListener('click', closeSyncModal);
  if ($syncModal) {
    $syncModal.addEventListener('click', (e) => {
      if (e.target === $syncModal) closeSyncModal();
    });
  }
  const $btnSyncSave = document.getElementById('btnSyncSave');
  if ($btnSyncSave) {
    $btnSyncSave.addEventListener('click', () => applySyncKey($syncKeyInput.value));
  }
  if ($syncKeyInput) {
    $syncKeyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        applySyncKey($syncKeyInput.value);
      }
    });
  }
  const $btnSyncGen = document.getElementById('btnSyncGenerate');
  if ($btnSyncGen) {
    $btnSyncGen.addEventListener('click', () => {
      $syncKeyError.classList.add('hidden');
      if (!SYNC_KEY) {
        $syncKeyInput.value = generateRandomSyncKey();
        if ($btnSyncSave && typeof $btnSyncSave.focus === 'function') $btnSyncSave.focus();
        return;
      }
      setSyncGenConfirmOpen(true);
    });
  }
  const $btnSyncGenCopyOld = document.getElementById('btnSyncGenCopyOld');
  if ($btnSyncGenCopyOld) {
    $btnSyncGenCopyOld.addEventListener('click', async () => {
      if (!SYNC_KEY) return;
      const oldUrl = `${window.location.origin}${window.location.pathname}?key=${encodeURIComponent(SYNC_KEY)}`;
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
          throw new Error('Clipboard API unavailable');
        }
        await navigator.clipboard.writeText(oldUrl);
        showCopyConfirmPill('Listen-Link kopiert');
      } catch (_) {
        $syncKeyInput.value = oldUrl;
        if (typeof $syncKeyInput.focus === 'function') $syncKeyInput.focus();
        $syncKeyInput.select();
        showAutoAddToast('Kopieren nicht möglich – Link ist markiert, bitte manuell kopieren.', 'error');
      }
    });
  }
  const $btnSyncGenCancel = document.getElementById('btnSyncGenCancel');
  if ($btnSyncGenCancel) {
    $btnSyncGenCancel.addEventListener('click', () => {
      setSyncGenConfirmOpen(false);
      if ($btnSyncGen && typeof $btnSyncGen.focus === 'function') $btnSyncGen.focus();
    });
  }
  const $btnSyncGenConfirm = document.getElementById('btnSyncGenConfirm');
  if ($btnSyncGenConfirm) {
    $btnSyncGenConfirm.addEventListener('click', () => {
      setSyncGenConfirmOpen(false);
      applySyncKey(generateRandomSyncKey(), { fromGenerate: true });
    });
  }
  if ($btnSyncShare) {
    $btnSyncShare.addEventListener('click', async () => {
      const key = parseInputSyncKey($syncKeyInput.value) || SYNC_KEY;
      if (!key) return;
      const shareUrl = `${window.location.origin}${window.location.pathname}?key=${encodeURIComponent(key)}`;
      const shareData = {
        title: 'Watchlist — Streaming-Watchlist',
        text: 'Hier ist der Listen-Link zu unserer Watchlist:',
        url: shareUrl,
      };
      if (navigator.share) {
        try {
          await navigator.share(shareData);
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      // Fallback: E-Mail-Client via mailto: öffnen
      const subject = encodeURIComponent(shareData.title);
      const body = encodeURIComponent(`${shareData.text}\n\n${shareUrl}`);
      window.location.href = `mailto:?subject=${subject}&body=${body}`;
    });
  }
  if ($btnSyncCopyUrl) {
    $btnSyncCopyUrl.addEventListener('click', async () => {
      const key = parseInputSyncKey($syncKeyInput.value) || SYNC_KEY;
      if (!key) return;
      const shareUrl = `${window.location.origin}${window.location.pathname}?key=${encodeURIComponent(key)}`;
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
          throw new Error('Clipboard API unavailable');
        }
        await navigator.clipboard.writeText(shareUrl);
        showCopyConfirmPill('Listen-Link kopiert');
      } catch (_) {
        $syncKeyInput.value = shareUrl;
        if (typeof $syncKeyInput.focus === 'function') $syncKeyInput.focus();
        $syncKeyInput.select();
        showAutoAddToast('Kopieren nicht möglich – Link ist markiert, bitte manuell kopieren.', 'error');
      }
    });
  }

  // WL-23 + Magazin v3 Escape-Kette + W14 '/' Quick-Search-Fokus
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const target = e.target;
      const isField = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      const modalOpen = ($addModal && $addModal.classList.contains('open'))
        || ($syncModal && $syncModal.classList.contains('open'))
        || ($detailModal && $detailModal.classList.contains('open'))
        || ($filterModal && $filterModal.classList.contains('open'))
        || ($magazineModal && $magazineModal.classList.contains('open'))
        || ($pinModal && $pinModal.classList.contains('open'))
        || ($trailerModal && $trailerModal.classList.contains('open'));
      if (!isField && !modalOpen && $quickSearchInput) {
        e.preventDefault();
        if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 480) {
          if ($headerEl && $headerEl.classList) $headerEl.classList.add('is-search-open');
          if ($btnSearchExpand) $btnSearchExpand.setAttribute('aria-expanded', 'true');
          if ($quickSearchClear) $quickSearchClear.classList.remove('hidden');
        }
        $quickSearchInput.focus();
        return;
      }
    }
    if (e.key === 'Escape') {
      const $reader = document.getElementById('magazineReader');
      if ($trailerModal && $trailerModal.classList.contains('open')) closeTrailerModal();
      else if ($reader && !$reader.classList.contains('hidden')) closeMagazineReader();
      else if ($filterModal.classList.contains('open')) closeFilterSheet();
      else if ($magazineModal.classList.contains('open')) closeMagazineModal();
      else if ($pinModal.classList.contains('open')) closePinSheet();
      else if ($detailModal.classList.contains('open')) closeDetailModal();
      else if ($addModal.classList.contains('open')) closeAddModal();
      else if ($syncModal && $syncModal.classList.contains('open')) {
        const $confirmBox = document.getElementById('syncGenConfirmBox');
        if ($confirmBox && !$confirmBox.classList.contains('hidden')) {
          setSyncGenConfirmOpen(false);
          const $gen = document.getElementById('btnSyncGenerate');
          if ($gen && typeof $gen.focus === 'function') $gen.focus();
        } else {
          closeSyncModal();
        }
      }
      else if (inspectedItemId) closeDesktopInspector();
      else {
        const $sharedBanner = document.getElementById('sharedLinkBanner');
        if ($sharedBanner && !$sharedBanner.classList.contains('hidden')) {
          pendingSharedSyncKey = null;
          hideSharedLinkBanner();
        } else if (typeof document.querySelectorAll === 'function') {
          document.querySelectorAll('.card:hover, .card:focus-within').forEach((c) => {
            if (c && c.classList) c.classList.add('is-hover-dismissed');
          });
        }
      }
    }
  });
  if ($watchlist && typeof $watchlist.addEventListener === 'function') {
    const clearDismissed = (e) => {
      const card = e.target && typeof e.target.closest === 'function' ? e.target.closest('.card.is-hover-dismissed') : null;
      if (card && (!e.relatedTarget || !card.contains || !card.contains(e.relatedTarget))) {
        card.classList.remove('is-hover-dismissed');
      }
    };
    $watchlist.addEventListener('pointerout', clearDismissed);
    $watchlist.addEventListener('focusout', clearDismissed);
  }
}

// ---- V1 Live-TV & 20:15 Programm (Getrennte Tabs: Live | 20:15 · ARD & ZDF | Sky & Joyn) ----
const LIVE_TV_URL = `${WORKER_BASE}/live-tv`;
let liveTvData = null;
let liveTvFetching = false;
let activeLiveTrackFilter = 'all'; // 'all' | 'sat' | 'private'
const liveTvIndex = new Map();
const LIVE_NON_TMDB_RE = /\b(tagesschau|heute\b|wetter|mittagsmagazin|morgenmagazin|nachtmagazin|punkt\s*12|brisant|hallo deutschland|bundesliga|2\.\s*bundesliga|tennis|formel\s*[12]|f1\b|grand prix|doppelpass|sportstudio|nachrichten|teletext|börse|boerse|sky sport|premier league|champions league|europa league|dfb-pokal|länderspiel|laenderspiel|wm-quali|em-quali|atp\b|wta\b|nfl\b|nhl\b|darts|tv total|wer wird millionär|wer weiss denn sowas|wer weiß denn sowas|bauer sucht frau|galileo|newstime|exclusiv|explosiv|zdf magazin|heute-show|maischberger|markus lanz|maybrit illner|hart aber fair|arenal)\b/i;

// 5 Echt-Live-Sender: ARD, ZDF (Sat) · RTL (Sky Stream / Sky Go) · Sat.1, ProSieben (Joyn)
const LIVE_SAT_ALLOW = new Set(['das erste', 'ard', 'zdf']);
const LIVE_SKY_ALLOW = new Set(['rtl']);
const LIVE_MAGENTA_ALLOW = new Set(['sat 1', 'sat1', 'prosieben', 'pro7']);

function normalizeLiveChannelName(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b(hd|uhd|tv)\b/g, ' ')
    .replace(/[^a-z0-9äöüß]+/gi, ' ')
    .trim();
}

function resolveReceivableTrack(it) {
  if (!it) return null;
  const raw = String(it.channel || it.shortChannel || '').replace(/\s+/g, ' ').trim();
  const rawLower = raw.toLowerCase();
  if (!rawLower) return null;
  const clean = rawLower.replace(/\s+(hd|uhd)$/i, '').trim();

  const norm = normalizeLiveChannelName(raw) || normalizeLiveChannelName(it.shortChannel);
  if (LIVE_SAT_ALLOW.has(norm) || LIVE_SAT_ALLOW.has(clean)) {
    return 'sat';
  }
  if (LIVE_SKY_ALLOW.has(norm) || LIVE_SKY_ALLOW.has(clean)) {
    return 'sky';
  }
  if (LIVE_MAGENTA_ALLOW.has(norm) || LIVE_MAGENTA_ALLOW.has(clean)) {
    return 'magenta';
  }
  return null;
}

function isReceivableLiveItem(it) {
  return resolveReceivableTrack(it) !== null;
}

function parseHhMmMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  return (Number(m[1]) % 24) * 60 + Number(m[2]);
}

function berlinNowParts(nowDate = new Date()) {
  try {
    const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
    const parts = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const _hp = parts.find((p) => p.type === 'hour'); const h = Number((_hp && _hp.value) || 0);
    const _mp = parts.find((p) => p.type === 'minute'); const min = Number((_mp && _mp.value) || 0);
    const _dp = parts.find((p) => p.type === 'day'); const day = (_dp && _dp.value) || '01';
    const _mnp = parts.find((p) => p.type === 'month'); const month = (_mnp && _mnp.value) || '01';
    return { minutes: (h % 24) * 60 + min, ddmm: `${day}.${month}.` };
  } catch (_) {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return { minutes: d.getHours() * 60 + d.getMinutes(), ddmm: `${dd}.${mm}.` };
  }
}

function isSportItemToday(it, todayDdMm) {
  const desc = String((it && it.description) || '').trim();
  const m = /^(\d{2}\.\d{2}\.)/.exec(desc);
  if (!m) return true;
  return m[1] === todayDdMm;
}

function isTimeRunningNow(startTime, endTime, nowMin) {
  const start = parseHhMmMin(startTime);
  if (start === null) return false;
  let end = parseHhMmMin(endTime);
  if (end === null) end = start + 110;
  let cur = nowMin;
  if (end <= start) end += 1440;
  if (cur < start && cur + 1440 <= end + 30) cur += 1440;
  return cur >= start && cur < end;
}

function remainingMinutesLabel(it, nowMin) {
  if (!it || !it.endTime) return '';
  const start = parseHhMmMin(it.startTime);
  let end = parseHhMmMin(it.endTime);
  if (start === null || end === null) return '';
  let cur = nowMin;
  if (end <= start) end += 1440;
  if (cur < start && cur + 1440 <= end + 30) cur += 1440;
  const rem = end - cur;
  if (rem > 0 && rem < 240) return `noch ${rem} Min.`;
  return '';
}

function normalizeLiveMatchTitle(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/^(film|serie|live|doku)\s*:\s*/i, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9äöüß]+/gi, ' ')
    .trim();
}

function isLiveItemOnWatchlist(liveItem) {
  if (!liveItem || !Array.isArray(items) || items.length === 0) return null;
  if (liveItem.tmdbId) {
    const byId = items.find(
      (x) => !x.watched && x.tmdbId === liveItem.tmdbId && (!liveItem.mediaType || x.type === liveItem.mediaType),
    );
    if (byId) return byId;
  }
  const target = normalizeLiveMatchTitle(liveItem.title);
  if (target.length < 4) return null;
  return items.find((x) => !x.watched && normalizeLiveMatchTitle(x.title) === target) || null;
}

function normalizeLiveItemTrack(it) {
  const resolved = resolveReceivableTrack(it);
  if (!resolved) return null;
  if (it.track === resolved) return it;
  const trackLabel = resolved === 'sky' ? 'SKY · HDMI 3' : (resolved === 'magenta' ? 'JOYN HD' : 'SAT HD');
  const badge = resolved === 'sky' ? 'SKY' : (resolved === 'magenta' ? 'JOYN' : 'SAT');
  return { ...it, track: resolved, trackLabel, badge };
}

function dedupeLiveBroadcasts(list) {
  const seenExact = new Set();
  const out = [];
  for (const raw of list) {
    const it = normalizeLiveItemTrack(raw);
    if (!it || !it.title || !it.channel) continue;
    const chKey = String(it.channel).toLowerCase().trim();
    const normTitle = normalizeLiveMatchTitle(it.title);
    const startKey = String(it.startTime || '').trim();
    const exactKey = `${chKey}|${startKey}|${normTitle}`;
    if (seenExact.has(exactKey)) continue;
    seenExact.add(exactKey);
    out.push(it);
  }
  return out;
}

const ARD_DAS_ERSTE_LIVE_URL = 'https://www.ardmediathek.de/live/Y3JpZDovL2Rhc2Vyc3RlLmRlL2xpdmUvY2xpcC9hYmNhMDdhMy0zNDc2LTQ4NTEtYjE2Mi1mZGU4ZjY0NmQ0YzQ';

function liveChannelKey(it) {
  return String((it && (it.channel || it.shortChannel)) || '')
    .toLowerCase()
    .replace(/\s+(hd|uhd)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function liveChannelRank(it) {
  const ch = liveChannelKey(it);
  if (ch === 'das erste' || ch === 'ard') return 1;
  if (ch === 'zdf') return 2;
  if (ch === 'rtl') return 3;
  if (ch === 'sat.1' || ch === 'sat 1' || ch === 'sat1') return 4;
  if (ch === 'prosieben' || ch === 'pro7') return 5;
  return 99;
}

function resolveLiveWebTarget(it) {
  const ch = liveChannelKey(it);
  const track = resolveReceivableTrack(it) || (it && it.track) || 'sat';
  if (ch === 'das erste' || ch === 'ard') {
    return { track: 'sat', url: ARD_DAS_ERSTE_LIVE_URL, label: '▶ Das Erste Live ↗', badge: 'ARD', fallbackTag: 'ARD Mediathek Live' };
  }
  if (ch === 'zdf') {
    return { track: 'sat', url: 'https://www.zdf.de/live-tv', label: '▶ ZDF Live ↗', badge: 'ZDF', fallbackTag: 'ZDF Live-TV' };
  }
  if (ch === 'rtl') {
    const mac = isMacDesktop();
    return {
      track: 'sky',
      url: mac ? 'skygo://' : '',
      skyCopyTitle: 'RTL',
      label: mac ? '▶ RTL HD (Sky Go) ↗' : '',
      badge: 'SKY',
      fallbackTag: 'RTL HD · Sky Stream / Sky Go',
    };
  }
  if (ch === 'sat.1' || ch === 'sat 1' || ch === 'sat1') {
    return { track: 'magenta', url: 'https://www.joyn.de/play/live-tv?channel_id=139', label: '▶ Sat.1 Live (Joyn) ↗', badge: 'JOYN', fallbackTag: 'Joyn Live (Free)' };
  }
  if (ch === 'prosieben' || ch === 'pro7') {
    return { track: 'magenta', url: 'https://www.joyn.de/play/live-tv?channel_id=138', label: '▶ ProSieben Live (Joyn) ↗', badge: 'JOYN', fallbackTag: 'Joyn Live (Free)' };
  }
  if (track === 'sky') {
    const mac = isMacDesktop();
    return {
      track: 'sky',
      url: mac ? 'skygo://' : '',
      skyCopyTitle: (it && it.channel) || 'RTL',
      label: mac ? '▶ Sky Go öffnen ↗' : '',
      badge: 'SKY',
      fallbackTag: 'Sky Stream / Sky Go',
    };
  }
  return {
    track,
    url: (it && it.webUrl) || (track === 'magenta' ? 'https://www.joyn.de/play/live-tv' : ARD_DAS_ERSTE_LIVE_URL),
    label: 'Livestream ↗',
    badge: track === 'magenta' ? 'JOYN' : 'SAT',
    fallbackTag: track === 'magenta' ? 'Joyn Live (Free)' : 'Satellit · Free-TV HD',
  };
}

function compareLiveFixedOrder(a, b) {
  const rankDiff = liveChannelRank(a) - liveChannelRank(b);
  if (rankDiff !== 0) return rankDiff;
  const sa = parseHhMmMin(a && a.startTime);
  const sb = parseHhMmMin(b && b.startTime);
  if (sa !== null && sb !== null && sa !== sb) return sa - sb;
  return (isLiveItemOnWatchlist(b) ? 1 : 0) - (isLiveItemOnWatchlist(a) ? 1 : 0);
}

function buildLiveNowItems(data, nowDate = new Date()) {
  if (!data) return [];
  const { minutes, ddmm } = berlinNowParts(nowDate);
  const nowBase = Array.isArray(data.now) ? data.now : [];
  const runningSport = (Array.isArray(data.sport) ? data.sport : [])
    .filter((s) => s && isSportItemToday(s, ddmm) && (s.isLive || isTimeRunningNow(s.startTime, s.endTime, minutes)))
    .filter((s) => !nowBase.some((n) => n && n.channel === s.channel && normalizeLiveMatchTitle(n.title) === normalizeLiveMatchTitle(s.title)))
    .map((s) => ({ ...s, isLive: true }));
  const merged = dedupeLiveBroadcasts([...nowBase, ...runningSport].map((it) => ({ ...it, isLive: true })));
  return merged.sort(compareLiveFixedOrder);
}

function buildPrimetimeItems(data, nowDate = new Date()) {
  if (!data) return [];
  const { ddmm } = berlinNowParts(nowDate);
  const primeBase = Array.isArray(data.primetime) ? data.primetime : [];
  const eveningSport = (Array.isArray(data.sport) ? data.sport : [])
    .filter((s) => s && !s.isLive && isSportItemToday(s, ddmm))
    .filter((s) => !primeBase.some((p) => p && p.channel === s.channel && p.startTime === s.startTime));
  const inPrimetimeWindow = [...primeBase, ...eveningSport].filter((it) => {
    const startMin = parseHhMmMin(it && it.startTime);
    return startMin !== null && startMin >= 19 * 60 + 15 && startMin <= 21 * 60 + 15;
  });
  const merged = dedupeLiveBroadcasts(inPrimetimeWindow.map((it) => ({ ...it, isLive: false })));
  return merged.sort(compareLiveFixedOrder);
}

function indexLiveTvData(data, nowDate = new Date()) {
  liveTvIndex.clear();
  if (!data) return;
  [...buildLiveNowItems(data, nowDate), ...buildPrimetimeItems(data, nowDate)].forEach((it) => {
    if (it && it.id) liveTvIndex.set(it.id, it);
  });
}

function liveStreamButtonLabel(it) {
  return resolveLiveWebTarget(it).label;
}

function renderLiveOpenAnchorHtml(it, { secBtn = false, ariaLabel = '' } = {}) {
  const target = resolveLiveWebTarget(it);
  if (!target.url) return '';
  const track = target.track || 'sat';
  const trackCls = track === 'sky' ? ' track-sky' : (track === 'magenta' ? ' track-magenta' : '');
  const cls = secBtn ? 'live-sec-btn' : `live-cta-btn${trackCls}`;
  const label = secBtn ? `${target.badge} ↗` : target.label;
  const cleanVisible = String(label || '').replace(/[▶↗]/g, '').trim();
  if (target.url === 'skygo://') {
    const copyTitle = target.skyCopyTitle || 'RTL';
    const aria = ariaLabel || `${cleanVisible || (it.channel || 'RTL')} (kopiert Sendername für Sky Go)`;
    return `<a class="${cls}" href="skygo://" data-sky-copy="${escAttr(copyTitle)}" aria-label="${escAttr(aria)}">${esc(label)}</a>`;
  }
  if (!/^https?:\/\//i.test(String(target.url))) return '';
  const aria = ariaLabel || `${cleanVisible || (it.channel || 'Sender')} (öffnet neuen Tab)`;
  return `<a class="${cls}" href="${escAttr(target.url)}" target="_blank" rel="noopener" aria-label="${escAttr(aria)}">${esc(label)}</a>`;
}

function isPrimetimeTunableNow(nowDate = new Date()) {
  const { minutes } = berlinNowParts(nowDate);
  return minutes >= 20 * 60 + 10 || minutes < 60;
}

function renderLiveCardHtml(it, { viewMode = 'live', nowMin = 0, primetimeTunable = false } = {}) {
  const matchedItem = isLiveItemOnWatchlist(it);
  const imgUrl = it.imageUrl || (it.posterPath ? tmdbPoster(it.posterPath, 'w500') : '');
  const webTarget = resolveLiveWebTarget(it);
  const track = webTarget.track || it.track || 'sat';
  const badgeText = esc(webTarget.badge || it.badge || it.trackLabel || 'SAT');
  const remText = viewMode === 'live' ? remainingMinutesLabel(it, nowMin) : '';
  const statusText = matchedItem
    ? '★ Watchlist'
    : (viewMode === 'live' ? (remText ? `● LIVE · ${remText}` : '● LIVE') : (it.startTime ? `${it.startTime} Uhr` : '20:15 Uhr'));
  const statusCls = matchedItem ? 'match' : (viewMode === 'live' ? 'live' : 'time');

  const metaParts = [];
  if (viewMode === 'live') {
    if (it.startTime) metaParts.push(`seit ${it.startTime} Uhr`);
    if (remText) metaParts.push(remText);
  } else {
    if (it.startTime) metaParts.push(`Heute ${it.startTime} Uhr`);
  }
  if (it.rating) metaParts.push(`★ ${Number(it.rating).toFixed(1)}`);

  const progBar = viewMode === 'live' && it.progressPct > 0
    ? `<div class="live-progress-track"><div class="live-progress-fill" style="width:${Math.min(100, Math.max(4, Number(it.progressPct)))}%"></div></div>`
    : '';

  const nonMovie = LIVE_NON_TMDB_RE.test(it.title || '');
  const allowAdd = !!matchedItem || (!!it.tmdbId && !nonMovie);
  const allowTrailer = !!it.tmdbId || !nonMovie;
  const chFallbackTag = webTarget.fallbackTag || 'Satellit · Free-TV HD';

  let actionsHtml = '';
  const openAnchorHtml = renderLiveOpenAnchorHtml(it);
  if (viewMode === 'primetime' && !primetimeTunable) {
    const primaryBtn = matchedItem
      ? `<button class="live-cta-btn is-primary" type="button" data-live-act="detail" data-live-id="${escAttr(it.id)}">★ Watchlist</button>`
      : (allowAdd
        ? `<button class="live-cta-btn is-primary" type="button" data-live-act="add" data-live-id="${escAttr(it.id)}">+ Merkliste</button>`
        : (openAnchorHtml || '<span class="live-sky-hint">📺 Sky Stream / Sky Go</span>'));
    const trailerBtn = allowTrailer
      ? `<button class="live-sec-btn" type="button" data-live-act="trailer" data-live-id="${escAttr(it.id)}" aria-label="Trailer zu ${escAttr(it.title)} ansehen">▶ Trailer</button>`
      : '';
    const senderBtn = (matchedItem || allowAdd)
      ? renderLiveOpenAnchorHtml(it, { secBtn: true })
      : '';
    actionsHtml = `<div class="live-card-actions">${primaryBtn}${trailerBtn}${senderBtn}</div>`;
  } else {
    const primaryAction = openAnchorHtml || '<span class="live-sky-hint">📺 Sky Stream / Sky Go</span>';
    const trailerBtn = allowTrailer
      ? `<button class="live-sec-btn" type="button" data-live-act="trailer" data-live-id="${escAttr(it.id)}" aria-label="Trailer zu ${escAttr(it.title)} ansehen">▶ Trailer</button>`
      : '';
    const listBtn = allowAdd
      ? `<button class="live-sec-btn${matchedItem ? ' on-list' : ''}" type="button" data-live-act="${matchedItem ? 'detail' : 'add'}" data-live-id="${escAttr(it.id)}" aria-label="${matchedItem ? escAttr('Liste: ' + it.title + ' ansehen') : escAttr(it.title + ' auf Merkliste setzen')}">${matchedItem ? '✓ Liste' : '+'}</button>`
      : '';
    actionsHtml = `<div class="live-card-actions">${primaryAction}${trailerBtn}${listBtn}</div>`;
  }

  return `
    <article class="live-card${matchedItem ? ' is-match' : ''}">
      <div class="live-card-media">
        ${imgUrl
          ? `<img src="${escAttr(imgUrl)}" alt="" loading="lazy">`
          : `<div class="live-card-fallback track-${escAttr(track)}"><span class="live-card-fallback-ch">${esc(it.shortChannel || it.channel || '')}</span><span class="live-card-fallback-tag">${esc(chFallbackTag)}</span></div>`}
        <div class="live-card-scrim"></div>
        <div class="live-card-top-badges">
          <span class="live-track-pill ${escAttr(track)}">${badgeText}</span>
          <span class="live-track-pill ${statusCls}">${esc(statusText)}</span>
        </div>
        ${imgUrl ? `<div class="live-card-ch">
          <span>${esc(it.shortChannel || it.channel || '')}</span>
          ${it.tmdbId && it.rating ? `<span>★ ${Number(it.rating).toFixed(1)}</span>` : ''}
        </div>` : ''}
        ${progBar}
      </div>
      <div class="live-card-body">
        <h3 class="live-card-title">${esc(it.title || '')}</h3>
        <div class="live-card-meta">${esc(metaParts.filter(Boolean).join(' · '))}</div>
        ${it.description ? `<p class="live-card-desc">${esc(it.description)}</p>` : ''}
        ${actionsHtml}
      </div>
    </article>`;
}

function renderLiveView(nowDate = new Date()) {
  if (!$liveView) return;
  if (activeMainView !== 'live' && activeMainView !== 'primetime') return;

  const focusSel = captureContainerFocus($liveView, ['data-live-mode', 'data-live-track', 'data-live-refresh', 'data-live-id']);
  const viewMode = activeMainView;
  indexLiveTvData(liveTvData, nowDate);
  const { minutes } = berlinNowParts(nowDate);
  const primetimeTunable = isPrimetimeTunableNow(nowDate);

  if (!liveTvData) {
    const subMsg = liveTvFetching
      ? 'Programm wird geladen…'
      : (liveTvLoadError ? 'TV-Programm konnte gerade nicht geladen werden.' : 'Direkt-Streams & Sky: ARD & ZDF · Sky (RTL) & Joyn');
    const emptyMsg = liveTvFetching
      ? 'Lade Live-Programm…'
      : (liveTvLoadError ? 'Verbindung fehlgeschlagen. Tippe auf „Erneut versuchen“.' : 'Aktuell noch keine Live-Daten geladen.');
    const btnLbl = liveTvLoadError ? '↻ Erneut versuchen' : '↻ Aktualisieren';
    $liveView.innerHTML = `
      <div class="live-view-head">
        <div class="live-view-title-group">
          <div class="live-view-heading">
            ${viewMode === 'live' ? '<span class="live-pulse-dot" aria-hidden="true"></span>' : ''}
            <h2 class="live-view-title">${viewMode === 'live' ? 'Jetzt live im TV' : 'Heute ab 20:15 Uhr'}</h2>
          </div>
          <span class="live-view-sub">${esc(subMsg)}</span>
        </div>
        <button class="live-view-refresh" type="button" data-live-refresh="1"${liveTvFetching ? ' disabled' : ''}>${btnLbl}</button>
      </div>
      <div class="live-empty">${esc(emptyMsg)}</div>`;
    return;
  }

  const baseList = viewMode === 'live'
    ? buildLiveNowItems(liveTvData, nowDate)
    : buildPrimetimeItems(liveTvData, nowDate);

  const satCnt = baseList.filter((x) => x.track === 'sat').length;
  const privCnt = baseList.filter((x) => x.track === 'sky' || x.track === 'magenta').length;

  const trackFilter = (activeLiveTrackFilter === 'sat' || activeLiveTrackFilter === 'private') ? activeLiveTrackFilter : 'all';
  const filtered = trackFilter === 'all'
    ? baseList
    : (trackFilter === 'sat'
      ? baseList.filter((x) => x.track === 'sat')
      : baseList.filter((x) => x.track === 'sky' || x.track === 'magenta'));
  const matchCount = filtered.filter((x) => isLiveItemOnWatchlist(x)).length;

  const headingTitle = viewMode === 'live' ? 'Jetzt live im TV' : 'Heute ab 20:15 Uhr';
  const baseSub = viewMode === 'live'
    ? 'Laufende Sendungen · ARD & ZDF · Sky (RTL) & Joyn'
    : (primetimeTunable ? 'Abendprogramm läuft — direkt einschalten oder vormerken' : 'Abendprogramm — Direkt-Streams & Sky ab 20:15 Uhr');
  const subText = matchCount > 0 ? `${matchCount}× auf deiner Watchlist · ${baseSub}` : baseSub;

  const filterChips = [
    { id: 'all', label: `Alle (${baseList.length})` },
    { id: 'sat', label: `ARD & ZDF (${satCnt})` },
    { id: 'private', label: `Sky & Joyn (${privCnt})` },
  ].map((c) => {
    const isAct = trackFilter === c.id;
    return `<button class="filter-chip${isAct ? ' active' : ''}" type="button" data-live-track="${c.id}" aria-pressed="${String(isAct)}">${esc(c.label)}</button>`;
  }).join('');

  const cardsHtml = filtered.length > 0
    ? `<div class="live-grid">${filtered.map((it) => renderLiveCardHtml(it, { viewMode, nowMin: minutes, primetimeTunable })).join('')}</div>`
    : `<div class="live-empty">Keine Sendungen in diesem Empfangsweg gefunden.</div>`;

  const liveCntNow = buildLiveNowItems(liveTvData, nowDate).length;
  const primeCntNow = buildPrimetimeItems(liveTvData, nowDate).length;
  const modeSwitchHtml = `
    <div class="live-mode-switch" role="group" aria-label="TV-Programm umschalten">
      <button class="live-mode-btn${viewMode === 'live' ? ' active' : ''}" type="button" data-live-mode="live" aria-pressed="${String(viewMode === 'live')}">
        <span class="live-tab-dot" aria-hidden="true"></span><span>Jetzt live</span><span class="live-mode-count">${liveCntNow}</span>
      </button>
      <button class="live-mode-btn${viewMode === 'primetime' ? ' active' : ''}" type="button" data-live-mode="primetime" aria-pressed="${String(viewMode === 'primetime')}">
        <span>20:15 Uhr</span><span class="live-mode-count">${primeCntNow}</span>
      </button>
    </div>`;

  $liveView.innerHTML = `
    <div class="live-view-head">
      <div class="live-view-title-group">
        <div class="live-view-heading">
          ${viewMode === 'live' ? '<span class="live-pulse-dot" aria-hidden="true"></span>' : ''}
          <h2 class="live-view-title">${esc(headingTitle)}</h2>
        </div>
        <span class="live-view-sub">${esc(subText)}</span>
      </div>
      <button class="live-view-refresh" type="button" data-live-refresh="1"${liveTvFetching ? ' disabled' : ''}>↻ Aktualisieren</button>
    </div>
    ${modeSwitchHtml}
    <div class="live-filter-bar" role="group" aria-label="Empfangsweg filtern">${filterChips}</div>
    ${cardsHtml}`;
  restoreContainerFocus($liveView, focusSel, '[data-live-mode="live"]');
}

function handleLivePrimaryAction(item) {
  if (!item) return;
  const target = resolveLiveWebTarget(item);
  if (target.url === 'skygo://') {
    const copyVal = target.skyCopyTitle || 'RTL';
    copyTextToClipboard(copyVal);
    showAutoAddToast(skyCopyToastMessage(copyVal), 'info');
    window.open('skygo://', '_self');
    return;
  }
  if (!target.url) {
    showAutoAddToast('RTL HD läuft über Sky Stream (TV) bzw. die Sky Go App.', 'info');
    return;
  }
  window.open(target.url || item.webUrl, '_blank', 'noopener,noreferrer');
}

async function handleLiveAddToWatchlist(item) {
  if (!item) return;
  const existing = isLiveItemOnWatchlist(item);
  if (existing) {
    openDetail(existing);
    return;
  }
  if (item.tmdbId && (item.mediaType === 'movie' || item.mediaType === 'tv')) {
    await addFromMagazine({
      tmdb_id: item.tmdbId,
      type: item.mediaType,
      title: item.title,
      year: '',
      poster_path: item.posterPath || null,
      backdrop_path: null,
      overview: item.description || '',
      rating: item.rating || null,
      providers_app: item.mediathekServiceId ? [item.mediathekServiceId] : [],
    });
    updateViewCounts();
    renderLiveView();
    return;
  }
  openAddModal(item.title || '');
}

function handleLiveCardEvent(action, id) {
  const item = liveTvIndex.get(id);
  if (!item) return;
  if (action === 'open') {
    handleLivePrimaryAction(item);
  } else if (action === 'trailer') {
    openTrailerModal({
      title: item.title || '',
      year: '',
      type: item.mediaType || 'movie',
      tmdbId: item.tmdbId || 0,
      trailerKey: null,
      searchQuery: `${item.title || ''} Trailer Deutsch`.trim(),
      magItem: null,
    });
  } else if (action === 'detail') {
    const existing = isLiveItemOnWatchlist(item);
    if (existing) openDetail(existing);
  } else if (action === 'add') {
    handleLiveAddToWatchlist(item);
  }
}

async function fetchLiveTv({ force = false } = {}) {
  if (!SYNC_ENABLED || liveTvFetching) return null;
  liveTvFetching = true;
  if (activeMainView === 'live' || activeMainView === 'primetime') renderLiveView();
  try {
    const url = force ? `${LIVE_TV_URL}?force=1` : LIVE_TV_URL;
    const res = await fetchT(url, { headers: { 'X-API-Key': SYNC_KEY }, cache: 'no-store' });
    if (!res.ok) { liveTvLoadError = true; return null; }
    const data = await res.json();
    if (!data || !data.ok) { liveTvLoadError = true; return null; }
    liveTvLoadError = false;
    liveTvData = data;
    indexLiveTvData(data);
    updateViewCounts();
    if (activeMainView === 'live' || activeMainView === 'primetime') renderLiveView();
    return data;
  } catch (_) {
    liveTvLoadError = true;
    return null;
  } finally {
    liveTvFetching = false;
    if (activeMainView === 'live' || activeMainView === 'primetime') renderLiveView();
  }
}

// ---- Für-Dich Streaming-Hub (Magazin v3) ----
const MAGAZINE_URL = `${WORKER_BASE}/magazine`;
const MAGAZINE_FEEDBACK_URL = `${WORKER_BASE}/magazine/feedback`;
const MAGAZINE_REFRESH_URL = `${WORKER_BASE}/magazine/refresh`;
let magazine = null;
let magazineLoadError = false;
let liveTvLoadError = false;
let activeMainView = 'list';      // 'list' | 'discover' | 'live' | 'primetime'
let activeMagProvider = 'all';    // 'all' | serviceId | '__upcoming__'
let magRefreshing = false;
let magCurrentIdx = 0;            // legacy reader compat
let magObserver = null;
let trailerPrevFocus = null;
const trailerCache = new Map();   // "type:id" -> trailerKey | ''

const GERMAN_MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

async function fetchMagazine() {
  if (!SYNC_ENABLED) return;
  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  try {
    const res = await fetchT(MAGAZINE_URL, { headers: { 'X-API-Key': reqKey }, cache: 'no-store' });
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    if (!res.ok) {
      magazineLoadError = true;
      if (activeMainView === 'discover') renderDiscoverView();
      return;
    }
    const data = await res.json();
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    magazineLoadError = false;
    magazine = data.magazine || null;
    if (activeMainView === 'discover') renderDiscoverView();
  } catch (err) {
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
    magazineLoadError = true;
    console.error('Magazine fetch error:', err);
    if (activeMainView === 'discover') renderDiscoverView();
  }
}

function magazineItems() {
  if (!magazine || !Array.isArray(magazine.sections)) return [];
  return magazine.sections.flatMap((s) => (s.items || []).map((it) => ({
    ...it,
    key: it.key || `${it.type || 'movie'}_${it.tmdb_id}`,
    _section: s.id,
  })));
}

function findMagazineItem(key) {
  if (sharedPreviewEntry && sharedPreviewEntry.key === key) return sharedPreviewEntry;
  return magazineItems().find((it) => it.key === key) || null;
}

function findWatchlistItemForMag(it) {
  if (!it) return null;
  return items.find((x) => x.tmdbId === it.tmdb_id && x.type === it.type) || null;
}

function formatIssueDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()}. ${GERMAN_MONTHS[d.getMonth()]}`;
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
}

function matchPctForMag(it) {
  if (typeof it.match_pct === 'number' && it.match_pct > 0) return Math.round(it.match_pct);
  if (typeof it.taste_score === 'number' && it.taste_score > 0) {
    return Math.max(40, Math.min(98, Math.round(it.taste_score * 100)));
  }
  return null;
}

function updateViewCounts(nowDate = new Date()) {
  if ($tabListCount) {
    const openCount = items.filter((i) => !i.watched).length;
    $tabListCount.textContent = openCount > 0 ? String(openCount) : '';
    $tabListCount.classList.toggle('hidden', openCount === 0);
  }
  if ($tabDiscoverCount) {
    const all = magazineItems();
    const freshCount = all.filter((it) => !findWatchlistItemForMag(it)).length;
    const shown = freshCount > 0 ? freshCount : all.length;
    $tabDiscoverCount.textContent = shown > 0 ? String(shown) : '';
    $tabDiscoverCount.classList.toggle('hidden', shown === 0);
  }
  if ($tabLiveCount) {
    const liveCnt = liveTvData ? buildLiveNowItems(liveTvData, nowDate).length : 0;
    $tabLiveCount.textContent = liveCnt > 0 ? String(liveCnt) : '';
    $tabLiveCount.classList.toggle('hidden', liveCnt === 0);
  }
  if ($tabPrimeCount) {
    const primeCnt = liveTvData ? buildPrimetimeItems(liveTvData, nowDate).length : 0;
    $tabPrimeCount.textContent = primeCnt > 0 ? String(primeCnt) : '';
    $tabPrimeCount.classList.toggle('hidden', primeCnt === 0);
  }
}

function switchMainView(view) {
  const next = view === 'discover' || view === 'live' || view === 'primetime' ? view : 'list';
  if (next !== 'list' && !SYNC_ENABLED) {
    openSyncModal();
    return;
  }
  activeMainView = next;
  if (next === 'live' || next === 'primetime') {
    liveSubMode = next;
  }
  const isLiveGroup = next === 'live' || next === 'primetime';
  const tabMap = [
    [$tabList, next === 'list'],
    [$tabDiscover, next === 'discover'],
    [$tabLiveNow, $tabLivePrime ? next === 'live' : isLiveGroup],
    [$tabLivePrime, next === 'primetime'],
  ];
  for (const [el, isActive] of tabMap) {
    if (!el) continue;
    el.classList.toggle('active', isActive);
    el.setAttribute('aria-selected', String(isActive));
  }
  if ($app) {
    $app.classList.toggle('view-discover', next === 'discover');
    $app.classList.toggle('view-live', next === 'live');
    $app.classList.toggle('view-primetime', next === 'primetime');
  }
  if ($discoverView) $discoverView.classList.toggle('hidden', next !== 'discover');
  if ($liveView) $liveView.classList.toggle('hidden', !isLiveGroup);
  const $occStrip = document.getElementById('occasionStrip');
  if ($occStrip) $occStrip.classList.toggle('hidden', next !== 'list');
  if ($activeFilterChips && next !== 'list') $activeFilterChips.classList.add('hidden');
  else if (next === 'list') renderActiveFilterChips();
  if ($mobileBottomDock && typeof $mobileBottomDock.querySelectorAll === 'function') {
    $mobileBottomDock.querySelectorAll('[data-dock-view]').forEach((btn) => {
      const dockKey = btn.dataset.dockView;
      const isOn = dockKey === next || (dockKey === 'live' && isLiveGroup && !$mobileBottomDock.querySelector('[data-dock-view="primetime"]'));
      btn.classList.toggle('active', isOn);
      btn.setAttribute('aria-pressed', String(isOn));
    });
  }
  renderTonightFocus();
  renderWeekStrip();
  updateMobileJumpPill();
  renderMiniActiveBar();
  updateScrollTopBtn();

  if (next === 'discover') {
    renderDiscoverView();
  } else if (next === 'live' || next === 'primetime') {
    if (!liveTvData && !liveTvFetching) fetchLiveTv();
    renderLiveView();
  }
}

function renderMagazinePill() {
  // Die fruehere Sekundaer-Pille weicht dem direkten Top-Tab "Für dich"
  if ($pillWoche) $pillWoche.classList.add('hidden');
  updateViewCounts();
  if (activeMainView === 'discover') {
    renderDiscoverView();
  }
}

function filterMagazineByProvider(list, provFilter) {
  if (!provFilter || provFilter === 'all') return list;
  if (provFilter === '__upcoming__') {
    return list.filter((it) => it.is_upcoming || !(Array.isArray(it.providers_app) && it.providers_app.length > 0));
  }
  return list.filter((it) => Array.isArray(it.providers_app) && it.providers_app.includes(provFilter));
}

function buildTasteSummaryHtml() {
  const ts = (magazine && magazine.taste_summary) || null;
  const issueDate = formatIssueDate(magazine && magazine.issue && magazine.issue.date);
  const issueLabel = issueDate ? `Stand: ${esc(issueDate)}` : 'Täglich frisch kuratiert';

  let lineHtml = 'Kuratierte Neuheiten & Empfehlungen passend zu deinen Streaming-Diensten.';
  const wlCount = ts && typeof ts.watchlist_count === 'number' ? ts.watchlist_count : items.length;
  const topGenres = (ts && Array.isArray(ts.top_genres) ? ts.top_genres : []).slice(0, 3);
  const seeds = (ts && Array.isArray(ts.seed_titles) ? ts.seed_titles : []).slice(0, 2);

  if (wlCount > 0 && topGenres.length > 0) {
    const seedPart = seeds.length > 0 ? ` · Anker: <strong>${esc(seeds.join(', '))}</strong>` : '';
    lineHtml = `Gelernt aus <strong>${wlCount} ${wlCount === 1 ? 'Titel' : 'Titeln'}</strong> · Fokus: <strong>${esc(topGenres.join(', '))}</strong>${seedPart}`;
  } else if (wlCount > 0) {
    lineHtml = `Gelernt aus <strong>${wlCount} ${wlCount === 1 ? 'Titel' : 'Titeln'}</strong> auf deiner persönlichen Watchlist.`;
  }

  return `
    <div class="mag-taste-bar">
      <div class="mag-taste-info">
        <div class="mag-taste-kicker">
          <span>✦ Dein Geschmacksprofil</span>
          <span class="mag-taste-issue">${issueLabel}</span>
        </div>
        <div class="mag-taste-line">${lineHtml}</div>
      </div>
      <button class="btn-mag-refresh${magRefreshing ? ' spinning' : ''}" id="btnMagRefresh" type="button" data-mag-refresh="1"${magRefreshing ? ' disabled' : ''} title="Frische Auswahl passend zu deinem Profil mischen">
        <span class="refresh-icon" aria-hidden="true">↻</span>
        <span>${magRefreshing ? 'Mischt…' : 'Neu mischen'}</span>
      </button>
    </div>`;
}

function buildProviderFilterBarHtml(all) {
  const counts = new Map();
  let upcomingNoSvc = 0;
  for (const it of all) {
    const provs = Array.isArray(it.providers_app) ? it.providers_app : [];
    const seenInItem = new Set();
    for (const id of provs) {
      if (SERVICES.some((s) => s.id === id) && !seenInItem.has(id)) {
        seenInItem.add(id);
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
    if (provs.length === 0 || it.is_upcoming) upcomingNoSvc++;
  }

  // Falls aktiver Filter nicht mehr vorkommt, sauber auf Alle zurueckfallen
  if (activeMagProvider !== 'all') {
    if (activeMagProvider === '__upcoming__' && upcomingNoSvc === 0) activeMagProvider = 'all';
    else if (activeMagProvider !== '__upcoming__' && !counts.has(activeMagProvider)) activeMagProvider = 'all';
  }

  const preferredOrder = (magazine && magazine.taste_summary && Array.isArray(magazine.taste_summary.top_services))
    ? magazine.taste_summary.top_services
    : [];
  const orderedIds = Array.from(counts.keys()).sort((a, b) => {
    const pa = preferredOrder.indexOf(a);
    const pb = preferredOrder.indexOf(b);
    if (pa !== -1 || pb !== -1) {
      if (pa === -1) return 1;
      if (pb === -1) return -1;
      if (pa !== pb) return pa - pb;
    }
    return (counts.get(b) || 0) - (counts.get(a) || 0);
  });

  const chips = [
    `<button class="mag-prov-chip${activeMagProvider === 'all' ? ' active' : ''}" type="button" data-mag-prov="all" aria-pressed="${activeMagProvider === 'all'}">
      <span>Alle Dienste</span><span class="mag-prov-count">${all.length}</span>
    </button>`,
  ];

  for (const id of orderedIds) {
    const svc = SERVICES.find((s) => s.id === id);
    if (!svc) continue;
    chips.push(`<button class="mag-prov-chip${activeMagProvider === id ? ' active' : ''}" type="button" data-mag-prov="${escAttr(id)}" aria-pressed="${activeMagProvider === id}">
      ${svcInlineLogoHtml(svc)}<span>${esc(svc.name)}</span><span class="mag-prov-count">${counts.get(id)}</span>
    </button>`);
  }

  if (upcomingNoSvc > 0) {
    chips.push(`<button class="mag-prov-chip${activeMagProvider === '__upcoming__' ? ' active' : ''}" type="button" data-mag-prov="__upcoming__" aria-pressed="${activeMagProvider === '__upcoming__'}">
      <span>🗓️ Demnächst</span><span class="mag-prov-count">${upcomingNoSvc}</span>
    </button>`);
  }

  return `<div class="mag-provider-bar" role="toolbar" aria-label="Empfehlungen nach Anbieter filtern">${chips.join('')}</div>`;
}

function primaryServiceForMag(it) {
  const provs = Array.isArray(it.providers_app) ? it.providers_app : [];
  if (activeMagProvider && activeMagProvider !== 'all' && activeMagProvider !== '__upcoming__' && provs.includes(activeMagProvider)) {
    return SERVICES.find((s) => s.id === activeMagProvider) || null;
  }
  for (const id of provs) {
    const svc = SERVICES.find((s) => s.id === id);
    if (svc) return svc;
  }
  return null;
}

function magArtFallback(img) {
  if (!img) return;
  const fb = img.dataset.fallback;
  if (fb && img.dataset.triedFallback !== '1') {
    img.dataset.triedFallback = '1';
    img.src = fb;
    return;
  }
  if (img.classList.contains('mag-hub-art')) {
    const ph = document.createElement('div');
    ph.className = 'mag-hub-ph';
    ph.setAttribute('aria-hidden', 'true');
    ph.textContent = '🎬';
    img.replaceWith(ph);
  } else {
    img.remove();
  }
}

function spotlightHeroHtml(it) {
  const posterFb = tmdbPoster(it.poster_path, 'w780');
  const bg = (it.backdrop_path ? `${TMDB_IMG}/w1280${it.backdrop_path}` : null) || posterFb;
  const svc = primaryServiceForMag(it);
  const matchPct = matchPctForMag(it);
  const wlItem = findWatchlistItemForMag(it);
  const onList = !!wlItem;
  const onShort = !!(wlItem && isOnShortlist(wlItem.id));

  const badgeDate = it.upcoming_date || it.release_date;
  let provPill = '';
  if (svc) {
    provPill = `<span class="mag-prov-pill">${svcInlineLogoHtml(svc)}${esc(svc.name)}</span>`;
  } else if (it.is_upcoming && badgeDate) {
    provPill = `<span class="mag-prov-pill upcoming">🗓️ Ab ${esc(formatShortDate(badgeDate))}</span>`;
  }

  const sectionLabel = it._section === 'demnaechst'
    ? 'Vorab-Highlight'
    : (it._section === 'entdeckt' ? 'Top-Match für dich' : 'Blockbuster & Neu im Abo');
  const metaParts = [esc(sectionLabel)];
  if (it.year) metaParts.push(esc(String(it.year)));
  if (it.type === 'tv') {
    metaParts.push(it.seasons && it.seasons > 1 ? `${it.seasons} Staffeln` : 'Serie');
  } else {
    metaParts.push(it.runtime ? `Film · ${it.runtime} Min.` : 'Film');
  }
  if (it.rating) metaParts.push(`★ ${esc(String(it.rating))}`);
  if (it.certification) metaParts.push(`FSK ${esc(String(it.certification))}`);

  const fanNote = it.fan_of && (!it.reason || !it.reason.includes(it.fan_of))
    ? ` · Für Fans von „${esc(it.fan_of)}"`
    : '';
  const reasonText = it.reason
    ? `${esc(it.reason)}${fanNote}`
    : `Passend zu deinem Geschmacksprofil ausgewählt${fanNote}`;

  const addLabel = onList
    ? '✓ Gemerkt'
    : (it.is_upcoming && !svc ? '+ Vormerken' : '+ Merkliste');

  return `
    <article class="mag-spot-hero" data-mag-key="${escAttr(it.key)}">
      ${bg ? `<img class="mag-spot-bg" src="${escAttr(bg)}"${posterFb && posterFb !== bg ? ` data-fallback="${escAttr(posterFb)}"` : ''} alt="" loading="eager" onerror="magArtFallback(this)">` : ''}
      <div class="mag-spot-scrim"></div>
      <div class="mag-spot-top">
        <div class="mag-spot-badges">
          ${provPill}
          ${matchPct ? `<span class="mag-match-chip">${matchPct}% Match</span>` : ''}
        </div>
        <button class="mag-spot-dismiss" type="button" data-mag-action="dismiss" data-mag-key="${escAttr(it.key)}" aria-label="${escAttr(it.title)} ausblenden" title="Nicht mein Geschmack — ausblenden">✕</button>
      </div>
      <div class="mag-spot-body">
        <div class="mag-spot-meta">${metaParts.join(' <span class="sep">·</span> ')}</div>
        <h2 class="mag-spot-title" data-mag-action="detail" data-mag-key="${escAttr(it.key)}">${esc(it.title)}</h2>
        ${it.overview ? `<p class="mag-spot-overview">${esc(it.overview)}</p>` : ''}
        <div class="mag-spot-reason">
          <strong>✦ Warum für dich:</strong>
          <span>${reasonText}</span>
        </div>
        <div class="mag-spot-actions">
          <button class="btn-spot-trailer" type="button" data-mag-action="trailer" data-mag-key="${escAttr(it.key)}">
            <span aria-hidden="true">▶</span><span>Trailer</span>
          </button>
          <button class="btn-spot-add${onList ? ' added' : ''}" type="button" data-mag-action="add" data-mag-key="${escAttr(it.key)}">${esc(addLabel)}</button>
          <button class="btn-spot-shortlist${onShort ? ' active' : ''}" type="button" data-mag-action="shortlist" data-mag-key="${escAttr(it.key)}" aria-pressed="${onShort}" aria-label="${escAttr(onShort ? it.title + ' von Shortlist entfernen' : 'Shortlist: ' + it.title + ' hinzufügen')}" title="${onShort ? 'Auf deiner Shortlist' : 'Direkt auf Merkliste + Top-5-Shortlist setzen'}">
            <span aria-hidden="true">${onShort ? '★' : '☆'}</span><span class="shortlist-word">Shortlist</span>
          </button>
        </div>
      </div>
    </article>`;
}

function hubCardHtml(it) {
  const posterFb = tmdbPoster(it.poster_path, 'w500');
  const art = tmdbBackdrop(it.backdrop_path) || posterFb;
  const svc = primaryServiceForMag(it);
  const matchPct = matchPctForMag(it);
  const wlItem = findWatchlistItemForMag(it);
  const onList = !!wlItem;
  const badgeDate = it.upcoming_date || it.release_date;

  const marker = svc
    ? svcMarkerHtml(svc)
    : `<div class="card-badge-vorgemerkt">${it.is_upcoming && badgeDate ? `ab ${esc(formatShortDate(badgeDate))}` : 'Vorschau'}</div>`;

  const metaBits = [];
  if (it.year) metaBits.push(esc(String(it.year)));
  metaBits.push(it.type === 'tv' ? 'Serie' : 'Film');
  if (it.rating) metaBits.push(`★ ${esc(String(it.rating))}`);
  if (it.genres && it.genres[0]) metaBits.push(esc(it.genres[0]));

  const reason = it.reason || (it.fan_of ? `Für Fans von „${it.fan_of}"` : 'Passend zu deinem Profil');
  const addLabel = onList
    ? '✓ Gemerkt'
    : (it.is_upcoming && !svc ? '+ Vormerken' : '+ Merkliste');

  return `
    <article class="mag-hub-card" data-mag-key="${escAttr(it.key)}">
      <div class="mag-hub-media" data-mag-action="detail" data-mag-key="${escAttr(it.key)}">
        ${art ? `<img class="mag-hub-art" src="${escAttr(art)}"${posterFb && posterFb !== art ? ` data-fallback="${escAttr(posterFb)}"` : ''} alt="" loading="lazy" onerror="magArtFallback(this)">` : '<div class="mag-hub-ph" aria-hidden="true">🎬</div>'}
        ${marker}
        ${matchPct ? `<span class="mag-hub-match">${matchPct}%</span>` : ''}
        <button class="mag-hub-trailer" type="button" data-mag-action="trailer" data-mag-key="${escAttr(it.key)}" aria-label="Trailer zu ${escAttr(it.title)} abspielen">▶ Trailer</button>
      </div>
      <div class="mag-hub-body">
        <h3 class="mag-hub-title" data-mag-action="detail" data-mag-key="${escAttr(it.key)}">${esc(it.title)}</h3>
        <div class="mag-hub-meta">${metaBits.join(' · ')}</div>
        <p class="mag-hub-reason">${esc(reason)}</p>
        <div class="mag-hub-actions">
          <button class="btn-hub-add${onList ? ' added' : ''}" type="button" data-mag-action="add" data-mag-key="${escAttr(it.key)}">${esc(addLabel)}</button>
          <button class="btn-hub-dismiss" type="button" data-mag-action="dismiss" data-mag-key="${escAttr(it.key)}" aria-label="${escAttr(it.title)} ausblenden" title="Nicht mein Geschmack — ausblenden">✕</button>
        </div>
      </div>
    </article>`;
}

function pickSpotlightItem(filtered) {
  if (!filtered.length) return null;
  const neuWithTrailer = filtered.find((it) => it._section === 'neu' && it.backdrop_path && it.trailer_key);
  if (neuWithTrailer) return neuWithTrailer;
  const anyWithTrailer = filtered.find((it) => it.backdrop_path && it.trailer_key);
  if (anyWithTrailer) return anyWithTrailer;
  return filtered[0];
}

function syncOccasionStrip() {
  const $occStrip = document.getElementById('occasionStrip');
  if (!$occStrip) return;
  const activeKey = activeListOccasion === 'shortlist' || activeListOccasion === 'shared' || activeListOccasion === 'mediathek' || activeListOccasion === 'top'
    ? activeListOccasion
    : (activeFilter === 'movie' || activeFilter === 'tv' ? activeFilter : 'all');
  $occStrip.querySelectorAll('[data-list-occ]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.listOcc === activeKey));
  });
}

(function bindOccasionStrip() {
  const $occStrip = document.getElementById('occasionStrip');
  if (!$occStrip) return;
  $occStrip.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-list-occ]');
    if (!btn) return;
    const occ = btn.dataset.listOcc || 'all';
    if (occ === 'movie' || occ === 'tv' || occ === 'all') {
      activeFilter = occ;
      activeListOccasion = 'all';
    } else {
      activeListOccasion = activeListOccasion === occ ? 'all' : occ;
    }
    renderWatchlist();
  });
})();

function renderDiscoverView() {
  if (!$discoverView) return;
  const all = magazineItems();

  if (all.length === 0) {
    if (magazineLoadError) {
      $discoverView.innerHTML = `
        <div class="mag-empty-hub">
          <div class="empty-icon" aria-hidden="true">⚠</div>
          <h3>Empfehlungen konnten gerade nicht geladen werden</h3>
          <p>Bitte prüfe kurz deine Verbindung und versuche es erneut — deine Empfehlungen werden nicht neu gemischt.</p>
          <button class="btn-mag-refresh" type="button" data-mag-retry="1">
            <span class="refresh-icon" aria-hidden="true">↻</span>
            <span>Erneut versuchen</span>
          </button>
        </div>`;
      return;
    }
    $discoverView.innerHTML = `
      ${buildTasteSummaryHtml()}
      <div class="mag-empty-hub">
        <div class="empty-icon" aria-hidden="true">✨</div>
        <h3>Deine Empfehlungen werden vorbereitet</h3>
        <p>Wir gleichen deine Watchlist, bevorzugten Dienste und aktuellen Streaming-Starts ab. Starte jetzt direkt deinen ersten persönlichen Durchlauf.</p>
        <button class="btn-mag-refresh${magRefreshing ? ' spinning' : ''}" type="button" data-mag-refresh="1"${magRefreshing ? ' disabled' : ''}>
          <span class="refresh-icon" aria-hidden="true">↻</span>
          <span>${magRefreshing ? 'Empfehlungen werden geladen…' : 'Jetzt Empfehlungen erstellen'}</span>
        </button>
      </div>`;
    return;
  }

  const providerBarHtml = buildProviderFilterBarHtml(all);
  const baseFiltered = filterMagazineByProvider(all, activeMagProvider);

  const isShortItem = (it) => (it.runtime && Number(it.runtime) <= 105) || (it.type === 'tv' && it.runtime && Number(it.runtime) <= 45);
  const isFreeItem = (it) => { const _ps = primaryServiceForMag(it); return Boolean(_ps && _ps.free); };
  const isMiniSeries = (it) => it.type === 'tv' && (!it.seasons || Number(it.seasons) <= 1);

  const shortCount = baseFiltered.filter(isShortItem).length;
  const freeCount = baseFiltered.filter(isFreeItem).length;
  const miniCount = baseFiltered.filter(isMiniSeries).length;

  const collections = [];
  if (shortCount >= 2) {
    collections.push({
      id: 'short',
      badge: `✦ Sammlung · ${shortCount} Titel`,
      title: 'Feierabend unter 105 Minuten',
      meta: 'Kompakte Filme & kurze Folgen für heute Abend',
      match: isShortItem,
    });
  }
  if (freeCount >= 2) {
    collections.push({
      id: 'free',
      badge: `● Mediathek · ${freeCount} frei`,
      title: 'Sofort frei in ARD, ZDF & ARTE',
      meta: 'Ohne Abo direkt abspielbar',
      match: isFreeItem,
    });
  } else if (miniCount >= 2) {
    collections.push({
      id: 'miniseries',
      badge: `✦ Miniserien · ${miniCount} Tipps`,
      title: 'Abgeschlossene Staffeln & Neustarts',
      meta: 'Schnell durchgeschaut ohne Endlos-Bindung',
      match: isMiniSeries,
    });
  }

  let promptDismissed = false;
  try { promptDismissed = localStorage.getItem(FREE_PROMPT_DISMISS_KEY) === '1'; } catch { /* ignore */ }
  const promptHtml = freeCount >= 1 && !promptDismissed && activeMagCollection !== 'free'
    ? `
      <div class="mag-contrast-prompt" role="region" aria-label="Mediathek-Tipp">
        <div>
          <div class="mag-prompt-title">${freeCount} freie Mediathek-${freeCount === 1 ? 'Empfehlung passt' : 'Empfehlungen passen'} zu dir</div>
          <div class="mag-prompt-sub">ARD, ZDF, ARTE &amp; 3sat · sofort ohne Abo starten</div>
        </div>
        <div class="mag-prompt-actions">
          <button class="mag-prompt-cta" type="button" data-mag-coll="free">Ansehen</button>
          <button class="mag-prompt-close" type="button" data-mag-dismiss-prompt="1" aria-label="Hinweis ausblenden">×</button>
        </div>
      </div>`
    : '';

  const collectionsHtml = collections.length > 0
    ? `
      <div class="mag-collections-row" aria-label="Kuratierte Sammlungen">
        ${collections.map((c) => `
          <div class="mag-stack-wrap">
            <div class="mag-stack-layer-2" aria-hidden="true"></div>
            <div class="mag-stack-layer-1" aria-hidden="true"></div>
            <button class="mag-collection-card" type="button" data-mag-coll="${c.id}" aria-pressed="${activeMagCollection === c.id}">
              <span class="mag-coll-pill">${esc(c.badge)}</span>
              <span class="mag-coll-title">${esc(c.title)}</span>
              <span class="mag-coll-meta">${esc(c.meta)}</span>
            </button>
          </div>
        `).join('')}
      </div>`
    : '';

  const activeColl = collections.find((c) => c.id === activeMagCollection);
  const filtered = activeColl ? baseFiltered.filter(activeColl.match) : baseFiltered;
  const hero = pickSpotlightItem(filtered);
  const heroKey = hero ? hero.key : null;

  const ts = (magazine && magazine.taste_summary) || {};
  const seedAnchors = (Array.isArray(ts.seed_titles) && ts.seed_titles.length > 0)
    ? ts.seed_titles.slice(0, 2)
    : items.filter(i => !i.watched).slice(0, 2).map(i => i.title).filter(Boolean);
  const topGenres = Array.isArray(ts.top_genres) ? ts.top_genres.slice(0, 2) : [];
  const activeProvSvc = activeMagProvider && activeMagProvider !== 'all' && activeMagProvider !== '__upcoming__'
    ? SERVICES.find(s => s.id === activeMagProvider)
    : null;
  const contextParts = [];
  if (seedAnchors.length > 0) contextParts.push(`wie ${seedAnchors.join(' & ')}`);
  if (topGenres.length > 0) contextParts.push(`Fokus ${topGenres.join(' · ')}`);
  if (activeProvSvc) contextParts.push(`bei ${activeProvSvc.name}`);
  const contextDetailText = contextParts.length > 0
    ? contextParts.join(' · ')
    : 'Abgestimmt auf deine gespeicherten Titel & Dienste';
  const contextLineHtml = filtered.length > 0
    ? `
      <div class="mag-context-frame" role="note" aria-label="Empfehlungskontext">
        <span class="mag-context-kicker">Passend zu deinen Favoriten</span>
        <span class="mag-context-detail">${esc(contextDetailText)}</span>
      </div>`
    : '';

  const railDefs = [
    { id: 'neu', icon: '🔥', title: 'Blockbuster & Neu im Abo', sub: 'Frisch gestartet bei deinen Diensten' },
    { id: 'entdeckt', icon: '🎯', title: 'Aus deiner Liste gelernt', sub: 'Passend zu deinen Favoriten abgeleitet' },
    { id: 'demnaechst', icon: '🗓️', title: 'Demnächst vormerken', sub: 'Kommende Neustarts zum Vorab-Speichern' },
  ];

  const railsHtml = railDefs.map((def) => {
    const secItems = filtered.filter((it) => it._section === def.id && it.key !== heroKey);
    if (secItems.length === 0) return '';
    return `
      <section class="mag-rail-section" data-rail="${def.id}">
        <div class="mag-rail-head">
          <div class="mag-rail-head-copy">
            <h3 class="mag-rail-title">${def.icon} ${esc(def.title)}</h3>
            <span class="mag-rail-desc">${esc(def.sub)}</span>
          </div>
          <span class="mag-rail-sub">${secItems.length} ${secItems.length === 1 ? 'Tipp' : 'Tipps'}</span>
        </div>
        <div class="mag-rail-grid">
          ${secItems.map(hubCardHtml).join('')}
        </div>
      </section>`;
  }).filter(Boolean).join('');

  $discoverView.innerHTML = `
    ${buildTasteSummaryHtml()}
    ${providerBarHtml}
    ${promptHtml}
    ${collectionsHtml}
    ${contextLineHtml}
    ${hero ? spotlightHeroHtml(hero) : ''}
    ${railsHtml}`;
}

function refreshDiscoverButtonStates() {
  if (!$discoverView || activeMainView !== 'discover') return;
  $discoverView.querySelectorAll('[data-mag-action="add"]').forEach((btn) => {
    const it = findMagazineItem(btn.dataset.magKey);
    if (!it) return;
    const onList = !!findWatchlistItemForMag(it);
    const svc = primaryServiceForMag(it);
    btn.classList.toggle('added', onList);
    btn.textContent = onList ? '✓ Gemerkt' : (it.is_upcoming && !svc ? '+ Vormerken' : '+ Merkliste');
  });
  $discoverView.querySelectorAll('[data-mag-action="shortlist"]').forEach((btn) => {
    const it = findMagazineItem(btn.dataset.magKey);
    if (!it) return;
    const wlItem = findWatchlistItemForMag(it);
    const onShort = !!(wlItem && isOnShortlist(wlItem.id));
    btn.classList.toggle('active', onShort);
    btn.setAttribute('aria-pressed', String(onShort));
    btn.setAttribute('aria-label', onShort ? `${it.title} von Shortlist entfernen` : `Shortlist: ${it.title} hinzufügen`);
    btn.innerHTML = `<span aria-hidden="true">${onShort ? '★' : '☆'}</span><span class="shortlist-word">Shortlist</span>`;
  });
}

// ---- Magazin-Detail-Sheet (#magazineModal) ----
function openMagazineItemDetail(key) {
  const it = findMagazineItem(key);
  if (!it || !$magazineModal || !$magazineModalBody) return;

  const titleEl = document.getElementById('magazineModalTitle');
  if (titleEl) titleEl.textContent = it.title || 'Empfehlung';

  const hero = tmdbBackdrop(it.backdrop_path) || tmdbPoster(it.poster_path, 'w500');
  const matchPct = matchPctForMag(it);
  const wlItem = findWatchlistItemForMag(it);
  const onList = !!wlItem;
  const onShort = !!(wlItem && isOnShortlist(wlItem.id));

  const lang = it.original_language
    ? (LANG_MAP[it.original_language] || it.original_language.toUpperCase()) : null;
  const facts = [];
  if (matchPct) facts.push({ big: `${matchPct}% Match`, small: 'Dein Profil', accent: true });
  if (it.rating) facts.push({ big: `★ ${it.rating}`, small: 'TMDB-Wertung' });
  if (it.type === 'tv' && (it.episodes || it.seasons)) {
    facts.push({ big: it.seasons && it.seasons > 1 ? `${it.seasons} Staffeln` : `${it.episodes || '?'} Folgen`, small: 'Umfang' });
  } else if (it.runtime) {
    facts.push({ big: `${it.runtime} Min.`, small: 'Laufzeit' });
  }
  if (it.certification) facts.push({ big: `FSK ${esc(it.certification)}`, small: lang ? esc(lang) : 'Freigabe' });
  else if (it.director) facts.push({ big: esc(it.director), small: 'Regie / Idee' });

  const provBadges = (Array.isArray(it.providers_app) ? it.providers_app : [])
    .map((id) => SERVICES.find((s) => s.id === id))
    .filter(Boolean)
    .map((s) => `<div class="detail-provider-badge with-logo is-current">${svcInlineLogoHtml(s)}${esc(s.name)}</div>`)
    .join('');

  const castHtml = (it.cast && it.cast.length) ? `
    <div class="mag-cast">${it.cast.slice(0, 4).map((m) => {
      const photo = tmdbProfile(m.profile_path);
      const inner = photo
        ? `<img src="${escAttr(photo)}" alt="" loading="lazy">`
        : `<span class="mag-cast-ini">${esc(initials(m.name))}</span>`;
      return `<div class="mag-cast-m"><div class="mag-cast-av">${inner}</div><span class="mag-cast-name">${esc(m.name)}</span></div>`;
    }).join('')}</div>` : '';

  const deTags = [...new Set((it.keywords || []).map(deKeyword).filter(Boolean))];
  const tagsHtml = deTags.length
    ? `<div class="mag-tags">${deTags.slice(0, 4).map((k) => `<span class="mag-tag">${esc(k)}</span>`).join('')}</div>`
    : '';

  const recsHtml = (it.recommendations && it.recommendations.length) ? `
    <div class="mag-recs">
      <span class="mag-box-label mag-recs-label">Das könnte dir auch gefallen</span>
      <div class="mag-recs-row">${it.recommendations.slice(0, 2).map((r) => {
        const poster = tmdbPoster(r.poster_path, 'w185');
        return `<div class="mag-rec" role="button" tabindex="0" data-rec-id="${r.id}" data-rec-title="${escAttr(r.title)}" aria-label="${escAttr(r.title)} zur Watchlist hinzufügen">${poster ? `<img src="${escAttr(poster)}" alt="" loading="lazy">` : '<div class="mag-rec-ph"></div>'}<span class="mag-rec-title">${esc(r.title)}</span><span class="mag-rec-add" aria-hidden="true">+</span></div>`;
      }).join('')}</div>
    </div>` : '';

  const fanInline = it.fan_of && (!it.reason || !it.reason.includes(it.fan_of))
    ? ` <span class="mag-why-fan">Für Fans von ${esc(it.fan_of)}.</span>`
    : '';

  const primarySvc = primaryServiceForMag(it);
  const skyMagBtnHtml = primarySvc && primarySvc.id === 'sky' && isMacDesktop()
    ? `<a class="btn-primary-cta" href="skygo://" data-sky-copy="${escAttr(it.title || '')}" aria-label="Sky Go öffnen (kopiert Titel und startet Sky Go App)">
        <span aria-hidden="true">▶</span> Sky Go öffnen <span class="btn-cta-ext" aria-hidden="true">↗</span>
      </a>`
    : '';
  const sendShareCtaHtml = it._fromShareSend
    ? `<button class="btn-primary-cta btn-share-send" type="button" data-mag-modal-action="share" data-mag-key="${escAttr(it.key)}">
        <span aria-hidden="true">↗</span> Jetzt per iMessage teilen
      </button>`
    : '';

  $magazineModalBody.innerHTML = `
    <div class="mag-detail-body" data-mag-key="${escAttr(it.key)}">
      <div class="mag-detail-col-left">
        ${hero ? `<div class="mag-detail-hero"><img src="${escAttr(hero)}" alt=""></div>` : ''}
        ${it.tagline ? `<p class="mag-tagline">„${esc(it.tagline)}"</p>` : ''}
        ${facts.length ? `<div class="mag-facts">${facts.slice(0, 4).map((f) => `<div class="mag-fact${f.accent ? ' mag-fact-accent' : ''}"><span class="mag-fact-big">${f.big}</span><span class="mag-fact-small">${f.small}</span></div>`).join('')}</div>` : ''}
      </div>
      <div class="mag-detail-col-right">
        ${provBadges ? `<div class="detail-providers" style="margin-bottom:0">${provBadges}</div>` : ''}
        ${it.overview ? `<p class="detail-overview" style="margin-bottom:0">${esc(it.overview)}</p>` : ''}
        ${it.reason ? `<div class="mag-why"><span class="mag-box-label mag-why-label">Warum es zu dir passt</span><span class="mag-box-text">${esc(it.reason)}${fanInline}</span></div>` : ''}
        ${castHtml}
        ${tagsHtml}
        ${recsHtml}
        <div class="mag-detail-actions">
          ${sendShareCtaHtml}
          ${skyMagBtnHtml}
          <button class="${it._fromShareSend ? 'btn-trailer' : 'btn-primary-cta'}" type="button" data-mag-modal-action="trailer" data-mag-key="${escAttr(it.key)}">
            <span aria-hidden="true">▶</span> Trailer ansehen
          </button>
          <div class="mag-detail-row">
            <button class="btn-watched" type="button" data-mag-modal-action="add" data-mag-key="${escAttr(it.key)}">
              ${onList ? '✓ Auf deiner Watchlist' : (it.is_upcoming && !provBadges ? '+ Vormerken' : '+ Auf die Watchlist')}
            </button>
            <button class="btn-share" type="button" data-mag-modal-action="share" data-mag-key="${escAttr(it.key)}">↗ Teilen</button>
            <button class="btn-shortlist${onShort ? ' on-shortlist' : ''}" type="button" data-mag-modal-action="shortlist" data-mag-key="${escAttr(it.key)}" aria-pressed="${onShort}">
              ${onShort ? '★ Shortlist' : '☆ Shortlist'}
            </button>
            ${it._section === 'shared' ? '' : `<button class="btn-remove" type="button" data-mag-modal-action="dismiss" data-mag-key="${escAttr(it.key)}">✕ Ausblenden</button>`}
          </div>
        </div>
      </div>
    </div>`;

  $magazineModal.classList.add('open');
  resetOverlayScroll($magazineModal);
  openOverlay($magazineModal, () => {
    const c = document.getElementById('magazineModalClose');
    if (c) c.focus();
  });
}

function openMagazineModal() {
  switchMainView('discover');
}

function closeMagazineModal(opts) {
  $magazineModal.classList.remove('open');
  closeOverlay($magazineModal, !(opts && opts.restoreFocus === false));
}

function openFilterSheet() {
  if (!$filterModal) return;
  setActiveFilterFacet(activeFilterFacet);
  updateFilterSheetUi();
  $filterModal.classList.add('open');
  if (typeof $filterModal.showModal === 'function') {
    if (!$filterModal.open) $filterModal.showModal();
  } else if (typeof $filterModal.setAttribute === 'function') {
    $filterModal.setAttribute('open', '');
  }
  openOverlay($filterModal, () => { const c = document.getElementById('filterClose'); if (c) c.focus(); });
}

function closeFilterSheet() {
  if (!$filterModal) return;
  if ($filterModal.open && typeof $filterModal.close === 'function') {
    $filterModal.close();
  } else if (typeof $filterModal.removeAttribute === 'function') {
    $filterModal.removeAttribute('open');
  }
  if ($filterModal.classList.contains('open')) {
    $filterModal.classList.remove('open');
    closeOverlay($filterModal);
  }
}

function maybeAutoOpenMagazine() {
  const params = new URLSearchParams(window.location.search);
  const viewParam = params.get('view');
  let target = null;
  if (params.get('magazin') === '1' || viewParam === 'discover') target = 'discover';
  else if (viewParam === 'live') target = 'live';
  else if (viewParam === 'primetime') target = 'primetime';
  if (!target) return;
  params.delete('magazin');
  params.delete('view');
  const newUrl = params.toString()
    ? `${window.location.pathname}?${params.toString()}`
    : window.location.pathname;
  window.history.replaceState({}, '', newUrl);
  if (SYNC_ENABLED) switchMainView(target);
}

// ---- Inline YouTube Trailer Player (#trailerModal) ----
function pickBestYoutubeKey(videos) {
  const list = (Array.isArray(videos) ? videos : []).filter(
    (v) => v && v.site === 'YouTube' && v.key && (v.type === 'Trailer' || v.type === 'Teaser' || v.type === 'Clip'),
  );
  const tRank = (t) => (t === 'Trailer' ? 0 : (t === 'Teaser' ? 1 : 2));
  const lRank = (l) => (l === 'de' ? 0 : (l === 'en' ? 1 : 2));
  list.sort((a, b) => {
    if (tRank(a.type) !== tRank(b.type)) return tRank(a.type) - tRank(b.type);
    if (!!b.official !== !!a.official) return (b.official ? 1 : 0) - (a.official ? 1 : 0);
    return lRank(a.iso_639_1) - lRank(b.iso_639_1);
  });
  return list.length > 0 ? list[0].key : null;
}

async function resolveTrailerKey(type, tmdbId, knownKey) {
  if (knownKey) return knownKey;
  const cacheId = `${type}:${tmdbId}`;
  if (trailerCache.has(cacheId)) return trailerCache.get(cacheId) || null;
  if (!SYNC_ENABLED || !tmdbId) return null;
  try {
    const res = await fetchT(
      `${WORKER_BASE}/tmdb/details?type=${encodeURIComponent(type)}&id=${encodeURIComponent(tmdbId)}&videos=1`,
      { headers: { 'X-API-Key': SYNC_KEY } },
    );
    if (!res.ok) return null;
    const data = await res.json();
    const key = pickBestYoutubeKey(data && data.videos && data.videos.results);
    trailerCache.set(cacheId, key || '');
    return key;
  } catch (_) {
    return null;
  }
}

function youtubeSearchUrl(title, year) {
  const q = `${title || ''} ${year || ''} Trailer Deutsch`.trim();
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

async function openTrailerModal({ title, year, type, tmdbId, trailerKey, searchQuery, magItem }) {
  if (!$trailerModal) return;
  const $title = document.getElementById('trailerModalTitle');
  const $stage = document.getElementById('trailerStage');
  const $footer = document.getElementById('trailerFooter');
  if (!$stage || !$footer) return;

  if ($title) $title.textContent = `${title || 'Trailer'} — Trailer`;
  $stage.innerHTML = '<div class="trailer-fallback"><div class="loading-spinner"></div><span>Trailer wird geladen…</span></div>';
  $footer.replaceChildren();

  const existingMiniMatch = items.find((x) => x.tmdbId === tmdbId && x.type === type);
  setMiniActiveItem({
    itemId: existingMiniMatch ? existingMiniMatch.id : null,
    tmdbId,
    type,
    title,
    year,
    poster: (existingMiniMatch && existingMiniMatch.poster) || (magItem && magItem.poster_path) || null,
    serviceId: existingMiniMatch ? existingMiniMatch.serviceId : null,
    trailerKey: trailerKey || null,
    searchQuery: searchQuery || null,
    mode: 'trailer',
  });

  const hadUnderlyingModal = ($detailModal && $detailModal.classList.contains('open'))
    || ($magazineModal && $magazineModal.classList.contains('open'));
  trailerPrevFocus = hadUnderlyingModal ? lastFocused : null;
  if ($detailModal && $detailModal.open && activeDetailItem) {
    detailReopenItem = activeDetailItem;
    closeDetailModal();
  }

  $trailerModal.classList.add('open');
  openOverlay($trailerModal, () => {
    const c = document.getElementById('trailerModalClose');
    if (c) c.focus();
  });

  const resolvedKey = await resolveTrailerKey(type, tmdbId, trailerKey);
  if (!$trailerModal.classList.contains('open')) return;

  const ytSearch = searchQuery
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery)}`
    : youtubeSearchUrl(title, year);
  const ytDirect = resolvedKey
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(resolvedKey)}`
    : ytSearch;

  if (resolvedKey) {
    if (magItem && !magItem.trailer_key) magItem.trailer_key = resolvedKey;
    const embedSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(resolvedKey)}?autoplay=1&playsinline=1&rel=0`;
    $stage.innerHTML = `<iframe src="${escAttr(embedSrc)}" title="Trailer zu ${escAttr(title || '')}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  } else {
    $stage.innerHTML = `
      <div class="trailer-fallback">
        <p>Für „${esc(title || '')}" liegt bei TMDB noch kein direkter Video-Code vor.</p>
        <a class="btn-primary-cta" style="padding:0 22px" href="${escAttr(ytSearch)}" target="_blank" rel="noopener">
          <span aria-hidden="true">▶</span> Trailer direkt auf YouTube öffnen <span class="btn-cta-ext" aria-hidden="true">↗</span>
        </a>
      </div>`;
  }

  const onList = items.some((x) => x.tmdbId === tmdbId && x.type === type);
  const addBtnHtml = magItem
    ? `<button class="btn-spot-add${onList ? ' added' : ''}" id="trailerAddBtn" type="button" style="flex:0 0 auto">${onList ? '✓ Auf deiner Merkliste' : '+ Auf meine Merkliste'}</button>`
    : '<span></span>';

  $footer.innerHTML = `
    ${addBtnHtml}
    <div class="trailer-footer-actions">
      <button class="btn-share" id="trailerShareBtn" type="button">↗ Teilen</button>
      <a class="btn-yt-ext" href="${escAttr(ytDirect)}" target="_blank" rel="noopener">
        <span>Auf YouTube öffnen</span><span aria-hidden="true">↗</span>
      </a>
    </div>`;

  const $trailerShareBtn = document.getElementById('trailerShareBtn');
  if ($trailerShareBtn) {
    $trailerShareBtn.addEventListener('click', () => {
      const wlMatch = tmdbId ? items.find((x) => Number(x.tmdbId) === Number(tmdbId) && x.type === type) : null;
      const svc = wlMatch ? SERVICES.find((s) => s.id === wlMatch.serviceId) : (magItem ? primaryServiceForMag(magItem) : null);
      shareWatchlistContent({
        title,
        year,
        type,
        tmdbId,
        serviceLabel: svc ? svc.name : '',
        trailerKey: resolvedKey || null,
      });
    });
  }

  const $addBtn = document.getElementById('trailerAddBtn');
  if ($addBtn && magItem) {
    $addBtn.addEventListener('click', async () => {
      if (findWatchlistItemForMag(magItem)) return;
      $addBtn.disabled = true;
      $addBtn.textContent = 'Wird gespeichert…';
      await addFromMagazine(magItem);
      $addBtn.disabled = false;
      $addBtn.classList.add('added');
      $addBtn.textContent = '✓ Auf deiner Merkliste';
    });
  }
}

function closeTrailerModal() {
  if (!$trailerModal || !$trailerModal.classList.contains('open')) return;
  const $stage = document.getElementById('trailerStage');
  if ($stage) $stage.replaceChildren(); // Stoppt YouTube-Audio sofort
  $trailerModal.classList.remove('open');
  closeOverlay($trailerModal);
  if (detailReopenItem && !$pinModal.classList.contains('open')) {
    const itemToReopen = detailReopenItem;
    detailReopenItem = null;
    openDetail(itemToReopen);
  } else if (($detailModal && $detailModal.classList.contains('open'))
      || ($magazineModal && $magazineModal.classList.contains('open'))) {
    setBackgroundInert(true);
    if (trailerPrevFocus) lastFocused = trailerPrevFocus;
  }
  trailerPrevFocus = null;
}

function openTrailerModalForMagKey(key) {
  const it = findMagazineItem(key);
  if (!it) return;
  openTrailerModal({
    title: it.title,
    year: it.year,
    type: it.type,
    tmdbId: it.tmdb_id,
    trailerKey: it.trailer_key || null,
    searchQuery: it.trailer_search_query || null,
    magItem: it,
  });
}

function openTrailerForWatchlistItem(item) {
  if (!item) return;
  openTrailerModal({
    title: item.title,
    year: item.year,
    type: item.type,
    tmdbId: item.tmdbId,
    trailerKey: null,
    searchQuery: `${item.title || ''} ${item.year || ''} Trailer Deutsch`.trim(),
    magItem: null,
  });
}

// ---- Magazin-Interaktionen: Merkliste, Shortlist, Ausblenden + Undo, Neu mischen ----
async function handleMagAddClick(key, btn) {
  const it = findMagazineItem(key);
  if (!it) return;
  const existing = findWatchlistItemForMag(it);
  if (existing) {
    if ($magazineModal && $magazineModal.classList.contains('open')) closeMagazineModal({ restoreFocus: false });
    openDetail(existing);
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Speichert…';
  }
  await addFromMagazine(it);
  if (btn) btn.disabled = false;
  refreshDiscoverButtonStates();
}

async function handleMagShortlistClick(key, btn) {
  const it = findMagazineItem(key);
  if (!it) return;
  let wlItem = findWatchlistItemForMag(it);
  if (!wlItem) {
    if (btn) btn.disabled = true;
    await addFromMagazine(it, { silent: true });
    if (btn) btn.disabled = false;
    wlItem = findWatchlistItemForMag(it);
  }
  if (!wlItem) return;

  if (isOnShortlist(wlItem.id)) {
    const prevSlot = wlItem.shortlist;
    removeFromShortlist(wlItem.id);
    showUndoBar(`„${it.title}" von Shortlist gelöst`, () => {
      restoreShortlistSlot(wlItem, prevSlot);
      saveItems();
      renderShortlist();
      renderWatchlist();
      refreshDiscoverButtonStates();
    });
  } else if (isShortlistFull()) {
    showAutoAddToast(`✓ Auf Merkliste (Shortlist voll — max. ${SHORTLIST_MAX})`, 'info');
  } else {
    addToShortlist(wlItem.id);
    showAutoAddToast(`★ „${it.title}" auf Merkliste & Shortlist`, 'success');
  }
  renderWatchlist();
  refreshDiscoverButtonStates();
}

let magFeedbackInFlight = null;

function sendMagazineFeedback(key, action, title, meta) {
  if (!SYNC_ENABLED) return Promise.resolve(true);
  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  const payload = { key, action, title: title || '' };
  if (meta && (meta.type === 'movie' || meta.type === 'tv')) payload.type = meta.type;
  if (meta && Array.isArray(meta.genre_ids) && meta.genre_ids.length > 0) payload.genre_ids = meta.genre_ids;
  if (meta && meta.item && typeof meta.item === 'object') payload.item = meta.item;
  if (meta && meta.section) payload.section = meta.section;
  const run = () => {
    if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return Promise.resolve(false);
    return fetchT(MAGAZINE_FEEDBACK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': reqKey },
      body: JSON.stringify(payload),
    }).then(async (res) => {
      if (!res || !res.ok) return false;
      if (action === 'undo' && typeof res.json === 'function') {
        const body = await res.json().catch(() => null);
        if (body && body.restored === false) return false;
      }
      return true;
    }).catch((err) => {
      console.warn('Magazine feedback failed:', err);
      return false;
    });
  };
  const next = magFeedbackInFlight
    ? magFeedbackInFlight.then(run, run)
    : run();
  magFeedbackInFlight = next;
  next.then(() => {
    if (magFeedbackInFlight === next) magFeedbackInFlight = null;
  });
  return next;
}

function restoreMagazineItemSnapshot(removedSectionId, removedIndex, removedItem, origEpoch, origMagazine, anchorNextKey) {
  if (origEpoch !== undefined && origEpoch !== syncSwitchEpoch) return;
  if (origMagazine && magazine !== origMagazine) return;
  const sec = magazine && Array.isArray(magazine.sections)
    ? magazine.sections.find((s) => s.id === removedSectionId)
    : null;
  if (!sec || !Array.isArray(sec.items)) return;
  const key = removedItem.key || `${removedItem.type}_${removedItem.tmdb_id}`;
  if (sec.items.some((x) => (x.key || `${x.type}_${x.tmdb_id}`) === key)) return;
  let insertAt = Math.min(removedIndex, sec.items.length);
  if (anchorNextKey) {
    const anchorIdx = sec.items.findIndex((x) => (x.key || `${x.type}_${x.tmdb_id}`) === anchorNextKey);
    if (anchorIdx !== -1) insertAt = anchorIdx;
  }
  sec.items.splice(insertAt, 0, removedItem);
  if (magazine.counts) magazine.counts[sec.id] = sec.items.length;
  updateViewCounts();
  renderDiscoverView();
}

function dismissMagazineItemByKey(key) {
  if (!magazine || !Array.isArray(magazine.sections)) return;
  const origMagazine = magazine;
  const origEpoch = syncSwitchEpoch;
  let removedItem = null;
  let removedSectionId = null;
  let removedIndex = -1;
  let anchorNextKey = null;

  for (const sec of magazine.sections) {
    if (!Array.isArray(sec.items)) continue;
    const idx = sec.items.findIndex((it) => (it.key || `${it.type}_${it.tmdb_id}`) === key);
    if (idx !== -1) {
      removedItem = sec.items[idx];
      removedSectionId = sec.id;
      removedIndex = idx;
      const nextIt = sec.items[idx + 1];
      anchorNextKey = nextIt ? (nextIt.key || `${nextIt.type}_${nextIt.tmdb_id}`) : null;
      sec.items.splice(idx, 1);
      if (magazine.counts) magazine.counts[sec.id] = sec.items.length;
      break;
    }
  }
  if (!removedItem) return;

  if ($magazineModal && $magazineModal.classList.contains('open')) {
    closeMagazineModal();
  }
  updateViewCounts();
  renderDiscoverView();
  let undone = false;
  sendMagazineFeedback(key, 'dismiss', removedItem.title, {
    type: removedItem.type,
    genre_ids: removedItem.genre_ids,
  }).then((ok) => {
    if (!ok && !undone && origEpoch === syncSwitchEpoch && magazine === origMagazine) {
      restoreMagazineItemSnapshot(removedSectionId, removedIndex, removedItem, origEpoch, origMagazine, anchorNextKey);
      showAutoAddToast('Ausblenden konnte nicht gespeichert werden.', 'error');
    }
  });

  showUndoBar(`„${removedItem.title}" ausgeblendet`, () => {
    undone = true;
    if (origEpoch !== syncSwitchEpoch || magazine !== origMagazine) return;
    restoreMagazineItemSnapshot(removedSectionId, removedIndex, removedItem, origEpoch, origMagazine, anchorNextKey);
    sendMagazineFeedback(key, 'undo', removedItem.title, {
      type: removedItem.type,
      section: removedSectionId,
      item: removedItem,
    }).then((ok) => {
      if (!ok && origEpoch === syncSwitchEpoch && magazine === origMagazine) {
        showAutoAddToast('Rückgängig konnte nicht gespeichert werden.', 'error');
      }
    });
  });
}

async function refreshMagazineNow() {
  if (!SYNC_ENABLED || magRefreshing) return;
  magRefreshing = true;
  renderDiscoverView();
  try {
    const res = await fetchT(`${MAGAZINE_REFRESH_URL}?force=1`, {
      method: 'POST',
      headers: { 'X-API-Key': SYNC_KEY },
    }, 22000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && data.magazine && data.refreshed === true) {
      magazine = data.magazine;
      activeMagProvider = 'all';
      showAutoAddToast('✓ Frische Empfehlungen für dich gemischt', 'success');
    } else if (data && data.cooldown) {
      if (data.magazine) magazine = data.magazine;
      showAutoAddToast('Auswahl wurde gerade erst gemischt — bitte kurz warten.', 'info');
    } else {
      if (data && data.magazine) magazine = data.magazine;
      showAutoAddToast((data && data.message) || 'Auswahl ist bereits auf dem neuesten Stand', 'info');
    }
  } catch (err) {
    console.error('Magazine refresh error:', err);
    showAutoAddToast('Neu mischen gerade nicht erreichbar', 'error');
  } finally {
    magRefreshing = false;
    updateViewCounts();
    renderDiscoverView();
  }
}

// Legacy-Stubs fuer eventuelle Alt-Aufrufe
function openMagazineReader() { switchMainView('discover'); }
function closeMagazineReader() {}
function updateFab() {}

// ---- Vorgemerkt (service-less / upcoming watchlist items) ----

// Bookmark a title that has no streaming service yet (serviceId stays null).
// Returns false if it's already on the watchlist.
function addVorgemerkt(data) {
  if (items.some(x => x.tmdbId === data.tmdbId && x.type === data.type)) return false;
  items.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).substring(2, 6),
    tmdbId: data.tmdbId,
    title: data.title,
    year: data.year || '',
    type: data.type,
    poster: data.poster || null,
    backdrop: data.backdrop || null,
    overview: data.overview || '',
    rating: data.rating || null,
    serviceId: null,              // null serviceId === "vorgemerkt"
    releaseDate: data.releaseDate || null,
    lastPromoteCheck: null,
    watched: false,
    addedAt: Date.now(),
    updatedAt: Date.now(),
    providers: data.providers || { flat: [], rent: [], buy: [] },
  });
  saveItems();
  renderFilterBar();
  renderWatchlist();
  return true;
}

// WL-28: frisch gepruefte Anbieter auf ein Item anwenden. Bleibt der gewaehlte
// Dienst ohne Zusatzkosten verfuegbar, bleibt er (manuelle Wahl respektiert);
// sonst gilt der beste. Ohne Angebot → vorgemerkt (serviceId null).
// WL-30: ein von Hand gesetzter Dienst gilt unabhaengig vom Urteil — nie 'demoted';
// hat ein aelterer Client ihn zurueckgestuft, stellt der naechste Lauf ihn wieder her.
// Rueckgabe: 'promoted' | 'changed' | 'demoted' | 'updated' | null. Mutiert das Item.
function applyProviders(item, providers) {
  const before = item.serviceId != null ? item.serviceId : null;
  let next = before;
  if (!item.watched) {
    const pinned = pinnedService(item);
    next = pinned || (providers.flat.includes(before) ? before : (providers.flat[0] || null));
  }
  const strip = (p) => JSON.stringify({ ...(p || {}), checkedAt: 0 });
  const changedProviders = strip(item.providers) !== strip(providers);
  item.providers = providers;
  // Passiver Hintergrund-Check darf updatedAt nicht anheben — sonst wuerde ein
  // Provider-Refresh beim Sync parallele User-Edits oder Loeschungen ueberschreiben.
  item.providerCheckedAt = (providers && Number(providers.checkedAt)) || Date.now();
  if (next === before) {
    if (changedProviders) return 'updated';
    return null;
  }
  item.serviceId = next;
  if (before == null) return 'promoted';
  return next == null ? 'demoted' : 'changed';
}

function tmdbWatchUrl(item) {
  return `https://www.themoviedb.org/${item.type}/${item.tmdbId}/watch?locale=DE`;
}

// WL-43: Echter macOS-Desktop (ohne iPadOS im Desktop-Modus, das maxTouchPoints > 1 meldet).
function isMacDesktop() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav) return false;
  const ua = nav.userAgent || '';
  if (/iphone|ipad|ipod|android/i.test(ua)) return false;
  if ((nav.maxTouchPoints || 0) > 1) return false;
  const platform = (nav.userAgentData && nav.userAgentData.platform) || nav.platform || '';
  return /mac/i.test(platform) || /macintosh|mac os x/i.test(ua);
}

// WL-6: Tastenkürzel (⌘V) nur am Mac anzeigen
function skyCopyToastMessage(title) {
  if (!title) return 'Sky Go wird geöffnet…';
  return isMacDesktop()
    ? `„${title}" kopiert — in Sky Go einfügen (⌘V)`
    : `„${title}" kopiert. In Sky Go ins Suchfeld einfügen.`;
}

function fallbackCopyViaTextarea(text) {
  try {
    const prev = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    Object.assign(ta.style, { position: 'fixed', top: '0', left: '0', opacity: '0', pointerEvents: 'none' });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (prev && typeof prev.focus === 'function') prev.focus();
    return Boolean(ok);
  } catch (_) {
    return false;
  }
}

function copyTextToClipboard(text) {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      const p = navigator.clipboard.writeText(text);
      if (p && typeof p.catch === 'function') {
        p.catch(() => fallbackCopyViaTextarea(text));
      }
      return true;
    } catch (_) {
      return fallbackCopyViaTextarea(text);
    }
  }
  return fallbackCopyViaTextarea(text);
}

// Primaer-Aktion: direkt zum gewaehlten Anbieter (Link vom Worker: Such-Seite
// des Dienstes oder TMDB, wo keine Such-Seite belegt ist). Ohne Anbieter keine
// Primaer-Aktion — der TMDB-Link steht dann in der Quellen-Zeile.
// Ohne belegte Such-Seite (direct false) fuehrt der Knopf ehrlich beschriftet
// zur TMDB-Watch-Seite, statt "Bei <Dienst> ansehen" zu versprechen.
function detailCtaHtml(item, svc) {
  if (!svc) return '<span class="detail-cta-slot"></span>';
  let direct = Boolean(item.providers && item.providers.direct && item.providers.direct[svc.id]);
  let link = direct ? item.providers.links[svc.id] : tmdbWatchUrl(item);
  // Such-Seite ohne Titel-Parameter (Disney+, Paramount+): ehrlich "suchen"
  let prefilled = direct && (!item.providers || !item.providers.prefilled || item.providers.prefilled[svc.id] !== false);
  // Selbstheilung fuer gecachte skygo://-Links aus dem ersten WL-43-Versuch:
  // sofort auf den gueltigen https-Suchlink zurueckfuehren, damit iOS nie scheitert.
  if (svc.id === 'sky' && direct && typeof link === 'string' && link.startsWith('skygo://')) {
    link = SERVICE_SEARCH.sky.replace('{q}', encodeURIComponent(item.title || ''));
    prefilled = true;
  }
  // WL-30: von Hand gesetzter Dienst ohne Worker-Link → eigene Kopie der Such-Vorlage
  if (!direct && pinnedService(item) === svc.id && SERVICE_SEARCH[svc.id]) {
    const tpl = SERVICE_SEARCH[svc.id];
    link = tpl.replace('{q}', encodeURIComponent(item.title || ''));
    direct = true;
    prefilled = tpl.includes('{q}');
  }
  // WL-43: Sky Go DE hat weder Web-Player noch Inhalts-Deep-Links, startet auf
  // macOS Desktop aber per `skygo://` die Sky Go App. Auf iOS/iPadOS/Web ohne
  // Sky-Go-Desktop-App lassen wir den nutzlosen sky.de/suche-Button komplett weg.
  if (svc.id === 'sky' && direct) {
    if (!isMacDesktop()) return '<span class="detail-cta-slot"></span>';
    const skyLabel = 'Sky Go öffnen';
    return `<a class="btn-primary-cta" href="skygo://" data-sky-copy="${escAttr(item.title || '')}" aria-label="${escAttr(skyLabel)} (kopiert Titel und startet Sky Go App)">
        <span aria-hidden="true">▶</span> ${esc(skyLabel)} <span class="btn-cta-ext" aria-hidden="true">↗</span>
      </a>`;
  }
  const label = !direct ? `${svc.name}-Angebot auf TMDB` : prefilled ? `Bei ${svc.name} ansehen` : `Bei ${svc.name} suchen`;
  return `<a class="btn-primary-cta" href="${escAttr(link)}" target="_blank" rel="noopener" aria-label="${escAttr(label)} (öffnet neuen Tab)">
        <span aria-hidden="true">▶</span> ${esc(label)} <span class="btn-cta-ext" aria-hidden="true">↗</span>
      </a>`;
}

// Card badge label for a vorgemerkt item: future release date, else neutral.
function vorgemerktBadgeText(item) {
  const today = new Date().toISOString().slice(0, 10);
  if (item.releaseDate && item.releaseDate > today) {
    return `ab ${esc(formatShortDate(item.releaseDate))}`;
  }
  return 'Vorgemerkt';
}

// WL-28: beim App-Start alle ungesehenen Titel neu pruefen, deren letzte
// Pruefung aelter als 12 h ist — vorgemerkte zuerst, in Bloecken zu 40 an den
// Worker. Ersetzt den frueheren 24-h-Check nur fuer vorgemerkte Titel.
async function resolveVorgemerkt() {
  const reqKey = SYNC_KEY;
  const reqEpoch = syncSwitchEpoch;
  const now = Date.now();
  const due = items
    .filter(i => !i.watched && (!(i.providers && i.providers.checkedAt) || now - i.providers.checkedAt > AVAILABILITY_STALE_MS))
    .sort((a, b) => (a.serviceId == null ? 0 : 1) - (b.serviceId == null ? 0 : 1));
  if (due.length === 0) return;
  const results = await fetchAvailability(due.map(i => ({ type: i.type, id: i.tmdbId, title: i.title })));
  if (reqEpoch !== syncSwitchEpoch || reqKey !== SYNC_KEY) return;
  if (results.size === 0) return;
  let promoted = 0;
  let touched = false;
  for (const item of due) {
    const p = results.get(`${item.type}:${item.tmdbId}`);
    if (!p) continue;
    const r = applyProviders(item, p);
    touched = true;
    // WL-30: ein wiederhergestellter Pin ist keine neue Verfuegbarkeit — kein Toast
    if (r === 'promoted' && !pinnedService(item) && promoted++ === 0) {
      const svc = SERVICES.find(s => s.id === item.serviceId);
      showAutoAddToast(`„${item.title}" jetzt bei ${svc ? svc.name : 'einem Anbieter'}`, 'info');
    }
  }
  if (touched) { saveItems(); renderFilterBar(); renderWatchlist(); renderShortlist(); }
}

// Returns true if the title is on the watchlist afterwards. Decoupled from any
// DOM button so the single floating button can drive it (P1-2).
async function addFromMagazine(it, opts = {}) {
  if (items.some(x => x.tmdbId === it.tmdb_id && x.type === it.type)) return true;

  // WL-28: bester Anbieter per Pruefung (Profil + Rang); bereits bei ?share=
  // geladene Verfuegbarkeit wiederverwenden (kein Doppel-Abruf).
  const checked = (it._resolvedProviders && it._resolvedProviders.checkedAt)
    ? it._resolvedProviders
    : await fetchProviders(it.tmdb_id, it.type, it.title);
  const rankedApp = (Array.isArray(it.providers_app) ? it.providers_app : [])
    .filter(id => SERVICES.some(s => s.id === id))
    .sort((a, b) => { const _sa = SERVICES.find(s => s.id === a); const _sb = SERVICES.find(s => s.id === b); return ((_sb && _sb.free) ? 1 : 0) - ((_sa && _sa.free) ? 1 : 0); });
  const magProviders = checked || { flat: rankedApp, rent: [], buy: [], rentOnly: [], links: {}, direct: {} };
  if (magProviders.flat.length > 0) {
    const item = {
      id: Date.now().toString(36) + Math.random().toString(36).substring(2, 6),
      tmdbId: it.tmdb_id,
      title: it.title,
      year: it.year || '',
      type: it.type,
      poster: it.poster_path,
      backdrop: it.backdrop_path,
      overview: it.overview || '',
      rating: it.rating || null,
      genres: Array.isArray(it.genres) ? it.genres : undefined,
      runtime: it.runtime || undefined,
      serviceId: magProviders.flat[0],
      watched: false,
      addedAt: Date.now(),
      updatedAt: Date.now(),
      providers: magProviders,
    };
    items.unshift(item);
    saveItems();
    renderFilterBar();
    renderWatchlist();
    if (!opts.silent) showUndoBar(`✓ „${it.title}" hinzugefügt`, () => undoAddedItem(item.id));
    return true;
  }
  // No provider yet (upcoming title) — bookmark as "vorgemerkt" directly from
  // the magazine data (no TMDB roundtrip; title/poster/date are in the JSON).
  const added = addVorgemerkt({
    tmdbId: it.tmdb_id,
    title: it.title,
    year: it.year || '',
    type: it.type,
    poster: it.poster_path,
    backdrop: it.backdrop_path,
    overview: it.overview,
    rating: it.rating,
    releaseDate: it.upcoming_date || it.release_date || null,
    providers: magProviders,
  });
  if (added && !opts.silent) {
    const addedItem = items.find(x => x.tmdbId === it.tmdb_id && x.type === it.type);
    if (addedItem) showUndoBar(`✓ „${it.title}" vorgemerkt`, () => undoAddedItem(addedItem.id));
    else showAutoAddToast(`✓ „${it.title}" vorgemerkt`, 'success');
  }
  return true;
}

// WL-20: Empfehlungs-Karte → Titel auf die Watchlist. Rec-Daten tragen KEIN
// media_type (nur id/title/poster) → media_type per Titel-Suche (id-Match,
// sprachunabhängig) auflösen, dann direkt adden (Provider-Lookup + vorgemerkt-
// Fallback). Bewusst OHNE die Add-Modal-Maschinerie (closeAddModal würde sonst
// inert/Fokus des offenen Magazin-Readers stören).
const pendingRecAdds = new Set(); // WL-20 P2: Re-Entry-Guard gegen nebenläufigen Doppel-Klick
async function addRecommendationFromMagazine(rec) {
  if (!rec || !rec.id || pendingRecAdds.has(rec.id)) return;
  pendingRecAdds.add(rec.id);
  showAutoAddToast('Wird hinzugefügt…', 'loading');
  try {
    let results;
    try {
      results = await searchTmdb(rec.title);
    } catch {
      showAutoAddToast('Suche gerade nicht erreichbar', 'error');
      return;
    }
    const match = results.find(r => r.id === rec.id) || results.find(r => getTitle(r) === rec.title);
    if (!match) { showAutoAddToast(`„${rec.title}" konnte nicht aufgelöst werden`, 'error'); return; }
    const type = getTypeTag(match);
    // WL-20 P2: Dedup auf tmdbId+type (konsistent mit addItem/addFromMagazine/
    // addVorgemerkt; TMDB-ids sind pro media_type vergeben → erst nach Typ-
    // Auflösung autoritativ prüfbar, daher hier statt am Funktionsanfang).
    if (items.some(i => i.tmdbId === match.id && i.type === type)) {
      showAutoAddToast(`„${getTitle(match)}" ist schon auf deiner Watchlist`, 'info');
      return;
    }
    const providers = (await fetchProviders(match.id, type, getTitle(match))) || { ...EMPTY_PROVIDERS };
    const serviceId = providers.flat[0] || null;
    const rating = match.vote_average ? Math.round(match.vote_average * 10) / 10 : null;
    if (!serviceId) {
      const added = addVorgemerkt({
        tmdbId: match.id, title: getTitle(match), year: getYear(match), type,
        poster: match.poster_path, backdrop: match.backdrop_path, overview: match.overview,
        rating, releaseDate: match.release_date || match.first_air_date || null,
        providers,
      });
      showAutoAddToast(`„${getTitle(match)}" ${added ? 'vorgemerkt' : 'ist schon auf deiner Watchlist'}`, added ? 'success' : 'info');
      return;
    }
    items.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).substring(2, 6),
      tmdbId: match.id, title: getTitle(match), year: getYear(match), type,
      poster: match.poster_path, backdrop: match.backdrop_path, overview: match.overview || '',
      rating, serviceId, watched: false, addedAt: Date.now(), updatedAt: Date.now(), providers,
    });
    saveItems();
    renderFilterBar();
    renderWatchlist();
    showAutoAddToast(`✓ „${getTitle(match)}" hinzugefügt`, 'success');
  } catch (e) {
    console.error('Rec add error:', e);
    showAutoAddToast('Fehler beim Hinzufügen', 'error');
  } finally {
    pendingRecAdds.delete(rec.id);
    updateFab(magCurrentIdx); // WL-20 P3: FAB-Stand auffrischen, falls Rec == sichtbare Karte
  }
}

// Delegierte Handler fuer den Für-Dich Streaming-Hub (#discoverView) & das Magazin-Detail-Sheet (#magazineModalBody)
if ($discoverView) {
  $discoverView.addEventListener('click', (e) => {
    const dismissPromptBtn = e.target.closest('[data-mag-dismiss-prompt]');
    if (dismissPromptBtn) {
      try { localStorage.setItem(FREE_PROMPT_DISMISS_KEY, '1'); } catch { /* ignore */ }
      renderDiscoverView();
      return;
    }
    const collBtn = e.target.closest('[data-mag-coll]');
    if (collBtn) {
      const nextColl = collBtn.dataset.magColl || null;
      activeMagCollection = activeMagCollection === nextColl ? null : nextColl;
      renderDiscoverView();
      return;
    }
    const retryBtn = e.target.closest('[data-mag-retry]');
    if (retryBtn) {
      fetchMagazine().then(() => renderDiscoverView());
      return;
    }
    const refreshBtn = e.target.closest('[data-mag-refresh]');
    if (refreshBtn) {
      refreshMagazineNow();
      return;
    }
    const provChip = e.target.closest('[data-mag-prov]');
    if (provChip) {
      activeMagProvider = provChip.dataset.magProv || 'all';
      renderDiscoverView();
      return;
    }
    const actEl = e.target.closest('[data-mag-action]');
    if (!actEl) return;
    const action = actEl.dataset.magAction;
    const key = actEl.dataset.magKey;
    if (!key) return;
    if (action === 'trailer') { e.stopPropagation(); openTrailerModalForMagKey(key); }
    else if (action === 'add') { e.stopPropagation(); handleMagAddClick(key, actEl); }
    else if (action === 'shortlist') { e.stopPropagation(); handleMagShortlistClick(key, actEl); }
    else if (action === 'dismiss') { e.stopPropagation(); dismissMagazineItemByKey(key); }
    else if (action === 'detail') openMagazineItemDetail(key);
  });
}

if ($magazineModalBody) {
  const handleModalRec = (el) => {
    if (el) addRecommendationFromMagazine({ id: parseInt(el.dataset.recId, 10), title: el.dataset.recTitle });
  };
  $magazineModalBody.addEventListener('click', async (e) => {
    const recEl = e.target.closest('.mag-rec');
    if (recEl) { handleModalRec(recEl); return; }
    const actBtn = e.target.closest('[data-mag-modal-action]');
    if (!actBtn) return;
    const action = actBtn.dataset.magModalAction;
    const key = actBtn.dataset.magKey;
    if (!key) return;
    if (action === 'trailer') {
      openTrailerModalForMagKey(key);
    } else if (action === 'share') {
      const it = findMagazineItem(key);
      if (it) {
        const svc = primaryServiceForMag(it);
        shareWatchlistContent({
          title: it.title,
          year: it.year,
          type: it.type,
          tmdbId: it.tmdb_id,
          serviceLabel: svc ? svc.name : '',
          trailerKey: it.trailer_key || null,
        });
      }
    } else if (action === 'add') {
      await handleMagAddClick(key, actBtn);
      if ($magazineModal.classList.contains('open')) openMagazineItemDetail(key);
    } else if (action === 'shortlist') {
      await handleMagShortlistClick(key, actBtn);
      if ($magazineModal.classList.contains('open')) openMagazineItemDetail(key);
    } else if (action === 'dismiss') {
      dismissMagazineItemByKey(key);
    }
  });
  $magazineModalBody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest('.mag-rec');
    if (el) { e.preventDefault(); handleModalRec(el); }
  });
}

const $magClose = document.getElementById('magazineClose');
if ($magClose) $magClose.addEventListener('click', closeMagazineReader);

// ---- Scroll-to-Top Hilfe (v24) ----
let scrollTopRaf = 0;

function updateScrollTopBtn() {
  const docEl = document.documentElement;
  const y = (typeof window !== 'undefined' && typeof window.scrollY === 'number')
    ? window.scrollY
    : (docEl && typeof docEl.scrollTop === 'number' ? docEl.scrollTop : 0);
  if ($miniActiveBar) {
    const isPhoneWidth = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 640;
    $miniActiveBar.classList.toggle('is-scroll-hidden', isPhoneWidth && y > 240);
  }
  if (!$scrollTopBtn) return;
  const visible = y > 520;
  $scrollTopBtn.classList.toggle('hidden', !visible);
  if (visible && $scrollTopLabel) {
    const total = (activeMainView === 'list' && $watchlist && typeof $watchlist.querySelectorAll === 'function')
      ? $watchlist.querySelectorAll('.card').length
      : 0;
    if (total >= 12) {
      const scrollH = docEl && typeof docEl.scrollHeight === 'number' ? docEl.scrollHeight : 0;
      const winH = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 0;
      const maxScroll = Math.max(1, scrollH - winH);
      const current = Math.min(total, Math.max(1, Math.round((y / maxScroll) * total)));
      $scrollTopLabel.textContent = `${current}/${total}`;
    } else {
      $scrollTopLabel.textContent = 'Oben';
    }
  }
}

function setupScrollTopUi() {
  if ($scrollTopBtn) {
    $scrollTopBtn.addEventListener('click', () => {
      const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      }
    });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('scroll', () => {
      if (scrollTopRaf) return;
      if (typeof window.requestAnimationFrame === 'function') {
        scrollTopRaf = window.requestAnimationFrame(() => {
          scrollTopRaf = 0;
          updateScrollTopBtn();
        });
      } else {
        updateScrollTopBtn();
      }
    }, { passive: true });
    window.addEventListener('resize', updateScrollTopBtn, { passive: true });
  }
  updateScrollTopBtn();
}

// ---- Service Worker & Offline / Install UI ----
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let swReloading = false;
  if (typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swReloading) return;
      swReloading = true;
      window.location.reload();
    });
  }
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch((err) => {
      console.warn('Service Worker registration failed:', err);
    });
  });
}

let deferredInstallPrompt = null;

function setupOfflineAndInstallUi() {
  const $offlineBadge = document.getElementById('offlineBadge');
  const $btnInstall = document.getElementById('btnInstallPwa');

  const updateOnlineStatus = () => {
    const isOffline = !navigator.onLine;
    if ($offlineBadge) $offlineBadge.classList.toggle('hidden', !isOffline);
    document.body.classList.toggle('is-offline', isOffline);
    renderSyncBanner();
  };

  updateOnlineStatus();
  window.addEventListener('offline', () => {
    updateOnlineStatus();
    showAutoAddToast('Offline-Modus — lokale Watchlist aktiv', 'info');
  });
  window.addEventListener('online', async () => {
    updateOnlineStatus();
    if (SYNC_ENABLED) {
      retryIndex = 0;
      await pushToServer();
      maybeRefreshFamilyOverlap({ force: true });
      if (magazineLoadError || !magazine) fetchMagazine();
      if (liveTvLoadError || !liveTvData) fetchLiveTv();
    }
  });
  // WL-33: Ungesendetes nachsenden, sobald die App wieder sichtbar ist.
  // WL-40: zusaetzlich still holen (hoechstens alle 10 s, ausser bei
  // Ungesendetem oder Fehler).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !SYNC_ENABLED) return;
    const last = Number(lsGet('watchlist_last_sync')) || 0;
    if (hasUnsent() || syncProblem || Date.now() - last > 10000) {
      retryIndex = 0;
      pullFromServer();
    }
    maybeRefreshFamilyOverlap({ minIntervalMs: 60000 });
  });
  function bindCrossTabStorageSync() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('storage', (e) => {
      if (!e || !e.key) return;
      // Atomarer Umschlag: Schluessel-Zugehoerigkeit und Daten stammen immer
      // aus demselben storage-Eintrag — lose STORAGE_KEY/DELETED_KEY/
      // FAMILY_OVERLAP_KEY-Events werden bewusst ignoriert (kein Race-Merge!).
      if (e.key === TAB_SYNC_KEY) {
        if (!e.newValue) return;
        let env = null;
        try { env = JSON.parse(e.newValue); } catch (_) { return; }
        if (!env || typeof env !== 'object') return;
        const envKey = typeof env.key === 'string' ? env.key : '';
        if (envKey && envKey.length >= 32 && envKey !== SYNC_KEY) {
          syncFromOtherTabKey(envKey, env);
          return;
        }
        if (envKey !== (SYNC_KEY || '')) return;
        let changed = false;
        if (hasMerge() && Array.isArray(env.items) && Array.isArray(env.deleted)) {
          const currentAll = allLocalItems();
          const otherAll = env.items.concat(env.deleted);
          const merged = SyncMerge.mergeItems(currentAll, otherAll);
          if (!SyncMerge.sameState(currentAll, merged)) {
            applyMerged(merged, { persist: !SyncMerge.sameState(otherAll, merged) });
            changed = true;
          }
        }
        if (env.familyOverlap) {
          indexFamilyOverlap(env.familyOverlap);
          renderTonightFocus();
          if (activeMainView === 'list' && !changed) renderWatchlist();
        }
        if (changed) {
          renderFilterBar();
          renderShortlist();
          renderWatchlist();
          if (typeof updateViewCounts === 'function') updateViewCounts();
        }
        return;
      }
      if (e.key === 'watchlist_sync_key') {
        if (e.newValue && e.newValue !== SYNC_KEY && e.newValue.length >= 32) {
          syncFromOtherTabKey(e.newValue, null);
        }
      }
    });
  }
  bindCrossTabStorageSync();
  const $syncBannerBtn = document.getElementById('syncBannerBtn');
  if ($syncBannerBtn) $syncBannerBtn.addEventListener('click', async () => {
    if (syncProblem === 'auth') { openSyncModal(); return; }
    if (syncRetryBusy) return;
    retryIndex = 0;
    setSyncRetryBusy(true);
    try {
      if (syncRunning) {
        syncAgain = true;
        await waitForActiveSync();
      } else {
        await pullFromServer();
      }
    } finally {
      setSyncRetryBusy(false);
    }
  });

  if (!$btnInstall) return;

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  if (isStandalone) return;

  const isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');
  if (isIOS) {
    $btnInstall.classList.remove('hidden');
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $btnInstall.classList.remove('hidden');
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    $btnInstall.classList.add('hidden');
  });

  $btnInstall.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        deferredInstallPrompt = null;
        $btnInstall.classList.add('hidden');
      }
    } else if (isIOS) {
      showAutoAddToast('iOS: Tippe in Safari auf „Teilen" → „Zum Home-Bildschirm"', 'info');
    }
  });
}

// ---- Boot ----
init();
