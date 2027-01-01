import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');

function relLum(hex) {
  const h = hex.replace('#', '');
  const vals = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2];
}
function contrast(a, b) {
  const l1 = relLum(a), l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('w6: Daylight Live-TV Status-Pills & Fallback-Header erreichen WCAG AA >= 4.5:1', () => {
  assert.ok(contrast('#065f46', '#ffffff') >= 4.5, 'sat pill');
  assert.ok(contrast('#9d174d', '#ffffff') >= 4.5, 'magenta pill');
  assert.ok(contrast('#1e40af', '#ffffff') >= 4.5, 'sky pill');
  assert.ok(contrast('#991b1b', '#ffffff') >= 4.5, 'live pill');
  assert.ok(contrast('#92400e', '#ffffff') >= 4.5, 'match pill');
  assert.ok(contrast('#12151c', '#ffffff') >= 4.5, 'time pill');
  assert.ok(contrast('#12151c', '#e5e7eb') >= 4.5, 'fallback channel');
  assert.ok(contrast('#374151', '#d6d9e0') >= 4.5, 'fallback tag');
  assert.match(CSS, /html\[data-theme="light"\] \.live-track-pill\.time\s*\{\s*background:\s*#12151c;\s*color:\s*#ffffff;/);
  assert.match(CSS, /html\[data-theme="light"\] \.live-card-fallback\.track-sky/);
  assert.match(CSS, /html\[data-theme="light"\] \.live-card-fallback\.track-magenta/);
});

test('w6: Touch-Tablets blenden das / Keycap aus', () => {
  assert.match(CSS, /@media\s*\(max-width:\s*639px\),\s*\(hover:\s*none\),\s*\(pointer:\s*coarse\)\s*\{\s*\.header-search-kbd\s*\{\s*display:\s*none;/);
});

test('w6: Mobile Tonight-Panel nutzt kompakten horizontalen Snap-Streifen', () => {
  assert.match(CSS, /\.tonight-picks-grid\s*\{[^}]*display:\s*flex;[^}]*scroll-snap-type:\s*x mandatory;/);
  assert.match(CSS, /\.tonight-picks-grid\s*>\s*\.tonight-pick-card\s*\{\s*flex:\s*0 0 80%;\s*scroll-snap-align:\s*start;/);
  assert.match(CSS, /@container workspace \(min-width:\s*600px\)\s*\{\s*\.tonight-picks-grid\s*\{[^}]*display:\s*grid;/);
});

test('w6: Detail-Modal zweispaltig ab 640px & Add-Modal breiter auf Desktop', () => {
  assert.match(CSS, /@media \(min-width:\s*640px\)\s*\{\s*\.detail-modal\s*\{[^}]*display:\s*grid;/);
  assert.match(CSS, /@media \(min-width:\s*768px\)\s*\{\s*#addModal \.modal\s*\{\s*max-width:\s*640px;/);
});
