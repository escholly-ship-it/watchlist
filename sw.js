/* ============================================
   WATCHLIST — Service Worker (Offline App Shell + Runtime Cache)
   ============================================ */

// v3 (WL-33): /sync nicht mehr aus dem Cache; alter Laufzeit-Cache faellt weg
// v4 (WL-43): App-Shell neu cachen (Sky-Go-Fix fuer iOS-PWA & macOS)
// v5 (Magazin v3): Fuer-Dich Streaming-Hub, Inline-Trailer & Familien-Profile
// v6 (V3 Live-TV Command-Rail): Live-TV Spotlight-Band & Sheet
// v7 (V1 Live-TV & 20:15 Tabs): 4-Tab-Navigation, strikte Empfangsweg-Filterung
// v8 (Paket B + Sky Go Anchor): 10 Echt-Live-Sender, nativer skygo://-Link in Live/20:15 & Magazin
// v9 (Direkt-Streams + ARD/ZDF vorne): RTL+/Joyn/ARD CRID Live-Links, feste Sender-Sortierung
// v10 (Live-TV ohne Sky): 5 Direkt-Stream-Sender (ARD, ZDF, RTL+, Joyn) — Sky Go bleibt in Merkliste & Für dich
// v11 (Sky iOS ohne Web-Suchlink): Sky-CTA nur auf macOS (skygo://), auf iOS/Web kein sky.de/suche-Button
// v12 (Mobbin DICE & Anlassleiste): 5-Anlass-Leiste, DICE-Sammlungen & Mediathek-Kontrastimpuls
// v13 (Mobbin Web Drop #421): Widescreen-Spotlight >=960px, 48px Quick-Actions, 390px Chrome-Reduktion & viewport-fit=cover
// v14 (Native-App-Readiness & Mobile-Sheet-Polish): Safe-Area-Tokens inkl. --wl-native-safe-*, Sheet-Safe-Bottom, 48px-Touch-Ziele, scroll-padding-inline & touch-action
// v15 (Modern-Web-Guidance Teil A): IME-Schutz bei Sync-Key-Enter, parserfreies replaceChildren() & sibling-index()-Stagger mit @supports-Fallback
// v16 (Mobbin Mobile Drop #422): Retro/Tiimo Wochen-Streifen, Avec Undo-Quittung & Turo Mobile-Jump-Pill
// v17 (MagentaTV/RTL+ Kuendigung): RTL HD via Sky Stream/Sky Go, Joyn fuer Sat.1/ProSieben
// v18 (Mobbin Web Drop #423): W14 Desktop-Detail-Inspektor + Header-Suche ('/') + W16 Heute-Abend-Fokus-Karte
// v20 (S1-S3): Ruhige Tabs/Filter per Surface-Elevation, Blau exklusiv auf + und Empty-CTA
// v21 (S4/S6/E1 Welle 2): 180°-Temperatur-Kontrast (Warm-Bernstein exklusiv auf + & Sync-CTA), gedämpfte Fokus-Badges
// v22 (R2b Obsidian Editorial): Stale-While-Revalidate fuer App-Shell-Assets + LRU-Cap fuer RUNTIME_CACHE
// v23 (R2c Responsive + Weiterleiten): Container Queries, Inspector-Resize-Sync & iMessage-Share
// v24 (Cache-Freshness + Mobile 3-Spalten + Scroll-Hilfe): Network-First fuer CSS/JS, ?v=24 App-Shell & controllerchange-Reload
// v25 (Responsive-Konsolidierung 640/960): Einklappbare Mobile-Suche (<480px), zentriertes Dock, Auto-Hide Mini-Bar
// v26 (iOS-PWA Forensik-Fix): <dialog>-Transform-Reset, Action-Row Spezifitaet, Safe-Top-Schutz & Scroll-Reset
// v27 (Filter-Layout & Dock-Clearance): Bottom-Padding auf .list-workspace, sekundaere Schienen bei Filter aus
// v28 (Design-Runde WL-1..WL-7): Listen-Wechsel-Schutz mit Undo, einheitliches Deutsch, Suche-vs-Filter-Leerzustand, Zurueck-Link & Fokus, Einzahl, Sky-Hinweis ohne Mac-Kuerzel, 16px/48px & 320px Header
// v29 (Session I Stitch Audit): Worker request-lokales Budget, Shared-Link-Isolation, ES2018/Legacy-WebView-Schutz, Daylight-Kontrast, Focus/Label-in-Name/ARIA, llms.txt
// v30 (Mobbin M20): XSS-sichere DOM-<mark>-Suchtreffer-Hervorhebung in Kartentiteln (Dark & Daylight >= 4,5:1, ES2018)
// v31 (Stitch Loop WCAG/Legacy): SC 2.5.3 Label-in-Name (Mini-Bar & Week-Strip), SC 1.4.13 Escape bei :focus-within, SC 4.1.2 aria-pressed auf Modal-.btn-shortlist, Obsidian-Fallbacks & Daylight-Kontrast
// v32 (Ladezeit): Schriften vom eigenen Server, Leer-Hinweis steht im HTML statt erst nach app.js
// v33 (Couch-Abend P1-P3): Ruhige Kopfzeile mit Mehr-Menü, 3 Haupt-Tabs (Live & 20:15 gebündelt), Gemeinsam-Schnittmenge & 3-Vorschläge-Abendwahl
const CACHE_VERSION = 'v33';
const SHELL_CACHE = `watchlist-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `watchlist-runtime-${CACHE_VERSION}`;
const MAX_RUNTIME_ENTRIES = 180;

async function trimCache(cache, maxEntries = MAX_RUNTIME_ENTRIES) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.length - maxEntries;
  await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './style.css?v=33',
  './sync-merge.js?v=33',
  './app.js?v=33',
  './manifest.json',
  './favicon-16.png',
  './favicon-32.png',
  './icon-192.png',
  './icon-512.png',
  './icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL_ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 1. Navigation requests (e.g. / or /?key=...) -> Network-first, fallback to cached index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('./index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match('./index.html', { ignoreSearch: true })) ||
            (await cache.match('./', { ignoreSearch: true }))
          );
        })
    );
    return;
  }

  // 2a. Same-origin Code-Assets (CSS, JS) -> Network-First mit Cache-Fallback
  //     Verhindert veraltete Styles/Logik nach Releases in Safari/PWA.
  if (url.origin === self.location.origin && /\.(?:css|js)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (await cache.match(request, { ignoreSearch: true })) || new Response('', { status: 504 });
        })
    );
    return;
  }

  // 2b. Uebrige same-origin static assets (Icons, Manifest, HTML-Shell) -> Stale-While-Revalidate
  //     Sofort-Start aus dem Cache, waehrend frische Assets im Hintergrund aktualisiert werden.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(request, { ignoreSearch: true });
        const networkPromise = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return (await networkPromise) || new Response('', { status: 504 });
      })
    );
    return;
  }

  // 3. TMDB Poster/Logo images -> Cache-First (mit bounded LRU-Cap)
  if (url.hostname === 'image.tmdb.org') {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && (response.ok || response.type === 'opaque')) {
            cache
              .put(request, response.clone())
              .then(() => trimCache(cache, MAX_RUNTIME_ENTRIES))
              .catch(() => {});
          }
          return response;
        } catch (_) {
          return new Response('', { status: 504 });
        }
      })
    );
    return;
  }

  // 4. Worker GET requests (/magazine) -> Network-First with runtime cache fallback for offline reading.
  //    WL-33 / v33: /sync und /family-overlap nie aus dem Cache — ein alter
  //    Server-Stand oder fremde Familien-Daten duerfen nach Schluesselwechsel
  //    oder offline nie ausgeliefert werden. Antworten mit private/no-store
  //    werden ebenfalls nicht in RUNTIME_CACHE geschrieben.
  if (url.hostname.endsWith('.workers.dev') && (url.pathname === '/sync' || url.pathname === '/family-overlap')) return;
  if (url.hostname.endsWith('.workers.dev')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const cc = (response && response.headers && response.headers.get('Cache-Control')) || '';
          const skipCache = /\b(no-store|private)\b/i.test(cc);
          if (response && response.ok && !skipCache) {
            const copy = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.open(RUNTIME_CACHE).then((c) => c.match(request));
          return (
            cached ||
            new Response(JSON.stringify({ error: 'Offline' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        })
    );
  }
});
