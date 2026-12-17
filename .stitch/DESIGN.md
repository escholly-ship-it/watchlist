# Design System: Watchlist („Nachtblau Cinematic“)
**Quelle Business DNA:** `DESIGN.md`, `style.css` & `index.html`
**Ziel-Plattformen:** Mobile First (`390×844 px`), Web Desktop (`>= 960 px` / `1440 px`), PWA (`sw.js`) + TV-Companion (`Philips 55OLED706`)

## 1. Atmosphäre & Charakter
Kinoreife dunkle Nachtblau-Oberfläche mit sechs abgestuften Surface-Tiefen ohne harte Kastenränder. Kaltes Mitternachtsblau trägt die Katalog- und Wochen-Magazin-Ruhe, während ein 180°-Bernstein-Akzent gezielt den einen Hauptknopf (`+`) und Sync-Aktionen leuchten lässt.

## 2. Semantische Farbpalette
- **Abgestufte Nachtblau-Flächen (`--surface-0` bis `--surface-6`)** (`#060E20`, `#0B1326` Body `60 %`, `#131B2E` Sektionen, `#171F33` Karten `30 %`, `#222A3D`, `#2D3449` Modals, `#31394D` Header).
- **Bernstein-CTA (`--cta-warm`, `--cta-warm-ink`, `--tertiary`)** (`#F59E0B` mit dunkler Tinte `#140B02`, `#DF7412`, `#FFB786`): `S4`-180°-Gegenfarbe für `+`/Sync-Primär-CTAs (`<= 10 %`).
- **Sekundäres Lichtblau (`--primary`, `--primary-light`)** (`#4D8EFF`, `#ADC6FF`): Aktive Auswahl-Markierungen (`2 px`), Focus-Rings und Links.
- **Schrift (`--text`, `--text-muted`, `--text-dim`)** (`#DAE2FD`, `#C2C6D6`, `#9AA0B2`) und **Status (`--green`, `--danger`)** (`#46D369`, `#FF7A7A`).

## 3. Typografie-Hierarchie
- **Display & Magazin-Titel:** `Outfit` (`900`), kraftvolle Wortmarke und Wochen-Magazin-Köpfe.
- **UI & Listen:** `Inter` (`400–700`, `tabular-nums` für Laufzeiten und Episoden).

## 4. Geometrie, Abstände & Ecken-Charakter
- **Radien:** Karten `24 px` (`1.5rem`), Poster `16 px` (`1rem`), Inputs/Pills `9999px` / `24 px`, innere Elemente `8–12 px`.
- **Native-App- & TV-Readiness:** Touch-Ziele `>= 48×48 px`, `16 px` Rand-Schutzzone, Safe-Area `--safe-*`, schwebende `M14`-Mini-Leiste, `M13` 2-Spalten-Facetten-Filter-`<dialog>`, `M11` Kontextzeilen, strikte API-Kompatibilität zu `WatchlistStage.java` (Android TV).

## 5. Tiefe, Licht & Elevation
- Tiefenwirkung entsteht über gestaffelte Nachtblau-Flächen (`#060E20` → `#31394D`) statt harter Rahmen (`--ghost: rgba(66, 71, 84, 0.2)`).

## 6. Motion, Video & Google-Flow-Übergabe (`Omni 1.2 Flash` + Blender)
- **Licht- & Materialstimmung:** Gedimmtes Wohnzimmer-OLED-Licht auf tiefem Mitternachtsblau mit warmem Kino-Bernstein.
- **Bewegung:** Schneller Wochenstrip- und Filterwechsel (`INP <= 200 ms`), `touch-action: manipulation`, ruhige `S6`-Hierarchie.
