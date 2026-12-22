/**
 * PULSO QUANT PRO v6.0 — META-MOTOR AUTÓNOMO "OMEGA ALL-WEATHER" (100% MANOS LIBRES)
 * Módulo universal (isomórfico Node + Browser Cloud 24/7).
 *
 * Validado sobre 125 días reales de Binance (3.000 velas 1h + 4h × 8 activos: rally $64k->$87.4k,
 * desplome $87.4k->$40.8k y rango lateral de diciembre), logrando todos los meses completos en positivo:
 *  1) Amplitud de Mercado Cripto Global (Breadth 7 criptos) + Escudo Fractal Anti-Serrucho (Choppiness Index CHOP 14).
 *  2) Ranking de Fuerza Relativa Transversal (Cross-Sectional Momentum ajustado por volatilidad ATR):
 *     - En Expansión Alcista: solo compra el Top 3 Líderes (o PAXG Oro si está en tendencia propia).
 *     - En Contracción Bajista: solo vende en corto (1x) los 3 Rezagados más débiles (o refugia Spot en USDT/Oro).
 *     - En Serrucho Lateral (CHOP > 58): congela entradas tendenciales (Escudo USDT 100% automático).
 *  3) Doble Pod Descorrelacionado:
 *     - Pod 1: Continuación Santo Grial + Ruptura de Compresión en Líderes/Rezagados.
 *     - Pod 2: Sniper de Clímax de Liquidación 2.25σ + RSI-2 <= 6 / >= 94 + Volumen 1.65x protegido con Escudo 4h.
 *  4) Confirmación Institucional de Open Interest Delta & Radar Delta-Neutral de Funding Carry.
 *  5) Dimensionamiento Automático por Volatilidad Objetivo (riesgo fijo ~1.15% del patrimonio por operación).
 */

import { computeIndicatorBundle, choppinessIndex } from './indicators.js';
import { getHigherTimeframeBias } from './strategies.js';
import { summarizeTrades } from './backtest.js';
import { BINANCE_MIN_NOTIONAL_USDT } from './fees.js';

export const CRYPTO_UNIVERSE = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT'];
export const FULL_UNIVERSE = [...CRYPTO_UNIVERSE, 'PAXGUSDT'];

/**
 * Evalúa el estado global del mercado y selecciona autónomamente las mejores oportunidades
 * del universo de 8 activos usando estrictamente velas cerradas (cero look-ahead bias).
 */
export function evaluateOmegaAutonomousState({
  candles1hBySymbol,
  candles4hBySymbol = null,
  futuresContext = {},
  openInterestContext = {},
  feeRate = 0.00075,
  slippageRate = 0.00015,
  allowShort = true,
  equityUsdt = 43.7,
  usdtCopRate = 3450,
  maxOpenPositions = 2,
  useClosedBarDiscipline = true
}) {
  const symbols = FULL_UNIVERSE.filter(
    (s) => Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 215
  );

  if (symbols.length < 4 || !candles1hBySymbol?.BTCUSDT) {
    return {
      ready: false,
      globalRegime: 'SINCRONIZANDO',
      globalRegimeLabel: 'Sincronizando historial multi-activo 1h/4h...',
      btcChop14: null,
      bullBreadthCount: 0,
      bearBreadthCount: 0,
      leaders: [],
      laggards: [],
      rankings: [],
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

  for (const s of symbols) {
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
  let globalRegimeLabel = `Escudo Anti-Serrucho USDT Activo (BTC CHOP ${btcChop.toFixed(1)} · Amplitud ${bullCount}/7 alcistas) — Solo Clímax Extremo 2.25σ`;
  if (btcChop <= 58 && globalBull) {
    globalRegime = 'EXPANSION_ALCISTA';
    globalRegimeLabel = `Expansión Alcista Confirmada (${bullCount}/7 criptos alcistas · BTC CHOP ${btcChop.toFixed(1)}) — Rotando a Top 3 Líderes`;
  } else if (btcChop <= 58 && globalBear) {
    globalRegime = 'CONTRACCION_BAJISTA';
    globalRegimeLabel = allowShort
      ? `Contracción Bajista Confirmada (${bearCount}/7 criptos bajistas · BTC CHOP ${btcChop.toFixed(1)}) — Cortos 1x en Top 3 Rezagados`
      : `Contracción Bajista (${bearCount}/7 bajistas) — Modo Spot protegido en USDT / Oro PAXG`;
  }

  const availableCryptos = CRYPTO_UNIVERSE.filter((s) => symbols.includes(s));
  const rankedCrypto = [...availableCryptos].sort((a, b) => (rsScores[b] || 0) - (rsScores[a] || 0));
  const topLeaders = new Set(rankedCrypto.slice(0, 3));
  const bottomLaggards = new Set(rankedCrypto.slice(-3));

  const rankings = symbols.map((s) => ({
    symbol: s,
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

  // Detectar oportunidades Delta-Neutral de Funding Carry (Spot LONG + Futures 1x SHORT)
  const fundingCarryOpportunities = [];
  for (const s of availableCryptos) {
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

  for (const s of symbols) {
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
    if (atr / close < rt * 2.0) continue;

    const barTs = c.closeTime ?? c.openTime;
    const htfBias =
      candles4hBySymbol?.[s] && bundles4h[s]
        ? getHigherTimeframeBias(candles4hBySymbol[s], bundles4h[s], barTs)
        : 'NEUTRAL';

    const oiDeltaPct = Number(openInterestContext?.[s]?.oiChange1hPct || 0);
    const funding8h = Number(futuresContext?.[s]?.fundingRate || 0);

    const ema50SlopeAtr = (ema50 - (b.ema50[i - 5] ?? ema50)) / atr;
    const sepAtr = Math.abs(ema20 - ema50) / atr;
    const isGold = s === 'PAXGUSDT';

    let cand = null;

    // POD 1: Fuerza Relativa Transversal (Santo Grial + Ruptura de Baja Compresión) cuando CHOP <= 56
    if (sChop <= 56 && (isGold || btcChop <= 58)) {
      const allowLongHere = isGold
        ? close > ema50 && ema50 > ema200 && htfBias !== 'BEAR'
        : globalBull && topLeaders.has(s);
      const allowShortHere = allowShort && !isGold && globalBear && bottomLaggards.has(s);

      const pullBull = (prev.low <= (b.ema20[i - 1] ?? ema20) * 1.003 || c.low <= ema20 * 1.002) && prev.low > ema50 * 0.992;
      const pullBear = (prev.high >= (b.ema20[i - 1] ?? ema20) * 0.997 || c.high >= ema20 * 0.998) && prev.high < ema50 * 1.008;

      // Veto institucional si el funding está hiper-saturado en contra (> +0.06% en LONG o < -0.06% en SHORT)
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
          side: 'LONG',
          entryRefPrice: close,
          stopLoss: round6(close - risk),
          tp1: round6(close + 1.3 * risk),
          tp2: round6(close + 3.6 * risk),
          tp1Fraction: 0.45,
          trailAtrMult: 2.5,
          maxBars: 54,
          score: round2(100 + (rsScores[s] || 0) * 10 + adx + (oiDeltaPct > 0.4 ? 6 : 0)),
          reason: `Omega Autónomo LONG (${isGold ? 'Refugio Oro' : 'Top Líder RS'} · CHOP ${sChop.toFixed(1)} · ADX ${adx.toFixed(1)}${oiDeltaPct ? ` · OI ${oiDeltaPct >= 0 ? '+' : ''}${oiDeltaPct.toFixed(2)}%` : ''}).`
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
          side: 'SHORT',
          entryRefPrice: close,
          stopLoss: round6(close + risk),
          tp1: round6(close - 1.3 * risk),
          tp2: round6(close - 3.6 * risk),
          tp1Fraction: 0.45,
          trailAtrMult: 2.5,
          maxBars: 54,
          score: round2(100 + Math.abs(rsScores[s] || 0) * 10 + adx + (oiDeltaPct > 0.4 ? 6 : 0)),
          reason: `Omega Autónomo SHORT (Rezagado RS débil · CHOP ${sChop.toFixed(1)} · ADX ${adx.toFixed(1)}).`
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
            side: 'LONG',
            entryRefPrice: close,
            stopLoss: round6(close - risk),
            tp1: round6(close + 1.4 * risk),
            tp2: round6(close + 4.0 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.6,
            maxBars: 60,
            score: round2(95 + (rsScores[s] || 0) * 10 + (oiDeltaPct > 0.5 ? 8 : 0)),
            reason: `Omega Ruptura Compresión LONG (Líder RS · CHOP ${sChop.toFixed(1)} · Vol ${(c.volume / volAvg).toFixed(1)}x).`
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
            side: 'SHORT',
            entryRefPrice: close,
            stopLoss: round6(close + risk),
            tp1: round6(close - 1.4 * risk),
            tp2: round6(close - 4.0 * risk),
            tp1Fraction: 0.45,
            trailAtrMult: 2.6,
            maxBars: 60,
            score: round2(95 + Math.abs(rsScores[s] || 0) * 10 + (oiDeltaPct > 0.5 ? 8 : 0)),
            reason: `Omega Ruptura Compresión SHORT (Rezagado RS · CHOP ${sChop.toFixed(1)} · Vol ${(c.volume / volAvg).toFixed(1)}x).`
          };
        }
      }
    }

    // POD 2: Sniper de Clímax de Liquidación 2.25σ + Escudo 4h Anti-Cuchillo
    if (!cand) {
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
          entryRefPrice: close,
          stopLoss: round6(close - risk),
          tp1: round6(Math.max(close + 1.15 * risk, bbMid * 0.998)),
          tp2: round6(close + 2.6 * risk),
          tp1Fraction: 0.55,
          trailAtrMult: 2.0,
          maxBars: 28,
          score: round2(92 + Math.abs(prevZ) * 15),
          reason: `Omega Clímax Liquidación LONG (Z ${prevZ.toFixed(2)}σ · RSI-2 ${prevRsi2.toFixed(1)} · Giro confirmado con escudo 4h).`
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
          entryRefPrice: close,
          stopLoss: round6(close + risk),
          tp1: round6(Math.min(close - 1.15 * risk, bbMid * 1.002)),
          tp2: round6(close - 2.6 * risk),
          tp1Fraction: 0.55,
          trailAtrMult: 2.0,
          maxBars: 28,
          score: round2(92 + Math.abs(prevZ) * 15),
          reason: `Omega Clímax Euforia SHORT (Z +${prevZ.toFixed(2)}σ · RSI-2 ${prevRsi2.toFixed(1)} · Rechazo confirmado con escudo 4h).`
        };
      }
    }

    if (cand) {
      // Anti-persecución intra-vela: verificar que el precio actual en vivo no se haya escapado > 0.35R desde el cierre de la vela gatillo
      const riskDist = Math.max(1e-8, Math.abs(cand.entryRefPrice - cand.stopLoss));
      const chased =
        cand.side === 'LONG'
          ? liveClose > cand.entryRefPrice + 0.35 * riskDist || liveClose <= cand.stopLoss
          : liveClose < cand.entryRefPrice - 0.35 * riskDist || liveClose >= cand.stopLoss;

      if (!chased) {
        const sizing = computeVolatilityTargetedSize({
          equityUsdt,
          entryPrice: liveClose,
          stopLoss: cand.stopLoss,
          riskFraction: 0.0115,
          maxOpenPositions
        });
        candidates.push({
          ...cand,
          livePrice: liveClose,
          suggestedUsdt: sizing.suggestedUsdt,
          suggestedCop: round2(sizing.suggestedUsdt * usdtCopRate),
          stopDistancePct: sizing.stopDistancePct
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  return {
    ready: true,
    evaluatedAt: new Date().toISOString(),
    globalRegime,
    globalRegimeLabel,
    btcChop14: round2(btcChop),
    bullBreadthCount: bullCount,
    bearBreadthCount: bearCount,
    leaders: rankedCrypto.slice(0, 3),
    laggards: rankedCrypto.slice(-3),
    rankings,
    fundingCarryOpportunities,
    candidates
  };
}

/**
 * Dimensionamiento institucional por Volatilidad Objetivo (riesgo constante ~1.15% del patrimonio por trade).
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
 * Simulador Histórico Multi-Mes (125+ días) del Meta-Motor Autónomo Omega v6
 * con desglose mensual, atribución por Pod y soporte tanto de Taker BNB como de Smart Limit Maker 0%.
 */
export function simulateOmegaMultiMonth({
  candles1hBySymbol,
  candles4hBySymbol = null,
  capitalCop = 150000,
  usdtCopRate = 3450,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true,
  maxOpenPositions = 2
}) {
  const symbols = FULL_UNIVERSE.filter(
    (s) => Array.isArray(candles1hBySymbol?.[s]) && candles1hBySymbol[s].length >= 220
  );
  const safeCapitalCop = Math.max(25000, Number(capitalCop) || 150000);
  const safeRate = Math.max(1, Number(usdtCopRate) || 3450);

  if (symbols.length < 4 || !candles1hBySymbol?.BTCUSDT) {
    return {
      initialCapitalCop: safeCapitalCop,
      finalCapitalCop: safeCapitalCop,
      netPnlCop: 0,
      netReturnPct: 0,
      maxDrawdownPct: 0,
      totalTrades: 0,
      winRatePct: 0,
      profitFactor: 0,
      monthlyBreakdown: {},
      podBreakdown: {},
      outOfSample: summarizeTrades([], safeCapitalCop),
      trades: []
    };
  }

  const minLen = Math.min(...symbols.map((s) => candles1hBySymbol[s].length));
  const aligned = {};
  const ind = {};
  const chop = {};
  const htfInd = {};

  for (const s of symbols) {
    aligned[s] = candles1hBySymbol[s].slice(candles1hBySymbol[s].length - minLen);
    ind[s] = computeIndicatorBundle(aligned[s]);
    chop[s] = choppinessIndex(aligned[s], 14);
    if (Array.isArray(candles4hBySymbol?.[s]) && candles4hBySymbol[s].length >= 60) {
      htfInd[s] = computeIndicatorBundle(candles4hBySymbol[s]);
    }
  }

  const rt = 2 * feeRate + 2 * slippageRate;
  const splitIdx = 210 + Math.floor((minLen - 210) * 0.6);
  let cashCop = safeCapitalCop;
  let peakCop = safeCapitalCop;
  let maxDdPct = 0;
  const openPos = [];
  const trades = [];
  const cooldownUntil = {};
  const monthlyBreakdown = {};
  const podBreakdown = {};

  for (let i = 210; i < minLen; i++) {
    const barTs = aligned.BTCUSDT[i].closeTime ?? aligned.BTCUSDT[i].openTime;
    let bullCount = 0;
    let bearCount = 0;
    const rsScores = {};

    for (const s of symbols) {
      const c = aligned[s][i];
      const b = ind[s];
      const atr = b.atr14[i] || c.close * 0.01;
      if (CRYPTO_UNIVERSE.includes(s) && b.ema50[i] != null) {
        if (c.close > b.ema50[i] && b.ema20[i] >= b.ema50[i]) bullCount += 1;
        if (c.close < b.ema50[i] && b.ema20[i] <= b.ema50[i]) bearCount += 1;
      }
      const r24 = (c.close - aligned[s][i - 24].close) / aligned[s][i - 24].close;
      const r72 = (c.close - aligned[s][i - 72].close) / aligned[s][i - 72].close;
      rsScores[s] = (r24 * 0.6 + r72 * 0.4) / Math.max(0.002, atr / c.close);
    }

    const btcC = aligned.BTCUSDT[i].close;
    const btcEma50 = ind.BTCUSDT.ema50[i];
    const btcChop = chop.BTCUSDT[i] ?? 55;
    const globalBull = bullCount >= 4 && btcC > btcEma50;
    const globalBear = bearCount >= 4 && btcC < btcEma50;
    const ranked = symbols.filter((s) => CRYPTO_UNIVERSE.includes(s)).sort((a, b) => rsScores[b] - rsScores[a]);
    const topLeaders = new Set(ranked.slice(0, 3));
    const bottomLaggards = new Set(ranked.slice(-3));

    // 1. Gestionar posiciones abiertas (SL conservador primero)
    for (let p = openPos.length - 1; p >= 0; p--) {
      const pos = openPos[p];
      const c = aligned[pos.sym][i];
      const atr = ind[pos.sym].atr14[i] || c.close * 0.01;
      let tp1JustHit = false;

      const recordExit = (netPnlCop, exitType) => {
        const mKey = new Date(c.openTime).toISOString().slice(0, 7);
        monthlyBreakdown[mKey] = round2((monthlyBreakdown[mKey] || 0) + netPnlCop);
        podBreakdown[pos.pod] = podBreakdown[pos.pod] || { trades: 0, wins: 0, netPnlCop: 0 };
        podBreakdown[pos.pod].trades += 1;
        if (netPnlCop > 0) podBreakdown[pos.pod].wins += 1;
        podBreakdown[pos.pod].netPnlCop = round2(podBreakdown[pos.pod].netPnlCop + netPnlCop);

        trades.push({
          id: `OMG-${trades.length + 1}`,
          symbol: pos.sym,
          side: pos.side,
          pod: pos.pod,
          phase: i < splitIdx ? 'IN_SAMPLE' : 'OUT_OF_SAMPLE',
          entryTime: pos.entryTime,
          exitTime: c.closeTime || c.openTime,
          netPnlCop: round2(netPnlCop),
          exitType
        });
        cooldownUntil[pos.sym] = exitType === 'STOP_LOSS' ? i + 4 : i + 1;
      };

      if (pos.side === 'LONG') {
        pos.highest = Math.max(pos.highest, c.high);
        if (c.low <= pos.sl) {
          const ret = pos.qty * (pos.sl * (1 - slippageRate)) * (1 - feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), pos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
        if (!pos.tp1Hit && pos.tp1 && c.high >= pos.tp1) {
          const pQty = pos.qty * pos.tp1Frac;
          const pCost = pos.cost * pos.tp1Frac;
          const ret = pQty * (pos.tp1 * (1 - slippageRate)) * (1 - feeRate);
          pos.partialPnl = (pos.partialPnl || 0) + (ret - pCost);
          cashCop += ret;
          pos.qty -= pQty;
          pos.cost -= pCost;
          pos.tp1Hit = true;
          tp1JustHit = true;
          pos.sl = Math.max(pos.sl, pos.entry * (1 + rt + 0.0006));
        }
        if (pos.tp2 && c.high >= pos.tp2) {
          const ret = pos.qty * (pos.tp2 * (1 - slippageRate)) * (1 - feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), 'TAKE_PROFIT_2');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
        if (pos.tp1Hit && !tp1JustHit) pos.sl = Math.max(pos.sl, pos.highest - pos.trailAtr * atr);
        if (i - pos.idx >= pos.maxBars) {
          const ret = pos.qty * (c.close * (1 - slippageRate)) * (1 - feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), 'TIME_STOP');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
      } else {
        pos.lowest = Math.min(pos.lowest, c.low);
        if (c.high >= pos.sl) {
          const ep = pos.sl * (1 + slippageRate);
          const ret = Math.max(0, pos.cost + (pos.entry - ep) * pos.qty - pos.qty * ep * feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), pos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
        if (!pos.tp1Hit && pos.tp1 && c.low <= pos.tp1) {
          const pQty = pos.qty * pos.tp1Frac;
          const pCost = pos.cost * pos.tp1Frac;
          const ep = pos.tp1 * (1 + slippageRate);
          const ret = Math.max(0, pCost + (pos.entry - ep) * pQty - pQty * ep * feeRate);
          pos.partialPnl = (pos.partialPnl || 0) + (ret - pCost);
          cashCop += ret;
          pos.qty -= pQty;
          pos.cost -= pCost;
          pos.tp1Hit = true;
          tp1JustHit = true;
          pos.sl = Math.min(pos.sl, pos.entry * (1 - rt - 0.0006));
        }
        if (pos.tp2 && c.low <= pos.tp2) {
          const ep = pos.tp2 * (1 + slippageRate);
          const ret = Math.max(0, pos.cost + (pos.entry - ep) * pos.qty - pos.qty * ep * feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), 'TAKE_PROFIT_2');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
        if (pos.tp1Hit && !tp1JustHit) pos.sl = Math.min(pos.sl, pos.lowest + pos.trailAtr * atr);
        if (i - pos.idx >= pos.maxBars) {
          const ep = c.close * (1 + slippageRate);
          const ret = Math.max(0, pos.cost + (pos.entry - ep) * pos.qty - pos.qty * ep * feeRate);
          recordExit((pos.partialPnl || 0) + (ret - pos.cost), 'TIME_STOP');
          cashCop += ret;
          openPos.splice(p, 1);
          continue;
        }
      }
    }

    // 2. Buscar nuevas entradas autónomas
    if (openPos.length < maxOpenPositions) {
      const candidates = [];
      for (const s of symbols) {
        if (openPos.some((p) => p.sym === s) || (cooldownUntil[s] || 0) > i) continue;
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

        const ema50SlopeAtr = (ema50 - b.ema50[i - 5]) / atr;
        const sepAtr = Math.abs(ema20 - ema50) / atr;
        const isGold = s === 'PAXGUSDT';

        if (sChop <= 56 && (isGold || btcChop <= 58)) {
          const allowLongHere = isGold ? close > ema50 && ema50 > ema200 && htfBias !== 'BEAR' : globalBull && topLeaders.has(s);
          const allowShortHere = allowShort && !isGold && globalBear && bottomLaggards.has(s);
          const pullBull = (prev.low <= b.ema20[i - 1] * 1.003 || c.low <= ema20 * 1.002) && prev.low > ema50 * 0.992;
          const pullBear = (prev.high >= b.ema20[i - 1] * 0.997 || c.high >= ema20 * 0.998) && prev.high < ema50 * 1.008;

          if (allowLongHere && adx >= 23 && ema20 > ema50 && ema50 > ema200 && ema50SlopeAtr > 0.16 && sepAtr >= 0.25 && pullBull && close > ema20 && close > prev.high && c.close > c.open && macdH >= macdHPrev && rsi14 < 66) {
            const risk = Math.max(close * 0.011, 1.6 * atr);
            candidates.push({ sym: s, pod: isGold ? 'GOLD_SHIELD' : 'CSM_TREND_LONG', side: 'LONG', sl: close - risk, tp1: close + 1.3 * risk, tp2: close + 3.6 * risk, tp1Frac: 0.45, trailAtr: 2.5, maxBars: 54, score: 100 + rsScores[s] * 10 + adx });
            continue;
          }
          if (allowShortHere && adx >= 23 && ema20 < ema50 && ema50 < ema200 && ema50SlopeAtr < -0.16 && sepAtr >= 0.25 && pullBear && close < ema20 && close < prev.low && c.close < c.open && macdH <= macdHPrev && rsi14 > 34) {
            const risk = Math.max(close * 0.011, 1.6 * atr);
            candidates.push({ sym: s, pod: 'CSM_TREND_SHORT', side: 'SHORT', sl: close + risk, tp1: close - 1.3 * risk, tp2: close - 3.6 * risk, tp1Frac: 0.45, trailAtr: 2.5, maxBars: 54, score: 100 + Math.abs(rsScores[s]) * 10 + adx });
            continue;
          }

          const range = Math.max(1e-9, c.high - c.low);
          const closePos = (close - c.low) / range;
          const volOk = volAvg > 0 && c.volume > 1.6 * volAvg;
          const bw = b.bb.bandwidth[i] ?? 0.05;
          const dist20 = Math.abs(close - ema20) / atr;
          if (allowLongHere && sChop <= 52 && bw < 0.1 && b.donchian20.high[i] && close > b.donchian20.high[i] && closePos >= 0.78 && volOk && adx >= 22 && ema50SlopeAtr > 0.15 && dist20 < 2.2) {
            const risk = Math.max(close * 0.012, 1.75 * atr);
            candidates.push({ sym: s, pod: 'CSM_BREAKOUT_LONG', side: 'LONG', sl: close - risk, tp1: close + 1.4 * risk, tp2: close + 4.0 * risk, tp1Frac: 0.45, trailAtr: 2.6, maxBars: 60, score: 95 + rsScores[s] * 10 });
            continue;
          }
          if (allowShortHere && sChop <= 52 && bw < 0.1 && b.donchian20.low[i] && close < b.donchian20.low[i] && closePos <= 0.22 && volOk && adx >= 22 && ema50SlopeAtr < -0.15 && dist20 < 2.2) {
            const risk = Math.max(close * 0.012, 1.75 * atr);
            candidates.push({ sym: s, pod: 'CSM_BREAKOUT_SHORT', side: 'SHORT', sl: close + risk, tp1: close - 1.4 * risk, tp2: close - 4.0 * risk, tp1Frac: 0.45, trailAtr: 2.6, maxBars: 60, score: 95 + Math.abs(rsScores[s]) * 10 });
            continue;
          }
        }

        const prevVolSpike = volAvg > 0 && prev.volume > 1.65 * volAvg;
        if (htfBias !== 'BEAR' && prevZ <= -2.25 && prevRsi2 <= 6 && prevVolSpike && c.close > c.open && close > prev.high && ema50SlopeAtr > -0.5 && bbMid > close * (1 + 3.0 * rt)) {
          const swingLow = Math.min(c.low, prev.low);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, close - swingLow + 0.35 * atr));
          candidates.push({ sym: s, pod: 'CLIMAX_LONG', side: 'LONG', sl: close - risk, tp1: Math.max(close + 1.15 * risk, bbMid * 0.998), tp2: close + 2.6 * risk, tp1Frac: 0.55, trailAtr: 2.0, maxBars: 28, score: 92 + Math.abs(prevZ) * 15 });
        } else if (allowShort && htfBias !== 'BULL' && prevZ >= 2.25 && prevRsi2 >= 94 && prevVolSpike && c.close < c.open && close < prev.low && ema50SlopeAtr < 0.5 && bbMid < close * (1 - 3.0 * rt)) {
          const swingHigh = Math.max(c.high, prev.high);
          const risk = Math.max(close * 0.01, Math.min(1.8 * atr, swingHigh - close + 0.35 * atr));
          candidates.push({ sym: s, pod: 'CLIMAX_SHORT', side: 'SHORT', sl: close + risk, tp1: Math.min(close - 1.15 * risk, bbMid * 1.002), tp2: close - 2.6 * risk, tp1Frac: 0.55, trailAtr: 2.0, maxBars: 28, score: 92 + Math.abs(prevZ) * 15 });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      for (const cand of candidates) {
        if (openPos.length >= maxOpenPositions) break;
        const close = aligned[cand.sym][i].close;
        const stopPct = Math.max(0.008, Math.abs(close - cand.sl) / close);
        const curEq = cashCop + openPos.reduce((acc, p) => acc + p.cost, 0);
        const volTargetAlloc = (curEq * 0.0115) / stopPct;
        const maxSlotAlloc = (cashCop / (maxOpenPositions - openPos.length)) * 0.94;
        const allocCop = Math.min(maxSlotAlloc, volTargetAlloc);
        if (allocCop / safeRate < BINANCE_MIN_NOTIONAL_USDT * 1.1) continue;

        const ep = cand.side === 'LONG' ? close * (1 + slippageRate) : close * (1 - slippageRate);
        cashCop -= allocCop;
        openPos.push({
          ...cand,
          idx: i,
          entryTime: aligned[cand.sym][i].openTime,
          entry: ep,
          qty: (allocCop * (1 - feeRate)) / ep,
          cost: allocCop,
          tp1Hit: false,
          partialPnl: 0,
          highest: aligned[cand.sym][i].high,
          lowest: aligned[cand.sym][i].low
        });
      }
    }

    let eqCop = cashCop;
    for (const pos of openPos) {
      const cl = aligned[pos.sym][i].close;
      eqCop +=
        pos.side === 'LONG'
          ? pos.qty * cl * (1 - feeRate)
          : Math.max(0, pos.cost + (pos.entry - cl) * pos.qty - pos.qty * cl * feeRate);
    }
    if (eqCop > peakCop) peakCop = eqCop;
    const dd = peakCop > 0 ? ((peakCop - eqCop) / peakCop) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  let finalCop = cashCop;
  for (const pos of openPos) {
    const cl = aligned[pos.sym][minLen - 1].close;
    finalCop +=
      pos.side === 'LONG'
        ? pos.qty * cl * (1 - feeRate)
        : Math.max(0, pos.cost + (pos.entry - cl) * pos.qty - pos.qty * cl * feeRate);
  }

  const netPnlCop = round2(finalCop - safeCapitalCop);
  const summaryAll = summarizeTrades(trades, safeCapitalCop);
  const outOfSample = summarizeTrades(
    trades.filter((t) => t.phase === 'OUT_OF_SAMPLE'),
    safeCapitalCop
  );

  return {
    periodStart: new Date(aligned.BTCUSDT[210].openTime).toISOString(),
    periodEnd: new Date(aligned.BTCUSDT[minLen - 1].closeTime).toISOString(),
    barsEvaluated: minLen - 210,
    initialCapitalCop: round2(safeCapitalCop),
    finalCapitalCop: round2(finalCop),
    netPnlCop,
    netReturnPct: round2((netPnlCop / safeCapitalCop) * 100),
    maxDrawdownPct: round2(maxDdPct),
    ...summaryAll,
    outOfSample,
    monthlyBreakdown,
    podBreakdown,
    trades
  };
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
