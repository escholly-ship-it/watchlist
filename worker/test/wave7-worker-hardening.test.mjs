import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../src/index.js';

const OWNER = 'w'.repeat(40);
const SRC = fs.readFileSync(path.resolve(import.meta.dirname, '../src/index.js'), 'utf8');
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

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

test('w7b: entry.restore wird nur fuer die 20 juengsten Dismissals gespeichert (alle 25 Dismissals bleiben)', async () => {
  const magItems = Array.from({ length: 25 }, (_, i) => ({
    key: `movie_${200 + i}`,
    tmdb_id: 200 + i,
    type: 'movie',
    title: `Film ${i}`,
    overview: 'Lange Beschreibung '.repeat(10),
  }));
  const initialDismissed = {};
  const baseTs = Math.floor(Date.now() / 1000) - 1000;
  for (let i = 0; i < 24; i++) {
    initialDismissed[`movie_${200 + i}`] = {
      ts: baseTs + i,
      title: `Film ${i}`,
      type: 'movie',
      restore: { section: 'neu', index: i, item: magItems[i] },
    };
  }
  const { env, store } = makeEnv({
    [`magazine:${OWNER}`]: JSON.stringify({ counts: { neu: 1 }, sections: [{ id: 'neu', title: 'Neu', items: [magItems[24]] }] }),
    [`magazine_dismissed:${OWNER}`]: JSON.stringify(initialDismissed),
  });

  const res = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({ key: 'movie_224', action: 'dismiss', title: 'Film 24', type: 'movie' }),
  }), env, {});
  assert.equal(res.status, 200);
  const saved = JSON.parse(store.get(`magazine_dismissed:${OWNER}`));
  assert.equal(Object.keys(saved).length, 25);
  const withRestore = Object.values(saved).filter((v) => v && v.restore);
  assert.equal(withRestore.length, 20);
  assert.equal(saved.movie_200.restore, undefined, 'Aeltester Eintrag verliert restore-Ballast');
  assert.ok(saved.movie_224.restore, 'Neuester Eintrag behaelt restore');
});

test('w7b: body.item-Undo-Fallback prueft type/tmdb_id/title/section strikt und filtert unbekannte Felder', async () => {
  const mag = { counts: { neu: 0, demnaechst: 0, entdeckt: 0 }, sections: [{ id: 'neu', title: 'Neu', items: [] }] };
  const { env, store } = makeEnv({ [`magazine:${OWNER}`]: JSON.stringify(mag) });

  const badCases = [
    { key: 'movie_301', tmdb_id: 999, type: 'movie', title: 'Falsche ID' },
    { key: 'movie_301', tmdb_id: 301, type: 'tv', title: 'Falscher Typ' },
    { key: 'movie_301', tmdb_id: 301, type: 'movie', title: '   ' },
  ];
  for (const item of badCases) {
    const r = await worker.fetch(new Request('https://w/magazine/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
      body: JSON.stringify({ key: 'movie_301', action: 'undo', title: 'Test', type: 'movie', section: 'neu', item }),
    }), env, {});
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.restored, false);
  }

  const goodRes = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({
      key: 'movie_301',
      action: 'undo',
      title: 'Gueltig',
      type: 'movie',
      section: 'evil_section',
      item: { key: 'movie_301', tmdb_id: 301, type: 'movie', title: ' Gueltig ', evil: 'drop-me' },
    }),
  }), env, {});
  assert.equal(goodRes.status, 200);
  assert.equal((await goodRes.json()).restored, true);
  const after = JSON.parse(store.get(`magazine:${OWNER}`));
  assert.equal(after.sections[0].items.length, 1);
  assert.equal(after.sections[0].items[0].title, 'Gueltig');
  assert.equal('evil' in after.sections[0].items[0], false);
});

test('w7b: echter Pipeline-Lauf priorisiert Gratis-Mediathek vor Abo und filtert Demnaechst ohne Anbieter', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const futureDate = new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 10);
  const { env, store } = makeEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([
      { id: 'seed', tmdbId: 99, type: 'movie', title: 'Seed', watched: true, addedAt: 1, updatedAt: 1 },
    ]),
    [`config:providers:${OWNER}`]: JSON.stringify(['netflix']),
  });
  env.TMDB_API_KEY = 'mock-key';

  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    if (url.pathname.includes('/discover/movie')) {
      const gte = url.searchParams.get('primary_release_date.gte') || '';
      if (gte > today) {
        return new Response(JSON.stringify({
          results: [{
            id: 702, title: 'Zukunft ohne Anbieter', overview: 'Vorschau',
            release_date: futureDate, vote_average: 8.1, vote_count: 500, popularity: 100, genre_ids: [18], original_language: 'de',
          }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        results: [{
          id: 701, title: 'Gratis und Abo', overview: 'Drama',
          release_date: today, vote_average: 8.2, vote_count: 800, popularity: 120, genre_ids: [18], original_language: 'de',
        }],
      }), { status: 200 });
    }
    if (url.pathname.includes('/movie/701')) {
      return new Response(JSON.stringify({
        id: 701, title: 'Gratis und Abo', genres: [{ id: 18, name: 'Drama' }], release_date: today,
        'watch/providers': {
          results: {
            DE: {
              flatrate: [
                { provider_id: 8, provider_name: 'Netflix' },
                { provider_id: 234, provider_name: 'ARTE' },
              ],
            },
          },
        },
        credits: { cast: [{ name: 'A', profile_path: null }] },
      }), { status: 200 });
    }
    if (url.pathname.includes('/movie/702')) {
      return new Response(JSON.stringify({
        id: 702, title: 'Zukunft ohne Anbieter', genres: [{ id: 18, name: 'Drama' }], release_date: futureDate,
        'watch/providers': { results: { DE: {} } },
        credits: { cast: [] },
      }), { status: 200 });
    }
    if (url.pathname.includes('/movie/99')) {
      return new Response(JSON.stringify({
        id: 99, title: 'Seed', genres: [{ id: 18, name: 'Drama' }], release_date: '2020-01-01', credits: { cast: [] },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };

  const res = await worker.fetch(new Request('https://w/magazine/refresh?force=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: '{}',
  }), env, {});
  assert.equal(res.status, 200);
  const mag = JSON.parse(store.get(`magazine:${OWNER}`));
  const neu = mag.sections.find((s) => s.id === 'neu')?.items || [];
  const demnaechst = mag.sections.find((s) => s.id === 'demnaechst')?.items || [];
  const item701 = neu.find((it) => it.tmdb_id === 701);
  assert.ok(item701, 'Titel 701 sollte in Neu landen');
  assert.equal(item701.providers_app[0], 'arte', 'ARTE (free) muss vor Netflix rangieren');
  assert.equal(item701.providers[0], 'ARTE');
  assert.equal(demnaechst.some((it) => it.tmdb_id === 702), false, 'Demnaechst ohne Anbieter muss gefiltert werden');
});

test('w7b: PUT /sync baseRev-Vertrag (passend, mismatch, legacy ohne baseRev)', async () => {
  const now = Date.now();
  const { env } = makeEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([
      { id: 's1', tmdbId: 10, type: 'movie', title: 'Server', watched: false, addedAt: now - 1000, updatedAt: now - 1000 },
    ]),
  });

  const g1 = await (await worker.fetch(new Request('https://w/sync', { headers: { 'X-API-Key': OWNER } }), env, {})).json();
  // 1) Passendes baseRev -> kein conflictResolved
  const pMatch = await (await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({
      baseRev: g1.rev,
      items: [{ id: 's1', tmdbId: 10, type: 'movie', title: 'Server', watched: true, addedAt: now - 1000, updatedAt: now }],
    }),
  }), env, {})).json();
  assert.equal(pMatch.ok, true);
  assert.equal(pMatch.conflictResolved, undefined);
  assert.equal(typeof pMatch.rev, 'string');

  // 2) Legacy-Client ohne baseRev -> 200 mit rev, ohne conflictResolved
  const pLegacy = await (await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({
      items: [{ id: 's2', tmdbId: 11, type: 'movie', title: 'Legacy', watched: false, addedAt: now, updatedAt: now }],
    }),
  }), env, {})).json();
  assert.equal(pLegacy.ok, true);
  assert.equal(pLegacy.conflictResolved, undefined);
  assert.equal(typeof pLegacy.rev, 'string');
  assert.equal(pLegacy.items.length, 2);

  // 3) Veraltetes baseRev -> conflictResolved: true
  const pMismatch = await (await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': OWNER },
    body: JSON.stringify({
      baseRev: g1.rev,
      items: [{ id: 's3', tmdbId: 12, type: 'movie', title: 'Parallel', watched: false, addedAt: now + 1, updatedAt: now + 1 }],
    }),
  }), env, {})).json();
  assert.equal(pMismatch.ok, true);
  assert.equal(pMismatch.conflictResolved, true);
  assert.equal(pMismatch.items.length, 3);
});
