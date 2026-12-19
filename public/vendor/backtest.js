/**
 * Motor de Backtest Walk-Forward v5.0 (60% In-Sample / 40% Out-of-Sample)
 * - Ejecución intra-vela 100% conservadora (verifica Stop-Loss ANTES que TP1/TP2 en la misma vela).
 * - Sin sesgo de barra única: el bloqueo Break-Even tras TP1 protege a partir de la vela siguiente.
 * - Soporta filtro Triple Pantalla de Elder (`htfCandles`) con cero look-ahead bias y cero martingala.
 */

import { computeIndicatorBundle } from './indicators.js';
import { evaluateStrategyAt, getHigherTimeframeBias, STRATEGIES, STRATEGY_IDS } from './strategies.js';
import { BINANCE_MIN_NOTIONAL_USDT } from './fees.js';

export function runBacktest({
  candles,
  htfCandles = null,
  symbol = 'BTCUSDT',
  interval = '15m',
  strategyId = 'sniper_elite_90',
  capitalCop = 150000,
  usdtCopRate = 3520,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true,
  enablePartialTp1 = true
}) {
  const safeCapitalCop = Math.max(20000, Number(capitalCop) || 150000);
  const safeRate = Math.max(1, Number(usdtCopRate) || 3520);
  const initialUsdt = safeCapitalCop / safeRate;
  const strategyMeta = STRATEGIES[strategyId] || STRATEGIES.sniper_elite_90;

  if (!Array.isArray(candles) || candles.length < 220) {
    return emptyBacktestResult({
      symbol,
      interval,
      strategyId,
      strategyName: strategyMeta.name,
      capitalCop: safeCapitalCop,
      reason: 'Se requieren al menos 220 velas para EMA200 y validación Walk-Forward.'
    });
  }

  const bundle = computeIndicatorBundle(candles);
  const htfBundle = Array.isArray(htfCandles) && htfCandles.length >= 60 ? computeIndicatorBundle(htfCandles) : null;
  const warmupEnd = 200;
  const evalBars = candles.length - warmupEnd;
  const splitIndex = warmupEnd + Math.floor(evalBars * 0.6);
  const roundTripCost = 2 * feeRate + 2 * slippageRate;

  let cashUsdt = initialUsdt;
  let totalFeesUsdt = 0;
  let position = null;
  let peakEquityUsdt = initialUsdt;
  let maxDrawdownPct = 0;

  const trades = [];
  const equityCurve = [];
  const barReturns = [];
  let prevEquityUsdt = initialUsdt;

  const bhStartPrice = candles[warmupEnd].close;
  const bhEndPrice = candles[candles.length - 1].close;
  const buyAndHoldReturnPct = bhStartPrice > 0 ? ((bhEndPrice - bhStartPrice) / bhStartPrice) * 100 : 0;
  const curveStep = Math.max(1, Math.floor(evalBars / 120));

  const closeFullPosition = (candle, i, refExit, exitType, reason) => {
    const execPrice =
      position.side === 'LONG' ? refExit * (1 - slippageRate) : refExit * (1 + slippageRate);
    const exitFee = position.quantity * execPrice * feeRate;

    let returnedUsdt;
    if (position.side === 'LONG') {
      returnedUsdt = Math.max(0, position.quantity * execPrice - exitFee);
    } else {
      const grossPnl = (position.avgEntryPrice - execPrice) * position.quantity;
      returnedUsdt = Math.max(0, position.costBasisUsdt + grossPnl - exitFee);
    }

    cashUsdt += returnedUsdt;
    totalFeesUsdt += exitFee;

    const finalLegPnlUsdt = returnedUsdt - position.costBasisUsdt;
    const totalCyclePnlUsdt = (position.partialRealizedUsdt || 0) + finalLegPnlUsdt;
    const totalCyclePnlCop = totalCyclePnlUsdt * safeRate;
    const pnlPct = position.initialCostBasisUsdt > 0 ? (totalCyclePnlUsdt / position.initialCostBasisUsdt) * 100 : 0;

    trades.push({
      id: `BT-${trades.length + 1}`,
      symbol,
      side: position.side,
      strategyId,
      subStrategy: position.strategyId,
      phase: i < splitIndex ? 'IN_SAMPLE' : 'OUT_OF_SAMPLE',
      entryTime: position.entryTime,
      exitTime: candle.closeTime || candle.openTime,
      entryPrice: round6(position.avgEntryPrice),
      exitPrice: round6(execPrice),
      quantity: round6(position.quantity),
      tp1Hit: position.tp1Hit,
      feesUsdt: round4(position.entryFeesUsdt + (position.partialFeesUsdt || 0) + exitFee),
      netPnlUsdt: round4(totalCyclePnlUsdt),
      netPnlCop: round2(totalCyclePnlCop),
      pnlPct: round4(pnlPct),
      exitType,
      reason
    });

    position = null;
  };

  for (let i = warmupEnd; i < candles.length; i++) {
    const candle = candles[i];
    const barTs = candle.closeTime ?? candle.openTime;
    const htfBias = htfBundle ? getHigherTimeframeBias(htfCandles, htfBundle, barTs) : 'NEUTRAL';

    if (position) {
      position.tp1JustHitBar = false;
      // 0A. REGLA CONSERVADORA: Verificar Stop-Loss ANTES que TP1/TP2 en la misma vela
      const hitLongSl = position.side === 'LONG' && position.stopLoss && candle.low <= position.stopLoss;
      const hitShortSl = position.side === 'SHORT' && position.stopLoss && candle.high >= position.stopLoss;
      if (hitLongSl || hitShortSl) {
        closeFullPosition(
          candle,
          i,
          position.stopLoss,
          position.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS',
          position.tp1Hit
            ? 'Runner cerrado en Break-Even / Trailing Stop asegurando ganancia.'
            : 'Stop-Loss ATR ejecutado.'
        );
      }
    }

    // 0B. Cosecha Parcial TP1 (45% de la posición + bloqueo Break-Even para las velas siguientes)
    if (position && enablePartialTp1 && !position.tp1Hit && position.tp1) {
      const hitLongTp1 = position.side === 'LONG' && candle.high >= position.tp1;
      const hitShortTp1 = position.side === 'SHORT' && candle.low <= position.tp1;

      if (hitLongTp1 || hitShortTp1) {
        const partialFrac = position.tp1Fraction || strategyMeta.tp1Fraction || 0.45;
        const partialQty = position.quantity * partialFrac;
        const partialCollateral = position.costBasisUsdt * partialFrac;
        const execPrice =
          position.side === 'LONG' ? position.tp1 * (1 - slippageRate) : position.tp1 * (1 + slippageRate);
        const exitFee = partialQty * execPrice * feeRate;

        let returnedUsdt;
        if (position.side === 'LONG') {
          returnedUsdt = Math.max(0, partialQty * execPrice - exitFee);
        } else {
          const grossPnl = (position.avgEntryPrice - execPrice) * partialQty;
          returnedUsdt = Math.max(0, partialCollateral + grossPnl - exitFee);
        }

        const partialNetPnlUsdt = returnedUsdt - partialCollateral;
        cashUsdt += returnedUsdt;
        totalFeesUsdt += exitFee;

        position.quantity -= partialQty;
        position.costBasisUsdt -= partialCollateral;
        position.partialRealizedUsdt = (position.partialRealizedUsdt || 0) + partialNetPnlUsdt;
        position.partialFeesUsdt = (position.partialFeesUsdt || 0) + exitFee;
        position.tp1Hit = true;
        position.tp1JustHitBar = true;

        if (position.side === 'LONG') {
          position.stopLoss = Math.max(position.stopLoss, position.avgEntryPrice * (1 + roundTripCost + 0.0005));
        } else {
          position.stopLoss = Math.min(position.stopLoss, position.avgEntryPrice * (1 - roundTripCost - 0.0005));
        }
      }
    }

    // 0C. Si la misma vela alcanzó TP2 tras TP1, cerrar runner completo en TP2
    if (position && position.tp2) {
      const hitLongTp2 = position.side === 'LONG' && candle.high >= position.tp2;
      const hitShortTp2 = position.side === 'SHORT' && candle.low <= position.tp2;
      if (hitLongTp2 || hitShortTp2) {
        closeFullPosition(candle, i, position.tp2, 'TAKE_PROFIT_2', 'Objetivo asimétrico TP2 alcanzado.');
      }
    }

    const sig = evaluateStrategyAt({
      strategyId,
      candles,
      bundle,
      index: i,
      position,
      feeRate,
      slippageRate,
      allowShort,
      htfBias
    });

    if (position && sig.action === 'HOLD') {
      if (sig.updatedStopLoss != null) position.stopLoss = sig.updatedStopLoss;
      if (sig.updatedHighestPrice != null) position.highestPrice = sig.updatedHighestPrice;
      if (sig.updatedLowestPrice != null) position.lowestPrice = sig.updatedLowestPrice;
    } else if (position && sig.action === 'SELL') {
      closeFullPosition(candle, i, sig.exitPrice || candle.close, sig.exitType || 'SELL', sig.reason);
    } else if (!position && (sig.action === 'BUY' || sig.action === 'SELL_SHORT')) {
      const side = sig.action === 'SELL_SHORT' ? 'SHORT' : 'LONG';
      const allocUsdt = Math.min(cashUsdt, Math.max(cashUsdt * 0.92, Math.min(cashUsdt, BINANCE_MIN_NOTIONAL_USDT * 1.15)));

      if (allocUsdt >= BINANCE_MIN_NOTIONAL_USDT) {
        const execPrice = side === 'LONG' ? candle.close * (1 + slippageRate) : candle.close * (1 - slippageRate);
        const entryFee = allocUsdt * feeRate;
        const qty = (allocUsdt - entryFee) / execPrice;

        cashUsdt -= allocUsdt;
        totalFeesUsdt += entryFee;

        position = {
          symbol,
          side,
          strategyId: sig.activeSubStrategy || strategyId,
          entryIndex: i,
          entryTime: candle.openTime,
          firstEntryPrice: execPrice,
          avgEntryPrice: execPrice,
          quantity: qty,
          initialCostBasisUsdt: allocUsdt,
          costBasisUsdt: allocUsdt,
          entryFeesUsdt: entryFee,
          partialRealizedUsdt: 0,
          partialFeesUsdt: 0,
          tranches: 1,
          maxTranches: 1,
          tp1Fraction: sig.tp1Fraction || strategyMeta.tp1Fraction || 0.45,
          trailAtrMult: sig.trailAtrMult || 2.4,
          maxBars: sig.maxBars || 48,
          tp1: sig.tp1,
          tp2: sig.tp2 || sig.takeProfit,
          tp1Hit: false,
          tp1JustHitBar: false,
          stopLoss: sig.stopLoss,
          highestPrice: candle.high,
          lowestPrice: candle.low,
          phase: i < splitIndex ? 'IN_SAMPLE' : 'OUT_OF_SAMPLE'
        };
      }
    }

    // Valoración mark-to-market exacta
    let openValueUsdt = 0;
    if (position) {
      if (position.side === 'LONG') {
        openValueUsdt = position.quantity * candle.close * (1 - feeRate - slippageRate);
      } else {
        const estExit = candle.close * (1 + slippageRate);
        const grossPnl = (position.avgEntryPrice - estExit) * position.quantity;
        const estFee = position.quantity * estExit * feeRate;
        openValueUsdt = Math.max(0, position.costBasisUsdt + grossPnl - estFee);
      }
    }

    const equityUsdt = cashUsdt + openValueUsdt;
    if (equityUsdt > peakEquityUsdt) peakEquityUsdt = equityUsdt;
    const dd = peakEquityUsdt > 0 ? ((peakEquityUsdt - equityUsdt) / peakEquityUsdt) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;

    if (prevEquityUsdt > 0) barReturns.push((equityUsdt - prevEquityUsdt) / prevEquityUsdt);
    prevEquityUsdt = equityUsdt;

    if ((i - warmupEnd) % curveStep === 0 || i === candles.length - 1) {
      equityCurve.push({
        time: candle.openTime,
        phase: i < splitIndex ? 'IN_SAMPLE' : 'OUT_OF_SAMPLE',
        equityCop: round2(equityUsdt * safeRate),
        benchmarkCop: round2(safeCapitalCop * (candle.close / bhStartPrice))
      });
    }
  }

  const lastClose = candles[candles.length - 1].close;
  let endOpenUsdt = 0;
  if (position) {
    if (position.side === 'LONG') {
      endOpenUsdt = position.quantity * lastClose * (1 - feeRate - slippageRate);
    } else {
      const estExit = lastClose * (1 + slippageRate);
      endOpenUsdt = Math.max(
        0,
        position.costBasisUsdt + (position.avgEntryPrice - estExit) * position.quantity - position.quantity * estExit * feeRate
      );
    }
  }

  const finalUsdt = cashUsdt + endOpenUsdt;
  const finalCapitalCop = round2(finalUsdt * safeRate);
  const netPnlCop = round2(finalCapitalCop - safeCapitalCop);
  const netReturnPct = round4((netPnlCop / safeCapitalCop) * 100);

  const summaryAll = summarizeTrades(trades, safeCapitalCop);
  const inSampleStats = summarizeTrades(trades.filter((t) => t.phase === 'IN_SAMPLE'), safeCapitalCop);
  const outOfSampleStats = summarizeTrades(trades.filter((t) => t.phase === 'OUT_OF_SAMPLE'), safeCapitalCop);
  const sharpeRatio = computeSharpe(barReturns, interval);
  const targetCop = round2(safeCapitalCop * 1.95);
  const progressTo95GrowthPct = round2(Math.max(0, Math.min(100, (netReturnPct / 95) * 100)));

  let verdict = 'RECHAZADA_PERDEDORA';
  let verdictLabel = 'Rechazada (pierde tras comisiones)';
  if (
    netReturnPct > 0.25 &&
    outOfSampleStats.netReturnPct >= 0 &&
    summaryAll.profitFactor >= 1.25 &&
    summaryAll.totalTrades >= 2
  ) {
    verdict = 'APROBADA_PARA_OPERAR';
    verdictLabel = 'Aprobada (esperanza positiva Out-of-Sample)';
  } else if (netReturnPct > 0 || outOfSampleStats.netReturnPct > 0) {
    verdict = 'PRECAUCION';
    verdictLabel = 'Precaución (margen ajustado)';
  }

  const quantScore = round2(
    outOfSampleStats.netReturnPct * 2.3 +
      netReturnPct * 1.5 +
      Math.min(4.5, summaryAll.profitFactor) * 4.8 +
      summaryAll.winRatePct * 0.08 -
      maxDrawdownPct * 0.9 -
      (summaryAll.totalTrades < 2 ? 10 : 0)
  );

  return {
    symbol,
    interval,
    allowShort,
    enablePartialTp1,
    strategyId,
    strategyName: strategyMeta.name,
    shortName: strategyMeta.shortName,
    candlesEvaluated: evalBars,
    initialCapitalCop: round2(safeCapitalCop),
    finalCapitalCop,
    netPnlCop,
    netReturnPct,
    targetCop,
    progressTo95GrowthPct,
    totalFeesCop: round2(totalFeesUsdt * safeRate),
    totalTrades: summaryAll.totalTrades,
    winningTrades: summaryAll.winningTrades,
    losingTrades: summaryAll.losingTrades,
    winRatePct: summaryAll.winRatePct,
    profitFactor: summaryAll.profitFactor,
    payoffRatio: summaryAll.payoffRatio,
    avgWinCop: summaryAll.avgWinCop,
    avgLossCop: summaryAll.avgLossCop,
    expectancyCop: summaryAll.expectancyCop,
    maxDrawdownPct: round2(maxDrawdownPct),
    sharpeRatio: round2(sharpeRatio),
    buyAndHoldReturnPct: round2(buyAndHoldReturnPct),
    beatsBuyAndHold: netReturnPct > buyAndHoldReturnPct,
    inSample: inSampleStats,
    outOfSample: outOfSampleStats,
    verdict,
    verdictLabel,
    quantScore,
    equityCurve,
    trades
  };
}

export function runTournament({
  klinesBySymbol,
  htfKlinesBySymbol = null,
  strategyIds = STRATEGY_IDS,
  interval = '15m',
  capitalCop = 150000,
  usdtCopRate = 3520,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true,
  enablePartialTp1 = true
}) {
  const results = [];
  for (const [symbol, candles] of Object.entries(klinesBySymbol || {})) {
    const htfCandles = htfKlinesBySymbol?.[symbol] || null;
    for (const strategyId of strategyIds) {
      results.push(
        runBacktest({
          candles,
          htfCandles,
          symbol,
          interval,
          strategyId,
          capitalCop,
          usdtCopRate,
          feeRate,
          slippageRate,
          allowShort,
          enablePartialTp1
        })
      );
    }
  }

  results.sort((a, b) => b.quantScore - a.quantScore);
  const approved = results.filter((r) => r.verdict === 'APROBADA_PARA_OPERAR');
  const winner = approved[0] || results[0] || null;

  return {
    generatedAt: new Date().toISOString(),
    interval,
    allowShort,
    enablePartialTp1,
    capitalCop: round2(capitalCop),
    usdtCopRate: round2(usdtCopRate),
    feeRatePct: round4(feeRate * 100),
    totalCombinations: results.length,
    approvedCount: approved.length,
    winner,
    ranking: results.map((r) => ({
      symbol: r.symbol,
      strategyId: r.strategyId,
      strategyName: r.strategyName,
      shortName: r.shortName,
      totalTrades: r.totalTrades,
      winningTrades: r.winningTrades,
      winRatePct: r.winRatePct,
      netPnlCop: r.netPnlCop,
      netReturnPct: r.netReturnPct,
      finalCapitalCop: r.finalCapitalCop,
      outOfSampleReturnPct: r.outOfSample.netReturnPct,
      outOfSampleWinRatePct: r.outOfSample.winRatePct,
      profitFactor: r.profitFactor,
      payoffRatio: r.payoffRatio,
      maxDrawdownPct: r.maxDrawdownPct,
      buyAndHoldReturnPct: r.buyAndHoldReturnPct,
      totalFeesCop: r.totalFeesCop,
      verdict: r.verdict,
      verdictLabel: r.verdictLabel,
      quantScore: r.quantScore
    })),
    fullResults: results
  };
}

export function summarizeTrades(trades, capitalCop) {
  const totalTrades = trades.length;
  if (totalTrades === 0) {
    return {
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRatePct: 0,
      netPnlCop: 0,
      netReturnPct: 0,
      profitFactor: 0,
      avgWinCop: 0,
      avgLossCop: 0,
      payoffRatio: 0,
      expectancyCop: 0
    };
  }
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let netPnlCop = 0;
  for (const t of trades) {
    netPnlCop += t.netPnlCop;
    if (t.netPnlCop > 0) {
      wins += 1;
      grossWin += t.netPnlCop;
    } else {
      grossLoss += Math.abs(t.netPnlCop);
    }
  }
  const losses = totalTrades - wins;
  const avgWinCop = wins > 0 ? grossWin / wins : 0;
  const avgLossCop = losses > 0 ? grossLoss / losses : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;
  const payoffRatio = avgLossCop > 0 ? avgWinCop / avgLossCop : avgWinCop > 0 ? 9.99 : 0;
  return {
    totalTrades,
    winningTrades: wins,
    losingTrades: losses,
    winRatePct: round2((wins / totalTrades) * 100),
    netPnlCop: round2(netPnlCop),
    netReturnPct: round2((netPnlCop / capitalCop) * 100),
    profitFactor: round2(profitFactor),
    avgWinCop: round2(avgWinCop),
    avgLossCop: round2(avgLossCop),
    payoffRatio: round2(payoffRatio),
    expectancyCop: round2(netPnlCop / totalTrades)
  };
}

function computeSharpe(barReturns, interval) {
  if (barReturns.length < 10) return 0;
  const mean = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
  const variance = barReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / barReturns.length;
  const std = Math.sqrt(variance);
  if (std === 0) return 0;
  const barsPerYear = interval === '5m' ? 105120 : interval === '15m' ? 35040 : interval === '30m' ? 17520 : 8760;
  return (mean / std) * Math.sqrt(barsPerYear);
}

function emptyBacktestResult({ symbol, interval, strategyId, strategyName, capitalCop, reason }) {
  return {
    symbol,
    interval,
    strategyId,
    strategyName,
    shortName: strategyName,
    candlesEvaluated: 0,
    initialCapitalCop: round2(capitalCop),
    finalCapitalCop: round2(capitalCop),
    netPnlCop: 0,
    netReturnPct: 0,
    targetCop: round2(capitalCop * 1.95),
    progressTo95GrowthPct: 0,
    totalFeesCop: 0,
    totalTrades: 0,
    winningTrades: 0,
    losingTrades: 0,
    winRatePct: 0,
    profitFactor: 0,
    payoffRatio: 0,
    avgWinCop: 0,
    avgLossCop: 0,
    expectancyCop: 0,
    maxDrawdownPct: 0,
    sharpeRatio: 0,
    buyAndHoldReturnPct: 0,
    beatsBuyAndHold: false,
    inSample: summarizeTrades([], capitalCop),
    outOfSample: summarizeTrades([], capitalCop),
    verdict: 'RECHAZADA_PERDEDORA',
    verdictLabel: reason,
    quantScore: -99,
    equityCurve: [],
    trades: []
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

/**
 * Certificación Walk-Forward v5 por par y temporalidad:
 * Exige esperanza matemática positiva real (`profitFactor >= 1.30`, `netReturnPct > 0`, `outOfSample >= 0`)
 * y cero martingala (`raschke_holy_grail` o `sniper_elite_90`).
 */
export function certifySymbolTimeframe({
  candles,
  htfCandles = null,
  symbol,
  interval = '15m',
  capitalCop = 150000,
  usdtCopRate = 3510,
  feeRate = 0.00075,
  slippageRate = 0.0003,
  allowShort = true
}) {
  if (!Array.isArray(candles) || candles.length < 225) {
    return {
      certified: false,
      recommendedStrategyId: 'raschke_holy_grail',
      recommendedShortName: 'Raschke Santo Grial v5',
      historicalWinRatePct: 0,
      oosWinRatePct: 0,
      profitFactor: 0,
      payoffRatio: 0,
      netReturnPct: 0,
      totalTrades: 0
    };
  }

  const candidates = ['raschke_holy_grail', 'sniper_elite_90'].map((strategyId) =>
    runBacktest({
      candles,
      htfCandles,
      symbol,
      interval,
      strategyId,
      capitalCop,
      usdtCopRate,
      feeRate,
      slippageRate,
      allowShort,
      enablePartialTp1: true
    })
  );

  const isEligible = (r) =>
    r.totalTrades >= 1 &&
    r.netReturnPct > 0 &&
    r.profitFactor >= 1.3 &&
    r.outOfSample.netReturnPct >= 0 &&
    (r.winRatePct >= 60 || r.profitFactor >= 1.75);

  candidates.sort((a, b) => {
    const aCert = isEligible(a) ? 1 : 0;
    const bCert = isEligible(b) ? 1 : 0;
    if (bCert !== aCert) return bCert - aCert;
    return b.quantScore - a.quantScore;
  });

  const best = candidates[0];
  const certified = isEligible(best);

  return {
    certified,
    recommendedStrategyId: best.strategyId,
    recommendedShortName: best.shortName,
    historicalWinRatePct: best.winRatePct,
    oosWinRatePct: best.outOfSample.winRatePct,
    profitFactor: best.profitFactor,
    payoffRatio: best.payoffRatio,
    netReturnPct: best.netReturnPct,
    totalTrades: best.totalTrades
  };
}
