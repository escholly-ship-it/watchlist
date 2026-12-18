# Design System: Watchlist („Obsidian Cinema & Daylight Utility“)
**Quelle Business DNA:** `DESIGN.md`, `style.css` & `index.html`
**Ziel-Plattformen:** Mobile First (`390×844 px`), Web Desktop (`>= 960 px` / `1440 px`), PWA (`sw.js` `v22`) + TV-Companion (`Philips 55OLED706`)

## 1. Atmosphäre & Charakter
Zwei-Welten-Ergonomie auf gemeinsamer Token-Grammatik:
- **Standard-Modus „True-OLED Obsidian“ (`#000000`):** Echtes Tiefschwarz als ruhige Leinwand auf iPhone OLED und Philips 55OLED706 Ambilight-TV. Film- und Serienposter tragen die Farbe; weiße Primär-Pillen (`#FFFFFF` / `#090A0D`) und warmes Bernstein (`#F59E0B` exklusiv für `+`, Live-Status & Fokus) setzen sofortige Blickanker.
- **Tageslicht-Modus (`html[data-theme="light"]`, 1-Tap-Umschalter):** Warmes Papier (`#F6F5F1`) mit reinen weißen Flächen (`#FFFFFF`) und Kobaltblau (`#1D4ED8`) für schnelles Merken unterwegs bei Tageslicht.

## 2. Semantische Farbpalette
- **Obsidian Dark:** `--bg: #000000`, `--surface-1: #0D0E12`, `--surface-2: #181A22`, `--surface-3: #222633`, `--surface-4: #2B3040`, `--text: #F4F6FA`, `--text-muted: #A6AEC0`, `--text-dim: #98A0B3`, `--primary: #FFFFFF`, `--primary-dark: #090A0D`, `--cta-warm: #F59E0B`, `--cta-warm-ink: #140B02`, `--green: #46D369`.
- **Daylight Utility:** `--bg: #F6F5F1`, `--surface-1: #FFFFFF`, `--surface-2: #EAE8E1`, `--surface-3: #DCD9D0`, `--text: #12151C`, `--text-muted: #4B5465`, `--text-dim: #555E6F`, `--primary: #1D4ED8`, `--primary-dark: #FFFFFF`, `--cta-warm: #D97706`, `--cta-warm-ink: #FFFFFF`.

## 3. Typografie-Hierarchie
- **Display & Titel:** `Space Grotesk` (`600/700`), klare Wortmarke, Bereichsköpfe und Hero-Titel.
- **UI & Listen:** `Inter` (`400–700`, `tabular-nums` für Zeiten, Bewertungen und Zähler); Web-UI-Minimum `13 px`, TV-Minimum `14 sp`.

## 4. Geometrie, Abstände & Interaktion (`R2b · Obsidian Editorial`)
- **No-Line-Rule & Zero Blur-Stack:** `0` Kastenrahmen, `0` gestapelte `backdrop-filter`-Layer. Trennung über Flächenstufen, Abstand (`16 px` Rand-Schutzzone) und dezente Tageslicht-Elevation.
- **First-Viewport-Garantie (`390×844`):** 1-Zeilen-Abend-Tipp (`52 px`), einzeilige Anlass-/Dichte-Leiste (**Poster | Liste**) und direktes Poster-Raster ab `y <= 215 px`; **Shortlist** und **Diese Woche** liegen unterhalb des Rasters.
- **Mobile Daumen-Dock + Native-App-Readiness:** Touch-Ziele `>= 48×48 px`, `touch-action: manipulation`, Safe-Area `--safe-*`, Daumen-Bottom-Dock (`Liste · Für dich · + · Live · 20:15`), `1-Tap` Schnell-Merken (`< 5 s`), Inline-Dienst-Pinning ohne Modal-Hopping, 2-Pane-Facetten-Filter-`<dialog>` mit Zählern und `5-Spalten` Live-/20:15-Raster ab `1120 px`.
- **TV-Kompatibilität:** API-kompatibel zu `WatchlistStage.java` / `WatchlistClient.java` (Philips `55OLED706/12`).
