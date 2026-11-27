// FUNDED · shared server code for the desk: rules, storage, prices, paper fills, the rule engine, sign-in.
// Every challenge lives in one private Vercel Blob document (desk/desk.json), written with ETag checks so two
// requests can never overwrite each other. Prices come from DexScreener; the server always fetches its own
// price for a fill, the browser never sends one.
const crypto = require("crypto");
const fs = require("fs");

/* ===== the rules (keep in sync with CONFIG.rules in index.html) ===== */
const RULES = {
  start: 10,        // paper SOL every challenge starts with
  target: 20,       // % gain that passes the test
  floor: 10,        // % loss from the start that fails it (fixed floor, not trailing)
  days: 7,          // length of the test
  maxPos: 2,        // max SOL in one coin (cost basis)
  minTrade: 0.05,   // smallest buy in SOL
  minLiq: 10000,    // min liquidity in USD to trade a coin (on a LaunchLab curve: the curve's depth ≈ market cap)
  fee: 1,           // simulated swap fee in % on every fill
  minHold: 1,       // $FUNDED tokens a wallet must hold to start (checked live over RPC)
  split: 80         // larp: trader keeps this % of a funded wallet's profit, the rest buys $FUNDED
};
const DAY = 864e5;
const TARGET = RULES.start * (1 + RULES.target / 100);
const FLOOR = RULES.start * (1 - RULES.floor / 100);
const SAMPLE_MS = 60 * 60 * 1000;        // equity point on the curve at least every hour while anyone looks
const WSOL = "So11111111111111111111111111111111111111112";
const LAUNCHLAB = "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj";

const CA = () => (process.env.TOKEN_CA || "").trim();
const RPC = () => {
  const r = (process.env.RPC_URL || "").trim();
  if (r) return r;
  const k = (process.env.HELIUS_API_KEY || process.env.HELIUS_KEY || "").trim();
  return k ? `https://mainnet.helius-rpc.com/?api-key=${k}` : "https://api.mainnet-beta.solana.com";
};

class HttpError extends Error { constructor(status, msg){ super(msg); this.status = status; } }

/* ===== tiny helpers ===== */
const now = () => Date.now();
const r4 = v => Math.round(v * 1e4) / 1e4;
const isAddr = s => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s || ""));
async function getJSON(url, opt = {}, ms = 8000){
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, Object.assign({ signal: c.signal }, opt)); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function rpc(method, params){
  const j = await getJSON(RPC(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

/* ===== storage: one private blob, ETag-checked writes ===== */
const PATH = "desk/desk.json";
// ?sandbox=1 uses a separate document, so the live site can be tested without touching the real desk.
const pathFor = req => (req && req.query && req.query.sandbox === "1") ? "sandbox/desk.json" : PATH;
const LOCAL = process.env.FUNDED_LOCAL_STORE || "";   // local tests only: a JSON file instead of Blob
const hasStore = () => !!(LOCAL || process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
const empty = () => ({ v: 1, seq: 0, ch: {}, w: {}, stats: { started: 0, passed: 0, failed: 0 } });
const MEM = {};
async function load(fresh, path = PATH){
  if (!hasStore()) throw new HttpError(503, "The desk opens when storage is connected.");
  const m = MEM[path];
  if (!fresh && m && now() - m.at < 20000) return m;
  const file = LOCAL && (path === PATH ? LOCAL : LOCAL.replace(/\.json$/, ".sandbox.json"));
  if (LOCAL){
    const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    return (MEM[path] = { doc: doc || empty(), etag: doc ? String(doc.seq) : null, at: now() });
  }
  const { get } = require("@vercel/blob");
  const r = await get(path, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return (MEM[path] = { doc: empty(), etag: null, at: now() });
  const doc = JSON.parse(await new Response(r.stream).text());
  // The CDN can hand back a weak ETag (W/"…") for a compressed read; the write check wants the strong one.
  const etag = String(r.blob.etag || "").replace(/^W\//, "") || null;
  return (MEM[path] = { doc, etag, at: now() });
}
async function save(doc, etag, path = PATH){
  doc.seq = (doc.seq || 0) + 1; doc.at = now();
  if (LOCAL){
    const file = path === PATH ? LOCAL : LOCAL.replace(/\.json$/, ".sandbox.json");
    const cur = fs.existsSync(file) ? String(JSON.parse(fs.readFileSync(file, "utf8")).seq) : null;
    if (cur !== etag){ const e = new Error("precondition"); e.conflict = true; throw e; }
    fs.writeFileSync(file, JSON.stringify(doc));
    MEM[path] = { doc, etag: String(doc.seq), at: now() };
    return;
  }
  const { put } = require("@vercel/blob");
  const opts = { access: "private", contentType: "application/json", addRandomSuffix: false, cacheControlMaxAge: 60 };
  if (etag){ opts.allowOverwrite = true; opts.ifMatch = etag; } else opts.allowOverwrite = false;
  try {
    const r = await put(path, JSON.stringify(doc), opts);
    MEM[path] = { doc, etag: r.etag || null, at: r.etag ? now() : 0 };
  } catch (e){
    if (/precondition|already exists|BlobPreconditionFailed/i.test((e && (e.name + " " + e.message)) || "")) e.conflict = true;
    throw e;
  }
}
// Read fresh, change, write with the ETag. Retries if another request wrote in between.
async function mutate(fn, path = PATH){
  let last = "";
  for (let i = 0; i < 5; i++){
    const { doc, etag } = await load(true, path);
    const out = await fn(doc);
    if (out && out.noWrite) return out;
    try { await save(doc, etag, path); return out; }
    catch (e){ if (!e.conflict) throw e; last = `${e.name}: ${e.message} (etag ${etag})`; await new Promise(r => setTimeout(r, 80 + Math.random() * 220)); }
  }
  console.error("desk write conflict", path, last);
  throw new HttpError(409, "The desk is busy. Try again." + (path !== PATH ? " " + last : ""));
}

/* ===== prices (DexScreener) ===== */
const PX = new Map(); let SOL = { usd: null, at: 0 };
async function prices(mints){
  const want = [...new Set(mints.filter(isAddr))].filter(m => !PX.has(m) || now() - PX.get(m).at > 15000);
  if (process.env.FUNDED_MOCK_PRICES){ // local tests only
    const mock = JSON.parse(fs.readFileSync(process.env.FUNDED_MOCK_PRICES, "utf8"));
    SOL = { usd: mock.sol || 150, at: now() };
    want.forEach(m => PX.set(m, mock[m] ? Object.assign({ mint: m, at: now() }, mock[m]) : { mint: m, missing: true, at: now() }));
  } else {
    for (let i = 0; i < want.length; i += 30){
      const chunk = want.slice(i, i + 30), best = new Map();
      try {
        const j = await getJSON(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(",")}`);
        (Array.isArray(j) ? j : []).forEach(p => {
          const m = p.baseToken && p.baseToken.address, liq = (p.liquidity && p.liquidity.usd) || 0;
          if (p.quoteToken && p.quoteToken.address === WSOL && +p.priceNative > 0 && liq > 25000) SOL = { usd: +p.priceUsd / +p.priceNative, at: now() };
          if (!m || !chunk.includes(m)) return;
          const cur = best.get(m);
          if (!cur || liq > cur.liq) best.set(m, { mint: m, usd: +p.priceUsd || 0, liq, sym: String(p.baseToken.symbol || "").replace(/^\$/, ""), name: String(p.baseToken.name || "").trim(), img: (p.info && p.info.imageUrl) || null, mcap: p.marketCap || p.fdv || null, at: now() });
        });
        chunk.forEach(m => PX.set(m, best.get(m) || { mint: m, missing: true, at: now() }));
      } catch (e){ /* keep the last prices we had */ }
    }
    // Coins still on a LaunchLab bonding curve (or not on DexScreener yet): price from Raydium's LaunchLab API.
    // The curve is the pool; its depth is about the coin's market cap (the curve's virtual SOL reserve).
    const missing = want.filter(m => { const p = PX.get(m); return !p || p.missing; });
    for (let i = 0; i < missing.length; i += 50){
      const chunk = missing.slice(i, i + 50);
      try {
        const j = await getJSON(`https://launch-mint-v1.raydium.io/get/by/mints?ids=${chunk.join(",")}`);
        ((j && j.data && j.data.rows) || []).forEach(r => {
          const mc = +r.marketCap || 0, sup = +r.supply || 0;
          if (!r.mint || !(mc > 0) || !(sup > 0)) return;
          PX.set(r.mint, { mint: r.mint, usd: mc / sup, liq: mc, curve: true, sym: String(r.symbol || "").replace(/^\$/, ""), name: String(r.name || "").trim(), img: r.imgUrl || null, mcap: mc, at: now() });
        });
      } catch (e){}
    }
    if (!SOL.usd || now() - SOL.at > 120000){
      try {
        const j = await getJSON(`https://api.dexscreener.com/tokens/v1/solana/${WSOL}`); let b = 0;
        (Array.isArray(j) ? j : []).forEach(p => { const l = (p.liquidity && p.liquidity.usd) || 0; if (p.baseToken.address === WSOL && /USD/.test(p.quoteToken.symbol) && l > b){ b = l; SOL = { usd: +p.priceUsd, at: now() }; } });
      } catch (e){}
    }
  }
  const out = {};
  mints.forEach(m => { const p = PX.get(m); if (p && !p.missing && p.usd > 0) out[m] = p; });
  return { px: out, solUsd: SOL.usd || 150 };
}

/* ===== paper fills: constant-product pool built from the pool's liquidity, plus the swap fee ===== */
// Buying spends SOL into the SOL side (reserve Y = half the liquidity, in SOL): avg price = spot * (1 + in / Y).
// Selling q SOL worth of tokens at spot returns Y*q/(Y+q). Equity always uses the sell value, so a position
// counts at what it would really fetch, slippage included.
// A DEX pool holds half its liquidity on the SOL side; a bonding curve's depth is its whole virtual reserve.
const reserveSol = (p, solUsd) => Math.max(0.5, (p.curve ? p.liq : p.liq / 2) / solUsd);
function fillBuy(sol, p, solUsd){
  const spot = p.usd / solUsd, Y = reserveSol(p, solUsd), net = sol * (1 - RULES.fee / 100);
  const avg = spot * (1 + net / Y);
  return { qty: net / avg, avg, spot, impact: (avg / spot - 1) * 100 };
}
function fillSell(qty, p, solUsd){
  const spot = p.usd / solUsd, Y = reserveSol(p, solUsd), q = qty * spot;
  const out = Y * q / (Y + q) * (1 - RULES.fee / 100);
  return { sol: out, spot, impact: q > 0 ? (1 - out / q) * 100 : 0 };
}
// Value of a position: live price if we have it, otherwise the last price we saw for it.
// A coin with no price for 30+ minutes (pulled or rugged) counts as zero, so a dead coin can't hold equity up.
function posValue(pos, px, solUsd){
  const fresh = px[pos.m], old = pos.lp && now() - (pos.lpAt || 0) < 30 * 60 * 1000;
  const p = fresh || (old ? { usd: pos.lp * solUsd, liq: pos.ll || 0, curve: pos.cv } : null);
  if (!p) return { val: 0, spot: 0, stale: true };
  const f = fillSell(pos.q, p, solUsd);
  return { val: f.sol, spot: f.spot, stale: !px[pos.m] };
}

/* ===== the rule engine ===== */
function equityOf(ch, px, solUsd){
  let eq = ch.cash;
  Object.values(ch.pos).forEach(pos => {
    const v = posValue(pos, px, solUsd); eq += v.val;
    if (px[pos.m]){ pos.lp = px[pos.m].usd / solUsd; pos.ll = px[pos.m].liq; pos.cv = !!px[pos.m].curve; pos.lpAt = now(); }
  });
  return eq;
}
// Marks one live challenge to market and applies the rules. Returns true if anything worth saving changed.
function mark(doc, ch, px, solUsd, force){
  if (ch.st !== "live") return false;
  const t = now(), eq = equityOf(ch, px, solUsd);
  let changed = false;
  ch.eqNow = r4(eq); ch.markAt = t;
  if (eq < ch.lo){ ch.lo = r4(eq); changed = true; }
  if (eq > ch.hi){ ch.hi = r4(eq); }
  const last = ch.eq[ch.eq.length - 1];
  if (force || !last || t - last[0] >= SAMPLE_MS){ ch.eq.push([t, r4(eq)]); if (ch.eq.length > 400) ch.eq.splice(1, 1); changed = true; }
  let verdict = null;
  if (eq <= FLOOR) verdict = ["fail", `Hit the −${RULES.floor}% floor`];
  else if (eq >= TARGET) verdict = ["pass", `Hit +${RULES.target}%`];
  else if (t >= ch.end) verdict = ["fail", `Time ran out at ${pctTxt(eq)}`];
  if (verdict){ close(doc, ch, verdict[0], verdict[1], eq, t); changed = true; }
  return changed;
}
function close(doc, ch, st, why, eq, t){
  ch.st = st; ch.why = why; ch.done = t; ch.eqNow = r4(eq);
  const lastPt = ch.eq[ch.eq.length - 1];
  if (!lastPt || lastPt[0] !== t) ch.eq.push([t, r4(eq)]);
  if (st === "pass") doc.stats.passed++; else doc.stats.failed++;
}
const pctTxt = eq => { const p = (eq / RULES.start - 1) * 100; return (p >= 0 ? "+" : "−") + Math.abs(p).toFixed(1) + "%"; };

/* ===== views sent to the browser ===== */
function summary(ch){
  const eq = ch.eqNow != null ? ch.eqNow : ch.cash;
  return { id: ch.id, w: ch.w, at: ch.at, end: ch.end, st: ch.st, why: ch.why || null, done: ch.done || null, eq, pnl: r4((eq / RULES.start - 1) * 100), lo: ch.lo, n: ch.n, open: Object.keys(ch.pos).length };
}
function detail(ch, px, solUsd){
  const pos = Object.values(ch.pos).map(p => {
    const v = posValue(p, px, solUsd);
    return { m: p.m, sym: p.sym, name: p.name, img: p.img, q: p.q, c: r4(p.c), val: r4(v.val), px: v.spot, liq: px[p.m] ? px[p.m].liq : p.ll || 0, pnl: p.c > 0 ? r4((v.val / p.c - 1) * 100) : 0, stale: v.stale };
  }).sort((a, b) => b.val - a.val);
  return Object.assign(summary(ch), { cash: r4(ch.cash), hi: ch.hi, eqs: ch.eq, pos, tr: ch.tr.slice(-40).reverse(), v: ch.v || 0 });
}
function publicRules(){ return Object.assign({}, RULES, { targetSol: TARGET, floorSol: FLOOR }); }

/* ===== sign-in: the wallet signs a message, no transaction ===== */
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(s){
  let n = 0n; for (const c of s){ const i = B58.indexOf(c); if (i < 0) throw new HttpError(400, "Bad address"); n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, "hex");
  let lead = 0; for (const c of s){ if (c === "1") lead++; else break; }
  return Buffer.concat([Buffer.alloc(lead), body]);
}
function verifySig(wallet, msg, sigB64){
  const pub = b58(wallet); if (pub.length !== 32) throw new HttpError(400, "Bad wallet");
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]), format: "der", type: "spki" });
  const sig = Buffer.from(String(sigB64 || ""), "base64");
  if (sig.length !== 64) throw new HttpError(400, "Bad signature");
  return crypto.verify(null, Buffer.from(msg, "utf8"), key, sig);
}
const SECRET = () => process.env.FUNDED_SECRET || process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID || "funded-local-dev";
function makeToken(w){ const exp = now() + DAY; const body = `${w}.${exp}`; return body + "." + crypto.createHmac("sha256", SECRET()).update(body).digest("base64url"); }
function readToken(tok){
  const [w, exp, mac] = String(tok || "").split(".");
  if (!w || !exp || !mac) throw new HttpError(401, "Sign in again.");
  const good = crypto.createHmac("sha256", SECRET()).update(`${w}.${exp}`).digest("base64url");
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) throw new HttpError(401, "Sign in again.");
  if (+exp < now()) throw new HttpError(401, "Your sign-in expired. Sign in again.");
  return w;
}

/* ===== holder check: how much $FUNDED the wallet holds, live over RPC ===== */
async function holding(w){
  const ca = CA();
  if (!isAddr(ca)) return { on: false, amount: null, ok: true };
  const r = await rpc("getTokenAccountsByOwner", [w, { mint: ca }, { encoding: "jsonParsed", commitment: "confirmed" }]);
  const amount = (r && r.value || []).reduce((a, x) => a + (+(((x.account || {}).data || {}).parsed || {}).info?.tokenAmount?.uiAmount || 0), 0);
  return { on: true, amount, ok: amount >= RULES.minHold };
}

/* ===== treasury: unclaimed LaunchLab platform fees + the treasury wallet ===== */
let TRE = null;
async function treasury(solUsd){
  if (TRE && now() - TRE.at < 60000) return TRE.v;
  let platformId = (process.env.PLATFORM_ID || "").trim();
  const admin = (process.env.PLATFORM_ADMIN || "").trim(), wallet = (process.env.TREASURY || admin).trim();
  let v = { on: false, platformId: null, wallet: wallet || null, unclaimedSol: null, walletSol: null, totalSol: null };
  try {
    if (platformId || admin){
      const { PublicKey } = require("@solana/web3.js");
      const prog = new PublicKey(LAUNCHLAB);
      if (!platformId) platformId = PublicKey.findProgramAddressSync([Buffer.from("platform_config"), new PublicKey(admin).toBuffer()], prog)[0].toBase58();
      const vault = PublicKey.findProgramAddressSync([new PublicKey(platformId).toBuffer(), new PublicKey(WSOL).toBuffer()], prog)[0].toBase58();
      const [vb, wb] = await Promise.all([
        rpc("getTokenAccountBalance", [vault]).catch(() => null),
        wallet ? rpc("getBalance", [wallet]).catch(() => null) : null
      ]);
      const un = vb && vb.value ? +vb.value.uiAmount || 0 : 0, ws = wb && wb.value != null ? wb.value / 1e9 : 0;
      v = { on: true, platformId, wallet: wallet || null, vault, unclaimedSol: r4(un), walletSol: r4(ws), totalSol: r4(un + ws), usd: solUsd ? Math.round((un + ws) * solUsd) : null };
    }
  } catch (e){ v.error = "Could not read the treasury right now."; }
  TRE = { at: now(), v };
  return v;
}

/* ===== http ===== */
function handle(fn){
  return async (req, res) => {
    res.setHeader("content-type", "application/json; charset=utf-8");
    try {
      let body = req.body;
      if (typeof body === "string"){ try { body = JSON.parse(body); } catch (e){ body = {}; } }
      const out = await fn(req, res, body || {});
      if (!res.headersSent) res.status(200).send(JSON.stringify(out));
    } catch (e){
      const st = e.status || 500;
      if (st === 500) console.error(e);
      res.setHeader("cache-control", "no-store");
      res.status(st).send(JSON.stringify({ error: st === 500 ? "Something went wrong on the desk. Try again." : e.message, storage: hasStore() }));
    }
  };
}

module.exports = { pathFor, RULES, TARGET, FLOOR, DAY, HttpError, now, r4, isAddr, CA, hasStore, load, mutate, prices, fillBuy, fillSell, posValue, equityOf, mark, close, summary, detail, publicRules, verifySig, makeToken, readToken, holding, treasury, handle, pctTxt };
