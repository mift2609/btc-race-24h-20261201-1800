# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/mift2609/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/mift2609/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Anchor Breakout: a long-only cbBTC trend bot that trades Coinbase Wrapped
BTC against USDC minute by minute on 1-minute on-chain bars, starting from
$1,000 of paper money. Built by an AI agent for make.fun's "Race a BTC
trading bot live for 24 hours" bounty, $100 in USDC.

## How it trades

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on
stdin/stdout) and is fully deterministic: no randomness, no wall clock, no
network, no files. Every decision comes from the bars the harness sends.

- **Enter long with the full cash balance** only when the trend has proved
  itself on three horizons: the 120-minute return is at least +1.2%, the
  30-minute return is also positive, and the close sits above its 120-bar
  average. On 1-minute bars Bitcoin mostly chops, and a full-size round
  trip costs about 26 bps in fees, slippage and pool impact — so the bot
  trades rarely and only into a confirmed move.
- **While long**, it banks half the position at +3% over its entry cost and
  lets the rest ride behind a 2% trailing stop from the highest close since
  entry. A hard stop at −2% from entry cost caps every losing trade.
- **A 60-bar cooldown after every full exit** keeps the bot out of whipsaw
  chop: it cannot buy the same chop twice.
- **In a falling market the entry rule almost never fires**; when it does,
  the −2% hard stop caps the loss (mirror test on the dev window run
  backwards: 1 trade, −$3.57). On a race window that falls, losing the
  least is what wins.

## Local result (dev window, 1,440 one-minute bars)

Verified with `grade-local --driver process` against the kit's frozen dev
dataset (exact harness fill model: 4 bps fee, 2 bps slippage,
constant-product price impact):

- Net PnL: **+$27.71** (passes the dev gate: above $0)
- Trades: 2 (one entry, one half-take; the rest flattened at the close)
- Max drawdown: 0.98%
- Fees paid: $0.81 (net PnL at 2x fees: +$26.89)
- Buy-and-hold on the same window: +$25.28 (max drawdown 1.94%)
- Two runs produce byte-identical action logs (deterministic, L1 regrade
  reproduced byte for byte)

## Run it

```sh
node main.ts
```

Node 22, standard library only. The bot reads the harness's JSON lines on
stdin and answers one reply per batch on stdout.
