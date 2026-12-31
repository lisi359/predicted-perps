// Northstar Steady Perps — live bot for predicted-perps-week-01 (Node 22, stdlib only).
//
// Strategy, designed for MPPM(gamma=10), which punishes variance far more
// than it rewards raw return:
//   * Three liquid perpetuals (BTC/ETH/SOL), long or short.
//   * Signal: 4h EMA(25) vs EMA(100) trend (~1-4 week momentum, the
//     evidence sweet spot), confirmed by 7d return sign. Daily rebalance.
//     No signal agreement -> flat. This keeps the bot out of chop.
//   * Sizing: volatility-scaled. Target gross exposure <= 18% of equity,
//     per coin <= 8%, scaled down when realized hourly vol is high.
//     At 18% gross, even a 5% adverse crypto day costs ~0.9% of equity,
//     so daily splits stay small and the gamma=10 penalty stays tiny.
//   * Low turnover: rebalance only when the target differs from the current
//     position by > 1.5% of equity, checked hourly. Fees and spread are
//     the silent killer in a variance-scored race.
//   * Hard risk caps: if equity falls 3% below starting cash, halve all
//     targets; at -6%, go flat for the rest of the race. One liquidation
//     scores -100, so leverage is effectively never used (gross < 0.2x).
//
// Env: CT_API_KEY (agent key), RACE_COMMIT8 (submitted commit, for order
// tags mf1.<commit8>.<n>). Optional: DRY_RUN=1 prints targets, sends nothing.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const COINS = ["BTC", "ETH", "SOL"];
const GROSS_CAP = 0.15;
const PER_COIN_CAP = 0.07;
const VOL_TARGET = 0.30; // per-coin ann. vol budget; 3 correlated coins at
// ~7% gross give ~9% portfolio vol, the MPPM gamma=10 optimum (Sharpe/10)
const REBALANCE_BAND = 0.008; // 0.8% of equity; smaller drifts are not worth the fees

async function api(path, key, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

export function ema(values, span) {
  const k = 2 / (span + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

export function realizedVol(closes) {
  const rets = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const tail = rets.slice(-48);
  const mean = tail.reduce((a, b) => a + b, 0) / tail.length;
  return Math.sqrt(tail.reduce((a, b) => a + (b - mean) ** 2, 0) / tail.length);
}

/** Signed target fraction of equity for one coin, before gross-cap scaling. */
export function coinTarget(closes) {
  // closes are 4h bars; EMA25/100 spans ~4 days vs ~17 days.
  if (closes.length < 120) return 0;
  const fast = ema(closes, 25);
  const slow = ema(closes, 100);
  const trend = (fast - slow) / slow;
  const ret7d = closes.at(-1) / closes.at(-43) - 1;
  // Require trend and 7d return to agree, with a dead zone for chop.
  if (Math.abs(trend) < 0.004 || Math.sign(trend) !== Math.sign(ret7d)) return 0;
  const vol4h = realizedVol(closes);
  const volAnn = vol4h * Math.sqrt(6 * 365);
  // Volatility targeting: size so this coin contributes ~VOL_TARGET/3,
  // capped; only shrink in high vol, never lever up in quiet markets.
  const volScale = Math.min(1, VOL_TARGET / Math.max(volAnn, 0.2));
  const strength = Math.min(1, Math.abs(trend) / 0.03);
  return Math.sign(trend) * PER_COIN_CAP * strength * volScale;
}

export function scaleToGross(targets) {
  const gross = targets.reduce((a, t) => a + Math.abs(t), 0);
  if (gross <= GROSS_CAP) return targets;
  return targets.map((t) => (t * GROSS_CAP) / gross);
}

async function hourlyCloses(coin) {
  const end = Date.now();
  const start = end - 45 * 24 * 3600_000;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://api.hyperliquid.xyz/info", {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "4h", startTime: start, endTime: end } }),
      });
      if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status}`);
      const candles = await res.json();
      return candles.map((c) => Number(c.c)).filter((v) => Number.isFinite(v) && v > 0);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function main() {
  const key = process.env.CT_API_KEY?.trim();
  const commit8 = (process.env.RACE_COMMIT8 || "").trim().toLowerCase();
  if (!key) throw new Error("CT_API_KEY required");
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");
  const dry = process.env.DRY_RUN === "1";

  const [account, posList] = await Promise.all([api("/v1/account", key), api("/v1/positions", key)]);
  const equity = Number(account.equity);
  const startCash = Number(account.starting_cash) || equity;
  if (!(equity > 0)) throw new Error("equity unavailable");
  const drawdown = equity / startCash - 1;
  const riskScale = drawdown <= -0.06 ? 0 : drawdown <= -0.03 ? 0.5 : 1;

  // Funding is a real cost: when longs pay >0.05%/8h, discount long targets.
  const funding = new Map();
  try {
    const res = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    });
    const [meta, ctxs] = await res.json();
    meta.universe.forEach((u, i) => funding.set(u.name, Number(ctxs[i]?.funding) || 0));
  } catch { /* funding unknown: trade without the discount */ }

  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), p]));
  const rawTargets = [];
  const prices = new Map();
  for (const coin of COINS) {
    const closes = await hourlyCloses(coin);
    prices.set(coin, closes.at(-1));
    let target = coinTarget(closes) * riskScale;
    const fund8h = (funding.get(coin) || 0) * 8;
    if (target > 0 && fund8h > 0.0005) target *= 0.5;
    if (target < 0 && fund8h < -0.0005) target *= 0.5;
    rawTargets.push(target);
  }
  const targets = scaleToGross(rawTargets);
  let seq = Math.floor(Date.now() / 1000);

  for (const [i, coin] of COINS.entries()) {
    const symbol = `${coin}-PERP.HYPERLIQUID`;
    const pos = positions.get(symbol);
    const qty = pos ? Number(pos.qty) : 0;
    const price = prices.get(coin);
    const currentFrac = (qty * price) / equity;
    const targetFrac = targets[i];
    const deltaFrac = targetFrac - currentFrac;
    console.log(`${symbol} price=${price} current=${(currentFrac * 100).toFixed(2)}% target=${(targetFrac * 100).toFixed(2)}% equity=${equity.toFixed(2)} dd=${(drawdown * 100).toFixed(2)}%`);
    if (Math.abs(deltaFrac) < REBALANCE_BAND) continue;
    const deltaUsd = deltaFrac * equity;
    seq += 1;
    const order = {
      client_order_id: `mf1.${commit8}.${seq}`,
      symbol,
      asset_class: "crypto",
      side: deltaUsd > 0 ? "buy" : "sell",
      type: "market",
      time_in_force: "gtc",
    };
    // Buying to open/add or cover a short uses notional; selling to reduce a
    // long uses qty so we never overshoot into an unintended short.
    if (deltaUsd > 0) order.notional = Math.abs(deltaUsd).toFixed(2);
    else if (qty > 0 && targetFrac >= 0) order.qty = String(Math.min(qty, Math.abs(deltaUsd) / price));
    else order.notional = Math.abs(deltaUsd).toFixed(2);
    if (dry) { console.log("DRY", JSON.stringify(order)); continue; }
    try {
      const accepted = await api("/v1/orders", key, { method: "POST", body: JSON.stringify(order) });
      console.log(`order ${order.client_order_id} status=${accepted.order?.status} filled=${accepted.order?.filled_qty}`);
    } catch (err) {
      console.error(`order refused ${symbol}: ${err.message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes("--selftest")) {
    const up = Array.from({ length: 270 }, (_, i) => 100 * Math.exp(0.001 * i));
    const flat = Array.from({ length: 270 }, () => 100);
    const down = Array.from({ length: 270 }, (_, i) => 100 * Math.exp(-0.001 * i));
    console.log("up", coinTarget(up), "flat", coinTarget(flat), "down", coinTarget(down));
    console.log("gross", scaleToGross([0.08, 0.08, 0.08]));
    if (!(coinTarget(up) > 0 && coinTarget(flat) === 0 && coinTarget(down) < 0)) process.exit(1);
    console.log("selftest ok");
  } else {
    main().catch((err) => { console.error(err.message); process.exit(1); });
  }
}
