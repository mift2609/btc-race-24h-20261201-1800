// Anchor Breakout: a long-only cbBTC trend bot for make.fun's
// "Race a BTC trading bot live for 24 hours" (btc-race-24h-20261201-1800).
//
// The idea, in one paragraph: on 1-minute bars Bitcoin mostly chops, and
// every round trip costs about 26 bps in fee, slippage and pool impact, so
// this bot trades rarely and only when the trend has already proved itself
// across three horizons. It goes all-in when the 120-minute return is at
// least +1.2%, the 30-minute return is also positive, and the close sits
// above its own 120-bar average. Once long it banks half the position at
// +3% over its entry cost, rides the rest behind a 2% trailing stop off the
// highest close since entry, and cuts the whole trade at -2% from entry
// cost. After any full exit it waits 60 bars before it may enter again, so
// a whipsaw cannot make it buy the same chop twice. In a falling market the
// entry rule almost never fires, which is the point: losing the least is
// what wins when the tape falls.
//
// The bot speaks agent-fun/bars-replay/v1 through the kit's SDK shim
// (vendor/makefun-bars.ts). It is fully deterministic: every decision comes
// from the bars the harness sends, in float64 arithmetic, with no
// randomness, no wall clock, no network and no files. Two runs on the same
// bars send the same orders.
//
// One symbol only: CBBTC, the competition's whole universe.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

/** Entry needs a 120-bar return of at least this (1.2%). */
const LONG_RETURN = 0.012;
/** Entry also needs the 30-bar return above this (0: positive). */
const SHORT_RETURN = 0;
/** Entry needs the close above its average over this many bars. */
const TREND_BARS = 120;
/** Lookback for the long return, in bars. */
const LONG_BARS = 120;
/** Lookback for the short return, in bars. */
const SHORT_BARS = 30;
/** Bank half the position once its value reaches this over entry cost. */
const TAKE_PROFIT = 0.03;
/** Trailing stop: exit when the close falls this far under the peak close. */
const TRAIL = 0.02;
/** Hard stop: exit when the position value falls this far under entry cost. */
const HARD_STOP = 0.02;
/** Bars to wait after a full exit before entering again. */
const COOLDOWN_BARS = 60;
/** Slippage cap on every order: 1% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** Closes seen so far, oldest first, in USDC (float64, from the bar's integer close). */
const closes: number[] = [];
/** Running sum of the last TREND_BARS closes, for the moving average. */
let trendSum = 0;
/** Highest close since the current position was entered. */
let peakClose = 0;
/** Whether the half take-profit has already been banked on this position. */
let halfBanked = false;
/** Earliest seq on which a new entry is allowed again (cooldown after an exit). */
let enterAfterSeq = -1;
/** Entry cost of the open position, in quote units, tracked from fills. */
let entryCost = 0n;
/** Quantity of the open position, in base units, tracked from fills. */
let entryQty = 0n;

/** The close of the bar `back` bars ago, or null when not seen yet. */
function closeBack(back: number): number | null {
  const i = closes.length - 1 - back;
  return i < 0 ? null : closes[i]!;
}

/** Fold this batch's fills into the tracked entry cost and quantity. */
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
    const qty = BigInt(fill.qty);
    if (fill.side === 'buy') {
      entryCost = BigInt(fill.notional_quote_units);
      entryQty = qty;
    } else if (entryQty > 0n) {
      const left = entryQty - qty;
      entryCost = left <= 0n ? 0n : (entryCost * left) / entryQty;
      entryQty = left;
    }
  }
}

/** Whether the trend has proved itself on all three horizons at this close. */
function entrySignal(close: number): boolean {
  const longAgo = closeBack(LONG_BARS);
  const shortAgo = closeBack(SHORT_BARS);
  if (longAgo === null || shortAgo === null || closes.length < TREND_BARS) return false;
  if (close / longAgo - 1 < LONG_RETURN) return false;
  if (close / shortAgo - 1 <= SHORT_RETURN) return false;
  return close * TREND_BARS > trendSum;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    applyFills(batch);
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c) / 1e5;
    closes.push(close);
    trendSum += close;
    if (closes.length > TREND_BARS) trendSum -= closes[closes.length - 1 - TREND_BARS]!;
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const orders: (BuyInput | SellInput)[] = [];

    if (held !== undefined && held.qty > 0n) {
      if (peakClose === 0) peakClose = close;
      if (close > peakClose) peakClose = close;
      const value = state.value(SYMBOL, held.qty);
      const cost = entryCost > 0n ? entryCost : held.cost;
      const sellAll: SellInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      if (cost > 0n && value * 100n <= cost * BigInt(Math.round((1 - HARD_STOP) * 100))) {
        // Hard stop: the position is 2% under its entry cost.
        orders.push(sellAll);
        enterAfterSeq = state.seq + COOLDOWN_BARS;
        peakClose = 0;
        halfBanked = false;
      } else if (!halfBanked && cost > 0n && value * 100n >= cost * BigInt(Math.round((1 + TAKE_PROFIT) * 100))) {
        // Bank half at +3% over entry cost; the rest rides the trailing stop.
        orders.push({ side: 'sell', symbol: SYMBOL, qty: held.qty / 2n, max_slippage_bps: MAX_SLIPPAGE_BPS });
        halfBanked = true;
      } else if (close <= peakClose * (1 - TRAIL)) {
        // Trailing stop: 2% under the highest close since entry.
        orders.push(sellAll);
        enterAfterSeq = state.seq + COOLDOWN_BARS;
        peakClose = 0;
        halfBanked = false;
      }
      return orders;
    }

    // Flat: reset per-position state and look for an entry.
    peakClose = 0;
    halfBanked = false;
    if (state.seq < enterAfterSeq) return [];
    if (!entrySignal(close)) return [];
    let notional = state.cash;
    const room = state.weightRoom(SYMBOL);
    if (room < notional) notional = room;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  },
});
