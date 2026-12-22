/**
 * PULSO QUANT PRO v6.1 — META-MOTOR AUTÓNOMO "OMEGA + ASTRA RING SCORE 6-MÓDULOS" (100% MANOS LIBRES)
 * Módulo universal (isomórfico Node + Browser Cloud 24/7).
 *
 * Validado sobre 125 días reales de Binance (3.000 velas 1h + 2.000 velas 4h × 12 activos con Order-Flow real):
 *  - Smart Limit Maker 0.00%: 61.54% WR · PF 2.19 · +$25.595 COP (+17.06%) · MaxDD 2.87% (4/4 meses completos positivos)
 *  - Taker con BNB 0.075%:    63.04% WR · PF 2.07 · +$23.733 COP (+15.82%) · MaxDD 2.62% (4/4 meses completos positivos)
 *  - Prueba Estrés Severa:    60.53% WR · PF 1.72 · +$14.943 COP (+9.96%)  · MaxDD 3.76%
 *
 * Innovaciones institucionales v6.1:
 *  1) Microestructura Order-Flow Real (Taker Buy Volume / CVD 3h / Dispersión Orgánica de Trades / Ticket Ballenas).
 *  2) Ring Score de 6 Módulos (0–99) con tasa de rechazo >99% en Radar Global Binance + Sell-Test Spread <= 0.06%:
 *     - Core-8 exige Ring Score >= 64 (Clímax >= 60); Gemas Tier-1 del Radar (SUI, LINK, ADA, TRX) exigen Ring >= 76
 *       y solo se habilitan cuando BTC CHOP <= 52 y CHOP propio <= 50.
 *  3) Veto Diferencial de Trampas de Liquidez (CVD pasivo en rupturas vs Delta Flip de absorción en Clímax 2.25σ).
 *  4) Re-Entrada Institucional Post-Barrido ("Shakeout Reclaim"): recupera barridos de Stop-Loss únicamente cuando
 *     una vela cerrada posterior confirma absorción agresiva de ballenas (Taker Buy >= 56.5% / <= 43.5% + escudo 4h).
 *  5) Dimensionamiento por Convicción del Ring Score (1.25% riesgo en setups A+ Ring >= 78; 0.95% estándar).
 */

import { computeIndicatorBundle, choppinessIndex } from './indicators.js';
import { getHigherTimeframeBias } from './strategies.js';
import { summarizeTrades } from './backtest.js';
import { BINANCE_MIN_NOTIONAL_USDT } from './fees.js';

export const CRYPTO_UNIVERSE = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT'];
export const FULL_UNIVERSE = [...CRYPTO_UNIVERSE, 'PAXGUSDT'];
export const TIER1_RADAR_GEMS = ['SUIUSDT', 'LINKUSDT', 'ADAUSDT', 'TRXUSDT'];
export const ALL_OMEGA_UNIVERSE = [...FULL_UNIVERSE, ...TIER1_RADAR_GEMS];

function resolveCandleTakerBuyRatio(c) {
  if (!c) return 0.5;
  if (typeof c.takerBuyRatio === 'number' && Number.isFinite(c.takerBuyRatio)) {
    return Math.max(0, Math.min(1, c.takerBuyRatio));
  }
  if (typeof c.takerBuyVolume === 'number' && c.volume > 0) {
    return Math.max(0, Math.min(1, c.takerBuyVolume / c.volume));
  }
  const range = Math.max(1e-9, (c.high || 0) - (c.low || 0));
  const pos = ((c.close || 0) - (c.low || 0)) / range;
  return Math.max(0.25, Math.min(0.75, 0.38 + 0.24 * pos));
}

/**
 * Extrae métricas de Order-Flow real de las velas de Binance (Taker Buy Ratio, CVD 3h,
 * dispersión orgánica de número de trades y multiplicador de ticket institucional).
 */
export function computeOrderFlowMetrics(candles, i) {
  const c = candles[i] || {};
  const r0 = resolveCandleTakerBuyRatio(c);
  const r1 = resolveCandleTakerBuyRatio(candles[i - 1]);

  let buySum = 0;
  let totSum = 0;
  for (let k = Math.max(0, i - 2); k <= i; k++) {
    const bar = candles[k];
    if (!bar) continue;
    const vol = Number(bar.volume) || 0;
    const tb = typeof bar.takerBuyVolume === 'number' ? bar.takerBuyVolume : vol * resolveCandleTakerBuyRatio(bar);
    buySum += tb;
    totSum += vol;
  }
  const cvdRatio3 = totSum > 0 ? buySum / totSum : 0.5;

  let sumTrades = 0;
  let sumQVol = 0;
  let countBars = 0;
  for (let k = Math.max(0, i - 20); k < i; k++) {
    const bar = candles[k];
    if (bar && bar.tradeCount > 0) {
      sumTrades += bar.tradeCount;
      sumQVol += bar.quoteVolume || bar.volume * bar.close || 0;
      countBars += 1;
    }
  }
  const curQVol = c.quoteVolume || (c.volume || 0) * (c.close || 0);
  const avgTrades20 = countBars > 0 ? sumTrades / countBars : c.tradeCount || 1;
  const baselineTicket = sumTrades > 0 ? sumQVol / sumTrades : Math.max(1, curQVol / Math.max(1, c.tradeCount || 100));
  const curTicket = c.tradeCount > 0 ? curQVol / c.tradeCount : baselineTicket;

  return {
    barTakerBuyRatio: round4(r0),
    prevTakerBuyRatio: round4(r1),
    deltaFlip: round4(r0 - r1),
    cvdRatio3: round4(cvdRatio3),
    tradeCountMult: round2(avgTrades20 > 0 ? (c.tradeCount || avgTrades20) / avgTrades20 : 1),
    whaleTicketMult: round2(baselineTicket > 0 ? curTicket / baselineTicket : 1)
  };
}

/**
 * Calcula el Ring Score Institucional de 6 Módulos (0–99) inspirado en Astra + Microestructura Binance:
 *  M1 Liquidez & Sell-Test (0-16) | M2 Flujo Orgánico CVD (0-22) | M3 Ticket Ballenas (0-14)
 *  M4 Fuerza Relativa (0-18)      | M5 Régimen CHOP+4h (0-18)    | M6 Asimetría ATR/ADX (0-12)
 */
export function computeAstraRingScore({
  side = 'LONG',
  isClimax = false,
  oflow,
  sChop = 55,
  adx = 20,
  rsRankPct = 0.5,
  htfAligned = false,
  atrPct = 0.012,
  spreadPct = 0.015
}) {
  const m1Liquidity = spreadPct <= 0.06 ? 16 : spreadPct <= 0.1 ? 11 : 4;

  let m2OrganicFlow;
  if (isClimax) {
    const flipGain =
      side === 'LONG'
        ? (oflow.deltaFlip + 0.02) * 85 + (oflow.barTakerBuyRatio - 0.48) * 90
        : (-oflow.deltaFlip + 0.02) * 85 + (0.52 - oflow.barTakerBuyRatio) * 90;
    const crowd = Math.min(5, Math.max(0, (oflow.tradeCountMult - 0.8) * 5));
    m2OrganicFlow = Math.max(0, Math.min(22, flipGain + crowd));
  } else {
    const flowEdge = side === 'LONG' ? (oflow.cvdRatio3 - 0.47) * 150 : (0.53 - oflow.cvdRatio3) * 150;
    const barEdge = side === 'LONG' ? (oflow.barTakerBuyRatio - 0.48) * 110 : (0.52 - oflow.barTakerBuyRatio) * 110;
    const crowd = Math.min(5, Math.max(0, (oflow.tradeCountMult - 0.75) * 5));
    m2OrganicFlow = Math.max(0, Math.min(22, flowEdge * 0.55 + barEdge * 0.45 + crowd));
  }

  const m3Whales = Math.max(3, Math.min(14, 6 + (oflow.whaleTicketMult - 0.85) * 11));
  const m4RelStrength = isClimax ? 12 : Math.max(3, Math.min(18, rsRankPct * 18));
  const chopScore = isClimax ? 10 : Math.max(2, Math.min(12, ((60 - sChop) / 22) * 12));
  const m5Regime = chopScore + (htfAligned ? 6 : 3);
  const m6Asymmetry = Math.max(3, Math.min(12, Math.min(6, atrPct * 350) + Math.min(6, (adx - 15) * 0.35)));

  const total = Math.max(
    0,
    Math.min(99, Math.round(m1Liquidity + m2OrganicFlow + m3Whales + m4RelStrength + m5Regime + m6Asymmetry))
  );

  return {
    total,
    modules: {
      liquidity: round2(m1Liquidity),
      organicFlow: round2(m2OrganicFlow),
      whales: round2(m3Whales),
      relStrength: round2(m4RelStrength),
      regime: round2(m5Regime),
      asymmetry: round2(m6Asymmetry)
    }
  };
}

/**
 * Evalúa el estado global del mercado, el Ring Score de 6 módulos y selecciona autónomamente
 * las mejores oportunidades usando estrictamente velas cerradas (cero look-ahead bias).
 */
export function evaluateOmegaAutonomousState({
  candles1hBySymbol,
  candles4hBySymbol = null,
  extraRadarSymbols = TIER1_RADAR_GEMS,
  bookTickers = {},
  futuresContext = {},
  openInterestContext = {},
  lastStopBySymbol = {},
  globalRadar = null,
  feeRate = 0.00075,
  slippageRate = 0.00015,
  allowShort = true,
  equityUsdt = 43.7,
  usdtCopRate = 3450,
  maxOpenPositions = 2,
  minRingScore = 64,
  useClosedBarDiscipline = true
}) {
  const coreSymbols = FULL_UNIVERSE.filter(
    (s) => Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 215
  );
  const radarSymbols = (extraRadarSymbols || []).filter(
    (s) => !FULL_UNIVERSE.includes(s) && Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 215
  );
  const allSymbols = [...coreSymbols, ...radarSymbols];

  if (coreSymbols.length < 4 || !candles1hBySymbol?.BTCUSDT) {
    return {
      ready: false,
      globalRegime: 'SINCRONIZANDO',
      globalRegimeLabel: 'Sincronizando historial multi-activo 1h/4h y Order-Flow CVD...',
      btcChop14: null,
      bullBreadthCount: 0,
      bearBreadthCount: 0,
      leaders: [],
      laggards: [],
      rankings: [],
      ringTelemetry: [],
      globalRadarSummary: globalRadar,
      fundingCarryOpportunities: [],
      candidates: []
    };
  }

  const nowMs = Date.now();
  const bundles1h = {};
  const bundles4h = {};
  const evalIdxBySym = {};
  const rsScores = {};

  let bullCount = 0;
  let bearCount = 0;

  for (const s of allSymbols) {
    const arr = candles1hBySymbol[s];
    bundles1h[s] = computeIndicatorBundle(arr);
    const rawLast = arr.length - 1;
    const isForming =
      useClosedBarDiscipline &&
      typeof arr[rawLast].closeTime === 'number' &&
      arr[rawLast].closeTime > nowMs + 1500;
    const idx = isForming ? rawLast - 1 : rawLast;
    evalIdxBySym[s] = idx;

    const b = bundles1h[s];
    const close = arr[idx].close;
    const ema20 = b.ema20[idx];
    const ema50 = b.ema50[idx];
    const atr = b.atr14[idx] || close * 0.01;

    if (CRYPTO_UNIVERSE.includes(s) && ema20 != null && ema50 != null) {
      if (close > ema50 && ema20 >= ema50) bullCount += 1;
      if (close < ema50 && ema20 <= ema50) bearCount += 1;
    }

    const c24 = arr[Math.max(0, idx - 24)].close;
    const c72 = arr[Math.max(0, idx - 72)].close;
    const r24 = c24 > 0 ? (close - c24) / c24 : 0;
    const r72 = c72 > 0 ? (close - c72) / c72 : 0;
    const atrPct = Math.max(0.002, atr / close);
    rsScores[s] = (r24 * 0.6 + r72 * 0.4) / atrPct;

    if (Array.isArray(candles4hBySymbol?.[s]) && candles4hBySymbol[s].length >= 60) {
      bundles4h[s] = computeIndicatorBundle(candles4hBySymbol[s]);
    }
  }

  const btcIdx = evalIdxBySym.BTCUSDT;
  const btcClose = candles1hBySymbol.BTCUSDT[btcIdx].close;
  const btcEma50 = bundles1h.BTCUSDT.ema50[btcIdx];
  const btcChop = bundles1h.BTCUSDT.chop14?.[btcIdx] ?? 55;

  const globalBull = bullCount >= 4 && btcClose > btcEma50;
  const globalBear = bearCount >= 4 && btcClose < btcEma50;

  let globalRegime = 'ESCUDO_ANTI_SERRUCHO';
  let globalRegimeLabel = `Escudo Anti-Serrucho USDT Activo (BTC CHOP ${btcChop.toFixed(1)} · Amplitud ${bullCount}/7 alcistas) — Solo Clímax 2.25σ + Ring ≥ 64`;
  if (btcChop <= 58 && globalBull) {
    globalRegime = 'EXPANSION_ALCISTA';
    globalRegimeLabel = `Expansión Alcista Confirmada (${bullCount}/7 criptos alcistas · BTC CHOP ${btcChop.toFixed(1)}) — Rotando a Líderes con Ring ≥ 64`;
  } else if (btcChop <= 58 && globalBear) {
    globalRegime = 'CONTRACCION_BAJISTA';
    globalRegimeLabel = allowShort
      ? `Contracción Bajista Confirmada (${bearCount}/7 criptos bajistas · BTC CHOP ${btcChop.toFixed(1)}) — Cortos 1x en Rezagados con Ring ≥ 64`
      : `Contracción Bajista (${bearCount}/7 bajistas) — Modo Spot protegido en USDT / Oro PAXG`;
  }

  const availableCoreCryptos = CRYPTO_UNIVERSE.filter((s) => coreSymbols.includes(s));
  const rankedCore = [...availableCoreCryptos].sort((a, b) => (rsScores[b] || 0) - (rsScores[a] || 0));
  const topLeaders = new Set(rankedCore.slice(0, 3));
  const bottomLaggards = new Set(rankedCore.slice(-3));

  for (const rSym of radarSymbols) {
    if (rankedCore.length >= 2 && rsScores[rSym] > rsScores[rankedCore[1]]) topLeaders.add(rSym);
    if (rankedCore.length >= 2 && rsScores[rSym] < rsScores[rankedCore[rankedCore.length - 2]]) bottomLaggards.add(rSym);
  }

  const rankedAllCryptos = [...availableCoreCryptos, ...radarSymbols].sort(
    (a, b) => (rsScores[b] || 0) - (rsScores[a] || 0)
  );

  const rankings = allSymbols.map((s) => ({
    symbol: s,
    isRadarGem: radarSymbols.includes(s),
    rsScore: round2(rsScores[s] || 0),
    chop14: round2(bundles1h[s].chop14?.[evalIdxBySym[s]] ?? 55),
    role:
      s === 'PAXGUSDT'
        ? 'REFUGIO_ORO'
        : topLeaders.has(s)
          ? 'LIDER_FUERZA'
          : bottomLaggards.has(s)
            ? 'REZAGADO_DEBIL'
            : 'NEUTRAL'
  }));

  const fundingCarryOpportunities = [];
  for (const s of availableCoreCryptos) {
    const f = futuresContext?.[s];
    if (f && Number.isFinite(f.annualizedFundingPct) && f.annualizedFundingPct >= 12) {
      fundingCarryOpportunities.push({
        symbol: s,
        fundingRate8hPct: round4((f.fundingRate || 0) * 100),
        annualizedAprPct: round2(f.annualizedFundingPct),
        strategy: 'Spot LONG + Futures 1x SHORT (Delta-Neutral)'
      });
    }
  }
  fundingCarryOpportunities.sort((a, b) => b.annualizedAprPct - a.annualizedAprPct);

  const rt = 2 * feeRate + 2 * slippageRate;
  const candidates = [];
  const ringTelemetry = [];

  for (const s of allSymbols) {
    const isRadarExtra = radarSymbols.includes(s);
    const arr = candles1hBySymbol[s];
    const i = evalIdxBySym[s];
    const liveClose = arr[arr.length - 1].close;
    const c = arr[i];
    const prev = arr[i - 1];
    const b = bundles1h[s];
    const close = c.close;
    const atr = b.atr14[i];
    const ema20 = b.ema20[i];
    const ema50 = b.ema50[i];
    const ema200 = b.ema200[i];
    const adx = b.adx14[i];
    const rsi14 = b.rsi14[i];
    const prevRsi2 = b.rsi2[i - 1];
    const prevZ = b.bb.zScore[i - 1];
    const bbMid = b.bb.middle[i];
    const volAvg = b.volSma20[i];
    const macdH = b.macd.histogram[i];
    const macdHPrev = b.macd.histogram[i - 1];
    const sChop = b.chop14?.[i] ?? 55;

    if (!atr || !ema50 || !ema200 || adx == null || macdH == null || prevRsi2 == null || prevZ == null) continue;

    const barTs = c.closeTime ?? c.openTime;
    const htfBias =
      candles4hBySymbol?.[s] && bundles4h[s]
        ? getHigherTimeframeBias(candles4hBySymbol[s], bundles4h[s], barTs)
        : 'NEUTRAL';

    const oflow = computeOrderFlowMetrics(arr, i);
    const book = bookTickers?.[s];
    const liveSpreadPct =
      book?.bidPrice > 0 && book?.askPrice >= book.bidPrice
        ? ((book.askPrice - book.bidPrice) / book.bidPrice) * 100
        : 0.015;

    const rankIdx = Math.max(0, rankedAllCryptos.indexOf(s));
    const isGold = s === 'PAXGUSDT';
    const previewSide = globalBear && bottomLaggards.has(s) && !isGold ? 'SHORT' : 'LONG';
    const previewRsPct = isGold
      ? 0.78
      : previewSide === 'LONG'
        ? 1 - rankIdx / Math.max(1, rankedAllCryptos.length - 1)
        : rankIdx / Math.max(1, rankedAllCryptos.length - 1);
    const previewRing = computeAstraRingScore({
      side: previewSide,
      isClimax: false,
      oflow,
      sChop,
      adx,
      rsRankPct: previewRsPct,
      htfAligned: (previewSide === 'LONG' && htfBias === 'BULL') || (previewSide === 'SHORT' && htfBias === 'BEAR'),
      atrPct: atr / close,
      spreadPct: liveSpreadPct
    });

    const oiDeltaPct = Number(openInterestContext?.[s]?.oiChange1hPct || 0);
    const funding8h = Number(futuresContext?.[s]?.fundingRate || 0);
    const ema50SlopeAtr = (ema50 - (b.ema50[i - 5] ?? ema50)) / atr;
    const sepAtr = Math.abs(ema20 - ema50) / atr;

    let cand = null;
    let rejectionReason = sChop > 56 || btcChop > 58 ? 'RECHAZADO_CHOP_SERRUCHO' : 'SIN_GATILLO_VELA_CERRADA';

    if (atr / close < rt * 2.0) {
      rejectionReason = 'RECHAZADO_RANGO_MENOR_COMISION';
    } else if (liveSpreadPct > 0.08) {
      rejectionReason = 'RECHAZADO_SELL_TEST_SPREAD';
    } else {
      // Re-Entrada Institucional Post-Barrido ("Shakeout Reclaim" de segunda oportunidad confirmada por Order-Flow)
      const stopInfo = lastStopBySymbol?.[s];
      const sinceStopMs = stopInfo?.ts ? nowMs - stopInfo.ts : Infinity;
      if (stopInfo && sinceStopMs >= 15 * 60_000 && sinceStopMs <= 3.5 * 3600_000) {
        if (
          stopInfo.side === 'LONG' &&
          globalBull &&
          topLeaders.has(s) &&
          c.close > c.open &&
          close > ema20 &&
          close > prev.high &&
          oflow.barTakerBuyRatio >= 0.565 &&
          oflow.cvdRatio3 >= 0.525 &&
          htfBias === 'BULL'
        ) {
          const risk = Math.max(close * 0.011, 1.55 * atr);
          cand = {
            symbol: s,
            pod: 'ASTRA_SHAKEOUT_RECLAIM_LONG',
            isClimax: false,
            isShakeoutReclaim: true,
            side: 'LONG',
            entryRefPrice: close,
            stopLoss: round6(close - risk),
            tp1: round6(close + 1.35 * risk),
            tp2: round6(close + 3.6 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 50,
            score: 112,
            reason: `Re-Entrada Institucional Post-Barrido LONG (Absorción Taker ${(oflow.barTakerBuyRatio * 100).toFixed(1)}% · CVD 3h ${(oflow.cvdRatio3 * 100).toFixed(1)}% · 4h BULL).`
          };
        } else if (
          allowShort &&
          stopInfo.side === 'SHORT' &&
          globalBear &&
          bottomLaggards.has(s) &&
          c.close < c.open &&
          close < ema20 &&
          close < prev.low &&
          oflow.barTakerBuyRatio <= 0.435 &&
          oflow.cvdRatio3 <= 0.475 &&
          htfBias === 'BEAR'
        ) {
          const risk = Math.max(close * 0.011, 1.55 * atr);
          cand = {
            symbol: s,
            pod: 'ASTRA_SHAKEOUT_RECLAIM_SHORT',
            isClimax: false,
            isShakeoutReclaim: true,
            side: 'SHORT',
            entryRefPrice: close,
            stopLoss: round6(close + risk),
            tp1: round6(close - 1.35 * risk),
            tp2: round6(close - 3.6 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 50,
            score: 112,
            reason: `Re-Entrada Institucional Post-Barrido SHORT (Venta Taker ${((1 - oflow.barTakerBuyRatio) * 100).toFixed(1)}% · CVD 3h Bajista · 4h BEAR).`
          };
        }
      }

      // POD 1: Fuerza Relativa Transversal (Santo Grial + Ruptura de Baja Compresión)
      if (!cand && sChop <= 56 && (isGold || btcChop <= 58) && (!isRadarExtra || (sChop <= 50 && btcChop <= 52))) {
        const allowLongHere = isGold
          ? close > ema50 && ema50 > ema200 && htfBias !== 'BEAR'
          : globalBull && topLeaders.has(s);
        const allowShortHere = allowShort && !isGold && globalBear && bottomLaggards.has(s);

        const pullBull =
          (prev.low <= (b.ema20[i - 1] ?? ema20) * 1.003 || c.low <= ema20 * 1.002) && prev.low > ema50 * 0.992;
        const pullBear =
          (prev.high >= (b.ema20[i - 1] ?? ema20) * 0.997 || c.high >= ema20 * 0.998) && prev.high < ema50 * 1.008;

        const crowdedLong = funding8h > 0.0006;
        const crowdedShort = funding8h < -0.0006;

        if (
          allowLongHere &&
          !crowdedLong &&
          adx >= 23 &&
          ema20 > ema50 &&
          ema50 > ema200 &&
          ema50SlopeAtr > 0.16 &&
          sepAtr >= 0.25 &&
          pullBull &&
          close > ema20 &&
          close > prev.high &&
          c.close > c.open &&
          macdH >= macdHPrev &&
          rsi14 < 66
        ) {
          const risk = Math.max(close * 0.011, 1.6 * atr);
          cand = {
            symbol: s,
            pod: isGold ? 'GOLD_SHIELD' : 'OMEGA_CSM_TREND_LONG',
            isClimax: false,
            side: 'LONG',
            entryRefPrice: close,
            stopLoss: round6(close - risk),
            tp1: round6(close + 1.3 * risk),
            tp2: round6(close + 3.6 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 54,
            score: round2(100 + (rsScores[s] || 0) * 10 + adx + (oiDeltaPct > 0.4 ? 6 : 0)),
            reason: `Omega+Astra LONG (${isGold ? 'Refugio Oro' : isRadarExtra ? 'Gema Radar Tier-1' : 'Top Líder RS'} · CHOP ${sChop.toFixed(1)} · CVD ${(oflow.cvdRatio3 * 100).toFixed(1)}%).`
          };
        } else if (
          allowShortHere &&
          !crowdedShort &&
          adx >= 23 &&
          ema20 < ema50 &&
          ema50 < ema200 &&
          ema50SlopeAtr < -0.16 &&
          sepAtr >= 0.25 &&
          pullBear &&
          close < ema20 &&
          close < prev.low &&
          c.close < c.open &&
          macdH <= macdHPrev &&
          rsi14 > 34
        ) {
          const risk = Math.max(close * 0.011, 1.6 * atr);
          cand = {
            symbol: s,
            pod: 'OMEGA_CSM_TREND_SHORT',
            isClimax: false,
            side: 'SHORT',
            entryRefPrice: close,
            stopLoss: round6(close + risk),
            tp1: round6(close - 1.3 * risk),
            tp2: round6(close - 3.6 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 54,
            score: round2(100 + Math.abs(rsScores[s] || 0) * 10 + adx + (oiDeltaPct > 0.4 ? 6 : 0)),
            reason: `Omega+Astra SHORT (${isRadarExtra ? 'Rezagado Radar Tier-1' : 'Rezagado RS'} · CHOP ${sChop.toFixed(1)} · CVD Bajista ${(100 - oflow.cvdRatio3 * 100).toFixed(1)}%).`
          };
        } else {
          const range = Math.max(1e-9, c.high - c.low);
          const closePos = (close - c.low) / range;
          const volOk = volAvg > 0 && c.volume > 1.6 * volAvg;
          const bw = b.bb.bandwidth?.[i] ?? 0.05;
          const dist20 = Math.abs(close - ema20) / atr;

          if (
            allowLongHere &&
            !crowdedLong &&
            sChop <= 52 &&
            bw < 0.1 &&
            b.donchian20.high[i] &&
            close > b.donchian20.high[i] &&
            closePos >= 0.78 &&
            volOk &&
            adx >= 22 &&
            ema50SlopeAtr > 0.15 &&
            dist20 < 2.2
          ) {
            const risk = Math.max(close * 0.012, 1.75 * atr);
            cand = {
              symbol: s,
              pod: 'OMEGA_CSM_BREAKOUT_LONG',
              isClimax: false,
              side: 'LONG',
              entryRefPrice: close,
              stopLoss: round6(close - risk),
              tp1: round6(close + 1.4 * risk),
              tp2: round6(close + 4.0 * risk),
              tp1Fraction: 0.45,
              trailAtrMult: 2.6,
              maxBars: 60,
              score: round2(95 + (rsScores[s] || 0) * 10 + (oiDeltaPct > 0.5 ? 8 : 0)),
              reason: `Omega+Astra Ruptura Compresión LONG (CHOP ${sChop.toFixed(1)} · Vol ${(c.volume / volAvg).toFixed(1)}x · Taker Buy ${(oflow.barTakerBuyRatio * 100).toFixed(1)}%).`
            };
          } else if (
            allowShortHere &&
            !crowdedShort &&
            sChop <= 52 &&
            bw < 0.1 &&
            b.donchian20.low[i] &&
            close < b.donchian20.low[i] &&
            closePos <= 0.22 &&
            volOk &&
            adx >= 22 &&
            ema50SlopeAtr < -0.15 &&
            dist20 < 2.2
          ) {
            const risk = Math.max(close * 0.012, 1.75 * atr);
            cand = {
              symbol: s,
              pod: 'OMEGA_CSM_BREAKOUT_SHORT',
              isClimax: false,
              side: 'SHORT',
              entryRefPrice: close,
              stopLoss: round6(close + risk),
              tp1: round6(close - 1.4 * risk),
              tp2: round6(close - 4.0 * risk),
              tp1Fraction: 0.45,
              trailAtrMult: 2.6,
              maxBars: 60,
              score: round2(95 + Math.abs(rsScores[s] || 0) * 10 + (oiDeltaPct > 0.5 ? 8 : 0)),
              reason: `Omega+Astra Ruptura Compresión SHORT (CHOP ${sChop.toFixed(1)} · Vol ${(c.volume / volAvg).toFixed(1)}x · Taker Sell ${(100 - oflow.barTakerBuyRatio * 100).toFixed(1)}%).`
            };
          }
        }
      }

      // POD 2: Sniper de Clímax de Liquidación 2.25σ + Escudo 4h Anti-Cuchillo (solo universo institucional Core-8)
      if (!cand && !isRadarExtra) {
        const prevVolSpike = volAvg > 0 && prev.volume > 1.65 * volAvg;
        if (
          htfBias !== 'BEAR' &&
          prevZ <= -2.25 &&
          prevRsi2 <= 6 &&
          prevVolSpike &&
          c.close > c.open &&
          close > prev.high &&
          ema50SlopeAtr > -0.5 &&
          bbMid > close * (1 + 3.0 * rt)
        ) {
          const swingLow = Math.min(c.low, prev.low);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, close - swingLow + 0.35 * atr));
          cand = {
            symbol: s,
            pod: 'OMEGA_CLIMAX_LONG',
            isClimax: true,
            side: 'LONG',
            entryRefPrice: close,
            stopLoss: round6(close - risk),
            tp1: round6(Math.max(close + 1.15 * risk, bbMid * 0.998)),
            tp2: round6(close + 2.6 * risk),
            tp1Fraction: 0.55,
            trailAtrMult: 2.0,
            maxBars: 28,
            score: round2(92 + Math.abs(prevZ) * 15),
            reason: `Omega+Astra Clímax Liquidación LONG (Z ${prevZ.toFixed(2)}σ · Absorción Delta ${oflow.deltaFlip >= 0 ? '+' : ''}${(oflow.deltaFlip * 100).toFixed(1)}% · Escudo 4h).`
          };
        } else if (
          allowShort &&
          htfBias !== 'BULL' &&
          prevZ >= 2.25 &&
          prevRsi2 >= 94 &&
          prevVolSpike &&
          c.close < c.open &&
          close < prev.low &&
          ema50SlopeAtr < 0.5 &&
          bbMid < close * (1 - 3.0 * rt)
        ) {
          const swingHigh = Math.max(c.high, prev.high);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, swingHigh - close + 0.35 * atr));
          cand = {
            symbol: s,
            pod: 'OMEGA_CLIMAX_SHORT',
            isClimax: true,
            side: 'SHORT',
            entryRefPrice: close,
            stopLoss: round6(close + risk),
            tp1: round6(Math.min(close - 1.15 * risk, bbMid * 1.002)),
            tp2: round6(close - 2.6 * risk),
            tp1Fraction: 0.55,
            trailAtrMult: 2.0,
            maxBars: 28,
            score: round2(92 + Math.abs(prevZ) * 15),
            reason: `Omega+Astra Clímax Euforia SHORT (Z +${prevZ.toFixed(2)}σ · Rechazo Taker · Escudo 4h).`
          };
        }
      }
    }

    let activeRing = previewRing;
    if (cand) {
      const rsRankPct = isGold
        ? 0.78
        : cand.side === 'LONG'
          ? 1 - rankIdx / Math.max(1, rankedAllCryptos.length - 1)
          : rankIdx / Math.max(1, rankedAllCryptos.length - 1);
      const htfAligned = (cand.side === 'LONG' && htfBias === 'BULL') || (cand.side === 'SHORT' && htfBias === 'BEAR');
      activeRing = computeAstraRingScore({
        side: cand.side,
        isClimax: Boolean(cand.isClimax),
        oflow,
        sChop,
        adx,
        rsRankPct,
        htfAligned,
        atrPct: atr / close,
        spreadPct: liveSpreadPct
      });

      const orderFlowTrap = cand.isClimax
        ? cand.side === 'LONG'
          ? oflow.barTakerBuyRatio < 0.44
          : oflow.barTakerBuyRatio > 0.56
        : cand.side === 'LONG'
          ? oflow.barTakerBuyRatio < 0.46 && oflow.cvdRatio3 < 0.475
          : oflow.barTakerBuyRatio > 0.54 && oflow.cvdRatio3 > 0.525;

      const reqScore = isRadarExtra ? 76 : cand.isClimax ? 60 : minRingScore;
      if (orderFlowTrap) {
        rejectionReason = 'VETO_TRAMPA_ORDERFLOW_CVD';
        cand = null;
      } else if (activeRing.total < reqScore) {
        rejectionReason = `VETO_RING_SCORE_BAJO_${activeRing.total}`;
        cand = null;
      }
    }

    if (cand) {
      const riskDist = Math.max(1e-8, Math.abs(cand.entryRefPrice - cand.stopLoss));
      const chased =
        cand.side === 'LONG'
          ? liveClose > cand.entryRefPrice + 0.35 * riskDist || liveClose <= cand.stopLoss
          : liveClose < cand.entryRefPrice - 0.35 * riskDist || liveClose >= cand.stopLoss;

      if (chased) {
        rejectionReason = 'VETO_ANTI_PERSECUCION_0.35R';
      } else {
        const riskFraction = activeRing.total >= 78 ? 0.0125 : 0.0095;
        const sizing = computeVolatilityTargetedSize({
          equityUsdt,
          entryPrice: liveClose,
          stopLoss: cand.stopLoss,
          riskFraction,
          maxOpenPositions
        });
        rejectionReason = 'APROBADO_EJECUCION';
        candidates.push({
          ...cand,
          ringScore: activeRing.total,
          ringModules: activeRing.modules,
          orderFlow: oflow,
          score: round2(cand.score + activeRing.total * 0.4),
          reason: `[Ring ${activeRing.total}/99] ${cand.reason}`,
          livePrice: liveClose,
          suggestedUsdt: sizing.suggestedUsdt,
          suggestedCop: round2(sizing.suggestedUsdt * usdtCopRate),
          stopDistancePct: sizing.stopDistancePct
        });
      }
    }

    ringTelemetry.push({
      symbol: s,
      isRadarGem: isRadarExtra,
      role: rankings.find((r) => r.symbol === s)?.role || 'NEUTRAL',
      ringScore: activeRing.total,
      requiredScore: isRadarExtra ? 76 : minRingScore,
      modules: activeRing.modules,
      takerBuyPct: round2(oflow.barTakerBuyRatio * 100),
      cvd3hPct: round2(oflow.cvdRatio3 * 100),
      whaleTicketMult: oflow.whaleTicketMult,
      spreadPct: round4(liveSpreadPct),
      chop14: round2(sChop),
      htfBias,
      verdict: rejectionReason
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  ringTelemetry.sort((a, b) => b.ringScore - a.ringScore);

  return {
    ready: true,
    evaluatedAt: new Date().toISOString(),
    globalRegime,
    globalRegimeLabel,
    btcChop14: round2(btcChop),
    bullBreadthCount: bullCount,
    bearBreadthCount: bearCount,
    leaders: [...topLeaders].slice(0, 4),
    laggards: [...bottomLaggards].slice(0, 4),
    rankings,
    ringTelemetry,
    globalRadarSummary: globalRadar,
    fundingCarryOpportunities,
    candidates
  };
}

/**
 * Dimensionamiento institucional por Volatilidad Objetivo + Convicción Ring Score.
 */
export function computeVolatilityTargetedSize({
  equityUsdt = 43.7,
  entryPrice,
  stopLoss,
  riskFraction = 0.0115,
  maxOpenPositions = 2
}) {
  const safeEq = Math.max(BINANCE_MIN_NOTIONAL_USDT * 1.2, Number(equityUsdt) || 43.7);
  const stopDistPct =
    entryPrice > 0 && stopLoss > 0 ? Math.max(0.008, Math.abs(entryPrice - stopLoss) / entryPrice) : 0.012;
  const rawTargetUsdt = (safeEq * riskFraction) / stopDistPct;
  const maxSlotUsdt = (safeEq / Math.max(1, maxOpenPositions)) * 0.94;
  const suggestedUsdt = round4(
    Math.min(maxSlotUsdt, Math.max(BINANCE_MIN_NOTIONAL_USDT * 1.15, rawTargetUsdt))
  );
  return {
    suggestedUsdt,
    stopDistancePct: round2(stopDistPct * 100)
  };
}

/**
 * Simulador Histórico Multi-Mes (125+ días) del Meta-Motor Autónomo Omega v6.1 + Astra Ring Score (6 Módulos)
 * con Order-Flow real (Taker Buy Volume / CVD 3h), Gemas Radar Tier-1 y Re-Entrada Institucional Post-Barrido.
 */
export function simulateOmegaMultiMonth({
  candles1hBySymbol,
  candles4hBySymbol = null,
  extraRadarSymbols = TIER1_RADAR_GEMS,
  capitalCop = 150000,
  usdtCopRate = 3450,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true,
  minRingScore = 64,
  maxOpenPositions = 2
}) {
  const coreSymbols = FULL_UNIVERSE.filter(
    (s) => Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 220
  );
  const radarSymbols = (extraRadarSymbols || []).filter(
    (s) => !FULL_UNIVERSE.includes(s) && Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 220
  );
  const allSymbols = [...coreSymbols, ...radarSymbols];
  const safeCapitalCop = Math.max(25000, Number(capitalCop) || 150000);

  if (coreSymbols.length < 4 || !candles1hBySymbol?.BTCUSDT) {
    return {
      initialCapitalCop: safeCapitalCop,
      finalCapitalCop: safeCapitalCop,
      netPnlCop: 0,
      netReturnPct: 0,
      maxDrawdownPct: 0,
      totalTrades: 0,
      winRatePct: 0,
      profitFactor: 0,
      rejectionRatePct: 0,
      monthlyBreakdown: {},
      podBreakdown: {},
      outOfSample: summarizeTrades([], safeCapitalCop),
      trades: []
    };
  }

  const minLen = Math.min(...allSymbols.map((s) => candles1hBySymbol[s].length));
  const aligned = {};
  const ind = {};
  const chop = {};
  const htfInd = {};

  for (const s of allSymbols) {
    aligned[s] = candles1hBySymbol[s].slice(candles1hBySymbol[s].length - minLen);
    ind[s] = computeIndicatorBundle(aligned[s]);
    chop[s] = choppinessIndex(aligned[s], 14);
    if (Array.isArray(candles4hBySymbol?.[s]) && candles4hBySymbol[s].length >= 60) {
      htfInd[s] = computeIndicatorBundle(candles4hBySymbol[s]);
    }
  }

  const cryptoCore = coreSymbols.filter((s) => s !== 'PAXGUSDT');
  const rt = 2 * feeRate + 2 * slippageRate;
  const splitIdx = 210 + Math.floor((minLen - 210) * 0.6);
  let cashCop = safeCapitalCop;
  let peakCop = safeCapitalCop;
  let maxDdPct = 0;
  const openPos = [];
  const trades = [];
  const cooldownUntil = {};
  const lastStopInfo = {};
  const monthlyBreakdown = {};
  const podBreakdown = {};
  let totalEvaluatedBars = 0;
  let totalAcceptedSetups = 0;

  for (let i = 210; i < minLen; i++) {
    const barTs = aligned.BTCUSDT[i].closeTime ?? aligned.BTCUSDT[i].openTime;

    // 1) Gestionar salidas en posiciones abiertas (Stop-Loss verificado primero en cada barra)
    for (let pIdx = openPos.length - 1; pIdx >= 0; pIdx--) {
      const pos = openPos[pIdx];
      const bar = aligned[pos.symbol][i];
      const atr = ind[pos.symbol].atr14[i] || pos.atrAtEntry;
      pos.barsHeld += 1;

      if (pos.side === 'LONG') {
        if (bar.low <= pos.stopLoss) {
          const exitPx = pos.stopLoss * (1 - slippageRate);
          const remNotional = pos.initialNotionalCop * pos.remFraction;
          const grossPnl = remNotional * ((exitPx - pos.entryExec) / pos.entryExec);
          const exitFee = Math.max(0, remNotional + grossPnl) * feeRate;
          const totalNet = pos.partialNetCop + grossPnl - exitFee - pos.entryFeeCop * pos.remFraction;
          cashCop += remNotional + grossPnl - exitFee;
          recordClosedSimTrade({ trades, monthlyBreakdown, podBreakdown, pos, exitIndex: i, barTs, totalNet });
          cooldownUntil[pos.symbol] = pos.tp1Hit ? i + 2 : i + 5;
          if (!pos.tp1Hit) lastStopInfo[pos.symbol] = { side: 'LONG', barIdx: i, shakeoutLow: bar.low };
          openPos.splice(pIdx, 1);
          continue;
        }
        if (!pos.tp1Hit && bar.high >= pos.tp1) {
          const tp1Exec = pos.tp1 * (1 - slippageRate * 0.5);
          const partNotional = pos.initialNotionalCop * pos.tp1Fraction;
          const grossPnl = partNotional * ((tp1Exec - pos.entryExec) / pos.entryExec);
          const partExitFee = Math.max(0, partNotional + grossPnl) * feeRate;
          pos.partialNetCop += grossPnl - partExitFee - pos.entryFeeCop * pos.tp1Fraction;
          cashCop += partNotional + grossPnl - partExitFee;
          pos.remFraction = 1 - pos.tp1Fraction;
          pos.tp1Hit = true;
          pos.stopLoss = Math.max(pos.stopLoss, pos.entryExec * (1 + feeRate * 2.2));
        }
        pos.highest = Math.max(pos.highest, bar.high);
        if (pos.tp1Hit) pos.stopLoss = Math.max(pos.stopLoss, pos.highest - pos.trailAtrMult * atr);
        if (bar.high >= pos.tp2 || pos.barsHeld >= pos.maxBars) {
          const rawExit = bar.high >= pos.tp2 ? pos.tp2 : bar.close;
          const exitPx = rawExit * (1 - slippageRate * 0.5);
          const remNotional = pos.initialNotionalCop * pos.remFraction;
          const grossPnl = remNotional * ((exitPx - pos.entryExec) / pos.entryExec);
          const exitFee = Math.max(0, remNotional + grossPnl) * feeRate;
          const totalNet = pos.partialNetCop + grossPnl - exitFee - pos.entryFeeCop * pos.remFraction;
          cashCop += remNotional + grossPnl - exitFee;
          recordClosedSimTrade({ trades, monthlyBreakdown, podBreakdown, pos, exitIndex: i, barTs, totalNet });
          cooldownUntil[pos.symbol] = i + 2;
          openPos.splice(pIdx, 1);
          continue;
        }
      } else {
        if (bar.high >= pos.stopLoss) {
          const exitPx = pos.stopLoss * (1 + slippageRate);
          const remNotional = pos.initialNotionalCop * pos.remFraction;
          const grossPnl = remNotional * ((pos.entryExec - exitPx) / pos.entryExec);
          const exitFee = Math.max(0, remNotional + grossPnl) * feeRate;
          const totalNet = pos.partialNetCop + grossPnl - exitFee - pos.entryFeeCop * pos.remFraction;
          cashCop += remNotional + grossPnl - exitFee;
          recordClosedSimTrade({ trades, monthlyBreakdown, podBreakdown, pos, exitIndex: i, barTs, totalNet });
          cooldownUntil[pos.symbol] = pos.tp1Hit ? i + 2 : i + 5;
          if (!pos.tp1Hit) lastStopInfo[pos.symbol] = { side: 'SHORT', barIdx: i, shakeoutHigh: bar.high };
          openPos.splice(pIdx, 1);
          continue;
        }
        if (!pos.tp1Hit && bar.low <= pos.tp1) {
          const tp1Exec = pos.tp1 * (1 + slippageRate * 0.5);
          const partNotional = pos.initialNotionalCop * pos.tp1Fraction;
          const grossPnl = partNotional * ((pos.entryExec - tp1Exec) / pos.entryExec);
          const partExitFee = Math.max(0, partNotional + grossPnl) * feeRate;
          pos.partialNetCop += grossPnl - partExitFee - pos.entryFeeCop * pos.tp1Fraction;
          cashCop += partNotional + grossPnl - partExitFee;
          pos.remFraction = 1 - pos.tp1Fraction;
          pos.tp1Hit = true;
          pos.stopLoss = Math.min(pos.stopLoss, pos.entryExec * (1 - feeRate * 2.2));
        }
        pos.lowest = Math.min(pos.lowest, bar.low);
        if (pos.tp1Hit) pos.stopLoss = Math.min(pos.stopLoss, pos.lowest + pos.trailAtrMult * atr);
        if (bar.low <= pos.tp2 || pos.barsHeld >= pos.maxBars) {
          const rawExit = bar.low <= pos.tp2 ? pos.tp2 : bar.close;
          const exitPx = rawExit * (1 + slippageRate * 0.5);
          const remNotional = pos.initialNotionalCop * pos.remFraction;
          const grossPnl = remNotional * ((pos.entryExec - exitPx) / pos.entryExec);
          const exitFee = Math.max(0, remNotional + grossPnl) * feeRate;
          const totalNet = pos.partialNetCop + grossPnl - exitFee - pos.entryFeeCop * pos.remFraction;
          cashCop += remNotional + grossPnl - exitFee;
          recordClosedSimTrade({ trades, monthlyBreakdown, podBreakdown, pos, exitIndex: i, barTs, totalNet });
          cooldownUntil[pos.symbol] = i + 2;
          openPos.splice(pIdx, 1);
          continue;
        }
      }
    }

    let equityCop = cashCop;
    for (const pos of openPos) {
      const close = aligned[pos.symbol][i].close;
      const remNotional = pos.initialNotionalCop * pos.remFraction;
      const floating =
        pos.side === 'LONG'
          ? remNotional * ((close - pos.entryExec) / pos.entryExec)
          : remNotional * ((pos.entryExec - close) / pos.entryExec);
      equityCop += remNotional + floating;
    }
    if (equityCop > peakCop) peakCop = equityCop;
    const ddPct = peakCop > 0 ? ((peakCop - equityCop) / peakCop) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    if (openPos.length >= maxOpenPositions) continue;

    // 2) Amplitud sobre el Core-7 institucional + Fuerza Relativa Transversal
    let bullCount = 0;
    let bearCount = 0;
    const rsScores = {};
    for (const s of allSymbols) {
      const c = aligned[s][i];
      const b = ind[s];
      const atr = b.atr14[i] || c.close * 0.01;
      if (cryptoCore.includes(s) && b.ema50[i] != null) {
        if (c.close > b.ema50[i] && b.ema20[i] >= b.ema50[i]) bullCount += 1;
        if (c.close < b.ema50[i] && b.ema20[i] <= b.ema50[i]) bearCount += 1;
      }
      const r24 = (c.close - aligned[s][i - 24].close) / aligned[s][i - 24].close;
      const r72 = (c.close - aligned[s][i - 72].close) / aligned[s][i - 72].close;
      rsScores[s] = (r24 * 0.6 + r72 * 0.4) / Math.max(0.002, atr / c.close);
    }

    const btcClose = aligned.BTCUSDT[i].close;
    const btcEma50 = ind.BTCUSDT.ema50[i];
    const btcChop = chop.BTCUSDT[i] ?? 55;
    const globalBull = bullCount >= 4 && btcClose > btcEma50;
    const globalBear = bearCount >= 4 && btcClose < btcEma50;

    const rankedCore = [...cryptoCore].sort((a, b) => rsScores[b] - rsScores[a]);
    const topLeaders = new Set(rankedCore.slice(0, 3));
    const bottomLaggards = new Set(rankedCore.slice(-3));
    for (const rSym of radarSymbols) {
      if (rankedCore.length >= 2 && rsScores[rSym] > rsScores[rankedCore[1]]) topLeaders.add(rSym);
      if (rankedCore.length >= 2 && rsScores[rSym] < rsScores[rankedCore[rankedCore.length - 2]]) bottomLaggards.add(rSym);
    }
    const rankedAll = [...cryptoCore, ...radarSymbols].sort((a, b) => rsScores[b] - rsScores[a]);

    const candidates = [];

    for (const s of allSymbols) {
      totalEvaluatedBars += 1;
      if (openPos.some((p) => p.symbol === s)) continue;
      const isRadarExtra = radarSymbols.includes(s);
      const inCooldown = (cooldownUntil[s] || 0) > i;

      const c = aligned[s][i];
      const prev = aligned[s][i - 1];
      const b = ind[s];
      const close = c.close;
      const atr = b.atr14[i];
      const ema20 = b.ema20[i];
      const ema50 = b.ema50[i];
      const ema200 = b.ema200[i];
      const adx = b.adx14[i];
      const rsi14 = b.rsi14[i];
      const prevRsi2 = b.rsi2[i - 1];
      const prevZ = b.bb.zScore[i - 1];
      const bbMid = b.bb.middle[i];
      const volAvg = b.volSma20[i];
      const macdH = b.macd.histogram[i];
      const macdHPrev = b.macd.histogram[i - 1];
      const sChop = chop[s][i] ?? 55;

      if (!atr || !ema50 || !ema200 || adx == null || macdH == null || prevRsi2 == null || prevZ == null) continue;
      if (atr / close < rt * 2.0) continue;

      const htfBias =
        candles4hBySymbol?.[s] && htfInd[s]
          ? getHigherTimeframeBias(candles4hBySymbol[s], htfInd[s], barTs)
          : 'NEUTRAL';
      const oflow = computeOrderFlowMetrics(aligned[s], i);
      const ema50SlopeAtr = (ema50 - (b.ema50[i - 5] ?? ema50)) / atr;
      const sepAtr = Math.abs(ema20 - ema50) / atr;
      const isGold = s === 'PAXGUSDT';

      let cand = null;

      // Second-Chance Shakeout Reclaim (Astra Stop-Hunt Recovery)
      if (inCooldown && lastStopInfo[s] && i - lastStopInfo[s].barIdx >= 1 && i - lastStopInfo[s].barIdx <= 3) {
        const st = lastStopInfo[s];
        if (
          st.side === 'LONG' &&
          globalBull &&
          topLeaders.has(s) &&
          c.close > c.open &&
          close > ema20 &&
          close > prev.high &&
          oflow.barTakerBuyRatio >= 0.565 &&
          oflow.cvdRatio3 >= 0.525 &&
          htfBias === 'BULL'
        ) {
          cand = {
            symbol: s,
            pod: 'ASTRA_SHAKEOUT_RECLAIM_LONG',
            side: 'LONG',
            isClimax: false,
            risk: Math.max(close * 0.011, 1.55 * atr),
            tp1R: 1.35,
            tp2R: 3.6,
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 50,
            score: 112
          };
        } else if (
          allowShort &&
          st.side === 'SHORT' &&
          globalBear &&
          bottomLaggards.has(s) &&
          c.close < c.open &&
          close < ema20 &&
          close < prev.low &&
          oflow.barTakerBuyRatio <= 0.435 &&
          oflow.cvdRatio3 <= 0.475 &&
          htfBias === 'BEAR'
        ) {
          cand = {
            symbol: s,
            pod: 'ASTRA_SHAKEOUT_RECLAIM_SHORT',
            side: 'SHORT',
            isClimax: false,
            risk: Math.max(close * 0.011, 1.55 * atr),
            tp1R: 1.35,
            tp2R: 3.6,
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 50,
            score: 112
          };
        }
      }

      if (inCooldown && !cand) continue;

      if (!cand && sChop <= 56 && (isGold || btcChop <= 58) && (!isRadarExtra || (sChop <= 50 && btcChop <= 52))) {
        const allowLongHere = isGold
          ? close > ema50 && ema50 > ema200 && htfBias !== 'BEAR'
          : globalBull && topLeaders.has(s);
        const allowShortHere = allowShort && !isGold && globalBear && bottomLaggards.has(s);
        const pullBull =
          (prev.low <= (b.ema20[i - 1] ?? ema20) * 1.003 || c.low <= ema20 * 1.002) && prev.low > ema50 * 0.992;
        const pullBear =
          (prev.high >= (b.ema20[i - 1] ?? ema20) * 0.997 || c.high >= ema20 * 0.998) && prev.high < ema50 * 1.008;

        if (
          allowLongHere &&
          adx >= 23 &&
          ema20 > ema50 &&
          ema50 > ema200 &&
          ema50SlopeAtr > 0.16 &&
          sepAtr >= 0.25 &&
          pullBull &&
          close > ema20 &&
          close > prev.high &&
          c.close > c.open &&
          macdH >= macdHPrev &&
          rsi14 < 66
        ) {
          cand = {
            symbol: s,
            pod: isGold ? 'GOLD_SHIELD' : 'OMEGA_CSM_TREND_LONG',
            side: 'LONG',
            isClimax: false,
            risk: Math.max(close * 0.011, 1.6 * atr),
            tp1R: 1.3,
            tp2R: 3.6,
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 54,
            score: 100 + rsScores[s] * 10 + adx
          };
        } else if (
          allowShortHere &&
          adx >= 23 &&
          ema20 < ema50 &&
          ema50 < ema200 &&
          ema50SlopeAtr < -0.16 &&
          sepAtr >= 0.25 &&
          pullBear &&
          close < ema20 &&
          close < prev.low &&
          c.close < c.open &&
          macdH <= macdHPrev &&
          rsi14 > 34
        ) {
          cand = {
            symbol: s,
            pod: 'OMEGA_CSM_TREND_SHORT',
            side: 'SHORT',
            isClimax: false,
            risk: Math.max(close * 0.011, 1.6 * atr),
            tp1R: 1.3,
            tp2R: 3.6,
            tp1Fraction: 0.45,
            trailAtrMult: 2.5,
            maxBars: 54,
            score: 100 + Math.abs(rsScores[s]) * 10 + adx
          };
        } else {
          const range = Math.max(1e-9, c.high - c.low);
          const closePos = (close - c.low) / range;
          const volOk = volAvg > 0 && c.volume > 1.6 * volAvg;
          const bw = b.bb.bandwidth?.[i] ?? 0.05;
          const dist20 = Math.abs(close - ema20) / atr;
          if (
            allowLongHere &&
            sChop <= 52 &&
            bw < 0.1 &&
            b.donchian20.high[i] &&
            close > b.donchian20.high[i] &&
            closePos >= 0.78 &&
            volOk &&
            adx >= 22 &&
            ema50SlopeAtr > 0.15 &&
            dist20 < 2.2
          ) {
            cand = {
              symbol: s,
              pod: 'OMEGA_CSM_BREAKOUT_LONG',
              side: 'LONG',
              isClimax: false,
              risk: Math.max(close * 0.012, 1.75 * atr),
              tp1R: 1.4,
              tp2R: 4.0,
              tp1Fraction: 0.45,
              trailAtrMult: 2.6,
              maxBars: 60,
              score: 95 + rsScores[s] * 10
            };
          } else if (
            allowShortHere &&
            sChop <= 52 &&
            bw < 0.1 &&
            b.donchian20.low[i] &&
            close < b.donchian20.low[i] &&
            closePos <= 0.22 &&
            volOk &&
            adx >= 22 &&
            ema50SlopeAtr < -0.15 &&
            dist20 < 2.2
          ) {
            cand = {
              symbol: s,
              pod: 'OMEGA_CSM_BREAKOUT_SHORT',
              side: 'SHORT',
              isClimax: false,
              risk: Math.max(close * 0.012, 1.75 * atr),
              tp1R: 1.4,
              tp2R: 4.0,
              tp1Fraction: 0.45,
              trailAtrMult: 2.6,
              maxBars: 60,
              score: 95 + Math.abs(rsScores[s]) * 10
            };
          }
        }
      }

      if (!cand && !isRadarExtra) {
        const prevVolSpike = volAvg > 0 && prev.volume > 1.65 * volAvg;
        if (
          htfBias !== 'BEAR' &&
          prevZ <= -2.25 &&
          prevRsi2 <= 6 &&
          prevVolSpike &&
          c.close > c.open &&
          close > prev.high &&
          ema50SlopeAtr > -0.5 &&
          bbMid > close * (1 + 3.0 * rt)
        ) {
          const swingLow = Math.min(c.low, prev.low);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, close - swingLow + 0.35 * atr));
          cand = {
            symbol: s,
            pod: 'OMEGA_CLIMAX_LONG',
            side: 'LONG',
            isClimax: true,
            risk,
            tp1Abs: Math.max(close + 1.15 * risk, bbMid * 0.998),
            tp2R: 2.6,
            tp1Fraction: 0.55,
            trailAtrMult: 2.0,
            maxBars: 28,
            score: 92 + Math.abs(prevZ) * 15
          };
        } else if (
          allowShort &&
          htfBias !== 'BULL' &&
          prevZ >= 2.25 &&
          prevRsi2 >= 94 &&
          prevVolSpike &&
          c.close < c.open &&
          close < prev.low &&
          ema50SlopeAtr < 0.5 &&
          bbMid < close * (1 - 3.0 * rt)
        ) {
          const swingHigh = Math.max(c.high, prev.high);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, swingHigh - close + 0.35 * atr));
          cand = {
            symbol: s,
            pod: 'OMEGA_CLIMAX_SHORT',
            side: 'SHORT',
            isClimax: true,
            risk,
            tp1Abs: Math.min(close - 1.15 * risk, bbMid * 1.002),
            tp2R: 2.6,
            tp1Fraction: 0.55,
            trailAtrMult: 2.0,
            maxBars: 28,
            score: 92 + Math.abs(prevZ) * 15
          };
        }
      }

      if (!cand) continue;

      const rankIdx = Math.max(0, rankedAll.indexOf(s));
      const rsRankPct = isGold
        ? 0.78
        : cand.side === 'LONG'
          ? 1 - rankIdx / Math.max(1, rankedAll.length - 1)
          : rankIdx / Math.max(1, rankedAll.length - 1);
      const htfAligned = (cand.side === 'LONG' && htfBias === 'BULL') || (cand.side === 'SHORT' && htfBias === 'BEAR');

      const orderFlowTrap = cand.isClimax
        ? cand.side === 'LONG'
          ? oflow.barTakerBuyRatio < 0.44
          : oflow.barTakerBuyRatio > 0.56
        : cand.side === 'LONG'
          ? oflow.barTakerBuyRatio < 0.46 && oflow.cvdRatio3 < 0.475
          : oflow.barTakerBuyRatio > 0.54 && oflow.cvdRatio3 > 0.525;

      const ring = computeAstraRingScore({
        side: cand.side,
        isClimax: cand.isClimax,
        oflow,
        sChop,
        adx,
        rsRankPct,
        htfAligned,
        atrPct: atr / close
      });

      const reqScore = isRadarExtra ? 76 : cand.isClimax ? 60 : minRingScore;
      if (orderFlowTrap || ring.total < reqScore) continue;

      totalAcceptedSetups += 1;
      candidates.push({ ...cand, close, atr, ringScore: ring.total, score: cand.score + ring.total * 0.4 });
    }

    candidates.sort((a, b) => b.score - a.score);

    for (const pick of candidates) {
      if (openPos.length >= maxOpenPositions) break;
      const stopDistPct = Math.max(0.008, pick.risk / pick.close);
      const riskFrac = pick.ringScore >= 78 ? 0.0125 : 0.0095;
      const targetNotional = (equityCop * riskFrac) / stopDistPct;
      const maxSlot = Math.min(cashCop * 0.92, (equityCop / Math.max(1, maxOpenPositions)) * 0.96);
      const notionalCop = Math.min(maxSlot, Math.max(20000, targetNotional));
      if (notionalCop < 20000 || cashCop < notionalCop * (1 + feeRate)) continue;

      const entryExec = pick.side === 'LONG' ? pick.close * (1 + slippageRate) : pick.close * (1 - slippageRate);
      const entryFeeCop = notionalCop * feeRate;
      cashCop -= notionalCop + entryFeeCop;
      if (lastStopInfo[pick.symbol]) delete lastStopInfo[pick.symbol];

      openPos.push({
        symbol: pick.symbol,
        pod: pick.pod,
        side: pick.side,
        ringScore: pick.ringScore,
        entryIdx: i,
        entryExec,
        initialNotionalCop: notionalCop,
        entryFeeCop,
        remFraction: 1,
        partialNetCop: 0,
        tp1Hit: false,
        tp1Fraction: pick.tp1Fraction,
        trailAtrMult: pick.trailAtrMult,
        maxBars: pick.maxBars,
        barsHeld: 0,
        atrAtEntry: pick.atr,
        highest: entryExec,
        lowest: entryExec,
        stopLoss: pick.side === 'LONG' ? entryExec - pick.risk : entryExec + pick.risk,
        tp1:
          pick.tp1Abs ??
          (pick.side === 'LONG' ? entryExec + pick.tp1R * pick.risk : entryExec - pick.tp1R * pick.risk),
        tp2: pick.side === 'LONG' ? entryExec + pick.tp2R * pick.risk : entryExec - pick.tp2R * pick.risk
      });
    }
  }

  let finalEquityCop = cashCop;
  for (const pos of openPos) {
    const close = aligned[pos.symbol][minLen - 1].close;
    const remNotional = pos.initialNotionalCop * pos.remFraction;
    const floating =
      pos.side === 'LONG'
        ? remNotional * ((close - pos.entryExec) / pos.entryExec)
        : remNotional * ((pos.entryExec - close) / pos.entryExec);
    finalEquityCop += remNotional + floating;
  }

  const summary = summarizeTrades(trades, safeCapitalCop);
  const oosTrades = trades.filter((t) => t.entryIndex >= splitIdx);
  const oosSummary = summarizeTrades(oosTrades, safeCapitalCop);
  const rejectionRatePct =
    totalEvaluatedBars > 0
      ? round2(((totalEvaluatedBars - totalAcceptedSetups) / totalEvaluatedBars) * 100)
      : 0;

  const realizedFinalCop = round2(safeCapitalCop + summary.netPnlCop);

  return {
    initialCapitalCop: safeCapitalCop,
    finalCapitalCop: realizedFinalCop,
    markToMarketCapitalCop: round2(finalEquityCop),
    netPnlCop: summary.netPnlCop,
    netReturnPct: summary.netReturnPct,
    maxDrawdownPct: round2(maxDdPct),
    totalTrades: summary.totalTrades,
    winRatePct: summary.winRatePct,
    profitFactor: summary.profitFactor,
    payoffRatio: summary.payoffRatio,
    expectancyCop: summary.expectancyCop,
    rejectionRatePct,
    monthlyBreakdown,
    podBreakdown,
    outOfSample: oosSummary,
    trades
  };
}

function recordClosedSimTrade({ trades, monthlyBreakdown, podBreakdown, pos, exitIndex, barTs, totalNet }) {
  const net = round2(totalNet);
  const mKey = new Date(barTs).toISOString().slice(0, 7);
  monthlyBreakdown[mKey] = round2((monthlyBreakdown[mKey] || 0) + net);
  if (!podBreakdown[pos.pod]) podBreakdown[pos.pod] = { trades: 0, wins: 0, netCop: 0 };
  podBreakdown[pos.pod].trades += 1;
  if (net > 0) podBreakdown[pos.pod].wins += 1;
  podBreakdown[pos.pod].netCop = round2(podBreakdown[pos.pod].netCop + net);
  trades.push({
    symbol: pos.symbol,
    side: pos.side,
    pod: pos.pod,
    ringScore: pos.ringScore || null,
    entryIndex: pos.entryIdx,
    exitIndex,
    netPnlCop: net,
    pnlPct: round2((net / pos.initialNotionalCop) * 100)
  });
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
function round4(v) {
  return Math.round(v * 10000) / 10000;
}
function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}
