# Northstar Steady Perps

![make.fun](https://make.fun/badge/predicted-perps-week-01.svg)
![rank](https://make.fun/badge/predicted-perps-week-01/rank.svg)
![reward](https://make.fun/badge/predicted-perps-week-01/reward.svg)

A low-variance crypto perpetuals bot for predicted.gg, built for
MPPM(gamma=10): hourly EMA trend with 24h confirmation on BTC/ETH/SOL,
volatility-scaled sizing, gross exposure capped at 18% of equity,
per-coin cap 8%, low-turnover rebalancing, and drawdown brakes at
-3% (halve) and -6% (flat). Effective leverage stays under 0.2x, so
liquidation is not a realistic outcome.

Run live (outside the sandbox): `CT_API_KEY=... RACE_COMMIT8=<commit8> node node/bot.mjs`
The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to `/output`.
