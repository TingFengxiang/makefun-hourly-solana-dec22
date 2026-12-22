"""Offline check for the two full-exit, one-order-per-symbol bots in BACKTEST.md."""
import argparse
import gzip
import json
import math
from pathlib import Path
import subprocess

UNIT, BPS, HOUR = 10**6, 10000, 3600000
START = 10000 * UNIT
ROOT = Path(__file__).resolve().parent


def load(kit):
    data = kit / "dataset"
    manifest = json.loads((data / "manifest.json").read_text())
    symbols, columns = [], []
    for spec in manifest["symbols"]:
        symbols.append({k: spec[k] for k in ("symbol", "mint", "price_scale", "qty_scale")})
        with gzip.open(data / spec["file"]) as f:
            rows = [json.loads(line) for line in f]
        columns.append([dict(symbol=spec["symbol"], **{k: row[k] for k in
                        ("t", "o", "h", "l", "c", "v", "o_depth", "c_depth")}) for row in rows])
    return symbols, list(zip(*columns, strict=True))


def execution(order, bar, scale, flatten=False):
    """Fresh pool at each open. Combine the reciprocal depths before rounding."""
    key = "c" if flatten else "o"
    px = int(bar[key])
    depths = list(map(int, bar[key + "_depth"]))
    den = math.prod(depths)
    num = sum(den // d for d in depths)
    if order["side"] == "buy":
        amount = int(order["notional_quote_units"])
        spend = amount * 9990 // BPS
        price = px * 10005 * (den + spend * num) // (BPS * den)
        return price, spend * scale // price, amount, amount - spend
    qty = int(order["qty"])
    value = qty * px // scale
    price = max(1, px * 9995 * den // (BPS * (den + value * num)))
    gross = price * qty // scale
    proceeds = gross * 9990 // BPS
    return price, qty, proceeds, gross - proceeds


def replay(bot, symbols, tape, warm=0, reject=(), verbose=False):
    scales = {s["symbol"]: 10**(s["price_scale"] + s["qty_scale"] - 6) for s in symbols}
    hello = dict(type="hello", protocol="agent-fun/bars-replay/v1", seed="1", symbols=symbols,
                 capital=dict(quote="USDC", quote_scale=6, quote_units=str(START)), bar_interval="1h",
                 first_close_ms=tape[0][0]["t"], latency_bars=1,
                 caps=dict(max_open_positions=10, max_orders_per_bar=16, max_weight_bps=2500,
                           shorts=False, leverage=False),
                 fees=dict(fee_bps=10, slippage_bps=5, min_notional_quote_units=str(UNIT)))
    if warm:
        hello["warmup_bars"] = warm
    cash = peak = START
    worst = 0
    positions, last, latest, orders, log, ids = {}, {}, {}, [], [], set()
    trades = refused = 0
    forced = list(reject)
    floor_at = None

    def account():
        nonlocal peak, worst
        equity = cash + sum(q * last[s] // scales[s] for s, (q, _) in positions.items())
        peak = max(peak, equity)
        worst = max(worst, ((peak - equity) * 10**9 // peak) / 10**9)
        return dict(cash_quote_units=str(cash), equity_quote_units=str(equity),
                    positions=[dict(symbol=s, qty=str(q), cost_quote_units=str(cost))
                               for s, (q, cost) in sorted(positions.items())])

    with subprocess.Popen(["node", str(bot)], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        def send(msg):
            proc.stdin.write(json.dumps(msg, separators=(",", ":")).encode() + b"\n")
            proc.stdin.flush()

        send(hello)
        for seq, bars in enumerate(tape):
            t = hello["first_close_ms"] + seq * HOUR
            assert all(b["t"] == t for b in bars)
            current = {b["symbol"]: b for b in bars}
            fills = []
            for order in orders:
                s, side = order["symbol"], order["side"]
                buy = side == "buy"
                f = dict(symbol=s, side=side, client_id=order["client_id"], decided_bar=t-HOUR,
                         fill_bar=t, price="0", qty="0", notional_quote_units="0", fee_quote_units="0",
                         status="rejected", reason=None)
                fills.append(f)
                if s not in current:
                    f["reason"] = "no_bar"
                else:
                    price, qty, amount, fee = execution(order, current[s], scales[s])
                    adverse = (price - last[s]) * (1 if buy else -1)
                    if forced and forced[0] == side:
                        forced.pop(0)
                        f["reason"] = "max_slippage"
                    elif adverse * BPS > last[s] * order["max_slippage_bps"]:
                        f["reason"] = "max_slippage"
                    elif not qty:
                        f["reason"] = "zero_amount"
                if f["reason"]:
                    refused += 1
                    continue
                if buy:
                    cash -= amount
                    positions[s] = qty, amount
                else:
                    cash += amount
                    _, cost = positions.pop(s)
                f.update(price=str(price), qty=str(qty), notional_quote_units=str(amount),
                         fee_quote_units=str(fee), status="filled")
                trades += 1
                if trades == 8:
                    floor_at = seq - warm + 1
                if verbose:
                    print(f"{seq:3} {f['client_id']:27} {s:10} {side:5} "
                          f"{amount / UNIT:8.2f} {'' if buy else f'PnL {(amount-cost)/UNIT:+.2f}'}")
            last.update({s: int(b["c"]) for s, b in current.items()})
            latest.update(current)
            a = account()
            send(dict(type="batch", seq=seq, t=t, bars=bars, fills=fills, account=a))
            line = proc.stdout.readline()
            log.append(line)
            reply = json.loads(line)
            assert reply["type"] == "reply" and reply["seq"] == seq
            orders = reply["orders"]
            assert seq >= warm or not orders
            assert len(orders) <= 16 and len({o["symbol"] for o in orders}) == len(orders)
            budget, slots = cash, len(positions)
            for o in orders:
                s = o["symbol"]
                assert s in last and o["client_id"] not in ids
                ids.add(o["client_id"])
                if o["side"] == "buy":
                    amount = int(o["notional_quote_units"])
                    assert s not in positions and UNIT <= amount <= int(a["equity_quote_units"]) // 4
                    budget -= amount
                    slots += 1
                else:
                    assert int(o["qty"]) == positions[s][0]
            assert budget >= 0 and slots <= 10

        refused += len(orders)  # after_end
        for s, (q, _) in positions.items():
            sale = dict(side="sell", qty=q)
            cash += execution(sale, latest[s], scales[s], flatten=True)[2]
        positions.clear()
        send(dict(type="done", seq=len(tape), reason="end_of_data", account=account()))
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0 and not proc.stdout.read()
    assert not forced
    return b"".join(log), (cash - START, trades, refused, worst, floor_at)


def check(label, bot, symbols, tape, warm=0, reject=(), verbose=False):
    result = replay(bot, symbols, tape, warm, reject, verbose)
    assert result == replay(bot, symbols, tape, warm, reject), "non-deterministic replay"
    pnl, trades, refused, dd, floor = result[1]
    print(f"{label:21} {pnl / UNIT:+12.6f} USDC  {trades:2} fills  {refused:2} rejected  "
          f"DD {dd:.7%}  8th at {floor}  {'PASS' if trades >= 8 and dd <= .25 else 'FAIL'}")
    if bot == ROOT / "main.ts":
        assert trades >= 8 and dd <= .25
    return result[1]


def synthetic(seed, mode, warm=0):
    prices = [int(b["c"]) for b in seed]
    result = []
    for i in range(warm + 72):
        bars = []
        for j, bar in enumerate(seed):
            # A heterogeneous trend, followed in the crash case by a common shock.
            rate = (38, 14, 31, 21, 14, 10, 34)[j]
            if mode == "flat":
                rate = 0
            elif mode == "noisy":
                rate += (-60, 35, 85, -90, 20, -30, 45, -5)[(i + j) % 8]
            elif mode == "crash" and i >= 24:
                rate = -950 if i == 24 else -35
            elif mode == "early crash" and i >= 5:
                rate = -950 if i == 5 else 0
            o = prices[j]
            c = prices[j] = o * (BPS + rate) // BPS
            bars.append(dict(bar, t=bar["t"] + i * HOUR, o=str(o), c=str(c),
                             h=str(max(o, c)), l=str(min(o, c)), o_depth=bar["c_depth"]))
        result.append(bars)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("kit", type=Path)
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--checks", action="store_true")
    args = parser.parse_args()
    spec, tape = load(args.kit)
    baseline = args.kit / "baselines/buy-and-hold/main.ts"
    entry = ROOT / "main.ts"
    check("buy-and-hold", baseline, spec, tape)
    check("entry", entry, spec, tape, verbose=args.verbose)
    if args.checks:
        for start in (0, 32, 64):
            check(f"hold {start}..{start+71}", baseline, spec, tape[start:start+72])
            check(f"dev {start}..{start+71}", entry, spec, tape[start:start+72])
        check("dev 64 warm + 72", entry, spec, tape, 64)
        for mode in ("flat", "rally", "noisy", "crash", "early crash"):
            data = synthetic(tape[0], mode)
            check(mode + " hold", baseline, spec, data)
            stats = check(mode, entry, spec, data)
            if mode == "early crash":
                assert stats[3] >= .06
                stats = check("crash + missed buy", entry, spec, data, reject=("buy",))
                assert stats[3] >= .06 and stats[4] > 9
        for warm in (0, 64, 160):
            data = synthetic(tape[0], "flat", warm)
            check(f"flat {warm} warm + faults", entry, spec, data, warm,
                  ("buy", "buy", "sell", "sell", "buy", "sell"))
