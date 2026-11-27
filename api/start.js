// POST /api/start {token} — starts a 7-day challenge: 10 SOL paper. Holding $FUNDED is checked live first.
const crypto = require("crypto");
const L = require("./_lib");

module.exports = L.handle(async (req, res, body) => {
  if (req.method !== "POST") throw new L.HttpError(405, "POST only");
  res.setHeader("cache-control", "no-store");
  const w = L.readToken(body.token);
  const hold = await L.holding(w).catch(() => null);
  if (!hold) throw new L.HttpError(503, "Couldn't check your $FUNDED balance right now. Try again in a moment.");
  if (!hold.ok) throw new L.HttpError(403, `Hold at least ${L.RULES.minHold.toLocaleString("en-US")} $FUNDED to start. This wallet holds ${(hold.amount || 0).toLocaleString("en-US")}.`);
  const ch = await L.mutate(doc => {
    const ids = doc.w[w] || [];
    const live = ids.map(id => doc.ch[id]).find(c => c && c.st === "live");
    if (live) return live;
    const t = L.now(), id = t.toString(36) + crypto.randomBytes(3).toString("hex");
    const c = { id, w, at: t, end: t + L.RULES.days * L.DAY, st: "live", cash: L.RULES.start, pos: {}, tr: [], eq: [[t, L.RULES.start]], lo: L.RULES.start, hi: L.RULES.start, eqNow: L.RULES.start, n: 0, v: 1 };
    doc.ch[id] = c; doc.w[w] = ids.concat(id); doc.stats.started++;
    return c;
  }, L.pathFor(req));
  return { current: L.detail(ch, {}, 150), hold };
});
