import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateRoundTrip, buildFeeComparisonTable, normalizeOrderQuantity, normalizeOrderPrice } from '../src/fees.js';
import {
  ema,
  rsi,
  atr,
  bollinger,
  donchianPrev,
  macd,
  stochastic,
  keltner,
  ttmSqueeze,
  elderRay,
  vwapRolling,
  hurstExponent,
  choppinessIndex,
  computeIndicatorBundle
} from '../src/indicators.js';
import { evaluateLegendsCouncil, computeFractionalKelly } from '../src/legends.js';
import { trainAndPredictWalkForwardML, evaluateMultiTimeframeMatrix } from '../src/ai-brain.js';
import { passesFeeEdgeGate, evaluateStrategyAt, STRATEGY_IDS } from '../src/strategies.js';
import { runBacktest, certifySymbolTimeframe } from '../src/backtest.js';
import {
  runPortfolioForwardSimulation,
  runMonteCarloBootstrap,
  evaluateProductionReadiness
} from '../src/forward-benchmark.js';
import {
  evaluateOmegaAutonomousState,
  simulateOmegaMultiMonth,
  computeVolatilityTargetedSize,
  computeOrderFlowMetrics,
  computeAstraRingScore,
  computeProgressiveRatchetStop,
  FULL_UNIVERSE,
  TIER1_RADAR_GEMS
} from '../src/autonomous-omega.js';
import { scanTriangularArbitrage, resolveZeroFeeSpotSymbol } from '../src/binance.js';

function makeSyntheticCandles(count = 340, base = 100, trendPerBar = 0.04) {
  const candles = [];
  let price = base;
  const startTime = Date.UTC(2026, 0, 1);
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 7) * 2.4 + Math.cos(i / 13) * 1.1;
    const dip = i % 38 === 0 ? -4.0 : 0;
    const open = price;
    const close = Math.max(10, base + i * trendPerBar + wave + dip);
    const high = Math.max(open, close) * 1.007;
    const low = Math.min(open, close) * 0.993;
    const volume = i % 20 === 0 ? 3600 : 1200 + (i % 7) * 80;
    candles.push({
      openTime: startTime + i * 900_000,
      closeTime: startTime + (i + 1) * 900_000 - 1,
      open,
      high,
      low,
      close,
      volume
    });
    price = close;
  }
  return candles;
}

test('fees: BNB 0.075% ahorra frente a Estándar 0.10% y valida MIN_NOTIONAL $5 USDT', () => {
  const std = calculateRoundTrip({ capitalCop: 150000, usdtCopRate: 3520, movePct: 2, feeTier: 'standard' });
  const bnb = calculateRoundTrip({ capitalCop: 150000, usdtCopRate: 3520, movePct: 2, feeTier: 'bnb_discount' });

  assert.equal(std.meetsMinNotional, true);
  assert.ok(bnb.netPnlCop > std.netPnlCop);
  assert.ok(bnb.breakEvenMovePct < std.breakEvenMovePct);

  const tooSmall = normalizeOrderQuantity({ rawQty: 0.00005, price: 45000, stepSize: 0.00001, minQty: 0.00001, minNotional: 5 });
  assert.equal(tooSmall.valid, false);
  const okLot = normalizeOrderQuantity({ rawQty: 0.0004567, price: 45000, stepSize: 0.00001, minQty: 0.00001, minNotional: 5 });
  assert.equal(okLot.valid, true);
  assert.equal(okLot.quantity, 0.00045);
  assert.equal(okLot.quantityStr, '0.00045');
  const normPrice = normalizeOrderPrice({ rawPrice: 46534.5289, tickSize: 0.01, roundDirection: 'down' });
  assert.equal(normPrice.priceStr, '46534.52');
  assert.equal(buildFeeComparisonTable({ capitalCop: 150000, usdtCopRate: 3520 }).length, 9);
});

test('indicators: cero look-ahead bias en donchianPrev + nuevos indicadores institucionales', () => {
  const candles = makeSyntheticCandles(100, 100);
  candles[25].high = 9999;
  const d = donchianPrev(candles, 20);
  assert.ok(d.high[25] < 500);
  assert.equal(d.high[26], 9999);

  const closes = candles.map((c) => c.close);
  assert.ok(ema(closes, 20)[50] > 0);
  assert.ok(rsi(closes, 14)[50] >= 0 && rsi(closes, 14)[50] <= 100);
  assert.ok(atr(candles, 14)[50] > 0);
  const bb = bollinger(closes, 20, 2);
  const kc = keltner(candles, 20, 10, 1.5);
  const sq = ttmSqueeze(bb, kc);
  assert.equal(typeof sq[50], 'boolean');
  assert.ok(macd(closes).histogram[50] !== null);
  assert.ok(stochastic(candles).k[50] >= 0);
  assert.ok(elderRay(candles).bullPower[50] !== null);
  assert.ok(vwapRolling(candles, 48).vwap[70] > 0);
  const h = hurstExponent(closes, 64)[80];
  assert.ok(h >= 0.2 && h <= 0.8);
  const ch = choppinessIndex(candles, 14)[60];
  assert.ok(ch >= 0 && ch <= 100);
});

test('legends + ai-brain: Consejo de 8 Traders, 1/4 Kelly, ML Walk-Forward y Matriz 5m/15m/30m/1h', () => {
  const candles = makeSyntheticCandles(280, 100, 0.05);
  const bundle = computeIndicatorBundle(candles);

  const council = evaluateLegendsCouncil({ candles, bundle, index: candles.length - 1 });
  assert.equal(council.votes.length, 8);
  assert.ok(council.councilScore >= -100 && council.councilScore <= 100);

  const kelly = computeFractionalKelly({ winRatePct: 72, payoffRatio: 1.5, capitalCop: 150000, usdtCopRate: 3520 });
  assert.equal(kelly.meetsMinNotional, true);
  assert.ok(kelly.recommendedRiskPct <= 1.8 && kelly.recommendedRiskPct >= 0.5);

  const ml = trainAndPredictWalkForwardML({ candles, bundle, evalIndex: candles.length - 1 });
  assert.ok(ml.probLong >= 0 && ml.probLong <= 1);
  assert.ok(Math.abs(ml.probLong + ml.probShort - 1) < 0.001);

  const mtf = evaluateMultiTimeframeMatrix({
    symbol: 'SOLUSDT',
    klinesByTf: { '5m': candles, '15m': candles, '30m': candles, '1h': candles },
    capitalCop: 150000,
    usdtCopRate: 3520
  });
  assert.equal(Object.keys(mtf.timeframes).length, 4);
  assert.ok(['BUY', 'SELL', 'HOLD'].includes(mtf.masterAction));
  assert.ok(mtf.tradePlan.tp1 > 0 && mtf.tradePlan.stopLoss > 0);
});

test('strategies + backtest bidireccional (LONG + SHORT + TP1 60% Break-Even): contabilidad exacta COP', () => {
  assert.equal(passesFeeEdgeGate({ entryPrice: 100, takeProfit: 100.15, feeRate: 0.001, slippageRate: 0.0003 }).passed, false);
  assert.equal(passesFeeEdgeGate({ entryPrice: 100, takeProfit: 101.5, feeRate: 0.00075, slippageRate: 0.0003 }).passed, true);

  const bearCandles = makeSyntheticCandles(360, 180, -0.18);
  for (const id of STRATEGY_IDS) {
    const sig = evaluateStrategyAt({ strategyId: id, candles: bearCandles, index: bearCandles.length - 1, allowShort: true });
    assert.ok(['BUY', 'SELL', 'SELL_SHORT', 'HOLD'].includes(sig.action), 'Cero ADD_TRANCHE / cero martingala en v5');
  }

  const res = runBacktest({
    candles: bearCandles,
    symbol: 'BTCUSDT',
    interval: '15m',
    strategyId: 'legends_ai',
    capitalCop: 150000,
    usdtCopRate: 3520,
    feeRate: 0.00075,
    slippageRate: 0.0003,
    allowShort: true,
    enablePartialTp1: true
  });

  assert.equal(res.initialCapitalCop, 150000);
  assert.ok(Math.abs(res.initialCapitalCop + res.netPnlCop - res.finalCapitalCop) <= 0.05);
  assert.ok(res.equityCurve.some((pt) => pt.phase === 'IN_SAMPLE'));
  assert.ok(res.equityCurve.some((pt) => pt.phase === 'OUT_OF_SAMPLE'));

  // Probar Sniper Élite 90% bidireccional 3 tramos y certificación >= 80% WR
  const sniperRes = runBacktest({
    candles: bearCandles,
    symbol: 'SOLUSDT',
    interval: '15m',
    strategyId: 'sniper_elite_90',
    capitalCop: 150000,
    usdtCopRate: 3520,
    feeRate: 0.00075,
    slippageRate: 0.0002,
    allowShort: true,
    enablePartialTp1: true
  });
  assert.equal(sniperRes.initialCapitalCop, 150000);
  assert.ok(Math.abs(sniperRes.initialCapitalCop + sniperRes.netPnlCop - sniperRes.finalCapitalCop) <= 0.05);
  const cert = certifySymbolTimeframe({ candles: bearCandles, symbol: 'SOLUSDT', interval: '15m' });
  assert.equal(typeof cert.certified, 'boolean');
  assert.ok(cert.historicalWinRatePct >= 0 && cert.historicalWinRatePct <= 100);
});

test('forward-benchmark v5: simulación multi-activo, Monte Carlo 500x y Semáforo Institucional 5 Puertas', () => {
  const bullA = makeSyntheticCandles(360, 100, 0.14);
  const bullB = makeSyntheticCandles(360, 50, 0.08);
  const sim = runPortfolioForwardSimulation({
    klinesBySymbol: { BTCUSDT: bullA, SOLUSDT: bullB },
    interval: '15m',
    strategyId: 'sniper_elite_90',
    capitalCop: 150000,
    usdtCopRate: 3500
  });
  assert.equal(sim.initialCapitalCop, 150000);
  assert.ok(Math.abs(sim.initialCapitalCop + sim.netPnlCop - sim.finalCapitalCop) <= 0.1);

  // Verificar bloqueo cuando hay pocas operaciones o asimetría negativa (como en v4)
  const notReady = evaluateProductionReadiness({
    closedTrades: [
      { netPnlCop: 300 },
      { netPnlCop: 280 },
      { netPnlCop: -3500 }
    ],
    initialCapitalCop: 150000
  });
  assert.equal(notReady.readyForRealMoney, false);

  // Verificar aprobación cuando las 5 puertas institucionales se cumplen
  const winningSample = Array.from({ length: 32 }, (_, idx) => ({
    netPnlCop: idx % 4 === 0 ? -900 : 1150
  }));
  const mc = runMonteCarloBootstrap({ trades: winningSample, initialCapitalCop: 150000, runs: 500 });
  assert.equal(mc.runs, 500);
  assert.ok(mc.probProfitPct > 90);

  const ready = evaluateProductionReadiness({
    closedTrades: winningSample,
    portfolioSummary: { drawdownPct: 2.1 },
    forwardSuite: {
      generatedAt: new Date().toISOString(),
      suitePassed: true,
      profitableTimeframesCount: 3,
      stressProfitableTimeframesCount: 3,
      totalTimeframesEvaluated: 4,
      resultsByTf: {}
    },
    initialCapitalCop: 150000
  });
  assert.equal(ready.readyForRealMoney, true);
  assert.equal(ready.passedGatesCount, 5);
});

test('omega v6 autónomo: Fuerza Relativa Transversal, Choppiness Gate, tamaño por volatilidad y pares 0% Maker', () => {
  assert.equal(resolveZeroFeeSpotSymbol('BTCUSDT', 'USDC'), 'BTCUSDC');
  assert.equal(resolveZeroFeeSpotSymbol('SOLUSDT', 'FDUSD'), 'SOLFDUSD');
  assert.equal(resolveZeroFeeSpotSymbol('PAXGUSDT', 'USDC'), 'PAXGUSDT');

  const sizing = computeVolatilityTargetedSize({ equityUsdt: 100, entryPrice: 100, stopLoss: 98, riskFraction: 0.01 });
  assert.ok(sizing.suggestedUsdt > 5 && sizing.suggestedUsdt <= 50);

  const candles1hBySymbol = {};
  FULL_UNIVERSE.forEach((sym, idx) => {
    candles1hBySymbol[sym] = makeSyntheticCandles(280, 100 + idx * 10, 0.12 + idx * 0.01);
  });

  const omega = evaluateOmegaAutonomousState({
    candles1hBySymbol,
    globalRadar: { totalScanned: 3776, totalRejected: 3762, approvedCount: 14, rejectionRatePct: 99.63, topSurvivors: [] },
    equityUsdt: 45,
    usdtCopRate: 3450
  });
  assert.equal(omega.ready, true);
  assert.ok(omega.leaders.length >= 2);
  assert.ok(omega.laggards.length >= 2);
  assert.equal(omega.ringTelemetry.length, FULL_UNIVERSE.length);
  assert.ok(omega.ringTelemetry[0].ringScore >= 0 && omega.ringTelemetry[0].ringScore <= 99);

  const ratchet1 = computeProgressiveRatchetStop({
    side: 'LONG',
    entryPrice: 100,
    currentStopLoss: 98,
    initialRiskDist: 2,
    extremePrice: 103.5,
    atr: 0.8
  });
  assert.ok(ratchet1 >= 101.3, 'Ratchet Progresivo a 1.75R debe bloquear al menos +0.65R (+1.30)');

  const oflow = computeOrderFlowMetrics(candles1hBySymbol.BTCUSDT, 250);
  const ring = computeAstraRingScore({
    side: 'LONG',
    isClimax: false,
    oflow,
    sChop: 44,
    adx: 28,
    rsRankPct: 0.9,
    htfAligned: true,
    atrPct: 0.015,
    spreadPct: 0.01
  });
  assert.ok(ring.total >= 64 && ring.total <= 99, 'Un líder limpio con flujo alcista debe superar Ring >= 64');
  assert.equal(TIER1_RADAR_GEMS.length, 4);

  const multi = simulateOmegaMultiMonth({
    candles1hBySymbol,
    capitalCop: 150000,
    usdtCopRate: 3450,
    feeRate: 0.0,
    slippageRate: 0.0001
  });
  assert.equal(multi.initialCapitalCop, 150000);
  assert.ok(Math.abs(multi.initialCapitalCop + multi.netPnlCop - multi.finalCapitalCop) <= 0.15);
});

test('arbitrage: detecta ciclo neto positivo y descarta ciclo absorbido por comisiones', async () => {
  const mockBook = {
    BTCUSDT: { bidPrice: 50000, askPrice: 50000 },
    ETHUSDT: { bidPrice: 2550, askPrice: 2550 },
    ETHBTC: { bidPrice: 0.05, askPrice: 0.05 },
    SOLUSDT: { bidPrice: 100, askPrice: 100.05 },
    SOLBTC: { bidPrice: 0.001999, askPrice: 0.002001 }
  };
  const scan = await scanTriangularArbitrage({
    feeRate: 0.00075,
    capitalCop: 150000,
    usdtCopRate: 3520,
    bookTickersOverride: mockBook
  });
  const best = scan.routes.find((r) => r.route === 'USDT → BTC → ETH → USDT');
  assert.equal(best.isActionable, true);
  const sol = scan.routes.find((r) => r.route === 'USDT → BTC → SOL → USDT');
  assert.equal(sol.isActionable, false);
});
