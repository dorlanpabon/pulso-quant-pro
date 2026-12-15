/**
 * EL CONSEJO DE LOS 8 MEJORES TRADERS Y QUANTS DEL MUNDO
 * Reglas matemáticas reales, bidireccionales (+1 COMPRA / -1 VENTA / 0 NEUTRAL)
 * y estrictamente causales (sin look-ahead bias).
 */

import { BINANCE_MIN_NOTIONAL_USDT } from './fees.js';

export const LEGENDS_CATALOG = [
  {
    id: 'ptj_200ma',
    trader: 'Paul Tudor Jones',
    strategyName: 'Regla Macro 200-MA & Defensa de Capital',
    weight: 1.35,
    summary: '«Nada bueno pasa debajo de la media de 200». Protege capital y alinea la dirección macro.'
  },
  {
    id: 'elder_triple',
    trader: 'Dr. Alexander Elder',
    strategyName: 'Triple Pantalla (MACD + Estocástico + Elder-Ray)',
    weight: 1.3,
    summary: 'Combina marea MACD, retrocesos de oscilador y fuerza compradora/vendedora Bull/Bear Power.'
  },
  {
    id: 'raschke_holy_grail',
    trader: 'Linda Bradford Raschke',
    strategyName: 'Santo Grial (ADX ≥ 24 + Retroceso a EMA 20)',
    weight: 1.25,
    summary: 'Aprovecha retrocesos orgánicos a la EMA 20 dentro de tendencias fuertes medidas por ADX.'
  },
  {
    id: 'connors_rsi2',
    trader: 'Larry Connors',
    strategyName: 'Francotirador RSI-2 + Media Rápida SMA-5',
    weight: 1.05,
    summary: 'Compra sobreventas extremas (RSI-2 < 10) sobre tendencia alcista o vende euforias (RSI-2 > 90) en bajista.'
  },
  {
    id: 'dennis_turtle',
    trader: 'Richard Dennis (Tortugas)',
    strategyName: 'Ruptura Mecánica Donchian 20/55 + Volatilidad N',
    weight: 1.15,
    summary: 'Rupturas de canales de 20/55 velas con confirmación de volumen y riesgo medido en unidades ATR.'
  },
  {
    id: 'minervini_weinstein_vcp',
    trader: 'Mark Minervini & Stan Weinstein',
    strategyName: 'Etapas 1-4 + Contracción de Volatilidad (VCP Squeeze)',
    weight: 1.2,
    summary: 'Clasifica la etapa estructural (Avance vs Declive) y detecta compresiones Bollinger/Keltner antes del estallido.'
  },
  {
    id: 'simons_stat_arb',
    trader: 'Jim Simons (Renaissance Quant)',
    strategyName: 'VWAP Z-Score + Régimen Hurst + Microestructura Orderbook',
    weight: 1.3,
    summary: 'Adapta dinámicamente entre reversión a la media (Hurst < 0.47) y persistencia con flujo Bid/Ask y Funding.'
  },
  {
    id: 'thorp_kelly',
    trader: 'Ed Thorp',
    strategyName: 'Criterio de Kelly Fraccional (1/4 Kelly) Anti-Ruina',
    weight: 0.0, // Módulo de dimensionamiento y riesgo, no direccional
    summary: 'Calcula matemáticamente el tamaño óptimo de posición y límite duro de riesgo por operación.'
  }
];

/**
 * Criterio de Kelly Fraccional de Ed Thorp (1/4 Kelly) con límite duro anti-ruina.
 */
export function computeFractionalKelly({
  winRatePct = 68,
  payoffRatio = 1.45,
  fraction = 0.25,
  maxRiskPct = 1.8,
  capitalCop = 150000,
  usdtCopRate = 3520,
  stopDistancePct = 1.5
} = {}) {
  const w = Math.max(0.05, Math.min(0.95, Number(winRatePct) / 100));
  const r = Math.max(0.2, Number(payoffRatio) || 1.2);
  const fullKelly = w - (1 - w) / r;
  const fractionalKelly = Math.max(0, fullKelly * fraction);
  const recommendedRiskPct = Math.min(maxRiskPct, Math.max(0.5, fractionalKelly * 100));

  const safeStopPct = Math.max(0.6, Number(stopDistancePct) || 1.5);
  // Tamaño nocional sugerido = (Capital * Riesgo%) / StopDistance%, acotado entre 15% y 45% del capital
  const rawAllocPct = (recommendedRiskPct / safeStopPct) * 100;
  const cappedAllocPct = Math.max(15, Math.min(45, rawAllocPct));

  const suggestedCop = Math.round((capitalCop * cappedAllocPct) / 100);
  const suggestedUsdt = round2(suggestedCop / Math.max(1, usdtCopRate));
  const expectancyR = round4(w * r - (1 - w));

  return {
    fullKellyPct: round2(Math.max(0, fullKelly * 100)),
    fractionalKellyPct: round2(fractionalKelly * 100),
    recommendedRiskPct: round2(recommendedRiskPct),
    allocationPct: round2(cappedAllocPct),
    suggestedCop,
    suggestedUsdt,
    meetsMinNotional: suggestedUsdt >= BINANCE_MIN_NOTIONAL_USDT,
    expectancyR,
    reason:
      expectancyR > 0
        ? `1/4 Kelly positivo (E=+${expectancyR}R): arriesgar ${round2(recommendedRiskPct)}% → tramo de $${suggestedCop.toLocaleString('es-CO')} COP ($${suggestedUsdt} USDT).`
        : `Expectativa ajustada (${expectancyR}R): reducir tamaño al mínimo seguro ($${suggestedCop.toLocaleString('es-CO')} COP).`
  };
}

/**
 * Evalúa el Comité Completo de los 8 Traders Legendarios en el índice `index`.
 */
export function evaluateLegendsCouncil({ candles, bundle, index, orderflow = null, capitalCop = 150000, usdtCopRate = 3520 }) {
  const i = index;
  const c = candles[i];
  const prev = i > 0 ? candles[i - 1] : c;
  const close = c.close;

  const ema20 = bundle.ema20[i];
  const ema50 = bundle.ema50[i];
  const ema200 = bundle.ema200[i];
  const sma150 = bundle.sma150[i];
  const sma200 = bundle.sma200[i];
  const ema200Prev = i >= 10 ? bundle.ema200[i - 10] : ema200;
  const sma150Prev = i >= 10 ? bundle.sma150[i - 10] : sma150;
  const rsi2 = bundle.rsi2[i];
  const rsi14 = bundle.rsi14[i];
  const atr14 = bundle.atr14[i];
  const adx14 = bundle.adx14[i];
  const plusDi = bundle.plusDi[i];
  const minusDi = bundle.minusDi[i];
  const macdHist = bundle.macd.histogram[i];
  const macdHistPrev = i > 0 ? bundle.macd.histogram[i - 1] : macdHist;
  const stochK = bundle.stoch.k[i];
  const stochD = bundle.stoch.d[i];
  const bullP = bundle.elder.bullPower[i];
  const bullPPrev = i > 0 ? bundle.elder.bullPower[i - 1] : bullP;
  const bearP = bundle.elder.bearPower[i];
  const bearPPrev = i > 0 ? bundle.elder.bearPower[i - 1] : bearP;
  const don20H = bundle.donchian20.high[i];
  const don20L = bundle.donchian20.low[i];
  const volSma20 = bundle.volSma20[i] || 1;
  const volRatio = c.volume / Math.max(1e-8, volSma20);
  const squeezeNow = bundle.squeezeOn[i];
  const squeezePrev = i > 0 ? bundle.squeezeOn[i - 1] : false;
  const vwapZ = bundle.vwap48.zScore[i] ?? 0;
  const hurstVal = bundle.hurst[i] ?? 0.5;

  const votes = [];

  // 1. Paul Tudor Jones (200-MA)
  let ptjVote = 0;
  let ptjScore = 0;
  let ptjReason = 'Precio en transición cerca de EMA200.';
  if (ema200 != null) {
    const dist200 = (close - ema200) / ema200;
    const slope200 = ema200Prev ? (ema200 - ema200Prev) / ema200Prev : 0;
    if (close > ema200 && slope200 >= -0.001) {
      ptjVote = 1;
      ptjScore = Math.min(100, Math.round(55 + dist200 * 600));
      ptjReason = `Sobre EMA200 (+${(dist200 * 100).toFixed(2)}%): estructura alcista aprobada.`;
    } else if (close < ema200 && slope200 <= 0.001) {
      ptjVote = -1;
      ptjScore = -Math.min(100, Math.round(55 + Math.abs(dist200) * 600));
      ptjReason = `Bajo EMA200 (${(dist200 * 100).toFixed(2)}%): defensa / sesgo bajista activo.`;
    }
  }
  votes.push({ id: 'ptj_200ma', trader: 'Paul Tudor Jones', vote: ptjVote, score: ptjScore, reason: ptjReason });

  // 2. Dr. Alexander Elder (Triple Pantalla + Elder-Ray)
  let elderVote = 0;
  let elderScore = 0;
  let elderReason = 'Sin alineación clara MACD + Elder-Ray.';
  if (macdHist != null && macdHistPrev != null && stochK != null) {
    const macdRising = macdHist > macdHistPrev;
    const macdFalling = macdHist < macdHistPrev;
    const bearImproving = bearP != null && bearPPrev != null && bearP > bearPPrev;
    const bullWeakening = bullP != null && bullPPrev != null && bullP < bullPPrev;
    if (macdRising && (stochK < 45 || (stochD != null && stochK > stochD)) && bearImproving) {
      elderVote = 1;
      elderScore = stochK < 35 ? 85 : 65;
      elderReason = `MACD subiendo + Bear Power mejorando (Estocástico ${stochK.toFixed(0)}).`;
    } else if (macdFalling && (stochK > 55 || (stochD != null && stochK < stochD)) && bullWeakening) {
      elderVote = -1;
      elderScore = stochK > 65 ? -85 : -65;
      elderReason = `MACD cayendo + Bull Power debilitándose (Estocástico ${stochK.toFixed(0)}).`;
    }
  }
  votes.push({ id: 'elder_triple', trader: 'Dr. Alexander Elder', vote: elderVote, score: elderScore, reason: elderReason });

  // 3. Linda Bradford Raschke (Santo Grial: ADX >= 24 + Pullback EMA20)
  let raschkeVote = 0;
  let raschkeScore = 0;
  let raschkeReason = `ADX ${adx14 != null ? adx14.toFixed(1) : '--'} sin retroceso limpio a EMA20.`;
  if (adx14 != null && adx14 >= 24 && ema20 != null && atr14 != null && atr14 > 0) {
    const touchedFromAbove = Math.abs(c.low - ema20) <= 0.75 * atr14 || Math.abs(prev.low - ema20) <= 0.75 * atr14;
    const touchedFromBelow = Math.abs(c.high - ema20) <= 0.75 * atr14 || Math.abs(prev.high - ema20) <= 0.75 * atr14;
    if (plusDi > minusDi && touchedFromAbove && close >= ema20) {
      raschkeVote = 1;
      raschkeScore = Math.min(95, Math.round(55 + adx14));
      raschkeReason = `Santo Grial Alcista: ADX ${adx14.toFixed(1)} (+DI domina) con rebote exacto en EMA20.`;
    } else if (minusDi > plusDi && touchedFromBelow && close <= ema20) {
      raschkeVote = -1;
      raschkeScore = -Math.min(95, Math.round(55 + adx14));
      raschkeReason = `Santo Grial Bajista: ADX ${adx14.toFixed(1)} (-DI domina) con rechazo exacto en EMA20.`;
    }
  }
  votes.push({ id: 'raschke_holy_grail', trader: 'Linda Raschke', vote: raschkeVote, score: raschkeScore, reason: raschkeReason });

  // 4. Larry Connors (RSI-2 Extremo + Tendencia 200)
  let connorsVote = 0;
  let connorsScore = 0;
  let connorsReason = `RSI-2 neutral (${rsi2 != null ? rsi2.toFixed(1) : '--'}).`;
  if (rsi2 != null && ema200 != null) {
    if (rsi2 < 10 && close > ema200 * 0.985) {
      connorsVote = 1;
      connorsScore = rsi2 < 5 ? 90 : 72;
      connorsReason = `RSI-2 en sobreventa extrema (${rsi2.toFixed(1)}) dentro de soporte macro: rebote a SMA5.`;
    } else if (rsi2 > 90 && close < ema200 * 1.015) {
      connorsVote = -1;
      connorsScore = rsi2 > 95 ? -90 : -72;
      connorsReason = `RSI-2 en sobrecompra extrema (${rsi2.toFixed(1)}) bajo resistencia macro: corrección a SMA5.`;
    }
  }
  votes.push({ id: 'connors_rsi2', trader: 'Larry Connors', vote: connorsVote, score: connorsScore, reason: connorsReason });

  // 5. Richard Dennis (Sistema Tortuga — Donchian 20)
  let turtleVote = 0;
  let turtleScore = 0;
  let turtleReason = 'Sin ruptura de canal Donchian 20.';
  if (don20H != null && don20L != null) {
    if (close > don20H && volRatio >= 1.1) {
      turtleVote = 1;
      turtleScore = volRatio > 1.4 ? 90 : 75;
      turtleReason = `Ruptura alcista Donchian 20 con volumen ${volRatio.toFixed(2)}x.`;
    } else if (close < don20L && volRatio >= 1.1) {
      turtleVote = -1;
      turtleScore = volRatio > 1.4 ? -90 : -75;
      turtleReason = `Ruptura bajista Donchian 20 con volumen ${volRatio.toFixed(2)}x.`;
    }
  }
  votes.push({ id: 'dennis_turtle', trader: 'Richard Dennis', vote: turtleVote, score: turtleScore, reason: turtleReason });

  // 6. Stan Weinstein & Mark Minervini (Etapas 1-4 + VCP Squeeze)
  let stage = 1;
  let stageLabel = 'Etapa 1: Acumulación / Base';
  let mwVote = 0;
  let mwScore = 0;
  const refMa = sma150 ?? ema200;
  const refMaPrev = sma150Prev ?? ema200Prev;
  const maRising = refMa != null && refMaPrev != null && refMa > refMaPrev;
  const maFalling = refMa != null && refMaPrev != null && refMa < refMaPrev;
  const squeezeRelease = squeezePrev && !squeezeNow;

  if (refMa != null && ema50 != null) {
    if (close > refMa && ema50 > refMa && maRising) {
      stage = 2;
      stageLabel = 'Etapa 2: Avance Alcista';
      mwVote = 1;
      mwScore = squeezeRelease || volRatio > 1.25 ? 88 : 62;
    } else if (close < refMa && ema50 < refMa && maFalling) {
      stage = 4;
      stageLabel = 'Etapa 4: Declive Bajista';
      mwVote = -1;
      mwScore = squeezeRelease || volRatio > 1.25 ? -88 : -62;
    } else if (close < ema50 && close > refMa) {
      stage = 3;
      stageLabel = 'Etapa 3: Distribución / Techo';
      mwVote = -1;
      mwScore = -40;
    }
  }
  const mwReason = `${stageLabel}${squeezeNow ? ' · Compresión VCP activa' : squeezeRelease ? ' · ¡Estallido VCP!' : ''}.`;
  votes.push({ id: 'minervini_weinstein_vcp', trader: 'Minervini & Weinstein', vote: mwVote, score: mwScore, reason: mwReason });

  // 7. Jim Simons (Quant Stat-Arb: VWAP Z-Score + Hurst + Orderbook Imbalance + Funding)
  let simonsVote = 0;
  let simonsScore = 0;
  const obImb = orderflow?.orderbookImbalance ?? 0; // -1..+1
  const funding = orderflow?.fundingRate ?? 0;
  let simonsReason = `Hurst ${hurstVal.toFixed(2)} | VWAP Z ${vwapZ.toFixed(2)} sin anomalía fuerte.`;

  if (hurstVal < 0.47) {
    // Régimen de reversión a la media
    if (vwapZ < -1.85) {
      simonsVote = 1;
      simonsScore = Math.min(92, Math.round(55 + Math.abs(vwapZ) * 16 + obImb * 15));
      simonsReason = `Reversión estadística (H=${hurstVal.toFixed(2)}, VWAP Z=${vwapZ.toFixed(2)}): desvío extremo alcista.`;
    } else if (vwapZ > 1.85) {
      simonsVote = -1;
      simonsScore = -Math.min(92, Math.round(55 + Math.abs(vwapZ) * 16 - obImb * 15));
      simonsReason = `Reversión estadística (H=${hurstVal.toFixed(2)}, VWAP Z=+${vwapZ.toFixed(2)}): desvío extremo bajista.`;
    }
  } else {
    // Régimen tendencial / microestructura
    const flowBias = (vwapZ > 0.6 ? 1 : vwapZ < -0.6 ? -1 : 0) + (obImb > 0.2 ? 0.5 : obImb < -0.2 ? -0.5 : 0);
    // Funding extremo positivo suele favorecer correcciones; negativo extremo favorece short-squeeze
    const fundingAdj = funding > 0.0005 ? -0.4 : funding < -0.0003 ? 0.4 : 0;
    const totalQuant = flowBias + fundingAdj;
    if (totalQuant >= 0.9) {
      simonsVote = 1;
      simonsScore = 70;
      simonsReason = `Persistencia Quant (H=${hurstVal.toFixed(2)}, Flujo Bid/Ask ${(obImb * 100).toFixed(0)}%): impulso alcista.`;
    } else if (totalQuant <= -0.9) {
      simonsVote = -1;
      simonsScore = -70;
      simonsReason = `Persistencia Quant (H=${hurstVal.toFixed(2)}, Flujo Bid/Ask ${(obImb * 100).toFixed(0)}%): presión bajista.`;
    }
  }
  votes.push({ id: 'simons_stat_arb', trader: 'Jim Simons (Quant)', vote: simonsVote, score: simonsScore, reason: simonsReason });

  // Consenso ponderado Multi-Pod (-100 .. +100):
  // En tendencia (ADX>=22, Hurst>=0.52 o Etapa 2/4), el Pod Tendencial lidera y los osciladores contra-tendencia no cancelan la señal.
  const isTrendRegime = (adx14 != null && adx14 >= 22) || hurstVal >= 0.52 || stage === 2 || stage === 4;
  const activePod = isTrendRegime ? 'POD_TENDENCIAL' : 'POD_REVERSION_RANGO';
  const trendIds = new Set(['ptj_200ma', 'elder_triple', 'raschke_holy_grail', 'dennis_turtle', 'minervini_weinstein_vcp']);
  const revIds = new Set(['connors_rsi2', 'simons_stat_arb', 'elder_triple']);

  let weightedSum = 0;
  let totalWeight = 0;
  let buyVotes = 0;
  let sellVotes = 0;
  for (const v of votes) {
    const meta = LEGENDS_CATALOG.find((m) => m.id === v.id);
    let w = meta?.weight || 0;
    if (w <= 0) continue;

    if (isTrendRegime) {
      if (trendIds.has(v.id)) w *= 1.6;
      else if (ptjVote !== 0 && v.vote !== 0 && v.vote !== ptjVote) w *= 0.2; // evita cancelación contra-tendencia
    } else {
      if (revIds.has(v.id)) w *= 1.6;
      else w *= 0.35;
    }

    weightedSum += v.score * w;
    totalWeight += w;
    if (v.vote > 0) buyVotes += 1;
    if (v.vote < 0) sellVotes += 1;
  }
  const councilScore = totalWeight > 0 ? Math.round(Math.max(-100, Math.min(100, weightedSum / totalWeight))) : 0;

  // 8. Ed Thorp (1/4 Kelly)
  const stopDistPct = atr14 && close > 0 ? Math.max(0.8, ((1.45 * atr14) / close) * 100) : 1.5;
  const estWinRate = Math.min(82, Math.max(52, 56 + Math.abs(councilScore) * 0.32));
  const kelly = computeFractionalKelly({
    winRatePct: estWinRate,
    payoffRatio: 1.5,
    fraction: 0.25,
    maxRiskPct: 1.8,
    capitalCop,
    usdtCopRate,
    stopDistancePct: stopDistPct
  });
  votes.push({
    id: 'thorp_kelly',
    trader: 'Ed Thorp (1/4 Kelly)',
    vote: 0,
    score: Math.round(kelly.allocationPct),
    reason: kelly.reason
  });

  const consensusDirection = councilScore >= 18 ? 'BUY' : councilScore <= -18 ? 'SELL' : 'HOLD';

  return {
    councilScore,
    activePod,
    consensusDirection,
    buyVotes,
    sellVotes,
    neutralVotes: 7 - buyVotes - sellVotes,
    stage,
    stageLabel,
    squeezeOn: Boolean(squeezeNow),
    hurst: round2(hurstVal),
    vwapZ: round2(vwapZ),
    kelly,
    votes
  };
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
function round4(v) {
  return Math.round(v * 10000) / 10000;
}
