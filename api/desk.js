// GET /api/desk — the live desk: leaderboard, latest verdicts, the top run in full, totals and the treasury.
// Every call marks all live challenges to market and applies the rules; it only writes when a verdict lands
// or an hourly equity point is due. ?cron=1 is the daily safety run from vercel.json.
const L = require("./_lib");

module.exports = L.handle(async (req, res) => {
  const base = { at: L.now(), rules: L.publicRules(), ca: L.CA() || null, holderCheck: L.isAddr(L.CA()), storage: L.hasStore() };
  if (!L.hasStore()){
    res.setHeader("cache-control", "s-maxage=30, stale-while-revalidate=60");
    const { solUsd } = await L.prices([]);
    return Object.assign(base, { stats: { started: 0, passed: 0, failed: 0 }, live: [], verdicts: [], top: null, solUsd, treasury: await L.treasury(solUsd) });
  }
  const cron = !!req.query.cron;
  const P = L.pathFor(req);
  const cached = await L.load(cron, P);
  const mintsOf = doc => [...new Set(Object.values(doc.ch).filter(c => c.st === "live").flatMap(c => Object.keys(c.pos)))];
  const { px, solUsd } = await L.prices(mintsOf(cached.doc));

  // dry run on a copy: does anything need saving?
  let doc = structuredClone(cached.doc), dirty = false;
  Object.values(doc.ch).forEach(c => { if (L.mark(doc, c, px, solUsd)) dirty = true; });
  if (dirty){
    try { doc = await L.mutate(d => { Object.values(d.ch).forEach(c => L.mark(d, c, px, solUsd)); return d; }, P); }
    catch (e){ /* someone else is writing: show the dry run */ }
  }
  const all = Object.values(doc.ch);
  const live = all.filter(c => c.st === "live").map(L.summary).sort((a, b) => b.pnl - a.pnl);
  const verdicts = all.filter(c => c.st !== "live").map(L.summary).sort((a, b) => b.done - a.done).slice(0, 40);
  const topCh = live[0] ? doc.ch[live[0].id] : null;
  res.setHeader("cache-control", "s-maxage=15, stale-while-revalidate=30");
  return Object.assign(base, {
    stats: Object.assign({ live: live.length }, doc.stats),
    live: live.slice(0, 60), verdicts,
    top: topCh ? L.detail(topCh, px, solUsd) : null,
    solUsd, treasury: await L.treasury(solUsd)
  });
});
