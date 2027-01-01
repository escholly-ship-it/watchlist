# Design System: Watchlist („Obsidian Cinema & Daylight Utility“)

**Quelle Business DNA:** `DESIGN.md`, `style.css`, `index.html`, `app.js` & `sw.js`
**Ziel-Plattformen:** Mobile First (`320–480 px` Phone), Tablet (`640–959 px`), Web Desktop (`>= 960 px` / `1280+ px`), PWA (`sw.js` `v35`, `manifest.json` `#000000`) & TV-Companion (`Philips 55OLED706`, Chromium `< 110`)

## 1. Atmosphäre & Charakter
Zwei-Welten-Ergonomie auf gemeinsamer Token-Grammatik:
- **Standard-Modus „True-OLED Obsidian“ (`#000000`):** Echtes Tiefschwarz als ruhige Leinwand auf iPhone OLED und Philips `55OLED706` Ambilight-TV. Film- und Serienposter tragen die Farbe; weiße Primär-Pillen (`#FFFFFF` / `#090A0D`) und warmes Bernstein (`#F59E0B` exklusiv für `+`, Live-Status & Fokus) setzen sofortige Blickanker.
- **Tageslicht-Modus (`html[data-theme="light"]`, 1-Tap-Umschalter):** Warmes Papier (`#F6F5F1`) mit reinen weißen Flächen (`#FFFFFF`) und Kobaltblau (`#1D4ED8`) für schnelles Merken unterwegs bei Tageslicht.
- **Keine Blur-Stapel, No-Line-Rule:** Trennung über Flächenstufen (`--surface-1` bis `--surface-6`), Abstand und ruhigen Typografie-Kontrast statt gestapelter `backdrop-filter`-Layer.
- **Kontrast-Garantie in beiden Modi:** Dunkle Hero-Scrims (`rgba(9, 10, 13, ...)` statt Nachtblau) halten in Obsidian und Daylight stets helle, kontraststarke Schrift (`#F4F6FA`, `#E2E8F0`, `#FBBF24`, `#93C5FD`). Hover-Flächen (`.live-view-refresh`, `.btn-mag-refresh`) nutzen Themen-Tokens statt hartkodiertem `#fff`.

## 2. Farb- & Token-Palette
| Token | Obsidian Dark (`:root`) | Daylight Utility (`[data-theme="light"]`) | Einsatz |
|---|---|---|---|
| `--bg` | `#000000` | `#F6F5F1` | Seitenhintergrund, Header |
| `--surface-1` | `#0D0E12` | `#FFFFFF` | Karten, Abend-Tipp, Inspektor |
| `--surface-2` | `#181A22` | `#EAE8E1` | Sekundärflächen, Bestätigungsboxen |
| `--surface-3` | `#222633` | `#DCD9D0` | Chips, Modals, Buttons |
| `--surface-4` | `#2B3040` | — | Hover-/Aktiv-Stufe |
| `--text` | `#F4F6FA` | `#12151C` | Primärtext (`>= 4,5:1`) |
| `--text-muted` | `#A6AEC0` | `#4B5465` | Sekundärtext, Labels |
| `--text-dim` | `#98A0B3` | `#555E6F` | Meta-Hinweise |
| `--primary` | `#FFFFFF` | `#1D4ED8` | Primär-Pille & aktiver Zustand |
| `--primary-dark` | `#090A0D` | `#FFFFFF` | Text auf Primär-Pille |
| `--cta-warm` | `#F59E0B` | `#D97706` | Exklusiv `+`, Fokus, Primär-Aktion |
| `--cta-warm-ink` | `#140B02` | `#FFFFFF` | Text auf Bernstein |
| `--green` | `#46D369` | `#46D369` | Verfügbar, Erfolg |
| `--danger` | `#FF6B6B` | `#DC2626` | Fehler, destruktive Bestätigung |

## 3. Typografie-Hierarchie
- **Display & Wortmarke:** `Space Grotesk` (`600/700`, `-0.03em` Tracking) für `watch.list`, Spotlight-Titel, Bereichsköpfe und Dialogtitel (alle 5 alten `Outfit`-Verweise wurden entfernt).
- **UI, Metadaten & Zähler:** `Inter` (`400–700`, `tabular-nums` für Zeiten, Bewertungen und Zähler).
- **Eingabeschutz:** `--fs-sm: 0.875rem` (`14 px`) für Fließtext-Sekundärinfos; `.sync-key-input` erzwingt `font-size: max(16px, 1em)` gegen iOS-Auto-Zoom.
- **Deutsche Einzahl/Mehrzahl & einheitliche Sprache:** `1 Film` / `2 Filme`, `1 Serie` / `2 Serien`; durchgängig **„Listen-Link“** (was man teilt) und **„Schlüssel“** (was darin steckt); `(⌘V)` erscheint nur auf echtem macOS-Desktop (`isMacDesktop()`).

## 4. Layout, Abstände & Komponenten-Regeln
- **Safe-Area-Vertrag:** Exakt 4 zentrale Tokens in `:root` (`--safe-top`, `--safe-bottom`, `--safe-left`, `--safe-right`) mit `--wl-native-safe-*` und `env(safe-area-inset-*, 0px)`.
- **Responsive 3-Stufen-System:**
  - `< 640 px` (Phone): 3-Spalten-Poster, einklappbare Such-Lupe (`< 480 px`), `320 px`-sicherer Header (`padding-inline: 12 px`, `gap: 2 px` unter `360 px`), Daumen-Bottom-Dock (`Liste · Für dich · + · Live · 20:15`).
  - `640–959 px` (Tablet): einzeilige Top-Tab-Leiste + `+`, natives `<dialog>`-Bottom-Sheet für Details und 2-Pane-Filter.
  - `>= 960 px` (Desktop): nicht-blockierender Detail-Inspektor rechts neben der Liste mit Live-Resize-Synchronisation.
- **Leerzustände & Null-Sackgassen:**
  - Aktive Suche ohne Treffer: `„<Suchwort>“ steht nicht auf eurer Liste.` + `„<Suchwort>“ suchen und hinzufügen` (`openAddModal(term)`).
  - Filter ohne Treffer: `Kein Titel passt zu diesen Filtern.` + `Filter zurücksetzen`.
- **Hinzufügen-Dialog (Schritt 2):** `‹ Anderer Titel`-Link über dem gewählten Titel; Fokus springt auf den ersten Dienst beim Öffnen und zurück ins Suchfeld beim Zurückgehen.

## 5. Bewegung, Touch-Ziele & Interaktion
- **Touch-Ziele:** Alle interaktiven Ziele (inkl. `.btn-hub-add`, `.btn-hub-dismiss`, `.copy-confirm-pill-close`, `.service-back-btn`, `.btn-empty-action`, `.undo-bar-btn`, `.undo-bar-close`) mindestens `48×48 px` mit `touch-action: manipulation`.
- **Fokus-Sicherheit:** Sichtbare `:focus-visible`-Ringe (Amber/Blau), `Enter`/`Space`-Bedienung für TV-Fernbedienung; `.shortlist-remove` wird bei `:focus-within`/`:focus-visible` sichtbar. Auf `.card` schützt `@supports selector(:has(*))` den Focus-Ring in Chromium `< 105`. Hover-Schnellaktionen lassen sich per `Escape` schließen (WCAG 1.4.13).
- **Barrierefreiheit (WCAG 2.2):** Alle Filter-/Dienst-/Pin-/Shortlist-Schalter (inkl. Modal-`.btn-shortlist`) führen `aria-pressed` (plus versteckten Text-Hinweis `(verfügbar)` bei Flatrate-Diensten). Alle sichtbaren Button-Texte erscheinen exakt in `aria-label` (SC 2.5.3 Label in Name, inkl. Mini-Bar-Eyebrow/Meta, Week-Strip-Statuspill, Live-TV-Links und Abend-Tipp). Verschachtelte Overlays führen ihren Fokus-Ursprung in einer eigenen Map (`_overlayFocusMap`). Hover- und Fokus-Schnellaktionen (`.card:hover`, `.card:focus-within`) lassen sich per `Escape` schließen (SC 1.4.13).
- **Sicherheits-Rückfrage bei Listenwechsel (`#syncGenConfirmBox` & `#sharedLinkBanner`):** Bevor eine neue leere Liste angelegt wird, zeigt `#syncModal` eine Inline-Bestätigung mit `Link der jetzigen Liste kopieren`, `Abbrechen` (sicherer Standard-Fokus) und `Wechseln`. Ein geöffneter fremder Listen-Link (`?key=`/`#sync=`) oder `?add=` überschreibt bzw. mischt niemals still die gespeicherte Liste, sondern fragt in-app per `#sharedLinkBanner` nach (Standard-Fokus auf `Meine Liste behalten` / `Abbrechen`). Nach einem Wechsel erscheint die Undo-Leiste mit `Zurück zur alten Liste`.
- **Bewegung:** Kurze Übergänge (`0.15–0.25 s` auf `opacity`/`transform`), Stagger über `sibling-index()` ausschließlich mit `@supports`-Fallback auf `:nth-child(2..9)`, voller `prefers-reduced-motion`-Respekt.

## 6. Legacy-WebView-, PWA- & Sicherheits-Vertrag
- **Philips `55OLED706` (`< Chromium 110`):**
  - Keine modernen CSS-Range-Media-Queries (`width>=`), kein ungeschütztes `color-mix()` (alle 4 Aufrufe liegen in `@supports`), kein `popover`/`commandfor`/`showPicker()`.
  - Alle `14` `dvh`-Regeln besitzen einen `vh`-Fallback direkt davor; `@container`-Layouts besitzen `@supports not (container-type: inline-size)`-`@media`-Fallbacks für Raster (3→7 Spalten).
  - Unkompiliertes `app.js` enthält `0` ES2020-Operatoren (`?.` / `??`) und `0` ES2022/2023-Methoden sowie einen geschützten `Element.prototype.replaceChildren`-Polyfill für Chromium `< 86`.
  - Native `<dialog>`-Overlays (`#filterModal`, `#detailModal`) besitzen Pointer-Fallback für Light-Dismiss.
  - Die fünf `div`-Overlays (`#addModal`, `#pinModal`, `#syncModal`, `#trailerModal`, `#magazineModal`) bleiben bewusst unverändert bis zur Geräteprüfung am Fernseher (`WL-8`).
- **Service Worker (`sw.js` `v35`):**
  - Network-First für `.css`/`.js` (`?v=35`).
  - Stale-While-Revalidate für Icons, Manifest und HTML-Shell.
  - `/sync` wird niemals aus dem Cache bedient (`updateViaCache: 'none'`, `RUNTIME_CACHE` LRU-Cap `180`).
- **Datenschutz, Worker-Budget & GEO (`llms.txt`):**
  - Öffentliches Repository: keinerlei echte Sync-Schlüssel, Tokens, Passwörter oder Personendaten in Code, Tests, Screenshots oder Commits. `llms.txt` liegt an der Repo-Wurzel (GitHub Pages Root) und beschreibt Architektur sowie Grenzen ohne interne Schlüssel.
  - Worker `watchlist-sync` arbeitet mit request-lokalem Subrequest-Budget (`<= 48` gesamt, `TMDB_CALL_CEILING = 34`, `logs.persist = false`), setzt `X-Content-Type-Options: nosniff` auf JSON-Antworten und schützt `PUT /sync` gegen transiente KV-Fehler (`503` statt Überschreiben).
  - Geteilte Empfehlungslinks (`?share=<movie|tv>:<tmdbId>`) enthalten niemals `?key=`.
- **Verbindliche Prüfschranken vor Release:**
  - `bash scripts/pruefen.sh` (`node --check` + `manifest.json` + alle Node-Tests) muss grün sein.
  - Headless-Browser-Check in Chrome (`320`, `390`, `768`, `1024`, `1280` + `390@200%` Zoom) und Safari/WebKit (`lockf`-serialisiert) mit `0` Überlauf, `0` JS-Fehlern und `>= 48×48 px` Touch-Zielen.
