// POST /api/auth {w, msg, sig} — sign in with a wallet signature (a message, never a transaction),
// then check the $FUNDED balance live over RPC.
const L = require("./_lib");

module.exports = L.handle(async (req, res, body) => {
  if (req.method !== "POST") throw new L.HttpError(405, "POST only");
  const w = String(body.w || "").trim(), msg = String(body.msg || "");
  if (!L.isAddr(w)) throw new L.HttpError(400, "That is not a Solana wallet address.");
  const m = msg.match(/^Sign in to FUNDED\nWallet: ([1-9A-HJ-NP-Za-km-z]{32,44})\nIssued: (\d{13})\nThis signs a message only\. No transaction, no fee\.$/);
  if (!m || m[1] !== w) throw new L.HttpError(400, "Unexpected sign-in message.");
  if (Math.abs(L.now() - +m[2]) > 10 * 60 * 1000) throw new L.HttpError(400, "That signature is too old. Sign again.");
  if (!L.verifySig(w, msg, body.sig)) throw new L.HttpError(401, "The signature doesn't match this wallet.");
  let hold;
  try { hold = await L.holding(w); } catch (e){ hold = { on: true, amount: null, ok: false, error: "Couldn't check your balance right now." }; }
  res.setHeader("cache-control", "no-store");
  return { token: L.makeToken(w), w, hold, minHold: L.RULES.minHold };
});
