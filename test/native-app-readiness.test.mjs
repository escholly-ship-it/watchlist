import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const CSS_CLEAN = CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, '');

function getRuleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = CSS_CLEAN.match(new RegExp('^' + escaped + '\\s*\\{([^}]*)\\}', 'm'));
  assert.ok(match, `CSS-Regel fuer ${selector} nicht gefunden`);
  return match[1];
}

test('Safe-Area-Vertrag: zentrale Tokens mit --wl-native-safe-* und 0px-Fallback, keine rohen env()-Streufunde', () => {
  assert.match(HTML_SRC, /<meta\s+name="viewport"\s+content="[^"]*viewport-fit=cover[^"]*"/);
  const rootBody = getRuleBody(':root');
  for (const side of ['top', 'bottom', 'left', 'right']) {
    assert.match(
      rootBody,
      new RegExp(`--safe-${side}:\\s*var\\(--wl-native-safe-${side},\\s*env\\(safe-area-inset-${side},\\s*0px\\)\\);`)
    );
  }
  const envCalls = CSS_CLEAN.match(/env\(safe-area-inset-[^)]*\)/g) || [];
  assert.equal(envCalls.length, 4, `Erwartet genau 4 zentrale env()-Aufrufe in :root, gefunden: ${envCalls.length}`);
  for (const call of envCalls) {
    assert.match(call, /,\s*0px\)$/);
  }
  for (const sel of ['.header', '.list-workspace', '.live-view', '.discover-view']) {
    const body = getRuleBody(sel);
    assert.match(body, /var\(--safe-left\)/, `${sel} fehlt var(--safe-left)`);
    assert.match(body, /var\(--safe-right\)/, `${sel} fehlt var(--safe-right)`);
  }
});

test('Mobile-Sheets und Reader respektieren var(--safe-bottom) und var(--safe-top)', () => {
  for (const sel of ['.sync-modal-body', '.service-select', '.detail-content', '.search-results', '.mag-fab-bar']) {
    assert.match(getRuleBody(sel), /var\(--safe-bottom\)/, `${sel} fehlt var(--safe-bottom)`);
  }
  assert.match(getRuleBody('.magazine-reader-top'), /var\(--safe-top\)/);
});

test('Native-App-Readiness: >= 48x48 px Touch-Ziele und touch-action: manipulation', () => {
  assert.match(getRuleBody('button,\na,\n[role="button"]'), /touch-action:\s*manipulation;/);

  for (const sel of ['.pill', '.filter-chip', '.btn-empty-key', '.btn-sync-secondary']) {
    const body = getRuleBody(sel);
    assert.match(body, /min-width:\s*48px;/, `${sel} fehlt min-width: 48px`);
    assert.match(body, /min-height:\s*48px;/, `${sel} fehlt min-height: 48px`);
    assert.match(body, /touch-action:\s*manipulation;/, `${sel} fehlt touch-action: manipulation`);
  }

  for (const sel of ['.modal-close', '.detail-close']) {
    const body = getRuleBody(sel);
    assert.match(body, /width:\s*48px;/, `${sel} fehlt width: 48px`);
    assert.match(body, /height:\s*48px;/, `${sel} fehlt height: 48px`);
    assert.match(body, /touch-action:\s*manipulation;/, `${sel} fehlt touch-action: manipulation`);
  }

  const clearBody = getRuleBody('.search-clear');
  assert.match(clearBody, /min-width:\s*48px;/);
  assert.match(clearBody, /min-height:\s*48px;/);
  assert.match(clearBody, /touch-action:\s*manipulation;/);
});

test('Horizontale Scroll-Leisten sichern 16 px Rand-Schutzzone via scroll-padding-inline', () => {
  for (const sel of ['.shortlist-track', '.filter-bar', '.live-filter-bar', '.mag-provider-bar']) {
    assert.match(getRuleBody(sel), /scroll-padding-inline:\s*16px;/, `${sel} fehlt scroll-padding-inline: 16px`);
  }
});

test('Service Worker Cache-Version ist auf v22 angehoben', () => {
  assert.match(SW_SRC, /const CACHE_VERSION = 'v28';/);
});
