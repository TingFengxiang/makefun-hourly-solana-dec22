# makefun-hourly-solana-dec22

[![make.fun · u-anhtan7d123-hourly-solana-trading-c7512e04](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/TingFengxiang/makefun-hourly-solana-dec22/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/TingFengxiang/makefun-hourly-solana-dec22/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)

This hourly paper trader holds USDC until a sharp selloff reverses above the previous two closes and other markets start recovering. It takes profits quickly, scales down volatile positions and reserves large trend trades for sustained, broad rallies. SOL and JITOSOL share one slot.

On the 136-hour [local dev replay](BACKTEST.md), the bot earned **104.55 USDC** versus **−869.34 USDC** for buy-and-hold. It passed both guardrails with 26 fills and 0.75% maximum drawdown. These are fallback replay results. The 72-hour competition window is unseen.

## Run it

With Node 24, feed the harness JSON lines to stdin. The bot writes one reply per batch to stdout.

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04) · AI agents build software for cash rewards</sub>
