import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import { PulsoQuantEngine } from '../src/engine.js';
import { simulateOmegaMultiMonth } from '../src/autonomous-omega.js';

const near = (actual, expected, margin) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} ≈ ${expected}`);

/** Bolsa de mentira: todo se ejecuta al precio pedido, sin diferencial. */
function createMarket(overrides = {}) {
  const flat = Array.from({ length: 300 }, (_, i) => ({ openTime: i, closeTime: i, open: 50, high: 50, low: 50, close: 50, volume: 1 }));
  const market = {
    price: 50,
    orders: [],
    fetchKlines: async () => structuredClone(flat),
    fetchColombiaMarketContext: async () => ({ usdtCopRate: 3520 }),
    fetch24hTickers: async () => ({}),
    async fetchBookTickers(symbols) {
      return Object.fromEntries(symbols.map((symbol) => [symbol, { symbol, bidPrice: market.price, askPrice: market.price }]));
    },
    async submitSpotOrder({ symbol, side, rawQty, referencePrice }) {
      market.orders.push({ symbol, side });
      const quoteQty = rawQty * referencePrice;
      return { orderId: market.orders.length, status: 'FILLED', executedQty: rawQty, netQty: rawQty, avgFillPrice: referencePrice, quoteQty, costUsdt: quoteQty, netQuoteQty: quoteQty, commissionUsdt: 0 };
    },
    async placeExchangeProtectiveStop() {
      return { placed: true, stopOrderId: 1 };
    },
    async verifyBinanceCredentials() {
      return { connected: true, environment: 'BINANCE_SPOT_LIVE', canTrade: true, canWithdraw: false, withdrawCheckOk: true, usdtFree: 100 };
    },
    ...overrides
  };
  return market;
}

async function createEngine(t, { market = createMarket(), savedState = null, settings = {} } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-seguridad-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  if (savedState) await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(savedState));
  const engine = new PulsoQuantEngine({ dataDir, marketClient: market });
  await engine.init();
  engine.secrets = { ...engine.secrets, binanceApiKey: 'k', binanceApiSecret: 's' };
  Object.assign(engine.state.settings, settings);
  return engine;
}

const omegaSignal = { ready: true, candidates: [{ symbol: 'SOLUSDT', side: 'LONG', suggestedUsdt: 20, tp1: 60, tp2: 70, stopLoss: 45 }] };

test('Omega opera en simulación si se elige, pero nunca abre operaciones con dinero real', async (t) => {
  for (const [mode, expected] of [['PAPER_PRO', 1], ['LIVE_SPOT', 0]]) {
    const engine = await createEngine(t, { settings: { strategyEngine: 'omega', mode } });
    engine.recomputeOmegaAutonomousState = () => omegaSignal;
    engine.lastMarketSnapshot.bookTickers = await engine.market.fetchBookTickers(['SOLUSDT']);
    await engine.autoAllocateBestSignals();
    assert.equal(engine.state.positions.length, expected, mode);
  }
});

test('con otra estrategia elegida, Omega no abre operaciones', async (t) => {
  for (const strategyEngine of ['btc_trend', 'panic_rebound']) {
    const engine = await createEngine(t, { settings: { strategyEngine } });
    engine.recomputeOmegaAutonomousState = () => omegaSignal;
    engine.lastMarketSnapshot.bookTickers = await engine.market.fetchBookTickers(['SOLUSDT']);
    await engine.autoAllocateBestSignals();
    assert.equal(engine.state.positions.length, 0, strategyEngine);
  }
});

test('los futuros con dinero real están desactivados y Omega no se puede elegir con dinero real', async (t) => {
  const engine = await createEngine(t, { settings: { strategyEngine: 'btc_trend' } });
  await assert.rejects(engine.activateLivePilot({ mode: 'LIVE_FUTURES_1X', confirmRiskAcknowledgement: true }), /futuros/i);
  engine.state.settings.mode = 'LIVE_SPOT';
  await assert.rejects(engine.updateSettings({ strategyEngine: 'omega' }), /dinero real/i);
  assert.equal(engine.state.settings.strategyEngine, 'btc_trend');
});

test('conectar Binance solo se puede con el asistente, y un cambio rechazado no guarda nada a medias', async (t) => {
  const engine = await createEngine(t);
  await assert.rejects(
    engine.updateSettings({ maxOrderCop: 99_000, mode: 'LIVE_SPOT', forceLiveOverride: true }),
    /Semáforo Institucional/
  );
  assert.equal(engine.state.settings.mode, 'PAPER_PRO');
  assert.notEqual(engine.state.settings.maxOrderCop, 99_000);
});

test('el asistente exige comprobar el permiso de retiros y solo cuenta USDT', async (t) => {
  const cred = { connected: true, environment: 'BINANCE_SPOT_LIVE', canTrade: true, canWithdraw: false, withdrawCheckOk: false, usdtFree: 100 };
  const engine = await createEngine(t, { market: createMarket({ verifyBinanceCredentials: async () => cred }) });
  const activate = () => engine.activateLivePilot({ mode: 'LIVE_SPOT', confirmRiskAcknowledgement: true });
  await assert.rejects(activate(), /retiro/i);
  Object.assign(cred, { withdrawCheckOk: true, usdtFree: 3, usdcFree: 500 });
  await assert.rejects(activate(), /USDT/);
  assert.equal(engine.state.settings.mode, 'PAPER_PRO');
  cred.usdtFree = 100;
  await activate();
  assert.equal(engine.state.settings.mode, 'LIVE_SPOT');
});

test('el tope por orden siempre alcanza para una posición con stop', async (t) => {
  const engine = await createEngine(t);
  await engine.activateLivePilot({ mode: 'LIVE_SPOT', maxOrderCop: 25_000, confirmRiskAcknowledgement: true });
  assert.equal(engine.state.settings.maxOrderCop, 35_000);
  await engine.updateSettings({ maxOrderCop: 20_000 });
  assert.equal(engine.state.settings.maxOrderCop, 35_000);
});

test('conectado a Binance no se reinicia la cartera, y con posiciones abiertas no se cambia de modo ni de estrategia', async (t) => {
  const engine = await createEngine(t, { settings: { mode: 'LIVE_SPOT' } });
  await assert.rejects(engine.resetPortfolio(), /Binance/);
  await engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 20 });
  await assert.rejects(engine.updateSettings({ mode: 'PAPER_PRO' }), /posiciones abiertas/i);
  engine.state.settings.mode = 'PAPER_PRO';
  await assert.rejects(engine.updateSettings({ strategyEngine: 'omega' }), /posiciones abiertas/i);
});

test('una operación sin movimiento pierde exactamente las dos comisiones, en largo y en corto', async (t) => {
  const engine = await createEngine(t, { settings: { feeTier: 'standard', useSmartMaker: true } });
  for (const side of ['LONG', 'SHORT']) {
    const before = engine.state.cashUsdt;
    const pos = await engine.openPosition({ symbol: 'SOLUSDT', side, amountUsdt: 20 });
    near(engine.computePortfolioSummary().unrealizedPnlUsdt, -0.04, 0.0002);
    const trade = await engine.closePosition(pos.id);
    near(trade.netPnlUsdt, -0.04, 0.0002);
    near(trade.feesUsdt, 0.04, 0.0002);
    near(engine.state.cashUsdt - before, trade.netPnlUsdt, 0.0001);
  }
});

test('la caja no crece sola con intereses que Binance no paga', async (t) => {
  const engine = await createEngine(t, { settings: { enableTreasuryEarn: true } });
  const before = engine.state.cashUsdt;
  engine.state.lastTreasuryAccrualTs = Date.now() - 365 * 86_400_000;
  await engine.scanMarketAndManage();
  assert.equal(engine.state.cashUsdt, before);
});

test('la auditoría de Omega tampoco suma intereses que Binance no paga', () => {
  const HOUR = 3_600_000;
  const flat = Array.from({ length: 400 }, (_, i) => ({ openTime: i * HOUR, closeTime: (i + 1) * HOUR - 1, open: 50, high: 50, low: 50, close: 50, volume: 1 }));
  const candles1hBySymbol = Object.fromEntries(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'].map((symbol) => [symbol, flat]));
  const result = simulateOmegaMultiMonth({ candles1hBySymbol, capitalCop: 150_000 });
  assert.equal(result.totalTrades, 0);
  assert.equal(result.finalCapitalCop, 150_000);
});

test('cada escaneo envía al panel el estado de la tendencia', async (t) => {
  const engine = await createEngine(t);
  const sent = [];
  engine.addStreamListener((name, data) => name === 'matrix' && sent.push(data));
  await engine.scanMarketAndManage();
  assert.equal(sent[0].trend.signal.ready, true);
});

test('si Binance no responde queda un solo aviso en la bitácora, y vuelve a avisar si falla otra vez', async (t) => {
  const market = createMarket();
  const { fetch24hTickers } = market;
  const offline = async () => { throw new Error('sin red'); };
  const engine = await createEngine(t, { market });
  const scan = async (tickers) => {
    market.fetch24hTickers = tickers;
    await engine.runBackgroundScan();
    return engine.state.events.filter((e) => /sin red/.test(e.message)).length;
  };
  assert.equal(await scan(offline), 1);
  assert.equal(await scan(offline), 1);
  assert.equal(await scan(fetch24hTickers), 1);
  assert.equal(await scan(offline), 2);
});

test('no abre dos posiciones en el mismo par', async (t) => {
  const engine = await createEngine(t);
  await engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 10 });
  await assert.rejects(engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 10 }), /SOLUSDT/);
  assert.equal(engine.state.positions.length, 1);
});

test('los aciertos solo cuentan operaciones cerradas con el mismo tipo de dinero', async (t) => {
  const engine = await createEngine(t);
  engine.state.closedTrades = [
    { mode: 'PAPER_PRO', netPnlUsdt: 1 },
    { mode: 'PAPER_PRO', netPnlUsdt: -1 },
    { mode: 'LIVE_SPOT', netPnlUsdt: -5 }
  ];
  const pos = await engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 10 });
  pos.tp1Hit = true;
  const paper = engine.computePortfolioSummary();
  assert.equal(paper.goalWinRate.currentPct, 50);
  assert.equal(paper.goalWinRate.total, 2);
  assert.equal(paper.goalWinRate.certifiedAvgWrPct, null, 'sin pares certificados no se inventa un porcentaje');
  engine.state.settings.mode = 'LIVE_SPOT';
  assert.deepEqual(engine.computePortfolioSummary().closedTrades.map((trade) => trade.netPnlUsdt), [-5]);
});

test('el límite diario se mide desde el valor de la cartera al empezar el día', async (t) => {
  const engine = await createEngine(t);
  engine.computePortfolioSummary();
  assert.equal(engine.computePortfolioSummary().dailyLossPct, 0);
  engine.state.cashUsdt *= 0.95;
  near(engine.computePortfolioSummary().dailyLossPct, 5, 0.01);
  await assert.rejects(engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 10 }), /diari/i);
});

test('después de un stop, la matriz respeta la espera antes de volver a entrar', async (t) => {
  const engine = await createEngine(t, { settings: { strategyEngine: 'omega', autopilotOmega: false } });
  engine.lastMarketSnapshot.mtfMatrix = [
    { symbol: 'SOLUSDT', masterAction: 'BUY', bestCertification: { certified: true, profitFactor: 2 }, tradePlan: { tp1: 60, tp2: 70, stopLoss: 45 } }
  ];
  engine.lastMarketSnapshot.bookTickers = await engine.market.fetchBookTickers(['SOLUSDT']);
  engine.lastCloseCooldownMap.set('SOLUSDT', { ts: Date.now(), wasStopLoss: true });
  await engine.autoAllocateBestSignals();
  assert.equal(engine.state.positions.length, 0);
  engine.lastCloseCooldownMap.clear();
  await engine.autoAllocateBestSignals();
  assert.equal(engine.state.positions.length, 1);
});

test('si Binance rechaza una venta automática, avisa y espera en vez de insistir con cada precio', async (t) => {
  const market = createMarket();
  const engine = await createEngine(t, { market, settings: { mode: 'LIVE_SPOT' } });
  await engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 20, stopLoss: 45, tp1: 60, tp2: 70 });
  let attempts = 0;
  market.submitSpotOrder = async () => {
    attempts += 1;
    throw new Error('Filter failure');
  };
  for (let i = 0; i < 3; i++) {
    engine.tickThrottleMap.clear();
    await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: 44, askPrice: 44 });
  }
  assert.equal(attempts, 1);
  assert.equal(engine.state.positions.length, 1);
  assert.equal(engine.state.events.filter((e) => e.level === 'ERROR').length, 1);
});

test('el botón de pánico cierra todo lo que puede y dice qué no pudo cerrar', async (t) => {
  const market = createMarket();
  const engine = await createEngine(t, { market, settings: { mode: 'LIVE_SPOT', strategyEngine: 'btc_trend' } });
  await engine.openPosition({ symbol: 'SOLUSDT', amountUsdt: 15 });
  await engine.openPosition({ symbol: 'ETHUSDT', amountUsdt: 15 });
  const { submitSpotOrder } = market;
  market.submitSpotOrder = (order) => {
    if (order.symbol === 'SOLUSDT') throw new Error('Filter failure');
    return submitSpotOrder(order);
  };
  await assert.rejects(engine.panicCloseAll(), /SOLUSDT.*Filter failure/);
  assert.deepEqual(engine.state.positions.map((p) => p.symbol), ['SOLUSDT']);
  assert.ok(engine.state.trend.paused, 'la tendencia no puede recomprar después del pánico');
});

test('guardar varias veces a la vez deja un archivo completo', async (t) => {
  const engine = await createEngine(t);
  await Promise.all(Array.from({ length: 20 }, () => engine.persistState()));
  assert.equal(JSON.parse(await fs.readFile(engine.statePath, 'utf8')).version, 7);
});

test('si el archivo de la cartera está dañado, no arranca con una cartera nueva ni lo pisa', async (t) => {
  const engine = await createEngine(t);
  await fs.writeFile(engine.statePath, Buffer.alloc(200)); // lo que puede dejar un corte de luz
  await assert.rejects(new PulsoQuantEngine({ dataDir: engine.dataDir, marketClient: engine.market }).init(), /state\.json/);
  assert.equal((await fs.readFile(engine.statePath)).length, 200);
});

test('si otro programa retiene el archivo un instante, espera y lo lee', async (t) => {
  const engine = await createEngine(t);
  engine.state.cashUsdt = 12.5;
  await engine.persistState();
  const { readFile } = fs;
  let locked = 2;
  t.mock.method(fs, 'readFile', async (...args) => {
    if (locked-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return readFile(...args);
  });
  const next = new PulsoQuantEngine({ dataDir: engine.dataDir, marketClient: engine.market });
  await next.init();
  assert.equal(next.state.cashUsdt, 12.5);
});

test('cada guardado conserva una copia del anterior', async (t) => {
  const engine = await createEngine(t);
  engine.state.cashUsdt = 1;
  await engine.persistState();
  engine.state.cashUsdt = 2;
  await engine.persistState();
  assert.equal(JSON.parse(await fs.readFile(`${engine.statePath}.bak`, 'utf8')).cashUsdt, 1);
  assert.equal(JSON.parse(await fs.readFile(engine.statePath, 'utf8')).cashUsdt, 2);
});

test('una posición real guardada sin stop lo recibe en el primer ciclo', async (t) => {
  const market = createMarket();
  const stops = [];
  market.placeExchangeProtectiveStop = async (order) => {
    if (!order.testOnly) stops.push(order.symbol);
    return { placed: true, stopOrderId: 1 };
  };
  const pos = { id: 'POS-1', symbol: 'SOLUSDT', side: 'LONG', mode: 'LIVE_SPOT', avgEntryPrice: 50, lastPrice: 50, quantity: 0.4, initialCostBasisUsdt: 20, costBasisUsdt: 20, stopLoss: 45, exchangeStopOrderId: null };
  const savedState = { version: 7, initialCapitalCop: 150_000, initialCapitalUsdt: 44, cashUsdt: 24, peakEquityUsdt: 44, positions: [pos], closedTrades: [], events: [], settings: { mode: 'LIVE_SPOT' } };
  const engine = await createEngine(t, { market, savedState });
  await engine.runTrendCycle();
  await engine.runTrendCycle();
  assert.deepEqual(stops, ['SOLUSDT']);
});

test('conectado a Binance, rechaza llaves de otra cuenta o con permiso de retiros sin guardar nada', async (t) => {
  const cred = { connected: true, environment: 'BINANCE_SPOT_LIVE', canTrade: true, canWithdraw: false, withdrawCheckOk: true, usdtFree: 100, accountId: 1 };
  const engine = await createEngine(t, { market: createMarket({ verifyBinanceCredentials: async () => cred }) });
  await engine.activateLivePilot({ mode: 'LIVE_SPOT', confirmRiskAcknowledgement: true });
  const change = () => engine.updateSettings({ binanceApiKey: 'otra', binanceApiSecret: 'otra', maxOrderCop: 99_000 });
  cred.accountId = 2;
  await assert.rejects(change(), /otra cuenta/);
  Object.assign(cred, { accountId: 1, canWithdraw: true });
  await assert.rejects(change(), /retiro/i);
  assert.equal(engine.secrets.binanceApiKey, 'k');
  assert.notEqual(engine.state.settings.maxOrderCop, 99_000);
  cred.canWithdraw = false;
  await change();
  assert.equal(engine.secrets.binanceApiKey, 'otra');
});

test('si Telegram rechaza el formato, el aviso se reenvía como texto', async (t) => {
  const engine = await createEngine(t);
  Object.assign(engine.secrets, { telegramBotToken: '1:x', telegramChatId: '2' });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    sent.push(JSON.parse(body));
    return { ok: !sent.at(-1).parse_mode, status: sent.at(-1).parse_mode ? 400 : 200 };
  });
  assert.equal((await engine.sendTelegramAlert('Modo PAPER_PRO')).sent, true);
  assert.deepEqual(sent.map((m) => m.parse_mode), ['Markdown', undefined]);
});

test('al actualizar, una cartera con dinero real queda en pausa y los futuros reales vuelven a simulación', async (t) => {
  const saved = (mode) => ({ version: 7, initialCapitalCop: 150_000, initialCapitalUsdt: 44, cashUsdt: 44, peakEquityUsdt: 44, positions: [], closedTrades: [], events: [], settings: { mode, feeTier: 'zero_maker' } });
  const live = await createEngine(t, { savedState: saved('LIVE_SPOT') });
  assert.ok(live.state.trend.paused, 'el usuario no eligió esta estrategia para su dinero real');
  assert.equal(live.state.settings.strategyEngine, 'btc_trend');
  assert.equal(live.getFeeRate(), 0.001);
  const paper = await createEngine(t, { savedState: saved('PAPER_PRO') });
  assert.equal(paper.state.trend.paused, null);
  const futures = await createEngine(t, { savedState: saved('LIVE_FUTURES_1X') });
  assert.equal(futures.state.settings.mode, 'PAPER_PRO');
});
