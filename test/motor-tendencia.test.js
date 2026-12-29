import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import * as binance from '../src/binance.js';
import { PulsoQuantEngine } from '../src/engine.js';
import { createFakeBinance } from './fake-binance.js';
import { candlesWithTrend } from './velas.js';

const PRICE = 50_000;
const SIN_ESPERA = { confirmDelaysMs: [0, 0] };

/** Motor real con las órdenes reales de binance.js contra una cuenta de Binance en memoria. */
async function setup(t, { averagesAbove = 4, live = false, usdt = 100 } = {}) {
  const ex = createFakeBinance({ price: PRICE, usdt });
  t.mock.method(globalThis, 'fetch', ex.fetch);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-tendencia-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const ctx = { ex, day: 0 };
  let candles = candlesWithTrend(averagesAbove, PRICE);
  const market = {
    ...binance,
    submitSpotOrder: (order) => binance.submitSpotOrder({ ...order, ...SIN_ESPERA }),
    placeExchangeProtectiveStop: (order) => binance.placeExchangeProtectiveStop({ ...order, ...SIN_ESPERA }),
    fetchSpotBalance: (query) => binance.fetchSpotBalance({ ...query, ...SIN_ESPERA }),
    fetchKlines: async () => candles,
    fetchPaginatedKlines: async () => candles,
    fetchBookTickers: async () => ({ BTCUSDT: { symbol: 'BTCUSDT', bidPrice: ex.price, askPrice: ex.price } }),
    fetchColombiaMarketContext: async () => {
      throw new Error('sin datos de Colombia');
    }
  };
  ctx.nextDay = (above, price = ex.price) => {
    ex.price = price;
    candles = candlesWithTrend(above, price, ++ctx.day);
  };
  /** Equivale a apagar y volver a encender el computador: solo sobrevive lo guardado en disco. */
  ctx.restart = async () => {
    ctx.engine = new PulsoQuantEngine({ dataDir, marketClient: market });
    await ctx.engine.init();
    ctx.engine.secrets = { ...ctx.engine.secrets, binanceApiKey: 'k', binanceApiSecret: 's', telegramBotToken: '' };
  };
  await ctx.restart();
  await ctx.engine.updateSettings({ strategyEngine: 'btc_trend' });
  if (live) await ctx.engine.activateLivePilot({ mode: 'LIVE_SPOT', pilotCapitalCop: 150_000, maxOrderCop: 150_000, confirmRiskAcknowledgement: true });
  return ctx;
}

const position = (engine) => engine.state.positions.find((p) => p.strategyId === 'btc_trend');
const near = (actual, expected, margin, message) => assert.ok(Math.abs(actual - expected) <= margin, `${message || ''} ${actual} ≈ ${expected}`);

test('simulación: compra la fracción que indica la tendencia y decide una sola vez por vela diaria', async (t) => {
  const { engine, ex } = await setup(t, { averagesAbove: 2 });
  const capital = engine.state.cashUsdt;
  await engine.runTrendCycle();
  near(position(engine).costBasisUsdt, capital / 2, 0.6);
  near(engine.state.cashUsdt + position(engine).costBasisUsdt, capital, 0.001);
  const { quantity } = position(engine);
  ex.price = 80_000;
  await engine.runTrendCycle();
  assert.equal(position(engine).quantity, quantity, 'el mismo día no vuelve a operar aunque cambie el precio');
});

test('simulación: baja la exposición, sale y registra una sola operación con la ganancia real', async (t) => {
  const { engine, nextDay } = await setup(t, { averagesAbove: 4 });
  const capital = engine.state.cashUsdt;
  await engine.runTrendCycle();
  nextDay(2, 60_000);
  await engine.runTrendCycle();
  const summary = engine.computePortfolioSummary();
  near(position(engine).quantity * 60_000, summary.totalEquityUsdt / 2, 0.8);
  nextDay(0, 55_000);
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  assert.equal(engine.state.closedTrades.length, 1);
  near(engine.state.closedTrades[0].netPnlUsdt, engine.state.cashUsdt - capital, 0.002, 'ganancia = cambio de saldo');
  assert.ok(engine.state.closedTrades[0].feesUsdt > 0);
});

test('dinero real: deja en Binance un stop 25% bajo el cierre y lo actualiza con cada vela diaria', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 1);
  assert.deepEqual(ex.openOrders().map((o) => [o.type, o.stopPrice]), [['STOP_LOSS', 37_500]]);
  nextDay(4, 52_000);
  await engine.runTrendCycle();
  assert.deepEqual(ex.openOrders().map((o) => o.stopPrice), [39_000]);
});

test('dinero real: la cartera del bot cuadra con la cuenta después de comprar y vender', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  const outside = ex.usdt - engine.state.cashUsdt;
  await engine.runTrendCycle();
  near(position(engine).quantity, ex.btc, 1e-8);
  nextDay(2, 60_000);
  await engine.runTrendCycle();
  near(position(engine).quantity, ex.btc, 1e-8);
  nextDay(0, 58_000);
  await engine.runTrendCycle();
  near(engine.state.cashUsdt, ex.usdt - outside, 0.001);
  assert.equal(ex.openOrders().length, 0);
});

test('dinero real: el resto de BTC que Binance no deja vender se suma a la siguiente compra', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  nextDay(0);
  await engine.runTrendCycle();
  assert.ok(ex.btc > 0 && ex.btc < 0.00001, `resto ${ex.btc}`);
  nextDay(4);
  await engine.runTrendCycle();
  near(position(engine).quantity, ex.btc, 1e-8);
});

test('el panel sabe cuánto BTC tienes de verdad y si saltó el stop', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  const seen = () => { const { btcPct, stoppedOut } = engine.trend.status(); return [btcPct, stoppedOut]; };
  assert.deepEqual(seen(), [100, false]);
  ex.triggerStops(36_000);
  await engine.runTrendCycle();
  assert.deepEqual(seen(), [0, true]);
  nextDay(2, 40_000);
  await engine.runTrendCycle();
  const [btcPct, stoppedOut] = seen();
  near(btcPct, 50, 1);
  assert.equal(stoppedOut, false);
});

test('dinero real: si el stop vendió con el computador apagado, lo registra y no vende ni recompra ese día', async (t) => {
  const ctx = await setup(t, { live: true });
  await ctx.engine.runTrendCycle();
  ctx.ex.triggerStops(36_000);
  await ctx.restart();
  await ctx.engine.runTrendCycle();
  const { engine, ex } = ctx;
  assert.equal(position(engine), undefined);
  assert.equal(engine.state.closedTrades[0].exitType, 'STOP_LOSS');
  assert.equal(engine.state.closedTrades[0].exitPrice, 36_000);
  assert.deepEqual([ex.filled('BUY').length, ex.filled('SELL').length], [1, 1]);
  ctx.nextDay(4, 40_000);
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 2, 'con un cierre nuevo la regla vuelve a decidir');
});

test('dinero real: un corte de luz durante la compra no la duplica ni la pierde', async (t) => {
  const ctx = await setup(t, { live: true });
  ctx.ex.failNextOrder = 'corte';
  await ctx.engine.runTrendCycle();
  assert.equal(position(ctx.engine), undefined);
  ctx.ex.offline = false;
  await ctx.restart();
  await ctx.engine.runTrendCycle();
  assert.equal(ctx.ex.filled('BUY').length, 1);
  near(position(ctx.engine).quantity, ctx.ex.btc, 1e-8);
  assert.equal(ctx.ex.openOrders().length, 1, 'la compra recuperada también queda con stop');
});

test('dinero real: un corte de luz durante la venta no la repite', async (t) => {
  const ctx = await setup(t, { live: true });
  await ctx.engine.runTrendCycle();
  ctx.nextDay(0, 55_000);
  ctx.ex.failNextOrder = 'corte';
  await ctx.engine.runTrendCycle();
  ctx.ex.offline = false;
  await ctx.restart();
  await ctx.engine.runTrendCycle();
  assert.equal(ctx.ex.filled('SELL').length, 1);
  assert.equal(position(ctx.engine), undefined);
  assert.equal(ctx.engine.state.closedTrades[0].exitPrice, 55_000);
});

test('dinero real: si Binance rechaza el stop, avisa y lo vuelve a intentar en el siguiente ciclo', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  ex.failNextOrder = null;
  const place = engine.market.placeExchangeProtectiveStop;
  engine.market.placeExchangeProtectiveStop = async () => {
    throw new Error('Filter failure');
  };
  await engine.runTrendCycle();
  assert.equal(ex.openOrders().length, 0);
  assert.ok(engine.state.events.some((e) => e.level === 'ERROR' && /stop/i.test(e.message)));
  engine.market.placeExchangeProtectiveStop = place;
  await engine.runTrendCycle();
  assert.equal(ex.openOrders().length, 1);
});

test('dinero real: si vendiste el BTC por tu cuenta, el bot se da por enterado y se pausa', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  ex.openOrders()[0].status = 'CANCELED';
  ex.btc = 0;
  nextDay(0);
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  assert.equal(engine.state.closedTrades[0].exitType, 'EXTERNAL');
  assert.ok(engine.state.trend.paused);
  assert.equal(ex.filled('SELL').length, 0);
});

test('dinero real: si vendiste todo el BTC a mano, al mover el stop lo registra y se pausa', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  ex.openOrders()[0].status = 'CANCELED';
  ex.usdt += ex.btc * ex.price;
  ex.btc = 0;
  nextDay(4, 51_000);
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  assert.equal(engine.state.closedTrades[0].exitType, 'EXTERNAL');
  assert.ok(engine.state.trend.paused);
});

test('dinero real: al reanudar cuenta solo el USDT que de verdad hay en Binance', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  ex.openOrders()[0].status = 'CANCELED';
  ex.btc = 0; // se llevó el BTC a otra parte: a la cuenta no volvió ningún USDT
  ex.usdt = 20;
  nextDay(0);
  await engine.runTrendCycle();
  await engine.resumeStrategy();
  assert.equal(engine.state.cashUsdt, 20);
  nextDay(4);
  await engine.runTrendCycle();
  near(ex.filled('BUY')[1].quote, 20, 0.6);
});

test('dinero real: la compra está siempre en disco, como orden pendiente o como posición', async (t) => {
  const { engine } = await setup(t, { live: true });
  engine.state.trend.dustQty = 0.000005;
  const saved = [];
  const { fetchSpotBalance } = engine.market;
  engine.market.fetchSpotBalance = async (query) => {
    if (query.asset !== 'BTC') return fetchSpotBalance(query);
    await engine.persistState();
    saved.push(JSON.parse(await fs.readFile(engine.statePath, 'utf8')));
    return fetchSpotBalance(query);
  };
  await engine.runTrendCycle();
  assert.equal(saved.length, 1);
  assert.ok(saved[0].pendingBuy || saved[0].positions.length, 'un corte en este momento perdería la compra');
  assert.equal(engine.state.pendingBuy, null);
});

test('dinero real: si el lote mínimo de BTC no deja operar tan poco, lo dice y espera al siguiente cierre', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true, averagesAbove: 2 });
  await engine.runTrendCycle();
  engine.state.settings.maxOrderCop = 20_000;
  nextDay(4, 120_000);
  await engine.runTrendCycle();
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 1);
  assert.equal(engine.state.events.filter((e) => /mínimo de Binance/.test(e.message)).length, 1);
  assert.ok(engine.state.trend.lastCloseTime);
});

test('dinero real: un tope por orden que no permite un stop válido no compra, y lo dice', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  engine.state.settings.maxOrderCop = 25_000; // $7.10: el stop quedaría en $5.30 y tras redondear el lote, por debajo de $5
  await engine.runTrendCycle();
  assert.equal(ex.orders.length, 0);
  assert.ok(engine.state.events.some((e) => /por orden/.test(e.message)));
});

test('dinero real: si vendiste parte del BTC a mano, el stop cubre lo que queda', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  await engine.runTrendCycle();
  ex.openOrders()[0].status = 'CANCELED';
  ex.btc -= 0.00025;
  nextDay(4, 51_000);
  await engine.runTrendCycle();
  assert.deepEqual(ex.openOrders().map((o) => [o.qty, o.stopPrice]), [[0.00059, 38_250]]);
});

test('dinero real: una compra recuperada antes de conocer su comisión también queda con stop', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  Object.assign(ex, { failNextOrder: 'timeout-ejecutada', tradesDelayed: true });
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 1);
  assert.deepEqual(ex.openOrders().map((o) => o.qty), [0.00084]);
});

test('dinero real: si el precio ya está bajo el stop y Binance no lo acepta, vende en ese ciclo', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  await engine.runTrendCycle();
  ex.openOrders()[0].status = 'CANCELED';
  ex.price = 36_000;
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  assert.equal(engine.state.closedTrades[0].exitType, 'STOP_LOSS');
  assert.equal(ex.filled('SELL').length, 1);
});

test('dinero real: si el stop nuevo no cumple el mínimo de Binance, conserva el anterior', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  await engine.runTrendCycle();
  position(engine).stopLoss = 5_000;
  await engine.protectPosition(position(engine));
  assert.deepEqual(ex.openOrders().map((o) => o.stopPrice), [37_500]);
  assert.ok(engine.state.events.some((e) => e.level === 'ERROR' && /mínimo de Binance/.test(e.message)));
});

test('dinero real: si gastaste USDT por tu cuenta, compra con lo que queda, mueve el stop y no lo cuenta como pérdida', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true, averagesAbove: 2, usdt: 42 });
  await engine.runTrendCycle();
  ex.usdt -= 5;
  nextDay(4);
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 2);
  assert.ok(ex.usdt < 1, `quedan $${ex.usdt}`);
  near(engine.state.cashUsdt, ex.usdt, 0.001);
  const { drawdownPct, goalGrowth } = engine.computePortfolioSummary();
  assert.ok(drawdownPct < 1, `caída ${drawdownPct}%`);
  assert.ok(goalGrowth.netGainPct > -1, `resultado ${goalGrowth.netGainPct}%`);
});

test('dinero real: aunque falle la compra del día, el stop sube con el nuevo cierre', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true, averagesAbove: 2 });
  await engine.runTrendCycle();
  nextDay(4, 60_000);
  const { submitSpotOrder } = engine.market;
  engine.market.submitSpotOrder = async () => {
    throw new Error('Filter failure');
  };
  await engine.runTrendCycle();
  assert.deepEqual(ex.openOrders().map((o) => o.stopPrice), [45_000]);
  engine.market.submitSpotOrder = submitSpotOrder;
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 2, 'reintenta la compra con la misma vela');
});

test('dinero real: reanudar confirma primero la compra pendiente y no la cobra dos veces', async (t) => {
  const { engine, ex } = await setup(t, { live: true, usdt: 42 });
  ex.failNextOrder = 'corte';
  await engine.runTrendCycle();
  ex.offline = false;
  await engine.panicCloseAll();
  await engine.resumeStrategy();
  await engine.runTrendCycle();
  near(engine.state.cashUsdt, ex.usdt, 0.02);
  assert.equal(engine.state.trend.paused, null);
  assert.ok(position(engine));
});

test('dinero real: el botón de pánico también vende una compra que estaba sin confirmar', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  ex.failNextOrder = 'corte';
  await engine.runTrendCycle();
  await assert.rejects(engine.panicCloseAll(), /sin confirmar/);
  ex.offline = false;
  await engine.panicCloseAll();
  assert.equal(engine.state.positions.length, 0);
  assert.equal(ex.filled('SELL').length, 1);
});

test('dinero real: un corte durante una compra manual no la pierde ni la deja sin stop', async (t) => {
  const ctx = await setup(t, { live: true, averagesAbove: 0 });
  const { ex } = ctx;
  const buy = () => ctx.engine.openPosition({ symbol: 'BTCUSDT', amountUsdt: 20, stopLoss: 40_000 });
  ex.failNextOrder = 'corte';
  await assert.rejects(buy(), /confirmar/);
  await assert.rejects(buy(), /fetch failed/, 'sin saber qué pasó con la primera no envía otra');
  ex.offline = false;
  await ctx.restart();
  await ctx.engine.runTrendCycle();
  const [pos] = ctx.engine.state.positions;
  near(pos.quantity, ex.btc, 1e-8);
  assert.deepEqual(ex.openOrders().map((o) => o.stopPrice), [40_000]);
  assert.equal(ex.filled('BUY').length, 1);
  near(ctx.engine.state.cashUsdt, 150_000 / 3520 - ex.filled('BUY')[0].quote, 0.001);
});

test('activar dinero real espera a que termine el ciclo en curso: no mezcla posiciones simuladas', async (t) => {
  const { engine } = await setup(t);
  await Promise.all([
    engine.runTrendCycle(),
    engine.activateLivePilot({ mode: 'LIVE_SPOT', confirmRiskAcknowledgement: true }).catch((err) => assert.match(err.message, /Cierra primero/))
  ]);
  for (const pos of engine.state.positions) assert.equal(pos.mode, engine.state.settings.mode);
});

test('dinero real: respeta el máximo por orden al comprar, nunca al vender', async (t) => {
  const { engine, ex, nextDay } = await setup(t, { live: true });
  engine.state.settings.maxOrderCop = 60_000;
  await engine.runTrendCycle();
  near(ex.filled('BUY')[0].quote, 60_000 / 3520, 0.6);
  nextDay(4);
  await engine.runTrendCycle();
  nextDay(0);
  await engine.runTrendCycle();
  assert.equal(ex.filled('SELL').length, 1);
  assert.equal(position(engine), undefined);
});

test('freno: al caer 35% desde el máximo vende todo, se pausa y solo sigue cuando el usuario lo reanuda', async (t) => {
  const { engine, nextDay } = await setup(t);
  await engine.runTrendCycle();
  nextDay(4, 31_000);
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  assert.match(engine.state.trend.paused.reason, /35%/);
  nextDay(4, 40_000);
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined, 'en pausa no compra');
  await engine.resumeStrategy();
  await engine.runTrendCycle();
  assert.ok(position(engine));
  assert.equal(engine.state.trend.paused, null);
});

test('el freno también vende lo que compraste a mano; en pausa puedes volver a comprar por tu cuenta', async (t) => {
  const { engine, nextDay } = await setup(t, { averagesAbove: 0 });
  await engine.runTrendCycle();
  await engine.openPosition({ symbol: 'BTCUSDT', amountUsdt: 40, stopLoss: 20_000, tp1: 90_000, tp2: 95_000 });
  nextDay(0, 30_000);
  await engine.runTrendCycle();
  assert.ok(engine.state.trend.paused);
  assert.equal(engine.state.positions.length, 0);
  engine.state.peakEquityUsdt = engine.state.cashUsdt;
  engine.state.dayStart = null;
  await engine.openPosition({ symbol: 'BTCUSDT', amountUsdt: 10, stopLoss: 20_000 });
  await engine.runTrendCycle();
  assert.equal(engine.state.positions.length, 1);
});

test('una pausa conserva su primer motivo aunque después cierres algo a mano', async (t) => {
  const { engine } = await setup(t);
  await engine.runTrendCycle();
  await engine.trend.pause('la cartera cayó 36%', { sellAll: true });
  await engine.closePosition(position(engine).id);
  assert.match(engine.state.trend.paused.reason, /cayó/);
  assert.equal(engine.state.trend.paused.sellAll, true);
});

test('cerrar a mano o con el botón de pánico pausa la tendencia para que no recompre', async (t) => {
  const { engine, nextDay } = await setup(t);
  await engine.runTrendCycle();
  await engine.closePosition(position(engine).id);
  assert.ok(engine.state.trend.paused);
  await engine.resumeStrategy();
  await engine.runTrendCycle();
  assert.ok(position(engine));
  await engine.panicCloseAll();
  nextDay(4);
  await engine.runTrendCycle();
  assert.equal(engine.state.positions.length, 0);
});

test('la tendencia opera aunque fallen los demás datos del mercado', async (t) => {
  const { engine } = await setup(t);
  await assert.rejects(engine.scanMarketAndManage(), /Colombia/);
  assert.ok(position(engine));
});

test('una caída de la red no cuenta como decisión: reintenta con la misma vela', async (t) => {
  const { engine, ex } = await setup(t, { live: true });
  ex.failNextOrder = 'timeout-perdida';
  await engine.runTrendCycle();
  assert.equal(position(engine), undefined);
  await engine.runTrendCycle();
  assert.equal(ex.filled('BUY').length, 1);
  assert.ok(position(engine));
});

test('el panel recibe la señal, el estado y los resultados históricos de la tendencia', async (t) => {
  const { engine } = await setup(t, { averagesAbove: 1 });
  await engine.runTrendCycle();
  await engine.trend.refreshAudit();
  const { trend } = engine.getDashboardPayload();
  assert.equal(trend.enabled, true);
  assert.equal(trend.signal.targetFraction, 0.25);
  assert.equal(trend.maxDrawdownPct, 35);
  assert.equal(trend.paused, null);
  assert.ok('audit' in trend);
});
