# Design-System: Nachtblau Cinematic

Führende Quellen sind [GEMINI.md](GEMINI.md), [README.md](README.md) und der Projekt-Skill `@watchlist`. Die visuelle Referenz liegt direkt im Code (`style.css` & `app.js`):

- **Farben (`style.css`, `:root`):**
  - Flächenhierarchie `--surface-0` (`#060e20`) bis `--surface-6` (`#31394d`) über Hintergrund `#0b1326` (`--surface-1`)
  - Primary `--primary` (`#4d8eff`) und Text `--text` (`#dae2fd`, kein reines Weiß)
  - **S4 180°-Temperatur-Kontrast (Warm-Bernstein):** `--cta-warm: #f59e0b`, `--cta-warm-hover: #fbbf24`, `--cta-warm-ink: #140b02` exklusiv für Haupt-CTAs (`+`, Sync)
- **Layout-Prinzipien:** Strikte **No-Line-Rule** (Trennung über Flächenstufen und Abstand, keine Rahmenlinien), `4px`-Abstands- und Radiusskala (`--space-1` bis `--space-6`, `--radius-*`), Safe-Area-Tokens (`--wl-native-safe-*`).
- **Anbieter-Farben:** `SERVICES` in `app.js`.
- **Schriften:** `Inter` (Interface) und `Outfit 900` (Wortmarke und Magazin-Titel), eingebunden in `index.html`.

Bei Abweichung gilt der Code. Neue sichtbare UI-Entwürfe entstehen im 3-Varianten-Trichter (`V1`, `V2`, `V3` mit Google Stitch / lokalem `vergleich.html`) und werden vor dem Bau per Klickkarte freigegeben.
