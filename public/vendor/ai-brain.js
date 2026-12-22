/**
 * CEREBRO IA DUAL:
 * 1) Clasificador Machine Learning Walk-Forward Online (Regresión Logística L2 sin look-ahead bias).
 * 2) Matriz Multi-Temporalidad 5m / 15m / 30m / 1h con Confluencia + TP1 Parcial (60% + Break-Even).
 * 3) Analista Ejecutivo Google Gemini (`gemini-3.8-flash` vía SDK oficial `@google/genai` Interactions API).
 */

import { computeIndicatorBundle } from './indicators.js';
import { evaluateLegendsCouncil, computeFractionalKelly } from './legends.js';
import { passesFeeEdgeGate, evaluateStrategyAt, getHigherTimeframeBias } from './strategies.js';
import { certifySymbolTimeframe } from './backtest.js';

export const TIMEFRAMES = ['5m', '15m', '30m', '1h'];
export const TF_WEIGHTS = { '1h': 0.34, '30m': 0.26, '15m': 0.22, '5m': 0.18 };

const FEATURE_NAMES = [
  'Sesgo EMA200 (PTJ)',
  'Pendiente MACD (Elder)',
  'RSI-2 Extremo (Connors)',
  'Z-Score VWAP (Simons)',
  'Fuerza ADX Direccional (Raschke)',
  'Volumen Relativo (VCP)',
  'Posición Bollinger %B',
  'Estocástico %K'
];

function extractFeatureVector(candles, bundle, i) {
  const close = candles[i].close;
  const ema200 = bundle.ema200[i] || close;
  const atr14 = bundle.atr14[i] || close * 0.01;
  const macdH = bundle.macd.histogram[i] ?? 0;
  const macdHPrev = i > 0 ? bundle.macd.histogram[i - 1] ?? 0 : 0;
  const rsi2 = bundle.rsi2[i] ?? 50;
  const vwapZ = bundle.vwap48.zScore[i] ?? 0;
  const adx14 = bundle.adx14[i] ?? 20;
  const plusDi = bundle.plusDi[i] ?? 20;
  const minusDi = bundle.minusDi[i] ?? 20;
  const volSma20 = bundle.volSma20[i] || 1;
  const pctB = bundle.bb.percentB[i] ?? 0.5;
  const stochK = bundle.stoch.k[i] ?? 50;

  const dist200 = clamp(((close - ema200) / Math.max(1e-8, ema200)) * 20, -3, 3);
  const macdSlope = clamp(((macdH - macdHPrev) / Math.max(1e-8, atr14)) * 3, -3, 3);
  const rsi2Norm = clamp((50 - rsi2) / 25, -2, 2); // positivo en sobreventa, negativo en sobrecompra
  const vwapZClamped = clamp(vwapZ, -3, 3);
  const dirAdx = clamp(((plusDi - minusDi) / 40) * (adx14 / 30), -3, 3);
  const volNorm = clamp(candles[i].volume / Math.max(1e-8, volSma20) - 1, -1, 3);
  const pctBNorm = clamp((pctB - 0.5) * 2, -2.5, 2.5);
  const stochNorm = clamp((stochK - 50) / 25, -2, 2);

  return [dist200, macdSlope, rsi2Norm, vwapZClamped, dirAdx, volNorm, pctBNorm, stochNorm];
}

function sigmoid(z) {
  const cz = clamp(z, -20, 20);
  return 1 / (1 + Math.exp(-cz));
}

/**
 * Entrena una Regresión Logística L2 estrictamente sobre velas cerradas previas `[start..evalIndex-horizon]`
 * sin ningún sesgo de futuro, evalúa precisión Out-of-Sample y predice `probLong` y `probShort` en `evalIndex`.
 */
export function trainAndPredictWalkForwardML({ candles, bundle = null, evalIndex = null, horizon = 8 }) {
  const ind = bundle || computeIndicatorBundle(candles);
  const targetIdx = evalIndex ?? candles.length - 1;
  const startIdx = Math.min(200, Math.max(50, candles.length - 120));

  if (!candles || targetIdx < startIdx + horizon + 25) {
    return {
      probLong: 0.5,
      probShort: 0.5,
      mlAction: 'HOLD',
      convictionPct: 50,
      oosAccuracyPct: 50,
      samplesUsed: 0,
      topDrivers: []
    };
  }

  const X = [];
  const y = [];

  for (let i = startIdx; i <= targetIdx - horizon; i++) {
    const atr = ind.atr14[i];
    if (!atr || atr <= 0) continue;
    const entry = candles[i].close;
    const upTarget = entry + 0.95 * atr;
    const dnTarget = entry - 0.95 * atr;

    let label = null;
    for (let k = 1; k <= horizon; k++) {
      const bar = candles[i + k];
      if (bar.high >= upTarget && bar.low > dnTarget) {
        label = 1;
        break;
      }
      if (bar.low <= dnTarget && bar.high < upTarget) {
        label = 0;
        break;
      }
    }
    if (label === null) {
      label = candles[i + horizon].close >= entry ? 1 : 0;
    }
    X.push(extractFeatureVector(candles, ind, i));
    y.push(label);
  }

  if (X.length < 20) {
    return {
      probLong: 0.5,
      probShort: 0.5,
      mlAction: 'HOLD',
      convictionPct: 50,
      oosAccuracyPct: 50,
      samplesUsed: X.length,
      topDrivers: []
    };
  }

  // Split temporal estricto: 70% entrenamiento, 30% validación Out-of-Sample
  const split = Math.floor(X.length * 0.7);
  const nFeat = X[0].length;
  const weights = new Array(nFeat).fill(0);
  let bias = 0;

  const lr = 0.08;
  const l2 = 0.06;
  const epochs = 70;

  for (let ep = 0; ep < epochs; ep++) {
    const gradW = new Array(nFeat).fill(0);
    let gradB = 0;
    for (let s = 0; s < split; s++) {
      const xs = X[s];
      let z = bias;
      for (let f = 0; f < nFeat; f++) z += weights[f] * xs[f];
      const err = sigmoid(z) - y[s];
      gradB += err;
      for (let f = 0; f < nFeat; f++) gradW[f] += err * xs[f];
    }
    const invN = 1 / split;
    bias -= lr * gradB * invN;
    for (let f = 0; f < nFeat; f++) {
      weights[f] -= lr * (gradW[f] * invN + l2 * weights[f]);
    }
  }

  // Precisión Out-of-Sample en el último 30% no visto
  let oosCorrect = 0;
  const oosTotal = X.length - split;
  for (let s = split; s < X.length; s++) {
    let z = bias;
    for (let f = 0; f < nFeat; f++) z += weights[f] * X[s][f];
    const pred = sigmoid(z) >= 0.5 ? 1 : 0;
    if (pred === y[s]) oosCorrect += 1;
  }
  const oosAccuracyPct = oosTotal > 0 ? round2((oosCorrect / oosTotal) * 100) : 50;

  // Predicción en la vela actual
  const xNow = extractFeatureVector(candles, ind, targetIdx);
  let zNow = bias;
  const contributions = [];
  for (let f = 0; f < nFeat; f++) {
    const c = weights[f] * xNow[f];
    zNow += c;
    contributions.push({ feature: FEATURE_NAMES[f], impact: round4(c) });
  }

  const probLong = round4(sigmoid(zNow));
  const probShort = round4(1 - probLong);
  const mlAction = probLong >= 0.57 ? 'BUY' : probShort >= 0.57 ? 'SELL' : 'HOLD';
  const convictionPct = round2(Math.max(probLong, probShort) * 100);

  contributions.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));

  return {
    probLong,
    probShort,
    mlAction,
    convictionPct,
    oosAccuracyPct,
    samplesUsed: X.length,
    topDrivers: contributions.slice(0, 3)
  };
}

/**
 * Evalúa simultáneamente las 4 temporalidades pedidas (`5m`, `15m`, `30m`, `1h`)
 * integrando Consejo de los 8 Traders + ML Walk-Forward + Filtro Anti-Comisiones + TP1/TP2/SL.
 */
export function evaluateMultiTimeframeMatrix({
  symbol,
  klinesByTf,
  orderflow = null,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  capitalCop = 150000,
  usdtCopRate = 3520,
  executionTf = '15m'
}) {
  const timeframes = {};
  let weightedScore = 0;
  let weightedProbLong = 0;
  let weightSum = 0;
  let buyTfs = 0;
  let sellTfs = 0;

  let latestCouncil = null;
  let latestMl = null;
  let execBundle = null;
  let execCandles = null;
  const certifications = [];

  const htf1hCandles = klinesByTf?.['1h'] || null;
  const htf1hBundle = Array.isArray(htf1hCandles) && htf1hCandles.length >= 60 ? computeIndicatorBundle(htf1hCandles) : null;

  for (const tf of TIMEFRAMES) {
    const candles = klinesByTf?.[tf];
    if (!candles || candles.length < 60) {
      timeframes[tf] = {
        tf,
        action: 'HOLD',
        label: 'SIN DATOS',
        councilScore: 0,
        probLongPct: 50,
        probShortPct: 50,
        rsi14: null,
        adx14: null,
        stageLabel: 'Cargando',
        certification: { certified: false, historicalWinRatePct: 0, profitFactor: 0 }
      };
      continue;
    }

    const bundle = computeIndicatorBundle(candles);
    const rawLastIdx = candles.length - 1;
    // Disciplina institucional de vela cerrada: si la última vela aún está en formación en vivo (closeTime > Date.now()),
    // evaluar el gatillo sobre la última vela 100% cerrada para eliminar entradas falsas por mechas intra-vela.
    const nowMs = Date.now();
    const isFormingLiveBar =
      rawLastIdx >= 65 &&
      typeof candles[rawLastIdx].closeTime === 'number' &&
      candles[rawLastIdx].closeTime > nowMs + 1500;
    const lastIdx = isFormingLiveBar ? rawLastIdx - 1 : rawLastIdx;
    const barTs = candles[lastIdx].closeTime ?? candles[lastIdx].openTime;
    const htfForThisTf = tf === '1h' ? null : htf1hCandles;
    const htfBias = tf === '1h' || !htf1hBundle ? 'NEUTRAL' : getHigherTimeframeBias(htf1hCandles, htf1hBundle, barTs);
    const council = evaluateLegendsCouncil({
      candles,
      bundle,
      index: lastIdx,
      orderflow,
      capitalCop,
      usdtCopRate
    });
    const ml = trainAndPredictWalkForwardML({ candles, bundle, evalIndex: lastIdx });
    const cert = certifySymbolTimeframe({
      candles,
      htfCandles: htfForThisTf,
      symbol,
      interval: tf,
      capitalCop,
      usdtCopRate,
      feeRate,
      slippageRate,
      allowShort: true
    });
    const sniperSig = evaluateStrategyAt({
      strategyId: cert.recommendedStrategyId || 'raschke_holy_grail',
      candles,
      bundle,
      index: lastIdx,
      feeRate,
      slippageRate,
      allowShort: true,
      htfBias
    });
    certifications.push({
      tf,
      ...cert,
      activeSignal: sniperSig.action === 'BUY' || sniperSig.action === 'SELL_SHORT' ? sniperSig : null
    });

    // Combinar score del Consejo Multi-Pod (-100..+100) + IA Logística (-100..+100)
    const mlScore = (ml.probLong - 0.5) * 200;
    const combinedScore = Math.round(council.councilScore * 0.72 + mlScore * 0.28);

    let action = 'HOLD';
    let label = 'ESPERAR';
    if (combinedScore >= 32) {
      action = 'BUY';
      label = 'COMPRA FUERTE';
      buyTfs += 1;
    } else if (combinedScore >= 14) {
      action = 'BUY';
      label = 'COMPRA';
      buyTfs += 1;
    } else if (combinedScore <= -32) {
      action = 'SELL';
      label = 'VENTA FUERTE';
      sellTfs += 1;
    } else if (combinedScore <= -14) {
      action = 'SELL';
      label = 'VENTA';
      sellTfs += 1;
    }

    const w = TF_WEIGHTS[tf] || 0.25;
    weightedScore += combinedScore * w;
    weightedProbLong += ml.probLong * w;
    weightSum += w;

    const close = candles[lastIdx].close;
    const atr = bundle.atr14[lastIdx] || close * 0.01;
    const levels = buildTradeLevels({
      direction: action === 'SELL' ? 'SHORT' : 'LONG',
      entryPrice: close,
      atr,
      feeRate,
      slippageRate
    });

    timeframes[tf] = {
      tf,
      action,
      label,
      combinedScore,
      councilScore: council.councilScore,
      probLongPct: round2(ml.probLong * 100),
      probShortPct: round2(ml.probShort * 100),
      oosAccuracyPct: ml.oosAccuracyPct,
      rsi14: safeRound(bundle.rsi14[lastIdx], 1),
      adx14: safeRound(bundle.adx14[lastIdx], 1),
      stage: council.stage,
      stageLabel: council.stageLabel,
      close,
      tp1: levels.tp1,
      tp2: levels.tp2,
      stopLoss: levels.stopLoss,
      certification: cert,
      sniperAction: sniperSig.action
    };

    if (tf === executionTf || !latestCouncil) {
      latestCouncil = council;
      latestMl = ml;
      execBundle = bundle;
      execCandles = candles;
    }
  }

  const masterScore = weightSum > 0 ? Math.round(weightedScore / weightSum) : 0;
  const masterProbLong = weightSum > 0 ? weightedProbLong / weightSum : 0.5;
  const masterProbShort = 1 - masterProbLong;

  let masterAction = 'HOLD';
  let direction = 'FLAT';
  let signalLabel = 'ESPERAR (SIN CONFLUENCIA)';
  let confluenceCount = 0;

  if ((masterScore >= 15 && buyTfs >= 2 && sellTfs <= 1) || (buyTfs >= 3 && masterScore >= 10)) {
    masterAction = 'BUY';
    direction = 'LONG';
    confluenceCount = buyTfs;
    signalLabel = buyTfs >= 3 || masterScore >= 34 ? 'COMPRA FUERTE (LONG)' : 'COMPRA (LONG)';
  } else if ((masterScore <= -15 && sellTfs >= 2 && buyTfs <= 1) || (sellTfs >= 3 && masterScore <= -10)) {
    masterAction = 'SELL';
    direction = 'SHORT';
    confluenceCount = sellTfs;
    signalLabel = sellTfs >= 3 || masterScore <= -34 ? 'VENTA FUERTE (SHORT)' : 'VENTA (SHORT)';
  } else {
    confluenceCount = Math.max(buyTfs, sellTfs);
  }

  const refPrice = execCandles ? execCandles[execCandles.length - 1].close : 0;
  const refAtr = execBundle ? execBundle.atr14[execBundle.atr14.length - 1] || refPrice * 0.01 : refPrice * 0.01;
  // Elegir la mejor certificación Walk-Forward v5 (esperanza positiva + PF >= 1.30) priorizando 15m -> 30m -> 1h -> 5m
  const tfPriority = { '15m': 4, '30m': 3, '1h': 2, '5m': 1 };
  const sortedCerts = [...certifications].sort((a, b) => {
    if (Number(b.certified) !== Number(a.certified)) return Number(b.certified) - Number(a.certified);
    if (Boolean(b.activeSignal) !== Boolean(a.activeSignal)) return Number(Boolean(b.activeSignal)) - Number(Boolean(a.activeSignal));
    if (b.profitFactor !== a.profitFactor) return (b.profitFactor || 0) - (a.profitFactor || 0);
    return (tfPriority[b.tf] || 0) - (tfPriority[a.tf] || 0);
  });
  const bestCertification = sortedCerts[0] || {
    tf: executionTf,
    certified: false,
    recommendedStrategyId: 'raschke_holy_grail',
    recommendedShortName: 'Raschke Santo Grial v5',
    historicalWinRatePct: 0,
    oosWinRatePct: 0,
    profitFactor: 0,
    payoffRatio: 0,
    netReturnPct: 0,
    totalTrades: 0,
    activeSignal: null
  };

  // Si existe una señal directa de estrategia certificada (>= 80% WR), priorizarla
  let antiChaseBlocked = false;
  let levels;
  if (bestCertification.certified && bestCertification.activeSignal) {
    const s = bestCertification.activeSignal;
    const candDir = s.action === 'SELL_SHORT' ? 'SHORT' : 'LONG';
    const sigRisk = Math.max(1e-8, Math.abs((s.entryPrice || refPrice) - s.stopLoss));
    const lateChase =
      candDir === 'LONG'
        ? refPrice > (s.entryPrice || refPrice) + 0.35 * sigRisk || refPrice <= s.stopLoss
        : refPrice < (s.entryPrice || refPrice) - 0.35 * sigRisk || refPrice >= s.stopLoss;

    if (lateChase) {
      antiChaseBlocked = true;
      masterAction = 'HOLD';
      direction = 'FLAT';
      signalLabel = 'ESPERANDO ENTRADA LIMPIA (ANTI-PERSECUCIÓN)';
      levels = buildTradeLevels({ direction: candDir, entryPrice: refPrice, atr: refAtr, feeRate, slippageRate });
    } else {
      masterAction = candDir === 'SHORT' ? 'SELL' : 'BUY';
      direction = candDir;
      signalLabel =
        direction === 'LONG'
          ? `COMPRA ASIMÉTRICA ${bestCertification.historicalWinRatePct}% WR`
          : `VENTA ASIMÉTRICA ${bestCertification.historicalWinRatePct}% WR`;
      const rt = 2 * feeRate + 2 * slippageRate;
      levels = {
        tp1: s.tp1,
        tp2: s.tp2,
        stopLoss: s.stopLoss,
        breakEvenLockPrice: round6(direction === 'SHORT' ? refPrice * (1 - rt - 0.0005) : refPrice * (1 + rt + 0.0005))
      };
    }
  } else {
    // Filtro Anti-Persecución sobre señal MTF general
    const execLast = execBundle ? execBundle.closes.length - 1 : -1;
    const execRsi14 = execLast >= 0 ? execBundle.rsi14[execLast] : 50;
    const execZ = execLast >= 0 ? execBundle.bb.zScore[execLast] ?? 0 : 0;

    if (masterAction === 'SELL' && (execRsi14 < 42 || execZ < -0.9)) {
      antiChaseBlocked = true;
      masterAction = 'HOLD';
      direction = 'FLAT';
      signalLabel = 'ESPERANDO REBOTE (ANTI-PISO)';
    } else if (masterAction === 'BUY' && (execRsi14 > 58 || execZ > 0.9)) {
      antiChaseBlocked = true;
      masterAction = 'HOLD';
      direction = 'FLAT';
      signalLabel = 'ESPERANDO RETROCESO (ANTI-TECHO)';
    }

    levels = buildTradeLevels({
      direction: direction === 'SHORT' ? 'SHORT' : 'LONG',
      entryPrice: refPrice,
      atr: refAtr,
      feeRate,
      slippageRate
    });
  }

  // Verificación obligatoria de Filtro Anti-Comisiones sobre TP1
  const edgeGate = passesFeeEdgeGate({
    entryPrice: refPrice,
    takeProfit: direction === 'SHORT' ? refPrice + Math.abs(refPrice - levels.tp1) : levels.tp1,
    feeRate,
    slippageRate,
    minEdgeMultiplier: 2.4
  });

  let feeBlocked = false;
  if (masterAction !== 'HOLD' && !edgeGate.passed) {
    feeBlocked = true;
    masterAction = 'HOLD';
    direction = 'FLAT';
    signalLabel = 'BLOQUEADO POR COMISIONES';
  }

  const confidencePct = round2(
    Math.min(
      95,
      Math.max(
        52,
        54 + Math.min(26, Math.abs(masterScore) * 0.55) + confluenceCount * 4.5 + Math.abs(masterProbLong - 0.5) * 30
      )
    )
  );

  const stopDistPct = refPrice > 0 ? (Math.abs(refPrice - levels.stopLoss) / refPrice) * 100 : 1.5;
  const kelly = computeFractionalKelly({
    winRatePct: Math.min(84, Math.max(54, confidencePct)),
    payoffRatio: 1.55,
    fraction: 0.25,
    maxRiskPct: 1.8,
    capitalCop,
    usdtCopRate,
    stopDistancePct: stopDistPct
  });

  const summarySpanish = feeBlocked
    ? `Señal detectada pero bloqueada: TP1 (+${edgeGate.expectedMovePct}%) no supera 2.4x costos (${edgeGate.requiredMovePct}%).`
    : antiChaseBlocked
      ? `Filtro Anti-Persecución activo: precio extendido; esperando rebote/retroceso limpio para mantener ≥80% de acierto.`
      : masterAction === 'BUY'
        ? `${bestCertification.certified ? `CERTIFICADA ${bestCertification.historicalWinRatePct}% WR · ` : ''}${confluenceCount}/4 temporalidades alcistas · IA ${confidencePct}%. TP1 cierra 75% y bloquea Break-Even.`
        : masterAction === 'SELL'
          ? `${bestCertification.certified ? `CERTIFICADA ${bestCertification.historicalWinRatePct}% WR · ` : ''}${confluenceCount}/4 temporalidades bajistas · IA ${confidencePct}%. TP1 cierra 75% y bloquea Break-Even.`
          : `Esperando zona Sniper de alta probabilidad (${buyTfs} compra / ${sellTfs} venta · Certificación ${bestCertification.historicalWinRatePct}% WR).`;

  return {
    symbol,
    evaluatedAt: new Date().toISOString(),
    executionTf,
    masterAction,
    direction,
    signalLabel,
    masterScore,
    confidencePct,
    confluenceCount,
    buyTfs,
    sellTfs,
    feeBlocked,
    antiChaseBlocked,
    bestCertification,
    timeframes,
    legendsCouncil: latestCouncil,
    mlPrediction: latestMl,
    tradePlan: {
      entryPrice: round6(refPrice),
      tp1: levels.tp1,
      tp2: levels.tp2,
      stopLoss: levels.stopLoss,
      breakEvenLockPrice: levels.breakEvenLockPrice,
      expectedTp1Pct: edgeGate.expectedMovePct,
      roundTripCostPct: edgeGate.roundTripCostPct,
      kellyCop: kelly.suggestedCop,
      kellyUsdt: kelly.suggestedUsdt,
      riskPct: kelly.recommendedRiskPct
    },
    summarySpanish
  };
}

export function buildTradeLevels({ direction = 'LONG', entryPrice, atr, feeRate = 0.00075, slippageRate = 0.0003 }) {
  const roundTrip = 2 * feeRate + 2 * slippageRate;
  const minStopDist = entryPrice * 0.01;
  const stopDist = Math.max(minStopDist, 1.55 * atr);
  const tp1Dist = Math.max(stopDist * 1.35, entryPrice * (2.8 * roundTrip));
  const tp2Dist = Math.max(stopDist * 3.4, tp1Dist * 2.4);

  if (direction === 'SHORT') {
    return {
      stopLoss: round6(entryPrice + stopDist),
      tp1: round6(entryPrice - tp1Dist),
      tp2: round6(entryPrice - tp2Dist),
      breakEvenLockPrice: round6(entryPrice * (1 - roundTrip - 0.0005))
    };
  }
  return {
    stopLoss: round6(entryPrice - stopDist),
    tp1: round6(entryPrice + tp1Dist),
    tp2: round6(entryPrice + tp2Dist),
    breakEvenLockPrice: round6(entryPrice * (1 + roundTrip + 0.0005))
  };
}

/**
 * Tesis Ejecutiva IA: usa Google Gemini (`gemini-3.8-flash` con `@google/genai` Interactions API)
 * si existe `geminiApiKey`; si no, usa el sintetizador cuantitativo ML local sin fallar nunca.
 */
export async function generateExecutiveAiThesis({ mtfDecision, colombiaContext = null, geminiApiKey = '' }) {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  const envKey = isNode ? process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '' : '';
  const effectiveKey = geminiApiKey || envKey;

  if (effectiveKey && isNode) {
    try {
      const dynamicImport = new Function('m', 'return import(m)');
      const { GoogleGenAI } = await dynamicImport('@google/genai');
      const ai = new GoogleGenAI({ apiKey: effectiveKey });
      const prompt = [
        'Eres el Director Cuantitativo de Riesgo de Pulso Quant Pro (Binance Colombia).',
        'Analiza estrictamente estos datos reales multi-temporalidad (5m, 15m, 30m, 1h), votos de los 8 traders legendarios y predicción ML.',
        'Sé 100% honesto y riguroso: nunca prometas ganancias garantizadas; recomienda COMPRA (LONG), VENTA (SHORT) o ESPERAR con plan exacto TP1/TP2/SL.',
        JSON.stringify({ mtfDecision, colombiaContext })
      ].join('\n');

      const interaction = await ai.interactions.create({
        model: 'gemini-3.8-flash',
        store: false,
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              headline: { type: 'string' },
              action: { type: 'string' },
              convictionPct: { type: 'number' },
              timeframeAlignment: { type: 'string' },
              keyDrivers: { type: 'array', items: { type: 'string' } },
              riskWarnings: { type: 'array', items: { type: 'string' } },
              executionPlan: { type: 'string' }
            },
            required: ['headline', 'action', 'convictionPct', 'timeframeAlignment', 'keyDrivers', 'riskWarnings', 'executionPlan']
          }
        }
      });

      const parsed = JSON.parse(interaction.output_text || '{}');
      return {
        source: 'GEMINI_3_8_FLASH',
        model: 'gemini-3.8-flash',
        generatedAt: new Date().toISOString(),
        ...parsed
      };
    } catch (err) {
      return buildLocalQuantThesis(mtfDecision, colombiaContext, `Fallback ML local (Gemini no disponible: ${err.message})`);
    }
  }

  return buildLocalQuantThesis(mtfDecision, colombiaContext, 'Motor ML Walk-Forward Local (configura GEMINI_API_KEY para activar Gemini 3.8 Flash)');
}

function buildLocalQuantThesis(mtf, colombia, note) {
  const votes = mtf.legendsCouncil?.votes || [];
  const activeDrivers = votes
    .filter((v) => v.vote !== 0)
    .slice(0, 4)
    .map((v) => `${v.trader}: ${v.reason}`);

  if (activeDrivers.length === 0) {
    activeDrivers.push('La mayoría de los 8 traders legendarios están en neutral esperando ruptura o retroceso limpio.');
  }
  if (mtf.mlPrediction?.topDrivers?.length) {
    activeDrivers.push(
      `ML Walk-Forward (Precisión OOS ${mtf.mlPrediction.oosAccuracyPct}%): factor dominante ${mtf.mlPrediction.topDrivers[0].feature}.`
    );
  }

  const tfSummary = TIMEFRAMES.map((tf) => `${tf}: ${mtf.timeframes?.[tf]?.label || '--'}`).join(' · ');
  const tp = mtf.tradePlan || {};

  return {
    source: 'LOCAL_QUANT_ML',
    model: 'walk-forward-logistic-l2',
    note,
    generatedAt: new Date().toISOString(),
    headline: `${mtf.symbol}: ${mtf.signalLabel} (${mtf.confluenceCount}/4 temporalidades · Confianza ${mtf.confidencePct}%)`,
    action: mtf.masterAction,
    convictionPct: mtf.confidencePct,
    timeframeAlignment: tfSummary,
    keyDrivers: activeDrivers,
    riskWarnings: [
      `Respeta el Stop-Loss duro en $${tp.stopLoss} y el tamaño 1/4 Kelly de Ed Thorp ($${Math.round(tp.kellyCop || 0).toLocaleString('es-CO')} COP).`,
      colombia?.fxAdvice || 'Verifica la prima USDTCOP antes de convertir pesos colombianos.'
    ],
    executionPlan:
      mtf.masterAction === 'HOLD'
        ? 'No abrir posición todavía. Mantener liquidez en USDT o esperar alineación de al menos 3 de 4 temporalidades.'
        : `Entrada en $${tp.entryPrice} (${mtf.direction}). Cosechar 60% en TP1 ($${tp.tp1}) y mover Stop-Loss a Break-Even ($${tp.breakEvenLockPrice}). Dejar correr 40% hasta TP2 ($${tp.tp2}).`
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
function safeRound(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** d;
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
