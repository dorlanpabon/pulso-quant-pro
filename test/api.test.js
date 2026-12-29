import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import { PulsoQuantEngine } from '../src/engine.js';
import { createAppServer } from '../src/server.js';

function createMockMarketClient() {
  const book = {
    BTCUSDT: { symbol: 'BTCUSDT', bidPrice: 44990, askPrice: 45000, spreadPct: 0.02, orderbookImbalance: 0.2 },
    ETHUSDT: { symbol: 'ETHUSDT', bidPrice: 1399, askPrice: 1400, spreadPct: 0.07, orderbookImbalance: 0.1 },
    SOLUSDT: { symbol: 'SOLUSDT', bidPrice: 54.9, askPrice: 55.0, spreadPct: 0.18, orderbookImbalance: 0.15 },
    BNBUSDT: { symbol: 'BNBUSDT', bidPrice: 419.8, askPrice: 420.0, spreadPct: 0.05, orderbookImbalance: 0.0 },
    XRPUSDT: { symbol: 'XRPUSDT', bidPrice: 0.73, askPrice: 0.731, spreadPct: 0.14, orderbookImbalance: -0.1 },
    DOGEUSDT: { symbol: 'DOGEUSDT', bidPrice: 0.12, askPrice: 0.1202, spreadPct: 0.16, orderbookImbalance: 0.05 },
    AVAXUSDT: { symbol: 'AVAXUSDT', bidPrice: 5.5, askPrice: 5.51, spreadPct: 0.18, orderbookImbalance: 0.0 },
    PAXGUSDT: { symbol: 'PAXGUSDT', bidPrice: 3680, askPrice: 3682, spreadPct: 0.05, orderbookImbalance: 0.1 }
  };

  return {
    async fetchColombiaMarketContext() {
      return {
        usdtCopRate: 3520,
        usdtCopBid: 3518,
        usdtCopAsk: 3522,
        trmUsdCop: 3500,
        usdtPremiumPct: 0.57,
        fxSignal: 'NEUTRAL',
        fxAdvice: 'Alineado con TRM.',
        fearGreed: { value: 25, classification: 'Extreme Fear', spanishLabel: 'Miedo Extremo' },
        updatedAt: new Date().toISOString()
      };
    },
    async fetchBookTickers() {
      return book;
    },
    async fetch24hTickers() {
      return Object.fromEntries(
        Object.keys(book).map((s) => [s, { symbol: s, lastPrice: book[s].bidPrice, priceChangePercent: 1.5, quoteVolume: 1e8 }])
      );
    },
    async fetchFuturesContext() {
      return { BTCUSDT: { fundingRate: 0.0001, markPrice: 45000 } };
    },
    async fetchKlines(symbol) {
      const base = book[symbol]?.bidPrice || 100;
      return Array.from({ length: 240 }, (_, i) => ({
        openTime: Date.UTC(2026, 0, 1) + i * 900_000,
        closeTime: Date.UTC(2026, 0, 1) + (i + 1) * 900_000 - 1,
        open: base,
        high: base * 1.006,
        low: base * 0.994,
        close: base,
        volume: 1000
      }));
    },
    mockWithdrawEnabled: false,
    spotOrdersLog: [],
    protectiveStopsLog: [],
    async verifyBinanceCredentials({ useTestnet }) {
      return {
        connected: true,
        environment: useTestnet ? 'BINANCE_SPOT_TESTNET' : 'BINANCE_SPOT_LIVE',
        marketType: 'SPOT',
        useTestnet,
        timeOffsetMs: -14,
        canTrade: true,
        canWithdraw: this.mockWithdrawEnabled,
        usdtFree: 120.0,
        bnbFree: 0.05,
        hasBnbFeeDiscount: true,
        balances: [{ asset: 'USDT', free: 120.0, locked: 0 }, { asset: 'BNB', free: 0.05, locked: 0 }]
      };
    },
    async submitSpotOrder({ symbol, side, rawQty, referencePrice }) {
      this.spotOrdersLog.push({ symbol, side, rawQty, referencePrice });
      const quoteQty = rawQty * referencePrice;
      return {
        orderId: 9000 + this.spotOrdersLog.length,
        status: 'FILLED',
        executedQty: rawQty,
        netQty: rawQty,
        avgFillPrice: referencePrice,
        quoteQty,
        costUsdt: quoteQty,
        netQuoteQty: quoteQty,
        commissionUsdt: 0
      };
    },
    async placeExchangeProtectiveStop({ symbol, quantity, stopPrice }) {
      this.protectiveStopsLog.push({ symbol, quantity, stopPrice });
      return { placed: true, stopOrderId: 7000 + this.protectiveStopsLog.length, stopPrice };
    }
  };
}

test('API v3 integración: TP1 tick-a-tick tiempo real, SSE stream, seguridad PIN remota, IA y secretos enmascarados', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-quant-v3-'));
  const engine = new PulsoQuantEngine({ dataDir: tmpDir, marketClient: createMockMarketClient() });
  await engine.init();

  const TEST_PIN = 'TESTPIN8';
  const server = createAppServer({ engine, productionPin: TEST_PIN });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & Production info: en localhost muestra PIN, en remoto (CF-Connecting-IP) oculta PIN
    const localProd = await fetch(`${baseUrl}/api/production-info`).then((r) => r.json());
    assert.equal(localProd.data.productionPin, TEST_PIN);

    const remoteProd = await fetch(`${baseUrl}/api/production-info`, {
      headers: { 'CF-Connecting-IP': '186.154.10.22' }
    }).then((r) => r.json());
    assert.equal(remoteProd.data.productionPin, null);
    assert.equal(remoteProd.data.isRemote, true);

    // 2. Seguridad PIN remota: bloquea POST sin PIN (401) y permite con X-Pulso-Pin válido
    const blocked = await fetch(`${baseUrl}/api/portfolio/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '186.154.10.22' },
      body: JSON.stringify({ capitalCop: 200000 })
    });
    assert.equal(blocked.status, 401);

    const allowed = await fetch(`${baseUrl}/api/portfolio/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '186.154.10.22', 'x-pulso-pin': TEST_PIN },
      body: JSON.stringify({ capitalCop: 200000 })
    }).then((r) => r.json());
    assert.equal(allowed.ok, true);
    assert.equal(allowed.data.portfolio.initialCapitalCop, 200000);

    // 3. Abrir LONG y disparar TP1 (60% + Break-Even) en tiempo real mediante tick WebSocket simulado
    const openRes = await fetch(`${baseUrl}/api/trade/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'SOLUSDT', side: 'LONG', amountCop: 60000, tp1: 56.0, tp2: 58.0, stopLoss: 54.0 })
    }).then((r) => r.json());
    assert.equal(openRes.ok, true);
    const posId = openRes.data.position.id;

    // Simular tick de Binance alcanzando TP1 = $56.2
    await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: 56.2, askPrice: 56.22, spreadPct: 0.03 });
    const updatedPos = engine.state.positions.find((p) => p.id === posId);
    assert.equal(updatedPos.tp1Hit, true, 'Debe marcar TP1 asegurado');
    assert.ok(updatedPos.stopLoss > updatedPos.avgEntryPrice, 'Stop-Loss debe subir automáticamente por encima de Break-Even');

    // Simular cierre por TP2 = $58.1
    engine.tickThrottleMap.set('SOLUSDT', 0);
    await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: 58.1, askPrice: 58.12, spreadPct: 0.03 });
    assert.equal(engine.state.positions.length, 0);
    assert.equal(engine.state.closedTrades.length, 1);
    assert.ok(engine.state.closedTrades[0].netPnlCop > 0, 'Ciclo completo con TP1+TP2 debe cerrar en ganancia neta');

    // 4. Análisis IA local (sin necesidad de GEMINI_API_KEY)
    const aiRes = await fetch(`${baseUrl}/api/ai/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'BTCUSDT' })
    }).then((r) => r.json());
    assert.equal(aiRes.ok, true);
    assert.equal(aiRes.data.thesis.source, 'LOCAL_QUANT_ML');

    // 5. Enmascaramiento de secretos (Binance + Telegram + Gemini)
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        binanceApiKey: 'TESTKEY1234567890ABCD',
        binanceApiSecret: 'SECRET_BINANCE_DO_NOT_LEAK',
        geminiApiKey: 'AIza_SECRET_GEMINI_KEY',
        telegramBotToken: '999:SECRET_TG',
        telegramChatId: '123456'
      })
    }).then((r) => r.json());
    const rawJson = JSON.stringify(setRes);
    assert.equal(rawJson.includes('SECRET_BINANCE_DO_NOT_LEAK'), false);
    assert.equal(rawJson.includes('AIza_SECRET_GEMINI_KEY'), false);
    assert.equal(rawJson.includes('SECRET_TG'), false);
    assert.equal(setRes.data.settings.hasGeminiKey, true);

    // 5B. Semáforo Institucional (/api/production-readiness, /api/forward-test y bloqueo preventivo de LIVE_SPOT)
    const readyRes = await fetch(`${baseUrl}/api/production-readiness`).then((r) => r.json());
    assert.equal(readyRes.ok, true);
    assert.equal(readyRes.data.readyForRealMoney, false);
    assert.equal(readyRes.data.totalGatesCount, 5);

    const blockedLive = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'LIVE_SPOT' })
    });
    assert.equal(blockedLive.status, 500);
    const blockedLiveJson = await blockedLive.json();
    assert.ok(blockedLiveJson.error.includes('Semáforo Institucional'));

    const fwRes = await fetch(`${baseUrl}/api/forward-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 260 })
    }).then((r) => r.json());
    assert.equal(fwRes.ok, true);
    assert.ok(fwRes.data.suite.resultsByTf['15m']);

    const omegaAuditRes = await fetch(`${baseUrl}/api/omega/audit-125d`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages1h: 1 })
    }).then((r) => r.json());
    assert.equal(omegaAuditRes.ok, true);
    assert.equal(omegaAuditRes.data.smartMakerZero.initialCapitalCop, 200000);

    // 5C. Flujo Dinero Real: Escudo Anti-Retiros + Tope Capital Piloto + Orden TP1 y SL Nativo en Binance
    engine.market.mockWithdrawEnabled = true;
    const unsafePilot = await fetch(`${baseUrl}/api/binance/activate-live-pilot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'LIVE_SPOT', pilotCapitalCop: 150000, maxOrderCop: 80000, confirmRiskAcknowledgement: true })
    });
    assert.equal(unsafePilot.status, 500);
    const unsafeJson = await unsafePilot.json();
    assert.ok(unsafeJson.error.includes('ANTI-ROBO'), 'Debe rechazar llaves con permiso de retiro');

    engine.market.mockWithdrawEnabled = false;
    const safePilot = await fetch(`${baseUrl}/api/binance/activate-live-pilot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'LIVE_SPOT', pilotCapitalCop: 150000, maxOrderCop: 80000, confirmRiskAcknowledgement: true })
    }).then((r) => r.json());
    assert.equal(safePilot.ok, true);
    assert.equal(safePilot.data.activatedMode, 'LIVE_SPOT');
    assert.ok(safePilot.data.deployableUsdt < 45, 'Aunque la cuenta tenga $120 USDT, solo autoriza el Tope Piloto (~$42.6 USDT)');

    // Abrir orden LIVE_SPOT ($70.000 COP ≈ $19.8 USDT -> permite cosecha parcial 45% > $5.25 USDT)
    const liveOpen = await fetch(`${baseUrl}/api/trade/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'SOLUSDT', side: 'LONG', amountCop: 70000, tp1: 56.0, tp2: 58.0, stopLoss: 54.0 })
    }).then((r) => r.json());
    assert.equal(liveOpen.ok, true);
    assert.equal(engine.market.spotOrdersLog.length, 1, 'Debe enviar BUY real a Binance');
    assert.equal(engine.market.protectiveStopsLog.length, 1, 'Debe colocar Stop-Loss nativo en Binance al abrir');

    // Simular TP1 en LIVE_SPOT: debe enviar SELL parcial real del 45% a Binance y mover el Stop-Loss nativo a Break-Even
    engine.tickThrottleMap.set('SOLUSDT', 0);
    await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: 56.15, askPrice: 56.18, spreadPct: 0.03 });
    assert.equal(engine.market.spotOrdersLog.length, 2, 'Debe enviar SELL parcial real del 45% en TP1');
    assert.equal(engine.market.spotOrdersLog[1].side, 'SELL');
    assert.equal(engine.market.protectiveStopsLog.length, 2, 'Debe actualizar el Stop-Loss nativo en Binance a Break-Even');

    // Simular TP2 en LIVE_SPOT: debe enviar SELL final del 55% restante
    engine.tickThrottleMap.set('SOLUSDT', 0);
    await engine.handleRealtimeBookTick('SOLUSDT', { symbol: 'SOLUSDT', bidPrice: 58.2, askPrice: 58.25, spreadPct: 0.03 });
    assert.equal(engine.market.spotOrdersLog.length, 3, 'Debe cerrar el 55% restante en Binance al tocar TP2');
    assert.equal(engine.state.positions.length, 0);

    // 6. Stream SSE /api/stream responde con event: tick
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/stream`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value);
    assert.ok(text.includes('event: tick'));
    ac.abort();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
