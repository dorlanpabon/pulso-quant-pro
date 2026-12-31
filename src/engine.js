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
import * as binance from './binance.js';
import { TRACKED_SYMBOLS, TIER1_RADAR_GEMS, ALL_AUTONOMOUS_SYMBOLS, TIMEFRAMES, newClientOrderId } from './binance.js';
import { STRATEGIES } from './strategies.js';
import { atr, computeIndicatorBundle } from './indicators.js';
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
import { TREND_STRATEGY_ID, TREND_SYMBOL } from './trend.js';
import { TrendTrader, createTrendState } from './trend-trader.js';
import { CANDLE_MS, REBOUND_STRATEGY_ID } from './rebound.js';
import { ReboundTrader, createReboundState } from './rebound-trader.js';
import { FLASH_CANDLE_MS, FLASH_PROFILE_IDS, FLASH_STRATEGY_ID, getFlashProfile } from './flash.js';
import { FlashTrader, createFlashState } from './flash-trader.js';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data');
const LOCAL_MODES = ['PAPER_PRO', 'COPILOT'];
const STRATEGY_ENGINES = [FLASH_STRATEGY_ID, REBOUND_STRATEGY_ID, TREND_STRATEGY_ID, 'omega'];
const FUTURES_TAKER_FEE = 0.0005;
const CASH_TOLERANCE_USDT = 0.01; // redondeos entre la cartera y el saldo de Binance
const EXIT_RETRY_MS = 30_000;
const MIN_ORDER_CAP_COP = 35_000; // unos $8 a $9: con menos no se puede abrir una posición con stop

const isSpotExchange = (mode) => mode === 'TESTNET_SPOT' || mode === 'LIVE_SPOT';
const isExchangeMode = (mode) => isSpotExchange(mode) || mode === 'TESTNET_FUTURES' || mode === 'LIVE_FUTURES_1X';
const isRealMoney = (mode) => String(mode).startsWith('LIVE');
/** La simulación, Testnet y el dinero real llevan cuentas aparte. */
const ledgerOf = (mode) => (isRealMoney(mode) ? 'LIVE' : String(mode).startsWith('TESTNET') ? 'TESTNET' : 'PAPER');
/** Lo que entra a la caja al cerrar `quantity`, antes de comisión. En corto, el margen más lo que bajó el precio. */
const grossExitUsdt = (pos, quantity, price) => quantity * (pos.side === 'SHORT' ? 2 * pos.avgEntryPrice - price : price);

const isPastStop = (pos, price) => Boolean(pos.stopLoss && price) && (pos.side === 'SHORT' ? price >= pos.stopLoss : price <= pos.stopLoss);
const exchangeOf = (mode) => ({ useTestnet: mode.startsWith('TESTNET'), marketType: mode.includes('FUTURES') ? 'FUTURES' : 'SPOT' });

function assertSafeKey(cred, mode) {
  if (!cred.canTrade) {
    throw new Error(`Tu API Key en ${cred.environment} no tiene habilitado el permiso de Trading.`);
  }
  if (!isRealMoney(mode)) return;
  if (cred.withdrawCheckOk === false) {
    throw new Error('No se pudo comprobar si tu API Key tiene permiso de retiros. Inténtalo de nuevo en unos minutos.');
  }
  if (cred.canWithdraw) {
    throw new Error(
      'BLOQUEO DE SEGURIDAD ANTI-ROBO: Tu API Key tiene «Enable Withdrawals» activo. Desactiva el permiso de Retiros en Binance antes de conectar dinero real.'
    );
  }
}

/** En Windows un antivirus o una copia de seguridad puede retener el archivo un instante. */
async function retryIfBusy(task) {
  for (const delay of [50, 250, 1000, 3000]) {
    try {
      return await task();
    } catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return task();
}

export class PulsoQuantEngine {
  constructor({ dataDir = DEFAULT_DATA_DIR, marketClient = null } = {}) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.secretsPath = path.join(dataDir, 'secrets.json');
    this.market = marketClient || binance;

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
    this.exitRetryAt = new Map();
    this.reportedProblems = new Map();
    this.orderQueue = Promise.resolve();
    this.saveQueue = Promise.resolve();
    this.trend = new TrendTrader(this);
    this.rebound = new ReboundTrader(this);
    this.flash = new FlashTrader(this);
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const loaded = await this.loadJson(this.statePath, 'la copia del guardado anterior es state.json.bak');
    this.state = migrateOrDefaultState(loaded, 150000, 3520);
    this.lastMarketSnapshot.colombia.usdtCopRate = this.state.referenceUsdtCopRate;
    const savedSecrets = await this.loadJson(this.secretsPath, 'bórralo y vuelve a escribir tus llaves en Ajustes');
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

  /** Contenido guardado, o null si todavía no existe. Si no se puede leer se detiene: empezar de cero perdería la cartera. */
  async loadJson(filePath, repairHint) {
    try {
      return JSON.parse(await retryIfBusy(() => fs.readFile(filePath, 'utf8')));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw new Error(`No se pudo leer ${filePath} (${err.message}). El servidor no arranca para no perder tus datos. Si el archivo está dañado, ${repairHint}.`);
    }
  }

  /** Llega completo al disco antes de reemplazar al anterior: un corte de luz no deja el archivo a medias. */
  async writeJson(filePath, data) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', flush: true });
    await retryIfBusy(() => fs.rename(tmp, filePath));
  }

  /** Guarda de a una: dos escrituras a la vez pisarían el mismo archivo temporal. */
  persistState() {
    this.saveQueue = this.saveQueue
      .catch(() => {})
      .then(async () => {
        await fs.copyFile(this.statePath, `${this.statePath}.bak`).catch(() => {}); // sin copia también se guarda
        await this.writeJson(this.statePath, this.state);
      });
    return this.saveQueue;
  }

  /** Las órdenes van de a una: dos ventas a la vez venderían dos veces el mismo saldo. */
  withOrderLock(task) {
    const run = this.orderQueue.then(task);
    this.orderQueue = run.catch(() => {});
    return run;
  }

  /** Registra y avisa de un problema una sola vez mientras siga siendo el mismo. */
  async reportProblem(key, message) {
    if (this.reportedProblems.get(key) === message) return;
    this.reportedProblems.set(key, message);
    this.logEvent('ERROR', message);
    this.sendTelegramAlert(`⚠️ ${message}`);
  }

  persistSecrets() {
    return this.writeJson(this.secretsPath, this.secrets);
  }

  /** Comisión real de una orden a mercado. */
  getFeeRate() {
    if (String(this.state.settings.mode).includes('FUTURES')) return FUTURES_TAKER_FEE;
    return getEffectiveFeeRate(this.state.settings.feeTier, 'taker');
  }

  exchangeAuth(mode) {
    return { apiKey: this.secrets.binanceApiKey, apiSecret: this.secrets.binanceApiSecret, useTestnet: mode.startsWith('TESTNET') };
  }

  /** Tope por compra, solo con dinero real. Las ventas nunca se limitan. */
  maxOrderUsdt() {
    const { mode, maxOrderCop } = this.state.settings;
    if (!isRealMoney(mode) || !maxOrderCop) return Infinity;
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    return Math.max(BINANCE_MIN_NOTIONAL_USDT * 1.15, Number(maxOrderCop) / rate);
  }

  // ==========================================================================
  // SINCRONIZACIÓN CON BINANCE (stops nativos, cortes de red o de luz)
  // ==========================================================================

  /** Cartera al día con Binance y tendencia BTC. Va aparte del resto del escaneo: no depende de los demás datos del mercado. */
  runTrendCycle() {
    return this.withOrderLock(async () => {
      await this.syncPositions();
      try {
        await this.settlePendingBuy();
        await this.trend.run();
        this.reportedProblems.delete('trend');
      } catch (err) {
        await this.reportProblem('trend', `Tendencia BTC: ${err.message}`);
      }
    });
  }

  /** Rebote de pánico: se llama con cada cierre de vela de 5 minutos. Devuelve false si hay que repetirlo enseguida. */
  async runReboundCycle() {
    if (!this.rebound.isEnabled()) return true;
    let done = false;
    try {
      done = await this.rebound.run();
      this.reportedProblems.delete('rebound');
    } catch (err) {
      await this.reportProblem('rebound', `Rebote de pánico: ${err.message}`);
    }
    this.broadcastStreamEvent('rebound', this.rebound.status());
    return done;
  }

  /** Atiende cada cierre de vela de 5 minutos. Si Binance todavía no la publicó o algo falló, repite a los 15 segundos. */
  async startReboundClock() {
    const done = await this.runReboundCycle().catch(() => false);
    const untilClose = CANDLE_MS - (Date.now() % CANDLE_MS) + 1000;
    setTimeout(() => this.startReboundClock(), done ? untilClose : Math.min(untilClose, 15_000)).unref();
  }

  /** Turbo Flash Bidireccional: evalúa Gear 1 (5m), Gear 2 (15m + 4h) y Gear 3 (Arbitraje Triangular). */
  async runFlashCycle() {
    if (!this.flash.isEnabled()) return true;
    let done = false;
    try {
      done = await this.flash.run();
      this.reportedProblems.delete('flash');
    } catch (err) {
      await this.reportProblem('flash', `Turbo Flash: ${err.message}`);
    }
    this.broadcastStreamEvent('flash', this.flash.status());
    return done;
  }

  async startFlashClock() {
    const done = await this.runFlashCycle().catch(() => false);
    const untilClose = FLASH_CANDLE_MS - (Date.now() % FLASH_CANDLE_MS) + 1000;
    setTimeout(() => this.startFlashClock(), done ? untilClose : Math.min(untilClose, 15_000)).unref();
  }

  /** La estrategia automática elegida; Omega no tiene pausa propia. */
  get activeTrader() {
    return [this.flash, this.trend, this.rebound].find((trader) => trader.isEnabled());
  }

  resumeStrategy() {
    return this.withOrderLock(() => this.activeTrader?.resume());
  }

  async syncPositions() {
    for (const pos of this.state.positions.filter((p) => isExchangeMode(p.mode))) {
      await this.syncWithExchange(pos).catch((err) => this.reportProblem(`sync-${pos.id}`, `${pos.symbol}: no se pudo poner al día con Binance (${err.message}). Se reintenta en cada escaneo.`));
    }
  }

  /** Registra lo que pasó sin que el bot lo viera: ventas sin confirmar, stops ejecutados o stops que faltan. */
  async syncWithExchange(pos) {
    if (await this.settlePendingSell(pos)) return;
    if (await this.settleExchangeStop(pos)) return;
    if (pos.stopPending || !pos.exchangeStopOrderId) {
      const book = (await this.market.fetchBookTickers([pos.symbol]).catch(() => ({})))[pos.symbol]; // sin precio, al menos deja el stop
      if (book) this.lastMarketSnapshot.bookTickers[pos.symbol] = book;
      if (isPastStop(pos, pos.side === 'SHORT' ? book?.askPrice : book?.bidPrice)) {
        await this.executeClose(pos.id, {
          exitType: pos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS',
          reason: 'El precio ya había pasado el stop y no había uno activo en Binance.',
          bookTickersOverride: { [pos.symbol]: book }
        });
        return;
      }
      await this.protectPosition(pos);
    }
    this.reportedProblems.delete(`sync-${pos.id}`);
  }

  /** Registra una compra que quedó sin confirmar. Mientras no se sepa qué pasó con ella, el bot no compra nada más. */
  async settlePendingBuy() {
    const pending = this.state.pendingBuy;
    if (!pending) return;
    let fill;
    try {
      fill = await this.market.fetchSpotOrder({ ...this.exchangeAuth(pending.mode), symbol: pending.symbol, orderId: pending.orderId });
    } catch (err) {
      throw new Error(`compra de ${pending.symbol} sin confirmar en Binance (${err.message})`);
    }
    if (fill?.executedQty > 0) await this.bookBuy(fill, pending);
    else this.state.pendingBuy = null;
  }

  bookBuy(fill, order) {
    const trader = [this.trend, this.rebound].find((t) => t.config.strategyId === order.strategyId);
    return trader ? trader.bookBuy(fill, order) : this.bookOpen(fill, order);
  }

  /** Compra en Spot. El id queda en disco antes de enviar: tras un corte se consulta esa misma orden en vez de comprar otra vez. */
  async buyOnSpot(order, { quantity, price, stopPrice }) {
    const pending = { ...order, orderId: newClientOrderId() };
    this.state.pendingBuy = pending;
    await this.persistState();
    let fill;
    try {
      fill = await this.market.submitSpotOrder({
        ...this.exchangeAuth(order.mode),
        symbol: order.symbol,
        side: 'BUY',
        rawQty: quantity,
        referencePrice: price,
        stopPrice,
        clientOrderId: pending.orderId
      });
    } catch (err) {
      if (!err.unknownStatus) this.state.pendingBuy = null;
      throw err;
    }
    return this.bookBuy(fill, pending);
  }

  /** USDT que hay en Binance y cuántos faltan de los anotados en la cartera. */
  async readSpotCash() {
    const { settings, cashUsdt } = this.state;
    if (!isSpotExchange(settings.mode)) return { free: cashUsdt, total: cashUsdt, missing: 0 };
    const { free, total } = await this.market.fetchSpotBalance({
      ...this.exchangeAuth(settings.mode),
      asset: 'USDT',
      isEnough: (balance) => balance.free >= cashUsdt - CASH_TOLERANCE_USDT
    });
    return { free, total, missing: cashUsdt - total };
  }

  /**
   * USDT libre para comprar. Si en Binance hay menos de lo anotado, la persona lo usó por su cuenta: la cartera sigue
   * con lo que queda y no lo cuenta como pérdida.
   */
  async syncCash() {
    const { state } = this;
    const { free, total, missing } = await this.readSpotCash();
    if (missing > CASH_TOLERANCE_USDT) {
      const equity = this.computePortfolioSummary().totalEquityUsdt;
      const kept = (equity - missing) / equity;
      state.cashUsdt = total;
      state.peakEquityUsdt *= kept;
      state.initialCapitalUsdt *= kept;
      state.initialCapitalCop *= kept;
      state.dayStart.equityUsdt *= kept;
      this.logEvent('SYSTEM', `En Binance hay $${round2(missing)} USDT menos que en la cartera del bot: sigue con lo que queda. Si los devuelves, no los usará hasta que cierres todo y actives de nuevo el Capital Piloto.`);
    }
    return free;
  }

  async settlePendingSell(pos) {
    if (!pos.pendingSell) return null;
    const { orderId, ...meta } = pos.pendingSell;
    const fill = await this.market.fetchSpotOrder({ ...this.exchangeAuth(pos.mode), symbol: pos.symbol, orderId });
    pos.pendingSell = null;
    return fill?.executedQty > 0 ? this.bookSpotSale(pos, fill, meta) : null;
  }

  async settleExchangeStop(pos) {
    if (!isSpotExchange(pos.mode) || !pos.exchangeStopOrderId || !this.market.fetchSpotOrder) return null;
    const stop = await this.market.fetchSpotOrder({ ...this.exchangeAuth(pos.mode), symbol: pos.symbol, orderId: pos.exchangeStopOrderId });
    if (['NEW', 'PENDING_NEW', 'PARTIALLY_FILLED'].includes(stop?.status)) return null;
    pos.exchangeStopOrderId = null;
    pos.stopPending = true;
    if (!(stop?.executedQty > 0)) return null;
    return this.bookSpotSale(pos, stop, { exitType: 'STOP_LOSS', reason: 'Stop de protección ejecutado en Binance.' });
  }

  /** Deja en Binance el stop de la posición, en lugar del anterior. Si falla, avisa y se reintenta en el próximo escaneo. */
  async protectPosition(pos) {
    if (!isExchangeMode(pos.mode) || this.state.settings.enableExchangeHardStop === false || !this.market.placeExchangeProtectiveStop) return;
    const auth = { ...this.exchangeAuth(pos.mode), symbol: pos.symbol };
    const stop = {
      ...auth,
      marketType: pos.mode.includes('FUTURES') ? 'FUTURES' : 'SPOT',
      positionSide: pos.side || 'LONG',
      quantity: pos.quantity,
      stopPrice: pos.stopLoss
    };
    pos.stopPending = true;
    try {
      if (isSpotExchange(pos.mode) && pos.exchangeStopOrderId) {
        // El anterior solo se quita si Binance aceptaría el nuevo
        const { reason } = await this.market.placeExchangeProtectiveStop({ ...stop, testOnly: true });
        if (reason) throw new Error(reason);
        const previous = await this.market.cancelSpotOrder({ ...auth, orderId: pos.exchangeStopOrderId });
        if (previous.executedQty > 0) {
          await this.settleExchangeStop(pos);
          return;
        }
      }
      // El id queda en disco antes de enviar: tras un corte de luz no queda un stop desconocido bloqueando el saldo
      const clientOrderId = newClientOrderId();
      pos.exchangeStopOrderId = clientOrderId;
      await this.persistState();
      const res = await this.market.placeExchangeProtectiveStop({ ...stop, clientOrderId });
      if (!res.placed) throw new Error(res.reason);
      pos.exchangeStopOrderId = res.stopOrderId;
      pos.stopPending = false;
      this.reportedProblems.delete(`stop-${pos.id}`);
    } catch (err) {
      if (err.nothingToSell) {
        await this.closeSoldOutside(pos, this.lastMarketSnapshot.bookTickers[pos.symbol]?.bidPrice || pos.lastPrice, err.message);
        return;
      }
      await this.reportProblem(
        `stop-${pos.id}`,
        `${pos.symbol}: no se pudo dejar el stop en Binance (${err.message}). El bot vigila el precio y lo reintenta en cada escaneo.`
      );
    }
  }

  /**
   * Vende en Spot y registra lo que de verdad entró. El id queda en disco antes de enviar: tras un corte se consulta esa
   * misma orden en vez de vender otra vez. Devuelve la operación si la posición quedó cerrada.
   */
  async sellOnSpot(pos, { quantity, price, exitType, reason }) {
    const orderId = newClientOrderId();
    pos.pendingSell = { orderId, exitType, reason };
    await this.persistState();
    let fill;
    try {
      fill = await this.market.submitSpotOrder({
        ...this.exchangeAuth(pos.mode),
        symbol: pos.symbol,
        side: 'SELL',
        rawQty: quantity,
        referencePrice: price,
        cancelOrderId: pos.exchangeStopOrderId,
        clientOrderId: orderId
      });
    } catch (err) {
      if (!err.unknownStatus) pos.pendingSell = null;
      if (pos.exchangeStopOrderId) pos.stopPending = true;
      if (err.stopExecuted) {
        const trade = await this.settleExchangeStop(pos);
        if (trade) return trade;
      }
      if (err.nothingToSell) return this.closeSoldOutside(pos, price, err.message);
      throw err;
    }
    pos.pendingSell = null;
    pos.exchangeStopOrderId = null;
    pos.stopPending = true;
    return this.bookSpotSale(pos, fill, { exitType, reason });
  }

  /** La persona vendió o movió la moneda por su cuenta: se registra como una venta al precio actual. */
  closeSoldOutside(pos, price, reason) {
    this.applySale(pos, { quantity: pos.quantity, price, fee: 0, isFinal: true });
    return this.finishClose(pos, { price, exitType: 'EXTERNAL', reason });
  }

  /** Registra una salida total o parcial en la caja, la ganancia y las comisiones. */
  applySale(pos, { quantity, price, fee, isFinal = false }) {
    const costUsdt = pos.costBasisUsdt * (isFinal ? 1 : quantity / pos.quantity);
    const returnedUsdt = Math.max(0, grossExitUsdt(pos, quantity, price) - fee);
    this.state.cashUsdt += returnedUsdt;
    this.state.realizedPnlUsdt += returnedUsdt - costUsdt;
    this.state.totalFeesPaidUsdt += fee;
    pos.partialRealizedUsdt += returnedUsdt - costUsdt;
    pos.feesUsdt += fee;
    pos.costBasisUsdt -= costUsdt;
    pos.soldQty = round8((pos.soldQty || 0) + quantity);
    pos.quantity = round8(pos.quantity - quantity);
  }

  async finishClose(pos, { price, exitType, reason }) {
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const side = pos.side || 'LONG';
    const netPnlUsdt = pos.partialRealizedUsdt;
    const netPnlCop = netPnlUsdt * rate;
    const pnlPct = pos.initialCostBasisUsdt > 0 ? (netPnlUsdt / pos.initialCostBasisUsdt) * 100 : 0;
    const closedTrade = {
      id: `TRD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      mode: pos.mode,
      symbol: pos.symbol,
      side,
      strategyId: pos.strategyId,
      entryTime: pos.entryTime,
      exitTime: new Date().toISOString(),
      entryPrice: roundPrice(pos.avgEntryPrice),
      exitPrice: roundPrice(price),
      quantity: pos.soldQty,
      tp1Hit: Boolean(pos.tp1Hit),
      feesUsdt: round4(pos.feesUsdt),
      netPnlUsdt: round4(netPnlUsdt),
      netPnlCop: round2(netPnlCop),
      pnlPct: round2(pnlPct),
      exitType,
      reason
    };

    this.state.positions = this.state.positions.filter((p) => p !== pos);
    this.state.closedTrades.push(closedTrade);
    this.lastCloseCooldownMap.set(pos.symbol, { ts: Date.now(), wasStopLoss: exitType === 'STOP_LOSS' });
    if (exitType === 'STOP_LOSS' && !pos.tp1Hit) {
      this.lastStopBySymbol[pos.symbol] = { ts: Date.now(), side, stopPrice: price };
    } else {
      delete this.lastStopBySymbol[pos.symbol];
    }
    const result = `${netPnlCop >= 0 ? '+' : ''}$${Math.round(netPnlCop).toLocaleString('es-CO')} COP`;
    this.logEvent(netPnlUsdt >= 0 ? 'PROFIT' : 'LOSS', `[${pos.mode}] Cierre ${side} ${pos.symbol} (${exitType}) a $${roundPrice(price)} | Neto: ${result} (${round2(pnlPct)}%).`);

    if (pos.strategyId === TREND_STRATEGY_ID) {
      this.state.trend.dustQty = pos.quantity;
      if (exitType === 'MANUAL') await this.trend.pause('cerraste la posición a mano');
      if (exitType === 'EXTERNAL') await this.trend.pause('el BTC se vendió fuera del bot');
    }
    if (pos.strategyId === REBOUND_STRATEGY_ID) this.rebound.onClose(pos, exitType);
    if (pos.strategyId === FLASH_STRATEGY_ID) this.flash.onClose(pos, exitType);
    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'CLOSE', trade: closedTrade, portfolio: this.computePortfolioSummary() });
    this.sendTelegramAlert(
      `${netPnlUsdt >= 0 ? '💰' : '🛡️'} *CIERRE ${side} (${pos.mode})*\nPar: *${pos.symbol}* (${exitType})\nEntrada: $${closedTrade.entryPrice} → Salida: $${closedTrade.exitPrice}\nNeto: *${result}* (${round2(pnlPct)}%)`
    );
    return closedTrade;
  }

  /** Registra una venta ya ejecutada en Binance. Devuelve la operación si con ella se cerró la posición. */
  async bookSpotSale(pos, fill, { exitType, reason }) {
    const { avgFillPrice: price, commissionUsdt: fee } = fill;
    if (exitType === 'TAKE_PROFIT_1') pos.tp1Hit = true;
    const isRestUnsellable = (pos.quantity - fill.executedQty) * price < BINANCE_MIN_NOTIONAL_USDT;
    if (!isRestUnsellable && !fill.balanceExhausted) {
      this.applySale(pos, { quantity: fill.executedQty, price, fee });
      await this.persistState();
      return null;
    }
    // Si falta más que un resto, la persona vendió la diferencia por su cuenta
    const soldOutside = !isRestUnsellable;
    this.applySale(pos, { quantity: fill.balanceExhausted ? pos.quantity : fill.executedQty, price, fee, isFinal: true });
    return this.finishClose(pos, { price, exitType: soldOutside ? 'EXTERNAL' : exitType, reason });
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

    for (const pos of this.state.positions.filter((p) => p.symbol === symbol)) await this.managePositionOnTick(pos, tick);
    if (this.flash.isEnabled()) this.flash.onRealtimeBookTick().catch(() => {});
  }

  async managePositionOnTick(openPos, tick) {
    if (this.processingPositions.has(openPos.id)) return;
    const { symbol } = openPos;
    const side = openPos.side || 'LONG';
    const currentExitPrice = side === 'LONG' ? tick.bidPrice : tick.askPrice;
    openPos.lastPrice = currentExitPrice;

    if (side === 'LONG' && currentExitPrice > (openPos.highestPrice || 0)) openPos.highestPrice = currentExitPrice;
    if (side === 'SHORT' && currentExitPrice < (openPos.lowestPrice || Infinity)) openPos.lowestPrice = currentExitPrice;

    // Actualizar Ratchet Profit-Lock Progresivo tick-a-tick cuando TP1 ya fue asegurado
    if (openPos.tp1Hit) {
      const candles1h = this.lastMarketSnapshot.candlesBySymbolTf?.[symbol]?.['1h'];
      const liveAtr = candles1h?.length >= 20 ? atr(candles1h.slice(0, -1)).at(-1) : openPos.avgEntryPrice * 0.008;
      openPos.stopLoss = computeProgressiveRatchetStop({
        side,
        entryPrice: openPos.avgEntryPrice,
        currentStopLoss: openPos.stopLoss,
        initialRiskDist: openPos.initialRiskDist || Math.abs(openPos.avgEntryPrice - (openPos.tp1 || openPos.avgEntryPrice)) / 0.82,
        extremePrice: side === 'LONG' ? openPos.highestPrice : openPos.lowestPrice,
        atr: liveAtr,
        feeRate: this.getFeeRate(),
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
      if (hitTp1) return this.autoExit(openPos, () => this.withOrderLock(() => this.harvestPartialTp1(openPos, currentExitPrice)));
    }

    // 2. Cierre TP2 o Stop-Loss / Break-Even Stop en tiempo real
    const hitTp2 =
      openPos.tp2 &&
      ((side === 'LONG' && currentExitPrice >= openPos.tp2) || (side === 'SHORT' && currentExitPrice <= openPos.tp2));
    const hitSl = isPastStop(openPos, currentExitPrice);
    const hitFlashTime = openPos.strategyId === FLASH_STRATEGY_ID && openPos.exitAt && Date.now() >= openPos.exitAt;

    if (hitTp2 || hitSl || hitFlashTime) {
      const exitType = hitTp2
        ? 'TAKE_PROFIT_2'
        : hitSl
          ? openPos.tp1Hit
            ? 'TRAILING_BE_PROFIT'
            : 'STOP_LOSS'
          : 'FLASH_TIME';
      const reason = hitTp2
        ? `TP2 alcanzado en tiempo real ($${currentExitPrice}).`
        : hitSl
          ? openPos.tp1Hit
            ? `Stop Break-Even ejecutado en tiempo real asegurando ganancia neta ($${currentExitPrice}).`
            : `Stop-Loss ejecutado en tiempo real ($${currentExitPrice}).`
          : `Rotación rápida Turbo Flash completada por tiempo ($${currentExitPrice}).`;
      await this.autoExit(openPos, () =>
        this.closePosition(openPos.id, { reason, exitType, bookTickersOverride: this.lastMarketSnapshot.bookTickers })
      );
    }
  }

  /** Salida automática: si Binance la rechaza avisa y espera, en vez de insistir con cada tick. */
  async autoExit(pos, exit) {
    if ((this.exitRetryAt.get(pos.id) || 0) > Date.now()) return;
    this.processingPositions.add(pos.id);
    try {
      await exit();
    } catch (err) {
      if (!this.state.positions.includes(pos)) return; // se cerró por otra vía mientras esperaba su turno
      this.exitRetryAt.set(pos.id, Date.now() + EXIT_RETRY_MS);
      await this.reportProblem(`exit-${pos.id}`, `${pos.symbol}: no se pudo vender (${err.message}). Se reintenta cada 30 segundos.`);
    } finally {
      this.processingPositions.delete(pos.id);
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
    if (isClosed && (interval === '5m' || interval === '15m') && symbol === 'BTCUSDT' && this.flash.isEnabled()) {
      this.runFlashCycle().catch(() => {});
    }
    this.broadcastStreamEvent('matrix', {
      ts: new Date().toISOString(),
      symbol,
      mtfMatrix: this.lastMarketSnapshot.mtfMatrix,
      omegaStatus: this.lastOmegaState
    });

    if (isClosed || now - this.lastAutoAllocAt >= 15000) {
      this.lastAutoAllocAt = now;
      await this.autoAllocateBestSignals();
    }
  }

  async harvestPartialTp1(pos, execPrice) {
    if (!this.state.positions.includes(pos) || pos.pendingSell) return;
    const feeRate = this.getFeeRate();
    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    const roundTripCost = 2 * feeRate + 0.0006;
    const partialFrac = pos.tp1Fraction || STRATEGIES[pos.strategyId]?.tp1Fraction || 0.65;
    let partialQty = pos.quantity * partialFrac;
    const partialCollateral = pos.costBasisUsdt * partialFrac;

    // Si alguna de las dos partes queda bajo el mínimo de Binance no se divide la orden,
    // pero SÍ se mueve de inmediato el Stop-Loss a Break-Even aquí y en Binance
    const remainingCol = pos.costBasisUsdt - partialCollateral;
    // En modos de cosecha total al 100% (p. ej. Full 100% Sin Miedo, tp1Fraction >= 0.99), vender el 100% de inmediato en TP1
    if (partialFrac >= 0.99) {
      await this.executeClose(pos.id, {
        exitType: 'TAKE_PROFIT_1_FULL',
        reason: `Objetivo rápido TP1 cobrado al 100% en tiempo real ($${execPrice}).`,
        bookTickersOverride: { [pos.symbol]: { bidPrice: execPrice, askPrice: execPrice } }
      });
      return;
    }
    if (partialCollateral < BINANCE_MIN_NOTIONAL_USDT * 1.05 || remainingCol < BINANCE_MIN_NOTIONAL_USDT * 1.05) {
      pos.tp1Hit = true;
      // En lotes compactos de Turbo Flash asegura el 70% del avance hacia TP1 (en vez de volver casi a cero en Break-Even)
      const lockFrac = pos.strategyId === FLASH_STRATEGY_ID ? 0.7 : 0;
      if ((pos.side || 'LONG') === 'LONG') {
        const minBe = pos.avgEntryPrice * (1 + roundTripCost + 0.0006);
        const profitLock = pos.avgEntryPrice + Math.max(0, execPrice - pos.avgEntryPrice) * lockFrac;
        pos.stopLoss = roundPrice(Math.max(pos.stopLoss, minBe, profitLock));
      } else {
        const minBe = pos.avgEntryPrice * (1 - roundTripCost - 0.0006);
        const profitLock = pos.avgEntryPrice - Math.max(0, pos.avgEntryPrice - execPrice) * lockFrac;
        pos.stopLoss = roundPrice(Math.min(pos.stopLoss, minBe, profitLock));
      }
      await this.protectPosition(pos);
      this.logEvent(
        'TP1_LOCK',
        `[${pos.mode}] TP1 alcanzado en ${pos.symbol}: lote compacto mantenido al 100% para cumplir mínimo Binance ($5 USDT) con ganancia asegurada en Stop ($${pos.stopLoss}).`
      );
      await this.persistState();
      this.broadcastStreamEvent('trade', { type: 'TP1_LOCK', symbol: pos.symbol, position: pos, portfolio: this.computePortfolioSummary() });
      return;
    }

    let actualExecPrice = execPrice;
    const realizedBefore = pos.partialRealizedUsdt;
    if (isSpotExchange(pos.mode)) {
      if (await this.sellOnSpot(pos, { quantity: partialQty, price: execPrice, exitType: 'TAKE_PROFIT_1', reason: 'TP1 parcial.' })) return;
    } else {
      if (isExchangeMode(pos.mode)) {
        const res = await this.market.submitFuturesOrder({
          ...this.exchangeAuth(pos.mode),
          symbol: pos.symbol,
          side: (pos.side || 'LONG') === 'LONG' ? 'SELL' : 'BUY',
          rawQty: partialQty,
          referencePrice: execPrice,
          leverage: 1,
          reduceOnly: true
        });
        partialQty = res.executedQty || partialQty;
        actualExecPrice = res.avgFillPrice || execPrice;
      }
      this.applySale(pos, { quantity: partialQty, price: actualExecPrice, fee: partialQty * actualExecPrice * feeRate });
    }
    const partialNetPnlUsdt = pos.partialRealizedUsdt - realizedBefore;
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
    await this.protectPosition(pos);

    const pctClosed = Math.round(partialFrac * 100);
    this.logEvent(
      'TP1_LOCK',
      `[${pos.mode}] TP1 en ${pos.symbol} (${pos.side}): ${pctClosed}% cerrado (${partialNetPnlUsdt >= 0 ? '+' : ''}$${Math.round(partialNetPnlUsdt * rate).toLocaleString('es-CO')} COP). Stop en Break-Even ($${pos.stopLoss}) + Runner ${100 - pctClosed}% activo.`
    );
    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'TP1_LOCK', symbol: pos.symbol, position: pos, portfolio: this.computePortfolioSummary() });
    this.sendTelegramAlert(
      `🔒 *TP1 parcial*\nPar: *${pos.symbol}* (${pos.side})\n${pctClosed}% vendido a $${actualExecPrice} (${partialNetPnlUsdt >= 0 ? '+' : ''}$${Math.round(partialNetPnlUsdt * rate).toLocaleString('es-CO')} COP)\nStop del ${100 - pctClosed}% restante: $${pos.stopLoss}`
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
      slippageRate: 0.0003,
      allowShort: Boolean(this.state.settings.allowShort),
      equityUsdt: portfolio.totalEquityUsdt || this.state.initialCapitalUsdt || 43.7,
      usdtCopRate: rate,
      maxOpenPositions: this.state.settings.riskGuards?.maxOpenPositions || 2,
      useClosedBarDiscipline: true
    });
    return this.lastOmegaState;
  }

  /** Entradas automáticas de Omega y la matriz. Solo en simulación o Testnet: con costos reales pierden dinero. */
  autoAllocateBestSignals() {
    const { strategyEngine, mode } = this.state.settings;
    if (strategyEngine !== 'omega' || isRealMoney(mode) || !this.isAutoExecutionEnabled()) return Promise.resolve();
    return this.withOrderLock(() => this.allocateBestSignals());
  }

  async allocateBestSignals() {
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

        const lastClose = this.lastCloseCooldownMap.get(cand.symbol);
        // Enfriamiento institucional de 4h tras Stop-Loss, salvo Re-Entrada Post-Barrido ("Shakeout Reclaim") confirmada por Order-Flow
        const requiredCooldownMs = lastClose?.wasStopLoss ? 4 * 3600_000 : 3600_000;
        if (!cand.isShakeoutReclaim && now - (lastClose?.ts || 0) < requiredCooldownMs) continue;

        const remainingSlots = Math.max(1, maxPos - this.state.positions.length);
        const maxSlotUsdt = (this.state.cashUsdt / remainingSlots) * 0.94;
        const allocUsdt = Math.min(this.state.cashUsdt, maxSlotUsdt, cand.suggestedUsdt);
        if (allocUsdt < BINANCE_MIN_NOTIONAL_USDT * 1.1) continue;

        await this.executeOpen({
          symbol: cand.symbol,
          side: cand.side,
          amountUsdt: allocUsdt,
          strategyId: 'omega_autonomous_v6',
          tp1: cand.tp1,
          tp2: cand.tp2,
          stopLoss: cand.stopLoss,
          trailAtrMult: cand.trailAtrMult,
          tp1Fraction: cand.tp1Fraction,
          reason: cand.reason,
          bookTickersOverride: this.lastMarketSnapshot.bookTickers
        }).catch((err) => this.reportProblem(`open-${cand.symbol}`, `${cand.symbol}: no se pudo abrir (${err.message})`));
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
        if (now - (this.lastCloseCooldownMap.get(row.symbol)?.ts || 0) < cooldownMs) return false;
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

      await this.executeOpen({
        symbol: row.symbol,
        side,
        amountUsdt: allocUsdt,
        strategyId: stratId,
        tp1: row.tradePlan.tp1,
        tp2: row.tradePlan.tp2,
        stopLoss: row.tradePlan.stopLoss,
        reason: `Setup Asimétrico v5 (${row.bestCertification.historicalWinRatePct}% WR · PF ${row.bestCertification.profitFactor} · ${row.bestCertification.tf})`,
        bookTickersOverride: this.lastMarketSnapshot.bookTickers
      }).catch((err) => this.reportProblem(`open-${row.symbol}`, `${row.symbol}: no se pudo abrir (${err.message})`));
    }
  }

  // ==========================================================================
  // ESCANEO COMPLETO (4 TEMPORALIDADES × 8 ACTIVOS) Y CARTERA UNIFICADA
  // ==========================================================================

  /** Escaneo periódico: un fallo deja un solo aviso, no uno cada 90 segundos. */
  async runBackgroundScan() {
    try {
      await this.scanMarketAndManage();
      this.reportedProblems.delete('scan');
    } catch (err) {
      await this.reportProblem('scan', `No se pudo actualizar el mercado: ${err.message}`);
    }
  }

  async scanMarketAndManage() {
    await this.runTrendCycle();
    await this.trend.refreshAudit().catch(() => {}); // solo informa: si falla, se intenta en el próximo escaneo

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
    this.recomputeOmegaAutonomousState();
    await this.autoAllocateBestSignals();

    this.lastMarketSnapshot.lastScanAt = new Date().toISOString();
    this.lastMarketSnapshot.scanCount += 1;

    await this.persistState();
    this.broadcastStreamEvent('matrix', {
      ts: this.lastMarketSnapshot.lastScanAt,
      mtfMatrix: this.lastMarketSnapshot.mtfMatrix,
      omegaStatus: this.lastOmegaState,
      trend: this.trend.status()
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

      const estFee = pos.quantity * currentPrice * feeRate;
      const netValueUsdt = Math.max(0, grossExitUsdt(pos, pos.quantity, currentPrice) - estFee);
      const pnlUsdt = netValueUsdt - pos.costBasisUsdt;
      const pnlCop = pnlUsdt * rate;
      const pnlPct = pos.costBasisUsdt > 0 ? (pnlUsdt / pos.costBasisUsdt) * 100 : 0;

      positionsNetValueUsdt += netValueUsdt;
      unrealizedPnlUsdt += pnlUsdt;

      return {
        ...pos,
        side,
        currentPrice: roundPrice(currentPrice),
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
    if (this.state.dayStart?.day !== todayKey) this.state.dayStart = { day: todayKey, equityUsdt: totalEquityUsdt };
    const dayStartUsdt = this.state.dayStart.equityUsdt;
    const dailyLossPct = dayStartUsdt > 0 ? Math.max(0, (1 - totalEquityUsdt / dayStartUsdt) * 100) : 0;

    const ledger = ledgerOf(this.state.settings.mode);
    const closed = (this.state.closedTrades || []).filter((t) => ledgerOf(t.mode) === ledger);
    const wins = closed.filter((t) => t.netPnlUsdt > 0);
    const grossWin = wins.reduce((a, t) => a + t.netPnlUsdt, 0);
    const grossLoss = closed.filter((t) => t.netPnlUsdt <= 0).reduce((a, t) => a + Math.abs(t.netPnlUsdt), 0);
    const winRatePct = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;

    const certifiedRows = (this.lastMarketSnapshot.mtfMatrix || []).filter((r) => r.bestCertification?.certified);
    const certifiedAvgWrPct = certifiedRows.length
      ? round2(certifiedRows.reduce((a, r) => a + r.bestCertification.historicalWinRatePct, 0) / certifiedRows.length)
      : null;

    const initialCop = this.state.initialCapitalCop;
    const initialUsdt = this.state.initialCapitalUsdt || (rate > 0 ? initialCop / rate : 43.7);
    const tradingNetUsdt = totalEquityUsdt - initialUsdt;
    const netGainCop = tradingNetUsdt * rate;
    const netGainPct = initialUsdt > 0 ? (tradingNetUsdt / initialUsdt) * 100 : 0;
    const targetCop = round2(initialCop * 1.95);
    const growthProgressPct = Math.max(0, Math.min(100, (netGainPct / 95) * 100));

    const guards = this.state.settings.riskGuards;
    const trader = this.activeTrader;
    const maxDrawdownPct = trader ? trader.maxDrawdownPct : guards.maxDrawdownPct;
    const dailyLimitBreached = dailyLossPct >= guards.maxDailyLossPct;
    const killSwitchTriggered = drawdownPct >= maxDrawdownPct;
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
      drawdownPct: round2(drawdownPct),
      dailyLossPct: round2(dailyLossPct),
      riskStatus: {
        tradingAllowed,
        dailyLimitBreached,
        killSwitchTriggered,
        maxDailyLossPct: guards.maxDailyLossPct,
        maxDrawdownPct,
        maxOpenPositions: guards.maxOpenPositions,
        message: killSwitchTriggered
          ? `FRENO ACTIVO: la cartera está ${round2(drawdownPct)}% bajo su máximo (límite ${maxDrawdownPct}%).`
          : dailyLimitBreached
            ? `PAUSA DIARIA: hoy cae ${round2(dailyLossPct)}% (límite ${guards.maxDailyLossPct}%). ${trader ? `Frena las órdenes manuales; ${trader.config.label} sigue.` : 'Sin operaciones nuevas hasta mañana.'}`
            : 'Dentro de los límites de riesgo.'
      },
      goalWinRate: {
        currentPct: round2(winRatePct),
        certifiedPairsCount: certifiedRows.length,
        certifiedAvgWrPct,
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

  openPosition(order) {
    return this.withOrderLock(() => this.executeOpen(order));
  }

  async executeOpen({
    symbol,
    side = 'LONG',
    amountCop = null,
    amountUsdt = null,
    strategyId = null,
    tp1 = null,
    tp2 = null,
    stopLoss = null,
    takeProfit = null,
    trailAtrMult = null,
    tp1Fraction = null,
    initialRiskDist = null,
    gear = null,
    openedAt = null,
    exitAt = null,
    reason = 'Orden ejecutada desde terminal',
    bookTickersOverride = null
  }) {
    const cleanSymbol = String(symbol || 'BTCUSDT').toUpperCase();
    const cleanSide = String(side || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';

    if (cleanSide === 'SHORT' && !this.state.settings.allowShort) {
      throw new Error('El modo Solo Spot está activo. Activa «Bidireccional (LONG + SHORT 1x)» para abrir posiciones SHORT.');
    }

    await this.settlePendingBuy();
    if (this.state.positions.some((p) => p.symbol === cleanSymbol)) throw new Error(`Ya hay una posición abierta en ${cleanSymbol}.`);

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
    const feeRate = this.getFeeRate();
    const costUsdt = Math.min(this.state.cashUsdt, requestedUsdt, this.maxOrderUsdt());
    const price = cleanSide === 'LONG' ? book.askPrice : book.bidPrice;
    const feeUsdt = costUsdt * feeRate;
    const quantity = (costUsdt - feeUsdt) / price;
    const order = {
      symbol: cleanSymbol,
      side: cleanSide,
      mode,
      strategyId: strategyId || this.state.settings.strategyId,
      tp1,
      tp2: tp2 || takeProfit,
      stopLoss,
      trailAtrMult,
      tp1Fraction,
      initialRiskDist,
      gear,
      openedAt,
      exitAt,
      reason
    };

    if (isSpotExchange(mode)) {
      if (cleanSide === 'SHORT') throw new Error('Binance Spot no admite SHORT.');
      return this.buyOnSpot(order, {
        quantity,
        price,
        stopPrice: order.strategyId === FLASH_STRATEGY_ID ? stopLoss : undefined
      });
    }
    if (!isExchangeMode(mode)) {
      return this.bookOpen({ avgFillPrice: price, netQty: quantity, costUsdt, commissionUsdt: feeUsdt }, order);
    }
    const res = await this.market.submitFuturesOrder({
      ...this.exchangeAuth(mode),
      symbol: cleanSymbol,
      side: cleanSide === 'LONG' ? 'BUY' : 'SELL',
      rawQty: quantity,
      referencePrice: price,
      leverage: 1
    });
    const avgFillPrice = res.avgFillPrice || price;
    const netQty = res.executedQty || quantity;
    const commissionUsdt = netQty * avgFillPrice * feeRate;
    return this.bookOpen({ orderId: res.orderId, avgFillPrice, netQty, costUsdt: netQty * avgFillPrice + commissionUsdt, commissionUsdt }, order);
  }

  /** Registra la compra (o el corto) ya ejecutada y le deja su stop. */
  async bookOpen(
    fill,
    { symbol, side, mode, strategyId, tp1, tp2, stopLoss, trailAtrMult, tp1Fraction, initialRiskDist, gear, openedAt, exitAt, reason }
  ) {
    const { avgFillPrice: execPrice, costUsdt, commissionUsdt } = fill;
    const isLong = side === 'LONG';
    const finalStopLoss = roundPrice(stopLoss || execPrice * (isLong ? 0.989 : 1.011));

    const pos = {
      id: `POS-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      symbol,
      side,
      mode,
      strategyId,
      ...(gear ? { gear } : {}),
      ...(openedAt ? { openedAt } : {}),
      ...(exitAt ? { exitAt } : {}),
      entryTime: new Date().toISOString(),
      firstEntryPrice: execPrice,
      avgEntryPrice: execPrice,
      lastPrice: execPrice,
      highestPrice: execPrice,
      lowestPrice: execPrice,
      quantity: round8(fill.netQty),
      initialCostBasisUsdt: costUsdt,
      costBasisUsdt: costUsdt,
      feesUsdt: commissionUsdt,
      partialRealizedUsdt: 0,
      initialRiskDist: roundPrice(initialRiskDist > 0 ? initialRiskDist : Math.abs(execPrice - finalStopLoss)),
      trailAtrMult: trailAtrMult || 2.1,
      tp1Fraction: tp1Fraction || 0.65,
      tp1: roundPrice(tp1 || execPrice * (isLong ? 1.0135 : 0.9865)),
      tp2: roundPrice(tp2 || execPrice * (isLong ? 1.034 : 0.966)),
      tp1Hit: false,
      stopLoss: finalStopLoss,
      exchangeOrderId: fill.orderId || null,
      exchangeStopOrderId: null,
      stopPending: isExchangeMode(mode),
      reason
    };

    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
    this.state.pendingBuy = null;
    this.state.cashUsdt -= costUsdt;
    this.state.totalFeesPaidUsdt += commissionUsdt;
    this.state.positions.push(pos);
    await this.protectPosition(pos);
    this.logEvent(
      isLong ? 'BUY' : 'SHORT',
      `[${mode}] ${side} ${symbol} a $${round6(execPrice)} ($${Math.round(costUsdt * rate).toLocaleString('es-CO')} COP | TP1 $${pos.tp1} | SL $${pos.stopLoss}).`
    );

    await this.persistState();
    this.broadcastStreamEvent('trade', { type: 'OPEN', symbol, position: pos, portfolio: this.computePortfolioSummary() });
    this.sendTelegramAlert(
      `${isLong ? '🟢' : '🔻'} *ORDEN ${side} ABIERTA (${mode})*\nPar: *${symbol}*\nPrecio: *$${round6(execPrice)}*\nMonto: *$${Math.round(costUsdt * rate).toLocaleString('es-CO')} COP*\nTP1: $${pos.tp1} | TP2: $${pos.tp2} | SL: $${pos.stopLoss}`
    );

    return pos;
  }

  closePosition(positionId, options) {
    return this.withOrderLock(() => this.executeClose(positionId, options));
  }

  async executeClose(positionId, { reason = 'Cierre manual desde terminal', exitType = 'MANUAL', bookTickersOverride = null } = {}) {
    const pos = this.state.positions.find((p) => p.id === positionId);
    if (!pos) throw new Error('Posición no encontrada.');
    const isShort = pos.side === 'SHORT';
    const book = (bookTickersOverride || (await this.market.fetchBookTickers([pos.symbol])))[pos.symbol];
    let price = (isShort ? book?.askPrice : book?.bidPrice) || pos.lastPrice || pos.avgEntryPrice;

    if (isSpotExchange(pos.mode)) {
      const trade =
        (await this.settlePendingSell(pos)) || (await this.sellOnSpot(pos, { quantity: pos.quantity, price, exitType, reason }));
      if (!trade) throw new Error(`Binance solo vendió una parte de ${pos.symbol}; el resto sigue abierto.`);
      return trade;
    }

    if (isExchangeMode(pos.mode)) {
      const res = await this.market.submitFuturesOrder({
        ...this.exchangeAuth(pos.mode),
        symbol: pos.symbol,
        side: isShort ? 'BUY' : 'SELL',
        rawQty: pos.quantity,
        referencePrice: price,
        leverage: 1,
        reduceOnly: true
      });
      price = res.avgFillPrice || price;
    } else if (exitType === 'STOP_LOSS' || exitType === 'TRAILING_BE_PROFIT') {
      // Con el computador apagado, el stop real se habría ejecutado en Binance cerca de su precio y no al volver a encenderlo
      price = isShort ? Math.min(price, pos.stopLoss * 1.005) : Math.max(price, pos.stopLoss * 0.995);
    }
    this.applySale(pos, { quantity: pos.quantity, price, fee: pos.quantity * price * this.getFeeRate(), isFinal: true });
    return this.finishClose(pos, { price, exitType, reason });
  }

  /** Cierra las posiciones aunque alguna falle. Devuelve las operaciones y lo que no se pudo cerrar. */
  async closeEach(positions, options) {
    const closed = [];
    const failed = [];
    for (const { id, symbol } of [...positions]) {
      try {
        closed.push(await this.executeClose(id, options));
      } catch (err) {
        failed.push(`${symbol} (${err.message})`);
      }
    }
    return { closed, failed };
  }

  panicCloseAll() {
    return this.withOrderLock(async () => {
      await this.activeTrader?.pause('usaste «Cerrar Todo»');
      const unconfirmed = await this.settlePendingBuy().then(() => [], (err) => [err.message]);
      const { closed, failed } = await this.closeEach(this.state.positions, { reason: 'Botón de Pánico: liquidación inmediata a USDT', exitType: 'PANIC_CLOSE' });
      failed.push(...unconfirmed);
      this.logEvent('PANIC', `Botón de pánico: ${closed.length} posición(es) cerradas a USDT, ${failed.length} sin cerrar.`);
      await this.persistState();
      if (failed.length) throw new Error(`No se pudo cerrar: ${failed.join(', ')}. Inténtalo otra vez o ciérralo en Binance.`);
      return closed;
    });
  }

  resetPortfolio(capitalCop = 150000) {
    return this.withOrderLock(async () => {
      if (isExchangeMode(this.state.settings.mode)) {
        throw new Error('La cartera está conectada a Binance: vuelve a simulación en Ajustes antes de reiniciarla.');
      }
      const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3520;
      const prevSettings = this.state.settings;
      this.state = createDefaultState(Number(capitalCop) || 150000, rate);
      this.state.settings = prevSettings;
      this.logEvent('SYSTEM', `Cartera reiniciada con $${Math.round(this.state.initialCapitalCop).toLocaleString('es-CO')} COP.`);
      await this.persistState();
      return this.getDashboardPayload();
    });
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

  updateSettings(patch) {
    return this.withOrderLock(() => this.applySettings(patch));
  }

  async applySettings(patch = {}) {
    const s = this.state.settings;
    const changesMode = patch.mode && patch.mode !== s.mode;
    const changesEngine = STRATEGY_ENGINES.includes(patch.strategyEngine) && patch.strategyEngine !== s.strategyEngine;
    if (changesMode && !LOCAL_MODES.includes(patch.mode)) {
      throw new Error(
        'El Semáforo Institucional no deja conectar Binance desde Ajustes: usa «Activar Capital Piloto», que revisa tu llave, sus permisos y tu saldo.'
      );
    }
    if (changesEngine && isRealMoney(s.mode) && patch.strategyEngine === 'omega') {
      throw new Error('Omega no opera con dinero real: perdió dinero en la prueba 2021–2026 con comisiones reales.');
    }
    if ((changesMode || changesEngine) && (this.state.positions.length > 0 || this.state.pendingBuy)) {
      throw new Error('Hay posiciones abiertas: ciérralas antes de cambiar de modo o de estrategia.');
    }
    const typed = (key) => (typeof patch[key] === 'string' && patch[key].trim()) || null;
    if (isExchangeMode(changesMode ? patch.mode : s.mode) && (typed('binanceApiKey') || typed('binanceApiSecret'))) {
      const cred = await this.market.verifyBinanceCredentials({
        apiKey: typed('binanceApiKey') || this.secrets.binanceApiKey,
        apiSecret: typed('binanceApiSecret') || this.secrets.binanceApiSecret,
        ...exchangeOf(s.mode)
      });
      assertSafeKey(cred, s.mode);
      if (this.state.binanceAccountId && cred.accountId !== this.state.binanceAccountId) {
        throw new Error('Esas llaves son de otra cuenta de Binance: cierra las posiciones, vuelve a simulación y activa el Capital Piloto con ellas.');
      }
    }
    if (changesMode) s.mode = patch.mode;
    if (changesEngine) s.strategyEngine = patch.strategyEngine;
    if (FLASH_PROFILE_IDS.includes(patch.flashProfile) && patch.flashProfile !== s.flashProfile) {
      const targetProf = getFlashProfile(patch.flashProfile);
      if (targetProf.simulationOnly && isRealMoney(changesMode ? patch.mode : s.mode)) {
        throw new Error('El modo «Full 100% Sin Miedo» es exclusivo para pruebas rápidas en simulación (PAPER_PRO): con dinero real usa Escudo, Equilibrado o Apex 1x.');
      }
      s.flashProfile = patch.flashProfile;
      if (!patch.riskGuards?.flashMaxDrawdownPct) {
        s.riskGuards.flashMaxDrawdownPct = targetProf.defaultMaxDdPct;
      }
      this.flash.recomputeCachedStatus();
      this.logEvent('FLASH', `Modo Turbo Flash cambiado a ${targetProf.label} (freno de cartera: -${s.riskGuards.flashMaxDrawdownPct}%).`);
    }
    if (patch.strategyId && STRATEGIES[patch.strategyId]) s.strategyId = patch.strategyId;
    if (TIMEFRAMES.includes(patch.interval)) s.interval = patch.interval;
    if (['standard', 'bnb_discount'].includes(patch.feeTier)) s.feeTier = patch.feeTier;
    if (typeof patch.autoPaperExecute === 'boolean') s.autoPaperExecute = patch.autoPaperExecute;
    if (typeof patch.autopilotOmega === 'boolean') s.autopilotOmega = patch.autopilotOmega;
    if (typeof patch.allowShort === 'boolean') s.allowShort = patch.allowShort;
    if (typeof patch.enablePartialTp1 === 'boolean') s.enablePartialTp1 = patch.enablePartialTp1;
    if (typeof patch.enableExchangeHardStop === 'boolean') s.enableExchangeHardStop = patch.enableExchangeHardStop;
    if (Number(patch.pilotCapitalCapCop) >= 25000) s.pilotCapitalCapCop = Math.round(Number(patch.pilotCapitalCapCop));
    if (Number(patch.maxOrderCop) >= MIN_ORDER_CAP_COP) s.maxOrderCop = Math.round(Number(patch.maxOrderCop));

    let secretsChanged = false;
    for (const key of ['binanceApiKey', 'binanceApiSecret', 'telegramBotToken', 'telegramChatId', 'geminiApiKey']) {
      if (typed(key)) {
        this.secrets[key] = typed(key);
        secretsChanged = true;
      }
    }

    if (patch.riskGuards) {
      const g = patch.riskGuards;
      if (Number(g.maxDailyLossPct) > 0) s.riskGuards.maxDailyLossPct = Math.min(25, Number(g.maxDailyLossPct));
      if (Number(g.maxDrawdownPct) > 0) s.riskGuards.maxDrawdownPct = Math.min(50, Number(g.maxDrawdownPct));
      for (const key of ['trendMaxDrawdownPct', 'reboundMaxDrawdownPct', 'flashMaxDrawdownPct']) {
        if (Number(g[key]) > 0) s.riskGuards[key] = Math.max(8, Math.min(60, Number(g[key])));
      }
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

  async runPreflight({ useTestnet = true, marketType = 'SPOT', pilotCapitalCop = null, testSymbol = TREND_SYMBOL } = {}) {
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

  activateLivePilot(options) {
    return this.withOrderLock(() => this.connectPilot(options));
  }

  async connectPilot({
    mode = 'LIVE_SPOT',
    pilotCapitalCop = 150000,
    maxOrderCop = 75000,
    confirmRiskAcknowledgement = false
  } = {}) {
    if (mode === 'LIVE_FUTURES_1X') {
      throw new Error('Los futuros con dinero real están desactivados: ninguna estrategia de futuros de esta app ganó en las pruebas con costos reales.');
    }
    if (!['LIVE_SPOT', 'TESTNET_SPOT', 'TESTNET_FUTURES'].includes(mode)) {
      throw new Error('Modo inválido para activación de conector Binance.');
    }
    const usesRealMoney = isRealMoney(mode);
    if (usesRealMoney && !confirmRiskAcknowledgement) {
      throw new Error('Debes confirmar expresamente las reglas de gestión de riesgo y Tope de Capital Piloto.');
    }
    await this.syncEnvSecrets();
    if (!this.secrets.binanceApiKey || !this.secrets.binanceApiSecret) {
      throw new Error('Guarda primero tu Binance API Key y API Secret.');
    }
    if (this.state.positions.length > 0 || this.state.pendingBuy) {
      throw new Error('Cierra primero las posiciones de prueba abiertas («Cerrar Todo») antes de cambiar la cartera a ejecución real en Binance.');
    }

    const { useTestnet, marketType } = exchangeOf(mode);
    const cred = await this.verifyBinance({ useTestnet, marketType });

    assertSafeKey(cred, mode);

    const rate = this.lastMarketSnapshot.colombia?.usdtCopRate || this.state.referenceUsdtCopRate || 3450;
    const safePilotCop = Math.max(40000, Math.round(Number(pilotCapitalCop) || 150000));
    const pilotCapUsdt = safePilotCop / rate;
    const realUsdtFree = Number(cred.usdtFree) || 0;
    const minRequiredUsdt = marketType === 'FUTURES' ? 20 : 12;

    if (realUsdtFree < minRequiredUsdt) {
      throw new Error(
        `Saldo libre insuficiente en ${cred.environment} ($${round2(realUsdtFree)} USDT). Deposita o convierte al menos $${minRequiredUsdt} USDT para superar el mínimo de Binance.`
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
    this.state.dayStart = null;
    this.state.trend = createTrendState();
    this.state.rebound = createReboundState();
    this.state.flash = createFlashState();
    this.state.binanceAccountId = cred.accountId;

    this.state.settings.mode = mode;
    this.state.settings.strategyEngine =
      marketType !== 'SPOT'
        ? this.flash.isEnabled()
          ? FLASH_STRATEGY_ID
          : 'omega'
        : this.flash.isEnabled()
          ? FLASH_STRATEGY_ID
          : this.rebound.isEnabled()
            ? REBOUND_STRATEGY_ID
            : TREND_STRATEGY_ID;
    this.state.settings.pilotCapitalCapCop = safePilotCop;
    this.state.settings.maxOrderCop = Math.max(MIN_ORDER_CAP_COP, Math.min(safePilotCop, Math.round(Number(maxOrderCop) || safePilotCop * 0.5)));
    this.state.settings.enableExchangeHardStop = true;
    this.state.settings.autopilotOmega = true;
    this.state.settings.feeTier = cred.hasBnbFeeDiscount ? 'bnb_discount' : 'standard';
    if (usesRealMoney && getFlashProfile(this.state.settings.flashProfile).simulationOnly) {
      this.state.settings.flashProfile = 'apex';
      this.state.settings.riskGuards.flashMaxDrawdownPct = getFlashProfile('apex').defaultMaxDdPct;
    }
    if (mode === 'LIVE_SPOT' || mode === 'TESTNET_SPOT') {
      this.state.settings.allowShort = false;
    }

    this.logEvent(
      usesRealMoney ? 'LIVE_PILOT' : 'TESTNET',
      `[${mode}] Billetera sincronizada con Binance ($${round2(deployableUsdt)} USDT ≈ $${Math.round(deployableCop).toLocaleString('es-CO')} COP autorizados de $${round2(realUsdtFree)} USDT libres | Stop-Loss en servidor Binance ACTIVO | Tarifa ${this.state.settings.feeTier}).`
    );

    await this.persistState();
    this.sendTelegramAlert(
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
    const { telegramBotToken, telegramChatId } = this.secrets;
    if (!telegramBotToken || !telegramChatId) return { sent: false, reason: 'No configurado' };
    const send = (format) =>
      fetch(`https://api.telegram.org/bot${encodeURIComponent(telegramBotToken)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: telegramChatId, text, ...format }),
        signal: AbortSignal.timeout(8000)
      });
    try {
      let res = await send({ parse_mode: 'Markdown' });
      // Un guion bajo suelto (PAPER_PRO) invalida el formato: se reenvía como texto para no perder el aviso
      if (res.status === 400) res = await send({});
      return res.ok ? { sent: true } : { sent: false, reason: `HTTP ${res.status}` };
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
      closedTrades: (this.state.closedTrades || []).filter((t) => t.strategyId !== TREND_STRATEGY_ID),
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
      flash: this.flash.status(),
      trend: this.trend.status(),
      rebound: this.rebound.status(),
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
          'Etapa v5/v6 archivada (cosecha 45% en 1.35R devolvió ganancias sin tocar 3.6R y sufrió gap por PC apagado).',
        ...v6Stats
      };
    }
    fresh.settings = {
      ...fresh.settings,
      ...(loaded.settings || {}),
      autopilotOmega: true,
      strategyId: 'omega_autonomous_v6',
      interval: '1h'
    };
    return adoptNewStrategies(fresh, loaded);
  }

  const def = createDefaultState(baseCap, baseRate);
  const merged = { ...def, ...loaded, version: 7 };
  merged.settings = { ...def.settings, ...(loaded.settings || {}) };
  if (!STRATEGIES[merged.settings.strategyId]) merged.settings.strategyId = 'omega_autonomous_v6';
  if (!TIMEFRAMES.includes(merged.settings.interval)) merged.settings.interval = '1h';
  return adoptNewStrategies(merged, loaded);
}

/** Completa lo que traen las estrategias nuevas en una cartera guardada por una versión anterior. */
function adoptNewStrategies(state, loaded) {
  const { settings } = state;
  state.flash = { ...createFlashState(), ...(state.flash || {}) };
  if (!FLASH_PROFILE_IDS.includes(settings.flashProfile)) settings.flashProfile = 'balanced';
  settings.riskGuards = { ...createDefaultState().settings.riskGuards, ...settings.riskGuards };
  if (settings.feeTier === 'zero_maker') settings.feeTier = 'standard'; // las órdenes van a mercado: esa tarifa no aplica
  if (settings.mode === 'LIVE_FUTURES_1X' && state.positions.length === 0) settings.mode = 'PAPER_PRO';
  state.positions = state.positions.map((p) => ({ ...p, feesUsdt: p.feesUsdt ?? p.entryFeeUsdt ?? 0, partialRealizedUsdt: p.partialRealizedUsdt || 0 }));
  if (loaded.settings?.strategyEngine) return state;

  if (isRealMoney(settings.mode)) {
    settings.strategyEngine = TREND_STRATEGY_ID;
    state.trend.paused = { at: new Date().toISOString(), reason: 'es una estrategia nueva para tu dinero real; revísala y reanúdala si estás de acuerdo' };
  }
  const name = isRealMoney(settings.mode) ? 'Tendencia BTC' : 'Rebote de pánico (corto plazo)';
  state.events = [
    ...(state.events || []),
    {
      time: new Date().toISOString(),
      level: 'SYSTEM',
      message: `La cartera pasa a la estrategia ${name}. Omega queda solo en simulación: perdió dinero en la prueba 2021–2026 con comisiones reales.`
    }
  ];
  return state;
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
    totalFeesPaidUsdt: 0,
    trend: createTrendState(),
    rebound: createReboundState(),
    flash: createFlashState(),
    pendingBuy: null, // compra enviada a Binance que todavía no se ha registrado
    archivedV4Audit: null,
    archivedV6Audit: null,
    positions: [],
    closedTrades: [],
    events: [
      {
        time: new Date().toISOString(),
        level: 'SYSTEM',
        message: 'Cartera nueva en simulación con la estrategia Rebote de pánico (corto plazo).'
      }
    ],
    settings: {
      mode: 'PAPER_PRO',
      strategyEngine: REBOUND_STRATEGY_ID,
      flashProfile: 'balanced',
      strategyId: 'omega_autonomous_v6',
      interval: '1h',
      feeTier: 'bnb_discount',
      autoPaperExecute: true,
      autopilotOmega: true,
      allowShort: true,
      enablePartialTp1: true,
      enableExchangeHardStop: true,
      pilotCapitalCapCop: 150000,
      maxOrderCop: 75000,
      riskGuards: {
        maxDailyLossPct: 3.5,
        maxDrawdownPct: 8.0,
        flashMaxDrawdownPct: 18, // freno rápido de protección para Turbo Flash (peor caída en 90d: 5.7%)
        trendMaxDrawdownPct: 35, // peor caída del periodo de prueba a ciegas: 28%
        reboundMaxDrawdownPct: 50, // peor caída de la prueba 2018–2026: 41%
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
function round8(v) {
  return Math.round(v * 1e8) / 1e8;
}
/** Con cifras significativas: hay monedas que valen fracciones de centavo. */
function roundPrice(v) {
  return Number(v.toPrecision(8));
}
