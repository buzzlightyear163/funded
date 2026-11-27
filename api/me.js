// GET /api/me?w=WALLET — one trader: the live run in full (marked to market) and every past run.
const L = require("./_lib");

module.exports = L.handle(async (req, res) => {
  const w = String(req.query.w || "").trim();
  if (!L.isAddr(w)) throw new L.HttpError(400, "That is not a Solana wallet address.");
  const base = { w, rules: L.publicRules(), storage: L.hasStore() };
  if (!L.hasStore()) return Object.assign(base, { current: null, history: [], stats: { runs: 0, passed: 0, failed: 0, best: null } });
  const P = L.pathFor(req);
  const cached = await L.load(!!req.query.fresh, P);
  const ids = cached.doc.w[w] || [];
  const liveId = ids.find(id => cached.doc.ch[id] && cached.doc.ch[id].st === "live");
  let doc = cached.doc, px = {}, solUsd = 150;
  if (liveId){
    ({ px, solUsd } = await L.prices(Object.keys(doc.ch[liveId].pos)));
    doc = structuredClone(cached.doc);
    if (L.mark(doc, doc.ch[liveId], px, solUsd)){
      try { doc = await L.mutate(d => { L.mark(d, d.ch[liveId], px, solUsd); return d; }, P); } catch (e){}
    }
  }
  const runs = ids.map(id => doc.ch[id]).filter(Boolean);
  const cur = runs.find(c => c.st === "live") || null;
  const done = runs.filter(c => c.st !== "live").sort((a, b) => b.done - a.done);
  const last = done[0] && L.now() - done[0].done < 6 * 3600e3 ? L.detail(done[0], px, solUsd) : null;
  res.setHeader("cache-control", "s-maxage=4, stale-while-revalidate=10");
  return Object.assign(base, {
    current: cur ? L.detail(cur, px, solUsd) : null,
    last,
    history: done.map(L.summary),
    stats: { runs: runs.length, passed: done.filter(c => c.st === "pass").length, failed: done.filter(c => c.st === "fail").length, best: runs.length ? Math.max(...runs.map(c => L.summary(c).pnl)) : null }
  });
});
