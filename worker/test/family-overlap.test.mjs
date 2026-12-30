import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const KEY_OWNER = 'o'.repeat(40);
const KEY_B = 'b'.repeat(40);
const KEY_C = 'c'.repeat(40);

async function sha12(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

function makeEnv(store) {
  let kvGets = 0;
  return {
    OWNER_SYNC_KEY: KEY_OWNER,
    API_KEY: KEY_OWNER,
    ALLOWLIST_TTL_MS: 0,
    getKvGets: () => kvGets,
    WATCHLIST_KV: {
      async get(key, type) {
        kvGets++;
        if (!store.has(key)) return null;
        const val = store.get(key);
        if (type === 'json') return typeof val === 'string' ? JSON.parse(val) : structuredClone(val);
        return typeof val === 'string' ? val : JSON.stringify(val);
      },
      async put() {},
      async delete() {},
    },
  };
}

test('GET /family-overlap: lehnt fehlenden/falschen Key mit 401 ab', async () => {
  const env = makeEnv(new Map());
  const res = await worker.fetch(new Request('https://example.test/family-overlap'), env, {});
  assert.equal(res.status, 401);
});

test('GET /family-overlap: berechnet Schnittmengen ohne Sync-Keys zu leaken (nur onCallerList, <= 12 KV-Reads)', async () => {
  const hOwner = await sha12(KEY_OWNER);
  const hB = await sha12(KEY_B);
  const hC = await sha12(KEY_C);
  const store = new Map([
    ['config:magazine_members', [KEY_B, KEY_C]],
    ['config:family_labels', { [hOwner]: 'Person A', [hB]: 'Person B', [hC]: 'Person C' }],
    [`watchlist:${KEY_OWNER}`, [
      { id: 'm1', tmdbId: 100, type: 'movie', title: 'Gemeinsam Alle', rating: 8.4, watched: false },
      { id: 'm2', tmdbId: 200, type: 'tv', title: 'Gemeinsam Zwei', rating: 7.9, watched: false },
      { id: 'm3', tmdbId: 300, type: 'movie', title: 'Nur Ich', rating: 7.0, watched: false },
      { id: 'm4', tmdbId: 400, type: 'movie', title: 'Schon Gesehen', rating: 9.0, watched: true },
    ]],
    [`watchlist:${KEY_B}`, [
      { id: 'b1', tmdbId: 100, type: 'movie', title: 'Gemeinsam Alle', rating: 8.4, watched: false },
      { id: 'b2', tmdbId: 200, type: 'tv', title: 'Gemeinsam Zwei', rating: 7.9, watched: false },
      { id: 'b4', tmdbId: 400, type: 'movie', title: 'Schon Gesehen', rating: 9.0, watched: false },
      { id: 'b5', tmdbId: 500, type: 'movie', title: 'Nur B und C', rating: 8.1, watched: false },
    ]],
    [`watchlist:${KEY_C}`, [
      { id: 'c1', tmdbId: 100, type: 'movie', title: 'Gemeinsam Alle', rating: 8.4, watched: false },
      { id: 'c5', tmdbId: 500, type: 'movie', title: 'Nur B und C', rating: 8.1, watched: false },
      { id: 'c6', tmdbId: 600, type: 'movie', title: 'Geloescht', deleted: true, watched: false },
    ]],
  ]);
  const env = makeEnv(store);
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_OWNER } }),
    env,
    {},
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const raw = await res.text();
  assert.equal(raw.includes(KEY_OWNER), false);
  assert.equal(raw.includes(KEY_B), false);
  assert.equal(raw.includes(KEY_C), false);

  const data = JSON.parse(raw);
  assert.equal(data.memberCount, 3);
  assert.equal(data.overlaps.length, 2);
  const first = data.overlaps.find((o) => o.tmdbId === 100);
  assert.equal(first.count, 3);
  assert.deepEqual(first.others, ['Person B', 'Person C']);
  const second = data.overlaps.find((o) => o.tmdbId === 200);
  assert.equal(second.count, 2);
  assert.deepEqual(second.others, ['Person B']);
  assert.equal(data.sharedPicks[0].tmdbId, 100);
  assert.equal(data.sharedPicks.some((p) => p.tmdbId === 500), false);
  assert.equal(data.sharedPicks.some((p) => p.tmdbId === 400), false);
  assert.ok(env.getKvGets() <= 12, `Zu viele KV-Reads: ${env.getKvGets()}`);
});

test('GET /family-overlap: erlaubter Nicht-Roster-Key erhaelt memberCount 1 und leere Arrays', async () => {
  const KEY_EXT = 'e'.repeat(40);
  const store = new Map([
    ['config:sync_keys', [KEY_EXT]],
    ['config:magazine_members', [KEY_B]],
    [`watchlist:${KEY_OWNER}`, [{ id: 'm1', tmdbId: 100, type: 'movie', title: 'Privat', watched: false }]],
    [`watchlist:${KEY_B}`, [{ id: 'b1', tmdbId: 100, type: 'movie', title: 'Privat', watched: false }]],
  ]);
  const env = makeEnv(store);
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_EXT } }),
    env,
    {},
  );
  assert.equal(res.status, 200);
  const data = JSON.parse(await res.text());
  assert.deepEqual(data, { memberCount: 1, overlaps: [], sharedPicks: [] });
});

test('GET /family-overlap: KV-Ausfall bei config:magazine_members liefert HTTP 503', async () => {
  const env = {
    OWNER_SYNC_KEY: KEY_OWNER,
    API_KEY: KEY_OWNER,
    ALLOWLIST_TTL_MS: 0,
    WATCHLIST_KV: {
      async get(key) {
        if (key === 'config:magazine_members') throw new Error('KV down');
        return null;
      },
      async put() {},
      async delete() {},
    },
  };
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_OWNER } }),
    env,
    {},
  );
  assert.equal(res.status, 503);
});

test('GET /family-overlap: ignoriert Klartext-Sync-Key in config:family_labels (nur SHA-256-Hash)', async () => {
  const store = new Map([
    ['config:magazine_members', [KEY_B]],
    ['config:family_labels', { [KEY_B]: 'KlartextNichtErlaubt' }],
    [`watchlist:${KEY_OWNER}`, [{ id: 'm1', tmdbId: 77, type: 'movie', title: 'Test!', watched: false }]],
    [`watchlist:${KEY_B}`, [{ id: 'b1', tmdbId: 77, type: 'movie', title: 'Test', watched: false }]],
  ]);
  const env = makeEnv(store);
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_OWNER } }),
    env,
    {},
  );
  const data = JSON.parse(await res.text());
  assert.deepEqual(data.overlaps[0].others, ['Familie']);
});

test('GET /family-overlap: Fallback-Label ohne config:family_labels und 0 Overlaps bei disjunkten Listen', async () => {
  const store = new Map([
    ['config:magazine_members', [KEY_B]],
    [`watchlist:${KEY_OWNER}`, [{ id: 'm1', tmdbId: 10, type: 'movie', title: 'Alpha', watched: false }]],
    [`watchlist:${KEY_B}`, [{ id: 'b1', tmdbId: 20, type: 'movie', title: 'Beta', watched: false }]],
  ]);
  const env = makeEnv(store);
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_OWNER } }),
    env,
    {},
  );
  assert.equal(res.status, 200);
  const data = JSON.parse(await res.text());
  assert.equal(data.memberCount, 2);
  assert.deepEqual(data.overlaps, []);
  assert.deepEqual(data.sharedPicks, []);
});

test('GET /family-overlap: unbekanntes Fallback-Label nutzt "Familie" ohne Key-Leak', async () => {
  const store = new Map([
    ['config:magazine_members', [KEY_B]],
    [`watchlist:${KEY_OWNER}`, [{ id: 'm1', tmdbId: 77, type: 'movie', title: 'Match', watched: false }]],
    [`watchlist:${KEY_B}`, [{ id: 'b1', tmdbId: 77, type: 'movie', title: 'Match', watched: false }]],
  ]);
  const env = makeEnv(store);
  const res = await worker.fetch(
    new Request('https://example.test/family-overlap', { headers: { 'X-API-Key': KEY_OWNER } }),
    env,
    {},
  );
  const data = JSON.parse(await res.text());
  assert.deepEqual(data.overlaps[0].others, ['Familie']);
});
