// POST /api/trade {token, side:"buy"|"sell", mint, sol?, frac?} — one paper fill at the live DexScreener price,
// with slippage from the pool's liquidity and the swap fee. The rules run before and after every fill.
const L = require("./_lib");

module.exports = L.handle(async (req, res, body) => {
  if (req.method !== "POST") throw new L.HttpError(405, "POST only");
  res.setHeader("cache-control", "no-store");
  const w = L.readToken(body.token);
  const side = body.side === "sell" ? "sell" : "buy", mint = String(body.mint || "").trim();
  if (!L.isAddr(mint)) throw new L.HttpError(400, "Paste a valid Solana token address.");
  if (L.CA() && mint === L.CA()) throw new L.HttpError(400, "$FUNDED itself can't be traded in the test.");
  const R = L.RULES;
  const P = L.pathFor(req);
  const cached = await L.load(false, P);
  const liveId = (cached.doc.w[w] || []).find(id => cached.doc.ch[id] && cached.doc.ch[id].st === "live");
  const held = liveId ? Object.keys(cached.doc.ch[liveId].pos) : [];
  const { px, solUsd } = await L.prices([mint, ...held]);

  const out = await L.mutate(doc => {
    const id = (doc.w[w] || []).find(i => doc.ch[i] && doc.ch[i].st === "live");
    if (!id) throw new L.HttpError(404, "You have no live challenge. Start one first.");
    const ch = doc.ch[id];
    L.mark(doc, ch, px, solUsd);
    if (ch.st !== "live") return { closed: true, ch };
    const p = px[mint], t = L.now();
    if (side === "buy"){
      const sol = +body.sol;
      if (!isFinite(sol) || sol < R.minTrade) throw new L.HttpError(400, `The smallest buy is ${R.minTrade} SOL.`);
      if (!p) throw new L.HttpError(400, "No live price for this coin on DexScreener or LaunchLab yet.");
      if (p.liq < R.minLiq) throw new L.HttpError(400, `${p.curve ? "Curve depth" : "Liquidity"} is $${Math.round(p.liq).toLocaleString("en-US")}. The rule is at least $${R.minLiq.toLocaleString("en-US")}.`);
      if (sol > ch.cash + 1e-9) throw new L.HttpError(400, `You have ${ch.cash.toFixed(2)} SOL in cash.`);
      const pos = ch.pos[mint] || { m: mint, q: 0, c: 0, sym: p.sym, name: p.name, img: p.img };
      const room = R.maxPos - pos.c;
      if (sol > room + 1e-9) throw new L.HttpError(400, `Max position is ${R.maxPos} SOL per coin. You can add ${Math.max(0, room).toFixed(2)} SOL more here.`);
      const f = L.fillBuy(sol, p, solUsd);
      pos.q += f.qty; pos.c = L.r4(pos.c + sol); pos.lp = f.spot; pos.ll = p.liq; pos.cv = !!p.curve; pos.lpAt = t;
      ch.pos[mint] = pos; ch.cash = L.r4(ch.cash - sol);
      ch.tr.push({ t, s: "b", m: mint, sym: p.sym, sol: L.r4(sol), q: f.qty, px: f.avg, imp: L.r4(f.impact) });
    } else {
      const pos = ch.pos[mint];
      if (!pos) throw new L.HttpError(400, "You don't hold this coin.");
      const frac = Math.min(1, Math.max(0, +body.frac || 1));
      if (frac <= 0) throw new L.HttpError(400, "Pick how much to sell.");
      const q = frac >= 0.999 ? pos.q : pos.q * frac;
      const fresh = p || (pos.lp && t - (pos.lpAt || 0) < 30 * 60 * 1000 ? { usd: pos.lp * solUsd, liq: pos.ll, curve: pos.cv } : null);
      const f = fresh ? L.fillSell(q, fresh, solUsd) : { sol: 0, spot: 0, impact: 100 };
      const cost = frac >= 0.999 ? pos.c : pos.c * frac;
      ch.cash = L.r4(ch.cash + f.sol);
      ch.tr.push({ t, s: "s", m: mint, sym: pos.sym, sol: L.r4(f.sol), q, px: f.spot, imp: L.r4(f.impact), pnl: L.r4(f.sol - cost) });
      if (frac >= 0.999) delete ch.pos[mint]; else { pos.q -= q; pos.c = L.r4(pos.c - cost); }
    }
    if (ch.tr.length > 400) ch.tr.splice(0, ch.tr.length - 400);
    ch.n++; ch.v = (ch.v || 0) + 1;
    L.mark(doc, ch, px, solUsd, true);
    return { ch };
  }, P);
  return { current: L.detail(out.ch, px, solUsd), closed: !!out.closed || out.ch.st !== "live" };
});
