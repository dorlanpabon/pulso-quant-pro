/**
 * Indicadores técnicos y cuantitativos institucionales sin repintado (Zero Look-Ahead Bias).
 * Cada valor en el índice `i` utiliza estrictamente velas `[0..i]`.
 */

export function sma(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < n; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * RSI suavizado de Wilder. Soporta RSI(2) y RSI(14).
 */
export function rsi(values, period = 14) {
  const n = values.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/**
 * Average True Range (ATR) suavizado de Wilder.
 */
export function atr(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (period <= 0 || n <= period) return out;

  const tr = new Array(n).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let prev = sum / period;
  out[period] = prev;

  for (let i = period + 1; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/**
 * Bandas de Bollinger + Z-Score + Bandwidth + %B.
 */
export function bollinger(values, period = 20, mult = 2.0) {
  const n = values.length;
  const middle = sma(values, period);
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const bandwidth = new Array(n).fill(null);
  const zScore = new Array(n).fill(null);
  const percentB = new Array(n).fill(null);

  for (let i = period - 1; i < n; i++) {
    const mean = middle[i];
    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = values[j] - mean;
      sqSum += d * d;
    }
    const std = Math.sqrt(sqSum / period);
    upper[i] = mean + mult * std;
    lower[i] = mean - mult * std;
    bandwidth[i] = mean > 0 ? (upper[i] - lower[i]) / mean : 0;
    zScore[i] = std > 0 ? (values[i] - mean) / std : 0;
    percentB[i] = upper[i] !== lower[i] ? (values[i] - lower[i]) / (upper[i] - lower[i]) : 0.5;
  }

  return { middle, upper, lower, bandwidth, zScore, percentB };
}

/**
 * ADX (Average Directional Index) +DI / -DI de Wilder.
 */
export function adx(candles, period = 14) {
  const n = candles.length;
  const adxArr = new Array(n).fill(null);
  const plusDiArr = new Array(n).fill(null);
  const minusDiArr = new Array(n).fill(null);
  if (period <= 0 || n < period * 2 + 1) {
    return { adx: adxArr, plusDi: plusDiArr, minusDi: minusDiArr };
  }

  const tr = new Array(n).fill(0);
  const plusDm = new Array(n).fill(0);
  const minusDm = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const ph = candles[i - 1].high;
    const pl = candles[i - 1].low;
    const pc = candles[i - 1].close;

    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    const upMove = h - ph;
    const downMove = pl - l;
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  let smTr = 0;
  let smPlus = 0;
  let smMinus = 0;
  for (let i = 1; i <= period; i++) {
    smTr += tr[i];
    smPlus += plusDm[i];
    smMinus += minusDm[i];
  }

  const dx = new Array(n).fill(null);
  for (let i = period; i < n; i++) {
    if (i > period) {
      smTr = smTr - smTr / period + tr[i];
      smPlus = smPlus - smPlus / period + plusDm[i];
      smMinus = smMinus - smMinus / period + minusDm[i];
    }
    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    plusDiArr[i] = pdi;
    minusDiArr[i] = mdi;
    const denom = pdi + mdi;
    dx[i] = denom > 0 ? (100 * Math.abs(pdi - mdi)) / denom : 0;
  }

  let dxSum = 0;
  for (let i = period; i < period * 2; i++) dxSum += dx[i] || 0;
  let prevAdx = dxSum / period;
  adxArr[period * 2 - 1] = prevAdx;

  for (let i = period * 2; i < n; i++) {
    prevAdx = (prevAdx * (period - 1) + (dx[i] || 0)) / period;
    adxArr[i] = prevAdx;
  }

  return { adx: adxArr, plusDi: plusDiArr, minusDi: minusDiArr };
}

/**
 * Canales de Donchian previos: en índice `i` usa estrictamente `[i - period .. i - 1]`,
 * excluyendo la vela `i` para evitar look-ahead bias en rupturas.
 */
export function donchianPrev(candles, period = 20) {
  const n = candles.length;
  const high = new Array(n).fill(null);
  const low = new Array(n).fill(null);
  if (period <= 0 || n <= period) return { high, low };

  for (let i = period; i < n; i++) {
    let maxH = -Infinity;
    let minL = Infinity;
    for (let j = i - period; j < i; j++) {
      if (candles[j].high > maxH) maxH = candles[j].high;
      if (candles[j].low < minL) minL = candles[j].low;
    }
    high[i] = maxH;
    low[i] = minL;
  }
  return { high, low };
}

/**
 * MACD (12, 26, 9) para Alexander Elder Triple Pantalla.
 */
export function macd(values, fast = 12, slow = 26, signal = 9) {
  const n = values.length;
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  const macdLine = new Array(n).fill(null);
  const signalLine = new Array(n).fill(null);
  const histogram = new Array(n).fill(null);

  const validMacd = [];
  const validIndices = [];
  for (let i = 0; i < n; i++) {
    if (emaFast[i] != null && emaSlow[i] != null) {
      const m = emaFast[i] - emaSlow[i];
      macdLine[i] = m;
      validMacd.push(m);
      validIndices.push(i);
    }
  }

  const sigArr = ema(validMacd, signal);
  for (let k = 0; k < sigArr.length; k++) {
    const idx = validIndices[k];
    if (sigArr[k] != null) {
      signalLine[idx] = sigArr[k];
      histogram[idx] = macdLine[idx] - sigArr[k];
    }
  }

  return { macdLine, signalLine, histogram };
}

/**
 * Estocástico clásico (%K, %D).
 */
export function stochastic(candles, kPeriod = 14, dPeriod = 3) {
  const n = candles.length;
  const k = new Array(n).fill(null);
  for (let i = kPeriod - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    k[i] = hi > lo ? ((candles[i].close - lo) / (hi - lo)) * 100 : 50;
  }
  const d = new Array(n).fill(null);
  for (let i = kPeriod - 1 + dPeriod - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - dPeriod + 1; j <= i; j++) sum += k[j];
    d[i] = sum / dPeriod;
  }
  return { k, d };
}

/**
 * Canales de Keltner + detección de compresión de volatilidad TTM Squeeze / VCP.
 */
export function keltner(candles, emaPeriod = 20, atrPeriod = 10, mult = 1.5) {
  const closes = candles.map((c) => c.close);
  const middle = ema(closes, emaPeriod);
  const atrArr = atr(candles, atrPeriod);
  const n = candles.length;
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    if (middle[i] != null && atrArr[i] != null) {
      upper[i] = middle[i] + mult * atrArr[i];
      lower[i] = middle[i] - mult * atrArr[i];
    }
  }
  return { middle, upper, lower };
}

export function ttmSqueeze(bb, kc) {
  const n = bb.upper.length;
  const squeezeOn = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (bb.upper[i] != null && kc.upper[i] != null && bb.lower[i] != null && kc.lower[i] != null) {
      squeezeOn[i] = bb.upper[i] < kc.upper[i] && bb.lower[i] > kc.lower[i];
    }
  }
  return squeezeOn;
}

/**
 * Elder-Ray Index (Bull Power y Bear Power sobre EMA13).
 */
export function elderRay(candles, period = 13) {
  const closes = candles.map((c) => c.close);
  const emaArr = ema(closes, period);
  const n = candles.length;
  const bullPower = new Array(n).fill(null);
  const bearPower = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    if (emaArr[i] != null) {
      bullPower[i] = candles[i].high - emaArr[i];
      bearPower[i] = candles[i].low - emaArr[i];
    }
  }
  return { bullPower, bearPower };
}

/**
 * VWAP móvil (Rolling VWAP) + Z-Score respecto a VWAP (Jim Simons / institucional).
 */
export function vwapRolling(candles, period = 48) {
  const n = candles.length;
  const vwap = new Array(n).fill(null);
  const zScore = new Array(n).fill(null);
  if (period <= 1 || n < period) return { vwap, zScore };

  for (let i = period - 1; i < n; i++) {
    let pvSum = 0;
    let vSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const tp = (candles[j].high + candles[j].low + candles[j].close) / 3;
      const vol = Math.max(1e-8, candles[j].volume);
      pvSum += tp * vol;
      vSum += vol;
    }
    const mean = pvSum / vSum;
    vwap[i] = mean;

    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqSum += diff * diff;
    }
    const std = Math.sqrt(sqSum / period);
    zScore[i] = std > 0 ? (candles[i].close - mean) / std : 0;
  }
  return { vwap, zScore };
}

/**
 * Estimación móvil del Exponente de Hurst (R/S acotado [0.2, 0.8]) sobre retornos logarítmicos.
 * H < 0.46 -> reversión a la media; H > 0.54 -> persistencia/tendencia.
 */
export function hurstExponent(closes, window = 64) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (window < 16 || n <= window) return out;

  const logReturns = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    logReturns[i] = closes[i - 1] > 0 && closes[i] > 0 ? Math.log(closes[i] / closes[i - 1]) : 0;
  }

  const denom = Math.log(window);
  for (let i = window; i < n; i++) {
    let sum = 0;
    for (let j = i - window + 1; j <= i; j++) sum += logReturns[j];
    const mean = sum / window;

    let cum = 0;
    let maxCum = -Infinity;
    let minCum = Infinity;
    let sqSum = 0;
    for (let j = i - window + 1; j <= i; j++) {
      const d = logReturns[j] - mean;
      cum += d;
      if (cum > maxCum) maxCum = cum;
      if (cum < minCum) minCum = cum;
      sqSum += d * d;
    }
    const std = Math.sqrt(sqSum / window);
    const r = maxCum - minCum;
    if (std > 0 && r > 0) {
      const h = Math.log(r / std) / denom;
      out[i] = Math.max(0.2, Math.min(0.8, h));
    } else {
      out[i] = 0.5;
    }
  }
  return out;
}

/**
 * Choppiness Index (CHOP 14) de E.W. Dreiss (0..100):
 * CHOP > 58 -> mercado lateral / ruido fractal (congelar momentum);
 * CHOP < 48 -> tendencia direccional limpia.
 */
export function choppinessIndex(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (period <= 1 || n <= period) return out;

  const tr = new Array(n).fill(0);
  const logP = Math.log10(period);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (i === 0) {
      tr[i] = c.high - c.low;
    } else {
      const pc = candles[i - 1].close;
      tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    }
    if (i >= period) {
      let sumTr = 0;
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = i - period + 1; k <= i; k++) {
        sumTr += tr[k];
        if (candles[k].high > hi) hi = candles[k].high;
        if (candles[k].low < lo) lo = candles[k].low;
      }
      const range = Math.max(1e-9, hi - lo);
      const val = 100 * ((Math.log10(Math.max(range, sumTr)) - Math.log10(range)) / logP);
      out[i] = Math.max(0, Math.min(100, val));
    }
  }
  return out;
}

/**
 * Precalcula todos los indicadores de una serie de velas de una sola pasada.
 */
export function computeIndicatorBundle(candles) {
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const sma5 = sma(closes, 5);
  const sma150 = sma(closes, 150);
  const sma200 = sma(closes, 200);
  const ema13 = ema(closes, 13);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const rsi2 = rsi(closes, 2);
  const rsi14 = rsi(closes, 14);
  const atr14 = atr(candles, 14);
  const atr20 = atr(candles, 20);
  const bb = bollinger(closes, 20, 2.0);
  const kc = keltner(candles, 20, 10, 1.5);
  const squeezeOn = ttmSqueeze(bb, kc);
  const adxData = adx(candles, 14);
  const donchian10 = donchianPrev(candles, 10);
  const donchian20 = donchianPrev(candles, 20);
  const donchian55 = donchianPrev(candles, 55);
  const macdData = macd(closes, 12, 26, 9);
  const stochData = stochastic(candles, 14, 3);
  const elderData = elderRay(candles, 13);
  const vwap48 = vwapRolling(candles, 48);
  const hurst = hurstExponent(closes, 64);
  const chop14 = choppinessIndex(candles, 14);
  const volSma20 = sma(volumes, 20);

  return {
    closes,
    volumes,
    sma5,
    sma150,
    sma200,
    ema13,
    ema20,
    ema50,
    ema200,
    rsi2,
    rsi14,
    atr14,
    atr20,
    bb,
    kc,
    squeezeOn,
    adx14: adxData.adx,
    plusDi: adxData.plusDi,
    minusDi: adxData.minusDi,
    donchian10,
    donchian20,
    donchian55,
    macd: macdData,
    stoch: stochData,
    elder: elderData,
    vwap48,
    hurst,
    chop14,
    volSma20
  };
}
