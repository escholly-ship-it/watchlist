# CI-Guardrails, Asset-Budget & Doku-Parität

Dieses Dokument hält die dauerhaften Prüfregeln, die Abdeckung historischer Fehler-Commits, das Asset-/Ladezeit-Budget und die automatisierte Doku-Parität für `escholly-ship-it/watchlist` fest.

**Zentraler Prüflauf:** `bash scripts/pruefen.sh` (Syntax-Checks, `manifest.json`, alle Node-Tests in `worker/test/*.test.mjs` und `test/*.test.mjs` inkl. `test/guardrails-perf-docs.test.mjs`). `scripts/pruefen.sh` wird zentral aus `cowork` erzeugt und hier nicht von Hand geändert.

---

## 1. Auswertung historischer Bug-/Fix-/Härtungs-Commits (Pillar 4)

Geprüft wurden alle **121** Nicht-Merge-Commits im Repo (`git log --no-merges`). **42** davon sind echte Bug-, Fix-, Sicherheits- oder Härtungs-Commits (inkl. `1fac218`, das Inline-Zugangsdaten aus einem alten GitHub-Action-Skript entfernte).

| Cluster | Commits | Abgedeckt | Dauerhafte Guardrails |
|---|---:|---|---|
| **C1: A11y, Focus, Contrast & Touch Targets** (`341a369`, `91ee556`, `8f7aeda`, `d5865c7`, `fac4169`, `fdf6d52`, `eebafe8`) | 7 | Ja | `test/session-i-frontend.test.mjs`, `test/browser-smoke.test.mjs`, `test/modern-web-guidance.test.mjs`, `test/native-app-readiness.test.mjs`, `test/guardrails-perf-docs.test.mjs` (`:focus-visible`, `prefers-reduced-motion`, kein `user-scalable=no`) |
| **C2: Legacy WebView, iOS PWA & Responsive Layout** (`4370b77`, `5db933c`, `3dd1e01`, `3f168e7`, `7e86fd4`, `ac87328`, `35d8a40`, `0a13a51`, `ef9af23`) | 9 | Ja | `test/session-i-frontend.test.mjs` (ES2018, `dvh`+`vh`, `:has()`/`@container`-Fallbacks), `test/r2b-obsidian-editorial.test.mjs`, `test/native-app-readiness.test.mjs`, `test/guardrails-perf-docs.test.mjs` (`color-mix()` in `@supports`, relative `manifest.json`-Pfade, `U+FE0E` an `.logo-play`) |
| **C3: Sync Integrity, Race Conditions, Offline & Worker Auth/Validation** (`59889c4`, `dd16259`, `4694169`, `08207f5`, `a09cec7`, `4572564`, `174dc13`, `215f901`, `122fd2d`, `b721432`) | 10 | Ja | `test/sync-merge.test.mjs`, `test/design-runde-wl.test.mjs`, `test/session-i-frontend.test.mjs`, `worker/test/auth.test.mjs`, `worker/test/sync.test.mjs`, `worker/test/session-i-worker.test.mjs` |
| **C4: Service Worker Cache Freshness** (`bf3da27`, `16b006c`) | 2 | Ja | `test/r2b-obsidian-editorial.test.mjs`, `test/mobbin-m20-search-mark.test.mjs`, `test/guardrails-perf-docs.test.mjs` (`CACHE_VERSION`/`?v=`-Parität, `/sync`-Bypass) |
| **C5: Security, XSS, Escaping & Secrets Hygiene** (`ebcf036`, `93e06b9`, `4e22ca5`, `1fac218`) | 4 | Ja | `test/browser-smoke.test.mjs` (CSP-Meta & XSS), `test/mobbin-m20-search-mark.test.mjs` (`<mark>` ohne `innerHTML`), `test/session-i-frontend.test.mjs` (`javascript:`-Block), `test/guardrails-perf-docs.test.mjs` (Secret-/Webhook-Scan, kein Mac-Hostpfad, keine Alt-SDKs, `esc()`/`escAttr()`, exakte Worker-Routen-Allowlist) |
| **C6: Provider Availability & Deep-Links** (`cd137e3`, `3f515bb`, `b4bc3ed`, `ec92aab`, `3e1e981`) | 5 | Ja | `worker/test/availability.test.mjs`, `test/sky-deeplink.test.mjs`, `test/live-tv-ui.test.mjs` |
| **C7: Magazine Scoring & Filter Reset** (`161809a`, `7f125e2`) | 2 | Ja | `worker/test/magazine.test.mjs`, `test/magazine-ui.test.mjs`, `test/session-i-frontend.test.mjs` |
| **C8: Gelöschtes Alt-Skript & rein kosmetischer Logo-Abstand** (`8f60723`, `aaae56b`, `b3b921a`) | 3 | Nein | Bewusst nicht über-reguliert (`8f60723` betraf das in `1fac218` gelöschte `.github/scripts/recommendations.mjs`; `aaae56b`/`b3b921a` waren reine Punkt-Abstandskorrekturen im Wortmarken-CSS) |

**Gesamtabdeckung:** **39 / 42 = 92,9 %** (Schwelle `>= 90 %` erreicht).

---

## 2. Neue Checks in `test/guardrails-perf-docs.test.mjs`

1. **Repo-Hygiene & Sicherheit:**
   - Genau **1** Lockfile (`bun.lock`; keine zusätzlichen `package-lock.json`, `pnpm-lock.yaml` oder `yarn.lock`).
   - Keine lokalen Mac-Hostpfade (Benutzerordner) in getrackten Dateien.
   - Keine verbotenen/veralteten SDK- oder API-Key-Referenzen (Liste im Test selbst).
   - Keine Klartext-Secrets oder Slack-Webhooks in getrackten Dateien.
   - Exakte Allowlist der `worker/src/index.js`-Endpunkte (keine Debug-/Test-Routen).
   - `worker/wrangler.toml`: `persist = false` unter `[observability.logs]` und maximal `5` Crons (Cloudflare Free Tier).
   - `server.js`: setzt `X-Content-Type-Options: nosniff` und `Cache-Control: public, max-age=31536000, immutable` ausschließlich bei versionierten `?v=`-Anfragen.
2. **SW-, PWA- & Legacy-WebView-Invarianten:**
   - `sw.js` `CACHE_VERSION` passt exakt zu `?v=` in `index.html` und `APP_SHELL_ASSETS`; `/sync` umgeht den Cache.
   - `manifest.json` nutzt relative `./`-Pfade für `id`, `start_url` und `scope`.
   - `index.html` setzt CSP-Meta, `defer` auf `sync-merge.js`/`app.js`, keinen Zoom-Lock (`user-scalable=no` / `maximum-scale=1`) und `U+FE0E` am `.logo-play`-Zeichen.
   - Jede `color-mix(`-Regel in `style.css` steht in einem `@supports (color: color-mix(...))`-Block; `:focus-visible` und `prefers-reduced-motion` sind vorhanden.
   - `app.js` definiert `esc()` und `escAttr()`.
3. **Asset- & Bundle-Budget (+20–25 % Puffer über Ist-Stand).**
4. **Doku-Drift-Prüfung:**
   - `DESIGN.md`, `.stitch/DESIGN.md`, `llms.txt` und `docs/CI-GUARDRAILS.md` stimmen mit `sw.js`-Version, Breakpoints, CSS-Fallback-Zahlen und Worker-Routen überein.

---

## 3. Performance & Asset-Budget (Pillar 2)

- **Live-TTFB (`https://escholly-ship-it.github.io/watchlist/`):** `0,236 s` für `/` (`7.967 B` komprimiert, `max-age=600` auf GitHub Pages), `0,310 s` für `style.css`, `0,301 s` für `app.js`, `0,415 s` für `sync-merge.js`.
- **Lokale Ladezeit (Headless Chrome, kalter Cache):** `TTFB 12,7 ms`, `DCL 135,6 ms`, `Load 137,1 ms`, `FCP 144,0 ms` (deutlich unter `1,0 s`).
- **Verlustfreie PNG-Optimierung (pixelidentisch, RGBA-Diff = 0):**
  - `icon-192.png`: `16.412 B` → `10.584 B` (`-35,5 %`)
  - `icon-512.png`: `141.634 B` → `49.394 B` (`-65,1 %`)
  - `og-image.png`: `155.036 B` → `95.217 B` (`-38,6 %`)
  - Gesamt-Einsparung: **`157.887 B`** (`-50,4 %` über die drei optimierten PNGs).

| Asset | Ist (Roh) | Budget (Roh) | Ist (gzip) | Budget (gzip) |
|---|---:|---:|---:|---:|
| `index.html` | 35.490 B | 43.000 B | 8.002 B | 9.800 B |
| `style.css` | 140.145 B | 170.000 B | 24.897 B | 30.500 B |
| `app.js` | 268.949 B | 330.000 B | 72.533 B | 90.000 B |
| `sync-merge.js` | 5.879 B | 7.300 B | 2.240 B | 2.800 B |
| `sw.js` | 8.994 B | 11.200 B | 3.602 B | 4.500 B |
| `worker/src/index.js` | 115.819 B | 142.000 B | 32.184 B | 40.000 B |
| `fonts/` (vier WOFF2, eigener Server; der Start lädt nur die beiden `latin`-Dateien, 70.580 B) | 174.304 B | — | — | — |
| `icon-192.png` | 10.584 B | 13.000 B | — | — |
| `icon-512.png` | 49.394 B | 61.000 B | — | — |
| `og-image.png` | 95.217 B | 118.000 B | — | — |
| `favicon-16.png` | 530 B | 700 B | — | — |
| `favicon-32.png` | 1.108 B | 1.400 B | — | — |
| `icon.svg` | 1.082 B | 1.400 B | — | — |
| **Kritischer Pfad gesamt** (`index.html` + `style.css` + `app.js` + `sync-merge.js`) | **450.463 B** | **550.000 B** | **107.676 B** | **133.000 B** |

*(Hinweis: GitHub Pages erlaubt keine benutzerdefinierten Antwort-Header; `X-Content-Type-Options: nosniff` und `immutable`-Caching für `?v=`-Assets sind im lokalen `server.js` sowie `nosniff` im Cloudflare Worker gesetzt.)*
