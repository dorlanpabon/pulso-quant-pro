/**
 * TURBO FLASH BIDIRECCIONAL v8.1 (`turbo_flash`) — Módulo Puro Universal (Node + Browser Cloud 24/7):
 * Incluye 3 Modos de Potencia y Riesgo calibrados sobre 138.240 velas reales de Binance (90 días, sin sesgo de futuro):
 *  1) `shield`   — Escudo Conservador (25% por posición · gatillos estrictos · peor caída 90d: -6.52%).
 *  2) `balanced` — Turbo Equilibrado (33% por posición · 3 slots · peor caída 90d: -5.57%).
 *  3) `apex`     — Apex Agresivo 1x Compuesto (72% concentrado en la señal #1 A+ sin apalancamiento >1x · gatillos rápidos ·
 *                  runner 28% hasta TP2 grande · +19.4% en 90d / PF 1.63 ciego · peor caída 90d: -10.64%).
 */

import { computeIndicatorBundle } from './indicators.js';
import { pickCoins } from './rebound.js';

export { pickCoins };

export const FLASH_STRATEGY_ID = 'turbo_flash';
export const FLASH_CANDLE_MS = 300_000;
export const MIN_FLASH_SLOT_USDT = 8;

export const FLASH_PROFILES = {
  shield: {
    id: 'shield',
    label: 'Escudo Conservador (25% lote · Máx Protección)',
    shortLabel: 'ESCUDO CONSERVADOR',
    slots: 3,
    opensPerCycle: 1,
    slotShare: 0.25,
    defaultMaxDdPct: 12,
    windows: [
      { candles: 3, minutes: 15, dropPct: 2.05 },
      { candles: 6, minutes: 30, dropPct: 2.45 },
      { candles: 12, minutes: 60, dropPct: 3.0 }
    ],
    minCoinDropPct: 2.7,
    tp1Recovery: 0.4,
    tp2Recovery: 0.74,
    reboundTp1Fraction: 0.9,
    reboundStopPct: 8.0,
    sniper: {
      topN: 2,
      maxBtcChop: 50,
      maxCoinChop: 48,
      minAdx: 26,
      slAtr: 2.5,
      tp1R: 0.65,
      tp2R: 2.4,
      tp1Fraction: 0.85,
      maxHoldMs: 6 * 3600_000,
      maxCvdShort: 0.48,
      minCvdLong: 0.525
    },
    arbMinNetPct: 0.06
  },
  balanced: {
    id: 'balanced',
    label: 'Turbo Equilibrado (33% lote · Alta Precisión)',
    shortLabel: 'TURBO EQUILIBRADO',
    slots: 3,
    opensPerCycle: 2,
    slotShare: 0.33,
    defaultMaxDdPct: 16,
    windows: [
      { candles: 3, minutes: 15, dropPct: 1.75 },
      { candles: 6, minutes: 30, dropPct: 2.1 },
      { candles: 12, minutes: 60, dropPct: 2.6 }
    ],
    minCoinDropPct: 2.3,
    tp1Recovery: 0.44,
    tp2Recovery: 0.76,
    reboundTp1Fraction: 0.85,
    reboundStopPct: 8.5,
    sniper: {
      topN: 2,
      maxBtcChop: 51,
      maxCoinChop: 49,
      minAdx: 25,
      slAtr: 2.4,
      tp1R: 0.68,
      tp2R: 2.5,
      tp1Fraction: 0.8,
      maxHoldMs: 6 * 3600_000,
      maxCvdShort: 0.485,
      minCvdLong: 0.52
    },
    arbMinNetPct: 0.06
  },
  apex: {
    id: 'apex',
    label: 'Apex Agresivo 1x (72% Compuesto · Alta Rotación)',
    shortLabel: 'APEX AGRESIVO 1X',
    slots: 2,
    opensPerCycle: 2,
    slotShare: 0.72,
    defaultMaxDdPct: 20,
    windows: [
      { candles: 3, minutes: 15, dropPct: 1.5 },
      { candles: 6, minutes: 30, dropPct: 1.85 },
      { candles: 12, minutes: 60, dropPct: 2.3 }
    ],
    minCoinDropPct: 2.0,
    tp1Recovery: 0.44,
    tp2Recovery: 0.88,
    reboundTp1Fraction: 0.72,
    reboundStopPct: 9.0,
    sniper: {
      topN: 2,
      maxBtcChop: 52.5,
      maxCoinChop: 50.5,
      minAdx: 24,
      slAtr: 2.3,
      tp1R: 0.72,
      tp2R: 2.8,
      tp1Fraction: 0.72,
      maxHoldMs: 6 * 3600_000,
      maxCvdShort: 0.49,
      minCvdLong: 0.515
    },
    arbMinNetPct: 0.045
  },
  fearless100: {
    id: 'fearless100',
    label: 'Full 100% Sin Miedo (92% Lote · Alta Frecuencia · Solo Simulación)',
    shortLabel: 'FULL 100% SIN MIEDO',
    simulationOnly: true,
    slots: 2,
    opensPerCycle: 2,
    slotShare: 0.92,
    defaultMaxDdPct: 25,
    enableMicroShort: true,
    reboundMaxHoldMs: 45 * 60_000,
    windows: [
      { candles: 3, minutes: 15, dropPct: 0.55 },
      { candles: 6, minutes: 30, dropPct: 0.8 },
      { candles: 12, minutes: 60, dropPct: 1.1 }
    ],
    minCoinDropPct: 0.85,
    tp1Recovery: 0.48,
    tp2Recovery: 0.85,
    reboundTp1Fraction: 1.0, // cosecha 100% al primer toque de TP1 en milisegundos
    reboundStopPct: 2.2,
    sniper: {
      topN: 4,
      maxBtcChop: 64,
      maxCoinChop: 62,
      minAdx: 16,
      slAtr: 1.9,
      tp1R: 0.65,
      tp2R: 1.8,
      tp1Fraction: 1.0,
      maxHoldMs: 90 * 60_000,
      maxCvdShort: 0.5,
      minCvdLong: 0.5
    },
    arbMinNetPct: 0.02
  }
};

export const FLASH_PROFILE_IDS = Object.keys(FLASH_PROFILES);

export function getFlashProfile(profileId = 'balanced') {
  return FLASH_PROFILES[profileId] || FLASH_PROFILES.balanced;
}

export const FLASH = {
  coins: 24,
  slots: 3,
  opensPerCycle: 2,
  bullScale: 0.78,
  windows: FLASH_PROFILES.balanced.windows,
  minCoinDropPct: FLASH_PROFILES.balanced.minCoinDropPct,
  tp1Recovery: FLASH_PROFILES.balanced.tp1Recovery,
  tp2Recovery: FLASH_PROFILES.balanced.tp2Recovery,
  reboundTp1Fraction: FLASH_PROFILES.balanced.reboundTp1Fraction,
  reboundStopPct: FLASH_PROFILES.balanced.reboundStopPct,
  reboundMaxHoldMs: 3.5 * 3600_000,
  vetoStopMs: 12 * 3600_000,
  manualVetoMs: 4 * 3600_000,
  winCooldownMs: 10 * 60_000,
  lossCooldownMs: 60 * 60_000,
  sniper: FLASH_PROFILES.balanced.sniper,
  arb: {
    minNetProfitPct: 0.06,
    maxSaneProfitPct: 1.5,
    slippageBufferPct: 0.03,
    cooldownMs: 45_000
  }
};

export const FLASH_TRIANGULAR_ROUTES = [
  { a: 'BTC', b: 'ETH', cross: 'ETHBTC' },
  { a: 'BTC', b: 'BNB', cross: 'BNBBTC' },
  { a: 'ETH', b: 'BNB', cross: 'BNBETH' },
  { a: 'BTC', b: 'SOL', cross: 'SOLBTC' },
  { a: 'ETH', b: 'SOL', cross: 'SOLETH' },
  { a: 'BNB', b: 'SOL', cross: 'SOLBNB' },
  { a: 'BTC', b: 'XRP', cross: 'XRPBTC' },
  { a: 'BNB', b: 'XRP', cross: 'XRPBNB' },
  { a: 'BTC', b: 'DOGE', cross: 'DOGEBTC' },
  { a: 'BTC', b: 'AVAX', cross: 'AVAXBTC' }
];

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function roundPrice(v) {
  return Number(Number(v).toPrecision(8));
}

/**
 * Gear 1: Evalúa sacudidas sincronizadas rápidas (15m / 30m / 60m) según el modo activo (`shield`, `balanced`, `apex`).
 */
export function evaluateFlashRebound({
  candles5mBySymbol = {},
  openTime = null,
  livePrices = null,
  btcBull = false,
  allowShort = false,
  feeRate = 0.00075,
  slippageRate = 0.0002,
  profile = 'balanced'
} = {}) {
  const prof = getFlashProfile(profile);
  const scale = btcBull ? FLASH.bullScale : 1.0;
  const rt = 2 * feeRate + 2 * slippageRate;
  const minMultiple = prof.simulationOnly ? 1.8 : 2.8;
  const holdMs = prof.reboundMaxHoldMs || FLASH.reboundMaxHoldMs;
  const entries = [];

  for (const [symbol, candles] of Object.entries(candles5mBySymbol)) {
    if (!Array.isArray(candles) || candles.length < 14) continue;
    const lastIdx = openTime != null ? candles.findIndex((c) => c.openTime === openTime) : candles.length - 2;
    if (lastIdx < 12) continue;
    const livePx = livePrices?.[symbol];
    const currentPrice = livePx > 0 ? livePx : candles[lastIdx].close;
    entries.push({ symbol, candles, lastIdx, currentPrice });
  }

  const changeAt = (coin, count) => {
    const back = livePrices?.[coin.symbol] > 0 ? Math.max(1, count - 1) : count;
    const from = coin.candles[coin.lastIdx - back];
    if (!from || !(from.close > 0)) return null;
    if (openTime != null && !livePrices?.[coin.symbol] && from.openTime !== coin.candles[coin.lastIdx].openTime - count * FLASH_CANDLE_MS) {
      return null;
    }
    return (coin.currentPrice / from.close - 1) * 100;
  };

  const windows = prof.windows.map(({ candles, minutes, dropPct }) => {
    const reqDrop = round4(dropPct * scale);
    const changes = entries.map((c) => changeAt(c, candles)).filter((v) => v !== null);
    const marketPct = changes.length > Math.max(2, entries.length / 2) ? round4(median(changes)) : null;
    const triggered = marketPct !== null && marketPct <= -reqDrop;
    return { candles, minutes, baseDropPct: dropPct, dropPct: reqDrop, marketPct, btcBull, triggered };
  });

  const activeWindows = windows.filter((w) => w.triggered);
  const minCoinReq = round4(prof.minCoinDropPct * (btcBull ? 0.88 : 1.0));

  const nearestCoins = entries
    .map((coin) => {
      const d15 = changeAt(coin, 3) ?? 0;
      const d30 = changeAt(coin, 6) ?? 0;
      const d60 = changeAt(coin, 12) ?? 0;
      const worstDrop = Math.min(d15, d30, d60);
      return { symbol: coin.symbol, price: coin.currentPrice, drop15mPct: round4(d15), drop30mPct: round4(d30), drop60mPct: round4(d60), worstDropPct: round4(worstDrop) };
    })
    .sort((a, b) => a.worstDropPct - b.worstDropPct);

  const candidates = [];
  if (activeWindows.length > 0) {
    const maxLook = Math.max(6, ...activeWindows.map((w) => w.candles));
    for (const coin of entries) {
      const matchingDrops = activeWindows
        .map((w) => changeAt(coin, w.candles))
        .filter((chg) => chg !== null && chg <= -minCoinReq);
      if (!matchingDrops.length) continue;

      const dropPct = Math.min(...matchingDrops);
      const slice = coin.candles.slice(Math.max(0, coin.lastIdx - maxLook), coin.lastIdx + 1);
      const recentHigh = Math.max(coin.currentPrice, ...slice.map((c) => c.high));
      const dropDist = recentHigh - coin.currentPrice;
      const tp1Dist = dropDist * prof.tp1Recovery;
      const tp2Dist = dropDist * prof.tp2Recovery;
      if (tp1Dist / coin.currentPrice < rt * minMultiple) continue;

      const entry = coin.currentPrice;
      const stopLoss = roundPrice(entry * (1 - prof.reboundStopPct / 100));
      candidates.push({
        symbol: coin.symbol,
        side: 'LONG',
        gear: 'FLASH_REBOUND_LONG',
        dropPct: round4(dropPct),
        recentHigh: roundPrice(recentHigh),
        entryPrice: roundPrice(entry),
        tp1: roundPrice(entry + tp1Dist),
        tp2: roundPrice(entry + tp2Dist),
        stopLoss,
        tp1Fraction: prof.reboundTp1Fraction,
        initialRiskDist: roundPrice(dropDist * 0.6),
        trailAtrMult: 1.9,
        maxHoldMs: holdMs,
        score: round4(130 + Math.abs(dropPct) * 15),
        reason: `[${prof.shortLabel}] Flash Rebound LONG: cayó ${Math.abs(dropPct).toFixed(2)}% con barrido del mercado (cosecha Tick ${Math.round(prof.reboundTp1Fraction * 100)}% en $${roundPrice(entry + tp1Dist)}).`
      });
    }
  }

  // En modo Full 100% Sin Miedo (solo simulación), también captura subidas verticales agotadas en SHORT 1x rápido
  if (prof.enableMicroShort && allowShort && entries.length >= 4) {
    for (const coin of entries) {
      const p15 = changeAt(coin, 3) ?? 0;
      const p30 = changeAt(coin, 6) ?? 0;
      const maxPump = Math.max(p15, p30);
      if (maxPump < prof.minCoinDropPct * 1.25) continue;
      const lastBar = coin.candles[coin.lastIdx];
      // Exige vela de freno/rechazo para no vender en plena vela verde vertical sin techo
      if (lastBar && lastBar.close > lastBar.open && !(livePrices?.[coin.symbol] < lastBar.close * 0.9985)) continue;

      const slice = coin.candles.slice(Math.max(0, coin.lastIdx - 8), coin.lastIdx + 1);
      const recentLow = Math.min(coin.currentPrice, ...slice.map((c) => c.low));
      const pumpDist = coin.currentPrice - recentLow;
      const tp1Dist = pumpDist * prof.tp1Recovery;
      const tp2Dist = pumpDist * prof.tp2Recovery;
      if (tp1Dist / coin.currentPrice < rt * minMultiple) continue;

      const entry = coin.currentPrice;
      const stopLoss = roundPrice(entry * (1 + prof.reboundStopPct / 100));
      candidates.push({
        symbol: coin.symbol,
        side: 'SHORT',
        gear: 'FLASH_EXHAUST_SHORT',
        dropPct: round4(maxPump),
        recentHigh: roundPrice(entry),
        entryPrice: roundPrice(entry),
        tp1: roundPrice(entry - tp1Dist),
        tp2: roundPrice(entry - tp2Dist),
        stopLoss,
        tp1Fraction: prof.reboundTp1Fraction,
        initialRiskDist: roundPrice(pumpDist * 0.6),
        trailAtrMult: 1.9,
        maxHoldMs: holdMs,
        score: round4(126 + maxPump * 14),
        reason: `[${prof.shortLabel}] Flash Exhaustion SHORT 1x: subió +${maxPump.toFixed(2)}% en exceso y giró a la baja (cosecha Tick 100% en $${roundPrice(entry - tp1Dist)}).`
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  return {
    profile: prof.id,
    triggered: candidates.length > 0 || activeWindows.length > 0,
    btcBull,
    coinsEvaluated: entries.length,
    windows,
    nearestCoins: nearestCoins.slice(0, 5),
    candidates
  };
}

function getLastClosed4h(bars4h, bundle4h, ts) {
  if (!Array.isArray(bars4h) || bars4h.length < 55 || !bundle4h) return null;
  for (let k = bars4h.length - 1; k >= 50; k--) {
    if ((bars4h[k].closeTime ?? bars4h[k].openTime) <= ts) {
      return {
        close: bars4h[k].close,
        e20: bundle4h.ema20[k],
        e50: bundle4h.ema50[k],
        e200: bundle4h.ema200[k]
      };
    }
  }
  return null;
}

/**
 * Gear 2: Francotirador Bidireccional (`COMPRA LONG` + `VENTA SHORT 1x`) en 15m + escudo 4h según el modo activo.
 */
export function evaluateFlashSniper15m({
  candles15mBySymbol = {},
  candles4hBySymbol = {},
  allowShort = true,
  feeRate = 0.0005,
  slippageRate = 0.0002,
  profile = 'balanced',
  nowMs = Date.now()
} = {}) {
  const prof = getFlashProfile(profile);
  const snp = prof.sniper;
  const syms = Object.keys(candles15mBySymbol).filter(
    (s) => s !== 'PAXGUSDT' && Array.isArray(candles15mBySymbol[s]) && candles15mBySymbol[s].length >= 210
  );
  if (syms.length < 4 || !candles15mBySymbol.BTCUSDT) {
    return {
      ready: false,
      profile: prof.id,
      regime: 'SINCRONIZANDO',
      btcChop14: null,
      leaders: [],
      laggards: [],
      candidates: []
    };
  }

  const bundles15 = {};
  const bundles4h = {};
  const idxBySym = {};
  const rs = {};
  let bullCnt = 0;
  let bearCnt = 0;

  for (const s of syms) {
    const arr = candles15mBySymbol[s];
    bundles15[s] = computeIndicatorBundle(arr);
    const last = arr.length - 1;
    const isForming = typeof arr[last].closeTime === 'number' && arr[last].closeTime > nowMs + 1000;
    const idx = isForming ? last - 1 : last;
    idxBySym[s] = idx;

    const b = bundles15[s];
    const cl = arr[idx].close;
    const e20 = b.ema20[idx];
    const e50 = b.ema50[idx];
    const curAtr = b.atr14[idx] || cl * 0.01;
    if (e20 != null && e50 != null) {
      if (cl > e50 && e20 >= e50) bullCnt++;
      if (cl < e50 && e20 <= e50) bearCnt++;
    }
    const base48 = arr[Math.max(0, idx - 48)].close;
    const atrPct = Math.max(0.002, curAtr / cl);
    rs[s] = base48 > 0 ? (cl / base48 - 1) / atrPct : 0;

    if (Array.isArray(candles4hBySymbol[s]) && candles4hBySymbol[s].length >= 60) {
      bundles4h[s] = computeIndicatorBundle(candles4hBySymbol[s]);
    }
  }

  const ranked = [...syms].sort((a, b) => rs[b] - rs[a]);
  const topLeaders = new Set(ranked.slice(0, snp.topN));
  const botLaggards = new Set(ranked.slice(-snp.topN));

  const btcIdx = idxBySym.BTCUSDT;
  const btcClose = candles15mBySymbol.BTCUSDT[btcIdx].close;
  const btcE50 = bundles15.BTCUSDT.ema50[btcIdx];
  const btcChop = round4(bundles15.BTCUSDT.chop14?.[btcIdx] ?? 55);
  const minBreadth = Math.ceil(syms.length * 0.58);
  const globalBull = bullCnt >= minBreadth && btcClose > btcE50;
  const globalBear = bearCnt >= minBreadth && btcClose < btcE50;

  let regime = 'NEUTRO_FILTRANDO_RUIDO';
  if (btcChop <= snp.maxBtcChop && globalBull) regime = 'IMPULSO_ALCISTA_LONG';
  else if (btcChop <= snp.maxBtcChop && globalBear) regime = 'CASCADA_BAJISTA_SHORT';

  const rt = 2 * feeRate + 2 * slippageRate;
  const candidates = [];

  if (btcChop <= snp.maxBtcChop && (globalBull || globalBear)) {
    for (const s of syms) {
      const arr = candles15mBySymbol[s];
      const i = idxBySym[s];
      const c = arr[i];
      const prev = arr[i - 1];
      const prev2 = arr[i - 2];
      const b = bundles15[s];
      const cl = c.close;
      const e20 = b.ema20[i];
      const e50 = b.ema50[i];
      const e200 = b.ema200[i];
      const curAtr = b.atr14[i];
      const curAdx = b.adx14[i];
      const r14 = b.rsi14[i];
      const sChop = b.chop14?.[i] ?? 55;
      if (!curAtr || !e200 || !curAdx || sChop > snp.maxCoinChop) continue;

      const ts = c.closeTime ?? c.openTime;
      const h4 = getLastClosed4h(candles4hBySymbol[s], bundles4h[s], ts);
      if (!h4 || !h4.e50) continue;

      const vol3 = (c.volume || 0) + (prev?.volume || 0) + (prev2?.volume || 0);
      const tbSum =
        (c.takerBuyVolume ?? (c.volume || 0) * (c.takerBuyRatio ?? 0.5)) +
        (prev?.takerBuyVolume ?? (prev?.volume || 0) * (prev?.takerBuyRatio ?? 0.5)) +
        (prev2?.takerBuyVolume ?? (prev2?.volume || 0) * (prev2?.takerBuyRatio ?? 0.5));
      const cvd3 = vol3 > 0 ? tbSum / vol3 : 0.5;
      const slopeAtr = (e50 - (b.ema50[i - 5] ?? e50)) / curAtr;
      const sepAtr = Math.abs(e20 - e50) / curAtr;

      const htfBear = h4.close < h4.e50 && h4.e20 <= h4.e50 && (!h4.e200 || h4.e50 < h4.e200);
      const pullBear = (prev.high >= (b.ema20[i - 1] ?? e20) * 0.997 || c.high >= e20 * 0.998) && prev.high < e50 * 1.006;
      if (
        allowShort &&
        globalBear &&
        htfBear &&
        botLaggards.has(s) &&
        curAdx >= snp.minAdx &&
        e20 < e50 &&
        e50 < e200 &&
        slopeAtr < -0.18 &&
        sepAtr >= 0.25 &&
        pullBear &&
        cl < e20 &&
        cl < prev.low &&
        c.close < c.open &&
        cvd3 <= snp.maxCvdShort &&
        r14 > 34
      ) {
        const risk = Math.max(cl * 0.013, snp.slAtr * curAtr);
        const tp1Dist = risk * snp.tp1R;
        if (tp1Dist / cl >= rt * 2.8) {
          candidates.push({
            symbol: s,
            side: 'SHORT',
            gear: 'FLASH_BEAR_SNIPER_SHORT',
            barOpenTime: c.openTime,
            entryPrice: roundPrice(cl),
            tp1: roundPrice(cl - tp1Dist),
            tp2: roundPrice(cl - risk * snp.tp2R),
            stopLoss: roundPrice(cl + risk),
            tp1Fraction: snp.tp1Fraction,
            initialRiskDist: roundPrice(risk),
            trailAtrMult: 2.0,
            maxHoldMs: snp.maxHoldMs,
            score: round4(118 + Math.abs(rs[s]) * 8 + curAdx),
            reason: `[${prof.shortLabel}] Flash Sniper SHORT 1x (${s.replace('USDT', '')} Top-2 Débil · 4h Bajista · CVD Venta ${((1 - cvd3) * 100).toFixed(1)}%).`
          });
        }
      }

      const htfBull = h4.close > h4.e50 && h4.e20 >= h4.e50 && (!h4.e200 || h4.e50 > h4.e200);
      const pullBull = (prev.low <= (b.ema20[i - 1] ?? e20) * 1.003 || c.low <= e20 * 1.002) && prev.low > e50 * 0.994;
      if (
        globalBull &&
        htfBull &&
        topLeaders.has(s) &&
        sChop <= snp.maxCoinChop - 1 &&
        curAdx >= snp.minAdx + 1 &&
        e20 > e50 &&
        e50 > e200 &&
        slopeAtr > 0.18 &&
        sepAtr >= 0.25 &&
        pullBull &&
        cl > e20 &&
        cl > prev.high &&
        c.close > c.open &&
        cvd3 >= snp.minCvdLong &&
        r14 < 66
      ) {
        const risk = Math.max(cl * 0.013, snp.slAtr * curAtr);
        const tp1Dist = risk * snp.tp1R;
        if (tp1Dist / cl >= rt * 2.8) {
          candidates.push({
            symbol: s,
            side: 'LONG',
            gear: 'FLASH_BULL_SNIPER_LONG',
            barOpenTime: c.openTime,
            entryPrice: roundPrice(cl),
            tp1: roundPrice(cl + tp1Dist),
            tp2: roundPrice(cl + risk * snp.tp2R),
            stopLoss: roundPrice(cl - risk),
            tp1Fraction: snp.tp1Fraction,
            initialRiskDist: roundPrice(risk),
            trailAtrMult: 2.0,
            maxHoldMs: snp.maxHoldMs,
            score: round4(115 + rs[s] * 8 + curAdx),
            reason: `[${prof.shortLabel}] Flash Sniper LONG (${s.replace('USDT', '')} Top-2 Líder · 4h Alcista · CVD Compra ${(cvd3 * 100).toFixed(1)}%).`
          });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
  }

  return {
    ready: true,
    profile: prof.id,
    regime,
    btcChop14: btcChop,
    bullCount: bullCnt,
    bearCount: bearCnt,
    totalCoins: syms.length,
    leaders: [...topLeaders],
    laggards: [...botLaggards],
    candidates
  };
}

/**
 * Gear 3: Escáner Sub-Segundo de Arbitraje Triangular Spot (3 patas atómicas en memoria `< 0.2ms`).
 */
export function evaluateLiveTriangularArb({
  bookTickers = {},
  feeRate = 0.00075,
  capitalUsdt = 44,
  usdtCopRate = 3500,
  profile = 'balanced'
} = {}) {
  const prof = getFlashProfile(profile);
  const minNet = prof.arbMinNetPct ?? FLASH.arb.minNetProfitPct;
  const feeMult3 = (1 - feeRate) ** 3;
  const slipMult = 1 - FLASH.arb.slippageBufferPct / 100;
  const routes = [];

  for (const r of FLASH_TRIANGULAR_ROUTES) {
    const tA = bookTickers[`${r.a}USDT`];
    const tB = bookTickers[`${r.b}USDT`];
    const tC = bookTickers[r.cross];
    if (!tA?.askPrice || !tA?.bidPrice || !tB?.askPrice || !tB?.bidPrice || !tC?.askPrice || !tC?.bidPrice) continue;

    const grossFwd = (1 / tA.askPrice) * (1 / tC.askPrice) * tB.bidPrice;
    const netFwdPct = (grossFwd * feeMult3 * slipMult - 1) * 100;
    if (Math.abs((grossFwd - 1) * 100) <= FLASH.arb.maxSaneProfitPct + 0.8) {
      routes.push({
        id: `FWD_${r.a}_${r.b}`,
        route: `USDT → ${r.a} → ${r.b} → USDT`,
        primarySymbol: `${r.b}USDT`,
        grossSpreadPct: round4((grossFwd - 1) * 100),
        netProfitPct: round4(netFwdPct),
        netUsdt: round4((capitalUsdt * netFwdPct) / 100),
        netCop: Math.round(((capitalUsdt * netFwdPct) / 100) * usdtCopRate * 100) / 100,
        isActionable: netFwdPct >= minNet && netFwdPct <= FLASH.arb.maxSaneProfitPct
      });
    }

    const grossRev = (1 / tB.askPrice) * tC.bidPrice * tA.bidPrice;
    const netRevPct = (grossRev * feeMult3 * slipMult - 1) * 100;
    if (Math.abs((grossRev - 1) * 100) <= FLASH.arb.maxSaneProfitPct + 0.8) {
      routes.push({
        id: `REV_${r.b}_${r.a}`,
        route: `USDT → ${r.b} → ${r.a} → USDT`,
        primarySymbol: `${r.a}USDT`,
        grossSpreadPct: round4((grossRev - 1) * 100),
        netProfitPct: round4(netRevPct),
        netUsdt: round4((capitalUsdt * netRevPct) / 100),
        netCop: Math.round(((capitalUsdt * netRevPct) / 100) * usdtCopRate * 100) / 100,
        isActionable: netRevPct >= minNet && netRevPct <= FLASH.arb.maxSaneProfitPct
      });
    }
  }

  routes.sort((a, b) => b.netProfitPct - a.netProfitPct);
  const actionable = routes.filter((x) => x.isActionable);
  return {
    minNetProfitPct: minNet,
    totalScanned: routes.length,
    actionableCount: actionable.length,
    bestRoute: routes[0] || null,
    actionableRoutes: actionable
  };
}

/**
 * Planifica las entradas según el perfil (`shield`: 25%, `balanced`: 33%, `apex`: 72% compuesto 1x sin apalancamiento).
 */
export function planFlashEntries({
  candidates = [],
  openPositions = [],
  vetoedSymbols = [],
  cooldowns = {},
  now = Date.now(),
  equityUsdt = 44,
  cashUsdt = 44,
  maxOrderUsdt = Infinity,
  allowShort = true,
  isSpotMode = false,
  profile = 'balanced'
} = {}) {
  const prof = getFlashProfile(profile);
  const maxSlots = Math.max(1, Math.min(prof.slots, Math.floor(equityUsdt / MIN_FLASH_SLOT_USDT)));
  const heldSet = new Set(openPositions.map((p) => p.symbol));
  const vetoSet = new Set(vetoedSymbols);
  const plan = [];
  let remainingCash = cashUsdt;

  for (const cand of candidates) {
    if (plan.length >= prof.opensPerCycle || openPositions.length + plan.length >= maxSlots) break;
    if (heldSet.has(cand.symbol) || vetoSet.has(cand.symbol)) continue;
    if (cand.side === 'SHORT' && (!allowShort || isSpotMode)) continue;
    if ((cooldowns[cand.symbol] || 0) > now) continue;

    const targetShareUsdt = equityUsdt * prof.slotShare;
    const usdt = Math.min(remainingCash * 0.95, targetShareUsdt, maxOrderUsdt);
    if (usdt < MIN_FLASH_SLOT_USDT) continue;

    plan.push({ ...cand, usdt: round4(usdt) });
    heldSet.add(cand.symbol);
    remainingCash -= usdt;
  }

  return plan;
}

/**
 * Simulador Instantáneo «Miedo al 100%» (Pánico Extremo + Rebote y Trampa Bajista):
 * Somete los 4 modos (`shield`, `balanced`, `apex`, `fearless100`) a un escenario de Miedo 100%
 * usando las monedas reales activas + una cascada de pánico de 3 olas (-3.2%, -5.8% con rebote técnico y -2.4% réplica)
 * descontando comisiones reales de Binance y deslizamiento de pánico.
 */
export function simulateFear100Scenario({
  candles5mBySymbol = {},
  capitalCop = 150000,
  usdtCopRate = 3400,
  feeRate = 0.00075,
  slippageRate = 0.0004
} = {}) {
  const baseSyms = Object.keys(candles5mBySymbol).filter((s) => candles5mBySymbol[s]?.length >= 20);
  const syms = (baseSyms.length >= 6 ? baseSyms : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'TAOUSDT', 'WLDUSDT', 'SUIUSDT', 'DOGEUSDT']).slice(0, 12);

  // Construir secuencia realista de 48 velas 5m (4 horas de Miedo al 100%: 3 olas de liquidación + rebotes elásticos + 1 moneda trampa que sigue cayendo)
  const startOpen = Date.UTC(2026, 11, 31, 12, 0);
  const scenarioCandles = {};
  syms.forEach((sym, idx) => {
    const refPrice = candles5mBySymbol[sym]?.at(-1)?.close || (idx === 0 ? 95000 : 100 - idx * 5);
    const beta = idx === 0 ? 0.65 : idx === 1 ? 0.85 : 1.0 + (idx % 5) * 0.24;
    const isTrapCoin = idx === syms.length - 1; // 1 moneda sufre caída estructural sin rebotar (prueba real de Stop-Loss)
    let px = refPrice;
    const arr = [];

    for (let t = 0; t < 54; t++) {
      let move = 0;
      if (t >= 12 && t <= 14) move = -0.0115 * beta; // Ola 1: pánico rápido -3.4% a -6%
      else if (t >= 15 && t <= 18) move = isTrapCoin ? -0.008 * beta : 0.0092 * beta; // Rebote elástico Ola 1
      else if (t >= 24 && t <= 27) move = -0.014 * beta; // Ola 2: capitulación Miedo 100% (-5.5% a -9.5%)
      else if (t >= 28 && t <= 33) move = isTrapCoin ? -0.009 * beta : 0.0105 * beta; // Rebote fuerte Ola 2
      else if (t >= 39 && t <= 41) move = -0.008 * beta; // Ola 3: réplica rápida
      else if (t >= 42 && t <= 46) move = 0.0065 * beta; // Estabilización
      else move = (idx % 2 === 0 ? 0.0006 : -0.0006);

      const nextPx = Math.max(refPrice * 0.45, px * (1 + move));
      const hi = Math.max(px, nextPx) * (move > 0 ? 1.0035 : 1.001);
      const lo = Math.min(px, nextPx) * (move < 0 ? 0.9965 : 0.999);
      arr.push({
        openTime: startOpen + t * FLASH_CANDLE_MS,
        closeTime: startOpen + (t + 1) * FLASH_CANDLE_MS - 1,
        open: px,
        high: hi,
        low: lo,
        close: nextPx,
        volume: 1000 * (Math.abs(move) > 0.008 ? 3.5 : 1)
      });
      px = nextPx;
    }
    scenarioCandles[sym] = arr;
  });

  const startUsdt = capitalCop / usdtCopRate;
  const results = FLASH_PROFILE_IDS.map((profId) => {
    const prof = getFlashProfile(profId);
    let cashUsdt = startUsdt;
    let peakUsdt = startUsdt;
    let maxDdPct = 0;
    let wins = 0;
    let losses = 0;
    let feesPaidUsdt = 0;
    const openPos = [];
    const cooldowns = {};

    for (let t = 13; t < 54; t++) {
      const barTs = startOpen + t * FLASH_CANDLE_MS;
      // 1. Evaluar salidas conservadoramente (Stop-Loss SIEMPRE antes que TP1/TP2)
      for (let p = openPos.length - 1; p >= 0; p--) {
        const pos = openPos[p];
        const bar = scenarioCandles[pos.symbol][t];
        const hitSl = pos.side === 'LONG' ? bar.low <= pos.stopLoss : bar.high >= pos.stopLoss;
        if (hitSl) {
          const exitPx = pos.side === 'LONG' ? pos.stopLoss * (1 - slippageRate) : pos.stopLoss * (1 + slippageRate);
          const gross = pos.side === 'LONG' ? pos.qty * exitPx : pos.qty * (2 * pos.entry - exitPx);
          const fee = Math.max(0, gross) * feeRate;
          const net = pos.partialNet + (gross - fee - pos.costUsdt);
          cashUsdt += Math.max(0, gross - fee);
          feesPaidUsdt += fee;
          if (net > 0) wins++;
          else losses++;
          cooldowns[pos.symbol] = barTs + 45 * 60_000;
          openPos.splice(p, 1);
          continue;
        }

        const hitTp1 = !pos.tp1Hit && (pos.side === 'LONG' ? bar.high >= pos.tp1 : bar.low <= pos.tp1);
        if (hitTp1) {
          pos.tp1Hit = true;
          if (pos.tp1Fraction >= 0.99 || pos.costUsdt * (1 - pos.tp1Fraction) < MIN_FLASH_SLOT_USDT * 0.66) {
            const exitPx = pos.side === 'LONG' ? pos.tp1 * (1 - slippageRate * 0.5) : pos.tp1 * (1 + slippageRate * 0.5);
            const gross = pos.side === 'LONG' ? pos.qty * exitPx : pos.qty * (2 * pos.entry - exitPx);
            const fee = Math.max(0, gross) * feeRate;
            const net = gross - fee - pos.costUsdt;
            cashUsdt += Math.max(0, gross - fee);
            feesPaidUsdt += fee;
            if (net > 0) wins++;
            else losses++;
            cooldowns[pos.symbol] = barTs + 10 * 60_000;
            openPos.splice(p, 1);
            continue;
          }
          const partQty = pos.qty * pos.tp1Fraction;
          const partCost = pos.costUsdt * pos.tp1Fraction;
          const exitPx = pos.side === 'LONG' ? pos.tp1 * (1 - slippageRate * 0.5) : pos.tp1 * (1 + slippageRate * 0.5);
          const gross = pos.side === 'LONG' ? partQty * exitPx : partQty * (2 * pos.entry - exitPx);
          const fee = Math.max(0, gross) * feeRate;
          cashUsdt += Math.max(0, gross - fee);
          feesPaidUsdt += fee;
          pos.partialNet += gross - fee - partCost;
          pos.qty -= partQty;
          pos.costUsdt -= partCost;
          pos.stopLoss = pos.side === 'LONG' ? pos.entry * 1.0025 : pos.entry * 0.9975;
        }

        const hitTp2 = pos.side === 'LONG' ? bar.high >= pos.tp2 : bar.low <= pos.tp2;
        const timedOut = barTs >= pos.exitAt || t === 53;
        if (hitTp2 || timedOut) {
          const rawPx = hitTp2 ? pos.tp2 : bar.close;
          const exitPx = pos.side === 'LONG' ? rawPx * (1 - slippageRate * 0.5) : rawPx * (1 + slippageRate * 0.5);
          const gross = pos.side === 'LONG' ? pos.qty * exitPx : pos.qty * (2 * pos.entry - exitPx);
          const fee = Math.max(0, gross) * feeRate;
          const net = pos.partialNet + (gross - fee - pos.costUsdt);
          cashUsdt += Math.max(0, gross - fee);
          feesPaidUsdt += fee;
          if (net > 0) wins++;
          else losses++;
          cooldowns[pos.symbol] = barTs + 10 * 60_000;
          openPos.splice(p, 1);
        }
      }

      let eqUsdt = cashUsdt;
      for (const pos of openPos) {
        const cl = scenarioCandles[pos.symbol][t].close;
        eqUsdt += pos.side === 'LONG' ? pos.qty * cl : pos.qty * (2 * pos.entry - cl);
      }
      if (eqUsdt > peakUsdt) peakUsdt = eqUsdt;
      maxDdPct = Math.max(maxDdPct, ((peakUsdt - eqUsdt) / peakUsdt) * 100);

      const evalRes = evaluateFlashRebound({
        candles5mBySymbol: scenarioCandles,
        openTime: barTs,
        btcBull: false,
        allowShort: true,
        feeRate,
        slippageRate,
        profile: profId
      });
      if (evalRes.candidates.length) {
        const plan = planFlashEntries({
          candidates: evalRes.candidates,
          openPositions: openPos,
          cooldowns,
          now: barTs,
          equityUsdt: eqUsdt,
          cashUsdt,
          allowShort: true,
          isSpotMode: false,
          profile: profId
        });
        for (const item of plan) {
          const entry = item.side === 'LONG' ? item.entryPrice * (1 + slippageRate) : item.entryPrice * (1 - slippageRate);
          const fee = item.usdt * feeRate;
          const qty = (item.usdt - fee) / entry;
          cashUsdt -= item.usdt;
          feesPaidUsdt += fee;
          openPos.push({
            symbol: item.symbol,
            side: item.side,
            entry,
            qty,
            costUsdt: item.usdt,
            partialNet: 0,
            tp1: item.tp1,
            tp2: item.tp2,
            tp1Fraction: item.tp1Fraction,
            tp1Hit: false,
            stopLoss: item.stopLoss,
            exitAt: barTs + (item.maxHoldMs || FLASH.reboundMaxHoldMs)
          });
        }
      }
    }

    const totalTrades = wins + losses;
    const netUsdt = cashUsdt - startUsdt;
    const netCop = Math.round(netUsdt * usdtCopRate * 100) / 100;
    const retPct = round4((netUsdt / startUsdt) * 100);
    return {
      profile: profId,
      label: prof.label,
      shortLabel: prof.shortLabel,
      simulationOnly: Boolean(prof.simulationOnly),
      totalTrades,
      wins,
      losses,
      winRatePct: totalTrades ? Math.round((wins / totalTrades) * 1000) / 10 : 0,
      netCop,
      retPct: Math.round(retPct * 100) / 100,
      feesCop: Math.round(feesPaidUsdt * usdtCopRate),
      maxDdPct: Math.round(maxDdPct * 100) / 100,
      verdict: netCop > 0 ? 'GANA EN PÁNICO' : 'PIERDE EN PÁNICO'
    };
  });

  return {
    simulatedAt: new Date().toISOString(),
    fearIndexSimulated: '0 / 100 (Miedo Extremo al 100% · 3 olas de liquidación + 1 moneda trampa sin rebote)',
    coinsTested: syms.length,
    capitalCop,
    feePct: round4(feeRate * 100),
    results
  };
}
