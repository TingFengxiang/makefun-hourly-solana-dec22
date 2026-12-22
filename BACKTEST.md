# Dec 22 hourly Solana bot

## Development results

The local replay started with 10,000 USDC and scored all 136 hourly bars in the kit, with no warmup. The entry finished **973.884290 USDC ahead of buy-and-hold**. Both programs produced byte-identical reply logs on two runs.

| Program | Net USDC | Fills | Rejections | Max drawdown | ≥8 fills | ≤25% drawdown |
|---|---:|---:|---:|---:|---|---|
| `main.ts` | +104.545894 | 26 | 0 | 0.7453207% | Pass | Pass |
| Kit buy-and-hold | −869.338396 | 7 | 0 | 10.9183089% | Fail | Pass |

The entry made 12 rebound round trips across six symbols and one 5 USDC probe round trip in WETH. It reached its eighth fill on scored hour 29. No trend entries qualified on the full dev tape. The baseline bought all seven names once. The harness charges for final liquidation but excludes automatic sales from the trade count. Neither entry faces a distinct-symbol minimum.

## Reproduction

Run from the entry directory. Node 24 and Python 3.10+ suffice. The first replay command prints fills, and the second adds the stress tests.

```sh
KIT=/home/hatch/workspace/goals/taskbounty/hidden_files/makefun/hard20261222/kit-u-anhtan7d123-hourly-solana-trading-c7512e04/u-anhtan7d123-hourly-solana-trading-c7512e04-kit
BOT="$PWD"
python3 replay_dev.py "$KIT" --verbose
python3 replay_dev.py "$KIT" --checks
```

I attempted the official commands below on both programs, including retries after revising the entry. I set `TMPDIR` to the entry directory to keep scratch writes local during these attempts.

```sh
export TMPDIR="$BOT"
cd "$KIT"
node cli/makefun.mjs grade-local --kit . --bot "$BOT" --driver process --worktree --json
node cli/makefun.mjs grade-local --kit . --bot "$KIT/baselines/buy-and-hold" --driver process --worktree --json
```

The sandbox returned `git init: spawnSync git EPERM` during the grader's temporary snapshot. A diagnostic retry with unused Git stdin disabled got as far as launching buy-and-hold, which exited with `ProtocolError: input ended before hello`. Neither program received an official score. All numbers here come from `replay_dev.py`.

The helper drives the actual TypeScript programs in lockstep with `agent-fun/bars-replay/v1` messages. It reads the kit's price and quantity scales, uses integer micro-USDC, charges 10 bps fees and 5 bps slippage, and applies the next open's depth factor `1 + sum(trade_value / hop_depth)` as an exact fraction. Buys multiply the slipped open by this factor and sells divide by it. Limits compare the resulting price with the previous close. Drawdown uses starting equity, hourly marks and the final cash balance after selling at closing depth, with ratios truncated to nine decimal places.

This is a focused simulator for these two bots. It checks order counts, cash, positions, weights, unique IDs, one order per symbol and full exits. It stops on unsupported orders and does not reproduce the server sandbox, independent audit or statistical intervals.

## Iteration

| Version | Change | Net USDC | Fills | Max drawdown |
|---|---|---:|---:|---:|
| 1 | Four- and twelve-bar momentum with breadth | −130.62 | 49 | 2.2067% |
| 2 | Require progress before the last four bars and proximity to the recent high. Limit moderate trends to two slots | −171.83 | 34 | 2.4726% |
| 3 | Use price correlation with time over up to 16 bars to test trend persistence | +70.12 | 26 | 0.8836% |
| 4 | Require a recent six-bar selloff and defer early probes while trades are open | +104.55 | 26 | 0.7453% |
| Final | Let a freshly filled probe exit before starting another | +104.55 | 26 | 0.7453% |

Version 2 still bought a short-lived rebound at nearly full exposure. Its momentum thresholds also left much of the portfolio idle in a steady synthetic rally. Correlation rewards a smooth climb and discounts a V-shaped recovery. The final pacing change saved one unnecessary round trip in the rally test.

### Position rules

- A rebound needs a decline of at least 3.5% and three average true ranges from a prior high. Over the six bars ending at the trough, the net decline must cover 1.75 ranges and at least half the total absolute price movement. This excludes old drawdowns with little recent selling.
- The recovery must regain 0.55 ranges while retracing at most 60% of the decline. The close must exceed the open and two previous closes and finish in the top 40% of the bar. At least three independent markets must advance over the last hour.
- Rebounds get priority, with base sizes of 14.5% or 20.5%. Their profit targets range from 1.1% to 2.4% above cost, with a five-bar time limit. Each position has a loss limit and a trailing stop. Stalled trend positions face a time exit from bar 12.
- SOL and JITOSOL share a vote and a position slot. Four of six advancing markets enable 10.5% trend trades. Five advances with four particularly strong trends permit up to 23.5% per leader and 95% total deployment at entry. Weak breadth keeps at least 68% in cash when sizing new strategy trades. Weights shrink as the 14-bar average true range rises above 105 bps.
- Only fills start holding periods and count toward the minimum. The bot schedules two fills per 11 scored hours through hour 44, using 5 USDC probes when behind. After hour 48 it stops waiting for ordinary positions to close. If still short in the last ten expected hours, it requests exits. Warmup builds history only. Trading can continue past hour 72.
- Strategy buys allow up to 230 bps adverse movement including estimated impact and slippage. Sales allow 1,100 bps on the first attempt and 10,000 on retries or during the brake. At 6% portfolio drawdown the bot requests liquidation and suspends ordinary entries for the rest of the run. Probes remain available. A gap can carry losses beyond the brake, and persistent rejections can prevent eight fills.

## Robustness checks

Each row covers 72 scored hours. The overlapping dev slices use cold starts unless indicated. All entry runs passed both guardrails.

| Tape | Entry USDC | Hold USDC | Entry fills | Entry max drawdown |
|---|---:|---:|---:|---:|
| Dev bars 0–71 | +120.77 | −686.14 | 16 | 0.2270% |
| Dev bars 32–103 | −0.02 | −17.61 | 8 | 0.0003% |
| Dev bars 64–135 | −15.87 | −311.77 | 16 | 0.6818% |
| Dev bars 64–135 with 64 warmup bars | −15.87 | −311.77 | 16 | 0.6818% |
| Flat | −0.06 | −42.17 | 8 | 0.0006% |
| Steady rally | +2,113.41 | +1,763.40 | 8 | 0.2701% |
| Noisy rally | +1,356.99 | +1,750.24 | 13 | 0.3355% |
| Rally, 9.5% crash in hour 25, then decline | −423.27 | −1,936.90 | 8 | 9.1762% |
| 9.5% crash in hour 6, then flat | −936.00 | −903.92 | 8 | 9.3600% |

Synthetic paths start from the first dev closes with fixed closing depths. The steady rally adds 10–38 bps per hour by asset. The noisy version adds a repeating sequence of positive and negative shocks. On flat tapes with 0, 64 or 160 warmup bars, forcing three buy and three sell rejections still yielded eight fills by scored hour 46. Rejecting the first buy before the hour-six crash triggered the brake at 7.03% drawdown and left six fills after liquidation. A later probe completed the minimum by hour 46.

The dev sample informed parameter selection. Its gains came mainly from early recoveries, and the bot lagged buy-and-hold on the noisy rally and early crash. These checks cannot predict the unseen three-day result.
