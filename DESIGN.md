# Design-System: Watchlist („Obsidian Cinema & Daylight Utility“)

Führende getrackte Quellen sind [.stitch/DESIGN.md](.stitch/DESIGN.md), [AGENTS.md](AGENTS.md) und [docs/CI-GUARDRAILS.md](docs/CI-GUARDRAILS.md) (lokale, nicht getrackte Arbeitsnotizen: `GEMINI.md`, `README.md`). Die visuelle Referenz liegt direkt im Code (`style.css`, `index.html` & `app.js`):

- **Zwei-Stufen-Farbsystem (Obsidian Dark Default + 1-Tap Daylight Utility):**
  - **Obsidian Dark (`:root`):** `--bg: #000000`, `--surface-0: #000000`, `--surface-1: #0d0e12`, `--surface-2: #181a22`, `--surface-3: #222633`, `--surface-4: #2b3040`, `--text: #f4f6fa`, `--text-muted: #a6aec0`, `--text-dim: #98a0b3`, `--primary: #ffffff`, `--primary-dark: #090a0d`, `--cta-warm: #f59e0b`, `--cta-warm-ink: #140b02`, `--green: #46d369`.
  - **Daylight Utility (`html[data-theme="light"]`):** `--bg: #f6f5f1`, `--surface-1: #ffffff`, `--surface-2: #eae8e1`, `--surface-3: #dcd9d0`, `--text: #12151c`, `--text-muted: #4b5465`, `--text-dim: #555e6f`, `--primary: #1d4ed8`, `--primary-dark: #ffffff`, `--cta-warm: #d97706`, `--cta-warm-ink: #ffffff`, `--card-shadow: 0 2px 10px rgba(18, 21, 28, 0.06)`.
- **Layout- & Ergonomie-Prinzipien (`R2b · Obsidian Editorial`):**
  - Strikte **No-Line-Rule** (Trennung über Flächenstufen & Abstand) und **Zero Blur-Stack** (keine gestapelten `backdrop-filter`-Ebenen).
  - **First-Viewport-Garantie (`390×844` & `1440×900`):** 1-Zeilen-Abend-Tipp (`#tonightFocusSection`), einzeilige Filter-/Dichte-Leiste (`#occasionStrip` inkl. **Poster | Liste** Umschalter) und sofortiges Poster-Raster ab `y <= 215 px`; `#shortlistSection` und `#weekStripSection` folgen ruhig unterhalb des Rasters.
  - **3-Stufen-System & Mobile Daumen-Dock (`.mobile-bottom-dock`):** `< 640 px` (Phone): 3-Spalten-Poster, einklappbare Such-Lupe (`< 480 px`) und 5er-Bottom-Dock unten (`Liste · Für dich · + · Live · 20:15`, `max-width: 440px`); `640–959 px` (Tablet): einzeilige Top-Tab-Leiste + `+`; `>= 960 px` (Desktop): nicht-blockierender Detail-Inspektor mit Live-Resize-Sync.
  - **Touch- & Typo-Standard:** Alle interaktiven Ziele `>= 48×48 px`, `touch-action: manipulation`, Safe-Area-Tokens (`--wl-native-safe-*`), lesbare Typografie (`>= 13 px`).
- **Schriften:** `Space Grotesk` (`600/700`) für Wortmarke und Überschriften, `Inter` (`400–700`, `tabular-nums`) für UI & Laufzeiten.
- **Sync & Quick-Flow:** 1-Tap Schnell-Merken direkt in Suchergebnissen (`< 5 s`), Inline-Dienst-Pinning im Detail-Sheet/Inspektor ohne Zweitmodal-Sprung, Zero-CLS-Start (`#emptyState.hidden` bis Sync-Ende) und Service Worker `sw.js` `v31` (Network-First für `.css`/`.js` mit `?v=31`, Stale-While-Revalidate für Icons, Manifest & HTML-Shell; `/sync` nie aus dem Cache).
