/**
 * PULSO QUANT PRO v3.1 — Motor Cloud Autónomo 24/7 en Navegador (GitHub Pages)
 * Conecta directamente a https://api.binance.com (CORS *) y wss://stream.binance.com:9443/stream
 * ejecutando los 8 Traders Legendarios, ML Walk-Forward, Matriz 5m/15m/30m/1h y PAPER_PRO en tiempo real.
 */

import { calculateRoundTrip, buildFeeComparisonTable, FEE_TIERS, BINANCE_MIN_NOTIONAL_USDT, getEffectiveFeeRate } from './vendor/fees.js';
import { STRATEGIES } from './vendor/strategies.js';
import { LEGENDS_CATALOG } from './vendor/legends.js';
import { evaluateMultiTimeframeMatrix, generateExecutiveAiThesis, TIMEFRAMES } from './vendor/ai-brain.js';
import { runTournament } from './vendor/backtest.js';
import { runRollingForwardSuite, evaluateProductionReadiness } from './vendor/forward-benchmark.js';
import { evaluateOmegaAutonomousState, simulateOmegaMultiMonth, TIER1_RADAR_GEMS } from './vendor/autonomous-omega.js';
import {
  FLASH_STRATEGY_ID,
  evaluateFlashRebound,
  evaluateFlashSniper15m,
  evaluateLiveTriangularArb,
  getFlashProfile,
  planFlashEntries,
  simulateFear100Scenario
} from './vendor/flash.js';

const TRACKED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT', 'PAXGUSDT'];
const ALL_AUTONOMOUS_SYMBOLS = [...TRACKED_SYMBOLS, ...TIER1_RADAR_GEMS];
const STORAGE_KEY = 'pulso_cloud_state_v70_precision90';
const BINANCE = 'https://api.binance.com';

const TRIANGULAR_ROUTES = [
  { a: 'BTC', b: 'ETH', crossSymbol: 'ETHBTC' },
  { a: 'BTC', b: 'SOL', crossSymbol: 'SOLBTC' },
  { a: 'BTC', b: 'BNB', crossSymbol: 'BNBBTC' },
  { a: 'BTC', b: 'XRP', crossSymbol: 'XRPBTC' },
  { a: 'BTC', b: 'DOGE', crossSymbol: 'DOGEBTC' },
  { a: 'ETH', b: 'SOL', crossSymbol: 'SOLETH' },
  { a: 'ETH', b: 'BNB', crossSymbol: 'BNBETH' },
  { a: 'ETH', b: 'XRP', crossSymbol: 'XRPETH' },
  { a: 'BNB', b: 'SOL', crossSymbol: 'SOLBNB' },
  { a: 'BNB', b: 'XRP', crossSymbol: 'XRPBNB' }
];

export class BrowserCloudEngine {
  constructor({ onTick, onMatrix, onTrade } = {}) {
    this.onTick = onTick || (() => {});
    this.onMatrix = onMatrix || (() => {});
    this.onTrade = onTrade || (() => {});

    this.state = this.loadState();
    this.colombia = {
      usdtCopRate: 3520,
      trmUsdCop: 3500,
      usdtPremiumPct: 0.57,
      fxAdvice: 'Sincronizando tasa USDTCOP en vivo desde Binance...',
      fearGreed: { value: 25, classification: 'Fear', spanishLabel: 'Miedo (Zona de oportunidades)' }
    };
    this.bookTickers = {};
    this.tickers24h = {};
    this.candlesBySymbolTf = {};
    this.candles4hBySymbol = {};
    this.mtfMatrix = [];
    this.lastOmegaState = null;
    this.lastOmega125dAudit = null;
    this.globalRadar = null;
    this.lastStopBySymbol = {};
    this.lastTournament = null;
    this.lastForwardSuite = null;
    this.lastCloseCooldown = new Map();

    this.ws = null;
    this.connected = false;
    this.ticksReceived = 0;
    this.ticksWindow = 0;
    this.ticksPerSecond = 0;
    this.lastEmitAt = 0;
    this.lastAutoAllocAt = 0;
  }

  loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // noop
    }
    return this.defaultState(150000, 3520);
  }

  saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // noop
    }
  }

  defaultState(capitalCop = 150000, rate = 3520) {
    const usdt = capitalCop / rate;
    return {
      referenceUsdtCopRate: rate,
      initialCapitalCop: round2(capitalCop),
      initialCapitalUsdt: round4(usdt),
      cashUsdt: round4(usdt),
      peakEquityUsdt: round4(usdt),
      realizedPnlUsdt: 0,
      totalFeesPaidUsdt: 0,
      positions: [],
      closedTrades: [],
      events: [
        {
          time: new Date().toISOString(),
          level: 'CLOUD',
          message: 'Omega opera en simulación dentro de este navegador: no usa dinero real.'
        }
      ],
      settings: {
        mode: 'PAPER_PRO',
        strategyEngine: FLASH_STRATEGY_ID,
        flashProfile: 'apex',
        strategyId: 'omega_autonomous_v6',
        interval: '5m',
        feeTier: 'bnb_discount',
        autoPaperExecute: true,
        autopilotOmega: true,
        allowShort: true,
        enablePartialTp1: true,
        riskGuards: { maxDailyLossPct: 3.5, maxDrawdownPct: 8.0, flashMaxDrawdownPct: 18, maxOpenPositions: 3 }
      }
    };
  }

  getFeeRate() {
    return getEffectiveFeeRate(this.state.settings.feeTier, 'taker');
  }

  async start() {
    await this.scanAll();
    this.connectWs();
    setInterval(() => {
      this.ticksPerSecond = this.ticksWindow;
      this.ticksWindow = 0;
    }, 1000);
    setInterval(() => {
      this.scanAll().catch(() => {});
    }, 90_000);
    return this.getDashboard();
  }

  async fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async fetchKlines(symbol, interval, limit = 300) {
    const raw = await this.fetchJson(`${BINANCE}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
    return raw.map((r) => {
      const volume = Number(r[5]) || 0;
      const takerBuyVolume = Number(r[9]) || 0;
      return {
        openTime: Number(r[0]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume,
        closeTime: Number(r[6]),
        quoteVolume: Number(r[7]) || 0,
        tradeCount: Number(r[8]) || 0,
        takerBuyVolume,
        takerBuyQuoteVolume: Number(r[10]) || 0,
        takerBuyRatio: volume > 0 && r[9] != null ? takerBuyVolume / volume : undefined
      };
    });
  }

  async scanGlobalRadar() {
    try {
      const all = await this.fetchJson(`${BINANCE}/api/v3/ticker/24hr`);
      let approved = 0;
      const topSurvivors = [];
      for (const t of all || []) {
        const s = String(t.symbol || '');
        if (!s.endsWith('USDT') || s.includes('UPUSDT') || s.includes('DOWNUSDT')) continue;
        const qVol = Number(t.quoteVolume) || 0;
        const bid = Number(t.bidPrice) || 0;
        const ask = Number(t.askPrice) || 0;
        const spreadPct = bid > 0 && ask >= bid ? ((ask - bid) / bid) * 100 : 99;
        const count = Number(t.count) || 0;
        if (qVol < 25_000_000 || spreadPct > 0.06 || count < 35_000) continue;
        approved += 1;
        topSurvivors.push({ symbol: s, quoteVolumeM: round2(qVol / 1e6), spreadPct: round4(spreadPct), priceChangePct: round2(Number(t.priceChangePercent) || 0) });
      }
      const totalScanned = Array.isArray(all) ? all.length : 0;
      const totalRejected = Math.max(0, totalScanned - approved);
      this.globalRadar = {
        totalScanned,
        totalRejected,
        approvedCount: approved,
        rejectionRatePct: totalScanned > 0 ? round2((totalRejected / totalScanned) * 100) : 0,
        topSurvivors: topSurvivors.slice(0, 8)
      };
    } catch {
      // noop
    }
  }

  async scanAll() {
    const enc = encodeURIComponent(JSON.stringify([...ALL_AUTONOMOUS_SYMBOLS, 'USDTCOP']));
    const [booksRaw, t24Raw, erApi, fng] = await Promise.all([
      this.fetchJson(`${BINANCE}/api/v3/ticker/bookTicker?symbols=${enc}`),
      this.fetchJson(`${BINANCE}/api/v3/ticker/24hr?symbols=${enc}`),
      this.fetchJson('https://open.er-api.com/v6/latest/USD').catch(() => null),
      this.fetchJson('https://api.alternative.me/fng/?limit=1').catch(() => null),
      this.scanGlobalRadar()
    ]);

    for (const b of booksRaw) {
      const bidPrice = Number(b.bidPrice);
      const askPrice = Number(b.askPrice);
      const bidQty = Number(b.bidQty);
      const askQty = Number(b.askQty);
      this.bookTickers[b.symbol] = {
        symbol: b.symbol,
        bidPrice,
        askPrice,
        bidQty,
        askQty,
        orderbookImbalance: bidQty + askQty > 0 ? round4((bidQty - askQty) / (bidQty + askQty)) : 0,
        spreadPct: askPrice > 0 ? round4(((askPrice - bidPrice) / askPrice) * 100) : 0
      };
    }
    for (const t of t24Raw) {
      this.tickers24h[t.symbol] = {
        lastPrice: Number(t.lastPrice),
        priceChangePercent: Number(t.priceChangePercent)
      };
    }

    const trm = Number(erApi?.rates?.COP) || 3500;
    const usdtCop = this.bookTickers.USDTCOP ? (this.bookTickers.USDTCOP.bidPrice + this.bookTickers.USDTCOP.askPrice) / 2 : trm;
    const prem = ((usdtCop - trm) / trm) * 100;
    const fngRow = fng?.data?.[0];
    this.colombia = {
      usdtCopRate: round2(usdtCop),
      trmUsdCop: round2(trm),
      usdtPremiumPct: round2(prem),
      fxAdvice:
        prem <= -0.4
          ? `USDT con descuento (${prem.toFixed(2)}% vs TRM): favorable para comprar USDT.`
          : prem >= 0.8
            ? `USDT con prima (+${prem.toFixed(2)}% vs TRM): favorable para tomar ganancias a COP.`
            : 'Precio USDT alineado con TRM Colombia.',
      fearGreed: {
        value: fngRow ? Number(fngRow.value) : 25,
        classification: fngRow?.value_classification || 'Fear',
        spanishLabel: fngRow?.value_classification === 'Extreme Fear' ? 'Miedo Extremo (Acumulación)' : fngRow?.value_classification || 'Neutral'
      }
    };
    this.state.referenceUsdtCopRate = this.colombia.usdtCopRate;

    // Descargar 4 temporalidades (5m, 15m, 30m, 1h) + marea 4h para Core-8 + 1h/4h para Gemas Radar Tier-1
    await Promise.all([
      ...TRACKED_SYMBOLS.map(async (sym) => {
        const [arr, h4] = await Promise.all([
          Promise.all(TIMEFRAMES.map((tf) => this.fetchKlines(sym, tf, 300))),
          this.fetchKlines(sym, '4h', 220).catch(() => [])
        ]);
        this.candlesBySymbolTf[sym] = Object.fromEntries(TIMEFRAMES.map((tf, idx) => [tf, arr[idx]]));
        this.candles4hBySymbol[sym] = h4;
      }),
      ...TIER1_RADAR_GEMS.map(async (rSym) => {
        const [h1, h4] = await Promise.all([
          this.fetchKlines(rSym, '1h', 300).catch(() => []),
          this.fetchKlines(rSym, '4h', 220).catch(() => [])
        ]);
        this.candlesBySymbolTf[rSym] = { ...(this.candlesBySymbolTf[rSym] || {}), '1h': h1 };
        this.candles4hBySymbol[rSym] = h4;
      })
    ]);

    this.mtfMatrix = TRACKED_SYMBOLS.map((sym) => this.computeMatrixRow(sym)).filter(Boolean);
    this.recomputeOmegaState();
    this.autoAllocateBestSignals();
    this.saveState();
    this.onMatrix({ mtfMatrix: this.mtfMatrix, omegaStatus: this.lastOmegaState });
    return this.getDashboard();
  }

  computeMatrixRow(symbol) {
    const klinesByTf = this.candlesBySymbolTf[symbol];
    if (!klinesByTf) return null;
    const book = this.bookTickers[symbol] || {};
    const mtf = evaluateMultiTimeframeMatrix({
      symbol,
      klinesByTf,
      orderflow: { orderbookImbalance: book.orderbookImbalance || 0, fundingRate: 0 },
      feeRate: this.getFeeRate(),
      slippageRate: 0.0003,
      capitalCop: this.state.initialCapitalCop,
      usdtCopRate: this.colombia.usdtCopRate,
      executionTf: this.state.settings.interval || '5m'
    });
    return {
      ...mtf,
      bidPrice: book.bidPrice || mtf.tradePlan.entryPrice,
      askPrice: book.askPrice || mtf.tradePlan.entryPrice,
      change24hPct: round2(this.tickers24h[symbol]?.priceChangePercent || 0)
    };
  }

  connectWs() {
    const streams = [];
    for (const s of TRACKED_SYMBOLS) {
      const l = s.toLowerCase();
      streams.push(`${l}@bookTicker`, `${l}@kline_5m`, `${l}@kline_15m`, `${l}@kline_30m`, `${l}@kline_1h`);
    }
    streams.push('usdtcop@bookTicker');

    const url = `wss://stream.binance.com:9443/stream?streams=${streams.join('/')}`;
    this.ws = new WebSocket(url);
    this.ws.onopen = () => {
      this.connected = true;
    };
    this.ws.onclose = () => {
      this.connected = false;
      setTimeout(() => this.connectWs(), 3000);
    };
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const stream = msg.stream || '';
      const d = msg.data;
      if (!d) return;
      this.ticksReceived += 1;
      this.ticksWindow += 1;

      if (stream.endsWith('@bookTicker')) {
        const bidPrice = Number(d.b);
        const askPrice = Number(d.a);
        this.bookTickers[d.s] = { symbol: d.s, bidPrice, askPrice, bidQty: Number(d.B), askQty: Number(d.A) };
        if (d.s === 'USDTCOP') {
          this.colombia.usdtCopRate = round2((bidPrice + askPrice) / 2);
        } else {
          this.checkPositionTick(d.s, bidPrice, askPrice);
        }
      } else if (stream.includes('@kline_') && d.k) {
        const k = d.k;
        const arr = this.candlesBySymbolTf?.[k.s]?.[k.i];
        if (arr && arr.length) {
          const volume = Number(k.v) || 0;
          const takerBuyVolume = Number(k.V) || 0;
          const bar = {
            openTime: Number(k.t),
            closeTime: Number(k.T),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume,
            quoteVolume: Number(k.q) || 0,
            tradeCount: Number(k.n) || 0,
            takerBuyVolume,
            takerBuyQuoteVolume: Number(k.Q) || 0,
            takerBuyRatio: volume > 0 && k.V != null ? takerBuyVolume / volume : undefined
          };
          if (bar.openTime === arr[arr.length - 1].openTime) arr[arr.length - 1] = bar;
          else if (bar.openTime > arr[arr.length - 1].openTime) {
            arr.push(bar);
            if (arr.length > 300) arr.shift();
          }
          if (k.x) {
            const idx = this.mtfMatrix.findIndex((x) => x.symbol === k.s);
            const row = this.computeMatrixRow(k.s);
            if (row && idx !== -1) this.mtfMatrix[idx] = row;
            this.onMatrix({ mtfMatrix: this.mtfMatrix });
          }
        }
      }

      const now = Date.now();
      if (now - this.lastAutoAllocAt >= 15000) {
        this.lastAutoAllocAt = now;
        this.autoAllocateBestSignals();
      }
      if (now - this.lastEmitAt >= 650) {
        this.lastEmitAt = now;
        const activeTf = this.state.settings.interval || '5m';
        const latestCandles = {};
        const prices = {};
        for (const s of TRACKED_SYMBOLS) {
          if (this.bookTickers[s]) prices[s] = this.bookTickers[s];
          const a = this.candlesBySymbolTf?.[s]?.[activeTf];
          if (a?.length) latestCandles[s] = a[a.length - 1];
        }
        this.onTick({
          realtime: this.getRealtimeStatus(),
          usdtCopRate: this.colombia.usdtCopRate,
          prices,
          latestCandles,
          portfolio: this.computePortfolio()
        });
      }
    };
  }

  checkPositionTick(symbol, bidPrice, askPrice) {
    const pos = this.state.positions.find((p) => p.symbol === symbol);
    if (!pos) return;
    const exitP = pos.side === 'LONG' ? bidPrice : askPrice;
    pos.lastPrice = exitP;

    // Cosecha Parcial TP1 Asimétrica (45% en TP1 + Runner 55% protegido en Break-Even; CERO promedio en perdedoras)
    if (this.state.settings.enablePartialTp1 && !pos.tp1Hit && pos.tp1) {
      if ((pos.side === 'LONG' && exitP >= pos.tp1) || (pos.side === 'SHORT' && exitP <= pos.tp1)) {
        const feeRate = this.getFeeRate();
        const frac = pos.tp1Fraction || STRATEGIES[pos.strategyId]?.tp1Fraction || 0.75;
        const pQty = pos.quantity * frac;
        const pCol = pos.costBasisUsdt * frac;
        const fee = pQty * exitP * feeRate;
        const ret =
          pos.side === 'LONG'
            ? Math.max(0, pQty * exitP - fee)
            : Math.max(0, pCol + (pos.avgEntryPrice - exitP) * pQty - fee);
        const net = ret - pCol;
        this.state.cashUsdt = round4(this.state.cashUsdt + ret);
        this.state.realizedPnlUsdt = round4(this.state.realizedPnlUsdt + net);
        this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + fee);
        pos.quantity = round6(pos.quantity - pQty);
        pos.costBasisUsdt = round4(pos.costBasisUsdt - pCol);
        pos.partialRealizedUsdt = round4((pos.partialRealizedUsdt || 0) + net);
        pos.tp1Hit = true;
        const rt = 2 * feeRate + 0.0006;
        pos.stopLoss =
          pos.side === 'LONG'
            ? round6(Math.max(pos.stopLoss, pos.avgEntryPrice * (1 + rt + 0.0006)))
            : round6(Math.min(pos.stopLoss, pos.avgEntryPrice * (1 - rt - 0.0006)));
        this.logEvent('TP1_LOCK', `TP1 asegurado en ${symbol}: 60% cerrado y SL movido a Break-Even ($${pos.stopLoss}).`);
        this.saveState();
        this.onTrade({ type: 'TP1_LOCK', symbol });
        return;
      }
    }

    const hitTp2 = pos.tp2 && ((pos.side === 'LONG' && exitP >= pos.tp2) || (pos.side === 'SHORT' && exitP <= pos.tp2));
    const hitSl = pos.stopLoss && ((pos.side === 'LONG' && exitP <= pos.stopLoss) || (pos.side === 'SHORT' && exitP >= pos.stopLoss));
    if (hitTp2 || hitSl) {
      const exitType = hitTp2 ? 'TAKE_PROFIT_2' : pos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
      this.closePosition(pos.id, exitType);
    }
  }

  recomputeOmegaState() {
    const candles1hBySymbol = {};
    for (const s of ALL_AUTONOMOUS_SYMBOLS) {
      if (this.candlesBySymbolTf?.[s]?.['1h']) candles1hBySymbol[s] = this.candlesBySymbolTf[s]['1h'];
    }
    const p = this.computePortfolio();
    this.lastOmegaState = evaluateOmegaAutonomousState({
      candles1hBySymbol,
      candles4hBySymbol: this.candles4hBySymbol,
      extraRadarSymbols: TIER1_RADAR_GEMS,
      bookTickers: this.bookTickers,
      lastStopBySymbol: this.lastStopBySymbol,
      globalRadar: this.globalRadar,
      feeRate: this.getFeeRate(),
      slippageRate: 0.00015,
      allowShort: Boolean(this.state.settings.allowShort),
      equityUsdt: p.totalEquityUsdt || 43.7,
      usdtCopRate: this.colombia.usdtCopRate,
      maxOpenPositions: this.state.settings.riskGuards.maxOpenPositions || 2
    });
    return this.lastOmegaState;
  }

  computeCloudFlashStatus() {
    const candles5m = {};
    const candles15m = {};
    for (const s of TRACKED_SYMBOLS) {
      if (s === 'PAXGUSDT') continue;
      if (this.candlesBySymbolTf?.[s]?.['5m']?.length) candles5m[s] = this.candlesBySymbolTf[s]['5m'];
      if (this.candlesBySymbolTf?.[s]?.['15m']?.length) candles15m[s] = this.candlesBySymbolTf[s]['15m'];
    }
    const livePrices = {};
    for (const [sym, b] of Object.entries(this.bookTickers)) {
      if (b?.askPrice > 0) livePrices[sym] = b.askPrice;
    }
    const prof = getFlashProfile(this.state.settings.flashProfile || 'apex');
    const feeRate = this.getFeeRate();
    const g1 = evaluateFlashRebound({ candles5mBySymbol: candles5m, livePrices, btcBull: true, feeRate, profile: prof.id });
    const g2 = evaluateFlashSniper15m({
      candles15mBySymbol: candles15m,
      candles4hBySymbol: this.candles4hBySymbol,
      allowShort: Boolean(this.state.settings.allowShort),
      feeRate,
      profile: prof.id
    });
    const g3 = evaluateLiveTriangularArb({
      bookTickers: this.bookTickers,
      feeRate,
      capitalUsdt: Math.max(10, this.state.cashUsdt),
      usdtCopRate: this.colombia.usdtCopRate,
      profile: prof.id
    });
    return {
      enabled: (this.state.settings.strategyEngine || FLASH_STRATEGY_ID) === FLASH_STRATEGY_ID,
      profile: prof.id,
      profileLabel: prof.label,
      profileShortLabel: prof.shortLabel,
      slotSharePct: Math.round(prof.slotShare * 100),
      canTrade: Boolean(this.state.settings.autoPaperExecute),
      allowShort: Boolean(this.state.settings.allowShort),
      paused: null,
      problem: null,
      coins: Object.keys(candles5m).length,
      lastSignalAt: null,
      arbCapturesCount: 0,
      arbNetUsdt: 0,
      maxDrawdownPct: this.state.settings.riskGuards?.flashMaxDrawdownPct || 18,
      reboundGear: g1,
      sniperGear: {
        ready: g2.ready,
        regime: g2.regime,
        btcChop14: g2.btcChop14,
        bullCount: g2.bullCount,
        bearCount: g2.bearCount,
        totalCoins: g2.totalCoins,
        leaders: g2.leaders,
        laggards: g2.laggards,
        activeSignals: g2.candidates?.length || 0
      },
      arbGear: g3,
      candidates: [...(g1.candidates || []), ...(g2.candidates || [])].sort((a, b) => b.score - a.score)
    };
  }

  autoAllocateBestSignals() {
    if (!this.state.settings.autoPaperExecute) return;
    const maxPos = Math.max(3, this.state.settings.riskGuards.maxOpenPositions || 2);
    if (this.state.positions.length >= maxPos) return;
    const now = Date.now();

    if ((this.state.settings.strategyEngine || FLASH_STRATEGY_ID) === FLASH_STRATEGY_ID) {
      const flashStatus = this.computeCloudFlashStatus();
      const portfolio = this.computePortfolio();
      const plan = planFlashEntries({
        candidates: flashStatus.candidates,
        openPositions: this.state.positions,
        cooldowns: Object.fromEntries([...this.lastCloseCooldown.entries()].map(([k, ts]) => [k, ts + 15 * 60_000])),
        now,
        equityUsdt: portfolio.totalEquityUsdt || 43.7,
        cashUsdt: this.state.cashUsdt,
        allowShort: Boolean(this.state.settings.allowShort),
        isSpotMode: false,
        profile: this.state.settings.flashProfile || 'apex'
      });
      for (const item of plan) {
        if (this.state.positions.length >= maxPos) break;
        this.openPosition({
          symbol: item.symbol,
          side: item.side,
          amountUsdt: item.usdt,
          strategyId: FLASH_STRATEGY_ID,
          tp1: item.tp1,
          tp2: item.tp2,
          stopLoss: item.stopLoss,
          tp1Fraction: item.tp1Fraction,
          reason: item.reason
        });
      }
      return;
    }

    const omega = this.recomputeOmegaState();
    if (!omega?.ready || !omega.candidates?.length) return;

    for (const cand of omega.candidates) {
      if (this.state.positions.length >= maxPos) break;
      if (this.state.positions.find((p) => p.symbol === cand.symbol)) continue;
      if (cand.side === 'SHORT' && !this.state.settings.allowShort) continue;
      if (now - (this.lastCloseCooldown.get(cand.symbol) || 0) < 3600_000) continue;

      const slots = Math.max(1, maxPos - this.state.positions.length);
      const maxSlotUsdt = (this.state.cashUsdt / slots) * 0.94;
      const allocUsdt = Math.min(this.state.cashUsdt, maxSlotUsdt, cand.suggestedUsdt);
      if (allocUsdt < BINANCE_MIN_NOTIONAL_USDT * 1.1) continue;

      this.openPosition({
        symbol: cand.symbol,
        side: cand.side,
        amountUsdt: allocUsdt,
        strategyId: 'omega_autonomous_v6',
        trancheSizeUsdt: allocUsdt,
        tp1: cand.tp1,
        tp2: cand.tp2,
        stopLoss: cand.stopLoss,
        reason: cand.reason
      });
    }
  }

  openPosition({ symbol, side = 'LONG', amountUsdt = null, strategyId = null, trancheSizeUsdt = null, tp1 = null, tp2 = null, stopLoss = null, tp1Fraction = null, reason = 'Manual Cloud' }) {
    const book = this.bookTickers[symbol];
    if (!book) throw new Error(`Sin precio vivo para ${symbol}`);
    const cleanSide = side === 'SHORT' ? 'SHORT' : 'LONG';
    const alloc = amountUsdt != null ? Math.min(this.state.cashUsdt, amountUsdt) : Math.min(this.state.cashUsdt, Math.max(this.state.cashUsdt / 3, 6.5));
    if (alloc < BINANCE_MIN_NOTIONAL_USDT) throw new Error('Saldo insuficiente (< $5 USDT).');

    const feeRate = this.getFeeRate();
    const execPrice = cleanSide === 'LONG' ? book.askPrice : book.bidPrice;
    const fee = alloc * feeRate;
    const qty = (alloc - fee) / execPrice;
    const pos = {
      id: `CLD-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      symbol,
      side: cleanSide,
      mode: 'PAPER_PRO_CLOUD',
      strategyId: strategyId || this.state.settings.strategyId,
      entryTime: new Date().toISOString(),
      firstEntryPrice: execPrice,
      avgEntryPrice: execPrice,
      lastPrice: execPrice,
      quantity: round6(qty),
      initialCostBasisUsdt: round4(alloc),
      costBasisUsdt: round4(alloc),
      trancheSizeUsdt: round4(trancheSizeUsdt || alloc),
      tranches: 1,
      entryFeeUsdt: round4(fee),
      partialRealizedUsdt: 0,
      tp1Fraction: tp1Fraction || 0.75,
      tp1: tp1 || round6(cleanSide === 'LONG' ? execPrice * 1.01 : execPrice * 0.99),
      tp2: tp2 || round6(cleanSide === 'LONG' ? execPrice * 1.025 : execPrice * 0.975),
      tp1Hit: false,
      stopLoss: stopLoss || round6(cleanSide === 'LONG' ? execPrice * 0.986 : execPrice * 1.014),
      reason
    };
    this.state.cashUsdt = round4(this.state.cashUsdt - alloc);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + fee);
    this.state.positions.push(pos);
    this.logEvent(cleanSide, `[CLOUD] ${cleanSide} ${symbol} abierto a $${execPrice} | TP1 $${pos.tp1} | SL $${pos.stopLoss}`);
    this.saveState();
    this.onTrade({ type: 'OPEN', symbol, position: pos });
    return { position: pos, dashboard: this.getDashboard() };
  }

  closePosition(positionId, exitType = 'MANUAL') {
    const idx = this.state.positions.findIndex((p) => p.id === positionId);
    if (idx === -1) throw new Error('Posición no encontrada.');
    const pos = this.state.positions[idx];
    const book = this.bookTickers[pos.symbol];
    const execPrice = pos.side === 'LONG' ? book?.bidPrice || pos.lastPrice : book?.askPrice || pos.lastPrice;
    const feeRate = this.getFeeRate();
    const exitFee = pos.quantity * execPrice * feeRate;
    const ret =
      pos.side === 'LONG'
        ? Math.max(0, pos.quantity * execPrice - exitFee)
        : Math.max(0, pos.costBasisUsdt + (pos.avgEntryPrice - execPrice) * pos.quantity - exitFee);
    const finalLegPnl = ret - pos.costBasisUsdt;
    const totalPnlUsdt = (pos.partialRealizedUsdt || 0) + finalLegPnl;
    const totalPnlCop = totalPnlUsdt * this.colombia.usdtCopRate;
    const pnlPct = pos.initialCostBasisUsdt > 0 ? (totalPnlUsdt / pos.initialCostBasisUsdt) * 100 : 0;

    this.state.positions.splice(idx, 1);
    this.state.cashUsdt = round4(this.state.cashUsdt + ret);
    this.state.realizedPnlUsdt = round4(this.state.realizedPnlUsdt + finalLegPnl);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + exitFee);
    this.lastCloseCooldown.set(pos.symbol, Date.now());

    const trade = {
      id: `TRD-${Date.now()}`,
      mode: 'PAPER_PRO_CLOUD',
      symbol: pos.symbol,
      side: pos.side,
      strategyId: pos.strategyId,
      entryTime: pos.entryTime,
      exitTime: new Date().toISOString(),
      entryPrice: round6(pos.avgEntryPrice),
      exitPrice: round6(execPrice),
      tp1Hit: pos.tp1Hit,
      feesUsdt: round4(pos.entryFeeUsdt + exitFee),
      netPnlUsdt: round4(totalPnlUsdt),
      netPnlCop: round2(totalPnlCop),
      pnlPct: round2(pnlPct),
      exitType
    };
    this.state.closedTrades.push(trade);
    this.logEvent(totalPnlUsdt >= 0 ? 'PROFIT' : 'LOSS', `[CLOUD] Cierre ${pos.side} ${pos.symbol} (${exitType}): ${totalPnlCop >= 0 ? '+' : ''}$${Math.round(totalPnlCop).toLocaleString('es-CO')} COP`);
    this.saveState();
    this.onTrade({ type: 'CLOSE', trade });
    return { trade, dashboard: this.getDashboard() };
  }

  panicCloseAll() {
    const ids = this.state.positions.map((p) => p.id);
    ids.forEach((id) => this.closePosition(id, 'PANIC_CLOSE'));
    return { closedCount: ids.length, dashboard: this.getDashboard() };
  }

  resetPortfolio(capitalCop = 150000) {
    const prev = this.state.settings;
    this.state = this.defaultState(capitalCop, this.colombia.usdtCopRate);
    this.state.settings = prev;
    this.saveState();
    this.autoAllocateBestSignals();
    return this.getDashboard();
  }

  updateSettings(patch = {}) {
    // Las llaves no sirven en esta versión: nunca se guardan en el navegador
    const { riskGuards, binanceApiKey, binanceApiSecret, geminiApiKey, telegramBotToken, telegramChatId, ...rest } = patch;
    Object.assign(this.state.settings, rest);
    Object.assign(this.state.settings.riskGuards, riskGuards);
    this.saveState();
    return { settings: this.state.settings, dashboard: this.getDashboard() };
  }

  async runTournament({ interval = '15m', capitalCop = 150000, allowShort = true }) {
    const arr = await Promise.all(TRACKED_SYMBOLS.map((sym) => this.fetchKlines(sym, interval, 500)));
    const map = Object.fromEntries(TRACKED_SYMBOLS.map((s, i) => [s, arr[i]]));
    this.lastTournament = runTournament({
      klinesBySymbol: map,
      interval,
      capitalCop,
      usdtCopRate: this.colombia.usdtCopRate,
      feeRate: this.getFeeRate(),
      allowShort,
      enablePartialTp1: true
    });
    return this.lastTournament;
  }

  async runArbitrage() {
    const syms = new Set();
    for (const r of TRIANGULAR_ROUTES) syms.add(`${r.a}USDT`), syms.add(`${r.b}USDT`), syms.add(r.crossSymbol);
    const enc = encodeURIComponent(JSON.stringify([...syms]));
    const raw = await this.fetchJson(`${BINANCE}/api/v3/ticker/bookTicker?symbols=${enc}`);
    const map = Object.fromEntries(raw.map((x) => [x.symbol, { bidPrice: Number(x.bidPrice), askPrice: Number(x.askPrice) }]));
    const feeRate = this.getFeeRate();
    const feeMult = 1 - feeRate;
    const capUsdt = this.state.initialCapitalCop / this.colombia.usdtCopRate;
    const routes = [];
    for (const r of TRIANGULAR_ROUTES) {
      const a = map[`${r.a}USDT`];
      const b = map[`${r.b}USDT`];
      const c = map[r.crossSymbol];
      if (!a || !b || !c) continue;
      const g1 = (1 / a.askPrice) * (1 / c.askPrice) * b.bidPrice;
      const n1 = g1 * feeMult ** 3;
      routes.push({
        route: `USDT → ${r.a} → ${r.b} → USDT`,
        legs: `${r.a}USDT(Ask) → ${r.crossSymbol}(Ask) → ${r.b}USDT(Bid)`,
        grossSpreadPct: round4((g1 - 1) * 100),
        totalFeesPct: round4((1 - feeMult ** 3) * 100),
        netProfitPct: round4((n1 - 1) * 100),
        netCopOnCapital: round2(capUsdt * (n1 - 1) * this.colombia.usdtCopRate),
        isActionable: (n1 - 1) * 100 > 0.02
      });
      const g2 = (1 / b.askPrice) * c.bidPrice * a.bidPrice;
      const n2 = g2 * feeMult ** 3;
      routes.push({
        route: `USDT → ${r.b} → ${r.a} → USDT`,
        legs: `${r.b}USDT(Ask) → ${r.crossSymbol}(Bid) → ${r.a}USDT(Bid)`,
        grossSpreadPct: round4((g2 - 1) * 100),
        totalFeesPct: round4((1 - feeMult ** 3) * 100),
        netProfitPct: round4((n2 - 1) * 100),
        netCopOnCapital: round2(capUsdt * (n2 - 1) * this.colombia.usdtCopRate),
        isActionable: (n2 - 1) * 100 > 0.02
      });
    }
    routes.sort((x, y) => y.netProfitPct - x.netProfitPct);
    return {
      colombia: this.colombia,
      arbitrage: {
        totalFees3LegsPct: round4((1 - feeMult ** 3) * 100),
        bestRoute: routes[0] || null,
        routes
      }
    };
  }

  calculateFees(body) {
    const summary = calculateRoundTrip({ ...body, usdtCopRate: this.colombia.usdtCopRate });
    const table = buildFeeComparisonTable({ ...body, usdtCopRate: this.colombia.usdtCopRate });
    return { summary, table, tiers: Object.values(FEE_TIERS) };
  }

  async analyzeAi(symbol) {
    const row = this.mtfMatrix.find((x) => x.symbol === symbol) || this.mtfMatrix[0];
    const thesis = await generateExecutiveAiThesis({ mtfDecision: row, colombiaContext: this.colombia, geminiApiKey: '' });
    return { mtfDecision: row, thesis };
  }

  computePortfolio() {
    const rate = this.colombia.usdtCopRate || 3520;
    const feeRate = this.getFeeRate();
    let posVal = 0;
    const openPositions = this.state.positions.map((pos) => {
      const b = this.bookTickers[pos.symbol];
      const cur = pos.side === 'LONG' ? b?.bidPrice || pos.lastPrice : b?.askPrice || pos.lastPrice;
      const netVal =
        pos.side === 'LONG'
          ? Math.max(0, pos.quantity * cur * (1 - feeRate))
          : Math.max(0, pos.costBasisUsdt + (pos.avgEntryPrice - cur) * pos.quantity - pos.quantity * cur * feeRate);
      const pnlUsdt = netVal - pos.costBasisUsdt;
      posVal += netVal;
      return {
        ...pos,
        currentPrice: round6(cur),
        unrealizedPnlCop: round2(pnlUsdt * rate),
        unrealizedPnlPct: round2(pos.costBasisUsdt > 0 ? (pnlUsdt / pos.costBasisUsdt) * 100 : 0)
      };
    });
    const eqUsdt = this.state.cashUsdt + posVal;
    const eqCop = eqUsdt * rate;
    const closed = this.state.closedTrades;
    const wins = closed.filter((t) => t.netPnlUsdt > 0);
    const gW = wins.reduce((a, t) => a + t.netPnlUsdt, 0);
    const gL = closed.filter((t) => t.netPnlUsdt <= 0).reduce((a, t) => a + Math.abs(t.netPnlUsdt), 0);
    const certifiedRows = this.mtfMatrix.filter((r) => r.bestCertification?.certified);
    const certifiedAvgWrPct = certifiedRows.length
      ? round2(certifiedRows.reduce((a, r) => a + r.bestCertification.historicalWinRatePct, 0) / certifiedRows.length)
      : null;
    const netGainCop = eqCop - this.state.initialCapitalCop;
    const netGainPct = (netGainCop / this.state.initialCapitalCop) * 100;

    return {
      mode: 'PAPER_PRO_CLOUD',
      totalEquityCop: round2(eqCop),
      totalEquityUsdt: round4(eqUsdt),
      cashCop: round2(this.state.cashUsdt * rate),
      totalFeesPaidCop: round2(this.state.totalFeesPaidUsdt * rate),
      riskStatus: { tradingAllowed: true, message: 'Simulación en el navegador: no usa dinero real.' },
      goalWinRate: {
        currentPct: round2(closed.length ? (wins.length / closed.length) * 100 : 0),
        certifiedPairsCount: certifiedRows.length,
        certifiedAvgWrPct,
        wins: wins.length,
        total: closed.length,
        profitFactor: round2(gL > 0 ? gW / gL : gW > 0 ? 9.99 : 0)
      },
      goalGrowth: {
        initialCop: this.state.initialCapitalCop,
        currentEquityCop: round2(eqCop),
        targetCop: round2(this.state.initialCapitalCop * 1.95),
        netGainCop: round2(netGainCop),
        netGainPct: round2(netGainPct),
        progressPct: round2(Math.max(0, Math.min(100, (netGainPct / 95) * 100)))
      },
      openPositions,
      closedTrades: closed.slice(-50).reverse()
    };
  }

  getRealtimeStatus() {
    return { connected: this.connected, ticksReceived: this.ticksReceived, ticksPerSecond: this.ticksPerSecond };
  }

  getProductionReadiness() {
    return evaluateProductionReadiness({
      closedTrades: this.state.closedTrades || [],
      portfolioSummary: this.computePortfolio(),
      forwardSuite: this.lastForwardSuite,
      initialCapitalCop: this.state.initialCapitalCop || 150000,
      usdtCopRate: this.colombia.usdtCopRate || 3450
    });
  }

  async runForwardSuite({ strategyId = null, limit = 600 } = {}) {
    const useStrat = strategyId || this.state.settings.strategyId || 'raschke_holy_grail';
    const klinesByTf = { '5m': {}, '15m': {}, '30m': {}, '1h': {} };
    const htf4hBySymbol = {};
    for (const tf of ['5m', '15m', '30m', '1h', '4h']) {
      const arr = await Promise.all(TRACKED_SYMBOLS.map((sym) => this.fetchKlines(sym, tf, limit)));
      TRACKED_SYMBOLS.forEach((sym, i) => {
        if (tf === '4h') htf4hBySymbol[sym] = arr[i];
        else klinesByTf[tf][sym] = arr[i];
      });
    }
    this.lastForwardSuite = runRollingForwardSuite({
      klinesByTf,
      htf4hBySymbol,
      strategyId: useStrat,
      capitalCop: this.state.initialCapitalCop || 150000,
      usdtCopRate: this.colombia.usdtCopRate || 3450,
      feeRate: this.getFeeRate(),
      slippageRate: 0.0003
    });
    return {
      suite: this.lastForwardSuite,
      productionReadiness: this.getProductionReadiness()
    };
  }

  async fetchPaginatedKlines(symbol, interval = '1h', pages = 3) {
    let endTime = Date.now();
    const chunks = [];
    for (let p = 0; p < pages; p++) {
      const raw = await this.fetchJson(`${BINANCE}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=1000&endTime=${endTime}`);
      if (!Array.isArray(raw) || !raw.length) break;
      const mapped = raw.map((r) => {
        const volume = Number(r[5]) || 0;
        const takerBuyVolume = Number(r[9]) || 0;
        return {
          openTime: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
          close: Number(r[4]), volume, closeTime: Number(r[6]),
          quoteVolume: Number(r[7]) || 0, tradeCount: Number(r[8]) || 0,
          takerBuyVolume, takerBuyQuoteVolume: Number(r[10]) || 0,
          takerBuyRatio: volume > 0 && r[9] != null ? takerBuyVolume / volume : undefined
        };
      });
      chunks.unshift(mapped);
      endTime = mapped[0].openTime - 1;
    }
    return chunks.flat();
  }

  async runOmegaMultiMonthAudit({ pages1h = 3 } = {}) {
    const [arr1h, arr4h] = await Promise.all([
      Promise.all(ALL_AUTONOMOUS_SYMBOLS.map((s) => this.fetchPaginatedKlines(s, '1h', pages1h))),
      Promise.all(ALL_AUTONOMOUS_SYMBOLS.map((s) => this.fetchPaginatedKlines(s, '4h', 2)))
    ]);
    const candles1hBySymbol = Object.fromEntries(ALL_AUTONOMOUS_SYMBOLS.map((s, i) => [s, arr1h[i]]));
    const candles4hBySymbol = Object.fromEntries(ALL_AUTONOMOUS_SYMBOLS.map((s, i) => [s, arr4h[i]]));
    const capCop = this.state.initialCapitalCop || 150000;
    const rate = this.colombia.usdtCopRate || 3450;
    const allowShort = Boolean(this.state.settings.allowShort);

    this.lastOmega125dAudit = {
      auditedAt: new Date().toISOString(),
      capitalCop: capCop,
      usdtCopRate: rate,
      takerBnb: simulateOmegaMultiMonth({ candles1hBySymbol, candles4hBySymbol, extraRadarSymbols: TIER1_RADAR_GEMS, capitalCop: capCop, usdtCopRate: rate, feeRate: 0.00075, slippageRate: 0.0003, allowShort }),
      smartMakerZero: simulateOmegaMultiMonth({ candles1hBySymbol, candles4hBySymbol, extraRadarSymbols: TIER1_RADAR_GEMS, capitalCop: capCop, usdtCopRate: rate, feeRate: 0.0, slippageRate: 0.00005, allowShort }),
      harshStress: simulateOmegaMultiMonth({ candles1hBySymbol, candles4hBySymbol, extraRadarSymbols: TIER1_RADAR_GEMS, capitalCop: capCop, usdtCopRate: rate, feeRate: 0.001, slippageRate: 0.0005, allowShort })
    };
    return this.lastOmega125dAudit;
  }

  runFear100Stress() {
    const candles5m = {};
    for (const s of TRACKED_SYMBOLS) {
      if (s !== 'PAXGUSDT' && this.candlesBySymbolTf?.[s]?.['5m']?.length) candles5m[s] = this.candlesBySymbolTf[s]['5m'];
    }
    return simulateFear100Scenario({
      candles5mBySymbol: candles5m,
      capitalCop: this.state.initialCapitalCop || 150000,
      usdtCopRate: this.colombia.usdtCopRate || 3400,
      feeRate: this.getFeeRate()
    });
  }

  getDashboard() {
    const activeTf = this.state.settings.interval || '1h';
    const candlesBySymbol = {};
    for (const s of TRACKED_SYMBOLS) {
      candlesBySymbol[s] = (this.candlesBySymbolTf?.[s]?.[activeTf] || []).slice(-110);
    }
    return {
      version: '8.0.0-cloud',
      cloudAutonomous: true,
      realtime: this.getRealtimeStatus(),
      colombia: this.colombia,
      portfolio: this.computePortfolio(),
      flash: this.computeCloudFlashStatus(),
      omegaStatus: this.lastOmegaState || this.recomputeOmegaState(),
      omega125dAudit: this.lastOmega125dAudit,
      productionReadiness: this.getProductionReadiness(),
      settings: { ...this.state.settings, hasBinanceKeys: false, hasTelegram: false, hasGeminiKey: false },
      strategiesCatalog: Object.values(STRATEGIES),
      legendsCatalog: LEGENDS_CATALOG,
      mtfMatrix: this.mtfMatrix,
      candlesBySymbol,
      events: this.state.events.slice(-25).reverse()
    };
  }

  logEvent(level, message) {
    this.state.events.push({ time: new Date().toISOString(), level, message });
    if (this.state.events.length > 80) this.state.events = this.state.events.slice(-80);
  }
}

function round2(v) { return Math.round(v * 100) / 100; }
function round4(v) { return Math.round(v * 10000) / 10000; }
function round6(v) { return Math.round(v * 1e6) / 1e6; }
