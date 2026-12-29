import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import * as binance from '../src/binance.js';
import { PulsoQuantEngine } from '../src/engine.js';
import { CANDLE_MS, REBOUND } from '../src/rebound.js';
import { createFakeBinance } from './fake-binance.js';
import { candlesWithTrend } from './velas.js';

const SIN_ESPERA = { confirmDelaysMs: [0, 0] };
const COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'LINKUSDT'];
/** Cae todo el mercado: la mediana baja 5%. De más a menos caída: SOL, XRP, LINK, ETH, BTC, ADA. */
const PANIC = { BTCUSDT: 96, ETHUSDT: 95, SOLUSDT: 88, XRPUSDT: 90, ADAUSDT: 99, LINKUSDT: 94 };
/** La mediana baja 3.1%: no es pánico. */
const DIP = { BTCUSDT: 98, ETHUSDT: 96.9, SOLUSDT: 95, XRPUSDT: 96, ADAUSDT: 99, LINKUSDT: 96.8 };

/** Motor real con las funciones reales de binance.js contra un Binance en memoria con 6 monedas a 100 USDT. */
async function setup(t, { testnet = false, live = false, usdt = 100, own = {} } = {}) {
  const ex = createFakeBinance({ price: 100, usdt });
  Object.assign(ex.coins, own); // monedas que la persona ya tenía en su cuenta
  ex.stepSizes.ADAUSDT = '0.05'; // se negocia por lotes grandes
  let open = Date.UTC(2026, 11, 28, 15, 0); // apertura de la vela en curso
  const flat = (openTime, price = 100) => ({ openTime, open: price, high: price, low: price, close: price });
  COINS.forEach((symbol, i) => {
    ex.prices[symbol] = 100;
    ex.dailyVolumes[symbol] = 1000 - i;
    ex.candles[symbol] = Array.from({ length: 61 }, (_, k) => flat(open - (60 - k) * CANDLE_MS));
  });
  t.mock.method(globalThis, 'fetch', ex.fetch);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-rebote-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const market = {
    ...binance,
    submitSpotOrder: (order) => binance.submitSpotOrder({ ...order, ...SIN_ESPERA }),
    placeExchangeProtectiveStop: (order) => binance.placeExchangeProtectiveStop({ ...order, ...SIN_ESPERA }),
    fetchSpotBalance: (query) => binance.fetchSpotBalance({ ...query, ...SIN_ESPERA }),
    fetchBookTickers: async (symbols) => Object.fromEntries(symbols.map((symbol) => [symbol, { symbol, bidPrice: ex.prices[symbol], askPrice: ex.prices[symbol] }]))
  };

  const ctx = { ex, market, dataDir };
  /** Cierra la vela en curso con esos precios (los demás no cambian) y abre la siguiente. */
  ctx.close = (closes = {}, lows = {}) => {
    for (const symbol of COINS) {
      const candle = ex.candles[symbol].at(-1);
      candle.close = closes[symbol] ?? candle.open;
      candle.high = Math.max(candle.open, candle.close);
      candle.low = Math.min(candle.open, candle.close, lows[symbol] ?? Infinity);
      ex.candles[symbol].push(flat(open + CANDLE_MS, candle.close));
      ex.prices[symbol] = candle.close;
    }
    open += CANDLE_MS;
  };
  ctx.cycle = () => ctx.engine.runReboundCycle();
  /** Cierra una vela y deja actuar al bot. */
  ctx.next = async (closes, lows) => {
    ctx.close(closes, lows);
    await ctx.cycle();
  };
  ctx.restart = async () => {
    ctx.engine = new PulsoQuantEngine({ dataDir, marketClient: market });
    await ctx.engine.init();
    ctx.engine.secrets = { ...ctx.engine.secrets, binanceApiKey: 'k', binanceApiSecret: 's', telegramBotToken: '' };
  };
  await ctx.restart();
  await ctx.engine.updateSettings({ strategyEngine: 'panic_rebound' });
  if (testnet || live) await ctx.engine.activateLivePilot({ mode: live ? 'LIVE_SPOT' : 'TESTNET_SPOT', pilotCapitalCop: 150_000, confirmRiskAcknowledgement: live });
  return ctx;
}

const held = (engine) => engine.state.positions.map((p) => p.symbol.replace('USDT', ''));
const position = (engine, coin) => engine.state.positions.find((p) => p.symbol === `${coin}USDT`);
const near = (actual, expected, margin, message) => assert.ok(Math.abs(actual - expected) <= margin, `${message || ''} ${actual} ≈ ${expected}`);

test('simulación: en un pánico compra las 2 que más cayeron y 2 más si sigue en la vela siguiente', async (t) => {
  const { engine, next, cycle } = await setup(t);
  const capital = engine.state.cashUsdt;
  await next(PANIC);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);
  near(position(engine, 'SOL').costBasisUsdt, capital / 4, 0.3);
  await cycle();
  assert.deepEqual(held(engine), ['SOL', 'XRP'], 'cada vela se atiende una sola vez');
  await next();
  assert.deepEqual(held(engine), ['SOL', 'XRP', 'LINK', 'ETH']);
  await next();
  assert.equal(engine.state.positions.length, 4);
});

test('el motor sin cliente de prueba, como arranca en el servidor, también revisa el mercado y compra', async (t) => {
  const ctx = await setup(t);
  ctx.engine = new PulsoQuantEngine({ dataDir: ctx.dataDir });
  await ctx.engine.init();
  await ctx.next(PANIC);
  assert.equal(ctx.engine.rebound.status().problem, null);
  assert.deepEqual(held(ctx.engine), ['SOL', 'XRP']);
});

test('con el mercado tranquilo no compra, aunque una moneda se hunda sola', async (t) => {
  const { engine, next } = await setup(t);
  await next({ SOLUSDT: 60 });
  await next({ SOLUSDT: 50, XRPUSDT: 98 });
  assert.deepEqual(held(engine), []);
});

test('con BTC al alza también compra una caída de 3% en una hora; a la baja, no', async (t) => {
  for (const [averagesAbove, expected] of [[2, ['SOL', 'XRP']], [1, []]]) {
    const { engine, market, next } = await setup(t);
    market.fetchKlines = async () => candlesWithTrend(averagesAbove, 100);
    await engine.runTrendCycle();
    await next(DIP);
    assert.deepEqual(held(engine), expected, `BTC sobre ${averagesAbove} de sus promedios`);
  }
});

test('vende al primer cierre que recupera la mitad de la caída', async (t) => {
  const { engine, next } = await setup(t);
  const capital = engine.state.cashUsdt;
  await next(PANIC); // SOL a 88 desde 100: objetivo 94
  await next({ SOLUSDT: 93.9 });
  assert.ok(position(engine, 'SOL'));
  await next({ SOLUSDT: 97 });
  assert.equal(position(engine, 'SOL'), undefined);
  const [trade] = engine.state.closedTrades;
  assert.deepEqual([trade.symbol, trade.exitType, trade.exitPrice], ['SOLUSDT', 'REBOUND_TARGET', 97]);
  const invested = engine.state.positions.reduce((sum, p) => sum + p.costBasisUsdt, 0);
  near(trade.netPnlUsdt, engine.state.cashUsdt + invested - capital, 0.001, 'ganancia = cambio de saldo');
});

test('vende a las 4 horas aunque no haya recuperado', async (t) => {
  const { engine, next } = await setup(t);
  await next(PANIC);
  for (let i = 1; i < 48; i++) await next();
  assert.ok(position(engine, 'SOL'), 'a las 3 h 55 min sigue abierta');
  await next();
  assert.equal(position(engine, 'SOL'), undefined);
  assert.equal(engine.state.closedTrades[0].exitType, 'REBOUND_TIME');
});

test('simulación: si la vela tocó el stop, vende al precio del stop aunque después haya subido', async (t) => {
  const { engine, next } = await setup(t);
  await next(PANIC);
  await next({ SOLUSDT: 70 }, { SOLUSDT: 55 });
  const [trade] = engine.state.closedTrades;
  assert.equal(trade.exitType, 'STOP_LOSS');
  near(trade.exitPrice, 88 * 0.7 * 0.995, 0.01);
});

test('en Binance deja un stop 30% abajo en cada compra, y la cartera cuadra con la cuenta', async (t) => {
  const { engine, ex, next } = await setup(t, { testnet: true });
  const outside = ex.usdt - engine.state.cashUsdt;
  await next(PANIC);
  assert.deepEqual(ex.openOrders().map((o) => [o.symbol, o.type, o.stopPrice]), [['SOLUSDT', 'STOP_LOSS', 61.6], ['XRPUSDT', 'STOP_LOSS', 63]]);
  near(position(engine, 'SOL').quantity, ex.coins.SOL, 1e-8);
  await next({ SOLUSDT: 95, XRPUSDT: 96 });
  assert.equal(position(engine, 'SOL'), undefined);
  assert.equal(position(engine, 'XRP'), undefined);
  assert.ok(ex.openOrders().every((o) => !['SOLUSDT', 'XRPUSDT'].includes(o.symbol)));
  const invested = engine.state.positions.reduce((sum, p) => sum + p.costBasisUsdt, 0);
  near(engine.state.cashUsdt, ex.usdt - outside, 0.001, `invertido ${invested}`);
});

test('no compra una moneda si, después de la comisión, su stop quedaría bajo el mínimo de Binance', async (t) => {
  const { engine, ex, next } = await setup(t, { testnet: true });
  await next({ ...PANIC, ADAUSDT: 80 });
  assert.deepEqual(held(engine), ['SOL']);
  assert.equal(ex.filled('BUY').length, 1);
  assert.ok(engine.state.events.some((e) => /ADAUSDT.*stop/.test(e.message)));
});

test('si una venta falla, la repite sin dejar de comprar lo que toca en esa vela', async (t) => {
  const { engine, market, next, cycle } = await setup(t, { testnet: true });
  await next(PANIC);
  const { submitSpotOrder } = market;
  market.submitSpotOrder = (order) => (order.side === 'SELL' ? Promise.reject(new Error('Market is closed.')) : submitSpotOrder(order));
  await next({ SOLUSDT: 97 });
  assert.deepEqual(held(engine), ['SOL', 'XRP', 'LINK', 'ETH']);
  assert.match(engine.rebound.status().problem, /SOLUSDT.*Market is closed/);
  market.submitSpotOrder = submitSpotOrder;
  await cycle();
  assert.deepEqual(held(engine), ['XRP', 'LINK', 'ETH']);
  assert.equal(engine.rebound.status().problem, null);
});

test('una diferencia de redondeo con el saldo de Binance no retrasa la compra', async (t) => {
  const { engine, ex, next } = await setup(t, { testnet: true, usdt: 40.12345 });
  let reads = 0;
  const { fetch } = ex;
  t.mock.method(globalThis, 'fetch', (url, opts) => {
    if (new URL(url).pathname === '/api/v3/account') reads += 1;
    return fetch(url, opts);
  });
  assert.ok(engine.state.cashUsdt > ex.usdt);
  await next(PANIC);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);
  assert.equal(reads, 1);
});

test('si salta el stop en Binance lo registra y no vuelve a comprar esa moneda en 30 días', async (t) => {
  const ctx = await setup(t, { testnet: true });
  await ctx.next(PANIC);
  ctx.ex.triggerStops(60, 'SOLUSDT');
  await ctx.next({ SOLUSDT: 60, BTCUSDT: 90, ETHUSDT: 89, XRPUSDT: 80, ADAUSDT: 90, LINKUSDT: 88 });
  const trade = ctx.engine.state.closedTrades.find((x) => x.symbol === 'SOLUSDT');
  assert.equal(trade.exitType, 'STOP_LOSS');
  await ctx.next();
  await ctx.restart();
  await ctx.next();
  assert.equal(held(ctx.engine).includes('SOL'), false);
  assert.deepEqual(ctx.engine.rebound.status().vetoes, ['SOLUSDT']);
});

test('corte de luz justo al comprar: registra esa compra una sola vez, con su stop y su salida', async (t) => {
  const ctx = await setup(t, { testnet: true });
  ctx.ex.failNextOrder = 'corte';
  await ctx.next(PANIC);
  assert.deepEqual(held(ctx.engine), [], 'todavía no sabe si la compra se ejecutó');
  ctx.ex.offline = false;
  await ctx.restart();
  await ctx.cycle();
  assert.deepEqual(held(ctx.engine), ['SOL']);
  assert.equal(ctx.ex.filled('BUY').length, 1);
  assert.deepEqual(ctx.ex.openOrders().map((o) => [o.symbol, o.stopPrice]), [['SOLUSDT', 61.6]]);
  await ctx.next({ SOLUSDT: 94.5 });
  assert.equal(ctx.engine.state.closedTrades[0].exitType, 'REBOUND_TARGET');
});

test('con el computador apagado más de 4 horas, vende al volver a encenderlo', async (t) => {
  const ctx = await setup(t);
  await ctx.next(PANIC);
  for (let i = 0; i < 60; i++) ctx.close();
  await ctx.restart();
  await ctx.cycle();
  assert.deepEqual(held(ctx.engine), []);
  assert.equal(ctx.engine.state.closedTrades.at(-1).exitType, 'REBOUND_TIME');
});

test('si cierras una posición a mano, no la vuelve a comprar en ese pánico', async (t) => {
  const { engine, next } = await setup(t);
  await next(PANIC);
  await engine.closePosition(position(engine, 'SOL').id);
  await next();
  await next();
  assert.deepEqual(held(engine), ['XRP', 'LINK', 'ETH', 'BTC']);
});

test('el botón de pánico vende todo y pausa hasta que la persona lo reanude', async (t) => {
  const { engine, next } = await setup(t);
  await next(PANIC);
  await engine.panicCloseAll();
  await next();
  assert.deepEqual(held(engine), []);
  assert.match(engine.rebound.status().paused.reason, /Cerrar Todo/);
  await engine.resumeStrategy();
  await next();
  assert.ok(engine.state.positions.length > 0);
});

test('freno: si la cartera cae hasta el límite, vende todo y se pausa', async (t) => {
  const { engine, next } = await setup(t);
  await engine.updateSettings({ riskGuards: { reboundMaxDrawdownPct: 10 } });
  await next(PANIC);
  await next();
  await next({ SOLUSDT: 70, XRPUSDT: 72, LINKUSDT: 75, ETHUSDT: 76 });
  assert.deepEqual(held(engine), []);
  assert.match(engine.rebound.status().paused.reason, /límite 10%/);
  await next(PANIC);
  assert.deepEqual(held(engine), []);
});

test('con dinero real compra, deja el stop en Binance y vende sin tocar las monedas que la persona ya tenía', async (t) => {
  const own = { BTC: 0.0033, ETH: 0.0215, SOL: 1.5, XRP: 20 };
  const { engine, ex, next } = await setup(t, { live: true, own });
  assert.deepEqual([engine.state.settings.mode, engine.state.settings.strategyEngine], ['LIVE_SPOT', 'panic_rebound']);
  const outside = ex.usdt - engine.state.cashUsdt;
  await next(PANIC);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);
  assert.deepEqual(ex.openOrders().map((o) => [o.symbol, o.stopPrice]), [['SOLUSDT', 61.6], ['XRPUSDT', 63]]);
  near(position(engine, 'SOL').quantity, ex.coins.SOL - own.SOL, 1e-8);
  ex.triggerStops(60, 'SOLUSDT'); // el stop de SOL se ejecuta solo en Binance
  await next({ SOLUSDT: 60, XRPUSDT: 97, BTCUSDT: 99, ETHUSDT: 99, LINKUSDT: 99 });
  assert.deepEqual(engine.state.closedTrades.map((x) => [x.symbol, x.exitType, x.mode]).sort(), [['SOLUSDT', 'STOP_LOSS', 'LIVE_SPOT'], ['XRPUSDT', 'REBOUND_TARGET', 'LIVE_SPOT']]);
  for (const coin of Object.keys(own)) near(ex.coins[coin], own[coin], 1e-5, coin); // solo sobra el redondeo del lote
  for (const coin of Object.keys(own)) assert.ok(ex.coins[coin] >= own[coin], coin);
  near(engine.state.cashUsdt, ex.usdt - outside, 0.001);
});

test('con dinero real avisa enseguida si Binance deja de aceptar la llave, sin esperar a la próxima compra', async (t) => {
  const { engine, ex, next, cycle } = await setup(t, { live: true });
  await next();
  assert.equal(engine.rebound.status().problem, null);
  ex.keyRejected = true;
  await next();
  assert.match(engine.rebound.status().problem, /cambió la IP/);
  ex.keyRejected = false;
  await cycle();
  assert.equal(engine.rebound.status().problem, null);
  await next(PANIC);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);
});

test('con dinero real avisa si faltan USDT en Spot y, si vuelven, sigue con todo el capital', async (t) => {
  const { engine, ex, next, cycle } = await setup(t, { live: true, usdt: 40 });
  ex.usdt -= 30;
  await next();
  assert.match(engine.rebound.status().problem, /faltan \$30\.00 USDT/);
  ex.usdt += 30;
  await cycle();
  assert.equal(engine.rebound.status().problem, null);
  await next(PANIC);
  assert.equal(engine.state.initialCapitalUsdt, 40);
  near(position(engine, 'SOL').costBasisUsdt, 10, 0.3);
});

test('mientras una compra esté sin confirmar no da por gastado ese USDT', async (t) => {
  const { engine, ex, next, cycle } = await setup(t, { live: true, usdt: 40 });
  const capital = engine.state.initialCapitalUsdt;
  const { fetch } = ex;
  let ordersDown = true;
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const asksForOrder = (opts.method || 'GET') === 'GET' && new URL(url).pathname === '/api/v3/order';
    return ordersDown && asksForOrder ? new Response('{}', { status: 500 }) : fetch(url, opts);
  });
  ex.failNextOrder = 'timeout-ejecutada';
  await next(PANIC);
  assert.ok(engine.state.pendingBuy);
  await next();
  ordersDown = false;
  await cycle();
  assert.equal(engine.state.initialCapitalUsdt, capital);
  assert.ok(position(engine, 'SOL'));
});

test('con dinero real usa la estrategia corta o la de tendencia, la que la persona eligió; Omega no', async (t) => {
  for (const [chosen, used] of [['panic_rebound', 'panic_rebound'], ['btc_trend', 'btc_trend'], ['omega', 'btc_trend']]) {
    const { engine } = await setup(t);
    await engine.updateSettings({ strategyEngine: chosen });
    await engine.activateLivePilot({ mode: 'LIVE_SPOT', confirmRiskAcknowledgement: true });
    assert.equal(engine.state.settings.strategyEngine, used);
  }
  const { engine } = await setup(t, { live: true });
  await engine.updateSettings({ strategyEngine: 'btc_trend' });
  await engine.updateSettings({ strategyEngine: 'panic_rebound' });
  await assert.rejects(engine.updateSettings({ strategyEngine: 'omega' }), /dinero real/);
  assert.equal(engine.rebound.canTrade(), true);
});

test('si la vela nueva todavía no abrió o faltan datos, pide repetir y no decide con una vela a medias', async (t) => {
  const { engine, ex, close, cycle } = await setup(t);
  assert.equal(await cycle(), true);
  assert.equal(await cycle(), false, 'no hay vela nueva');
  for (const [symbol, price] of Object.entries(PANIC)) Object.assign(ex.candles[symbol].at(-1), { close: price, low: price });
  assert.equal(await cycle(), false);
  assert.deepEqual(held(engine), []);
  ex.offline = true;
  assert.equal(await cycle(), false);
  ex.offline = false;
  close(PANIC);
  assert.equal(await cycle(), true);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);

  const { candles } = ex;
  ex.candles = Object.fromEntries(Object.entries(candles).map(([symbol, list]) => [symbol, list.slice(0, -1)]));
  assert.equal(await cycle(), false, 'Binance respondió con datos atrasados');
  ex.candles = candles;
  assert.equal(await cycle(), false);
  assert.deepEqual(held(engine), ['SOL', 'XRP'], 'la misma vela no se compra otra vez');
});

test('si faltan las velas de la mayoría de las monedas, no da el pánico por descartado: lo repite', async (t) => {
  const { engine, ex, close, cycle } = await setup(t);
  close(PANIC);
  const { candles } = ex;
  ex.candles = { SOLUSDT: candles.SOLUSDT, XRPUSDT: candles.XRPUSDT };
  assert.equal(await cycle(), false);
  ex.candles = candles;
  assert.equal(await cycle(), true);
  assert.deepEqual(held(engine), ['SOL', 'XRP']);
});

test('las monedas que valen fracciones de centavo conservan su precio en el historial', async (t) => {
  const { engine, ex, next } = await setup(t);
  for (const candle of ex.candles.SOLUSDT) for (const key of ['open', 'high', 'low', 'close']) candle[key] = 0.0000104;
  await next({ ...PANIC, SOLUSDT: 0.00000912 });
  await next({ SOLUSDT: 0.0000103 });
  const [trade] = engine.state.closedTrades;
  assert.deepEqual([trade.entryPrice, trade.exitPrice], [0.00000912, 0.0000103]);
});

test('una cartera nueva en simulación empieza con el rebote; una vieja con dinero real pasa a la tendencia, en pausa', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-rebote-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const load = async () => {
    const engine = new PulsoQuantEngine({ dataDir, marketClient: {} });
    await engine.init();
    return engine.state;
  };
  assert.equal((await load()).settings.strategyEngine, 'panic_rebound');
  await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify({ version: 7, settings: { mode: 'LIVE_SPOT' }, positions: [], cashUsdt: 40 }));
  const real = await load();
  assert.equal(real.settings.strategyEngine, 'btc_trend');
  assert.ok(real.trend.paused);
});

test('elige las monedas una vez al mes con el volumen de los 30 días anteriores', async (t) => {
  const { engine, ex, next } = await setup(t);
  ex.dailyVolumes.NVDABUSDT = 9999;
  await next();
  assert.deepEqual(engine.state.rebound.coins.symbols, COINS);
  ex.dailyVolumes = { BTCUSDT: 1 };
  await next();
  assert.deepEqual(engine.state.rebound.coins.symbols, COINS, 'no cambia dentro del mes');
});

test('el panel ve cómo está el mercado frente al límite de compra y el valor actual de lo comprado', async (t) => {
  const { engine, next } = await setup(t);
  await next({ BTCUSDT: 99, ETHUSDT: 98, SOLUSDT: 97, XRPUSDT: 98, ADAUSDT: 99, LINKUSDT: 98 });
  const status = engine.rebound.status();
  assert.deepEqual([status.enabled, status.canTrade, status.panic, status.coins], [true, true, false, 6]);
  assert.deepEqual(status.windows.map((w) => [w.minutes, Math.round(w.marketPct), w.dropPct, w.active]), [[15, -2, 3.5, true], [30, -2, 5, true], [60, -2, 6, true], [60, -2, 3, false]]);
  await next(PANIC);
  await next({ SOLUSDT: 91 });
  assert.equal(engine.computePortfolioSummary().openPositions.find((p) => p.symbol === 'SOLUSDT').currentPrice, 91);
  assert.ok(engine.getDashboardPayload().rebound.lastPanicAt);
  assert.equal(REBOUND.slots, 4);
});

test('el panel se entera en vivo de cada vela y también de los fallos', async (t) => {
  const { engine, ex, cycle, close } = await setup(t);
  const seen = [];
  engine.streamListeners.add((event, payload) => event === 'rebound' && seen.push(payload.problem));
  close();
  await cycle();
  ex.offline = true;
  await cycle();
  assert.equal(seen.length, 2);
  assert.equal(seen[0], null);
  assert.match(seen[1], /Rebote de pánico/);
});
