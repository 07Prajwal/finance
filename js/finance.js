/** Pure finance math. No DOM. Used by the app and by Node tests. */

export function fxRate(holding, fx = {}) {
  if (!holding?.currency) return 1;
  if (holding.currency === "USD") return Number(fx.USDINR) || 0;
  if (holding.currency === "EUR") return Number(fx.EURINR) || 0;
  return 1;
}

export function marketValueInr(holding, fx) {
  const shares = Number(holding.shares) || 0;
  const price = Number(holding.price) || 0;
  return price * shares * fxRate(holding, fx);
}

export function enrichHolding(holding, fx) {
  const rate = fxRate(holding, fx);
  const shares = Number(holding.shares) || 0;
  const cost = Number(holding.cost) || 0;
  const market = marketValueInr(holding, fx);
  const gain = market - cost;
  const gainPct = cost ? gain / cost : (market ? 1 : 0);
  const day = (Number(holding.change) || 0) * shares * rate;
  return { ...holding, shares, cost, market, gain, gainPct, day, rate };
}

export function sleeveTotals(rows) {
  const shares = rows.reduce((s, r) => s + (Number(r.shares) || 0), 0);
  const cost = rows.reduce((s, r) => s + (Number(r.cost) || 0), 0);
  const market = rows.reduce((s, r) => s + (Number(r.market) || 0), 0);
  const day = rows.reduce((s, r) => s + (Number(r.day) || 0), 0);
  const gain = market - cost;
  const gainPct = cost ? gain / cost : 0;
  return { shares, cost, market, gain, gainPct, day };
}

export function enrichPortfolio(portfolio) {
  const fx = portfolio.fx || { USDINR: 0, EURINR: 0 };
  const trades = portfolio.trades || [];
  const asOf = new Date();
  const indian = (portfolio.indian || []).map((h) => enrichHolding(h, fx));
  const mf = (portfolio.mf || []).map((h) => enrichHolding(h, fx));
  const foreign = (portfolio.foreign || []).map((h) => enrichHolding(h, fx));
  const withStats = (rows) => rows.map((h) => {
    const replay = replayAverageCost((trades || []).filter((t) => h.id && t.holding_id === h.id));
    return {
      ...h,
      xirr: isXirrEligible(h, trades, asOf) ? xirrRate(cashflowsForHoldings([h], trades, asOf)) : null,
      realised: replay.realised,
      closed: (Number(h.shares) || 0) <= 1e-9,
    };
  });
  const indianX = withStats(indian);
  const mfX = withStats(mf);
  const foreignX = withStats(foreign);
  const i = sleeveTotals(indianX);
  const m = sleeveTotals(mfX);
  const f = sleeveTotals(foreignX);
  const total = sleeveTotals([...indianX, ...mfX, ...foreignX]);
  i.xirr = xirrRate(cashflowsForHoldings(indianX, trades, asOf));
  m.xirr = xirrRate(cashflowsForHoldings(mfX, trades, asOf));
  f.xirr = xirrRate(cashflowsForHoldings(foreignX, trades, asOf));
  total.xirr = xirrRate(portfolioCashflows([...indianX, ...mfX, ...foreignX], trades, asOf));
  i.realised = indianX.reduce((s, h) => s + (Number(h.realised) || 0), 0);
  m.realised = mfX.reduce((s, h) => s + (Number(h.realised) || 0), 0);
  f.realised = foreignX.reduce((s, h) => s + (Number(h.realised) || 0), 0);
  const breakdown = trades.length ? realisedBreakdown(trades) : null;
  const realised = breakdown ? breakdown.realised : Number(portfolio.realised) || 0;
  const realisedPct = breakdown ? breakdown.pct : null;
  total.realised = realised;
  return { fx, realised, realisedPct, trades, indian: indianX, mf: mfX, foreign: foreignX, i, m, f, total };
}

function isPositiveNumber(n) {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

export function applyBuy(holding, { qty, price, fx }) {
  if (!isPositiveNumber(qty) || !isPositiveNumber(price)) {
    return { ok: false, error: "Quantity and price must be greater than 0" };
  }
  const rate = fxRate(holding, fx);
  if (holding.currency && !(rate > 0)) {
    return { ok: false, error: "FX rate must be greater than 0" };
  }
  const addedCostInr = qty * price * rate;
  const oldShares = Number(holding.shares) || 0;
  const oldCost = Number(holding.cost) || 0;
  const oldAvg = Number(holding.avg) || 0;
  const newShares = oldShares + qty;
  const newCost = oldCost + addedCostInr;
  const newAvg = (oldAvg * oldShares + price * qty) / newShares;
  return {
    ok: true,
    holding: { ...holding, shares: newShares, cost: newCost, avg: newAvg, price },
    trade: {
      side: "buy",
      qty,
      price,
      costInr: addedCostInr,
      proceedsInr: 0,
      realised: 0,
    },
  };
}

export function applySell(holding, { qty, price, fx }) {
  if (!isPositiveNumber(qty)) {
    return { ok: false, error: "Quantity must be greater than 0" };
  }
  if (!isPositiveNumber(price)) {
    return { ok: false, error: "Price must be greater than 0" };
  }
  const shares = Number(holding.shares) || 0;
  if (qty > shares + 1e-9) {
    return { ok: false, error: "Cannot sell more than you hold" };
  }
  const rate = fxRate(holding, fx);
  if (holding.currency && !(rate > 0)) {
    return { ok: false, error: "FX rate must be greater than 0" };
  }
  const proceedsInr = qty * price * rate;
  const costRemoved = shares ? (Number(holding.cost) || 0) * (qty / shares) : 0;
  const realised = proceedsInr - costRemoved;
  const remainingQty = Math.max(0, shares - qty);
  const remainingCost = Math.max(0, (Number(holding.cost) || 0) - costRemoved);
  const avg = remainingQty > 0 ? Number(holding.avg) || 0 : 0;
  return {
    ok: true,
    holding: { ...holding, shares: remainingQty, cost: remainingCost, avg, price },
    trade: {
      side: "sell",
      qty,
      price,
      costInr: costRemoved,
      proceedsInr,
      realised,
    },
  };
}

export function newHoldingFromBuy({
  id,
  sleeve,
  symbol,
  name,
  qty,
  price,
  currency,
  platform,
  fx,
}) {
  const holding = {
    id,
    sleeve,
    symbol,
    name: name || symbol,
    price,
    change: 0,
    changePct: 0,
    shares: 0,
    avg: 0,
    cost: 0,
    currency: currency || undefined,
    platform: platform || "",
  };
  return applyBuy(holding, { qty, price, fx });
}

export function monthKey(date) {
  return String(date || "").slice(0, 7);
}

export function thisMonth(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function spendStats(expenses, now = new Date(), typeFilter = "All") {
  const scoped = typeFilter && typeFilter !== "All"
    ? expenses.filter((e) => e.type === typeFilter)
    : expenses;
  const month = thisMonth(now);
  const year = String(now.getFullYear());
  const inMonth = scoped.filter((e) => monthKey(e.date) === month);
  const inYear = scoped.filter((e) => String(e.date).startsWith(year));
  const byCat = {};
  const byType = {};
  const byMonth = Array.from({ length: 12 }, (_, i) => ({
    label: new Date(2000, i, 1).toLocaleString("en", { month: "short" }),
    total: 0,
  }));
  for (const e of inMonth) {
    byCat[e.category] = (byCat[e.category] || 0) + Number(e.amount);
    byType[e.type] = (byType[e.type] || 0) + Number(e.amount);
  }
  for (const e of inYear) {
    const m = Number(String(e.date).slice(5, 7)) - 1;
    if (m >= 0 && m < 12) byMonth[m].total += Number(e.amount);
  }
  return {
    month,
    monthTotal: inMonth.reduce((s, e) => s + Number(e.amount), 0),
    yearTotal: inYear.reduce((s, e) => s + Number(e.amount), 0),
    count: inMonth.length,
    byCat,
    byType,
    byMonth,
    inMonth,
  };
}

export function monthLabel(yyyyMm) {
  const raw = String(yyyyMm || "");
  if (raw.length < 7) return raw;
  const d = new Date(Number(raw.slice(0, 4)), Number(raw.slice(5, 7)) - 1, 1);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString("en", { month: "short", year: "numeric" });
}

export function expenseMonthKeys(expenses) {
  return [...new Set((expenses || []).map((e) => monthKey(e.date)).filter(Boolean))]
    .sort((a, b) => b.localeCompare(a));
}

export function expenseYears(expenses) {
  return [...new Set((expenses || []).map((e) => String(e.date || "").slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))]
    .sort((a, b) => b.localeCompare(a));
}

export function filterExpenses(expenses, filters = {}) {
  const month = filters.month || "";
  const type = filters.type || "";
  const category = filters.category || "";
  const account = filters.account || "";
  const notes = String(filters.notes || "").trim().toLowerCase();
  return (expenses || []).filter((e) => {
    if (month && monthKey(e.date) !== month) return false;
    if (type && e.type !== type) return false;
    if (category && e.category !== category) return false;
    if (account && e.account !== account) return false;
    if (notes && !String(e.notes || "").toLowerCase().includes(notes)) return false;
    return true;
  });
}

export function groupSpend(expenses, key) {
  const out = {};
  for (const e of expenses || []) {
    const k = e[key] || "Other";
    out[k] = (out[k] || 0) + Number(e.amount);
  }
  return out;
}

export function yearlyByMonth(expenses, year) {
  const y = String(year || "");
  const byMonth = Array.from({ length: 12 }, (_, i) => ({
    label: new Date(2000, i, 1).toLocaleString("en", { month: "short" }),
    total: 0,
  }));
  for (const e of expenses || []) {
    if (!String(e.date).startsWith(y)) continue;
    const m = Number(String(e.date).slice(5, 7)) - 1;
    if (m >= 0 && m < 12) byMonth[m].total += Number(e.amount);
  }
  return byMonth;
}

export function sumAmounts(expenses) {
  return (expenses || []).reduce((s, e) => s + Number(e.amount || 0), 0);
}

export const DEFAULT_HOLDING_SORT = "name-asc";

export const HOLDING_SORTS = [
  { id: "name-asc", key: "name", dir: "asc", kind: "text", label: "Name · A to Z" },
  { id: "name-desc", key: "name", dir: "desc", kind: "text", label: "Name · Z to A" },
  { id: "market-desc", key: "market", dir: "desc", label: "Current · high to low" },
  { id: "market-asc", key: "market", dir: "asc", label: "Current · low to high" },
  { id: "gain-desc", key: "gain", dir: "desc", label: "Profit · high to low" },
  { id: "gain-asc", key: "gain", dir: "asc", label: "Profit · low to high" },
  { id: "gainPct-desc", key: "gainPct", dir: "desc", label: "Profit % · high to low" },
  { id: "gainPct-asc", key: "gainPct", dir: "asc", label: "Profit % · low to high" },
  { id: "cost-desc", key: "cost", dir: "desc", label: "Invested · high to low" },
  { id: "cost-asc", key: "cost", dir: "asc", label: "Invested · low to high" },
];

export function uniquePlatforms(holdings) {
  const seen = new Map();
  for (const h of holdings || []) {
    const label = String(h.platform || "").trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) seen.set(key, label);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}

export function matchesPlatform(holding, platform) {
  const want = String(platform || "").trim();
  if (!want) return true;
  return String(holding?.platform || "").trim().toLowerCase() === want.toLowerCase();
}

export function sortHoldings(rows, sortId = DEFAULT_HOLDING_SORT) {
  const spec = HOLDING_SORTS.find((s) => s.id === sortId) || HOLDING_SORTS[0];
  const mul = spec.dir === "asc" ? 1 : -1;
  return (rows || []).slice().sort((a, b) => {
    const ac = (Number(a.shares) || 0) <= 1e-9 ? 1 : 0;
    const bc = (Number(b.shares) || 0) <= 1e-9 ? 1 : 0;
    if (ac !== bc) return ac - bc;
    if (spec.kind === "text") {
      const av = String(a[spec.key] || a.symbol || "");
      const bv = String(b[spec.key] || b.symbol || "");
      return av.localeCompare(bv, "en", { numeric: true, sensitivity: "base" }) * mul;
    }
    const av = Number(a[spec.key]) || 0;
    const bv = Number(b[spec.key]) || 0;
    if (av === bv) return String(a.name || a.symbol || "").localeCompare(String(b.name || b.symbol || ""), "en", { numeric: true, sensitivity: "base" });
    return (av - bv) * mul;
  });
}

function dateUTC(d) {
  const s = String(d || "").slice(0, 10);
  const [y, m, day] = s.split("-").map(Number);
  if (!y || !m || !day) return NaN;
  return Date.UTC(y, m - 1, day);
}

function isoDate(d) {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  const dt = d instanceof Date ? d : new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function money2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function replayAverageCost(trades) {
  const rows = (trades || []).slice().sort((a, b) => {
    const da = dateUTC(isoDate(a.date));
    const db = dateUTC(isoDate(b.date));
    if (da !== db) return da - db;
    const ra = a.side === "sell" ? 1 : 0;
    const rb = b.side === "sell" ? 1 : 0;
    if (ra !== rb) return ra - rb;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
  let shares = 0;
  let cost = 0;
  let realised = 0;
  let soldCost = 0;
  for (const t of rows) {
    const qty = Number(t.qty) || 0;
    if (!(qty > 0)) continue;
    if (t.side === "buy") {
      const add = Number(t.cost_inr != null ? t.cost_inr : qty * Number(t.price));
      shares += qty;
      cost += Number.isFinite(add) ? add : 0;
      continue;
    }
    if (t.side !== "sell") continue;
    const proceeds = Number(t.proceeds_inr != null ? t.proceeds_inr : qty * Number(t.price));
    const costRemoved = shares > 0 ? cost * (qty / shares) : 0;
    realised += (Number.isFinite(proceeds) ? proceeds : 0) - costRemoved;
    soldCost += costRemoved;
    shares = Math.max(0, shares - qty);
    cost = Math.max(0, cost - costRemoved);
  }
  return { realised: money2(realised), shares, cost, soldCost: money2(soldCost) };
}

/** Realised profit and the cost of the shares that were sold, across every holding. */
export function realisedBreakdown(trades) {
  const groups = new Map();
  for (const t of trades || []) {
    if (!t.holding_id) continue;
    if (!groups.has(t.holding_id)) groups.set(t.holding_id, []);
    groups.get(t.holding_id).push(t);
  }
  let realised = 0;
  let soldCost = 0;
  for (const list of groups.values()) {
    const r = replayAverageCost(list);
    realised += r.realised;
    soldCost += r.soldCost;
  }
  return {
    realised: money2(realised),
    soldCost: money2(soldCost),
    pct: soldCost > 0 ? realised / soldCost : null,
  };
}

export function realisedFromTrades(trades) {
  return realisedBreakdown(trades).realised;
}

export function soldPositionSummaries(holdings, trades) {
  const all = trades || [];
  return (holdings || []).filter((h) => (Number(h.shares) || 0) <= 1e-9).map((h) => {
    const rows = all.filter((t) => h.id && t.holding_id === h.id)
      .slice()
      .sort((a, b) => dateUTC(isoDate(a.date)) - dateUTC(isoDate(b.date)));
    const buys = rows.filter((t) => t.side === "buy" && (Number(t.qty) || 0) > 0);
    const sells = rows.filter((t) => t.side === "sell" && (Number(t.qty) || 0) > 0);
    if (!sells.length) return null;
    const qtyBuy = buys.reduce((s, t) => s + (Number(t.qty) || 0), 0);
    const qtySell = sells.reduce((s, t) => s + (Number(t.qty) || 0), 0);
    const spent = money2(buys.reduce((s, t) => s + Number(t.cost_inr != null ? t.cost_inr : Number(t.qty) * Number(t.price)), 0));
    const got = money2(sells.reduce((s, t) => s + Number(t.proceeds_inr != null ? t.proceeds_inr : Number(t.qty) * Number(t.price)), 0));
    const replay = replayAverageCost(rows);
    const buyDates = [...new Set(buys.map((t) => isoDate(t.date)).filter(Boolean))];
    const sellDates = [...new Set(sells.map((t) => isoDate(t.date)).filter(Boolean))];
    const holdDays = holdingHoldDays({ ...h, shares: 0 }, rows);
    return {
      id: h.id,
      name: h.name,
      symbol: h.symbol,
      platform: h.platform || "",
      trades: rows,
      firstBuy: buyDates[0] || "",
      lastSell: sellDates[sellDates.length - 1] || "",
      buyDates,
      sellDates,
      qty: qtySell,
      buyAvg: qtyBuy ? spent / qtyBuy : 0,
      sellAvg: qtySell ? got / qtySell : 0,
      spent,
      got,
      realised: replay.realised,
      holdDays,
      // Under a year an annualised rate says nothing real (a 4-day 50% gain "annualises" to millions of percent), so leave it null and show the actual return instead.
      xirr: holdDays >= XIRR_MIN_HOLD_DAYS ? tradeXirr(rows) : null,
      gain: replay.realised,
      cost: spent,
      market: got,
    };
  }).filter(Boolean);
}

export function holdingTradeDates(holdingId, trades) {
  const rows = (trades || []).filter((t) => holdingId && t.holding_id === holdingId);
  const dates = (side) => [...new Set(
    rows
      .filter((t) => t.side === side && (Number(t.qty) || 0) > 0)
      .map((t) => isoDate(t.date))
      .filter(Boolean)
  )].sort();
  return { buyDates: dates("buy"), sellDates: dates("sell") };
}

export function tradeCashflows(trades) {
  return (trades || []).map((t) => {
    const date = isoDate(t.date);
    if (!date || Number.isNaN(dateUTC(date))) return null;
    if (t.side === "buy") {
      const amount = -Math.abs(Number(t.cost_inr != null ? t.cost_inr : Number(t.qty) * Number(t.price)));
      return amount ? { date, amount } : null;
    }
    const amount = Math.abs(Number(t.proceeds_inr != null ? t.proceeds_inr : Number(t.qty) * Number(t.price)));
    return amount ? { date, amount } : null;
  }).filter(Boolean);
}

export function xirr(cashflows, guess = 0.1) {
  const flows = (cashflows || [])
    .filter((f) => f && f.date && Number.isFinite(Number(f.amount)) && Number(f.amount) !== 0)
    .map((f) => ({ date: isoDate(f.date), amount: Number(f.amount) }))
    .sort((a, b) => dateUTC(a.date) - dateUTC(b.date));
  if (flows.length < 2) return { ok: false };
  const t0 = dateUTC(flows[0].date);
  const t1 = dateUTC(flows[flows.length - 1].date);
  if (!(t1 > t0)) return { ok: false };
  const hasPos = flows.some((f) => f.amount > 0);
  const hasNeg = flows.some((f) => f.amount < 0);
  if (!hasPos || !hasNeg) return { ok: false };

  const yearFrac = (d) => (dateUTC(d) - t0) / (365 * 24 * 3600 * 1000);
  const npv = (rate) => flows.reduce((s, f) => s + f.amount / (1 + rate) ** yearFrac(f.date), 0);
  const deriv = (rate) => flows.reduce((s, f) => {
    const t = yearFrac(f.date);
    return s - (t * f.amount) / (1 + rate) ** (t + 1);
  }, 0);

  let rate = guess;
  for (let i = 0; i < 50; i += 1) {
    if (rate <= -0.999999) rate = -0.999999;
    const y = npv(rate);
    const dy = deriv(rate);
    if (!Number.isFinite(y) || !Number.isFinite(dy) || Math.abs(dy) < 1e-12) break;
    const next = rate - y / dy;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - rate) < 1e-10) {
      rate = next;
      break;
    }
    rate = next;
  }
  if (Number.isFinite(rate) && Math.abs(npv(rate)) < 1e-6) return { ok: true, rate };

  // Bisect on ln(1 + rate) so very short holds (huge annualised rates) still resolve.
  const toRate = (x) => Math.exp(x) - 1;
  let lo = Math.log(1 - 0.9999);
  let hi = 60;
  let nLo = npv(toRate(lo));
  const nHi = npv(toRate(hi));
  if (!Number.isFinite(nLo) || !Number.isFinite(nHi) || nLo * nHi > 0) return { ok: false };
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    const nMid = npv(toRate(mid));
    if (!Number.isFinite(nMid)) return { ok: false };
    if (Math.abs(nMid) < 1e-8) return { ok: true, rate: toRate(mid) };
    if (nLo * nMid <= 0) {
      hi = mid;
    } else {
      lo = mid;
      nLo = nMid;
    }
  }
  const rate2 = toRate((lo + hi) / 2);
  return Number.isFinite(rate2) ? { ok: true, rate: rate2 } : { ok: false };
}

/** XIRR of a closed position's own buys and sells (no terminal value). Null when it cannot be computed. */
export function tradeXirr(trades) {
  return xirrRate(tradeCashflows(trades));
}

export const XIRR_MIN_HOLD_DAYS = 365;

export function holdingHoldDays(holding, trades, asOf = new Date()) {
  const rows = (trades || []).filter((t) => holding?.id && t.holding_id === holding.id);
  const times = rows.map((t) => dateUTC(isoDate(t.date))).filter((t) => Number.isFinite(t));
  if (!times.length) return 0;
  const first = Math.min(...times);
  const closed = (Number(holding.shares) || 0) <= 1e-9;
  const end = closed ? Math.max(...times) : dateUTC(isoDate(asOf));
  if (!Number.isFinite(end) || end < first) return 0;
  return Math.round((end - first) / 86400000);
}

export function isXirrEligible(holding, trades, asOf = new Date()) {
  return holdingHoldDays(holding, trades, asOf) >= XIRR_MIN_HOLD_DAYS;
}

export function cashflowsForHoldings(holdings, trades, asOf = new Date()) {
  const eligible = (holdings || []).filter((h) => isXirrEligible(h, trades, asOf));
  const ids = new Set(eligible.map((h) => h.id).filter(Boolean));
  const relevant = (trades || []).filter((t) => ids.has(t.holding_id));
  const flows = tradeCashflows(relevant);
  const tradedIds = new Set(relevant.map((t) => t.holding_id));
  const market = eligible.reduce((s, h) => (
    tradedIds.has(h.id) ? s + (Number(h.market) || 0) : s
  ), 0);
  if (market > 0) flows.push({ date: isoDate(asOf), amount: market });
  return flows;
}

export function portfolioCashflows(holdings, trades, asOf = new Date()) {
  const eligible = (holdings || []).filter((h) => isXirrEligible(h, trades, asOf));
  const ids = new Set(eligible.map((h) => h.id).filter(Boolean));
  const relevant = (trades || []).filter((t) => ids.has(t.holding_id));
  const flows = tradeCashflows(relevant);
  const tradedIds = new Set(relevant.map((t) => t.holding_id));
  const market = eligible.reduce((s, h) => (
    tradedIds.has(h.id) ? s + (Number(h.market) || 0) : s
  ), 0);
  if (market > 0) flows.push({ date: isoDate(asOf), amount: market });
  return flows;
}

function xirrRate(flows) {
  const res = xirr(flows);
  return res.ok ? res.rate : null;
}

const RATE_MIN = 0.1;
const RATE_MAX = 50;

export const CALC_LIMITS = {
  monthly: { min: 0, max: 200000, step: 500, money: true },
  lump: { min: 0, max: 10000000, step: 1000, money: true },
  swpCorpus: { min: 1000, max: 10000000, step: 1000, money: true },
  swpMonthly: { min: 500, max: 200000, step: 500, money: true },
  loan: { min: 100000, max: 20000000, step: 50000, money: true },
  years: { min: 1, max: 50, step: 1 },
  tenure: { min: 1, max: 50, step: 1 },
  rate: { min: 0.1, max: 30, step: 0.1 },
  loanRate: { min: 0.1, max: 20, step: 0.1 },
  step: { min: 0, max: 50, step: 1 },
};

export function formatInr(n, fractionDigits = 0) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: fractionDigits,
    minimumFractionDigits: fractionDigits,
  }).format(Number(n) || 0);
}

export function formatInrGroup(n, fractionDigits = 0) {
  return new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: fractionDigits,
    minimumFractionDigits: fractionDigits,
  }).format(Number(n) || 0);
}

export function parseInrInput(raw) {
  const cleaned = String(raw ?? "").replace(/[₹,\s]/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned === ".") return NaN;
  return Number(cleaned);
}

export function clampCalc(key, n) {
  const lim = CALC_LIMITS[key];
  if (!lim || !Number.isFinite(n)) return n;
  return Math.min(lim.max, Math.max(lim.min, n));
}

function badNumber(n) {
  return n === null || n === undefined || n === "" || Number.isNaN(Number(n));
}

export function validateCalcInputs(kind, state) {
  const errors = [];
  if (kind === "invest") {
    const monthly = Number(state.monthly);
    const lump = Number(state.lump);
    if (badNumber(state.monthly)) errors.push("Monthly investment is not a number");
    else if (monthly < 0) errors.push("Monthly investment cannot be negative");
    else if (monthly > CALC_LIMITS.monthly.max) {
      errors.push(`Monthly investment cannot be more than ${formatInrGroup(CALC_LIMITS.monthly.max)}`);
    }
    if (badNumber(state.lump)) errors.push("Lumpsum is not a number");
    else if (lump < 0) errors.push("Lumpsum cannot be negative");
    else if (lump > CALC_LIMITS.lump.max) {
      errors.push(`Lumpsum cannot be more than ${formatInrGroup(CALC_LIMITS.lump.max)}`);
    }
    if (!(monthly > 0) && !(lump > 0)) errors.push("Enter a monthly SIP or a lumpsum");
  } else if (kind === "swp") {
    const corpus = Number(state.swpCorpus);
    const withdrawal = Number(state.swpMonthly);
    if (badNumber(state.swpCorpus)) errors.push("Investment is not a number");
    else if (corpus <= 0) errors.push("Investment cannot be 0 or negative");
    else if (corpus > CALC_LIMITS.swpCorpus.max) {
      errors.push(`Investment cannot be more than ${formatInrGroup(CALC_LIMITS.swpCorpus.max)}`);
    }
    if (badNumber(state.swpMonthly)) errors.push("Monthly withdrawal is not a number");
    else if (withdrawal <= 0) errors.push("Monthly withdrawal cannot be 0 or negative");
    else if (withdrawal > CALC_LIMITS.swpMonthly.max) {
      errors.push(`Monthly withdrawal cannot be more than ${formatInrGroup(CALC_LIMITS.swpMonthly.max)}`);
    }
  } else {
    const amountKey = kind === "emi" ? "loan" : kind === "lumpsum" ? "lump" : "monthly";
    const amountLabel = kind === "emi" ? "Loan amount" : "Amount";
    const amountLim = CALC_LIMITS[amountKey];
    const amount = Number(state[amountKey]);
    if (badNumber(state[amountKey])) errors.push(`${amountLabel} is not a number`);
    else if (amount <= 0) errors.push(`${amountLabel} cannot be 0 or negative`);
    else if (amount > amountLim.max) {
      errors.push(`${amountLabel} cannot be more than ${formatInrGroup(amountLim.max)}`);
    }
  }

  const yearsKey = kind === "emi" ? "tenure" : "years";
  const years = Number(state[yearsKey]);
  const yearsLim = CALC_LIMITS[yearsKey];
  if (badNumber(state[yearsKey])) errors.push("Time period is not a number");
  else if (years < yearsLim.min) errors.push("Time period cannot be less than 1 year");
  else if (years > yearsLim.max) errors.push("Time period cannot be more than 50 years");

  const rateKey = kind === "emi" ? "loanRate" : "rate";
  const rateLabel = kind === "emi" ? "Interest rate" : "Expected return";
  const rate = Number(state[rateKey]);
  if (badNumber(state[rateKey])) errors.push(`${rateLabel} is not a number`);
  else if (rate < RATE_MIN || rate > RATE_MAX) {
    errors.push(`${rateLabel} must be between ${RATE_MIN}% and ${RATE_MAX}%`);
  }

  if (kind === "stepup" || (kind === "invest" && state.stepUp)) {
    const step = Number(state.step);
    if (badNumber(state.step)) errors.push("Step-up is not a number");
    else if (step < 0) errors.push("Step-up cannot be negative");
    else if (step > RATE_MAX) errors.push("Step-up is out of range");
  }
  return errors;
}

function yearlyPush(yearly, t, invested, value) {
  if (t % 12 === 0) {
    yearly.push({
      year: t / 12,
      invested,
      returns: Math.max(0, value - invested),
      value,
    });
  }
}

/** Effective monthly rate so "10% expected return" means 10% annualized (Groww). */
export function monthlyEffectiveRate(annualPct) {
  return Math.pow(1 + Number(annualPct) / 100, 1 / 12) - 1;
}

export function computeSip(monthly, rate, years) {
  const r = monthlyEffectiveRate(rate);
  const n = years * 12;
  let fv = 0;
  let inv = 0;
  const yearly = [];
  for (let t = 1; t <= n; t++) {
    inv += monthly;
    fv = (fv + monthly) * (1 + r);
    yearlyPush(yearly, t, inv, fv);
  }
  return {
    kind: "sip",
    hero: fv,
    invested: inv,
    returns: fv - inv,
    yearly,
    chartInvestedLabel: "Invested",
    chartReturnsLabel: "Est. returns",
    kicker: "Total value",
  };
}

export function computeStepup(monthly, rate, years, step) {
  const r = monthlyEffectiveRate(rate);
  const n = years * 12;
  let fv = 0;
  let inv = 0;
  let p = monthly;
  const yearly = [];
  for (let t = 1; t <= n; t++) {
    if (t > 1 && (t - 1) % 12 === 0) p *= 1 + step / 100;
    inv += p;
    fv = (fv + p) * (1 + r);
    yearlyPush(yearly, t, inv, fv);
  }
  return {
    kind: "stepup",
    hero: fv,
    invested: inv,
    returns: fv - inv,
    yearly,
    chartInvestedLabel: "Invested",
    chartReturnsLabel: "Est. returns",
    kicker: "Total value",
  };
}

export function computeLumpsum(lump, rate, years) {
  const r = rate / 100;
  const yearly = [];
  for (let y = 1; y <= years; y++) {
    const fv = lump * Math.pow(1 + r, y);
    yearly.push({
      year: y,
      invested: lump,
      returns: Math.max(0, fv - lump),
      value: fv,
    });
  }
  const fv = lump * Math.pow(1 + r, years);
  return {
    kind: "lumpsum",
    hero: fv,
    invested: lump,
    returns: fv - lump,
    yearly,
    chartInvestedLabel: "Invested",
    chartReturnsLabel: "Est. returns",
    kicker: "Total value",
  };
}

function emiPayment(loan, monthlyRate, months) {
  if (!(months > 0)) return 0;
  if (!monthlyRate) return loan / months;
  const f = Math.pow(1 + monthlyRate, months);
  return (loan * monthlyRate * f) / (f - 1);
}

/**
 * Reducing-balance EMI. extras is { [monthNumber]: extraRupees }.
 * Scheduled EMI stays the same; extra in a month goes to principal after that month's interest.
 */
export function computeEmi(loan, loanRate, tenure, extras = {}) {
  const r = loanRate / 12 / 100;
  const n = tenure * 12;
  const emi = emiPayment(loan, r, n);
  const originalTotal = emi * n;
  const originalInterest = originalTotal - loan;
  let bal = loan;
  let interestPaid = 0;
  let extraPaid = 0;
  let paid = 0;
  const schedule = [];
  const yearly = [];
  for (let t = 1; t <= n; t++) {
    if (bal <= 0.005) break;
    const opening = bal;
    const interest = opening * r;
    const due = opening + interest;
    const extraWanted = Math.max(0, Number(extras[t]) || 0);
    const emiPaid = Math.min(emi, due);
    const extra = Math.min(extraWanted, Math.max(0, due - emiPaid));
    const installment = emiPaid + extra;
    const principal = Math.min(opening, installment - interest);
    bal = Math.max(0, opening - principal);
    interestPaid += interest;
    extraPaid += extra;
    paid += installment;
    schedule.push({
      month: t,
      year: Math.ceil(t / 12),
      opening,
      emi: emiPaid,
      extra,
      interest,
      principal,
      closing: bal,
    });
    const done = bal <= 0.005;
    if (done) bal = 0;
    if (t % 12 === 0 || done) {
      yearly.push({
        year: Math.ceil(t / 12),
        invested: loan - bal,
        returns: interestPaid,
        value: emi,
      });
    }
    if (done) break;
  }
  const months = schedule.length;
  return {
    kind: "emi",
    hero: emi,
    principal: loan,
    interest: interestPaid,
    extra: extraPaid,
    total: paid,
    months,
    originalMonths: n,
    monthsSaved: Math.max(0, n - months),
    originalInterest,
    interestSaved: Math.max(0, originalInterest - interestPaid),
    schedule,
    yearly,
    chartInvestedLabel: "Principal repaid",
    chartReturnsLabel: "Interest paid",
    kicker: "Monthly EMI",
  };
}

/** SIP and lumpsum in one pot. Step-up raises only the monthly amount each year. */
export function computeInvest(monthly, lump, rate, years, stepUp = false, step = 0) {
  const r = monthlyEffectiveRate(rate);
  const n = years * 12;
  let fv = Number(lump) || 0;
  let inv = Number(lump) || 0;
  let p = Number(monthly) || 0;
  const stepPct = stepUp ? Number(step) || 0 : 0;
  const yearly = [];
  for (let t = 1; t <= n; t++) {
    if (stepPct && t > 1 && (t - 1) % 12 === 0) p *= 1 + stepPct / 100;
    inv += p;
    fv = (fv + p) * (1 + r);
    yearlyPush(yearly, t, inv, fv);
  }
  return {
    kind: "invest",
    hero: fv,
    invested: inv,
    returns: fv - inv,
    yearly,
    chartInvestedLabel: "Invested",
    chartReturnsLabel: "Est. returns",
    kicker: "Total value",
  };
}

/**
 * Withdraw at the end of each month after that month's growth.
 * Stops early when the corpus cannot fund another full withdrawal.
 */
export function computeSwp(corpus, withdrawal, rate, years) {
  const r = monthlyEffectiveRate(rate);
  const n = years * 12;
  let fv = Number(corpus) || 0;
  let withdrawn = 0;
  let months = 0;
  const yearly = [];
  for (let t = 1; t <= n; t++) {
    const grown = fv * (1 + r);
    const take = Math.min(Number(withdrawal) || 0, Math.max(0, grown));
    fv = Math.max(0, grown - take);
    withdrawn += take;
    months = t;
    const done = fv <= 0.5;
    if (done) fv = 0;
    if (t % 12 === 0 || done) {
      yearly.push({
        year: Math.ceil(t / 12),
        invested: withdrawn,
        returns: fv,
        value: withdrawn + fv,
      });
    }
    if (done) break;
  }
  return {
    kind: "swp",
    hero: fv,
    invested: Number(corpus) || 0,
    withdrawn,
    returns: withdrawn + fv - (Number(corpus) || 0),
    months,
    depleted: fv === 0,
    yearly,
    chartInvestedLabel: "Withdrawn",
    chartReturnsLabel: "Still invested",
    kicker: fv === 0 ? "Corpus finished" : "Amount left",
  };
}

export function runCalculator(kind, state) {
  const errors = validateCalcInputs(kind, state);
  if (errors.length) return { ok: false, errors };
  if (kind === "sip") return { ok: true, ...computeSip(state.monthly, state.rate, state.years) };
  if (kind === "stepup") {
    return { ok: true, ...computeStepup(state.monthly, state.rate, state.years, state.step) };
  }
  if (kind === "lumpsum") return { ok: true, ...computeLumpsum(state.lump, state.rate, state.years) };
  if (kind === "invest") {
    return {
      ok: true,
      ...computeInvest(state.monthly, state.lump, state.rate, state.years, !!state.stepUp, state.step),
    };
  }
  if (kind === "swp") {
    return { ok: true, ...computeSwp(state.swpCorpus, state.swpMonthly, state.rate, state.years) };
  }
  if (kind === "emi") {
    return { ok: true, ...computeEmi(state.loan, state.loanRate, state.tenure, state.emiExtras) };
  }
  return { ok: false, errors: ["Unknown calculator"] };
}

export function chartSeries(result) {
  return {
    labels: (result.yearly || []).map((y) => `Y${y.year}`),
    invested: (result.yearly || []).map((y) => y.invested),
    returns: (result.yearly || []).map((y) => y.returns),
    investedLabel: result.chartInvestedLabel,
    returnsLabel: result.chartReturnsLabel,
  };
}

export const INCOME_SINCE = "2022-10-25";

function isoFromParts(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 24th of this month once that day has arrived, otherwise 24th of last month. */
export function suggestedSalaryDate(now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (d >= 24) return isoFromParts(y, m + 1, 24);
  const prev = new Date(y, m, 0);
  return isoFromParts(prev.getFullYear(), prev.getMonth() + 1, 24);
}

export function parseIncomeKind(kind) {
  const k = String(kind || "").toLowerCase();
  if (k === "dividend") return "dividend";
  if (k === "other") return "other";
  return "salary";
}

export function incomeKind(row) {
  return parseIncomeKind(row?.kind);
}

export function incomeKindLabel(kind) {
  if (kind === "dividend") return "Dividend";
  if (kind === "other") return "Other";
  return "Salary";
}

function parseISODate(iso) {
  const s = String(iso || "").slice(0, 10);
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function toISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addMonths(date, months) {
  const y = date.getFullYear();
  const m = date.getMonth() + Number(months || 0);
  const day = date.getDate();
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(day, last));
}

/** Shift a calendar date by a year length such as 1.25 (15 months). */
export function shiftByYears(date, years) {
  return addMonths(date, Math.round((Number(years) || 0) * 12));
}

/**
 * FD view: original invested, estimated current, and amount at the next maturity.
 * Past maturity + auto-renew rolls into a new term. Without renew, it is paid out to cash.
 */
export function fdValue(fd, now = new Date()) {
  const invested = Number(fd.invested) || 0;
  const roi = (Number(fd.roi) || 0) / 100;
  const years = Number(fd.years) > 0 ? Number(fd.years) : 1.25;
  const auto = !!fd.auto_renew;
  let principal = Number(fd.principal) > 0 ? Number(fd.principal) : invested;
  let maturityAmt = Number(fd.maturity_amount) > 0 ? Number(fd.maturity_amount) : principal * (1 + roi) ** years;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let termEnd = parseISODate(fd.maturity_date);

  if (!termEnd) {
    return { invested, current: principal, maturity: maturityAmt, matures: "", closed: false, payout: 0, status: "active" };
  }

  let termStart = shiftByYears(termEnd, -years);
  if (today < termStart) {
    return { invested, current: principal, maturity: maturityAmt, matures: toISODate(termEnd), closed: false, payout: 0, status: "active" };
  }

  let guard = 0;
  while (auto && today >= termEnd && guard < 80) {
    guard += 1;
    principal = maturityAmt;
    termStart = termEnd;
    termEnd = shiftByYears(termEnd, years);
    maturityAmt = principal * (1 + roi) ** years;
  }

  if (today >= termEnd && !auto) {
    return { invested, current: 0, maturity: maturityAmt, matures: toISODate(termEnd), closed: true, payout: maturityAmt, status: "paid" };
  }

  const span = termEnd.getTime() - termStart.getTime();
  const elapsed = Math.min(Math.max(today.getTime() - termStart.getTime(), 0), Math.max(span, 0));
  const tYears = span > 0 ? (elapsed / span) * years : 0;
  const current = principal * (1 + roi) ** tYears;
  const firstMaturity = parseISODate(fd.maturity_date);
  return {
    invested,
    current,
    maturity: maturityAmt,
    matures: toISODate(termEnd),
    closed: false,
    payout: 0,
    status: auto && firstMaturity && today >= firstMaturity ? "renewed" : "active",
  };
}

export function moneyPicture({
  expenses = [],
  income = [],
  fds = [],
  accounts = [],
  portfolioCost = 0,
  portfolioMarket = 0,
  realised = 0,
  now = new Date(),
} = {}) {
  const takeHome = (income || [])
    .filter((r) => incomeKind(r) === "salary")
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const dividends = (income || [])
    .filter((r) => incomeKind(r) === "dividend")
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const other = (income || [])
    .filter((r) => incomeKind(r) === "other")
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const pfEmployee = (income || []).reduce((s, r) => s + (Number(r.pf) || 0), 0);
  const pf = pfEmployee * 2;
  const tax = (income || []).reduce((s, r) => s + (Number(r.tax) || 0), 0);
  const ssip = (income || []).reduce((s, r) => s + (Number(r.ssip) || 0), 0);
  const incoming = takeHome + dividends + other;
  const earned = incoming;
  const spentLogged = sumAmounts(expenses);
  const sleeve = fdSleeve(fds, now);
  const fdInvested = sleeve.cost;
  const fdPrincipal = sleeve.market;
  const fdMaturity = sleeve.maturity;
  const invested = (Number(portfolioCost) || 0) + fdInvested;
  const booked = Number(realised) || 0;
  const bank = (accounts || []).reduce((s, r) => s + (Number(r.balance) || 0), 0);
  const cash = bank + sleeve.maturedCash;
  const identitySpent = incoming - cash - invested;
  const spent = Math.max(spentLogged, identitySpent);
  const haveNow = cash + (Number(portfolioMarket) || 0) + fdPrincipal;
  return {
    takeHome,
    dividends,
    other,
    incoming,
    pfEmployee,
    pf,
    tax,
    ssip,
    gross: takeHome + pf + tax + ssip,
    earned,
    spentLogged,
    spent,
    fdInvested,
    fdPrincipal,
    fdMaturity,
    invested,
    cash,
    saved: cash,
    haveNow,
    gap: incoming - spentLogged - invested - cash,
    realised: booked,
    since: INCOME_SINCE,
  };
}

export function fdSleeve(fds = [], now = new Date()) {
  const snaps = (fds || []).map((fd) => fdValue(fd, now));
  const open = snaps.filter((s) => !s.closed);
  const cost = open.reduce((s, r) => s + r.invested, 0);
  const market = open.reduce((s, r) => s + r.current, 0);
  const maturity = open.reduce((s, r) => s + r.maturity, 0);
  const gain = market - cost;
  return {
    cost,
    market,
    maturity,
    gain,
    gainPct: cost ? gain / cost : 0,
    day: 0,
    count: open.length,
    maturedCash: snaps.filter((s) => s.closed).reduce((s, r) => s + r.payout, 0),
    snaps,
  };
}

function dateInGrain(iso, grain, now) {
  const d = String(iso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  if (grain === "month") return monthKey(d) === thisMonth(now);
  return d.startsWith(String(now.getFullYear()));
}

/** Round parts so they add to 100 when the total is positive. */
export function splitPercents(parts) {
  const nums = (parts || []).map((n) => Math.max(0, Number(n) || 0));
  const total = nums.reduce((s, n) => s + n, 0);
  if (!(total > 0)) return nums.map(() => 0);
  const raw = nums.map((n) => (n / total) * 100);
  const rounded = raw.map((n) => Math.round(n));
  let drift = 100 - rounded.reduce((s, n) => s + n, 0);
  if (rounded.length && drift) {
    let i = 0;
    for (let k = 1; k < raw.length; k += 1) if (raw[k] > raw[i]) i = k;
    rounded[i] += drift;
  }
  return rounded;
}

/**
 * This year or this month: leftover take-home vs new buys vs logged spend.
 * Leftover is take-home minus spend minus buy cost. Negative leftover is overshoot, not a "have" slice.
 */
export function flowSplit({
  expenses = [],
  income = [],
  trades = [],
  now = new Date(),
  grain = "year",
} = {}) {
  const earned = (income || [])
    .filter((r) => dateInGrain(r.date, grain, now))
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const spent = (expenses || [])
    .filter((e) => dateInGrain(e.date, grain, now))
    .reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const invested = (trades || [])
    .filter((t) => String(t.side || "").toLowerCase() === "buy" && dateInGrain(t.date, grain, now))
    .reduce((s, t) => s + (Number(t.cost_inr) || 0), 0);
  const leftover = earned - spent - invested;
  const saved = Math.max(0, leftover);
  const have = saved;
  let savedPct;
  let investedPct;
  let spentPct;
  if (earned > 0 && leftover >= 0) {
    const raw = [saved, invested, spent].map((n) => (n / earned) * 100);
    const rounded = raw.map((n) => Math.round(n));
    let drift = 100 - rounded.reduce((s, n) => s + n, 0);
    if (drift) {
      let i = 0;
      for (let k = 1; k < raw.length; k += 1) if (Math.abs(raw[k]) > Math.abs(raw[i])) i = k;
      rounded[i] += drift;
    }
    [savedPct, investedPct, spentPct] = rounded;
  } else if (earned > 0) {
    savedPct = 0;
    investedPct = Math.round((invested / earned) * 100);
    spentPct = Math.round((spent / earned) * 100);
  } else {
    [savedPct, investedPct, spentPct] = splitPercents([saved, invested, spent]);
  }
  const incomingPct = earned > 0 ? 100 : 0;
  return {
    grain,
    earned,
    incoming: earned,
    spentLogged: spent,
    spent,
    invested,
    saved,
    have,
    leftover,
    incomingPct,
    savedPct,
    havePct: savedPct,
    investedPct,
    spentPct,
  };
}

/** Till now and this month: current balance / incoming, invested, spent. */
export function overviewBuckets({
  expenses = [],
  income = [],
  accounts = [],
  fds = [],
  portfolioCost = 0,
  trades = [],
  realised = 0,
  now = new Date(),
} = {}) {
  const pic = moneyPicture({ expenses, income, fds, accounts, portfolioCost, realised, now });
  const month = flowSplit({ expenses, income, trades, now, grain: "month" });
  const tillPct = splitPercents([pic.saved, pic.invested, pic.spent]);
  return {
    till: {
      primary: pic.saved,
      invested: pic.invested,
      spent: pic.spent,
      primaryPct: tillPct[0],
      investedPct: tillPct[1],
      spentPct: tillPct[2],
      earned: pic.earned,
    },
    month: {
      primary: month.incoming,
      saved: month.saved,
      invested: month.invested,
      spent: month.spent,
      primaryPct: month.incomingPct,
      savedPct: month.savedPct,
      investedPct: month.investedPct,
      spentPct: month.spentPct,
      earned: month.earned,
    },
  };
}
