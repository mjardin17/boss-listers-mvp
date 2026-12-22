"use strict";
// In-memory stand-in for the slice of the Supabase query builder the eBay finance code uses.
// Tests only: filters are applied in order, range/limit slice, upsert honours onConflict, and
// update returns the rows it changed. or() is not evaluated, so tests give it in-window rows only.
function fakeSupabase(tables = {}) {
  const writes = [];
  const store = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  function from(name) {
    const st = { filters: [], range: null, limit: null, op: "select", payload: null, conflict: null, ignoreDuplicates: false, single: false };
    const matching = () => (store[name] || []).filter((r) => st.filters.every((f) => f(r)));
    const exec = () => {
      if (st.op === "upsert") {
        const keys = (st.conflict || "").split(",").filter(Boolean);
        const rows = Array.isArray(st.payload) ? st.payload : [st.payload];
        store[name] = store[name] || [];
        for (const row of rows) {
          const hit = keys.length ? store[name].find((r) => keys.every((k) => String(r[k]) === String(row[k]))) : null;
          if (hit && st.ignoreDuplicates) continue;
          if (hit) Object.assign(hit, row);
          else store[name].push({ ...row });
        }
        writes.push({ table: name, rows: rows.length });
        return { data: null, error: null };
      }
      if (st.op === "update") {
        const hits = matching();
        for (const r of hits) Object.assign(r, st.payload);
        return { data: hits.map((r) => ({ ...r })), error: null };
      }
      let rows = matching();
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      if (st.limit != null) rows = rows.slice(0, st.limit);
      if (st.single) return { data: rows[0] || null, error: null };
      return { data: rows.map((r) => ({ ...r })), error: null };
    };
    const b = {
      select() { return b; },
      eq(c, v) { st.filters.push((r) => String(r[c]) === String(v)); return b; },
      neq(c, v) { st.filters.push((r) => String(r[c]) !== String(v)); return b; },
      gte(c, v) { st.filters.push((r) => r[c] != null && String(r[c]) >= String(v)); return b; },
      in(c, vals) { st.filters.push((r) => vals.includes(r[c])); return b; },
      // Not filtered: the test data only holds rows that the real `or(...)` window would keep.
      or() { return b; },
      order() { return b; },
      range(from, to) { st.range = [from, to]; return b; },
      limit(n) { st.limit = n; return b; },
      upsert(payload, opts = {}) { st.op = "upsert"; st.payload = payload; st.conflict = opts.onConflict; st.ignoreDuplicates = Boolean(opts.ignoreDuplicates); return b; },
      update(payload) { st.op = "update"; st.payload = payload; return b; },
      maybeSingle() { st.single = true; return b; },
      then(resolve, reject) { try { return Promise.resolve(exec()).then(resolve, reject); } catch (e) { return Promise.reject(e).then(resolve, reject); } },
    };
    return b;
  }
  return { from, writes, rows: (name) => store[name] || [] };
}
module.exports = { fakeSupabase };
