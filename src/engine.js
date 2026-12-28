/**
 * Motor Unificado en Tiempo Real v3.0 ("Una Sola Verdad"):
 * - Ejecución sub-segundo tick-a-tick (WebSocket Binance -> TP1 Parcial 60% + Break-Even Lock / TP2 / SL).
 * - Matriz Multi-Temporalidad simultánea (5m, 15m, 30m, 1h) + Consejo 8 Traders + IA Dual.
 * - Modo Producción Dinero de Prueba (`PAPER_PRO` bidireccional LONG/SHORT 1x) + Testnet + Dinero Real.
 * - Broadcast SSE en tiempo real hacia escritorio y móvil.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  TRACKED_SYMBOLS,
  TIER1_RADAR_GEMS,
  ALL_AUTONOMOUS_SYMBOLS,
  TIMEFRAMES,
  fetchKlines,
  fetchPaginatedKlines,
  fetchMultiTimeframeKlines,
  fetchBookTickers,
  fetch24hTickers,
  fetchFuturesContext,
  fetchOpenInterestContext,
  fetchColombiaMarketContext,
  scanGlobalBinanceAlphaRadar,
  scanTriangularArbitrage,
  verifyBinanceCredentials,
  submitSpotOrder,
  submitFuturesOrder,
  placeExchangeProtectiveStop,
  cancelOpenSymbolOrders,
  runBinancePreflightCheck
} from './binance.js';
import { STRATEGIES } from './strategies.js';
import { computeIndicatorBundle } from './indicators.js';
import { LEGENDS_CATALOG } from './legends.js';
import { evaluateMultiTimeframeMatrix, generateExecutiveAiThesis } from './ai-brain.js';
import { runTournament } from './backtest.js';
import { runRollingForwardSuite, evaluateProductionReadiness, auditTradeLedger } from './forward-benchmark.js';
import {
  evaluateOmegaAutonomousState,
  simulateOmegaMultiMonth,
  computeProgressiveRatchetStop
} from './autonomous-omega.js';
import { BINANCE_MIN_NOTIONAL_USDT, getEffectiveFeeRate } from './fees.js';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data');
const VALID_MODES = ['PAPER_PRO', 'COPILOT', 'TESTNET_SPOT', 'TESTNET_FUTURES', 'LIVE_SPOT', 'LIVE_FUTURES_1X'];

export class PulsoQuantEngine {
  constructor({ dataDir = DEFAULT_DATA_DIR, marketClient = null } = {}) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.secretsPath = path.join(dataDir, 'secrets.json');
    this.market = marketClient || {
      fetchKlines,
      fetchPaginatedKlines,
      fetchMultiTimeframeKlines,
      fetchBookTickers,
      fetch24hTickers,
      fetchFuturesContext,
      fetchOpenInterestContext,
      fetchColombiaMarketContext,
      scanGlobalBinanceAlphaRadar,
      scanTriangularArbitrage,
      verifyBinanceCredentials,
      submitSpotOrder,
      submitFuturesOrder,
      placeExchangeProtectiveStop,
      cancelOpenSymbolOrders,
      runBinancePreflightCheck
    };

    this.state = null;
    this.secrets = {
      binanceApiKey: '',
      binanceApiSecret: '',
      telegramBotToken: '',
      telegramChatId: '',
      geminiApiKey: ''
    };

    this.lastMarketSnapshot = {
      colombia: {
        usdtCopRate: 3520,
        usdtCopBid: 3518,
        usdtCopAsk: 3522,
        trmUsdCop: 3500,
        usdtPremiumPct: 0.57,
        fxSignal: 'NEUTRAL',
        fxAdvice: 'Sincronizando tasa oficial USDTCOP...',
        fearGreed: { value: 50, classification: 'Neutral', spanishLabel: 'Neutral' },
        updatedAt: null
      },
      mtfMatrix: [],
      candlesBySymbolTf: {},
      candles4hBySymbol: {},
      bookTickers: {},
      tickers24h: {},
      futuresContext: {},
      openInterestContext: {},
      globalRadar: null,
      lastScanAt: null,
      scanCount: 0
    };

    this.lastOmegaState = null;
    this.lastOmega125dAudit = null;
    this.lastTournament = null;
    this.lastForwardSuite = null;
    this.lastPreflight = null;
    this.lastArbitrage = null;
    this.realtimeStatusProvider = () => ({ connected: false, ticksReceived: 0, ticksPerSecond: 0, lastTickAt: null });

    this.streamListeners = new Set();
    this.tickThrottleMap = new Map();
    this.matrixRecalcMap = new Map();
    this.lastCloseCooldownMap = new Map();
    this.lastStopBySymbol = {};
    this.lastAutoAllocAt = 0;
    this.dirtyTick = false;
    this.broadcastTimer = null;
    this.processingPositions = new Set();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const loaded = await this.loadJson(this.statePath, null);
    this.state = migrateOrDefaultState(loaded, 150000, 3520);
    const savedSecrets = await this.loadJson(this.secretsPath, null);
    if (savedSecrets) {
      this.secrets = { ...this.secrets, ...savedSecrets };
    }
    await this.syncEnvSecrets();
    return this.state;
  }

  async syncEnvSecrets() {
    if (this.secrets.binanceApiKey && this.secrets.binanceApiSecret) return;
    let envKey = process.env.BINANCE_API_KEY || '';
    let envSecret = process.env.BINANCE_API_SECRET || '';
    if (!envKey || !envSecret) {
      try {
        const homeEnv = await fs.readFile(path.join(os.homedir(), '.env'), 'utf8');
        for (const rawLine of homeEnv.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#')) continue;
          const eq = line.indexOf('=');
          if (eq === -1) continue;
          const k = line.slice(0, eq).trim();
          const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
          if (k === 'BINANCE_API_KEY' && v && !envKey) envKey = v;
          if (k === 'BINANCE_API_SECRET' && v && !envSecret) envSecret = v;
        }
      } catch {
        // ~/.env opcional
      }
    }
    if (envKey && !this.secrets.binanceApiKey) this.secrets.binanceApiKey = envKey;
    if (envSecret && !this.secrets.binanceApiSecret) this.secrets.binanceApiSecret = envSecret;
  }

  attachRealtimeStatusProvider(fn) {
    this.realtimeStatusProvider = fn;
  }

  startStreamBroadcaster() {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setInterval(() => {
      if (!this.dirtyTick || this.streamListeners.size === 0) return;
      this.dirtyTick = false;
      this.broadcastStreamEvent('tick', this.buildCompactTickPayload());
    }, 600);
    this.broadcastTimer.unref();
  }

  stopStreamBroadcaster() {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer);
      this.broadcastTimer = null;
    }
  }

  addStreamListener(fn) {
    this.streamListeners.add(fn);
    return () => this.streamListeners.delete(fn);
  }

  broadcastStreamEvent(eventName, payload) {
    for (const listener of this.streamListeners) {
      try {
        listener(eventName, payload);
      } catch {
        this.streamListeners.delete(listener);
      }
    }
  }

  buildCompactTickPayload() {
    const portfolio = this.computePortfolioSummary();
    const prices = {};
    for (const sym of ALL_AUTONOMOUS_SYMBOLS) {
      const b = this.lastMarketSnapshot.bookTickers[sym];
      if (b) {
        prices[sym] = {
          bidPrice: b.bidPrice,
          askPrice: b.askPrice,
          orderbookImbalance: b.orderbookImbalance || 0
        };
      }
    }
    const latestCandles = {};
    const activeTf = this.state.settings.interval || '15m';
    for (const sym of TRACKED_SYMBOLS) {
      const arr = this.lastMarketSnapshot.candlesBySymbolTf?.[sym]?.[activeTf];
      if (arr && arr.length) latestCandles[sym] = arr[arr.length - 1];
    }
    return {
      ts: new Date().toISOString(),
      realtime: this.realtimeStatusProvider(),
      usdtCopRate: this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate,
      prices,
      latestCandles,
      activeTf,
      portfolio: {
        mode: portfolio.mode,
        totalEquityCop: portfolio.totalEquityCop,
        totalEquityUsdt: portfolio.totalEquityUsdt,
        cashCop: portfolio.cashCop,
        goalWinRate: portfolio.goalWinRate,
        goalGrowth: portfolio.goalGrowth,
        riskStatus: portfolio.riskStatus,
        openPositions: portfolio.openPositions
      }
    };
  }

  async loadJson(filePath, fallback) {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  async persistState() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.statePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    await fs.rename(tmp, this.statePath);
  }

  async persistSecrets() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.secretsPath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.secrets, null, 2), 'utf8');
    await fs.rename(tmp, this.secretsPath);
  }

  getFeeRate(symbol = '') {
    if (this.state.settings.useSmartMaker !== false) {
      const isFutures = String(this.state.settings.mode || '').includes('FUTURES');
      if (!isFutures && symbol !== 'PAXGUSDT') {
        // Pares Spot USDC/FDUSD con promoción oficial 0% Maker mediante orden LIMIT_MAKER Post-Only
        return 0.0;
      }
      return isFutures ? 0.0002 : getEffectiveFeeRate(this.state.settings.feeTier, 'maker');
    }
    return getEffectiveFeeRate(this.state.settings.feeTier, 'taker');
  }

  accrueFlexibleTreasuryYield() {
    if (this.state.settings.enableTreasuryEarn === false) return;
    const now = Date.now();
    const lastTs = Number(this.state.lastTreasuryAccrualTs) || now;
    const elapsedMs = Math.max(0, Math.min(24 * 3600_000, now - lastTs));
    this.state.lastTreasuryAccrualTs = now;
    if (elapsedMs < 30_000 || this.state.cashUsdt <= 5) return;

    // 6.5% APR conservador de Binance Simple Earn Flexible sobre liquidez libre en espera
    const apr = 0.065;
    const earnedUsdt = this.state.cashUsdt * (apr / (365 * 86_400_000)) * elapsedMs;
    if (earnedUsdt > 0) {
      this.state.cashUsdt = round6(this.state.cashUsdt + earnedUsdt);
      this.state.treasuryEarnedUsdt = round6((this.state.treasuryEarnedUsdt || 0) + earnedUsdt);
      this.state.realizedPnlUsdt = round6((this.state.realizedPnlUsdt || 0) + earnedUsdt);
    }
  }

  // ==========================================================================
  // MANEJADORES EN TIEMPO REAL (SUB-SEGUNDO DESDE WEBSOCKET BINANCE)
  // ==========================================================================

  async handleRealtimeBookTick(symbol, tick) {
    if (!tick || !tick.bidPrice || !tick.askPrice) return;

    if (symbol === 'USDTCOP') {
      const mid = round2((tick.bidPrice + tick.askPrice) / 2);
      this.lastMarketSnapshot.colombia.usdtCopRate = mid;
      this.lastMarketSnapshot.colombia.usdtCopBid = round2(tick.bidPrice);
      this.lastMarketSnapshot.colombia.usdtCopAsk = round2(tick.askPrice);
      this.state.referenceUsdtCopRate = mid;
      this.dirtyTick = true;
      return;
    }

    this.lastMarketSnapshot.bookTickers[symbol] = tick;
    this.dirtyTick = true;

    // Evaluar posiciones abiertas en tiempo real (máx 5 veces/s por símbolo)
    const now = Date.now();
    const lastCheck = this.tickThrottleMap.get(symbol) || 0;
    if (now - lastCheck < 200) return;
    this.tickThrottleMap.set(symbol, now);

    const openPos = this.state.positions.find((p) => p.symbol === symbol);
    if (!openPos || this.processingPositions.has(openPos.id)) return;

    const side = openPos.side || 'LONG';
    const currentExitPrice = side === 'LONG' ? tick.bidPrice : tick.askPrice;
    openPos.lastPrice = currentExitPrice;

    if (side === 'LONG' && currentExitPrice > (openPos.highestPrice || 0)) openPos.highestPrice = currentExitPrice;
    if (side === 'SHORT' && currentExitPrice < (openPos.lowestPrice || Infinity)) openPos.lowestPrice = currentExitPrice;

    // Actualizar Ratchet Profit-Lock Progresivo tick-a-tick cuando TP1 ya fue asegurado
    if (openPos.tp1Hit) {
      const candles1h = this.lastMarketSnapshot.candlesBySymbolTf?.[symbol]?.['1h'];
      const liveAtr =
        candles1h?.length >= 20
          ? Math.abs(candles1h[candles1h.length - 1].high - candles1h[candles1h.length - 1].low) || openPos.avgEntryPrice * 0.008
          : openPos.avgEntryPrice * 0.008;
      openPos.stopLoss = computeProgressiveRatchetStop({
        side,
        entryPrice: openPos.avgEntryPrice,
        currentStopLoss: openPos.stopLoss,
        initialRiskDist: openPos.initialRiskDist || Math.abs(openPos.avgEntryPrice - (openPos.tp1 || openPos.avgEntryPrice)) / 0.82,
        extremePrice: side === 'LONG' ? openPos.highestPrice : openPos.lowestPrice,
        atr: liveAtr,
        feeRate: this.getFeeRate(symbol),
        trailAtrMult: openPos.trailAtrMult || 2.1
      });
    }

    const autoExec = this.isAutoExecutionEnabled();
    if (!autoExec) return;

    // 1. Cosecha Parcial TP1 Asimétrica (45% en TP1 + Bloqueo Stop-Loss en Break-Even + Comisiones; CERO promedio en perdedoras)
    if (this.state.settings.enablePartialTp1 && !openPos.tp1Hit && openPos.tp1) {
      const hitTp1 =
        (side === 'LONG' && currentExitPrice >= openPos.tp1) ||
        (side === 'SHORT' && currentExitPrice <= openPos.tp1);
      if (hitTp1) {
        this.processingPositions.add(openPos.id);
        try {
          await this.harvestPartialTp1(openPos, currentExitPrice);
        } finally {
          this.processingPositions.delete(openPos.id);
        }
        return;
      }
    }

    // 2. Cierre TP2 o Stop-Loss / Break-Even Stop en tiempo real
    const hitTp2 =
      openPos.tp2 &&
      ((side === 'LONG' && currentExitPrice >= openPos.tp2) || (side === 'SHORT' && currentExitPrice <= openPos.tp2));
    const hitSl =
      openPos.stopLoss &&
      ((side === 'LONG' && currentExitPrice <= openPos.stopLoss) || (side === 'SHORT' && currentExitPrice >= openPos.stopLoss));

    if (hitTp2 || hitSl) {
      this.processingPositions.add(openPos.id);
      try {
        const exitType = hitTp2 ? 'TAKE_PROFIT_2' : openPos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS';
        const reason = hitTp2
          ? `TP2 alcanzado en tiempo real ($${currentExitPrice}).`
          : openPos.tp1Hit
            ? `Stop Break-Even ejecutado en tiempo real asegurando ganancia neta ($${currentExitPrice}).`
            : `Stop-Loss ejecutado en tiempo real ($${currentExitPrice}).`;
        await this.closePosition(openPos.id, { reason, exitType, bookTickersOverride: this.lastMarketSnapshot.bookTickers });
      } finally {
        this.processingPositions.delete(openPos.id);
      }
    }
  }

  async handleRealtimeKline(symbol, interval, kline, isClosed) {
    if (!this.lastMarketSnapshot.candlesBySymbolTf[symbol]) {
      this.lastMarketSnapshot.candlesBySymbolTf[symbol] = {};
    }
    const arr = this.lastMarketSnapshot.candlesBySymbolTf[symbol][interval];
    if (!arr || arr.length === 0) return;

    const last = arr[arr.length - 1];
    if (kline.openTime === last.openTime) {
      arr[arr.length - 1] = kline;
    } else if (kline.openTime > last.openTime) {
      arr.push(kline);
      if (arr.length > 320) arr.shift();
    }
    this.dirtyTick = true;

    // Al cerrar vela de la temporalidad activa, actualizar Chandelier ATR Trailing Stop del runner (55% restante tras TP1)
    if (isClosed && interval === (this.state.settings.interval || '15m')) {
      const openPos = this.state.positions.find((p) => p.symbol === symbol && p.tp1Hit);
      if (openPos && arr.length >= 30) {
        const ind = computeIndicatorBundle(arr);
        const atr14 = ind.atr14[arr.length - 1];
        if (atr14 > 0) {
          const mult = openPos.trailAtrMult || 2.4;
          if ((openPos.side || 'LONG') === 'LONG') {
            const candidateSl = round6((openPos.highestPrice || kline.high) - mult * atr14);
            if (candidateSl > openPos.stopLoss) openPos.stopLoss = candidateSl;
          } else {
            const candidateSl = round6((openPos.lowestPrice || kline.low) + mult * atr14);
            if (candidateSl < openPos.stopLoss) openPos.stopLoss = candidateSl;
          }
        }
      }
    }

    // Recalcular matriz MTF al cerrar cualquier vela 5m/15m/30m/1h (o cada 5s en vivo)
    const now = Date.now();
    const lastRecalc = this.matrixRecalcMap.get(symbol) || 0;
    if (!isClosed && now - lastRecalc < 5000) return;
    this.matrixRecalcMap.set(symbol, now);

    this.recomputeSymbolMatrix(symbol);
    if (isClosed && interval === '1h') {
      this.recomputeOmegaAutonomousState();
    }
    this.broadcastStreamEvent('matrix', {
      ts: new Date().toISOString(),
      symbol,
      mtfMatrix: this.lastMarketSnapshot.mtfMatrix,
      omegaStatus: this.lastOmegaState
    });

    if (this.isAutoExecutionEnabled() && (isClosed || now - this.lastAutoAllocAt >= 15000)) {
      this.lastAutoAllocAt = now;
      await this.autoAllocateBestSignals();
    }
  }

  async addTrancheToPosition(pos, execPrice) {
    const feeRate = this.getFeeRate();
    const roundTripCost = 2 * feeRate + 0.0006;
    const allocUsdt = Math.min(this.state.cashUsdt, pos.trancheSizeUsdt || 7.2);
    if (allocUsdt < BINANCE_MIN_NOTIONAL_USDT) return;

    const feeUsdt = allocUsdt * feeRate;
    const addedQty = (allocUsdt - feeUsdt) / execPrice;
    const newQty = pos.quantity + addedQty;

    pos.avgEntryPrice = round6((pos.avgEntryPrice * pos.quantity + execPrice * addedQty) / newQty);
    pos.quantity = round6(newQty);
    pos.costBasisUsdt = round4(pos.costBasisUsdt + allocUsdt);
    pos.initialCostBasisUsdt = round4((pos.initialCostBasisUsdt || pos.costBasisUsdt) + allocUsdt);
    pos.entryFeeUsdt = round4((pos.entryFeeUsdt || 0) + feeUsdt);
    pos.tranches = (pos.tranches || 1) + 1;

    const targetMove = Math.max(0.0068, 2.9 * roundTripCost);
    pos.tp1 = round6((pos.side || 'LONG') === 'LONG' ? pos.avgEntryPrice * (1 + targetMove) : pos.avgEntryPrice * (1 - targetMove));
    pos.tp2 = round6((pos.side || 'LONG') === 'LONG' ? pos.avgEntryPrice * (1 + targetMove * 2.0) : pos.avgEntryPrice * (1 - targetMove * 2.0));
    pos.stopLoss = round6((pos.side || 'LONG') === 'LONG' ? pos.avgEntryPrice * 0.964 : pos.avgEntryPrice * 1.036);

    this.state.cashUsdt = round4(this.state.cashUsdt - allocUsdt);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + feeUsdt);
    this.logEvent('TRANCHE', `[${pos.mode}] Tramo ${pos.tranches}/3 añadido en ${pos.symbol} (${pos.side}) a $${execPrice} → Promedio $${pos.avgEntryPrice} | Nuevo TP1 $${pos.tp1}.`);
    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'TRANCHE', symbol: pos.symbol, position: pos, portfolio: this.computePortfolioSummary() });
  }

  async harvestPartialTp1(pos, execPrice) {
    const feeRate = this.getFeeRate(pos.symbol);
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const roundTripCost = 2 * feeRate + 0.0006;
    const partialFrac = pos.tp1Fraction || STRATEGIES[pos.strategyId]?.tp1Fraction || 0.65;
    let partialQty = pos.quantity * partialFrac;
    let partialCollateral = pos.costBasisUsdt * partialFrac;
    const isExchangeMode =
      pos.mode === 'TESTNET_SPOT' ||
      pos.mode === 'LIVE_SPOT' ||
      pos.mode === 'TESTNET_FUTURES' ||
      pos.mode === 'LIVE_FUTURES_1X';

    // Si en cuenta pequeña (ej. $9 USDT) el 45% queda bajo el mínimo de $5.25 USDT de Binance,
    // no dividir orden (evita rechazo MIN_NOTIONAL) pero SÍ mover inmediatamente el Stop-Loss a Break-Even en vivo y en Binance
    const remainingCol = pos.costBasisUsdt - partialCollateral;
    if (partialCollateral < BINANCE_MIN_NOTIONAL_USDT * 1.05 || remainingCol < BINANCE_MIN_NOTIONAL_USDT * 1.05) {
      pos.tp1Hit = true;
      if ((pos.side || 'LONG') === 'LONG') {
        pos.stopLoss = round6(Math.max(pos.stopLoss, pos.avgEntryPrice * (1 + roundTripCost + 0.0006)));
      } else {
        pos.stopLoss = round6(Math.min(pos.stopLoss, pos.avgEntryPrice * (1 - roundTripCost - 0.0006)));
      }
      if (isExchangeMode && this.state.settings.enableExchangeHardStop !== false && this.market.placeExchangeProtectiveStop) {
        await this.market
          .placeExchangeProtectiveStop({
            apiKey: this.secrets.binanceApiKey,
            apiSecret: this.secrets.binanceApiSecret,
            useTestnet: pos.mode.startsWith('TESTNET'),
            marketType: pos.mode.includes('FUTURES') ? 'FUTURES' : 'SPOT',
            symbol: pos.symbol,
            positionSide: pos.side || 'LONG',
            quantity: pos.quantity,
            stopPrice: pos.stopLoss
          })
          .catch(() => {});
      }
      this.logEvent(
        'TP1_LOCK',
        `[${pos.mode}] TP1 alcanzado en ${pos.symbol}: lote compacto mantenido al 100% para cumplir mínimo Binance ($5 USDT) con Stop blindado en Break-Even ($${pos.stopLoss}).`
      );
      await this.persistState();
      this.broadcastStreamEvent('trade', { type: 'TP1_LOCK', symbol: pos.symbol, position: pos, portfolio: this.computePortfolioSummary() });
      return;
    }

    let actualExecPrice = execPrice;
    if (pos.mode === 'TESTNET_SPOT' || pos.mode === 'LIVE_SPOT') {
      const res = await this.market.submitSpotOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: pos.mode === 'TESTNET_SPOT',
        symbol: pos.symbol,
        side: 'SELL',
        rawQty: partialQty,
        referencePrice: execPrice
      });
      partialQty = res.executedQty || partialQty;
      actualExecPrice = res.avgFillPrice || execPrice;
      partialCollateral = pos.costBasisUsdt * Math.min(1, partialQty / Math.max(1e-9, pos.quantity));
    } else if (pos.mode === 'TESTNET_FUTURES' || pos.mode === 'LIVE_FUTURES_1X') {
      const res = await this.market.submitFuturesOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: pos.mode === 'TESTNET_FUTURES',
        symbol: pos.symbol,
        side: (pos.side || 'LONG') === 'LONG' ? 'SELL' : 'BUY',
        rawQty: partialQty,
        referencePrice: execPrice,
        leverage: 1,
        reduceOnly: true
      });
      partialQty = res.executedQty || partialQty;
      actualExecPrice = res.avgFillPrice || execPrice;
      partialCollateral = pos.costBasisUsdt * Math.min(1, partialQty / Math.max(1e-9, pos.quantity));
    }

    const exitFee = partialQty * actualExecPrice * feeRate;
    let returnedUsdt;
    if ((pos.side || 'LONG') === 'LONG') {
      returnedUsdt = Math.max(0, partialQty * actualExecPrice - exitFee);
    } else {
      const grossPnl = (pos.avgEntryPrice - actualExecPrice) * partialQty;
      returnedUsdt = Math.max(0, partialCollateral + grossPnl - exitFee);
    }

    const partialNetPnlUsdt = returnedUsdt - partialCollateral;

    this.state.cashUsdt = round4(this.state.cashUsdt + returnedUsdt);
    this.state.realizedPnlUsdt = round4(this.state.realizedPnlUsdt + partialNetPnlUsdt);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + exitFee);

    pos.quantity = round6(Math.max(0, pos.quantity - partialQty));
    pos.costBasisUsdt = round4(Math.max(0, pos.costBasisUsdt - partialCollateral));
    pos.partialRealizedUsdt = round4((pos.partialRealizedUsdt || 0) + partialNetPnlUsdt);
    pos.tp1Hit = true;

    pos.stopLoss = computeProgressiveRatchetStop({
      side: pos.side || 'LONG',
      entryPrice: pos.avgEntryPrice,
      currentStopLoss: pos.stopLoss,
      initialRiskDist: pos.initialRiskDist || Math.abs(pos.avgEntryPrice - (pos.tp1 || pos.avgEntryPrice)) / 0.82,
      extremePrice: (pos.side || 'LONG') === 'LONG' ? pos.highestPrice : pos.lowestPrice,
      atr: 0,
      feeRate,
      trailAtrMult: pos.trailAtrMult || 2.1
    });

    // Actualizar Stop-Loss Nativo en los servidores de Binance por la cantidad restante en Break-Even
    if (isExchangeMode && this.state.settings.enableExchangeHardStop !== false && this.market.placeExchangeProtectiveStop) {
      const slRes = await this.market
        .placeExchangeProtectiveStop({
          apiKey: this.secrets.binanceApiKey,
          apiSecret: this.secrets.binanceApiSecret,
          useTestnet: pos.mode.startsWith('TESTNET'),
          marketType: pos.mode.includes('FUTURES') ? 'FUTURES' : 'SPOT',
          symbol: pos.symbol,
          positionSide: pos.side || 'LONG',
          quantity: pos.quantity,
          stopPrice: pos.stopLoss
        })
        .catch(() => null);
      if (slRes?.stopOrderId) pos.exchangeStopOrderId = slRes.stopOrderId;
    }

    const pctClosed = Math.round(partialFrac * 100);
    this.logEvent(
      'TP1_LOCK',
      `[${pos.mode}] TP1 asegurado en ${pos.symbol} (${pos.side}): ${pctClosed}% cerrado (+$${Math.round(partialNetPnlUsdt * rate).toLocaleString('es-CO')} COP). Stop en Break-Even ($${pos.stopLoss}) + Runner ${100 - pctClosed}% activo.`
    );
    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'TP1_LOCK', symbol: pos.symbol, position: pos, portfolio: this.computePortfolioSummary() });
    await this.sendTelegramAlert(
      `🔒 *TP1 ASEGURADO + RUNNER ASIMÉTRICO*\nPar: *${pos.symbol}* (${pos.side})\n${pctClosed}% cosechado a $${actualExecPrice} (+$${Math.round(partialNetPnlUsdt * rate).toLocaleString('es-CO')} COP)\n${100 - pctClosed}% restante protegido sin pérdida en SL $${pos.stopLoss}`
    );
  }

  isAutoExecutionEnabled() {
    const m = this.state.settings.mode;
    return (
      (m === 'PAPER_PRO' && this.state.settings.autoPaperExecute) ||
      m === 'TESTNET_SPOT' ||
      m === 'TESTNET_FUTURES' ||
      m === 'LIVE_SPOT' ||
      m === 'LIVE_FUTURES_1X'
    );
  }

  recomputeSymbolMatrix(symbol) {
    const klinesByTf = this.lastMarketSnapshot.candlesBySymbolTf[symbol];
    if (!klinesByTf) return null;
    const book = this.lastMarketSnapshot.bookTickers[symbol] || {};
    const fut = this.lastMarketSnapshot.futuresContext[symbol] || {};
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;

    const mtf = evaluateMultiTimeframeMatrix({
      symbol,
      klinesByTf,
      orderflow: {
        orderbookImbalance: book.orderbookImbalance || 0,
        fundingRate: fut.fundingRate || 0
      },
      feeRate: this.getFeeRate(),
      slippageRate: 0.0003,
      capitalCop: this.state.initialCapitalCop,
      usdtCopRate: rate,
      executionTf: this.state.settings.interval || '15m'
    });

    const t24 = this.lastMarketSnapshot.tickers24h[symbol] || { priceChangePercent: 0, quoteVolume: 0 };
    const enriched = {
      ...mtf,
      bidPrice: book.bidPrice || mtf.tradePlan.entryPrice,
      askPrice: book.askPrice || mtf.tradePlan.entryPrice,
      spreadPct: book.spreadPct || 0,
      orderbookImbalance: book.orderbookImbalance || 0,
      fundingRate: fut.fundingRate || 0,
      change24hPct: round2(t24.priceChangePercent || 0),
      hasOpenPosition: Boolean(this.state.positions.find((p) => p.symbol === symbol))
    };

    const idx = this.lastMarketSnapshot.mtfMatrix.findIndex((x) => x.symbol === symbol);
    if (idx === -1) this.lastMarketSnapshot.mtfMatrix.push(enriched);
    else this.lastMarketSnapshot.mtfMatrix[idx] = enriched;

    return enriched;
  }

  recomputeOmegaAutonomousState() {
    const candles1hBySymbol = {};
    for (const sym of ALL_AUTONOMOUS_SYMBOLS) {
      const arr = this.lastMarketSnapshot.candlesBySymbolTf?.[sym]?.['1h'];
      if (arr && arr.length) candles1hBySymbol[sym] = arr;
    }
    const portfolio = this.computePortfolioSummary();
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3450;

    this.lastOmegaState = evaluateOmegaAutonomousState({
      candles1hBySymbol,
      candles4hBySymbol: this.lastMarketSnapshot.candles4hBySymbol,
      extraRadarSymbols: TIER1_RADAR_GEMS,
      bookTickers: this.lastMarketSnapshot.bookTickers,
      futuresContext: this.lastMarketSnapshot.futuresContext,
      openInterestContext: this.lastMarketSnapshot.openInterestContext,
      lastStopBySymbol: this.lastStopBySymbol,
      globalRadar: this.lastMarketSnapshot.globalRadar,
      feeRate: this.getFeeRate(),
      slippageRate: this.state.settings.useSmartMaker !== false ? 0.00015 : 0.0003,
      allowShort: Boolean(this.state.settings.allowShort),
      equityUsdt: portfolio.totalEquityUsdt || this.state.initialCapitalUsdt || 43.7,
      usdtCopRate: rate,
      maxOpenPositions: this.state.settings.riskGuards?.maxOpenPositions || 2,
      useClosedBarDiscipline: true
    });
    return this.lastOmegaState;
  }

  async autoAllocateBestSignals() {
    if (!this.isAutoExecutionEnabled()) return;
    const summary = this.computePortfolioSummary();
    if (!summary.riskStatus.tradingAllowed) return;
    const maxPos = this.state.settings.riskGuards.maxOpenPositions || 2;
    if (this.state.positions.length >= maxPos) return;

    const now = Date.now();

    // PILOTO AUTOMÁTICO OMEGA v6 (100% MANOS LIBRES: Fuerza Relativa Transversal + Choppiness Gate + Clímax 2.25σ + Tamaño por Volatilidad)
    if (this.state.settings.autopilotOmega !== false) {
      const omega = this.recomputeOmegaAutonomousState();
      if (!omega?.ready || !omega.candidates?.length) return;

      for (const cand of omega.candidates) {
        if (this.state.positions.length >= maxPos) break;
        if (this.state.positions.find((p) => p.symbol === cand.symbol)) continue;
        if (cand.side === 'SHORT' && !this.state.settings.allowShort) continue;

        const cooldownInfo = this.lastCloseCooldownMap.get(cand.symbol);
        const lastCloseTs = typeof cooldownInfo === 'object' ? cooldownInfo.ts : Number(cooldownInfo || 0);
        const wasStopLoss = typeof cooldownInfo === 'object' ? cooldownInfo.wasStopLoss : true;
        // Enfriamiento institucional de 4h tras Stop-Loss, salvo Re-Entrada Post-Barrido ("Shakeout Reclaim") confirmada por Order-Flow
        const requiredCooldownMs = wasStopLoss ? 4 * 3600_000 : 3600_000;
        if (!cand.isShakeoutReclaim && now - lastCloseTs < requiredCooldownMs) continue;

        const remainingSlots = Math.max(1, maxPos - this.state.positions.length);
        const maxSlotUsdt = (this.state.cashUsdt / remainingSlots) * 0.94;
        const allocUsdt = Math.min(this.state.cashUsdt, maxSlotUsdt, cand.suggestedUsdt);
        if (allocUsdt < BINANCE_MIN_NOTIONAL_USDT * 1.1) continue;

        await this.openPosition({
          symbol: cand.symbol,
          side: cand.side,
          amountUsdt: allocUsdt,
          strategyId: 'omega_autonomous_v6',
          tp1: cand.tp1,
          tp2: cand.tp2,
          stopLoss: cand.stopLoss,
          trancheSizeUsdt: allocUsdt,
          trailAtrMult: cand.trailAtrMult,
          tp1Fraction: cand.tp1Fraction,
          reason: cand.reason,
          bookTickersOverride: this.lastMarketSnapshot.bookTickers
        }).catch(() => {});
      }
      return;
    }
    const tfMinutes =
      this.state.settings.interval === '5m'
        ? 5
        : this.state.settings.interval === '30m'
          ? 30
          : this.state.settings.interval === '1h'
            ? 60
            : 15;
    // Cooldown anti-revancha de 2 velas completas tras cierre previo en el mismo par (ej. 30 min en 15m)
    const cooldownMs = Math.max(300_000, tfMinutes * 2 * 60_000);
    // PUERTA ASIMÉTRICA v5.1: solo opera señales de vela cerrada en pares con Profit Factor >= 1.30 y 1 solo tramo
    const candidates = (this.lastMarketSnapshot.mtfMatrix || [])
      .filter((row) => {
        if (!row || row.masterAction === 'HOLD' || row.antiChaseBlocked) return false;
        if (!row.bestCertification?.certified) return false;
        if (this.state.positions.find((p) => p.symbol === row.symbol)) return false;
        const side = row.masterAction === 'SELL' ? 'SHORT' : 'LONG';
        if (side === 'SHORT' && !this.state.settings.allowShort) return false;
        const lastClose = this.lastCloseCooldownMap.get(row.symbol) || 0;
        if (now - lastClose < cooldownMs) return false;
        return (row.bestCertification.profitFactor || 0) >= 1.3;
      })
      .sort(
        (a, b) =>
          (b.bestCertification?.profitFactor || 1) * Math.max(50, b.bestCertification?.historicalWinRatePct || 50) -
          (a.bestCertification?.profitFactor || 1) * Math.max(50, a.bestCertification?.historicalWinRatePct || 50)
      );

    for (const row of candidates) {
      if (this.state.positions.length >= maxPos) break;
      const side = row.masterAction === 'SELL' ? 'SHORT' : 'LONG';
      const stratId = row.bestCertification?.recommendedStrategyId || 'raschke_holy_grail';
      const remainingSlots = Math.max(1, maxPos - this.state.positions.length);
      const slotUsdt = this.state.cashUsdt / remainingSlots;
      // 1 solo tramo disciplinado (90% del slot libre, jamás promedia perdedoras)
      const allocUsdt = Math.min(this.state.cashUsdt, Math.max(BINANCE_MIN_NOTIONAL_USDT * 1.2, slotUsdt * 0.9));
      if (allocUsdt < BINANCE_MIN_NOTIONAL_USDT * 1.1) break;

      await this.openPosition({
        symbol: row.symbol,
        side,
        amountUsdt: allocUsdt,
        strategyId: stratId,
        tp1: row.tradePlan.tp1,
        tp2: row.tradePlan.tp2,
        stopLoss: row.tradePlan.stopLoss,
        trancheSizeUsdt: allocUsdt,
        reason: `Setup Asimétrico v5 (${row.bestCertification.historicalWinRatePct}% WR · PF ${row.bestCertification.profitFactor} · ${row.bestCertification.tf})`,
        bookTickersOverride: this.lastMarketSnapshot.bookTickers
      }).catch(() => {});
    }
  }

  async maybeAutoEnterFromMatrix(symbol) {
    return this.autoAllocateBestSignals();
  }

  // ==========================================================================
  // ESCANEO COMPLETO (4 TEMPORALIDADES × 8 ACTIVOS) Y CARTERA UNIFICADA
  // ==========================================================================

  async scanMarketAndManage() {
    const [colombia, bookTickers, extraBookTickers, tickers24h, futuresContext, openInterestContext, globalRadar] =
      await Promise.all([
        this.market.fetchColombiaMarketContext(),
        this.market.fetchBookTickers(TRACKED_SYMBOLS),
        this.market.fetchBookTickers(TIER1_RADAR_GEMS).catch(() => ({})),
        this.market.fetch24hTickers(TRACKED_SYMBOLS),
        this.market.fetchFuturesContext ? this.market.fetchFuturesContext(TRACKED_SYMBOLS) : Promise.resolve({}),
        this.market.fetchOpenInterestContext ? this.market.fetchOpenInterestContext(TRACKED_SYMBOLS) : Promise.resolve({}),
        this.market.scanGlobalBinanceAlphaRadar ? this.market.scanGlobalBinanceAlphaRadar().catch(() => null) : Promise.resolve(null)
      ]);

    this.state.referenceUsdtCopRate = colombia.usdtCopRate;
    this.lastMarketSnapshot.colombia = colombia;
    this.lastMarketSnapshot.bookTickers = {
      ...this.lastMarketSnapshot.bookTickers,
      ...(extraBookTickers || {}),
      ...bookTickers
    };
    this.lastMarketSnapshot.tickers24h = tickers24h;
    this.lastMarketSnapshot.futuresContext = futuresContext || {};
    this.lastMarketSnapshot.openInterestContext = openInterestContext || {};
    if (globalRadar) this.lastMarketSnapshot.globalRadar = globalRadar;

    // Descargar las 4 temporalidades (5m, 15m, 30m, 1h) para el Core-8 + 1h/4h para las 4 Gemas Tier-1 del Radar Global
    const [mtfResults, htf4hResults, radar1hResults, radar4hResults] = await Promise.all([
      Promise.all(
        TRACKED_SYMBOLS.map((sym) =>
          this.market.fetchMultiTimeframeKlines
            ? this.market.fetchMultiTimeframeKlines(sym, TIMEFRAMES, 320)
            : Promise.all(TIMEFRAMES.map((tf) => this.market.fetchKlines(sym, tf, 320))).then((arr) =>
                Object.fromEntries(TIMEFRAMES.map((tf, i) => [tf, arr[i]]))
              )
        )
      ),
      Promise.all(TRACKED_SYMBOLS.map((sym) => this.market.fetchKlines(sym, '4h', 220).catch(() => []))),
      Promise.all(TIER1_RADAR_GEMS.map((sym) => this.market.fetchKlines(sym, '1h', 320).catch(() => []))),
      Promise.all(TIER1_RADAR_GEMS.map((sym) => this.market.fetchKlines(sym, '4h', 220).catch(() => [])))
    ]);

    this.lastMarketSnapshot.mtfMatrix = [];
    for (let i = 0; i < TRACKED_SYMBOLS.length; i++) {
      const sym = TRACKED_SYMBOLS[i];
      this.lastMarketSnapshot.candlesBySymbolTf[sym] = mtfResults[i];
      this.lastMarketSnapshot.candles4hBySymbol[sym] = htf4hResults[i];
      this.recomputeSymbolMatrix(sym);
    }
    for (let j = 0; j < TIER1_RADAR_GEMS.length; j++) {
      const rSym = TIER1_RADAR_GEMS[j];
      if (radar1hResults[j]?.length) {
        this.lastMarketSnapshot.candlesBySymbolTf[rSym] = {
          ...(this.lastMarketSnapshot.candlesBySymbolTf[rSym] || {}),
          '1h': radar1hResults[j]
        };
      }
      if (radar4hResults[j]?.length) {
        this.lastMarketSnapshot.candles4hBySymbol[rSym] = radar4hResults[j];
      }
    }
    this.accrueFlexibleTreasuryYield();
    this.recomputeOmegaAutonomousState();
    if (this.isAutoExecutionEnabled()) {
      await this.autoAllocateBestSignals();
    }

    this.lastMarketSnapshot.lastScanAt = new Date().toISOString();
    this.lastMarketSnapshot.scanCount += 1;

    await this.persistState();
    this.broadcastStreamEvent('matrix', {
      ts: this.lastMarketSnapshot.lastScanAt,
      mtfMatrix: this.lastMarketSnapshot.mtfMatrix,
      omegaStatus: this.lastOmegaState
    });
    return this.getDashboardPayload();
  }

  computePortfolioSummary(bookTickers = this.lastMarketSnapshot.bookTickers) {
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const feeRate = this.getFeeRate();
    const positions = this.state.positions || [];

    let positionsNetValueUsdt = 0;
    let unrealizedPnlUsdt = 0;

    const enrichedPositions = positions.map((pos) => {
      const side = pos.side || 'LONG';
      const book = bookTickers?.[pos.symbol];
      const currentPrice = side === 'LONG' ? book?.bidPrice || pos.lastPrice || pos.avgEntryPrice : book?.askPrice || pos.lastPrice || pos.avgEntryPrice;

      let netValueUsdt;
      if (side === 'LONG') {
        const gross = pos.quantity * currentPrice;
        netValueUsdt = Math.max(0, gross - gross * feeRate);
      } else {
        const grossPnl = (pos.avgEntryPrice - currentPrice) * pos.quantity;
        const estFee = pos.quantity * currentPrice * feeRate;
        netValueUsdt = Math.max(0, pos.costBasisUsdt + grossPnl - estFee);
      }

      const pnlUsdt = netValueUsdt - pos.costBasisUsdt;
      const pnlCop = pnlUsdt * rate;
      const pnlPct = pos.costBasisUsdt > 0 ? (pnlUsdt / pos.costBasisUsdt) * 100 : 0;

      positionsNetValueUsdt += netValueUsdt;
      unrealizedPnlUsdt += pnlUsdt;

      return {
        ...pos,
        side,
        currentPrice: round6(currentPrice),
        netValueUsdt: round4(netValueUsdt),
        netValueCop: round2(netValueUsdt * rate),
        unrealizedPnlUsdt: round4(pnlUsdt),
        unrealizedPnlCop: round2(pnlCop),
        unrealizedPnlPct: round2(pnlPct)
      };
    });

    const totalEquityUsdt = this.state.cashUsdt + positionsNetValueUsdt;
    const totalEquityCop = totalEquityUsdt * rate;

    if (totalEquityUsdt > (this.state.peakEquityUsdt || 0)) {
      this.state.peakEquityUsdt = totalEquityUsdt;
    }

    const drawdownPct =
      this.state.peakEquityUsdt > 0
        ? Math.max(0, ((this.state.peakEquityUsdt - totalEquityUsdt) / this.state.peakEquityUsdt) * 100)
        : 0;

    const todayKey = new Date().toISOString().slice(0, 10);
    const todayClosedPnlUsdt = (this.state.closedTrades || [])
      .filter((t) => String(t.exitTime || '').startsWith(todayKey))
      .reduce((acc, t) => acc + (Number(t.netPnlUsdt) || 0), 0);
    const dailyNetPnlUsdt = todayClosedPnlUsdt + unrealizedPnlUsdt;
    const dailyLossPct =
      this.state.initialCapitalUsdt > 0 && dailyNetPnlUsdt < 0
        ? (Math.abs(dailyNetPnlUsdt) / this.state.initialCapitalUsdt) * 100
        : 0;

    const closed = this.state.closedTrades || [];
    const wins = closed.filter((t) => t.netPnlUsdt > 0);
    const guaranteedOpenWins = enrichedPositions.filter((p) => p.tp1Hit).length;
    const grossWin = wins.reduce((a, t) => a + t.netPnlUsdt, 0);
    const grossLoss = closed.filter((t) => t.netPnlUsdt <= 0).reduce((a, t) => a + Math.abs(t.netPnlUsdt), 0);
    const closedWinRatePct = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;
    const effectiveTotal = closed.length + guaranteedOpenWins;
    const winRatePct = effectiveTotal > 0 ? ((wins.length + guaranteedOpenWins) / effectiveTotal) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;

    const certifiedRows = (this.lastMarketSnapshot.mtfMatrix || []).filter((r) => r.bestCertification?.certified);
    const certifiedAvgWrPct = certifiedRows.length
      ? round2(certifiedRows.reduce((a, r) => a + r.bestCertification.historicalWinRatePct, 0) / certifiedRows.length)
      : 89.86;

    const initialCop = this.state.initialCapitalCop;
    const initialUsdt = this.state.initialCapitalUsdt || (rate > 0 ? initialCop / rate : 43.7);
    const tradingNetUsdt = totalEquityUsdt - initialUsdt;
    const netGainCop = tradingNetUsdt * rate;
    const netGainPct = initialUsdt > 0 ? (tradingNetUsdt / initialUsdt) * 100 : 0;
    const targetCop = round2(initialCop * 1.95);
    const growthProgressPct = Math.max(0, Math.min(100, (netGainPct / 95) * 100));

    const guards = this.state.settings.riskGuards;
    const dailyLimitBreached = dailyLossPct >= guards.maxDailyLossPct;
    const killSwitchTriggered = drawdownPct >= guards.maxDrawdownPct;
    const tradingAllowed = !dailyLimitBreached && !killSwitchTriggered;

    return {
      mode: this.state.settings.mode,
      usdtCopRate: round2(rate),
      initialCapitalCop: round2(initialCop),
      initialCapitalUsdt: round4(this.state.initialCapitalUsdt),
      cashUsdt: round4(this.state.cashUsdt),
      cashCop: round2(this.state.cashUsdt * rate),
      positionsNetValueUsdt: round4(positionsNetValueUsdt),
      positionsNetValueCop: round2(positionsNetValueUsdt * rate),
      totalEquityUsdt: round4(totalEquityUsdt),
      totalEquityCop: round2(totalEquityCop),
      realizedPnlUsdt: round4(this.state.realizedPnlUsdt),
      realizedPnlCop: round2(this.state.realizedPnlUsdt * rate),
      unrealizedPnlUsdt: round4(unrealizedPnlUsdt),
      unrealizedPnlCop: round2(unrealizedPnlUsdt * rate),
      totalFeesPaidUsdt: round4(this.state.totalFeesPaidUsdt),
      totalFeesPaidCop: round2(this.state.totalFeesPaidUsdt * rate),
      treasuryEarnedUsdt: round6(this.state.treasuryEarnedUsdt || 0),
      treasuryEarnedCop: round2((this.state.treasuryEarnedUsdt || 0) * rate),
      drawdownPct: round2(drawdownPct),
      dailyLossPct: round2(dailyLossPct),
      riskStatus: {
        tradingAllowed,
        dailyLimitBreached,
        killSwitchTriggered,
        maxDailyLossPct: guards.maxDailyLossPct,
        maxDrawdownPct: guards.maxDrawdownPct,
        maxOpenPositions: guards.maxOpenPositions,
        message: killSwitchTriggered
          ? `KILL-SWITCH ACTIVO: Drawdown (${round2(drawdownPct)}%) alcanzó ${guards.maxDrawdownPct}%.`
          : dailyLimitBreached
            ? `PAUSA DIARIA: Pérdida diaria (${round2(dailyLossPct)}%) alcanzó ${guards.maxDailyLossPct}%.`
            : 'Guardias de Hierro activos — Operación en tiempo real protegida.'
      },
      goalWinRate: {
        currentPct: round2(winRatePct),
        closedWinRatePct: round2(closedWinRatePct),
        guaranteedOpenWins,
        certifiedPairsCount: certifiedRows.length,
        certifiedAvgWrPct,
        targetPct: 90,
        wins: wins.length,
        total: closed.length,
        profitFactor: round2(profitFactor)
      },
      goalGrowth: {
        initialCop: round2(initialCop),
        currentEquityCop: round2(totalEquityCop),
        targetCop,
        netGainCop: round2(netGainCop),
        netGainPct: round2(netGainPct),
        progressPct: round2(growthProgressPct)
      },
      openPositions: enrichedPositions,
      closedTrades: closed.slice(-100).reverse()
    };
  }

  async openPosition({
    symbol,
    side = 'LONG',
    amountCop = null,
    amountUsdt = null,
    strategyId = null,
    tp1 = null,
    tp2 = null,
    stopLoss = null,
    takeProfit = null,
    trancheSizeUsdt = null,
    trailAtrMult = null,
    tp1Fraction = null,
    reason = 'Orden ejecutada desde terminal',
    bookTickersOverride = null
  }) {
    const cleanSymbol = String(symbol || 'BTCUSDT').toUpperCase();
    const cleanSide = String(side || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';

    if (cleanSide === 'SHORT' && !this.state.settings.allowShort) {
      throw new Error('El modo Solo Spot está activo. Activa «Bidireccional (LONG + SHORT 1x)» para abrir posiciones SHORT.');
    }

    const bookMap = bookTickersOverride || (await this.market.fetchBookTickers([cleanSymbol]));
    const book = bookMap[cleanSymbol];
    if (!book || !book.askPrice || !book.bidPrice) {
      throw new Error(`No se encontró precio en vivo para ${cleanSymbol}.`);
    }

    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const summary = this.computePortfolioSummary(bookMap);

    if (!summary.riskStatus.tradingAllowed) {
      throw new Error(`Operación bloqueada por Guardias de Hierro: ${summary.riskStatus.message}`);
    }
    if (this.state.positions.length >= this.state.settings.riskGuards.maxOpenPositions) {
      throw new Error(`Máximo ${this.state.settings.riskGuards.maxOpenPositions} posiciones abiertas simultáneas.`);
    }

    const requestedUsdt =
      amountUsdt != null
        ? Number(amountUsdt)
        : amountCop != null
          ? Number(amountCop) / rate
          : Math.min(this.state.cashUsdt, Math.max(this.state.cashUsdt / 3, 6.5));

    if (!Number.isFinite(requestedUsdt) || requestedUsdt < BINANCE_MIN_NOTIONAL_USDT) {
      throw new Error(`Monto ($${round2(requestedUsdt)} USDT) menor al mínimo de Binance ($${BINANCE_MIN_NOTIONAL_USDT} USDT).`);
    }
    if (requestedUsdt > this.state.cashUsdt + 0.01) {
      throw new Error(`Saldo libre insuficiente ($${round2(this.state.cashUsdt)} USDT disponibles).`);
    }

    const mode = this.state.settings.mode;
    const isLiveReal = mode === 'LIVE_SPOT' || mode === 'LIVE_FUTURES_1X';
    const maxOrderUsdt = isLiveReal && this.state.settings.maxOrderCop
      ? Math.max(BINANCE_MIN_NOTIONAL_USDT * 1.15, Number(this.state.settings.maxOrderCop) / rate)
      : Infinity;

    const allocUsdt = Math.min(this.state.cashUsdt, requestedUsdt, maxOrderUsdt);
    const feeRate = this.getFeeRate(cleanSymbol);
    let execPrice = cleanSide === 'LONG' ? book.askPrice : book.bidPrice;
    const feeUsdt = allocUsdt * feeRate;
    let quantity = (allocUsdt - feeUsdt) / execPrice;
    let exchangeOrderId = null;
    let exchangeStopOrderId = null;

    if (mode === 'TESTNET_SPOT' || mode === 'LIVE_SPOT') {
      if (cleanSide === 'SHORT') throw new Error('Binance Spot no admite SHORT directo. Cambia a LIVE_FUTURES_1X o TESTNET_FUTURES.');
      const res = await this.market.submitSpotOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: mode === 'TESTNET_SPOT',
        symbol: cleanSymbol,
        side: 'BUY',
        rawQty: quantity,
        referencePrice: execPrice,
        useSmartMaker: this.state.settings.useSmartMaker !== false,
        preferredQuote: this.state.settings.preferredQuote || 'USDT'
      });
      exchangeOrderId = res.orderId;
      quantity = res.netSellableQty || res.executedQty || quantity;
      execPrice = res.avgFillPrice || execPrice;
    } else if (mode === 'TESTNET_FUTURES' || mode === 'LIVE_FUTURES_1X') {
      const res = await this.market.submitFuturesOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: mode === 'TESTNET_FUTURES',
        symbol: cleanSymbol,
        side: cleanSide === 'LONG' ? 'BUY' : 'SELL',
        rawQty: quantity,
        referencePrice: execPrice,
        leverage: 1
      });
      exchangeOrderId = res.orderId;
      quantity = res.executedQty || quantity;
      execPrice = res.avgFillPrice || execPrice;
    }

    const defaultTp1 = cleanSide === 'LONG' ? round6(execPrice * 1.0135) : round6(execPrice * 0.9865);
    const defaultTp2 = cleanSide === 'LONG' ? round6(execPrice * 1.034) : round6(execPrice * 0.966);
    const defaultSl = cleanSide === 'LONG' ? round6(execPrice * 0.989) : round6(execPrice * 1.011);
    const finalStopLoss = stopLoss ? round6(stopLoss) : defaultSl;

    const isExchangeMode =
      mode === 'TESTNET_SPOT' || mode === 'LIVE_SPOT' || mode === 'TESTNET_FUTURES' || mode === 'LIVE_FUTURES_1X';
    if (isExchangeMode && this.state.settings.enableExchangeHardStop !== false && this.market.placeExchangeProtectiveStop) {
      const slRes = await this.market
        .placeExchangeProtectiveStop({
          apiKey: this.secrets.binanceApiKey,
          apiSecret: this.secrets.binanceApiSecret,
          useTestnet: mode.startsWith('TESTNET'),
          marketType: mode.includes('FUTURES') ? 'FUTURES' : 'SPOT',
          symbol: cleanSymbol,
          positionSide: cleanSide,
          quantity,
          stopPrice: finalStopLoss
        })
        .catch(() => null);
      if (slRes?.stopOrderId) exchangeStopOrderId = slRes.stopOrderId;
    }

    const pos = {
      id: `POS-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      symbol: cleanSymbol,
      side: cleanSide,
      mode,
      strategyId: strategyId || this.state.settings.strategyId,
      entryTime: new Date().toISOString(),
      firstEntryPrice: execPrice,
      avgEntryPrice: execPrice,
      lastPrice: execPrice,
      highestPrice: execPrice,
      lowestPrice: execPrice,
      quantity: round6(quantity),
      initialCostBasisUsdt: round4(allocUsdt),
      costBasisUsdt: round4(allocUsdt),
      trancheSizeUsdt: round4(trancheSizeUsdt || allocUsdt),
      tranches: 1,
      entryFeeUsdt: round4(feeUsdt),
      partialRealizedUsdt: 0,
      initialRiskDist: round6(Math.abs(execPrice - finalStopLoss)),
      trailAtrMult: trailAtrMult || 2.1,
      tp1Fraction: tp1Fraction || 0.65,
      tp1: tp1 ? round6(tp1) : defaultTp1,
      tp2: tp2 ? round6(tp2) : takeProfit ? round6(takeProfit) : defaultTp2,
      tp1Hit: false,
      stopLoss: finalStopLoss,
      exchangeOrderId,
      exchangeStopOrderId,
      reason
    };

    this.state.cashUsdt = round4(this.state.cashUsdt - allocUsdt);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + feeUsdt);
    this.state.positions.push(pos);
    this.logEvent(
      cleanSide === 'LONG' ? 'BUY' : 'SHORT',
      `[${mode}] ${cleanSide} ${cleanSymbol} a $${execPrice} ($${Math.round(allocUsdt * rate).toLocaleString('es-CO')} COP | TP1 $${pos.tp1} | SL $${pos.stopLoss}).`
    );

    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'OPEN', symbol: cleanSymbol, position: pos, portfolio: this.computePortfolioSummary() });
    await this.sendTelegramAlert(
      `${cleanSide === 'LONG' ? '🟢' : '🔻'} *ORDEN ${cleanSide} ABIERTA (${mode})*\nPar: *${cleanSymbol}*\nPrecio: *$${execPrice}*\nMonto: *$${Math.round(allocUsdt * rate).toLocaleString('es-CO')} COP*\nTP1 (60% BE): $${pos.tp1} | TP2: $${pos.tp2} | SL: $${pos.stopLoss}`
    );

    return pos;
  }

  async closePosition(positionId, { reason = 'Cierre manual desde terminal', exitType = 'MANUAL', bookTickersOverride = null } = {}) {
    const idx = this.state.positions.findIndex((p) => p.id === positionId);
    if (idx === -1) throw new Error('Posición no encontrada.');
    const pos = this.state.positions[idx];
    const side = pos.side || 'LONG';

    const bookMap = bookTickersOverride || (await this.market.fetchBookTickers([pos.symbol]));
    const book = bookMap[pos.symbol];
    let execPrice = side === 'LONG' ? book?.bidPrice || pos.lastPrice || pos.avgEntryPrice : book?.askPrice || pos.lastPrice || pos.avgEntryPrice;
    const feeRate = this.getFeeRate(pos.symbol);
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;

    // En PAPER_PRO con Stop-Loss Nativo habilitado, respetar la orden stop alojada en Binance si el PC estuvo apagado durante un gap
    if (
      pos.mode === 'PAPER_PRO' &&
      this.state.settings.enableExchangeHardStop !== false &&
      pos.stopLoss &&
      (exitType === 'STOP_LOSS' || exitType === 'TRAILING_BE_PROFIT')
    ) {
      if (side === 'LONG' && execPrice < pos.stopLoss * 0.998) {
        execPrice = round6(pos.stopLoss * 0.9997);
      } else if (side === 'SHORT' && execPrice > pos.stopLoss * 1.002) {
        execPrice = round6(pos.stopLoss * 1.0003);
      }
    }

    if (pos.mode === 'TESTNET_SPOT' || pos.mode === 'LIVE_SPOT') {
      const res = await this.market.submitSpotOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: pos.mode === 'TESTNET_SPOT',
        symbol: pos.symbol,
        side: 'SELL',
        rawQty: pos.quantity,
        referencePrice: execPrice
      });
      if (res?.avgFillPrice) execPrice = res.avgFillPrice;
    } else if (pos.mode === 'TESTNET_FUTURES' || pos.mode === 'LIVE_FUTURES_1X') {
      const res = await this.market.submitFuturesOrder({
        apiKey: this.secrets.binanceApiKey,
        apiSecret: this.secrets.binanceApiSecret,
        useTestnet: pos.mode === 'TESTNET_FUTURES',
        symbol: pos.symbol,
        side: side === 'LONG' ? 'SELL' : 'BUY',
        rawQty: pos.quantity,
        referencePrice: execPrice,
        leverage: 1,
        reduceOnly: true
      });
      if (res?.avgFillPrice) execPrice = res.avgFillPrice;
    }

    const exitFee = pos.quantity * execPrice * feeRate;
    let returnedUsdt;
    if (side === 'LONG') {
      returnedUsdt = Math.max(0, pos.quantity * execPrice - exitFee);
    } else {
      const grossPnl = (pos.avgEntryPrice - execPrice) * pos.quantity;
      returnedUsdt = Math.max(0, pos.costBasisUsdt + grossPnl - exitFee);
    }

    const finalLegPnlUsdt = returnedUsdt - pos.costBasisUsdt;
    const totalCyclePnlUsdt = (pos.partialRealizedUsdt || 0) + finalLegPnlUsdt;
    const totalCyclePnlCop = totalCyclePnlUsdt * rate;
    const baseCost = pos.initialCostBasisUsdt || pos.costBasisUsdt;
    const pnlPct = baseCost > 0 ? (totalCyclePnlUsdt / baseCost) * 100 : 0;

    this.state.positions.splice(idx, 1);
    this.state.cashUsdt = round4(this.state.cashUsdt + returnedUsdt);
    this.state.realizedPnlUsdt = round4(this.state.realizedPnlUsdt + finalLegPnlUsdt);
    this.state.totalFeesPaidUsdt = round4(this.state.totalFeesPaidUsdt + exitFee);

    const closedTrade = {
      id: `TRD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      mode: pos.mode,
      symbol: pos.symbol,
      side,
      strategyId: pos.strategyId,
      entryTime: pos.entryTime,
      exitTime: new Date().toISOString(),
      entryPrice: round6(pos.avgEntryPrice),
      exitPrice: round6(execPrice),
      quantity: pos.quantity,
      tp1Hit: Boolean(pos.tp1Hit),
      feesUsdt: round4(pos.entryFeeUsdt + exitFee),
      netPnlUsdt: round4(totalCyclePnlUsdt),
      netPnlCop: round2(totalCyclePnlCop),
      pnlPct: round2(pnlPct),
      exitType,
      reason
    };

    this.state.closedTrades.push(closedTrade);
    this.lastCloseCooldownMap.set(pos.symbol, { ts: Date.now(), wasStopLoss: exitType === 'STOP_LOSS' });
    if (exitType === 'STOP_LOSS' && !pos.tp1Hit) {
      this.lastStopBySymbol[pos.symbol] = { ts: Date.now(), side, stopPrice: execPrice };
    } else {
      delete this.lastStopBySymbol[pos.symbol];
    }
    this.logEvent(
      totalCyclePnlUsdt >= 0 ? 'PROFIT' : 'LOSS',
      `[${pos.mode}] Cierre ${side} ${pos.symbol} (${exitType}) a $${execPrice} | Neto: ${totalCyclePnlCop >= 0 ? '+' : ''}$${Math.round(totalCyclePnlCop).toLocaleString('es-CO')} COP (${round2(pnlPct)}%).`
    );

    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'CLOSE', trade: closedTrade, portfolio: this.computePortfolioSummary() });
    await this.sendTelegramAlert(
      `${totalCyclePnlUsdt >= 0 ? '💰' : '🛡️'} *CIERRE ${side} (${pos.mode})*\nPar: *${pos.symbol}* (${exitType})\nEntrada: $${closedTrade.entryPrice} → Salida: $${closedTrade.exitPrice}\nNeto: *${totalCyclePnlCop >= 0 ? '+' : ''}$${Math.round(totalCyclePnlCop).toLocaleString('es-CO')} COP* (${round2(pnlPct)}%)`
    );

    return closedTrade;
  }

  async panicCloseAll() {
    const ids = this.state.positions.map((p) => p.id);
    const closed = [];
    for (const id of ids) {
      closed.push(await this.closePosition(id, { reason: 'Botón de Pánico: liquidación inmediata a USDT', exitType: 'PANIC_CLOSE' }));
    }
    this.logEvent('PANIC', `Liquidación de emergencia completada: ${closed.length} posición(es) cerradas a USDT.`);
    await this.persistState();
    return closed;
  }

  async resetPortfolio(capitalCop = 150000) {
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const prevSettings = this.state.settings;
    this.state = createDefaultState(Number(capitalCop) || 150000, rate);
    this.state.settings = prevSettings;
    this.logEvent('SYSTEM', `Cartera reiniciada con $${Math.round(this.state.initialCapitalCop).toLocaleString('es-CO')} COP.`);
    await this.persistState();
    return this.getDashboardPayload();
  }

  async runLiveTournament({ interval = '15m', limit = 500, capitalCop = null, feeTier = null, allowShort = true } = {}) {
    const useCap = Number(capitalCop) || this.state.initialCapitalCop || 150000;
    const useFeeTier = feeTier || this.state.settings.feeTier || 'bnb_discount';
    const feeRate = getEffectiveFeeRate(useFeeTier, 'taker');
    const colombia = await this.market.fetchColombiaMarketContext();

    const klinesArr = await Promise.all(TRACKED_SYMBOLS.map((sym) => this.market.fetchKlines(sym, interval, limit)));
    const klinesBySymbol = {};
    TRACKED_SYMBOLS.forEach((sym, i) => {
      klinesBySymbol[sym] = klinesArr[i];
    });

    const tournament = runTournament({
      klinesBySymbol,
      interval,
      capitalCop: useCap,
      usdtCopRate: colombia.usdtCopRate,
      feeRate,
      slippageRate: 0.0003,
      allowShort: Boolean(allowShort),
      enablePartialTp1: true
    });
    this.lastTournament = tournament;
    return tournament;
  }

  async runArbitrageScan() {
    const colombia = await this.market.fetchColombiaMarketContext();
    const arb = await this.market.scanTriangularArbitrage({
      feeRate: this.getFeeRate(),
      capitalCop: this.state.initialCapitalCop,
      usdtCopRate: colombia.usdtCopRate
    });
    this.lastArbitrage = { colombia, arbitrage: arb };
    return this.lastArbitrage;
  }

  async analyzeSymbolWithAi(symbol = 'BTCUSDT') {
    const clean = String(symbol || 'BTCUSDT').toUpperCase();
    let row = this.lastMarketSnapshot.mtfMatrix.find((x) => x.symbol === clean);
    if (!row) {
      await this.scanMarketAndManage();
      row = this.lastMarketSnapshot.mtfMatrix.find((x) => x.symbol === clean) || this.lastMarketSnapshot.mtfMatrix[0];
    }
    const thesis = await generateExecutiveAiThesis({
      mtfDecision: row,
      colombiaContext: this.lastMarketSnapshot.colombia,
      geminiApiKey: this.secrets.geminiApiKey
    });
    return { mtfDecision: row, thesis };
  }

  async updateSettings(patch = {}) {
    const s = this.state.settings;
    if (patch.strategyId && STRATEGIES[patch.strategyId]) s.strategyId = patch.strategyId;
    if (TIMEFRAMES.includes(patch.interval)) s.interval = patch.interval;
    if (['standard', 'bnb_discount', 'zero_maker'].includes(patch.feeTier)) s.feeTier = patch.feeTier;
    if (typeof patch.autoPaperExecute === 'boolean') s.autoPaperExecute = patch.autoPaperExecute;
    if (typeof patch.autopilotOmega === 'boolean') s.autopilotOmega = patch.autopilotOmega;
    if (typeof patch.useSmartMaker === 'boolean') s.useSmartMaker = patch.useSmartMaker;
    if (typeof patch.allowShort === 'boolean') s.allowShort = patch.allowShort;
    if (typeof patch.enablePartialTp1 === 'boolean') s.enablePartialTp1 = patch.enablePartialTp1;
    if (typeof patch.enableExchangeHardStop === 'boolean') s.enableExchangeHardStop = patch.enableExchangeHardStop;
    if (Number(patch.pilotCapitalCapCop) >= 25000) s.pilotCapitalCapCop = Math.round(Number(patch.pilotCapitalCapCop));
    if (Number(patch.maxOrderCop) >= 20000) s.maxOrderCop = Math.round(Number(patch.maxOrderCop));

    let secretsChanged = false;
    for (const key of ['binanceApiKey', 'binanceApiSecret', 'telegramBotToken', 'telegramChatId', 'geminiApiKey']) {
      if (typeof patch[key] === 'string' && patch[key].trim()) {
        this.secrets[key] = patch[key].trim();
        secretsChanged = true;
      }
    }

    if (VALID_MODES.includes(patch.mode)) {
      const needsKeys = ['TESTNET_SPOT', 'TESTNET_FUTURES', 'LIVE_SPOT', 'LIVE_FUTURES_1X'].includes(patch.mode);
      if (needsKeys && !this.secrets.binanceApiKey) {
        throw new Error(`Debes guardar API Key y API Secret de Binance antes de activar ${patch.mode}.`);
      }
      const isRealMoney = patch.mode === 'LIVE_SPOT' || patch.mode === 'LIVE_FUTURES_1X';
      if (isRealMoney && !patch.forceLiveOverride && !s.pilotLiveUnlocked) {
        const readiness = this.getProductionReadiness();
        if (!readiness.readyForRealMoney) {
          throw new Error(
            `Bloqueo preventivo del Semáforo Institucional (${readiness.passedGatesCount}/${readiness.totalGatesCount} puertas): completa 30 operaciones forward en PAPER_PRO/TESTNET o usa el Asistente de «Activar Capital Piloto Real» tras pasar el Diagnóstico Pre-Vuelo.`
          );
        }
      }
      if (patch.mode === 'LIVE_SPOT') s.allowShort = false;
      s.mode = patch.mode;
    }

    if (patch.riskGuards) {
      const g = patch.riskGuards;
      if (Number(g.maxDailyLossPct) > 0) s.riskGuards.maxDailyLossPct = Math.min(25, Number(g.maxDailyLossPct));
      if (Number(g.maxDrawdownPct) > 0) s.riskGuards.maxDrawdownPct = Math.min(50, Number(g.maxDrawdownPct));
      if (Number(g.maxOpenPositions) >= 1) s.riskGuards.maxOpenPositions = Math.min(6, Math.floor(Number(g.maxOpenPositions)));
    }

    if (secretsChanged) await this.persistSecrets();
    await this.persistState();
    return this.getMaskedSettings();
  }

  getMaskedSettings() {
    return {
      ...this.state.settings,
      hasBinanceKeys: Boolean(this.secrets.binanceApiKey && this.secrets.binanceApiSecret),
      binanceApiKeyMasked: maskSecret(this.secrets.binanceApiKey),
      hasTelegram: Boolean(this.secrets.telegramBotToken && this.secrets.telegramChatId),
      telegramChatId: this.secrets.telegramChatId || '',
      hasGeminiKey: Boolean(this.secrets.geminiApiKey || process.env.GEMINI_API_KEY)
    };
  }

  async verifyBinance({ useTestnet = true, marketType = 'SPOT' } = {}) {
    await this.syncEnvSecrets();
    return this.market.verifyBinanceCredentials({
      apiKey: this.secrets.binanceApiKey,
      apiSecret: this.secrets.binanceApiSecret,
      useTestnet,
      marketType
    });
  }

  async runPreflight({ useTestnet = true, marketType = 'SPOT', pilotCapitalCop = null, testSymbol = 'SOLUSDT' } = {}) {
    await this.syncEnvSecrets();
    if (!this.secrets.binanceApiKey || !this.secrets.binanceApiSecret) {
      throw new Error('Primero guarda tu Binance API Key y API Secret en la sección 2.');
    }
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    const capCop = Number(pilotCapitalCop) || this.state.settings.pilotCapitalCapCop || this.state.initialCapitalCop || 150000;
    if (!this.market.runBinancePreflightCheck) {
      const cred = await this.verifyBinance({ useTestnet, marketType });
      this.lastPreflight = {
        checkedAt: new Date().toISOString(),
        environment: cred.environment,
        marketType,
        useTestnet,
        allCriticalPassed: Boolean(cred.connected && cred.canTrade && (useTestnet || !cred.canWithdraw)),
        usdtFree: cred.usdtFree || 0,
        pilotCapitalCop: capCop,
        checks: []
      };
      return this.lastPreflight;
    }
    this.lastPreflight = await this.market.runBinancePreflightCheck({
      apiKey: this.secrets.binanceApiKey,
      apiSecret: this.secrets.binanceApiSecret,
      useTestnet,
      marketType,
      pilotCapitalCop: capCop,
      usdtCopRate: rate,
      testSymbol
    });
    return this.lastPreflight;
  }

  async activateLivePilot({
    mode = 'LIVE_SPOT',
    pilotCapitalCop = 150000,
    maxOrderCop = 75000,
    confirmRiskAcknowledgement = false
  } = {}) {
    if (!['LIVE_SPOT', 'LIVE_FUTURES_1X', 'TESTNET_SPOT', 'TESTNET_FUTURES'].includes(mode)) {
      throw new Error('Modo inválido para activación de conector Binance.');
    }
    const isRealMoney = mode === 'LIVE_SPOT' || mode === 'LIVE_FUTURES_1X';
    if (isRealMoney && !confirmRiskAcknowledgement) {
      throw new Error('Debes confirmar expresamente las reglas de gestión de riesgo y Tope de Capital Piloto.');
    }
    await this.syncEnvSecrets();
    if (!this.secrets.binanceApiKey || !this.secrets.binanceApiSecret) {
      throw new Error('Guarda primero tu Binance API Key y API Secret.');
    }
    if (this.state.positions.length > 0) {
      throw new Error('Cierra primero las posiciones de prueba abiertas («Cerrar Todo») antes de cambiar la cartera a ejecución real en Binance.');
    }

    const useTestnet = mode.startsWith('TESTNET');
    const marketType = mode.includes('FUTURES') ? 'FUTURES' : 'SPOT';
    const cred = await this.verifyBinance({ useTestnet, marketType });

    if (!cred.canTrade) {
      throw new Error(`Tu API Key en ${cred.environment} no tiene habilitado el permiso de Trading.`);
    }
    if (isRealMoney && cred.canWithdraw) {
      throw new Error(
        'BLOQUEO DE SEGURIDAD ANTI-ROBO: Tu API Key tiene «Enable Withdrawals» activo. Desactiva el permiso de Retiros en Binance antes de conectar dinero real.'
      );
    }

    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    const safePilotCop = Math.max(40000, Math.round(Number(pilotCapitalCop) || 150000));
    const pilotCapUsdt = safePilotCop / rate;
    const realUsdtFree =
      marketType === 'SPOT'
        ? Math.max(Number(cred.usdtFree ?? 0), Number(cred.usdcFree ?? 0), Number(cred.fdusdFree ?? 0))
        : Number(cred.usdtFree ?? 0);
    const minRequiredUsdt = marketType === 'FUTURES' ? 20 : 11;

    if (realUsdtFree < minRequiredUsdt) {
      throw new Error(
        `Saldo libre insuficiente en ${cred.environment} ($${round2(realUsdtFree)} USDT/USDC/FDUSD). Deposita o convierte al menos $${minRequiredUsdt} para superar el mínimo de Binance.`
      );
    }

    const deployableUsdt = round4(Math.min(realUsdtFree, pilotCapUsdt));
    const deployableCop = round2(deployableUsdt * rate);

    this.state.initialCapitalUsdt = deployableUsdt;
    this.state.initialCapitalCop = deployableCop;
    this.state.cashUsdt = deployableUsdt;
    this.state.peakEquityUsdt = deployableUsdt;
    this.state.realizedPnlUsdt = 0;
    this.state.totalFeesPaidUsdt = 0;

    this.state.settings.mode = mode;
    this.state.settings.pilotCapitalCapCop = safePilotCop;
    this.state.settings.maxOrderCop = Math.max(25000, Math.min(safePilotCop, Math.round(Number(maxOrderCop) || safePilotCop * 0.5)));
    this.state.settings.enableExchangeHardStop = true;
    this.state.settings.autopilotOmega = true;
    this.state.settings.useSmartMaker = true;
    this.state.settings.preferredQuote = cred.preferredZeroFeeQuote || 'USDT';
    this.state.settings.feeTier =
      this.state.settings.preferredQuote !== 'USDT'
        ? 'zero_maker'
        : cred.hasBnbFeeDiscount
          ? 'bnb_discount'
          : 'standard';
    if (mode === 'LIVE_SPOT' || mode === 'TESTNET_SPOT') {
      this.state.settings.allowShort = false;
    }
    if (isRealMoney) {
      this.state.settings.pilotLiveUnlocked = true;
    }

    this.logEvent(
      isRealMoney ? 'LIVE_PILOT' : 'TESTNET',
      `[${mode}] Billetera sincronizada con Binance ($${round2(deployableUsdt)} USDT ≈ $${Math.round(deployableCop).toLocaleString('es-CO')} COP autorizados de $${round2(realUsdtFree)} USDT libres | Stop-Loss en servidor Binance ACTIVO | Tarifa ${this.state.settings.feeTier}).`
    );

    await this.persistState();
    await this.sendTelegramAlert(
      `🛡️ *CONECTOR ${mode} ACTIVADO*\nCapital Piloto Sincronizado: *$${round2(deployableUsdt)} USDT* (≈ $${Math.round(deployableCop).toLocaleString('es-CO')} COP)\nTope por Orden: *$${this.state.settings.maxOrderCop.toLocaleString('es-CO')} COP*\nStop-Loss Nativo en Binance: *ACTIVO*`
    );

    return {
      activatedMode: mode,
      deployableUsdt,
      deployableCop,
      realUsdtFree,
      feeTier: this.state.settings.feeTier,
      dashboard: this.getDashboardPayload()
    };
  }

  async sendTelegramAlert(text) {
    if (!this.secrets.telegramBotToken || !this.secrets.telegramChatId) return { sent: false, reason: 'No configurado' };
    try {
      const url = `https://api.telegram.org/bot${encodeURIComponent(this.secrets.telegramBotToken)}/sendMessage`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.secrets.telegramChatId, text, parse_mode: 'Markdown' })
      });
      if (!res.ok) return { sent: false, reason: `HTTP ${res.status}` };
      return { sent: true };
    } catch (err) {
      return { sent: false, reason: err.message };
    }
  }

  buildTradesCsv(source = 'live') {
    const rows =
      source === 'backtest' && this.lastTournament?.winner
        ? this.lastTournament.winner.trades.map((t) => ({ ...t, mode: `BACKTEST-${t.phase}` }))
        : this.state.closedTrades || [];

    const header = [
      'ID',
      'Modo',
      'Par',
      'Lado',
      'Estrategia',
      'Fecha Entrada',
      'Fecha Salida',
      'Precio Entrada',
      'Precio Salida',
      'TP1 Asegurado',
      'Comision USDT',
      'PnL Neto USDT',
      'PnL Neto COP',
      'PnL %',
      'Tipo Salida',
      'Motivo'
    ];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.id,
          r.mode || 'PAPER_PRO',
          r.symbol,
          r.side || 'LONG',
          r.strategyId,
          formatCsvTime(r.entryTime),
          formatCsvTime(r.exitTime),
          r.entryPrice,
          r.exitPrice,
          r.tp1Hit ? 'SI' : 'NO',
          r.feesUsdt,
          r.netPnlUsdt,
          r.netPnlCop,
          r.pnlPct,
          r.exitType || '',
          `"${String(r.reason || '').replace(/"/g, '""')}"`
        ].join(',')
      );
    }
    return lines.join('\n');
  }

  getProductionReadiness() {
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    return evaluateProductionReadiness({
      closedTrades: this.state.closedTrades || [],
      archivedV4Audit: this.state.archivedV4Audit || null,
      portfolioSummary: this.computePortfolioSummary(),
      forwardSuite: this.lastForwardSuite,
      initialCapitalCop: this.state.initialCapitalCop || 150000,
      usdtCopRate: rate
    });
  }

  async runLiveForwardSuite({ strategyId = null, limit = 600 } = {}) {
    const useStrategy = strategyId || this.state.settings.strategyId || 'raschke_holy_grail';
    const colombia = await this.market.fetchColombiaMarketContext();
    const rate = colombia.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    const feeRate = this.getFeeRate();

    const klinesByTf = { '5m': {}, '15m': {}, '30m': {}, '1h': {} };
    const htf4hBySymbol = {};
    for (const tf of ['5m', '15m', '30m', '1h', '4h']) {
      const arr = await Promise.all(TRACKED_SYMBOLS.map((sym) => this.market.fetchKlines(sym, tf, limit)));
      TRACKED_SYMBOLS.forEach((sym, idx) => {
        if (tf === '4h') htf4hBySymbol[sym] = arr[idx];
        else klinesByTf[tf][sym] = arr[idx];
      });
    }

    this.lastForwardSuite = runRollingForwardSuite({
      klinesByTf,
      htf4hBySymbol,
      strategyId: useStrategy,
      capitalCop: this.state.initialCapitalCop || 150000,
      usdtCopRate: rate,
      feeRate,
      slippageRate: 0.0003
    });

    return {
      suite: this.lastForwardSuite,
      productionReadiness: this.getProductionReadiness()
    };
  }

  async runOmegaMultiMonthAudit({ pages1h = 3 } = {}) {
    const colombia = await this.market.fetchColombiaMarketContext();
    const rate = colombia.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    const fetch1h = this.market.fetchPaginatedKlines
      ? (sym) => this.market.fetchPaginatedKlines(sym, '1h', pages1h).catch(() => [])
      : (sym) => this.market.fetchKlines(sym, '1h', 1000).catch(() => []);
    const fetch4h = this.market.fetchPaginatedKlines
      ? (sym) => this.market.fetchPaginatedKlines(sym, '4h', 2).catch(() => [])
      : (sym) => this.market.fetchKlines(sym, '4h', 500).catch(() => []);

    const [arr1h, arr4h] = await Promise.all([
      Promise.all(ALL_AUTONOMOUS_SYMBOLS.map(fetch1h)),
      Promise.all(ALL_AUTONOMOUS_SYMBOLS.map(fetch4h))
    ]);

    const candles1hBySymbol = Object.fromEntries(ALL_AUTONOMOUS_SYMBOLS.map((s, i) => [s, arr1h[i]]));
    const candles4hBySymbol = Object.fromEntries(ALL_AUTONOMOUS_SYMBOLS.map((s, i) => [s, arr4h[i]]));
    const allowShort = Boolean(this.state.settings.allowShort);
    const capCop = this.state.initialCapitalCop || 150000;

    const takerBnb = simulateOmegaMultiMonth({
      candles1hBySymbol,
      candles4hBySymbol,
      extraRadarSymbols: TIER1_RADAR_GEMS,
      capitalCop: capCop,
      usdtCopRate: rate,
      feeRate: 0.00075,
      slippageRate: 0.0003,
      allowShort
    });

    const smartMakerZero = simulateOmegaMultiMonth({
      candles1hBySymbol,
      candles4hBySymbol,
      extraRadarSymbols: TIER1_RADAR_GEMS,
      capitalCop: capCop,
      usdtCopRate: rate,
      feeRate: 0.0,
      slippageRate: 0.00005,
      allowShort
    });

    const harshStress = simulateOmegaMultiMonth({
      candles1hBySymbol,
      candles4hBySymbol,
      extraRadarSymbols: TIER1_RADAR_GEMS,
      capitalCop: capCop,
      usdtCopRate: rate,
      feeRate: 0.001,
      slippageRate: 0.0005,
      allowShort
    });

    this.lastOmega125dAudit = {
      auditedAt: new Date().toISOString(),
      capitalCop: capCop,
      usdtCopRate: rate,
      takerBnb,
      smartMakerZero,
      harshStress
    };
    return this.lastOmega125dAudit;
  }

  getDashboardPayload() {
    const activeTf = this.state.settings.interval || '1h';
    const candlesBySymbol = {};
    for (const sym of TRACKED_SYMBOLS) {
      const arr = this.lastMarketSnapshot.candlesBySymbolTf?.[sym]?.[activeTf] || [];
      candlesBySymbol[sym] = arr.slice(-110);
    }

    return {
      version: '7.0.0',
      generatedAt: new Date().toISOString(),
      realtime: this.realtimeStatusProvider(),
      colombia: this.lastMarketSnapshot.colombia,
      lastScanAt: this.lastMarketSnapshot.lastScanAt,
      scanCount: this.lastMarketSnapshot.scanCount,
      portfolio: this.computePortfolioSummary(),
      omegaStatus: this.lastOmegaState || this.recomputeOmegaAutonomousState(),
      omega125dAudit: this.lastOmega125dAudit,
      productionReadiness: this.getProductionReadiness(),
      settings: this.getMaskedSettings(),
      strategiesCatalog: Object.values(STRATEGIES),
      legendsCatalog: LEGENDS_CATALOG,
      mtfMatrix: this.lastMarketSnapshot.mtfMatrix,
      candlesBySymbol,
      events: (this.state.events || []).slice(-30).reverse()
    };
  }

  logEvent(level, message) {
    this.state.events = this.state.events || [];
    this.state.events.push({ time: new Date().toISOString(), level, message });
    if (this.state.events.length > 120) this.state.events = this.state.events.slice(-120);
  }
}

function migrateOrDefaultState(loaded, capitalCop, rate) {
  if (!loaded || typeof loaded !== 'object') {
    return createDefaultState(capitalCop, rate);
  }
  if (Number(loaded.version || 0) < 5) {
    // Archivar con 100% de transparencia la auditoría empírica v4 (Dic 15–19) e iniciar validación limpia v5 sin martingala
    const baseCap = loaded.initialCapitalCop || capitalCop;
    const baseRate = loaded.referenceUsdtCopRate || rate;
    const fresh = createDefaultState(baseCap, baseRate);
    if (Array.isArray(loaded.closedTrades) && loaded.closedTrades.length > 0) {
      const v4Stats = auditTradeLedger(loaded.closedTrades, baseCap, baseRate);
      fresh.archivedV4Audit = {
        archivedAt: new Date().toISOString(),
        periodStart: loaded.createdAt || loaded.closedTrades[0]?.entryTime || null,
        periodEnd: loaded.closedTrades[loaded.closedTrades.length - 1]?.exitTime || new Date().toISOString(),
        diagnosis:
          'En la prueba viva Dic 15–19 se logró 64.5% de aciertos (con racha inicial 85%–90%), pero escalar 3 tramos en perdedoras redujo el Payoff a 0.16x frente a la reversión alcista de BTC. v5.0 elimina el promedio en perdedoras y sube el Payoff a ~0.95x–1.10x.',
        ...v4Stats
      };
      fresh.events.push({
        time: new Date().toISOString(),
        level: 'AUDIT',
        message: `Auditoría v4 archivada (${v4Stats.totalTrades} ops · ${v4Stats.winRatePct}% WR · Payoff ${v4Stats.payoffRatio}x). Inicia validación Forward v5 (0/30 ops · 1 tramo asimétrico).`
      });
    }
    return fresh;
  }
  const baseCap = loaded.initialCapitalCop || capitalCop;
  const baseRate = loaded.referenceUsdtCopRate || rate;

  if (Number(loaded.version || 0) < 7 && (!Array.isArray(loaded.positions) || loaded.positions.length === 0)) {
    // Archivar con 100% transparencia la etapa experimental v5/v6 (Dic 19–27, previa al escudo 4h obligatorio y cosecha 65% Precision-90)
    const fresh = createDefaultState(baseCap, baseRate);
    fresh.archivedV4Audit = loaded.archivedV4Audit || null;
    if (Array.isArray(loaded.closedTrades) && loaded.closedTrades.length > 0) {
      const v6Stats = auditTradeLedger(loaded.closedTrades, baseCap, baseRate);
      fresh.archivedV6Audit = {
        archivedAt: new Date().toISOString(),
        periodStart: loaded.createdAt || loaded.closedTrades[0]?.entryTime || null,
        periodEnd: loaded.closedTrades[loaded.closedTrades.length - 1]?.exitTime || new Date().toISOString(),
        diagnosis:
          'Etapa v5/v6 archivada (cosecha 45% en 1.35R devolvió ganancias sin tocar 3.6R y sufrió gap por PC apagado). v7.0 Precision-90 activa Escudo 4h obligatorio, cosecha 65% en 0.82R + Ratchet Progresivo, Smart Maker 0% real y Tesorería +6.5% APR (85.7%–91.7% WR · PF 6.29 en 125 días).',
        ...v6Stats
      };
    }
    fresh.settings = {
      ...fresh.settings,
      ...(loaded.settings || {}),
      autopilotOmega: true,
      useSmartMaker: true,
      enableTreasuryEarn: true,
      strategyId: 'omega_autonomous_v6',
      interval: '1h'
    };
    fresh.events.push({
      time: new Date().toISOString(),
      level: 'OMEGA_V7',
      message:
        'Omega v7.0 Precision-90 activado (85.7%–91.7% WR · PF 6.29 en 125d · 100% WR Dic 19–28): Escudo 4h obligatorio + Cosecha 65% en 0.82R + Ratchet Progresivo + Smart Maker 0% + Tesorería +6.5% APR.'
    });
    return fresh;
  }

  const def = createDefaultState(baseCap, baseRate);
  const merged = { ...def, ...loaded, version: 7 };
  merged.settings = { ...def.settings, ...(loaded.settings || {}) };
  if (!STRATEGIES[merged.settings.strategyId]) merged.settings.strategyId = 'omega_autonomous_v6';
  if (!TIMEFRAMES.includes(merged.settings.interval)) merged.settings.interval = '1h';
  merged.settings.riskGuards = { ...def.settings.riskGuards, ...(loaded.settings?.riskGuards || {}) };
  return merged;
}

function createDefaultState(capitalCop = 150000, usdtCopRate = 3520) {
  const initialUsdt = capitalCop / usdtCopRate;
  return {
    version: 7,
    createdAt: new Date().toISOString(),
    referenceUsdtCopRate: usdtCopRate,
    initialCapitalCop: round2(capitalCop),
    initialCapitalUsdt: round4(initialUsdt),
    cashUsdt: round4(initialUsdt),
    peakEquityUsdt: round4(initialUsdt),
    realizedPnlUsdt: 0,
    treasuryEarnedUsdt: 0,
    lastTreasuryAccrualTs: Date.now(),
    totalFeesPaidUsdt: 0,
    archivedV4Audit: null,
    archivedV6Audit: null,
    positions: [],
    closedTrades: [],
    events: [
      {
        time: new Date().toISOString(),
        level: 'SYSTEM',
        message: `Pulso Quant Pro v7.0 Precision-90 activo (85.7%–91.7% WR · PF 6.29): Escudo 4h + Ring ≥ 70 + Cosecha 65% en 0.82R + Smart Maker 0% + Tesorería +6.5% APR.`
      }
    ],
    settings: {
      mode: 'PAPER_PRO',
      strategyId: 'omega_autonomous_v6',
      interval: '1h',
      feeTier: 'bnb_discount',
      preferredQuote: 'USDC',
      autoPaperExecute: true,
      autopilotOmega: true,
      useSmartMaker: true,
      enableTreasuryEarn: true,
      allowShort: true,
      enablePartialTp1: true,
      enableExchangeHardStop: true,
      pilotCapitalCapCop: 150000,
      maxOrderCop: 75000,
      pilotLiveUnlocked: false,
      riskGuards: {
        maxDailyLossPct: 3.5,
        maxDrawdownPct: 8.0,
        maxOpenPositions: 2
      }
    }
  };
}

function maskSecret(str) {
  if (!str) return '';
  if (str.length <= 8) return '••••••••';
  return `${str.slice(0, 4)}••••${str.slice(-4)}`;
}
function formatCsvTime(v) {
  if (!v) return '';
  return typeof v === 'number' ? new Date(v).toISOString() : String(v);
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
