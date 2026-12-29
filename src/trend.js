/**
 * Tendencia BTC: tener en BTC la fracción de medias (50, 100, 150 y 200 días) que el último cierre diario supera
 * y el resto en USDT. Reglas puras: el motor, la auditoría y las pruebas usan exactamente las mismas funciones.
 */

export const TREND_SYMBOL = 'BTCUSDT';
export const TREND_STRATEGY_ID = 'btc_trend';
export const TREND_AVERAGES = [50, 100, 150, 200];
export const TREND_STOP_PCT = 25; // stop de emergencia bajo el último cierre, por si el computador está apagado
export const TREND_BLIND_FROM = Date.UTC(2023, 0, 1); // la regla se eligió con datos anteriores a esta fecha

const LONGEST = Math.max(...TREND_AVERAGES);
const MIN_NOTIONAL_USDT = 5; // Binance rechaza órdenes menores
const MIN_ORDER_USDT = 5.5;
export const MIN_POSITION_USDT = 8; // con menos, su stop 25% más abajo y redondeado al lote no llegaría a los $5
const MIN_STEP = 0.05; // ajustes menores al 5% del capital solo pagan comisión
const DAY_MS = 86_400_000;

function signalAt(candles, t) {
  const close = candles[t].close;
  const averages = TREND_AVERAGES.map((days) => {
    let sum = 0;
    for (let i = t - days + 1; i <= t; i++) sum += candles[i].close;
    const value = sum / days;
    return { days, value, above: close > value };
  });
  const targetFraction = averages.filter((a) => a.above).length / averages.length;
  return { ready: true, close, closeTime: candles[t].closeTime, averages, targetFraction };
}

/** Señal con el último día CERRADO: Binance entrega al final la vela del día en curso, que no cuenta. */
export function evaluateTrend(candles) {
  const lastClosed = (candles?.length || 0) - 2;
  if (lastClosed < LONGEST - 1) return { ready: false, averages: [], targetFraction: 0 };
  return signalAt(candles, lastClosed);
}

/** Orden necesaria para llegar a la exposición objetivo, o null si no vale la pena operar. */
export function planTrendRebalance({ targetFraction, cashUsdt, heldUsdt }) {
  const equity = cashUsdt + heldUsdt;
  const targetUsdt = targetFraction * equity;
  if (targetUsdt < MIN_POSITION_USDT) return heldUsdt >= MIN_NOTIONAL_USDT ? { side: 'SELL_ALL', usdt: heldUsdt } : null;

  const diff = targetUsdt - heldUsdt;
  const minOrder = Math.max(MIN_ORDER_USDT, equity * MIN_STEP);
  if (diff > 0) {
    const usdt = Math.min(diff, cashUsdt);
    return usdt >= minOrder ? { side: 'BUY', usdt } : null;
  }
  return -diff >= minOrder ? { side: 'SELL', usdt: -diff } : null;
}

/**
 * Repite la regla sobre el historial: decide con el cierre de cada día y ejecuta en la apertura del siguiente,
 * con comisión, deslizamiento, mínimos y tamaño de lote reales. La compara con comprar BTC y no tocarlo.
 */
export function simulateTrend({ candles, capitalUsdt = 100, feeRate = 0.001, slippageRate = 0.0005, stepSize = 0.00001 }) {
  const first = LONGEST - 1;
  const lastClosed = candles.length - 2;
  if (lastClosed <= first) return null;

  const floorToStep = (q) => Math.floor(q / stepSize + 1e-9) * stepSize;
  const holdQty = (capitalUsdt * (1 - feeRate - slippageRate)) / candles[first + 1].open;
  const days = [];
  let cash = capitalUsdt;
  let qty = 0;
  let orders = 0;
  let stops = 0;

  const sell = (quantity, price) => {
    const sold = floorToStep(quantity);
    cash += sold * price * (1 - feeRate);
    qty -= sold;
  };

  for (let t = first; t < lastClosed; t++) {
    const signal = signalAt(candles, t);
    const next = candles[t + 1];
    const plan = planTrendRebalance({ targetFraction: signal.targetFraction, cashUsdt: cash, heldUsdt: qty * next.open });
    if (plan?.side === 'BUY') {
      const price = next.open * (1 + slippageRate);
      const bought = floorToStep(plan.usdt / price);
      cash -= bought * price;
      qty += bought * (1 - feeRate);
    } else if (plan) {
      sell(plan.side === 'SELL_ALL' ? qty : plan.usdt / next.open, next.open * (1 - slippageRate));
    }
    if (plan) orders += 1;

    const stopPrice = signal.close * (1 - TREND_STOP_PCT / 100);
    if (qty * stopPrice >= MIN_NOTIONAL_USDT && next.low <= stopPrice) {
      sell(qty, Math.min(next.open, stopPrice) * 0.995); // en un desplome se vende algo peor que el stop
      stops += 1;
    }
    days.push({ time: next.openTime, rule: cash + qty * next.close, hold: holdQty * next.close });
  }

  const split = days.findIndex((d) => d.time >= TREND_BLIND_FROM);
  const summary = (from, to) => ({ rule: summarize(days, 'rule', from, to, capitalUsdt), hold: summarize(days, 'hold', from, to, capitalUsdt) });
  return {
    from: days[0].time,
    to: days[days.length - 1].time,
    capitalUsdt,
    finalUsdt: days[days.length - 1].rule,
    orders,
    ordersPerYear: round1(orders / (days.length / 365)),
    stops,
    total: summary(0, days.length),
    design: split > 0 ? summary(0, split) : null,
    blind: split > 0 ? summary(split, days.length) : null,
    years: yearlyReturns(days, capitalUsdt)
  };
}

function summarize(days, key, from, to, capitalUsdt) {
  const start = from ? days[from - 1][key] : capitalUsdt;
  let peak = start;
  let maxDrawdown = 0;
  for (let i = from; i < to; i++) {
    peak = Math.max(peak, days[i][key]);
    maxDrawdown = Math.max(maxDrawdown, 1 - days[i][key] / peak);
  }
  const years = (days[to - 1].time - days[from].time + DAY_MS) / DAY_MS / 365;
  return {
    annualPct: round1(((days[to - 1][key] / start) ** (1 / years) - 1) * 100),
    maxDrawdownPct: round1(maxDrawdown * 100)
  };
}

function yearlyReturns(days, capitalUsdt) {
  const out = [];
  let prev = { rule: capitalUsdt, hold: capitalUsdt };
  days.forEach((d, i) => {
    const year = new Date(d.time).getUTCFullYear();
    const isLast = i === days.length - 1 || new Date(days[i + 1].time).getUTCFullYear() !== year;
    if (!isLast) return;
    out.push({ year, rulePct: round1((d.rule / prev.rule - 1) * 100), holdPct: round1((d.hold / prev.hold - 1) * 100) });
    prev = d;
  });
  return out;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}
