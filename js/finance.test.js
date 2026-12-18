import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyBuy,
  applySell,
  cashflowsForHoldings,
  chartSeries,
  portfolioCashflows,
  clampCalc,
  computeEmi,
  computeInvest,
  computeLumpsum,
  computeSip,
  computeSwp,
  computeStepup,
  holdingTradeDates,
  monthlyEffectiveRate,
  enrichHolding,
  enrichPortfolio,
  filterExpenses,
  formatInr,
  formatInrGroup,
  groupSpend,
  isXirrEligible,
  marketValueInr,
  matchesPlatform,
  parseInrInput,
  realisedFromTrades,
  replayAverageCost,
  runCalculator,
  sleeveTotals,
  soldPositionSummaries,
  sortHoldings,
  spendStats,
  sumAmounts,
  uniquePlatforms,
  validateCalcInputs,
  suggestedSalaryDate,
  moneyPicture,
  fdSleeve,
  fdValue,
  addMonths,
  parseIncomeKind,
  flowSplit,
  splitPercents,
  overviewBuckets,
  INCOME_SINCE,
  xirr,
  tradeXirr,
  realisedBreakdown,
  yearlyByMonth,
} from "./finance.js";

const FX = { USDINR: 94.47, EURINR: 109.85 };

function close(actual, expected, eps = 0.02) {
  assert.ok(
    Math.abs(actual - expected) < eps,
    `expected ${expected}, got ${actual}`
  );
}

describe("foreign FX (Numbers market value in rupees)", () => {
  it("AT&T value is price × shares × USDINR; cost stays in INR", () => {
    const att = {
      symbol: "T",
      price: 25.68,
      shares: 4.90348,
      avg: 20.59,
      cost: 10000,
      currency: "USD",
      change: -0.51,
    };
    const expected = 25.68 * 4.90348 * 94.47;
    close(marketValueInr(att, FX), expected, 0.01);
    const row = enrichHolding(att, FX);
    close(row.market, expected, 0.01);
    assert.equal(row.cost, 10000);
    close(row.gain, expected - 10000, 0.01);
    close(row.day, -0.51 * 4.90348 * 94.47, 0.01);
  });

  it("Nokia lots convert EUR price × shares × EURINR", () => {
    const lots = [
      { price: 8.656, shares: 36.43225, cost: 20010, currency: "EUR" },
      { price: 8.656, shares: 18.09105, cost: 0, currency: "EUR" },
      { price: 8.656, shares: 16.8, cost: 15884, currency: "EUR" },
    ];
    for (const lot of lots) {
      const expected = 8.656 * lot.shares * 109.85;
      close(marketValueInr(lot, FX), expected, 0.01);
    }
  });
});

describe("sleeve totals and unrealised %", () => {
  it("sums shares, invested, value, unrealised and %", () => {
    const rows = [
      enrichHolding({ price: 10, shares: 2, cost: 15, change: 0 }, {}),
      enrichHolding({ price: 20, shares: 1, cost: 25, change: 0 }, {}),
    ];
    const t = sleeveTotals(rows);
    assert.equal(t.shares, 3);
    assert.equal(t.cost, 40);
    assert.equal(t.market, 40);
    assert.equal(t.gain, 0);
    assert.equal(t.gainPct, 0);
  });

  it("portfolio realised is carried through and foreign is INR after FX", () => {
    const p = enrichPortfolio({
      fx: FX,
      realised: 1234.5,
      indian: [{ price: 100, shares: 1, cost: 90, change: 0 }],
      mf: [],
      foreign: [{ price: 25.68, shares: 4.90348, cost: 10000, currency: "USD", change: 0 }],
    });
    assert.equal(p.realised, 1234.5);
    close(p.i.market, 100, 0.01);
    close(p.f.market, 25.68 * 4.90348 * 94.47, 0.01);
    assert.ok(p.total.market > p.i.market);
  });
  it("realised P/L is recomputed from dated sells using average cost", () => {
    const p = enrichPortfolio({
      fx: {},
      realised: 0,
      indian: [{ id: "gold", price: 80, shares: 50, cost: 4000, change: 0 }],
      mf: [],
      foreign: [],
      trades: [
        { id: "b1", holding_id: "gold", side: "buy", qty: 100, price: 80, date: "2025-01-01", cost_inr: 8000 },
        { id: "s1", holding_id: "gold", side: "sell", qty: 50, price: 90, date: "2025-06-01", proceeds_inr: 4500, realised: 0 },
      ],
    });
    close(p.realised, 500, 0.01);
    close(p.indian[0].realised, 500, 0.01);
  });
});

describe("buy / sell", () => {
  const base = { symbol: "RELIANCE.NS", shares: 10, avg: 100, cost: 1000, price: 100 };

  it("buy uses weighted-average cost", () => {
    const res = applyBuy(base, { qty: 10, price: 200, fx: {} });
    assert.equal(res.ok, true);
    assert.equal(res.holding.shares, 20);
    assert.equal(res.holding.avg, 150);
    assert.equal(res.holding.cost, 3000);
    assert.equal(res.trade.side, "buy");
    assert.equal(res.trade.realised, 0);
  });

  it("foreign buy converts price through FX into INR cost", () => {
    const att = { currency: "USD", shares: 0, avg: 0, cost: 0, price: 25 };
    const res = applyBuy(att, { qty: 4, price: 25, fx: FX });
    assert.equal(res.ok, true);
    close(res.holding.cost, 4 * 25 * 94.47, 0.01);
    assert.equal(res.holding.avg, 25);
    assert.equal(res.holding.shares, 4);
  });

  it("sell realises proceeds minus average cost and keeps remaining cost", () => {
    const res = applySell(base, { qty: 4, price: 150, fx: {} });
    assert.equal(res.ok, true);
    assert.equal(res.holding.shares, 6);
    close(res.holding.cost, 600, 0.01);
    assert.equal(res.holding.avg, 100);
    close(res.trade.proceedsInr, 600, 0.01);
    close(res.trade.realised, 200, 0.01);
  });

  it("rejects oversell and qty ≤ 0", () => {
    assert.equal(applySell(base, { qty: 11, price: 100, fx: {} }).ok, false);
    assert.match(applySell(base, { qty: 11, price: 100, fx: {} }).error, /more than you hold/);
    assert.equal(applySell(base, { qty: 0, price: 100, fx: {} }).ok, false);
    assert.equal(applySell(base, { qty: -1, price: 100, fx: {} }).ok, false);
    assert.equal(applyBuy(base, { qty: 0, price: 100, fx: {} }).ok, false);
    assert.equal(applyBuy(base, { qty: 1, price: NaN, fx: {} }).ok, false);
  });
});

describe("calculators", () => {
  it("SIP matches Groww: effective monthly rate, contribution at start of month", () => {
    const r = monthlyEffectiveRate(10);
    close(r, Math.pow(1.1, 1 / 12) - 1, 1e-12);
    const sip = computeSip(24000, 10, 10);
    close(sip.returns, 1_954_982, 1);
    assert.equal(sip.invested, 2_880_000);
    assert.equal(sip.chartReturnsLabel, "Est. returns");
    assert.equal(sip.yearly.length, 10);
  });

  it("step-up SIP matches Groww with the same rate convention", () => {
    const plain = computeSip(10000, 12, 2);
    const stepped = computeStepup(10000, 12, 2, 10);
    assert.ok(stepped.invested > plain.invested);
    assert.ok(stepped.hero > plain.hero);
    close(stepped.invested, 10000 * 12 + 11000 * 12, 0.01);
    close(computeStepup(24000, 10, 10, 10).returns, 2_563_396, 1);
  });

  it("combines SIP and lumpsum, and step-up only raises the monthly amount", () => {
    const sip = computeSip(10000, 12, 10);
    const together = computeInvest(10000, 0, 12, 10, false, 10);
    close(together.hero, sip.hero, 0.5);
    close(together.invested, sip.invested, 0.01);
    const lump = computeLumpsum(100000, 12, 10);
    const onlyLump = computeInvest(0, 100000, 12, 10, false, 0);
    close(onlyLump.hero, lump.hero, 0.5);
    const stepped = computeStepup(10000, 12, 2, 10);
    const withStep = computeInvest(10000, 0, 12, 2, true, 10);
    close(withStep.invested, stepped.invested, 0.01);
    close(withStep.hero, stepped.hero, 0.5);
    const both = runCalculator("invest", { monthly: 10000, lump: 50000, rate: 12, years: 10, stepUp: false, step: 10 });
    assert.equal(both.ok, true);
    assert.ok(both.invested > sip.invested);
    assert.ok(validateCalcInputs("invest", { monthly: 0, lump: 0, rate: 12, years: 10 }).some((e) => /SIP or a lumpsum/i.test(e)));
  });

  it("SWP withdraws after each month of growth and stops when the corpus is gone", () => {
    const done = computeSwp(120000, 10000, 0, 2);
    close(done.hero, 0, 0.01);
    close(done.withdrawn, 120000, 0.01);
    assert.equal(done.months, 12);
    assert.equal(done.depleted, true);
    const r = monthlyEffectiveRate(12);
    let fv = 500000;
    let withdrawn = 0;
    for (let t = 1; t <= 12; t++) {
      fv = fv * (1 + r) - 5000;
      withdrawn += 5000;
    }
    const swp = computeSwp(500000, 5000, 12, 1);
    close(swp.hero, fv, 0.5);
    close(swp.withdrawn, withdrawn, 0.01);
    assert.equal(swp.depleted, false);
    const ran = runCalculator("swp", { swpCorpus: 1000000, swpMonthly: 10000, rate: 8, years: 10 });
    assert.equal(ran.ok, true);
    assert.equal(ran.kicker === "Amount left" || ran.kicker === "Corpus finished", true);
  });

  it("lumpsum compounds annually", () => {
    const lump = computeLumpsum(100000, 12, 10);
    close(lump.hero, 100000 * Math.pow(1.12, 10), 0.5);
    assert.equal(lump.invested, 100000);
    assert.equal(lump.chartInvestedLabel, "Invested");
  });

  it("EMI uses reducing-balance formula and principal/interest labels", () => {
    const loan = 2_500_000;
    const rate = 8.5;
    const years = 20;
    const r = rate / 12 / 100;
    const n = years * 12;
    const expected = (loan * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
    const emi = computeEmi(loan, rate, years);
    close(emi.hero, expected, 0.5);
    close(emi.principal, loan, 0.01);
    assert.equal(emi.months, 240);
    assert.equal(emi.chartInvestedLabel, "Principal repaid");
    assert.equal(emi.chartReturnsLabel, "Interest paid");
    const series = chartSeries(emi);
    assert.equal(series.investedLabel, "Principal repaid");
    assert.equal(series.returnsLabel, "Interest paid");
    assert.notEqual(series.returnsLabel, "Est. returns");
    assert.equal(emi.schedule.length, 240);
    close(emi.schedule[0].opening, loan, 0.01);
    close(emi.schedule.at(-1).closing, 0, 1);
  });

  it("EMI extra in a month goes to principal and shortens the remaining loan", () => {
    const base = computeEmi(120000, 12, 1);
    const extra = computeEmi(120000, 12, 1, { 1: 20000 });
    assert.ok(extra.months < base.months);
    assert.ok(extra.interest < base.interest);
    close(extra.schedule[0].extra, 20000, 0.01);
    assert.ok(extra.schedule[0].principal > base.schedule[0].principal);
    close(extra.schedule.at(-1).closing, 0, 1);
    assert.equal(extra.monthsSaved, base.months - extra.months);
    const huge = computeEmi(50000, 12, 2, { 1: 10_000_000 });
    assert.equal(huge.months, 1);
    close(huge.schedule[0].closing, 0, 1);
  });

  it("rejects 0 years, negative amount, NaN, and out-of-range rates", () => {
    assert.ok(validateCalcInputs("sip", { monthly: 0, rate: 12, years: 10 }).length);
    assert.ok(validateCalcInputs("sip", { monthly: -100, rate: 12, years: 10 }).length);
    assert.ok(validateCalcInputs("sip", { monthly: 1000, rate: 12, years: 0 }).length);
    assert.ok(validateCalcInputs("sip", { monthly: NaN, rate: 12, years: 10 }).length);
    assert.ok(validateCalcInputs("emi", { loan: 100000, loanRate: 0, tenure: 20 }).length);
    const bad = runCalculator("sip", { monthly: 0, rate: 12, years: 0 });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /cannot be 0 or negative/i.test(e)));
    assert.ok(bad.errors.some((e) => /1 year/i.test(e)));
  });

  it("rejects more than 50 years and amounts above calculator caps", () => {
    const long = validateCalcInputs("sip", { monthly: 10000, rate: 12, years: 1000 });
    assert.ok(long.some((e) => /50 years/i.test(e)));
    const sipCap = validateCalcInputs("sip", { monthly: 200001, rate: 12, years: 10 });
    assert.ok(sipCap.some((e) => /2,00,000/.test(e)));
    const lumpCap = validateCalcInputs("lumpsum", { lump: 10000001, rate: 12, years: 10 });
    assert.ok(lumpCap.some((e) => /1,00,00,000/.test(e)));
    const emiCap = validateCalcInputs("emi", { loan: 20000001, loanRate: 8.5, tenure: 20 });
    assert.ok(emiCap.some((e) => /2,00,00,000/.test(e)));
    assert.equal(clampCalc("years", 1000), 50);
    assert.equal(clampCalc("monthly", 500000), 200000);
  });
});

describe("Indian rupee grouping", () => {
  it("formats lakhs and crores with en-IN separators", () => {
    assert.equal(formatInrGroup(200000), "2,00,000");
    assert.equal(formatInrGroup(10000000), "1,00,00,000");
    assert.equal(formatInrGroup(20000000), "2,00,00,000");
    assert.ok(formatInr(200000).includes("2,00,000"));
    assert.equal(parseInrInput("2,00,000"), 200000);
    assert.equal(parseInrInput("₹1,00,00,000"), 10000000);
  });
});

describe("spend stats", () => {
  it("splits this month and YTD from a fixed now", () => {
    const now = new Date("2026-09-08T12:00:00");
    const stats = spendStats(
      [
        { date: "2026-09-01", amount: 100, category: "Food", type: "Our Expense" },
        { date: "2026-08-01", amount: 50, category: "Travel", type: "My Expense" },
        { date: "2025-09-01", amount: 999, category: "Food", type: "Our Expense" },
      ],
      now
    );
    assert.equal(stats.monthTotal, 100);
    assert.equal(stats.yearTotal, 150);
    assert.equal(stats.byCat.Food, 100);
    assert.equal(stats.byMonth[7].total, 50);
    assert.equal(stats.byMonth[8].total, 100);
    const ours = spendStats(
      [
        { date: "2026-09-01", amount: 100, category: "Food", type: "Our Expense" },
        { date: "2026-09-01", amount: 40, category: "Food", type: "My Expense" },
      ],
      now,
      "Our Expense"
    );
    assert.equal(ours.monthTotal, 100);
    assert.equal(ours.byType["Our Expense"], 100);
    assert.equal(ours.byType["My Expense"], undefined);
  });
});

describe("expense filters and grouping", () => {
  const rows = [
    { date: "2026-09-08", amount: 200, type: "Home Expense", category: "Medicine", account: "UPI", notes: "Train ticket" },
    { date: "2026-09-07", amount: 50, type: "My Expense", category: "Food", account: "Cash", notes: "Lunch" },
    { date: "2026-08-01", amount: 80, type: "Home Expense", category: "Medicine", account: "UPI", notes: "pharmacy" },
  ];
  it("greps notes case-insensitively and can limit by month/type", () => {
    const found = filterExpenses(rows, { notes: "train ticket" });
    assert.equal(found.length, 1);
    assert.equal(found[0].amount, 200);
    const month = filterExpenses(rows, { month: "2026-09", type: "Home Expense" });
    assert.equal(sumAmounts(month), 200);
  });
  it("builds category and type pies from independent filters", () => {
    const cat = groupSpend(filterExpenses(rows, { month: "2026-09", type: "Home Expense" }), "category");
    assert.equal(cat.Medicine, 200);
    assert.equal(cat.Food, undefined);
    const types = groupSpend(filterExpenses(rows, { month: "2026-09", category: "Food" }), "type");
    assert.equal(types["My Expense"], 50);
    assert.equal(types["Home Expense"], undefined);
  });
  it("yearly bars follow the selected year", () => {
    const y2026 = yearlyByMonth(rows, "2026");
    assert.equal(y2026[7].total, 80);
    assert.equal(y2026[8].total, 250);
  });
});

describe("holding sort", () => {
  const rows = [
    { name: "A", market: 100, gain: 10, gainPct: 0.1, cost: 90 },
    { name: "B", market: 50, gain: 40, gainPct: 0.8, cost: 10 },
  ];
  it("sorts profit high to low and current low to high", () => {
    assert.equal(sortHoldings(rows, "gain-desc")[0].name, "B");
    assert.equal(sortHoldings(rows, "market-asc")[0].name, "B");
    assert.equal(sortHoldings(rows, "gainPct-desc")[0].name, "B");
    assert.equal(sortHoldings(rows, "cost-desc")[0].name, "A");
  });
  it("defaults to alphabetical name order", () => {
    const mixed = [{ name: "Reliance" }, { name: "HDFC Bank" }, { name: "Adani Ports" }];
    assert.deepEqual(sortHoldings(mixed).map((r) => r.name), ["Adani Ports", "HDFC Bank", "Reliance"]);
    assert.equal(sortHoldings(mixed, "name-desc")[0].name, "Reliance");
  });
  it("lists distinct platforms and matches case-insensitively", () => {
    const list = uniquePlatforms([
      { platform: "Zerodha" },
      { platform: "zerodha" },
      { platform: " Groww " },
      { platform: "" },
      { platform: "ICICIDirect" },
    ]);
    assert.deepEqual(list, ["Groww", "ICICIDirect", "Zerodha"]);
    assert.equal(matchesPlatform({ platform: "Zerodha" }, ""), true);
    assert.equal(matchesPlatform({ platform: "Zerodha" }, "zerodha"), true);
    assert.equal(matchesPlatform({ platform: "Groww" }, "Zerodha"), false);
  });
});

describe("XIRR", () => {
  it("matches the Excel sample cash flows", () => {
    const res = xirr([
      { date: "2008-01-01", amount: -10000 },
      { date: "2008-03-01", amount: 2750 },
      { date: "2008-10-30", amount: 4250 },
      { date: "2009-02-15", amount: 3250 },
      { date: "2009-04-01", amount: 2750 },
    ]);
    assert.equal(res.ok, true);
    close(res.rate, 0.373362535, 1e-5);
  });
  it("rejects cash flows that cannot produce a rate", () => {
    assert.equal(xirr([{ date: "2026-01-01", amount: -100 }]).ok, false);
    assert.equal(xirr([
      { date: "2026-01-01", amount: -100 },
      { date: "2026-01-01", amount: 120 },
    ]).ok, false);
  });
  it("portfolio XIRR ignores holdings that have no dated trades", () => {
    const flows = cashflowsForHoldings(
      [
        { id: "in", market: 100000, shares: 1 },
        { id: "fx", market: 120, shares: 1 },
      ],
      [{ holding_id: "fx", side: "buy", date: "2025-07-01", cost_inr: 100 }],
      new Date("2026-07-01")
    );
    assert.deepEqual(flows.map((f) => f.amount).sort((a, b) => a - b), [-100, 120]);
  });
  it("total XIRR includes sold-out holdings held at least a year", () => {
    const flows = portfolioCashflows(
      [
        { id: "keep", market: 200, shares: 1 },
        { id: "gone", market: 0, shares: 0 },
      ],
      [
        { holding_id: "keep", side: "buy", date: "2024-01-01", cost_inr: 100 },
        { holding_id: "gone", side: "buy", date: "2024-01-01", cost_inr: 50 },
        { holding_id: "gone", side: "sell", date: "2025-06-01", proceeds_inr: 60 },
      ],
      new Date("2026-07-01")
    );
    assert.deepEqual(
      flows.map((f) => f.amount).sort((a, b) => a - b),
      [-100, -50, 60, 200]
    );
  });
  it("omits lots held under a year from XIRR cash flows", () => {
    const asOf = new Date("2026-09-08");
    const holdings = [
      { id: "old", market: 200, shares: 1 },
      { id: "new", market: 5000, shares: 1 },
    ];
    const trades = [
      { holding_id: "old", side: "buy", date: "2024-08-01", cost_inr: 100 },
      { holding_id: "new", side: "buy", date: "2026-03-01", cost_inr: 4000 },
    ];
    const flows = cashflowsForHoldings(holdings, trades, asOf);
    assert.deepEqual(flows.map((f) => f.amount).sort((a, b) => a - b), [-100, 200]);
    assert.equal(isXirrEligible(holdings[1], trades, asOf), false);
    assert.equal(isXirrEligible(holdings[0], trades, asOf), true);
  });
  it("average-cost realised matches proceeds minus cost removed", () => {
    const res = replayAverageCost([
      { id: "b", holding_id: "x", side: "buy", qty: 9, price: 1503, date: "2024-10-24", cost_inr: 13527 },
      { id: "s1", holding_id: "x", side: "sell", qty: 1, price: 2330.05, date: "2024-10-28", proceeds_inr: 2330.05 },
      { id: "s2", holding_id: "x", side: "sell", qty: 8, price: 2323.05, date: "2024-10-28", proceeds_inr: 18584.4 },
    ]);
    close(res.realised, 7387.45, 0.02);
    close(res.shares, 0, 1e-9);
  });
  it("sold summaries only include fully closed holdings", () => {
    const rows = soldPositionSummaries(
      [
        { id: "open", name: "Keep", symbol: "KEEP.NS", shares: 10, platform: "Zerodha" },
        { id: "gone", name: "Waaree", symbol: "WAAREEENER.NS", shares: 0, platform: "ICICIDirect" },
      ],
      [
        { holding_id: "open", side: "buy", qty: 10, date: "2024-01-01", cost_inr: 1000 },
        { holding_id: "gone", side: "buy", qty: 9, date: "2024-10-24", cost_inr: 13527 },
        { holding_id: "gone", side: "sell", qty: 9, date: "2024-10-28", proceeds_inr: 20914.45 },
      ]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "gone");
    close(rows[0].realised, 7387.45, 0.02);
    assert.equal(rows[0].firstBuy, "2024-10-24");
    assert.equal(rows[0].lastSell, "2024-10-28");
    assert.equal(rows[0].holdDays, 4);
    assert.equal(rows[0].xirr, null);
    close(rows[0].realised / rows[0].spent, 7387.45 / 13527, 1e-4);
  });
  it("realised breakdown gives profit and the cost of what was sold", () => {
    const res = realisedBreakdown([
      { holding_id: "x", side: "buy", qty: 10, date: "2024-01-01", cost_inr: 1000 },
      { holding_id: "x", side: "sell", qty: 5, date: "2024-06-01", proceeds_inr: 700 },
      { holding_id: "y", side: "buy", qty: 1, date: "2024-01-01", cost_inr: 100 },
      { holding_id: "y", side: "sell", qty: 1, date: "2024-02-01", proceeds_inr: 80 },
    ]);
    close(res.soldCost, 600, 0.01);
    close(res.realised, 180, 0.01);
    close(res.pct, 0.3, 1e-6);
    assert.equal(realisedBreakdown([]).pct, null);
    assert.equal(enrichPortfolio({ trades: [], realised: 50 }).realisedPct, null);
  });
  it("sold summaries report XIRR for holds over a year and for losses", () => {
    const rows = soldPositionSummaries(
      [
        { id: "win", name: "Win", symbol: "W", shares: 0 },
        { id: "lose", name: "Lose", symbol: "L", shares: 0 },
      ],
      [
        { holding_id: "win", side: "buy", qty: 1, date: "2024-01-01", cost_inr: 100 },
        { holding_id: "win", side: "sell", qty: 1, date: "2025-01-01", proceeds_inr: 110 },
        { holding_id: "lose", side: "buy", qty: 1, date: "2024-01-01", cost_inr: 100 },
        { holding_id: "lose", side: "sell", qty: 1, date: "2025-07-01", proceeds_inr: 90 },
      ]
    );
    const win = rows.find((r) => r.id === "win");
    const lose = rows.find((r) => r.id === "lose");
    close(win.xirr, Math.pow(1.1, 365 / 366) - 1, 1e-4);
    assert.ok(lose.xirr < 0 && lose.xirr > -1);
    assert.equal(typeof tradeXirr([...win.trades, ...lose.trades]), "number");
    assert.equal(tradeXirr([{ side: "buy", date: "2024-01-01", cost_inr: 100 }]), null);
  });
  it("open holding trade dates list buy and sell ISO dates", () => {
    const dates = holdingTradeDates("keep", [
      { holding_id: "keep", side: "buy", qty: 5, date: "2024-08-14" },
      { holding_id: "keep", side: "buy", qty: 5, date: "2024-10-09" },
      { holding_id: "keep", side: "sell", qty: 2, date: "2025-01-02" },
      { holding_id: "other", side: "buy", qty: 1, date: "2024-01-01" },
    ]);
    assert.deepEqual(dates.buyDates, ["2024-08-14", "2024-10-09"]);
    assert.deepEqual(dates.sellDates, ["2025-01-02"]);
  });
});

describe("income picture", () => {
  it("suggests the 24th of this month on or after the 24th", () => {
    assert.equal(suggestedSalaryDate(new Date(2026, 8, 24)), "2026-09-24");
    assert.equal(suggestedSalaryDate(new Date(2026, 8, 15)), "2026-08-24");
  });
  it("uses bank cash as current balance and folds unlogged spend into spent", () => {
    const pic = moneyPicture({
      expenses: [{ amount: 10000 }],
      income: [{ amount: 800000, pf: 5000 }],
      accounts: [{ balance: 148000 }],
      fds: [{ invested: 120000, principal: 131047, maturity_amount: 141784.4 }],
      portfolioCost: 200000,
      portfolioMarket: 220000,
      realised: 0,
    });
    assert.equal(pic.since, INCOME_SINCE);
    close(pic.takeHome, 800000, 0.01);
    close(pic.pfEmployee, 5000, 0.01);
    close(pic.pf, 10000, 0.01);
    close(pic.earned, 800000, 0.01);
    close(pic.saved, 148000, 0.01);
    close(pic.invested, 320000, 0.01);
    close(pic.spent, 800000 - 148000 - 320000, 0.01);
    close(pic.haveNow, 148000 + 220000 + 131047, 0.01);
  });
  it("counts employer PF equal to the employee amount", () => {
    const pic = moneyPicture({ income: [{ amount: 80000, pf: 4946 }] });
    close(pic.pfEmployee, 4946, 0.01);
    close(pic.pf, 9892, 0.01);
  });
  it("adds dividends and other income to incoming", () => {
    const pic = moneyPicture({
      expenses: [{ amount: 10000 }],
      income: [
        { amount: 80000, kind: "salary" },
        { amount: 5000, kind: "dividend" },
        { amount: 3000, kind: "other" },
      ],
      accounts: [{ balance: 27000 }],
      fds: [{ invested: 20000, principal: 21000 }],
      portfolioCost: 30000,
    });
    close(pic.incoming, 88000, 0.01);
    close(pic.dividends, 5000, 0.01);
    close(pic.other, 3000, 0.01);
    close(pic.invested, 50000, 0.01);
    close(pic.saved, 27000, 0.01);
    close(pic.spent, 88000 - 27000 - 50000, 0.01);
    assert.equal(parseIncomeKind("other"), "other");
  });
  it("does not drop spent below logged expenses", () => {
    const pic = moneyPicture({
      expenses: [{ amount: 50000 }],
      income: [{ amount: 80000 }],
      accounts: [{ balance: 70000 }],
    });
    close(pic.spent, 50000, 0.01);
    close(pic.saved, 70000, 0.01);
  });
  it("overview buckets expose till now and this month", () => {
    const buckets = overviewBuckets({
      now: new Date(2026, 8, 15),
      expenses: [{ amount: 10000, date: "2026-09-02" }],
      income: [{ amount: 500000, date: "2026-01-24" }, { amount: 80000, date: "2026-08-24" }],
      accounts: [{ balance: 50000 }],
      fds: [{ invested: 120000, principal: 131047 }],
      portfolioCost: 200000,
      trades: [{ side: "buy", date: "2026-09-10", cost_inr: 5000 }],
    });
    close(buckets.till.invested, 320000, 0.01);
    close(buckets.till.primary, 50000, 0.01);
    close(buckets.till.spent, 580000 - 50000 - 320000, 0.01);
    close(buckets.month.spent, 10000, 0.01);
    close(buckets.month.invested, 5000, 0.01);
    close(buckets.month.primary, 0, 0.01);
  });
  it("FD sleeve uses estimated current when no maturity date is set", () => {
    const fd = fdSleeve([{ invested: 120000, principal: 131047, maturity_amount: 141784.4 }]);
    close(fd.cost, 120000, 0.01);
    close(fd.market, 131047, 0.01);
    close(fd.gain, 11047, 0.01);
    assert.equal(fd.count, 1);
  });
  it("grows FD current between cycle start and maturity", () => {
    const hdfc = {
      invested: 120000,
      principal: 131047,
      roi: 6.35,
      years: 1.25,
      maturity_date: "2027-03-31",
      auto_renew: true,
      maturity_amount: 141784.4,
    };
    const v = fdValue(hdfc, new Date(2026, 8, 15));
    assert.equal(v.status, "active");
    assert.ok(v.current > 131047);
    assert.ok(v.current < 141784.4);
    close(v.invested, 120000, 0.01);
    close(v.maturity, 141784.4, 0.01);
  });
  it("pays a matured FD into current balance when it is not renewed", () => {
    const hdfc = {
      invested: 120000,
      principal: 131047,
      roi: 6.35,
      years: 1.25,
      maturity_date: "2027-03-31",
      auto_renew: false,
      maturity_amount: 141784.4,
    };
    const v = fdValue(hdfc, new Date(2027, 3, 1));
    assert.equal(v.closed, true);
    close(v.payout, 141784.4, 0.01);
    close(v.current, 0, 0.01);
    const pic = moneyPicture({
      fds: [hdfc],
      accounts: [{ balance: 148000 }],
      now: new Date(2027, 3, 1),
    });
    close(pic.saved, 148000 + 141784.4, 0.01);
    close(pic.invested, 0, 0.01);
  });
  it("rolls an auto-renewed FD into a new term after maturity", () => {
    const hdfc = {
      invested: 120000,
      principal: 131047,
      roi: 6.35,
      years: 1.25,
      maturity_date: "2027-03-31",
      auto_renew: true,
      maturity_amount: 141784.4,
    };
    const v = fdValue(hdfc, new Date(2027, 2, 31));
    assert.equal(v.closed, false);
    assert.equal(v.status, "renewed");
    close(v.invested, 120000, 0.01);
    close(v.current, 141784.4, 1);
    assert.equal(v.matures, "2028-06-30");
    const end = addMonths(new Date(2027, 2, 31), 15);
    assert.equal(`${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`, "2028-06-30");
  });
  it("year and month splits leftover take-home against buys and spend", () => {
    const now = new Date(2026, 8, 15);
    const split = flowSplit({
      now,
      grain: "year",
      income: [
        { date: "2026-01-24", amount: 100000 },
        { date: "2025-12-24", amount: 90000 },
      ],
      expenses: [
        { date: "2026-02-01", amount: 20000 },
        { date: "2025-02-01", amount: 5000 },
      ],
      trades: [
        { side: "buy", date: "2026-03-01", cost_inr: 30000 },
        { side: "sell", date: "2026-04-01", cost_inr: 99999 },
      ],
    });
    close(split.earned, 100000, 0.01);
    close(split.spent, 20000, 0.01);
    close(split.invested, 30000, 0.01);
    close(split.have, 50000, 0.01);
    close(split.saved, 50000, 0.01);
    assert.equal(split.savedPct + split.investedPct + split.spentPct, 100);
    assert.deepEqual(splitPercents([50, 30, 20]), [50, 30, 20]);
    const month = flowSplit({
      now,
      grain: "month",
      income: [{ date: "2026-08-24", amount: 80000 }],
      expenses: [{ date: "2026-09-02", amount: 10000 }],
      trades: [{ side: "buy", date: "2026-08-01", cost_inr: 40000 }],
    });
    close(month.earned, 0, 0.01);
    close(month.spent, 10000, 0.01);
    close(month.invested, 0, 0.01);
    close(month.have, 0, 0.01);
    close(month.saved, 0, 0.01);
    assert.equal(month.spentPct, 100);
  });
  it("floors saved at zero when spend and buys exceed incoming", () => {
    const split = flowSplit({
      now: new Date(2026, 8, 15),
      grain: "month",
      income: [{ date: "2026-09-24", amount: 10000 }],
      expenses: [{ date: "2026-09-02", amount: 8000 }],
      trades: [{ side: "buy", date: "2026-09-03", cost_inr: 5000 }],
    });
    close(split.saved, 0, 0.01);
    assert.equal(split.savedPct, 0);
    assert.ok(split.investedPct > 0);
    assert.ok(split.spentPct > 0);
  });
});
