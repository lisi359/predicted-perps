# Northstar Steady Perps

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/lisi359/predicted-perps/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/lisi359/predicted-perps/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A low-variance crypto perpetuals bot for predicted.gg, built for
MPPM(gamma=10): hourly EMA trend with 24h confirmation on BTC/ETH/SOL,
volatility-scaled sizing, gross exposure capped at 18% of equity,
per-coin cap 8%, low-turnover rebalancing, and drawdown brakes at
-3% (halve) and -6% (flat). Effective leverage stays under 0.2x, so
liquidation is not a realistic outcome.

Run live (outside the sandbox): `CT_API_KEY=... RACE_COMMIT8=<commit8> node node/bot.mjs`
The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to `/output`.
