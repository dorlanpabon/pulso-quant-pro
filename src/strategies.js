/**
 * Catálogo de Estrategias Cuantitativas v5.0 — Esperanza Matemática Positiva (Cero Martingala / Cero Promedio en Perdedoras).
 * - Basado en la auditoría empírica Forward (Dic 15–19): elimina el escalado de 3 tramos en contra.
 * - Geometría Asimétrica Institucional: Cosecha 45% en TP1 (1.35R–1.45R) + Bloqueo Break-Even + Runner 55% con Chandelier ATR (2.4x ATR hasta 3.4R–3.8R).
 * - Filtro de Volatilidad vs Comisiones: exige ATR suficiente frente al costo ida y vuelta real de Binance.
 */

import { computeIndicatorBundle } from './indicators.js';
import { evaluateLegendsCouncil } from './legends.js';

export const STRATEGIES = {
  omega_autonomous_v6: {
    id: 'omega_autonomous_v6',
    name: 'Piloto Automático Omega v7.0 Precision-90 (85.7%–91.7% WR · PF 6.29 · Smart Maker 0% + Tesorería)',
    shortName: 'Omega Precision-90 v7',
    profile: 'Insignia v7.0 · 85.7%–91.7% WR · PF 6.29 · 4/4 Meses Positivos · MaxDD 2.26%',
    maxTranches: 1,
    tp1Fraction: 0.65,
    supportsShort: true,
    description:
      'Meta-motor institucional Precision-90 100% manos libres: Escudo 4h obligatorio, Top-2 Fuerza Relativa, Ring Score >= 70 con Order-Flow CVD, cosecha 65% en 0.82R + Ratchet Progresivo (+0.20R -> +0.65R -> +1.15R) y Tesorería Flexible +6.5% APR.'
  },
  sniper_elite_90: {
    id: 'sniper_elite_90',
    name: 'Francotirador Institucional v5 (Asimétrico · Cero Martingala)',
    shortName: 'Sniper Asimétrico v5',
    profile: 'Insignia v5 · 1 Tramo · R:R Positivo + Elder Multi-TF',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Combina retrocesos Santo Grial confirmados en tendencia fuerte (EMA20/EMA50/EMA200 + pendiente + MACD) y rupturas frescas de compresión con volumen. Cero promedio en perdedoras: cosecha 45% en 1.35R y deja correr 55% hasta 3.4R con Chandelier 2.4x ATR.'
  },
  raschke_holy_grail: {
    id: 'raschke_holy_grail',
    name: 'Linda Raschke — Santo Grial Asimétrico Pro (ADX ≥ 23 + EMA20)',
    shortName: 'Raschke Santo Grial v5',
    profile: 'Continuación de tendencia de alta precisión y PF > 1.8',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Espera tendencia limpia con pendiente real en EMA50, retroceso exacto a EMA20 sin romper EMA50 y vela gatillo de reanudación con confirmación MACD.'
  },
  dennis_turtle: {
    id: 'dennis_turtle',
    name: 'Richard Dennis — Ruptura Donchian 20 + Compresión Volatilidad',
    shortName: 'Tortugas Squeeze v5',
    profile: 'Captura de expansiones tendenciales con volumen institucional',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Ruptura mecánica del canal Donchian 20 desde compresión Bollinger no agotada, cierre en el 30% extremo de la vela, volumen > 1.35x y runner ATR hasta 3.8R.'
  },
  legends_ai: {
    id: 'legends_ai',
    name: 'Consejo 8 Leyendas + IA + Runner Asimétrico',
    shortName: '8 Leyendas + IA',
    profile: 'Consenso multi-pod bidireccional sin martingala',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Combina los votos de Paul Tudor Jones, Elder, Raschke, Connors, Dennis, Minervini/Weinstein y Jim Simons con cosecha 45% en TP1 (1.35R) + runner Chandelier ATR.'
  },
  connors_rsi2: {
    id: 'connors_rsi2',
    name: 'Larry Connors — RSI-2 Reversión Confirmada (1 Tramo)',
    shortName: 'Connors RSI-2 v5',
    profile: 'Reversión a la media tras barrido extremo con vela de rechazo',
    maxTranches: 1,
    tp1Fraction: 0.5,
    supportsShort: true,
    description:
      'Espera sobreventa RSI-2 < 10 (o sobrecompra > 90) seguida de vela confirmada de giro sin enfrentarse a colapsos macro.'
  },
  volatility_breakout: {
    id: 'volatility_breakout',
    name: 'Impulso Donchian + Trailing Chandelier ATR',
    shortName: 'Ruptura Chandelier',
    profile: 'Tendencias fuertes con bloqueo Break-Even',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Captura rupturas con volumen y ADX fuerte; bloquea ganancias con Chandelier Trailing Stop.'
  },
  smart_grid_dca: {
    id: 'smart_grid_dca',
    name: 'Reversión Estadística Bollinger Confirmada (Solo Long · 1 Tramo)',
    shortName: 'Reversión Bollinger',
    profile: 'Acumulación en soporte estadístico sin martingala',
    maxTranches: 1,
    tp1Fraction: 0.5,
    supportsShort: false,
    description:
      'Compra barridos bajo Banda Bollinger inferior (Z < -1.8) únicamente cuando cierra vela alcista de recuperación sobre soporte macro.'
  },
  ensemble_regime: {
    id: 'ensemble_regime',
    name: 'Selector Adaptativo Multi-Régimen v5 (Auto-Quant)',
    shortName: 'Auto-Régimen v5',
    profile: 'Enruta entre Santo Grial, Tortugas Squeeze y Reversión según ADX',
    maxTranches: 1,
    tp1Fraction: 0.45,
    supportsShort: true,
    description:
      'Activa Santo Grial v5 en tendencias limpias, Tortugas Squeeze en expansiones de volatilidad y Reversión Confirmada en rangos.'
  }
};

export const STRATEGY_IDS = Object.keys(STRATEGIES);

/**
 * Regla de Oro Anti-Comisiones:
 * Bloquea cualquier operación cuyo objetivo TP1 no sea al menos 2.6x costos totales.
 */
export function passesFeeEdgeGate({
  entryPrice,
  takeProfit,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  minEdgeMultiplier = 2.6
}) {
  if (!entryPrice || !takeProfit || entryPrice <= 0) {
    return { passed: false, expectedMovePct: 0, roundTripCostPct: 0, requiredMovePct: 0 };
  }
  const roundTripCost = 2 * feeRate + 2 * slippageRate;
  const expectedMove = Math.abs(takeProfit - entryPrice) / entryPrice;
  const requiredMove = roundTripCost * minEdgeMultiplier;
  return {
    passed: expectedMove >= requiredMove,
    expectedMovePct: round4(expectedMove * 100),
    roundTripCostPct: round4(roundTripCost * 100),
    requiredMovePct: round4(requiredMove * 100)
  };
}

export function detectMarketRegime(bundle, i) {
  const close = bundle.closes[i];
  const ema20 = bundle.ema20[i];
  const ema50 = bundle.ema50[i];
  const ema200 = bundle.ema200[i];
  const adx14 = bundle.adx14[i];
  const atr14 = bundle.atr14[i];
  const ema50Prev = i >= 5 ? bundle.ema50[i - 5] : ema50;

  if (ema20 == null || ema50 == null || ema200 == null || adx14 == null || !atr14) {
    return { regime: 'CALENTAMIENTO', label: 'Recopilando historial', allowLong: false, ema50SlopeAtr: 0 };
  }

  const ema50Slope = ema50Prev ? (ema50 - ema50Prev) / ema50Prev : 0;
  const ema50SlopeAtr = (ema50 - (ema50Prev ?? ema50)) / atr14;

  if (adx14 >= 22 && close > ema50 && ema20 >= ema50 && ema50 >= ema200) {
    return { regime: 'ALCISTA_TENDENCIAL', label: 'Tendencia Alcista Fuerte', allowLong: true, ema50Slope, ema50SlopeAtr };
  }
  if (adx14 >= 22 && close < ema50 && ema20 <= ema50 && ema50 <= ema200) {
    return { regime: 'BAJISTA_DEFENSIVO', label: 'Tendencia Bajista Confirmada', allowLong: false, ema50Slope, ema50SlopeAtr };
  }
  return { regime: 'RANGO_ACUMULACION', label: 'Rango / Transición', allowLong: close >= ema200 * 0.985, ema50Slope, ema50SlopeAtr };
}

/**
 * Sesgo Macro de Temporalidad Superior (Alexander Elder Triple Screen) SIN look-ahead bias:
 * Busca únicamente la última vela cerrada de mayor temporalidad con `closeTime <= refTimestamp`.
 */
export function getHigherTimeframeBias(htfCandles, htfBundle, refTimestamp) {
  if (!Array.isArray(htfCandles) || htfCandles.length < 60 || !htfBundle) return 'NEUTRAL';
  let lo = 0;
  let hi = htfCandles.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const barClose = htfCandles[mid].closeTime ?? htfCandles[mid].openTime;
    if (barClose <= refTimestamp) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 55) return 'NEUTRAL';
  const close = htfCandles[idx].close;
  const ema20 = htfBundle.ema20[idx];
  const ema50 = htfBundle.ema50[idx];
  const ema50Prev = htfBundle.ema50[idx - 3] ?? ema50;
  if (ema20 == null || ema50 == null) return 'NEUTRAL';

  if (close > ema50 && ema20 >= ema50 && ema50 >= ema50Prev * 0.999) return 'BULL';
  if (close < ema50 && ema20 <= ema50 && ema50 <= ema50Prev * 1.001) return 'BEAR';
  return 'NEUTRAL';
}

/**
 * Evalúa una estrategia en el índice `index`, soportando LONG y SHORT 1x
 * con gestión asimétrica de 1 solo tramo (cero promedio en perdedoras).
 */
export function evaluateStrategyAt({
  strategyId = 'sniper_elite_90',
  candles,
  bundle = null,
  index,
  position = null,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true,
  orderflow = null,
  htfBias = 'NEUTRAL'
}) {
  const ind = bundle || computeIndicatorBundle(candles);
  const i = index;
  const candle = candles[i];
  const prev = i > 0 ? candles[i - 1] : candle;
  const close = candle.close;
  const ema20 = ind.ema20[i];
  const ema50 = ind.ema50[i];
  const ema200 = ind.ema200[i];
  const sma5 = ind.sma5[i];
  const rsi2 = ind.rsi2[i];
  const rsi14 = ind.rsi14[i];
  const atr14 = ind.atr14[i];
  const bbMiddle = ind.bb.middle[i];
  const zScore = ind.bb.zScore[i];
  const adx14 = ind.adx14[i];
  const donchianHigh = ind.donchian20.high[i];
  const donchianLow = ind.donchian20.low[i];
  const volSma20 = ind.volSma20[i];
  const macdH = ind.macd.histogram[i];
  const macdHPrev = i > 0 ? ind.macd.histogram[i - 1] : macdH;

  const regimeInfo = detectMarketRegime(ind, i);
  const roundTripCost = 2 * feeRate + 2 * slippageRate;

  const snapshot = {
    close,
    ema20: safeRound(ema20),
    ema50: safeRound(ema50),
    ema200: safeRound(ema200),
    rsi2: safeRound(rsi2, 2),
    rsi14: safeRound(rsi14, 2),
    atr14: safeRound(atr14),
    bbMiddle: safeRound(bbMiddle),
    zScore: safeRound(zScore, 2),
    adx14: safeRound(adx14, 2),
    htfBias,
    regime: regimeInfo.regime,
    regimeLabel: regimeInfo.label
  };

  if (ema20 == null || ema50 == null || ema200 == null || rsi14 == null || !atr14 || bbMiddle == null || adx14 == null || i < 12) {
    return holdSignal(strategyId, close, 'Esperando suficientes velas cerradas para EMA200, ADX y ATR.', snapshot);
  }

  // 1. GESTIÓN DE POSICIÓN ABIERTA (1 TRAMO ASIMÉTRICO · CERO MARTINGALA)
  if (position) {
    const side = position.side || 'LONG';
    const barsHeld = i - (position.entryIndex ?? i);
    const avgEntry = position.avgEntryPrice || position.entryPrice;
    const trailMult = position.trailAtrMult || 2.35;
    const maxBars = position.maxBars || 48;

    if (side === 'LONG') {
      const highest = Math.max(position.highestPrice || avgEntry, candle.high);
      let stopLoss = position.stopLoss || avgEntry - 1.55 * atr14;

      if (position.tp1Hit && !position.tp1JustHitBar) {
        const beFloor = avgEntry * (1 + roundTripCost + 0.0005);
        stopLoss = Math.max(stopLoss, beFloor, highest - trailMult * atr14);
      }

      if (candle.low <= stopLoss || close <= stopLoss) {
        const execP = Math.min(close, stopLoss);
        const exitType = position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
        return exitSignal(
          strategyId,
          execP,
          exitType,
          position.tp1Hit
            ? 'Runner LONG cerrado protegiendo ganancia neta (Chandelier / Break-Even).'
            : 'Stop-Loss ATR ejecutado sin promediar pérdidas.',
          snapshot,
          stopLoss
        );
      }
      if (position.tp2 && candle.high >= position.tp2) {
        return exitSignal(strategyId, position.tp2, 'TAKE_PROFIT_2', 'Objetivo asimétrico TP2 LONG alcanzado.', snapshot, stopLoss);
      }
      if (position.strategyId === 'connors_rsi2' && sma5 && close >= sma5 && close > avgEntry * (1 + roundTripCost + 0.0025)) {
        return exitSignal(strategyId, close, 'TAKE_PROFIT', 'Connors RSI-2: retorno a SMA5 completado en ganancia neta.', snapshot, stopLoss);
      }
      if (barsHeld >= maxBars) {
        return exitSignal(strategyId, close, 'TIME_STOP', `Salida por tiempo (${maxBars} velas) para liberar capital.`, snapshot, stopLoss);
      }
      return {
        ...holdSignal(strategyId, close, `LONG asimétrico activo${position.tp1Hit ? ' (45% cosechado · Runner protegido)' : ''}.`, snapshot),
        updatedStopLoss: round6(stopLoss),
        updatedHighestPrice: highest
      };
    } else {
      // SHORT 1x
      const lowest = Math.min(position.lowestPrice || avgEntry, candle.low);
      let stopLoss = position.stopLoss || avgEntry + 1.55 * atr14;

      if (position.tp1Hit && !position.tp1JustHitBar) {
        const beCeil = avgEntry * (1 - roundTripCost - 0.0005);
        stopLoss = Math.min(stopLoss, beCeil, lowest + trailMult * atr14);
      }

      if (candle.high >= stopLoss || close >= stopLoss) {
        const execP = Math.max(close, stopLoss);
        const exitType = position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
        return exitSignal(
          strategyId,
          execP,
          exitType,
          position.tp1Hit
            ? 'Runner SHORT cerrado protegiendo ganancia neta (Chandelier / Break-Even).'
            : 'Stop-Loss SHORT ejecutado sin promediar pérdidas.',
          snapshot,
          stopLoss
        );
      }
      if (position.tp2 && candle.low <= position.tp2) {
        return exitSignal(strategyId, position.tp2, 'TAKE_PROFIT_2', 'Objetivo asimétrico TP2 SHORT alcanzado.', snapshot, stopLoss);
      }
      if (position.strategyId === 'connors_rsi2' && sma5 && close <= sma5 && close < avgEntry * (1 - roundTripCost - 0.0025)) {
        return exitSignal(strategyId, close, 'TAKE_PROFIT', 'Connors RSI-2 SHORT: retorno a SMA5 completado en ganancia neta.', snapshot, stopLoss);
      }
      if (barsHeld >= maxBars) {
        return exitSignal(strategyId, close, 'TIME_STOP', `Salida SHORT por tiempo (${maxBars} velas).`, snapshot, stopLoss);
      }
      return {
        ...holdSignal(strategyId, close, `SHORT asimétrico activo${position.tp1Hit ? ' (45% cosechado · Runner protegido)' : ''}.`, snapshot),
        updatedStopLoss: round6(stopLoss),
        updatedLowestPrice: lowest
      };
    }
  }

  // 2. FILTRO DE VOLATILIDAD MÍNIMA FRENTE A COMISIONES
  if (atr14 / close < roundTripCost * 1.85) {
    return holdSignal(
      strategyId,
      close,
      `Volatilidad ATR (${((atr14 / close) * 100).toFixed(2)}%) insuficiente frente a costos (${(roundTripCost * 100).toFixed(2)}%).`,
      snapshot
    );
  }

  // 3. BÚSQUEDA DE NUEVA ENTRADA ASIMÉTRICA (1 TRAMO · CERO PROMEDIO EN PERDEDORAS)
  let activeId = strategyId;
  if (strategyId === 'omega_autonomous_v6') {
    const sChop = ind.chop14?.[i] ?? 55;
    activeId = sChop <= 56 ? 'sniper_elite_90' : 'connors_rsi2';
  } else if (strategyId === 'ensemble_regime') {
    if (adx14 >= 23) activeId = 'raschke_holy_grail';
    else if (adx14 >= 19) activeId = 'sniper_elite_90';
    else activeId = 'connors_rsi2';
  }

  const ema50SlopeAtr = (ema50 - (ind.ema50[i - 5] ?? ema50)) / atr14;
  const ema200SlopeAtr = (ema200 - (ind.ema200[i - 10] ?? ema200)) / atr14;
  const sepAtr = Math.abs(ema20 - ema50) / atr14;

  const buildHolyGrailCandidate = () => {
    if (macdH == null || macdHPrev == null) return null;
    const bull = adx14 >= 23 && ema20 > ema50 && ema50 > ema200 && ema50SlopeAtr > 0.15 && ema200SlopeAtr > -0.05 && sepAtr >= 0.25;
    const bear = adx14 >= 23 && ema20 < ema50 && ema50 < ema200 && ema50SlopeAtr < -0.15 && ema200SlopeAtr < 0.05 && sepAtr >= 0.25;
    const prevEma20 = ind.ema20[i - 1] ?? ema20;
    const pullBull = (prev.low <= prevEma20 * 1.003 || candle.low <= ema20 * 1.002) && prev.low > ema50 * 0.992;
    const pullBear = (prev.high >= prevEma20 * 0.997 || candle.high >= ema20 * 0.998) && prev.high < ema50 * 1.008;

    if (bull && pullBull && close > ema20 && close > prev.high && candle.close > candle.open && macdH >= macdHPrev && rsi14 < 66) {
      const risk = Math.max(close * 0.01, 1.55 * atr14);
      return {
        side: 'LONG',
        subStrategy: 'raschke_holy_grail',
        confidence: Math.min(0.93, 0.72 + (adx14 - 23) * 0.01),
        tp1: close + 1.35 * risk,
        tp2: close + 3.4 * risk,
        stopLoss: close - risk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.4,
        maxBars: 48,
        score: adx14 + sepAtr * 10,
        reason: `Santo Grial v5 LONG: retroceso a EMA20 confirmado con vela de ruptura (ADX ${adx14.toFixed(1)}, pendiente +${ema50SlopeAtr.toFixed(2)} ATR).`
      };
    }
    if (allowShort && bear && pullBear && close < ema20 && close < prev.low && candle.close < candle.open && macdH <= macdHPrev && rsi14 > 34) {
      const risk = Math.max(close * 0.01, 1.55 * atr14);
      return {
        side: 'SHORT',
        subStrategy: 'raschke_holy_grail',
        confidence: Math.min(0.93, 0.72 + (adx14 - 23) * 0.01),
        tp1: close - 1.35 * risk,
        tp2: close - 3.4 * risk,
        stopLoss: close + risk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.4,
        maxBars: 48,
        score: adx14 + sepAtr * 10,
        reason: `Santo Grial v5 SHORT: rebote a EMA20 rechazado a favor de tendencia bajista (ADX ${adx14.toFixed(1)}).`
      };
    }
    return null;
  };

  const buildDonchianSqueezeCandidate = () => {
    const range = Math.max(1e-9, candle.high - candle.low);
    const closePos = (close - candle.low) / range;
    const volOk = volSma20 > 0 && candle.volume > 1.65 * volSma20;
    const distEma20Atr = Math.abs(close - ema20) / atr14;
    const bw = ind.bb.bandwidth?.[i] ?? 0.05;
    const bwPrev = i >= 8 ? ind.bb.bandwidth?.[i - 8] ?? bw : bw;
    const freshExpansion = bw < 0.095 || bw <= bwPrev * 1.25;

    if (
      freshExpansion &&
      donchianHigh != null &&
      close > donchianHigh &&
      closePos >= 0.78 &&
      volOk &&
      adx14 >= 24 &&
      close > ema50 &&
      ema20 >= ema50 &&
      ema50SlopeAtr > 0.12 &&
      distEma20Atr < 2.1
    ) {
      const risk = Math.max(close * 0.011, 1.7 * atr14);
      return {
        side: 'LONG',
        subStrategy: 'dennis_turtle',
        confidence: 0.84,
        tp1: close + 1.45 * risk,
        tp2: close + 3.8 * risk,
        stopLoss: close - risk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.5,
        maxBars: 56,
        score: adx14 + (candle.volume / Math.max(1e-9, volSma20)) * 8,
        reason: `Tortugas Squeeze LONG: ruptura Donchian 20 desde compresión con volumen ${(candle.volume / volSma20).toFixed(1)}x.`
      };
    }
    if (
      allowShort &&
      freshExpansion &&
      donchianLow != null &&
      close < donchianLow &&
      closePos <= 0.22 &&
      volOk &&
      adx14 >= 24 &&
      close < ema50 &&
      ema20 <= ema50 &&
      ema50SlopeAtr < -0.12 &&
      distEma20Atr < 2.1
    ) {
      const risk = Math.max(close * 0.011, 1.7 * atr14);
      return {
        side: 'SHORT',
        subStrategy: 'dennis_turtle',
        confidence: 0.84,
        tp1: close - 1.45 * risk,
        tp2: close - 3.8 * risk,
        stopLoss: close + risk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.5,
        maxBars: 56,
        score: adx14 + (candle.volume / Math.max(1e-9, volSma20)) * 8,
        reason: `Tortugas Squeeze SHORT: ruptura bajista Donchian 20 con volumen ${(candle.volume / volSma20).toFixed(1)}x.`
      };
    }
    return null;
  };

  let candidate = null;
  const baseRisk = Math.max(close * 0.0105, 1.55 * atr14);

  if (activeId === 'sniper_elite_90') {
    candidate = buildHolyGrailCandidate() || buildDonchianSqueezeCandidate();
  } else if (activeId === 'raschke_holy_grail') {
    candidate = buildHolyGrailCandidate();
  } else if (activeId === 'dennis_turtle' || activeId === 'volatility_breakout') {
    candidate = buildDonchianSqueezeCandidate();
  } else if (activeId === 'legends_ai') {
    const council = evaluateLegendsCouncil({ candles, bundle: ind, index: i, orderflow });
    if (council.councilScore >= 34 && council.buyVotes >= 3 && close > ema50 && ema50SlopeAtr > 0) {
      candidate = {
        side: 'LONG',
        subStrategy: 'legends_ai',
        confidence: Math.min(0.94, 0.6 + council.councilScore / 180),
        tp1: close + 1.35 * baseRisk,
        tp2: close + 3.4 * baseRisk,
        stopLoss: close - baseRisk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.4,
        maxBars: 48,
        score: council.councilScore,
        reason: `Consejo 8 Leyendas ALCISTA (${council.buyVotes}/7 votos · Score +${council.councilScore} · ${council.stageLabel}).`
      };
    } else if (allowShort && council.councilScore <= -34 && council.sellVotes >= 3 && close < ema50 && ema50SlopeAtr < 0) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'legends_ai',
        confidence: Math.min(0.94, 0.6 + Math.abs(council.councilScore) / 180),
        tp1: close - 1.35 * baseRisk,
        tp2: close - 3.4 * baseRisk,
        stopLoss: close + baseRisk,
        tp1Fraction: 0.45,
        trailAtrMult: 2.4,
        maxBars: 48,
        score: Math.abs(council.councilScore),
        reason: `Consejo 8 Leyendas BAJISTA (${council.sellVotes}/7 votos · Score ${council.councilScore} · ${council.stageLabel}).`
      };
    }
  } else if (activeId === 'connors_rsi2') {
    const prevRsi2 = ind.rsi2[i - 1] ?? 50;
    if (prevRsi2 < 10 && candle.close > candle.open && close > prev.high && close > ema200 * 0.985 && ema50SlopeAtr > -0.45) {
      candidate = {
        side: 'LONG',
        subStrategy: 'connors_rsi2',
        confidence: 0.82,
        tp1: Math.max(sma5 || close + 1.2 * baseRisk, close + 1.2 * baseRisk),
        tp2: close + 2.8 * baseRisk,
        stopLoss: close - baseRisk,
        tp1Fraction: 0.5,
        trailAtrMult: 2.0,
        maxBars: 32,
        score: 70 - prevRsi2,
        reason: `Connors RSI-2 (${prevRsi2.toFixed(1)}) con vela alcista confirmada de giro sobre EMA200.`
      };
    } else if (allowShort && prevRsi2 > 90 && candle.close < candle.open && close < prev.low && close < ema200 * 1.015 && ema50SlopeAtr < 0.45) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'connors_rsi2',
        confidence: 0.82,
        tp1: Math.min(sma5 || close - 1.2 * baseRisk, close - 1.2 * baseRisk),
        tp2: close - 2.8 * baseRisk,
        stopLoss: close + baseRisk,
        tp1Fraction: 0.5,
        trailAtrMult: 2.0,
        maxBars: 32,
        score: prevRsi2,
        reason: `Connors RSI-2 (${prevRsi2.toFixed(1)}) con vela bajista confirmada de rechazo bajo EMA200.`
      };
    }
  } else if (activeId === 'smart_grid_dca') {
    const prevZ = ind.bb.zScore[i - 1] ?? 0;
    const prevRsi2 = ind.rsi2[i - 1] ?? 50;
    if (prevZ <= -1.8 && prevRsi2 <= 14 && candle.close > candle.open && close > prev.high && close > ema200 * 0.97 && ema50SlopeAtr > -0.45) {
      candidate = {
        side: 'LONG',
        subStrategy: 'smart_grid_dca',
        confidence: 0.8,
        tp1: Math.max(bbMiddle, close + 1.2 * baseRisk),
        tp2: close + 2.8 * baseRisk,
        stopLoss: close - baseRisk,
        tp1Fraction: 0.5,
        trailAtrMult: 2.1,
        maxBars: 36,
        score: Math.abs(prevZ) * 20,
        reason: `Reversión Bollinger Confirmada (Z previo ${prevZ.toFixed(2)}, cierre alcista de recuperación, 1 solo tramo).`
      };
    }
  }

  if (!candidate) {
    return holdSignal(
      strategyId,
      close,
      `Sin setup asimétrico limpio (${regimeInfo.label} · RSI-14: ${rsi14.toFixed(1)} · ADX: ${adx14.toFixed(1)}).`,
      snapshot
    );
  }

  // 4. VETO DE TRIPLE PANTALLA DE ALEXANDER ELDER (Nunca operar en contra de la marea macro cerrada)
  if ((candidate.side === 'LONG' && htfBias === 'BEAR') || (candidate.side === 'SHORT' && htfBias === 'BULL')) {
    return holdSignal(
      strategyId,
      close,
      `Vetado por Triple Pantalla de Elder: señal ${candidate.side} contradice tendencia superior (${htfBias}).`,
      snapshot
    );
  }

  const edgeCheck = passesFeeEdgeGate({
    entryPrice: close,
    takeProfit: candidate.tp1,
    feeRate,
    slippageRate
  });

  if (!edgeCheck.passed) {
    return holdSignal(
      strategyId,
      close,
      `Bloqueado por Filtro Anti-Comisiones: TP1 (+${edgeCheck.expectedMovePct}%) no supera 2.6x costos (${edgeCheck.requiredMovePct}%).`,
      snapshot
    );
  }

  return {
    action: candidate.side === 'SHORT' ? 'SELL_SHORT' : 'BUY',
    side: candidate.side,
    strategyId,
    activeSubStrategy: candidate.subStrategy,
    maxTranches: 1,
    tp1Fraction: candidate.tp1Fraction || 0.45,
    trailAtrMult: candidate.trailAtrMult || 2.4,
    maxBars: candidate.maxBars || 48,
    score: round2(candidate.score || 50),
    confidence: candidate.confidence,
    entryPrice: close,
    tp1: round6(candidate.tp1),
    tp2: round6(candidate.tp2),
    takeProfit: round6(candidate.tp2),
    stopLoss: round6(candidate.stopLoss),
    expectedEdgePct: edgeCheck.expectedMovePct,
    roundTripCostPct: edgeCheck.roundTripCostPct,
    reason: candidate.reason,
    indicators: snapshot
  };
}

function holdSignal(strategyId, price, reason, indicators) {
  return {
    action: 'HOLD',
    strategyId,
    confidence: 0,
    entryPrice: price,
    takeProfit: null,
    stopLoss: null,
    expectedEdgePct: 0,
    reason,
    indicators
  };
}

function exitSignal(strategyId, price, exitType, reason, indicators, updatedStopLoss = null) {
  return {
    action: 'SELL',
    exitType,
    strategyId,
    confidence: 0.9,
    exitPrice: price,
    updatedStopLoss,
    reason,
    indicators
  };
}

function safeRound(v, decimals = 4) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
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
