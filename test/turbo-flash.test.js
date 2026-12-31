import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import * as binance from '../src/binance.js';
import { PulsoQuantEngine } from '../src/engine.js';
import {
  FLASH,
  FLASH_CANDLE_MS,
  FLASH_STRATEGY_ID,
  evaluateFlashRebound,
  evaluateFlashSniper15m,
  evaluateLiveTriangularArb
} from '../src/flash.js';
import { createFakeBinance } from './fake-binance.js';

const SIN_ESPERA = { confirmDelaysMs: [0, 0] };
const COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'LINKUSDT'];

async function setupFlash(t, { live = false, usdt = 90 } = {}) {
  const ex = createFakeBinance({ price: 100, usdt });
  let open = Date.UTC(2026, 11, 28, 16, 0);
  const flat = (openTime, price = 100) => ({ openTime, closeTime: openTime + FLASH_CANDLE_MS - 1, open: price, high: price, low: price, close: price, volume: 10 });
  COINS.forEach((symbol, i) => {
    ex.prices[symbol] = 100;
    ex.dailyVolumes[symbol] = 2000 - i;
    ex.candles[symbol] = Array.from({ length: 40 }, (_, k) => flat(open - (39 - k) * FLASH_CANDLE_MS));
  });
  t.mock.method(globalThis, 'fetch', ex.fetch);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-flash-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const market = {
    ...binance,
    submitSpotOrder: (order) => binance.submitSpotOrder({ ...order, ...SIN_ESPERA }),
    placeExchangeProtectiveStop: (order) => binance.placeExchangeProtectiveStop({ ...order, ...SIN_ESPERA }),
    fetchSpotBalance: (query) => binance.fetchSpotBalance({ ...query, ...SIN_ESPERA }),
    fetchKlines: async () => [],
    fetchBookTickers: async (symbols) =>
      Object.fromEntries(
        symbols
          .filter((s) => ex.prices[s] > 0)
          .map((symbol) => [symbol, { symbol, bidPrice: ex.prices[symbol], askPrice: ex.prices[symbol] }])
      )
  };

  const engine = new PulsoQuantEngine({ dataDir, marketClient: market });
  await engine.init();
  engine.secrets = { ...engine.secrets, binanceApiKey: 'k', binanceApiSecret: 's', telegramBotToken: '' };
  await engine.updateSettings({ strategyEngine: FLASH_STRATEGY_ID });
  if (live) {
    await engine.activateLivePilot({ mode: 'LIVE_SPOT', pilotCapitalCop: 300_000, confirmRiskAcknowledgement: true });
  }

  const close5m = (closes = {}) => {
    for (const symbol of COINS) {
      const candle = ex.candles[symbol].at(-1);
      candle.close = closes[symbol] ?? candle.open;
      candle.high = Math.max(candle.open, candle.close);
      candle.low = Math.min(candle.open, candle.close);
      ex.candles[symbol].push(flat(open + FLASH_CANDLE_MS, candle.close));
      ex.prices[symbol] = candle.close;
    }
    open += FLASH_CANDLE_MS;
  };

  return { engine, ex, market, close5m };
}

test('Gear 1: detecta caída rápida de -2.1% (que panic_rebound ignoraba) y cosecha en milisegundos por tick WebSocket', async (t) => {
  const { engine, ex, close5m } = await setupFlash(t);
  // Caída sincronizada rápida en 15m (-2.2% mediana; SOL cae -4%, XRP -3.4%): panic_rebound exigía -3.5%/-5%, Turbo Flash actúa ya
  close5m({ BTCUSDT: 98.1, ETHUSDT: 97.8, SOLUSDT: 96.0, XRPUSDT: 96.6, ADAUSDT: 98.0, LINKUSDT: 97.7 });
  await engine.runFlashCycle();

  const held = engine.state.positions.map((p) => p.symbol);
  assert.deepEqual(held, ['SOLUSDT', 'XRPUSDT']);
  const solPos = engine.state.positions.find((p) => p.symbol === 'SOLUSDT');
  assert.equal(solPos.strategyId, FLASH_STRATEGY_ID);
  assert.ok(solPos.tp1 > 96 && solPos.tp1 < 98.2, `TP1 rápido calculado: ${solPos.tp1}`);
  assert.ok(Math.abs(solPos.stopLoss - 96 * (1 - FLASH.reboundStopPct / 100)) < 0.01, 'stop ceñido de 8.5%, no 30%');

  // En segundos llega un tick WebSocket @bookTicker que toca TP1 y luego TP2, SIN esperar al cierre de la vela de 5 minutos
  ex.prices.SOLUSDT = solPos.tp1 + 0.05;
  engine.tickThrottleMap.clear();
  await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: solPos.tp1 + 0.05, askPrice: solPos.tp1 + 0.06 });
  const updatedSol = engine.state.positions.find((p) => p.symbol === 'SOLUSDT');
  assert.equal(updatedSol.tp1Hit, true, 'TP1 asegurado en milisegundos');
  assert.ok(updatedSol.stopLoss > updatedSol.avgEntryPrice, 'Stop subido inmediatamente a ganancia neta (Ratchet Break-Even)');

  // Siguiente tick toca TP2 y cierra el runner con ganancia neta
  ex.prices.SOLUSDT = solPos.tp2 + 0.05;
  engine.tickThrottleMap.clear();
  await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: solPos.tp2 + 0.05, askPrice: solPos.tp2 + 0.06 });
  assert.equal(engine.state.positions.find((p) => p.symbol === 'SOLUSDT'), undefined);
  const closedSol = engine.state.closedTrades.find((tr) => tr.symbol === 'SOLUSDT');
  assert.equal(closedSol.exitType, 'TAKE_PROFIT_2');
  assert.ok(closedSol.netPnlUsdt > 0, `ganancia neta real: ${closedSol.netPnlUsdt}`);
});

test('Gear 1 Intra-Vela: dispara compra en segundos con ticks @bookTicker sin esperar 5 minutos al cierre de vela', async (t) => {
  const { engine, ex } = await setupFlash(t);
  await engine.runFlashCycle(); // carga caché de velas 5m en calma (100 USDT)
  assert.equal(engine.state.positions.length, 0);

  // A mitad de la vela ocurre un desplome súbito en el libro de órdenes WebSocket
  Object.assign(ex.prices, { BTCUSDT: 97.9, ETHUSDT: 97.6, SOLUSDT: 95.2, XRPUSDT: 96.1, ADAUSDT: 98.1, LINKUSDT: 97.5 });
  for (const sym of COINS) {
    engine.lastMarketSnapshot.bookTickers[sym] = { symbol: sym, bidPrice: ex.prices[sym], askPrice: ex.prices[sym] };
  }
  engine.flash.lastLiveCheckAt = 0;
  await engine.flash.onRealtimeBookTick();

  assert.deepEqual(engine.state.positions.map((p) => p.symbol), ['SOLUSDT', 'XRPUSDT']);
});

test('Gear 2 Bidireccional: genera VENTA (SHORT 1x) y COMPRA (LONG) en 15m + 4h con flujo CVD', () => {
  const M15 = 15 * 60_000;
  const H4 = 4 * 3600_000;
  const now = Date.UTC(2026, 11, 28, 18, 0);

  const makeTrendSeries = ({ dir = -1, speed = 0.003, accel48 = 1.0, setupTrigger = false }) => {
    const bars = [];
    let px = 100;
    for (let i = 0; i < 230; i++) {
      const barSpeed = i >= 180 && i <= 218 ? speed * accel48 : speed;
      const nextPx = px * (1 + dir * barSpeed);
      const openTime = now - (230 - i) * M15;
      bars.push({
        openTime,
        closeTime: openTime + M15 - 1,
        open: px,
        high: Math.max(px, nextPx) * 1.0012,
        low: Math.min(px, nextPx) * 0.9988,
        close: nextPx,
        volume: 100,
        takerBuyVolume: dir < 0 ? 43 : 57
      });
      px = nextPx;
    }
    if (setupTrigger) {
      // Calcular EMA20 en bars.length - 6 y hacer un retroceso gradual de 3 barras hacia EMA20 (sube RSI14 > 35 con CHOP < 44)
      const k = 2 / 21;
      let e20 = bars[0].close;
      for (let idx = 1; idx <= bars.length - 6; idx++) e20 = bars[idx].close * k + e20 * (1 - k);

      const anchor = bars[bars.length - 6].close;
      for (let stepIdx = 1; stepIdx <= 3; stepIdx++) {
        const b = bars[bars.length - 6 + stepIdx];
        const frac = stepIdx / 3;
        const targetClose = anchor + (e20 - anchor) * (1.02 * frac);
        b.open = bars[bars.length - 7 + stepIdx].close;
        b.close = targetClose;
        b.high = Math.max(b.open, b.close, stepIdx === 3 && dir < 0 ? e20 * 1.002 : 0) * 1.0004;
        b.low = Math.min(b.open, b.close, stepIdx === 3 && dir > 0 ? e20 * 0.998 : Infinity) * 0.9996;
        b.takerBuyVolume = 50;
      }

      const prev = bars[bars.length - 3];
      const trig = bars[bars.length - 2];
      if (dir < 0) {
        trig.open = prev.close;
        trig.high = prev.close * 1.0003;
        trig.close = Math.min(prev.low, e20) * 0.9965; // giro limpio bajo EMA20 y bajo prev.low sin sobreextender RSI14 (<34)
        trig.low = trig.close * 0.9995;
        trig.volume = 280;
        trig.takerBuyVolume = 85; // CVD 3 barras <= 0.485
      } else {
        trig.open = prev.close;
        trig.low = prev.close * 0.9997;
        trig.close = Math.max(prev.high, e20) * 1.0035; // giro limpio sobre EMA20 y sobre prev.high sin sobreextender RSI14 (>66)
        trig.high = trig.close * 1.0005;
        trig.volume = 280;
        trig.takerBuyVolume = 195; // CVD 3 barras >= 0.52
      }
      bars[bars.length - 1].closeTime = now + 60_000;
    }
    return bars;
  };

  const make4h = (dir) =>
    Array.from({ length: 220 }, (_, i) => {
      const px = 100 * (1 + dir * 0.004 * i);
      const openTime = now - (220 - i) * H4;
      return { openTime, closeTime: openTime + H4 - 1, open: px, high: px * 1.005, low: px * 0.995, close: px, volume: 500 };
    });

  // 1) Caso Bajista -> Señal VENTA (SHORT 1x)
  const bear15m = {
    BTCUSDT: makeTrendSeries({ dir: -1, speed: 0.0016 }),
    ETHUSDT: makeTrendSeries({ dir: -1, speed: 0.0017 }),
    BNBUSDT: makeTrendSeries({ dir: -1, speed: 0.0015 }),
    SOLUSDT: makeTrendSeries({ dir: -1, speed: 0.0024, accel48: 1.9, setupTrigger: true }),
    XRPUSDT: makeTrendSeries({ dir: -1, speed: 0.0023, accel48: 1.85, setupTrigger: true })
  };
  const bear4h = Object.fromEntries(Object.keys(bear15m).map((s) => [s, make4h(-1)]));
  const shortRes = evaluateFlashSniper15m({ candles15mBySymbol: bear15m, candles4hBySymbol: bear4h, allowShort: true, nowMs: now });
  assert.equal(shortRes.regime, 'CASCADA_BAJISTA_SHORT');
  const shortSig = shortRes.candidates.find((c) => c.side === 'SHORT');
  assert.ok(shortSig, 'debe detectar señal SHORT 1x en los rezagados');
  assert.ok(shortSig.tp1 < shortSig.entryPrice && shortSig.stopLoss > shortSig.entryPrice);

  // 2) Caso Alcista -> Señal COMPRA (LONG)
  const bull15m = {
    BTCUSDT: makeTrendSeries({ dir: 1, speed: 0.0016 }),
    ETHUSDT: makeTrendSeries({ dir: 1, speed: 0.0017 }),
    BNBUSDT: makeTrendSeries({ dir: 1, speed: 0.0015 }),
    SOLUSDT: makeTrendSeries({ dir: 1, speed: 0.0024, accel48: 1.9, setupTrigger: true }),
    XRPUSDT: makeTrendSeries({ dir: 1, speed: 0.0023, accel48: 1.85, setupTrigger: true })
  };
  const bull4h = Object.fromEntries(Object.keys(bull15m).map((s) => [s, make4h(1)]));
  const longRes = evaluateFlashSniper15m({ candles15mBySymbol: bull15m, candles4hBySymbol: bull4h, allowShort: true, nowMs: now });
  assert.equal(longRes.regime, 'IMPULSO_ALCISTA_LONG');
  const longSig = longRes.candidates.find((c) => c.side === 'LONG');
  assert.ok(longSig, 'debe detectar señal LONG en los líderes');
  assert.ok(longSig.tp1 > longSig.entryPrice && longSig.stopLoss < longSig.entryPrice);
});

test('Gear 3 Arbitraje Triangular: captura spread real neto tras 3 comisiones e ignora spreads normales o ficticios', async (t) => {
  const { engine } = await setupFlash(t);
  // 1) Con precios en equilibrio no ejecuta nada
  const balanced = {
    BTCUSDT: { bidPrice: 100_000, askPrice: 100_010 },
    ETHUSDT: { bidPrice: 2_500, askPrice: 2_500.5 },
    ETHBTC: { bidPrice: 0.025, askPrice: 0.025005 }
  };
  assert.equal(evaluateLiveTriangularArb({ bookTickers: balanced, feeRate: 0.00075 }).actionableCount, 0);

  // 2) Precios simulados planos (todos a 50, como en mocks de prueba) se descartan por filtro de cordura (>1.5%)
  const fakeFlat = {
    BTCUSDT: { bidPrice: 50, askPrice: 50 },
    ETHUSDT: { bidPrice: 50, askPrice: 50 },
    ETHBTC: { bidPrice: 50, askPrice: 50 }
  };
  assert.equal(evaluateLiveTriangularArb({ bookTickers: fakeFlat, feeRate: 0.00075 }).actionableCount, 0);

  // 3) Dislocación real de +0.48% bruto en ETHUSDT cubre las 3 comisiones (3×0.075% = 0.225%) + 0.03% colchón => captura instantánea
  Object.assign(engine.lastMarketSnapshot.bookTickers, {
    BTCUSDT: { bidPrice: 100_000, askPrice: 100_000 },
    ETHBTC: { bidPrice: 0.025, askPrice: 0.025 },
    ETHUSDT: { bidPrice: 2_512, askPrice: 2_513 } // 1 / 100000 / 0.025 * 2512 = 1.0048 (+0.48% bruto)
  });
  const beforeCash = engine.state.cashUsdt;
  engine.flash.lastArbCheckAt = 0;
  await engine.flash.onRealtimeBookTick();

  assert.equal(engine.state.flash.arbCapturesCount, 1);
  assert.ok(engine.state.cashUsdt > beforeCash, 'incrementa caja con arbitraje neto de 3 patas');
  assert.equal(engine.state.closedTrades.at(-1).exitType, 'TRIANGULAR_ARB_3LEG');
});

test('LIVE_SPOT con dinero real: Turbo Flash compra, coloca stop nativo del 8.5% en Binance y respeta pausa/freno', async (t) => {
  const { engine, ex, close5m } = await setupFlash(t, { live: true, usdt: 90 });
  assert.deepEqual([engine.state.settings.mode, engine.state.settings.strategyEngine], ['LIVE_SPOT', 'turbo_flash']);

  close5m({ BTCUSDT: 98.0, ETHUSDT: 97.7, SOLUSDT: 95.0, XRPUSDT: 96.0, ADAUSDT: 98.1, LINKUSDT: 97.6 });
  await engine.runFlashCycle();

  assert.deepEqual(engine.state.positions.map((p) => p.symbol), ['SOLUSDT', 'XRPUSDT']);
  const stops = ex.openOrders().map((o) => [o.symbol, o.type, Number(o.stopPrice.toFixed(2))]);
  assert.deepEqual(stops, [
    ['SOLUSDT', 'STOP_LOSS', Number((95 * (1 - FLASH.reboundStopPct / 100)).toFixed(2))],
    ['XRPUSDT', 'STOP_LOSS', Number((96 * (1 - FLASH.reboundStopPct / 100)).toFixed(2))]
  ]);

  // Botón Cerrar Todo liquida en Binance y pausa Turbo Flash hasta reanudar
  await engine.panicCloseAll();
  assert.equal(engine.state.positions.length, 0);
  assert.ok(engine.flash.status().paused);
  await engine.resumeStrategy();
  assert.equal(engine.flash.status().paused, null);
});

test('Selector de 3 Modos (Shield 25% · Balanced 33% · Apex 72%): Apex dispara más rápido y concentra mayor capital 1x', async (t) => {
  // Caída rápida moderada (-1.65% mediana, SOL -2.35%): Escudo Conservador espera (-2.05%), Apex Agresivo 1x (-1.50%) entra y asigna 72%
  const { engine: shieldEng, close5m: closeShield } = await setupFlash(t, { usdt: 100 });
  await shieldEng.updateSettings({ flashProfile: 'shield' });
  assert.equal(shieldEng.flash.status().slotSharePct, 25);
  assert.equal(shieldEng.flash.status().maxDrawdownPct, 12);
  closeShield({ BTCUSDT: 98.4, ETHUSDT: 98.3, SOLUSDT: 97.5, XRPUSDT: 97.8, ADAUSDT: 98.5, LINKUSDT: 98.3 });
  await shieldEng.runFlashCycle();
  assert.equal(shieldEng.state.positions.length, 0, 'Escudo Conservador filtra sacudidas suaves');

  const { engine: apexEng, close5m: closeApex } = await setupFlash(t, { usdt: 100 });
  const totalEq = apexEng.computePortfolioSummary().totalEquityUsdt;
  await apexEng.updateSettings({ flashProfile: 'apex' });
  assert.equal(apexEng.flash.status().slotSharePct, 72);
  assert.equal(apexEng.flash.status().maxDrawdownPct, 20);
  closeApex({ BTCUSDT: 98.4, ETHUSDT: 98.3, SOLUSDT: 97.2, XRPUSDT: 97.6, ADAUSDT: 98.5, LINKUSDT: 98.3 });
  await apexEng.runFlashCycle();
  assert.ok(apexEng.state.positions.length >= 1, 'Apex Agresivo 1x captura la oportunidad rápida');
  const firstPos = apexEng.state.positions[0];
  assert.ok(Math.abs(firstPos.costBasisUsdt - totalEq * 0.72) < 0.5, `asigna 72% compuesto 1x (${firstPos.costBasisUsdt} vs ${totalEq * 0.72})`);
});

test('Modo 4 Full 100% Sin Miedo + Simulador Miedo al 100%: opera micro-movimientos en PAPER_PRO, cosecha 100% en TP1 y está bloqueado con dinero real', async (t) => {
  const { engine, ex, close5m } = await setupFlash(t, { usdt: 100 });
  await engine.updateSettings({ flashProfile: 'fearless100' });
  assert.equal(engine.flash.status().slotSharePct, 92);

  // Micro-caída rápida de -0.9% mediana (SOL -1.4%): los otros 3 modos esperan, pero Full 100% entra ya para probar en vivo
  close5m({ BTCUSDT: 99.2, ETHUSDT: 99.1, SOLUSDT: 98.6, XRPUSDT: 98.9, ADAUSDT: 99.2, LINKUSDT: 99.1 });
  await engine.runFlashCycle();
  assert.equal(engine.state.positions.length, 1);
  const pos = engine.state.positions[0];
  assert.equal(pos.symbol, 'SOLUSDT');

  // Al primer tick que toca TP1, cosecha el 100% completo de SOLUSDT de inmediato (TAKE_PROFIT_1_FULL)
  ex.prices.SOLUSDT = pos.tp1 + 0.02;
  engine.tickThrottleMap.clear();
  await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: pos.tp1 + 0.02, askPrice: pos.tp1 + 0.03 });
  assert.equal(engine.state.positions.find((p) => p.symbol === 'SOLUSDT'), undefined, 'cierra el 100% de SOLUSDT al instante en TP1');
  const closedSol = engine.state.closedTrades.find((tr) => tr.symbol === 'SOLUSDT');
  assert.equal(closedSol.exitType, 'TAKE_PROFIT_1_FULL');
  assert.ok(closedSol.netPnlUsdt > 0);

  // Seguridad: al cerrar posiciones de prueba y activar dinero real LIVE_SPOT, baja automáticamente a Apex 1x y prohíbe Full 100%
  await engine.panicCloseAll();
  await engine.activateLivePilot({ mode: 'LIVE_SPOT', pilotCapitalCop: 300_000, confirmRiskAcknowledgement: true });
  assert.equal(engine.state.settings.flashProfile, 'apex');
  await assert.rejects(engine.updateSettings({ flashProfile: 'fearless100' }), /Solo Simulación|exclusivo para pruebas/i);

  // Simulador instantáneo de Miedo al 100% evalúa los 4 modos con comisiones reales
  const stress = await engine.flash.runFear100Stress();
  assert.equal(stress.results.length, 4);
  assert.ok(stress.results.every((r) => typeof r.netCop === 'number' && r.totalTrades > 0));
});
