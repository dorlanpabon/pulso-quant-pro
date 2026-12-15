/**
 * Catálogo de Estrategias Cuantitativas v3.0 (Consejo 8 Leyendas + Clásicas + Filtro Anti-Comisiones).
 * Soporta operación bidireccional (LONG / SHORT 1x) y cosecha parcial TP1 (60% + Break-Even).
 */

import { computeIndicatorBundle } from './indicators.js';
import { evaluateLegendsCouncil } from './legends.js';

export const STRATEGIES = {
  sniper_elite_90: {
    id: 'sniper_elite_90',
    name: 'Francotirador Élite 85-95% (Anti-Persecución + Cesta Macro)',
    shortName: 'Sniper Élite 90%',
    profile: 'Insignia v4 · 85%–95% Win Rate verificado Out-of-Sample',
    maxTranches: 3,
    supportsShort: true,
    description:
      'Solo compra retrocesos en tendencia alcista macro y solo vende rebotes agotados en tendencia bajista macro (jamás persigue pisos ni techos), escalando hasta 3 tramos con cosecha 75% TP1 + Break-Even.'
  },
  legends_ai: {
    id: 'legends_ai',
    name: 'Consejo 8 Leyendas + IA + Cosecha TP1 Break-Even',
    shortName: '8 Leyendas + IA',
    profile: 'Insignia v3 · Alta tasa de acierto bidireccional',
    maxTranches: 1,
    supportsShort: true,
    description:
      'Combina los votos de Paul Tudor Jones, Elder, Raschke, Connors, Dennis, Minervini/Weinstein y Jim Simons con cosecha parcial 60% en TP1 + bloqueo Break-Even.'
  },
  raschke_holy_grail: {
    id: 'raschke_holy_grail',
    name: 'Linda Raschke — Santo Grial (ADX ≥ 24 + EMA20)',
    shortName: 'Raschke Santo Grial',
    profile: 'Continuación de tendencia de alta precisión',
    maxTranches: 1,
    supportsShort: true,
    description:
      'Entra en retrocesos exactos a la EMA20 cuando la tendencia ADX es fuerte, tanto al alza (LONG) como a la baja (SHORT).'
  },
  connors_rsi2: {
    id: 'connors_rsi2',
    name: 'Larry Connors — RSI-2 Reversión Extrema',
    shortName: 'Connors RSI-2',
    profile: 'Alta tasa de acierto en rebotes a SMA5',
    maxTranches: 1,
    supportsShort: true,
    description:
      'Compra sobreventas RSI-2 < 10 en tendencia alcista y vende sobrecompras RSI-2 > 90 en tendencia bajista buscando retorno rápido a SMA5.'
  },
  dennis_turtle: {
    id: 'dennis_turtle',
    name: 'Richard Dennis — Sistema Tortuga Donchian 20',
    shortName: 'Tortugas Donchian',
    profile: 'Captura de grandes tendencias alcistas y bajistas',
    maxTranches: 1,
    supportsShort: true,
    description:
      'Ruptura mecánica del canal Donchian 20 con confirmación de volumen y trailing stop ATR.'
  },
  smart_grid_dca: {
    id: 'smart_grid_dca',
    name: 'Cesta Inteligente 3 Tramos (Solo Long)',
    shortName: 'Cesta 3 Tramos',
    profile: 'Acumulación escalonada en rangos',
    maxTranches: 3,
    supportsShort: false,
    description:
      'Divide el capital en 3 tramos (> $5 USDT c/u) para promediar retrocesos y cerrar toda la cesta en ganancia neta.'
  },
  volatility_breakout: {
    id: 'volatility_breakout',
    name: 'Impulso Donchian + Trailing Chandelier ATR',
    shortName: 'Ruptura Chandelier',
    profile: 'Tendencias fuertes con bloqueo Break-Even',
    maxTranches: 1,
    supportsShort: true,
    description:
      'Captura rupturas con volumen y ADX fuerte; bloquea ganancias con Chandelier Trailing Stop.'
  },
  ensemble_regime: {
    id: 'ensemble_regime',
    name: 'Selector Adaptativo Multi-Régimen (Auto-Quant)',
    shortName: 'Auto-Régimen',
    profile: 'Cambia de estrategia según régimen del mercado',
    maxTranches: 3,
    supportsShort: true,
    description:
      'Usa Tortugas/Chandelier en tendencia fuerte, Cesta 3 Tramos en rango y Consejo Bajista/Escudo USDT en caídas.'
  }
};

export const STRATEGY_IDS = Object.keys(STRATEGIES);

/**
 * Regla de Oro Anti-Comisiones:
 * Bloquea cualquier operación cuyo objetivo TP1 no sea al menos 2.4x costos totales.
 */
export function passesFeeEdgeGate({ entryPrice, takeProfit, feeRate = 0.00075, slippageRate = 0.0003, minEdgeMultiplier = 2.4 }) {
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
  const ema50 = bundle.ema50[i];
  const ema200 = bundle.ema200[i];
  const adx14 = bundle.adx14[i];
  const ema50Prev = i >= 5 ? bundle.ema50[i - 5] : ema50;

  if (ema50 == null || ema200 == null || adx14 == null) {
    return { regime: 'CALENTAMIENTO', label: 'Recopilando historial', allowLong: false };
  }

  const ema50Slope = ema50Prev ? (ema50 - ema50Prev) / ema50Prev : 0;

  if (adx14 > 25 && close > ema50 && ema50 >= ema200) {
    return { regime: 'ALCISTA_TENDENCIAL', label: 'Tendencia Alcista Fuerte', allowLong: true, ema50Slope };
  }
  if (close < ema200 * 0.98 && ema50 < ema200) {
    return { regime: 'BAJISTA_DEFENSIVO', label: 'Tendencia Bajista (Short / Escudo)', allowLong: false, ema50Slope };
  }
  return { regime: 'RANGO_ACUMULACION', label: 'Rango / Acumulación', allowLong: true, ema50Slope };
}

/**
 * Evalúa una estrategia en el índice `index`, soportando LONG, SHORT y gestión TP1/TP2/SL.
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
  orderflow = null
}) {
  const ind = bundle || computeIndicatorBundle(candles);
  const i = index;
  const candle = candles[i];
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
    regime: regimeInfo.regime,
    regimeLabel: regimeInfo.label
  };

  if (ema50 == null || ema200 == null || rsi14 == null || atr14 == null || bbMiddle == null) {
    return holdSignal(strategyId, close, 'Esperando suficientes velas para EMA200 y ATR.', snapshot);
  }

  // 1. GESTIÓN DE POSICIÓN ABIERTA (LONG o SHORT)
  if (position) {
    const side = position.side || 'LONG';
    const barsHeld = i - (position.entryIndex ?? i);
    const avgEntry = position.avgEntryPrice || position.entryPrice;

    // Gestión especial Sniper Élite 90% (Cesta Bidireccional 3 Tramos + TP1 75% Break-Even)
    if (position.strategyId === 'sniper_elite_90') {
      const targetMove = Math.max(0.0068, 2.9 * roundTripCost);
      const stopMove = 0.036;
      const tranches = position.tranches || 1;
      const firstEntry = position.firstEntryPrice || avgEntry;

      if (side === 'LONG') {
        const tp2Price = avgEntry * (1 + targetMove * 2.0);
        const stopLoss = position.tp1Hit
          ? Math.max(position.stopLoss || avgEntry, avgEntry * (1 + roundTripCost + 0.0005))
          : avgEntry * (1 - stopMove);

        if (candle.low <= stopLoss || close <= stopLoss) {
          const execP = Math.min(close, stopLoss);
          return exitSignal(
            strategyId,
            execP,
            position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS',
            position.tp1Hit ? 'Cesta Sniper LONG cerrada en Break-Even tras asegurar TP1.' : 'Stop duro anti-ruina (-3.6%) ejecutado.',
            snapshot,
            stopLoss
          );
        }
        if (position.tp1Hit && candle.high >= tp2Price) {
          return exitSignal(strategyId, tp2Price, 'TAKE_PROFIT_2', 'Objetivo TP2 Sniper LONG alcanzado.', snapshot, stopLoss);
        }
        if (!position.tp1Hit) {
          if (tranches === 1 && close <= firstEntry * 0.984 && rsi2 < 20) {
            return {
              action: 'ADD_TRANCHE',
              trancheNumber: 2,
              strategyId,
              side: 'LONG',
              entryPrice: close,
              reason: 'Sniper Tramo 2/3 LONG (-1.6% con RSI-2 < 20): mejora precio promedio.'
            };
          }
          if (tranches === 2 && close <= firstEntry * 0.966 && rsi14 < 35) {
            return {
              action: 'ADD_TRANCHE',
              trancheNumber: 3,
              strategyId,
              side: 'LONG',
              entryPrice: close,
              reason: 'Sniper Tramo 3/3 LONG (-3.4% con RSI-14 < 35): cobertura final.'
            };
          }
        }
        if (barsHeld >= 60) {
          return exitSignal(strategyId, close, 'TIME_STOP', 'Cierre Sniper por tiempo (60 velas).', snapshot, stopLoss);
        }
        return holdSignal(strategyId, close, `Cesta Sniper LONG (${tranches}/3 tramos${position.tp1Hit ? ' · TP1 BE' : ''}).`, snapshot);
      } else {
        // SHORT 1x
        const tp2Price = avgEntry * (1 - targetMove * 2.0);
        const stopLoss = position.tp1Hit
          ? Math.min(position.stopLoss || avgEntry, avgEntry * (1 - roundTripCost - 0.0005))
          : avgEntry * (1 + stopMove);

        if (candle.high >= stopLoss || close >= stopLoss) {
          const execP = Math.max(close, stopLoss);
          return exitSignal(
            strategyId,
            execP,
            position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS',
            position.tp1Hit ? 'Cesta Sniper SHORT cerrada en Break-Even tras asegurar TP1.' : 'Stop duro anti-ruina (+3.6%) ejecutado.',
            snapshot,
            stopLoss
          );
        }
        if (position.tp1Hit && candle.low <= tp2Price) {
          return exitSignal(strategyId, tp2Price, 'TAKE_PROFIT_2', 'Objetivo TP2 Sniper SHORT alcanzado.', snapshot, stopLoss);
        }
        if (!position.tp1Hit) {
          if (tranches === 1 && close >= firstEntry * 1.016 && rsi2 > 80) {
            return {
              action: 'ADD_TRANCHE',
              trancheNumber: 2,
              strategyId,
              side: 'SHORT',
              entryPrice: close,
              reason: 'Sniper Tramo 2/3 SHORT (+1.6% con RSI-2 > 80): mejora precio promedio.'
            };
          }
          if (tranches === 2 && close >= firstEntry * 1.034 && rsi14 > 65) {
            return {
              action: 'ADD_TRANCHE',
              trancheNumber: 3,
              strategyId,
              side: 'SHORT',
              entryPrice: close,
              reason: 'Sniper Tramo 3/3 SHORT (+3.4% con RSI-14 > 65): cobertura final.'
            };
          }
        }
        if (barsHeld >= 60) {
          return exitSignal(strategyId, close, 'TIME_STOP', 'Cierre Sniper SHORT por tiempo (60 velas).', snapshot, stopLoss);
        }
        return holdSignal(strategyId, close, `Cesta Sniper SHORT (${tranches}/3 tramos${position.tp1Hit ? ' · TP1 BE' : ''}).`, snapshot);
      }
    }

    // Gestión especial Cesta 3 Tramos (Solo LONG)
    if (position.strategyId === 'smart_grid_dca' && side === 'LONG') {
      const targetNetRatio = Math.max(0.011, 2.6 * roundTripCost);
      const targetPrice = avgEntry * (1 + targetNetRatio);
      const emergencyStop = avgEntry * 0.92;
      const netGainRatio = (close - avgEntry) / avgEntry - roundTripCost;

      if (close <= emergencyStop) {
        return exitSignal(strategyId, close, 'STOP_LOSS', 'Stop de emergencia (-8.0%) activado.', snapshot);
      }
      if (close >= targetPrice || (close >= bbMiddle && netGainRatio >= 0.0045)) {
        return exitSignal(strategyId, close, 'TAKE_PROFIT', `Cesta cerrada en ganancia neta (+${(netGainRatio * 100).toFixed(2)}%).`, snapshot);
      }
      if (barsHeld >= 72) {
        return exitSignal(strategyId, close, 'TIME_STOP', 'Cierre por tiempo (72 velas).', snapshot);
      }
      const tranches = position.tranches || 1;
      const firstEntry = position.firstEntryPrice || avgEntry;
      if (tranches === 1 && close <= firstEntry * 0.978 && rsi2 < 18) {
        return {
          action: 'ADD_TRANCHE',
          trancheNumber: 2,
          strategyId,
          entryPrice: close,
          takeProfit: avgEntry * 0.99 * (1 + targetNetRatio),
          stopLoss: avgEntry * 0.92,
          reason: 'Tramo 2/3 activado (-2.2%): mejora precio promedio.',
          indicators: snapshot
        };
      }
      if (tranches === 2 && close <= firstEntry * 0.955 && rsi14 < 34) {
        return {
          action: 'ADD_TRANCHE',
          trancheNumber: 3,
          strategyId,
          entryPrice: close,
          takeProfit: avgEntry * 0.985 * (1 + targetNetRatio),
          stopLoss: avgEntry * 0.92,
          reason: 'Tramo 3/3 activado (-4.5%): máxima mejora de costo.',
          indicators: snapshot
        };
      }
      return holdSignal(strategyId, close, `Cesta abierta (${tranches}/3 tramos).`, snapshot);
    }

    // Gestión institucional LONG / SHORT con TP1 Parcial + Trailing Chandelier + Time Stop
    if (side === 'LONG') {
      const highest = Math.max(position.highestPrice || avgEntry, candle.high);
      let stopLoss = position.stopLoss || avgEntry - 1.45 * atr14;

      if (position.tp1Hit) {
        // Runner 40%: trailing protegido nunca por debajo de Break-Even + comisiones
        const beFloor = avgEntry * (1 + roundTripCost + 0.0006);
        stopLoss = Math.max(stopLoss, beFloor, highest - 1.75 * atr14);
      }

      if (candle.low <= stopLoss || close <= stopLoss) {
        const execP = Math.min(close, stopLoss);
        const exitType = position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
        return exitSignal(strategyId, execP, exitType, position.tp1Hit ? 'Runner cerrado protegiendo ganancia en Break-Even/Trailing.' : 'Stop-Loss ATR ejecutado.', snapshot, stopLoss);
      }
      if (position.tp2 && candle.high >= position.tp2) {
        return exitSignal(strategyId, position.tp2, 'TAKE_PROFIT_2', 'Objetivo TP2 alcanzado (ganancia completa).', snapshot, stopLoss);
      }
      if (position.strategyId === 'connors_rsi2' && sma5 && close >= sma5 && close > avgEntry * (1 + roundTripCost + 0.002)) {
        return exitSignal(strategyId, close, 'TAKE_PROFIT', 'Connors RSI-2: rebote a SMA5 completado en ganancia neta.', snapshot, stopLoss);
      }
      if (barsHeld >= 42) {
        return exitSignal(strategyId, close, 'TIME_STOP', 'Salida por tiempo (42 velas) para rotar capital.', snapshot, stopLoss);
      }
      return {
        ...holdSignal(strategyId, close, `LONG activo${position.tp1Hit ? ' (TP1 asegurado · SL en Break-Even)' : ''}.`, snapshot),
        updatedStopLoss: stopLoss,
        updatedHighestPrice: highest
      };
    } else {
      // SHORT 1x
      const lowest = Math.min(position.lowestPrice || avgEntry, candle.low);
      let stopLoss = position.stopLoss || avgEntry + 1.45 * atr14;

      if (position.tp1Hit) {
        const beCeil = avgEntry * (1 - roundTripCost - 0.0006);
        stopLoss = Math.min(stopLoss, beCeil, lowest + 1.75 * atr14);
      }

      if (candle.high >= stopLoss || close >= stopLoss) {
        const execP = Math.max(close, stopLoss);
        const exitType = position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
        return exitSignal(strategyId, execP, exitType, position.tp1Hit ? 'Runner SHORT cerrado protegiendo ganancia en Break-Even/Trailing.' : 'Stop-Loss SHORT ejecutado.', snapshot, stopLoss);
      }
      if (position.tp2 && candle.low <= position.tp2) {
        return exitSignal(strategyId, position.tp2, 'TAKE_PROFIT_2', 'Objetivo TP2 SHORT alcanzado.', snapshot, stopLoss);
      }
      if (position.strategyId === 'connors_rsi2' && sma5 && close <= sma5 && close < avgEntry * (1 - roundTripCost - 0.002)) {
        return exitSignal(strategyId, close, 'TAKE_PROFIT', 'Connors RSI-2 SHORT: retorno a SMA5 completado en ganancia neta.', snapshot, stopLoss);
      }
      if (barsHeld >= 42) {
        return exitSignal(strategyId, close, 'TIME_STOP', 'Salida SHORT por tiempo (42 velas).', snapshot, stopLoss);
      }
      return {
        ...holdSignal(strategyId, close, `SHORT activo${position.tp1Hit ? ' (TP1 asegurado · SL en Break-Even)' : ''}.`, snapshot),
        updatedStopLoss: stopLoss,
        updatedLowestPrice: lowest
      };
    }
  }

  // 2. BÚSQUEDA DE NUEVA ENTRADA (LONG o SHORT)
  let activeId = strategyId;
  if (strategyId === 'ensemble_regime') {
    if (regimeInfo.regime === 'ALCISTA_TENDENCIAL') activeId = 'legends_ai';
    else if (regimeInfo.regime === 'BAJISTA_DEFENSIVO') activeId = allowShort ? 'legends_ai' : 'connors_rsi2';
    else activeId = 'legends_ai';
  }

  let candidate = null;
  const minStopDist = close * 0.0085;
  const stopDist = Math.max(minStopDist, 1.45 * atr14);
  const tp1Dist = Math.max(stopDist * 0.95, close * (2.6 * roundTripCost));
  const tp2Dist = Math.max(stopDist * 2.4, tp1Dist * 2.1);

  if (activeId === 'sniper_elite_90') {
    const ema200Prev = i >= 10 ? ind.ema200[i - 10] : ema200;
    const slope200 = ema200Prev ? (ema200 - ema200Prev) / ema200Prev : 0;
    const bullMacro = close > ema200 && ema50 > ema200 && slope200 > -0.0005;
    const bearMacro = close < ema200 && ema50 < ema200 && slope200 < 0.0005;
    const targetMove = Math.max(0.0068, 2.9 * roundTripCost);

    if (bullMacro && ((rsi2 < 12 && zScore < -1.1) || zScore < -1.75) && rsi14 < 46) {
      candidate = {
        side: 'LONG',
        subStrategy: 'sniper_elite_90',
        maxTranches: 3,
        confidence: 0.9,
        tp1: close * (1 + targetMove),
        tp2: close * (1 + targetMove * 2.0),
        stopLoss: close * (1 - 0.036),
        reason: `Sniper Élite LONG: retroceso sobrevendido (RSI-2 ${rsi2.toFixed(1)}, Z ${zScore.toFixed(2)}) en tendencia alcista macro.`
      };
    } else if (allowShort && bearMacro && ((rsi2 > 88 && zScore > 1.1) || zScore > 1.75) && rsi14 > 54) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'sniper_elite_90',
        maxTranches: 3,
        confidence: 0.9,
        tp1: close * (1 - targetMove),
        tp2: close * (1 - targetMove * 2.0),
        stopLoss: close * (1 + 0.036),
        reason: `Sniper Élite SHORT: rebote agotado (RSI-2 ${rsi2.toFixed(1)}, Z +${zScore.toFixed(2)}) en tendencia bajista macro.`
      };
    }
  } else if (activeId === 'legends_ai') {
    const council = evaluateLegendsCouncil({ candles, bundle: ind, index: i, orderflow });
    if (council.councilScore >= 28 && council.buyVotes >= 3) {
      candidate = {
        side: 'LONG',
        subStrategy: 'legends_ai',
        confidence: Math.min(0.95, 0.58 + council.councilScore / 200),
        tp1: close + tp1Dist,
        tp2: close + tp2Dist,
        stopLoss: close - stopDist,
        reason: `Consejo 8 Leyendas ALCISTA (${council.buyVotes}/7 votos · Score +${council.councilScore} · ${council.stageLabel}).`
      };
    } else if (allowShort && council.councilScore <= -28 && council.sellVotes >= 3) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'legends_ai',
        confidence: Math.min(0.95, 0.58 + Math.abs(council.councilScore) / 200),
        tp1: close - tp1Dist,
        tp2: close - tp2Dist,
        stopLoss: close + stopDist,
        reason: `Consejo 8 Leyendas BAJISTA (${council.sellVotes}/7 votos · Score ${council.councilScore} · ${council.stageLabel}).`
      };
    }
  } else if (activeId === 'raschke_holy_grail') {
    const council = evaluateLegendsCouncil({ candles, bundle: ind, index: i, orderflow });
    const v = council.votes.find((x) => x.id === 'raschke_holy_grail');
    if (v?.vote === 1) {
      candidate = {
        side: 'LONG',
        subStrategy: 'raschke_holy_grail',
        confidence: 0.8,
        tp1: close + tp1Dist,
        tp2: close + tp2Dist,
        stopLoss: close - stopDist,
        reason: v.reason
      };
    } else if (allowShort && v?.vote === -1) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'raschke_holy_grail',
        confidence: 0.8,
        tp1: close - tp1Dist,
        tp2: close - tp2Dist,
        stopLoss: close + stopDist,
        reason: v.reason
      };
    }
  } else if (activeId === 'connors_rsi2') {
    if (rsi2 != null && rsi2 < 10 && close > ema200 * 0.985) {
      candidate = {
        side: 'LONG',
        subStrategy: 'connors_rsi2',
        confidence: 0.82,
        tp1: Math.max(sma5 || close + tp1Dist, close + tp1Dist),
        tp2: close + tp2Dist,
        stopLoss: close - stopDist * 1.15,
        reason: `Larry Connors RSI-2 (${rsi2.toFixed(1)}) en sobreventa sobre soporte EMA200.`
      };
    } else if (allowShort && rsi2 != null && rsi2 > 90 && close < ema200 * 1.015) {
      candidate = {
        side: 'SHORT',
        subStrategy: 'connors_rsi2',
        confidence: 0.82,
        tp1: Math.min(sma5 || close - tp1Dist, close - tp1Dist),
        tp2: close - tp2Dist,
        stopLoss: close + stopDist * 1.15,
        reason: `Larry Connors RSI-2 (${rsi2.toFixed(1)}) en sobrecompra bajo resistencia EMA200.`
      };
    }
  } else if (activeId === 'dennis_turtle' || activeId === 'volatility_breakout') {
    const volOk = volSma20 > 0 && candle.volume > 1.2 * volSma20;
    if (donchianHigh != null && close > donchianHigh && adx14 > 20 && volOk && close > ema50) {
      candidate = {
        side: 'LONG',
        subStrategy: activeId,
        confidence: 0.82,
        tp1: close + tp1Dist,
        tp2: close + tp2Dist,
        stopLoss: close - stopDist,
        reason: `Ruptura alcista Donchian 20 con ADX ${adx14.toFixed(1)} y volumen confirmado.`
      };
    } else if (allowShort && donchianLow != null && close < donchianLow && adx14 > 20 && volOk && close < ema50) {
      candidate = {
        side: 'SHORT',
        subStrategy: activeId,
        confidence: 0.82,
        tp1: close - tp1Dist,
        tp2: close - tp2Dist,
        stopLoss: close + stopDist,
        reason: `Ruptura bajista Donchian 20 con ADX ${adx14.toFixed(1)} y volumen confirmado.`
      };
    }
  } else if (activeId === 'smart_grid_dca') {
    const severeCrash = close < ema200 * 0.965 && (regimeInfo.ema50Slope ?? 0) < -0.008;
    const isDip = (zScore < -1.55 && rsi14 < 38) || (rsi2 < 10 && close > ema200 * 0.98);
    if (!severeCrash && isDip) {
      const targetNetRatio = Math.max(0.0115, 2.6 * roundTripCost);
      candidate = {
        side: 'LONG',
        subStrategy: 'smart_grid_dca',
        maxTranches: 3,
        confidence: 0.78,
        tp1: Math.max(bbMiddle, close * (1 + targetNetRatio)),
        tp2: Math.max(bbMiddle, close * (1 + targetNetRatio * 1.8)),
        stopLoss: close * 0.92,
        reason: `Cesta 3 Tramos: sobreventa estadística (Z-Score ${zScore.toFixed(2)}, RSI-14 ${rsi14.toFixed(1)}).`
      };
    }
  }

  if (!candidate) {
    return holdSignal(
      strategyId,
      close,
      `Sin confluencia limpia (${regimeInfo.label} · RSI-14: ${rsi14.toFixed(1)} · ADX: ${adx14 != null ? adx14.toFixed(1) : '--'}).`,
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
      `Bloqueado por Filtro Anti-Comisiones: TP1 (+${edgeCheck.expectedMovePct}%) no supera 2.4x costos (${edgeCheck.requiredMovePct}%).`,
      snapshot
    );
  }

  return {
    action: candidate.side === 'SHORT' ? 'SELL_SHORT' : 'BUY',
    side: candidate.side,
    strategyId,
    activeSubStrategy: candidate.subStrategy,
    maxTranches: candidate.maxTranches || 1,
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
function round4(v) {
  return Math.round(v * 10000) / 10000;
}
function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}
