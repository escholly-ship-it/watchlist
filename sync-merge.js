/* WATCHLIST Sync-Zusammenfuehrung (WL-33, v39) — reine Funktionen ohne DOM */
(function (root) {
  const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const SHORTLIST_MAX = 5;
  const USER_FIELDS = ['watched', 'shortlist', 'pinnedServiceId'];

  const stamp = (it) => Number(it && (it.updatedAt || it.addedAt)) || 0;
  const isValid = (it) => it && typeof it === 'object' && it.id != null;
  const provStamp = (it) => Math.max(Number(it && it.providerCheckedAt) || 0, Number(it && it.providers && it.providers.checkedAt) || 0);
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const hasProvPayload = (it) => isObj(it && it.providers) && (Array.isArray(it.providers.flat) || Array.isArray(it.providers.flatrate));

  function dedupeByTitle(list) {
    const best = new Map();
    for (const it of list) {
      if (it.tmdbId == null) continue;
      const k = `${it.type}:${it.tmdbId}`;
      const cur = best.get(k);
      if (!cur || stamp(it) > stamp(cur) || (stamp(it) === stamp(cur) && String(it.id) < String(cur.id))) best.set(k, it);
    }
    return list.filter(it => it.deleted || it.tmdbId == null || best.get(`${it.type}:${it.tmdbId}`) === it);
  }

  function normalizeShortlist(list) {
    const sl = list.filter(it => !it.deleted && it.shortlist != null).sort((a, b) => {
      const diff = (a.shortlist - b.shortlist) || (stamp(b) - stamp(a));
      if (diff !== 0) return diff;
      const sa = String(a.id), sb = String(b.id);
      return sa < sb ? -1 : (sa > sb ? 1 : 0);
    });
    let pos = 0;
    for (const it of sl) {
      if (it.watched || pos >= SHORTLIST_MAX) { it.shortlist = null; continue; }
      it.shortlist = pos++;
    }
    for (const it of list) if (it.deleted && it.shortlist != null) it.shortlist = null;
  }

  function mergeProv(w, o) {
    if (!w || w.deleted || !o || o.deleted) return w;
    const oc = provStamp(o);
    if (oc <= provStamp(w)) return w;
    if (!hasProvPayload(o)) {
      if (!isObj(w.providers)) return { ...w, providers: { flat: [], rent: [], buy: [], checkedAt: oc } };
      const np = { ...w.providers, checkedAt: oc };
      if (!('flatrate' in np)) {
        if (!Array.isArray(np.flat)) np.flat = [];
        if (!Array.isArray(np.rent)) np.rent = [];
        if (!Array.isArray(np.buy)) np.buy = [];
      }
      return { ...w, providers: np };
    }
    const next = { ...w, providers: { ...o.providers }, providerCheckedAt: oc };
    if (!w.watched && !w.pinnedServiceId && Array.isArray(o.providers.flat)) {
      const fl = o.providers.flat;
      if (fl.includes(w.serviceId)) next.serviceId = w.serviceId;
      else if (fl.length > 0) next.serviceId = fl[0];
      else if (w.serviceId != null) next.serviceId = o.serviceId != null ? o.serviceId : null;
    }
    return next;
  }

  function fieldStamp(it, f) {
    if (isObj(it && it.fieldUpdatedAt)) return Number(it.fieldUpdatedAt[f]) || Number(it.addedAt) || 0;
    return stamp(it);
  }

  function mergeLive(w, o) {
    if (!w || w.deleted || !o || o.deleted) return w;
    let next = w;
    for (const f of USER_FIELDS) {
      const oe = isObj(o.fieldUpdatedAt) ? (Number(o.fieldUpdatedAt[f]) || 0) : 0;
      if (oe <= 0 || oe <= fieldStamp(next, f)) continue;
      if (next === w) next = { ...w, ...(isObj(w.fieldUpdatedAt) ? { fieldUpdatedAt: { ...w.fieldUpdatedAt } } : {}) };
      if (f in o && o[f] !== undefined) next[f] = o[f]; else delete next[f];
      next.fieldUpdatedAt = { ...(next.fieldUpdatedAt || {}), [f]: oe };
    }
    if (next !== w) {
      if (next.watched) next.shortlist = null;
      if (!next.watched && next.pinnedServiceId) next.serviceId = next.pinnedServiceId;
      else if (!next.watched && w.pinnedServiceId && !next.pinnedServiceId) {
        const fl = isObj(next.providers) && Array.isArray(next.providers.flat) ? next.providers.flat : [];
        next.serviceId = fl.length > 0 ? fl[0] : (o.serviceId && o.serviceId !== w.pinnedServiceId ? o.serviceId : null);
      }
    }
    return mergeProv(next, o);
  }

  function mergeItems(local, remote, now) {
    const byId = new Map();
    for (const it of remote || []) if (isValid(it)) byId.set(String(it.id), it);
    for (const it of local || []) {
      if (!isValid(it)) continue;
      const r = byId.get(String(it.id));
      if (!r) byId.set(String(it.id), it);
      else if (stamp(it) > stamp(r)) byId.set(String(it.id), mergeLive(it, r));
      else byId.set(String(it.id), mergeLive(r, it));
    }
    const t = now == null ? Date.now() : now;
    let out = [];
    for (const it of byId.values()) {
      if (it.deleted && t - stamp(it) > TOMBSTONE_TTL_MS) continue;
      out.push({ ...it });
    }
    out = dedupeByTitle(out);
    normalizeShortlist(out);
    out.sort((a, b) => (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0));
    return out;
  }

  function splitItems(list) {
    const live = [], deleted = [];
    for (const it of list || []) (it && it.deleted ? deleted : live).push(it);
    return { live, deleted };
  }

  const makeTombstone = (item, now) => ({ ...item, deleted: true, shortlist: null, updatedAt: now == null ? Date.now() : now });

  function stableStringify(v) {
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.keys(v).filter(k => v[k] !== undefined).sort()
        .map(k => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v);
  }

  function sameState(a, b) {
    if ((a || []).length !== (b || []).length) return false;
    const m = new Map((b || []).map(it => [String(it.id), it]));
    for (const it of a || []) {
      const o = m.get(String(it.id));
      if (!o || stableStringify(o) !== stableStringify(it)) return false;
    }
    return true;
  }

  root.SyncMerge = { mergeItems, splitItems, makeTombstone, sameState, TOMBSTONE_TTL_MS };
})(typeof self !== 'undefined' ? self : globalThis);
