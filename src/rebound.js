/**
 * Rebote de pánico (corto plazo): cuando cae TODO el mercado en minutos (un desplome, o menos si BTC va al alza), compra lo
 * que más cayó y lo vende al recuperar la mitad de la caída o a las 4 horas.
 * Reglas puras: el motor, la prueba histórica y los tests usan estas funciones.
 */

export const REBOUND_STRATEGY_ID = 'panic_rebound';
export const CANDLE_MS = 300_000;
export const REBOUND = {
  coins: 30, // las más negociadas en USDT durante los últimos 30 días
  windows: [
    { candles: 3, dropPct: 3.5 },
    { candles: 6, dropPct: 5 },
    { candles: 12, dropPct: 6 },
    { candles: 12, dropPct: 3, minBtcTrend: 0.5 } // caída suave: solo rebota con BTC sobre 2 o más de sus 4 promedios
  ],
  slots: 4,
  buysPerCandle: 2, // en una cascada, guarda dinero para las velas siguientes
  recovery: 0.5,
  maxHoldMs: 4 * 3600_000,
  stopPct: 30,
  vetoMs: 30 * 86_400_000 // moneda que tocó el stop: puede estar quebrando
};
export const MIN_SLOT_USDT = 8; // con menos, su stop 30% más abajo y redondeado al lote no llegaría a los $5 de Binance

const LOOKBACK = Math.max(...REBOUND.windows.map((w) => w.candles));
const NOT_CRYPTO = /USD|^(DAI|PAX|UST|USTC|FRAX|U|KGST|EUR|EURI|AEUR|GBP|AUD|PAXG|XAUT|WBTC|BETH|WBETH|BNSOL)$/;
const COINS_ENDING_IN_B = new Set(['BNB', 'SHIB', 'ARB', 'TRB', 'CKB', 'DGB', 'BB', 'YB']);

/** Las acciones tokenizadas de Binance terminan en B (NVDAB, TSLAB...): no caen con las criptomonedas. */
const isCrypto = (base) => !NOT_CRYPTO.test(base) && (!base.endsWith('B') || COINS_ENDING_IN_B.has(base));

/** Pares USDT más negociados. `volumes`: {par: volumen en USDT}. */
export function pickCoins(volumes, count = REBOUND.coins) {
  return Object.entries(volumes)
    .filter(([symbol, volume]) => volume > 0 && symbol.endsWith('USDT') && isCrypto(symbol.slice(0, -4)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([symbol]) => symbol);
}

/**
 * Estado del mercado al cierre de la vela que abrió en `openTime`. Las velas posteriores se ignoran.
 * `btcTrend`: fracción de los promedios diarios que BTC supera (trend.js); sin ese dato las caídas suaves no cuentan.
 */
export function evaluatePanic(candlesBySymbol, openTime, btcTrend = 0) {
  const coins = Object.entries(candlesBySymbol).map(([symbol, candles]) => ({ symbol, candles, last: candles.findIndex((c) => c.openTime === openTime) }));
  const windows = REBOUND.windows.map(({ candles, dropPct, minBtcTrend = 0 }) => {
    const changes = coins.map((coin) => changePct(coin, candles)).filter((v) => v !== null);
    const marketPct = changes.length > coins.length / 2 ? median(changes) : null;
    const active = btcTrend >= minBtcTrend;
    return { candles, minutes: (candles * CANDLE_MS) / 60_000, dropPct, marketPct, active, panic: active && marketPct !== null && marketPct <= -dropPct };
  });
  const inPanic = windows.filter((w) => w.panic);
  const candidates = coins
    .map((coin) => {
      const drops = inPanic.map((w) => [changePct(coin, w.candles), w.dropPct]).filter(([change, limit]) => change !== null && change <= -limit);
      return { ...coin, dropPct: Math.min(...drops.map(([change]) => change)) };
    })
    .filter((coin) => Number.isFinite(coin.dropPct))
    .sort((a, b) => a.dropPct - b.dropPct)
    .map(({ symbol, candles, last, dropPct }) => ({
      symbol,
      dropPct,
      high: Math.max(...candles.slice(Math.max(0, last - LOOKBACK), last + 1).map((c) => c.high))
    }));
  return { panic: inPanic.length > 0, windows, candidates };
}

function changePct({ candles, last }, count) {
  const from = candles[last - count];
  if (last < 0 || from?.openTime !== candles[last].openTime - count * CANDLE_MS) return null;
  return (candles[last].close / from.close - 1) * 100;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

/** Qué comprar en esta vela: partes iguales del capital, primero lo que más cayó. */
export function planPurchases({ candidates, heldSymbols, vetoedSymbols, equityUsdt, cashUsdt, maxOrderUsdt = Infinity }) {
  const slots = Math.min(REBOUND.slots, Math.floor(equityUsdt / MIN_SLOT_USDT));
  const plan = [];
  let cash = cashUsdt;
  for (const { symbol, ...signal } of candidates) {
    if (plan.length >= REBOUND.buysPerCandle || heldSymbols.length + plan.length >= slots) break;
    if (heldSymbols.includes(symbol) || vetoedSymbols.includes(symbol)) continue;
    const usdt = Math.min(cash, equityUsdt / slots, maxOrderUsdt);
    if (usdt < MIN_SLOT_USDT) break;
    plan.push({ symbol, ...signal, usdt });
    cash -= usdt;
  }
  return plan;
}

export function reboundTarget({ entryPrice, high }) {
  return entryPrice + REBOUND.recovery * (high - entryPrice);
}

/** Motivo para vender al cierre de una vela, o null. `now`: hora a la que cerró. */
export function exitReason({ target, exitAt }, candle, now) {
  if (candle?.close >= target) return 'REBOUND_TARGET';
  return now >= exitAt ? 'REBOUND_TIME' : null;
}
