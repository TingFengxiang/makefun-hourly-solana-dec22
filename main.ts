import { BPS, runBars, type Bar, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

type Setup = 'reclaim' | 'continuation' | 'probe';
type Ticket = { setup: Setup; range: number };
type PositionPlan = Ticket & { since: number; best: number; closing: boolean };
type Candle = { close: number; range: number };

const tape = new Map<string, Candle[]>();
const submitted = new Map<string, Ticket>();
const plans = new Map<string, PositionPlan>();
const restUntil = new Map<string, number>();
const MIN_FILLS = 8;
const EXPECTED_HOURS = 72;
let trades = 0;
let highWater = 0n;
let brake = false;

const inBounds = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const smaller = (a: bigint, b: bigint) => a < b ? a : b;
const group = (symbol: string) => symbol === 'JITOSOL' ? 'SOL' : symbol;
const change = (now: number, then: number) => 10000 * (now / then - 1);

// Correlation of the recent closes with time. A smooth climb scores near
// one, while a V-shaped retracement has little linear trend.
function consistency(xs: number[]) {
  const middle = (xs.length - 1) / 2;
  const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  let covariance = 0, timeVar = 0, priceVar = 0;
  for (let i = 0; i < xs.length; i++) {
    const t = i - middle, y = xs[i] - mean;
    covariance += t * y;
    timeVar += t * t;
    priceVar += y * y;
  }
  return priceVar > 0 ? covariance / Math.sqrt(timeVar * priceVar) : 0;
}

// Work in basis points so a common rule applies across price scales.
function observe(bar: Bar) {
  const { symbol } = bar;
  const series = tape.get(symbol) ?? [];
  const close = Number(bar.c), high = Number(bar.h), low = Number(bar.l);
  const prev = series.at(-1)?.close ?? Number(bar.o);
  const tr = 10000 * (Math.max(high, prev) - Math.min(low, prev)) / prev;
  series.push({ close, range: tr });
  if (series.length > 24) series.shift();
  tape.set(symbol, series);

  const prices = series.map(x => x.close);
  const n = prices.length - 1;
  const back = (k: number) => prices[Math.max(0, n - k)];
  const ranges = series.slice(-14);
  const range = Math.max(45, ranges.reduce((sum, x) => sum + x.range, 0) / ranges.length);
  const hour = change(close, prev), fast = change(close, back(4)), slow = change(close, back(12));
  const fit = consistency(prices.slice(-16));
  const advance = n >= 4 && fit >= 0.65 && fast > 0.55 * range && slow > range;
  const leader = advance && hour > -0.3 * range && hour < 2.5 * range &&
    close >= Math.max(...prices.slice(-6)) * (1 - 0.6 * range / 10000);
  const strength = (slow + fast) / Math.sqrt(range);

  // Measure the liquidation at its lowest close, before the recovery.
  // A green candle alone cannot confirm it. Clear both preceding closes.
  let rebound = 0;
  if (n >= 10 && close > Math.max(back(1), back(2), Number(bar.o)) &&
      close >= low + 0.6 * (high - low)) {
    const bottom = Math.min(...prices.slice(-4, -1));
    const j = prices.lastIndexOf(bottom);
    const draw = -change(bottom, Math.max(...prices.slice(0, j)));
    const bounce = change(close, bottom);
    let distance = 0;
    for (let i = j - 5; i <= j; i++) distance += Math.abs(prices[i] - prices[i - 1]);
    const pressure = distance > 0 ? (prices[j - 6] - bottom) / distance : 0;
    const recentDrop = -change(bottom, prices[j - 6]);
    if (pressure >= 0.5 && recentDrop >= 1.75 * range && draw >= Math.max(350, 3 * range) &&
        bounce >= 0.55 * range && bounce <= 0.6 * draw) {
      rebound = pressure * (draw - bounce) / range;
    }
  }
  return { symbol, close, hour, fast, slow, range, fit, advance, leader, strength, rebound };
}
type Reading = ReturnType<typeof observe>;

function settle(batch: Batch) {
  for (const fill of batch.fills) {
    const { symbol, side, client_id } = fill;
    if (fill.status === 'rejected') {
      if (side === 'buy') restUntil.set(symbol, batch.seq + 2);
      continue;
    }
    trades++;
    if (side === 'buy') {
      const ticket = submitted.get(client_id)!;
      plans.set(symbol, { ...ticket, best: Number(fill.price), since: batch.seq, closing: false });
    } else {
      const plan = plans.get(symbol)!;
      if (plan.setup !== 'probe') restUntil.set(symbol, batch.seq + 3);
      plans.delete(symbol);
    }
  }
  submitted.clear();
}

function exitSignal(p: PositionPlan, r: Reading, age: number, gain: number, weak: boolean) {
  p.best = Math.max(p.best, r.close);
  const retreat = -change(r.close, p.best);
  if (p.setup === 'reclaim') {
    return gain <= -inBounds(1.5 * p.range, 115, 300) ||
      retreat >= inBounds(1.2 * p.range, 95, 230) ||
      gain >= inBounds(1.35 * p.range, 110, 240) || age >= 5;
  }
  return gain <= -inBounds(2 * p.range, 150, 380) ||
    retreat >= inBounds(2.1 * p.range, 160, 400) ||
    (weak && r.fast < 0) || (age >= 12 && (gain < 60 || r.slow <= 0));
}

function decide(state: BarsState, batch: Batch): OrderInput[] {
  const readings = batch.bars.map(observe);
  if (state.warmingUp) return [];
  settle(batch);
  const elapsed = batch.seq - state.warmupBars;
  const { caps, fees } = state.hello;
  const lot = BigInt(fees.min_notional_quote_units);
  if (!highWater) highWater = BigInt(state.hello.capital.quote_units);
  if (state.equity > highWater) highWater = state.equity;
  brake ||= state.equity * 100n <= highWater * 94n;

  // One breadth vote per independent market, including one for the SOL pair.
  const votes = (test: (r: Reading) => boolean) =>
    new Set(readings.filter(test).map(r => group(r.symbol))).size;
  const breadth = votes(r => r.advance);
  const strong = breadth >= 5 &&
    votes(r => r.advance && r.fit >= 0.8 && r.slow > 1.65 * r.range) >= 4;
  const recovering = votes(r => r.hour > 0) >= 3;

  const orders: OrderInput[] = [];
  for (const [symbol, pos] of state.positions) {
    const plan = plans.get(symbol)!;
    const r = readings.find(x => x.symbol === symbol);
    const gain = change(Number(state.value(symbol, pos.qty)), Number(pos.cost));
    const retry = plan.closing;
    plan.closing ||= brake || plan.setup === 'probe' || (elapsed >= EXPECTED_HOURS - 10 && trades < MIN_FILLS) ||
      (!!r && exitSignal(plan, r, batch.seq - plan.since + 1, gain, breadth < 3));
    if (plan.closing && orders.length < caps.max_orders_per_bar) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: retry || brake ? 10000 : 1100 });
    }
  }

  // The portfolio at decision time still owns everything offered for sale.
  const occupied = new Set([...state.positions.keys()].map(group));
  const available = readings.filter(r => (restUntil.get(r.symbol) ?? 0) <= batch.seq);
  let cash = state.cash;
  const room = () => caps.max_open_positions - state.positions.size - submitted.size;
  function enter(r: Reading, setup: Setup, size: bigint) {
    const { symbol, range } = r;
    if (room() <= 0 || occupied.has(group(symbol)) || orders.length >= caps.max_orders_per_bar) return;
    size = smaller(size, smaller(cash, state.weightRoom(symbol)));
    if (size < lot) return;
    const impact = Number(state.impactBps(symbol, size) ?? 0n);
    const limit = setup === 'probe' ? 450 :
      Math.min(230, Math.ceil(inBounds(range, 85, 185)) + fees.slippage_bps + impact);
    const client_id = setup + '-' + batch.seq + '-' + symbol;
    orders.push({ side: 'buy', symbol, client_id, notional_quote_units: size, max_slippage_bps: limit });
    submitted.set(client_id, { setup, range });
    occupied.add(group(symbol));
    cash -= size;
  }

  if (!brake) {
    const reserveBps = strong ? 500 : breadth >= 4 ? 6000 : 6800;
    const reserve = state.equity * BigInt(reserveBps) / BPS;
    const ranked = available.slice().sort((a, b) => b.rebound - a.rebound || b.strength - a.strength);
    for (const r of ranked) {
      const dip = r.rebound > 0 && recovering;
      if (!dip && !(breadth >= 4 && r.leader)) continue;
      if (!dip && !strong && occupied.size >= 2) continue;
      const base = dip ? (breadth >= 3 ? 2050 : 1450) : (strong ? 2350 : 1050);
      const weight = Math.floor(base * inBounds(105 / r.range, 0.35, 1));
      const target = state.equity * BigInt(weight) / BPS;
      if (cash - reserve >= target / 2n) {
        enter(r, dip ? 'reclaim' : 'continuation', smaller(target, cash - reserve));
      }
    }
  }

  // Count executions only. Leave ample time to replace rejected attempts.
  const due = Math.min(MIN_FILLS, 2 * Math.floor((elapsed + 1) / 11));
  // Early on, give existing trades time to exit. From hour 49 onward
  // keep trying even if an unrelated order is repeatedly rejected.
  const waiting = elapsed < 48 ? state.positions.size + 2 * submitted.size : 0;
  const freshProbe = [...plans.values()].some(p => p.setup === 'probe' && p.since === batch.seq);
  if (trades + waiting < due && !freshProbe) {
    available.sort((a, b) => a.range - b.range);
    for (const r of available) {
      const count = submitted.size;
      enter(r, 'probe', 5n * 10n ** BigInt(state.hello.capital.quote_scale));
      if (submitted.size > count) break;
    }
  }
  return orders;
}

await runBars({ onBatch: decide });
