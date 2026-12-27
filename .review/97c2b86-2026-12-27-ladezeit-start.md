Keine Blocker.

Pruefstand escholly-ship-it/watchlist: 97c2b86a35d11788f6cde26db57564a4f781fdd2

**Vorabcheck:** `git merge-tree` gegen origin/main endet mit Exit 0, ohne Konflikt. Der PR-Kopf ist gleich dem Prüfstand. `scripts/pruefen.sh` habe ich selbst laufen lassen: grün, 144 von 144. Der CI-Lauf `checks` ist erfolgreich.

**Selbst gemessen** (Chromium headless, lokaler Server, Worker-Aufrufe blockiert):

- **Abnahme 1 und 2, Leer-Hinweis:** Elf Startzustände, je mit angehaltener und mit geladener `app.js`.
  - Sofort sichtbar und danach unverändert: leer, `[]`, `?add=`, `?share=`.
  - Durchgehend verborgen: mit Liste, mit gespeichertem Schlüssel, `?key=`, `#sync=`, `?add=` zusammen mit `key`.
  - Bei `?key=` ohne Wert und bei beschädigtem Speicherinhalt kommt der Hinweis erst mit `app.js`, also wie bisher. In keinem der elf Fälle blitzt er fälschlich auf.
- **Abnahme 3 und CSP:** In allen elf Fällen kein Aufruf bei Google Fonts, keine CSP-Meldung und kein Skriptfehler.
- **Service Worker v31 auf v32:** Die Seite lädt einmal neu. Danach gibt es nur noch den Cache v32, und beide Schriften sind geladen und darin abgelegt. Offline danach stimmen Stylesheet und Schriften.
- **Schriften gegen Google:**
  - `unicode-range` ist in allen vier Dateien gleich.
  - Achsen, Glyphenzahl, Zeichenbelegung, Laufweiten, Zeilenmaße und OpenType-Funktionen sind identisch.
  - Die Dateien sind nicht bytegleich. In der Tabellenliste fehlt lokal nur `prep` (Hinting).
  - Die Schnitte 400–700 und 600–700 sowie `swap` entsprechen dem bisherigen Abruf. Urheber und OFL-Verweis stehen in den Schriftdateien.
- **ES2018 (gelesen):** Das Inline-Skript nutzt nur ES5-Syntax.
- **Hygiene-Test (gelesen):** Nicht gelockert. Suchwerte, Dateiauswahl und Muster sind gleich. Geändert sind nur der Testtitel, die Schreibweise eines Suchworts (zusammengesetzt, gleicher Wert) und der Doku-Text.
- **`[Zweitmeinung]`:** Nicht nötig, der Diff berührt keine der Kategorien a bis f. Die CSP wird nur enger.

**Kein Blocker, aber gut zu wissen:** Die Schriften stehen nicht in `APP_SHELL_ASSETS` (`sw.js`). Wer die Seite zum allerersten Mal öffnet und beim nächsten Aufruf offline ist, sieht die Systemschrift; so gemessen. Layout und Inhalt sind da, und nach dem nächsten Online-Aufruf sollten die Schriften im Cache liegen (gefolgert). Beheben ließe es sich mit den beiden `latin`-Dateien in der Liste.

Nicht bestätigt: Abnahme 4 (pixelgleiches Endbild) und die Ladezeiten kenne ich nur aus dem Bericht des Baus. Den echten Fernseher und Safari/iOS habe ich nicht geprüft. Wie das fehlende Hinting auf Windows mit niedriger Auflösung aussieht, ist nicht gemessen. Den Wechsel von v31 auf v32 habe ich lokal nachgestellt, nicht auf GitHub Pages.
