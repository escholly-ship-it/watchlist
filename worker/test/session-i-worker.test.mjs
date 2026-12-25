// Session I Stitch Audit — Worker-Fixes (request-lokales Budget, KV-Fehler, empty providers,
// Genre-Mapping, Dismissal-Steering, match_pct, nosniff, wrangler.toml persist=false)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import worker from '../src/index.js';

const OWNER = 'o'.repeat(40);
const ADMIN = 'admin-key';
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

function makeKvEnv(initial = {}, extra = {}) {
  const kv = new Map(Object.entries(initial));
  kv.set('config:magazine_members', JSON.stringify([]));
  const stats = { get: 0, put: 0, del: 0, getKeys: [] };
  const binding = {
    get: async (k, type) => {
      stats.get++;
      stats.getKeys.push(k);
      if (extra.throwOnGet && extra.throwOnGet(k)) throw extra.throwOnGet(k);
      const v = kv.get(k);
      if (v === undefined) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    put: async (k, v) => { stats.put++; kv.set(k, v); },
    delete: async (k) => { stats.del++; kv.delete(k); },
  };
  return {
    env: { OWNER_SYNC_KEY: OWNER, ADMIN_KEY: ADMIN, TMDB_API_KEY: 't', WATCHLIST_KV: binding, ALLOWLIST_TTL_MS: 0, ...extra.env },
    kv,
    stats,
  };
}

test('wrangler.toml setzt logs.persist = false und <= 5 crons', () => {
  const toml = fs.readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[observability\.logs\]\s*\n\s*persist\s*=\s*false/);
  const crons = toml.match(/crons\s*=\s*\[([^\]]+)\]/);
  assert.ok(crons, 'crons vorhanden');
  const count = (crons[1].match(/"[^"]+"/g) || []).length;
  assert.ok(count <= 5, `Zu viele Crons: ${count}`);
});

test('JSON-Antworten setzen X-Content-Type-Options: nosniff', async () => {
  const { env } = makeKvEnv({ [`watchlist:${OWNER}`]: JSON.stringify([]) });
  const res = await worker.fetch(new Request('https://w/sync', { headers: { 'X-API-Key': OWNER } }), env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('GET /sync bei kaputtem JSON liefert 200 leer (Recovery); transienter KV-Fehler liefert 503 auf GET & PUT', async () => {
  const corrupt = makeKvEnv({ [`watchlist:${OWNER}`]: '{kaputt' });
  const getCorrupt = await worker.fetch(new Request('https://w/sync', { headers: { 'X-API-Key': OWNER } }), corrupt.env, {});
  assert.equal(getCorrupt.status, 200);
  assert.deepEqual((await getCorrupt.json()).items, []);

  const saved = [{ id: 'a1', tmdbId: 1, type: 'movie', title: 'Keep', watched: false, addedAt: 1, updatedAt: 1 }];
  const transient = makeKvEnv(
    { [`watchlist:${OWNER}`]: JSON.stringify(saved) },
    { throwOnGet: (k) => (k === `watchlist:${OWNER}` ? new Error('KV temporary outage') : null) },
  );
  const getErr = await worker.fetch(new Request('https://w/sync', { headers: { 'X-API-Key': OWNER } }), transient.env, {});
  assert.equal(getErr.status, 503);

  const putErr = await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [] }),
  }), transient.env, {});
  assert.equal(putErr.status, 503);
  assert.equal(transient.stats.put, 0, 'PUT darf bei transientem KV-Fehler nichts ueberschreiben');
});

test('Prime-Alias 119 in availability konsistent, falsches 1773->Joyn entfernt', async () => {
  const { env } = makeKvEnv({ [`config:providers:${OWNER}`]: JSON.stringify(['prime', 'joyn']) });
  globalThis.fetch = async (u) => {
    const m = String(u).match(/\/movie\/(\d+)\/watch\/providers/);
    if (m && m[1] === '1') {
      return new Response(JSON.stringify({ results: { DE: { flatrate: [{ provider_id: 119, provider_name: 'Amazon Prime Video' }] } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: { DE: { flatrate: [{ provider_id: 1773, provider_name: 'SkyShowtime' }] } } }), { status: 200 });
  };
  const res = await worker.fetch(new Request('https://w/availability', {
    method: 'POST',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ type: 'movie', id: 1, title: 'Prime' }, { type: 'movie', id: 2, title: 'SkyShow' }] }),
  }), env, {});
  const body = await res.json();
  assert.equal(body.results['movie:1'].best.service, 'prime');
  assert.equal(body.results['movie:2'].best, null);
});

test('Explizit leeres config:providers aktiviert nur freie Mediatheken (nicht alle 15 Dienste)', async () => {
  const { env } = makeKvEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([{ id: 's1', tmdbId: 10, type: 'movie', title: 'Seed', watched: true, addedAt: 1, updatedAt: 1 }]),
    [`config:providers:${OWNER}`]: JSON.stringify([]),
  });
  const discoverProviders = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    const wp = url.searchParams.get('with_watch_providers');
    if (wp) discoverProviders.push(wp);
    if (url.pathname.includes('/discover/') || url.pathname.includes('/trending/') || url.pathname.includes('/recommendations')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 10, genres: [{ id: 18 }], release_date: '2024-01-01', credits: { cast: [] } }), { status: 200 });
  };
  await worker.fetch(new Request('https://w/magazine-build?dryRun=1', { method: 'POST', headers: { 'X-Admin-Key': ADMIN } }), env, {});
  assert.ok(discoverProviders.length > 0);
  for (const wp of discoverProviders) {
    assert.ok(!wp.split('|').includes('8'), `Netflix (8) darf bei leerem Profil nicht abgefragt werden: ${wp}`);
    assert.ok(wp.split('|').includes('219'), `ARD (219) muss als freie Mediathek bleiben: ${wp}`);
  }
});

test('Concurrent /live-tv setzt Subrequest-Zaehler von /magazine-build nicht zurueck und resetCache spart redundantes kvGet', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { env, stats } = makeKvEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([{ id: 's1', tmdbId: 99, type: 'movie', title: 'Seed', watched: true, addedAt: 1, updatedAt: 1 }]),
    [`magazine:${OWNER}`]: JSON.stringify({ issue: { ts: 1 }, sections: [] }),
  });
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    if (url.hostname.includes('tvspielfilm')) {
      return new Response('<rss><channel></channel></rss>', { status: 200 });
    }
    await new Promise((r) => setTimeout(r, 5));
    if (url.pathname.includes('/discover/movie')) {
      return new Response(JSON.stringify({
        results: [{
          id: 77, title: 'Neu Hit', overview: 'Toller Film auf Deutsch.',
          release_date: today, vote_average: 7.4, vote_count: 100, popularity: 50,
          genre_ids: [28], original_language: 'en',
        }],
      }), { status: 200 });
    }
    if (url.pathname.includes('/discover/') || url.pathname.includes('/trending/') || url.pathname.includes('/recommendations')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (url.pathname.endsWith('/movie/99')) {
      return new Response(JSON.stringify({ id: 99, genres: [{ id: 28, name: 'Action' }], release_date: '2024-01-01', credits: { cast: [] } }), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: 77, title: 'Neu Hit', genres: [{ id: 28, name: 'Action' }], release_date: today,
      vote_average: 7.4, vote_count: 100,
      'watch/providers': { results: { DE: { flatrate: [{ provider_id: 8, provider_name: 'Netflix' }] } } },
      credits: { cast: [] },
    }), { status: 200 });
  };

  const [buildRes, liveRes] = await Promise.all([
    worker.fetch(new Request('https://w/magazine-build?dryRun=1', { method: 'POST', headers: { 'X-Admin-Key': ADMIN } }), env, {}),
    worker.fetch(new Request('https://w/live-tv', { headers: { 'X-API-Key': OWNER } }), env, {}),
  ]);
  const buildBody = await buildRes.json();
  assert.equal(liveRes.status, 200);
  assert.ok(buildBody.subrequests.tmdb >= 5, `Build-Zaehler wurde korrumpiert: ${buildBody.subrequests.tmdb}`);
  assert.ok(buildBody.subrequests.total <= 48, `Subrequest-Decke ueberschritten: ${buildBody.subrequests.total}`);

  // resetCache=1 darf magazine:${OWNER} nur 1x lesen (kein redundantes zweites kvGet nach Pipeline!)
  stats.getKeys.length = 0;
  const refRes = await worker.fetch(new Request('https://w/magazine/refresh?resetCache=1', {
    method: 'POST', headers: { 'X-API-Key': OWNER },
  }), env, {});
  const refBody = await refRes.json();
  assert.equal(refRes.status, 200);
  assert.equal(refBody.refreshed, true);
  assert.equal(stats.getKeys.filter((k) => k === `magazine:${OWNER}`).length, 1);
  assert.ok(refBody.subrequests.total <= 48);
});

test('Feedback speichert genre_ids, Taste-Cache invalidiert bei 1-Titel-Aenderung und TV-Genre-Aequivalenz greift', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { env, kv } = makeKvEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([
      { id: 's1', tmdbId: 99, type: 'movie', title: 'Action Seed', watched: true, addedAt: 1, updatedAt: 1 },
    ]),
    [`taste:${OWNER}`]: JSON.stringify({
      profile: { genres: { 28: 1.0 }, decades: { 2020: 1.0 }, cast: {}, directors: {}, avg_rating: 7.5 },
      sample: [],
      sig: 'OLD_SIG',
      liveCount: 1,
      ts: Math.floor(Date.now() / 1000),
    }),
  });

  // Feedback mit genre_ids speichern
  const fbRes = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: 'movie_500', action: 'dismiss', title: 'X', type: 'movie', genre_ids: [28] }),
  }), env, {});
  assert.equal(fbRes.status, 200);
  const dis = JSON.parse(kv.get(`magazine_dismissed:${OWNER}`));
  assert.deepEqual(dis.movie_500.genre_ids, [28]);
  assert.equal(dis.movie_500.type, 'movie');

  const catalogTvGenres = [];
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    if (url.pathname.includes('/discover/tv') && url.searchParams.get('with_genres')) {
      catalogTvGenres.push(url.searchParams.get('with_genres'));
      return new Response(JSON.stringify({
        results: [{
          id: 88, name: 'Action Serie', overview: 'Serie mit Action und Abenteuer.',
          first_air_date: today, vote_average: 7.5, vote_count: 150, popularity: 60,
          genre_ids: [10759], original_language: 'en',
        }],
      }), { status: 200 });
    }
    if (url.pathname.includes('/discover/') || url.pathname.includes('/trending/') || url.pathname.includes('/recommendations')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (url.pathname.endsWith('/movie/99')) {
      return new Response(JSON.stringify({ id: 99, genres: [{ id: 28, name: 'Action' }], release_date: '2024-01-01', credits: { cast: [] } }), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: 88, name: 'Action Serie', genres: [{ id: 10759, name: 'Action & Adventure' }],
      first_air_date: today, vote_average: 7.5, vote_count: 150,
      'watch/providers': { results: { DE: { flatrate: [{ provider_id: 8, provider_name: 'Netflix' }] } } },
      credits: { cast: [] },
    }), { status: 200 });
  };

  const buildRes = await worker.fetch(new Request('https://w/magazine-build?dryRun=1', { method: 'POST', headers: { 'X-Admin-Key': ADMIN } }), env, {});
  const body = await buildRes.json();
  assert.ok(body.log.some((l) => l.includes('sigMatch=false')), `Taste-Cache haette trotz Delta=0 neu gebaut werden muessen: ${body.log.join(' | ')}`);
  assert.ok(catalogTvGenres.some((g) => g.split('|').includes('10759')), `TV-Genre 10759 fehlt in Catalog-Discover: ${catalogTvGenres}`);
});

test('Review-B Fixes: POST /magazine/feedback Body-Cap/Validation/Trim + PUT /sync 503 bei KV-Write-Fehler + skipResetRead', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const { env, kv } = makeKvEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([]),
    [`magazine_dismissed:${OWNER}`]: JSON.stringify(
      Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`movie_${i + 1}`, { ts: nowSec - 1000 + i, title: `T${i}` }])),
    ),
  });

  // Uebergrosser Feedback-Body -> 413
  const big = JSON.stringify({ key: 'movie_999', title: 'x'.repeat(5000) });
  const r413 = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: big,
  }), env, {});
  assert.equal(r413.status, 413);

  // Zu lange ID -> 400
  const rBadKey = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: 'movie_1234567890123' }),
  }), env, {});
  assert.equal(rBadKey.status, 400);

  // Nicht-numerische/boolesche/zu grosse genre_ids filtern + auf 300 trimmen
  const rFb = await worker.fetch(new Request('https://w/magazine/feedback', {
    method: 'POST',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      key: 'movie_9999',
      action: 'dismiss',
      title: 'Filter Test',
      genre_ids: [true, '28', -1, 100001, 28, 18, 35, 80, 53, 878, 99],
    }),
  }), env, {});
  assert.equal(rFb.status, 200);
  const dis = JSON.parse(kv.get(`magazine_dismissed:${OWNER}`));
  assert.deepEqual(dis.movie_9999.genre_ids, [28, 18, 35, 80, 53, 878]);
  assert.equal(Object.keys(dis).length, 300);
  assert.equal(dis.movie_1, undefined, 'Aeltester Eintrag muss getrimmt sein');

  // PUT /sync KV-Write-Fehler -> 503
  const failPutEnv = {
    ...env,
    WATCHLIST_KV: {
      get: env.WATCHLIST_KV.get,
      put: async () => { throw new Error('KV write down'); },
      delete: env.WATCHLIST_KV.delete,
    },
  };
  const rPut503 = await worker.fetch(new Request('https://w/sync', {
    method: 'PUT',
    headers: { 'X-API-Key': OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [] }),
  }), failPutEnv, {});
  assert.equal(rPut503.status, 503);

  // resetCache=1 liest geloeschte taste/seen Keys nicht erneut
  const resetEnv = makeKvEnv({
    [`watchlist:${OWNER}`]: JSON.stringify([{ id: 's1', tmdbId: 10, type: 'movie', title: 'Seed', watched: true, addedAt: 1, updatedAt: 1 }]),
    [`magazine:${OWNER}`]: JSON.stringify({ issue: { ts: 1 }, sections: [] }),
  });
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    if (url.pathname.includes('/discover/') || url.pathname.includes('/trending/') || url.pathname.includes('/recommendations')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 10, genres: [{ id: 18 }], release_date: '2024-01-01', credits: { cast: [] } }), { status: 200 });
  };
  await worker.fetch(new Request('https://w/magazine/refresh?resetCache=1', {
    method: 'POST', headers: { 'X-API-Key': OWNER },
  }), resetEnv.env, {});
  assert.equal(resetEnv.stats.getKeys.filter((k) => k === `taste:${OWNER}`).length, 0);
  assert.equal(resetEnv.stats.getKeys.filter((k) => k === `magazine_seen:${OWNER}`).length, 0);
});
