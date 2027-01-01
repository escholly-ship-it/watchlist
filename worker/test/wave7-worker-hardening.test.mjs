import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../src/index.js';

const OWNER = 'w'.repeat(40);
const SRC = fs.readFileSync(path.resolve(import.meta.dirname, '../src/index.js'), 'utf8');

function makeEnv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const kv = {
    async get(k, type) {
      const v = store.get(k);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) { store.set(k, String(v)); },
    async delete(k) { store.delete(k); },
  };
  return {
    env: {
      OWNER_SYNC_KEY: OWNER,
      WATCHLIST_KV: kv,
    },
    store,
  };
}

test('w7: PUT /sync liefert gemergte items und deterministischen rev + conflictResolved bei baseRev-Mismatch', async () => {
  const now = Date.now();
  const { env } = makeEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([
      { id: 's1', tmdbId: 10, type: 'movie', title: 'Server', watched: false, addedAt: now - 1000, updatedAt: now - 1000 },
    ]),
  });

  const getRes = await worker.fetch(new Request('https://w/sync', { headers: { 'X-API-Key': OWNER } }), env, {});
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();
  assert.equal(typeof getData.rev, 'string');
  assert.equal(getData.rev.length, 16);

  const putRes = await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({
      baseRev: '0000000000000000',
      items: [{ id: 'c1', tmdbId: 20, type: 'movie', title: 'Client', watched: false, addedAt: now, updatedAt: now }],
    }),
  }), env, {});
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.ok, true);
  assert.equal(putData.conflictResolved, true);
  assert.equal(typeof putData.rev, 'string');
  assert.equal(putData.items.length, 2);
});

test('w7: POST /magazine/feedback dismiss + undo stellt das entfernte Item im KV-Magazin persistent wieder her', async () => {
  const mag = {
    counts: { neu: 2, demnaechst: 0, entdeckt: 0 },
    sections: [
      {
        id: 'neu',
        title: 'Neu',
        items: [
          { key: 'movie_101', tmdb_id: 101, type: 'movie', title: 'Erster' },
          { key: 'movie_102', tmdb_id: 102, type: 'movie', title: 'Zweiter' },
        ],
      },
    ],
  };
  const { env, store } = makeEnv({
    [`magazine:${OWNER}`]: JSON.stringify(mag),
  });

  const dRes = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({ key: 'movie_101', action: 'dismiss', title: 'Erster', type: 'movie' }),
  }), env, {});
  assert.equal(dRes.status, 200);
  const afterDismiss = JSON.parse(store.get(`magazine:${OWNER}`));
  assert.equal(afterDismiss.sections[0].items.length, 1);

  const uRes = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({ key: 'movie_101', action: 'undo', title: 'Erster', type: 'movie' }),
  }), env, {});
  assert.equal(uRes.status, 200);
  const uData = await uRes.json();
  assert.equal(uData.restored, true);
  const afterUndo = JSON.parse(store.get(`magazine:${OWNER}`));
  assert.equal(afterUndo.sections[0].items.length, 2);
  assert.equal(afterUndo.sections[0].items[0].key, 'movie_101');
  assert.equal(afterUndo.counts.neu, 2);
});

test('w7: Freie Mediatheken vor Abos im Magazin und Demnaechst nutzt requireProviders: true', () => {
  assert.match(SRC, /requireProviders:\s*true,\s*sectionId:\s*'demnaechst'/);
  assert.match(SRC, /const aFree = saObj && saObj\.kind === 'free' \? 0 : 1;/);
});
