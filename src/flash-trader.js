/**
 * Ejecutor en Tiempo Real de `Turbo Flash Bidireccional v8.0` (`turbo_flash`):
 * - Extiende `StrategyTrader` (pausa, freno automático por caída, sincronización Spot/Testnet/Simulación y avisos).
 * - Opera en segundos/minutos:
 *    1) `Gear 1 (5m + Tick Vivo)`: Rebote sincronizado rápido en las 24 monedas más líquidas con cosecha Tick 85%.
 *    2) `Gear 2 (15m + Escudo 4h)`: Francotirador Bidireccional (`COMPRA LONG` + `VENTA SHORT 1x`) con cosecha Tick 80%.
 *    3) `Gear 3 (Milisegundos @bookTicker)`: Captura ciclos de arbitraje triangular de 3 patas cuando superan las 3 comisiones.
 */

import {
  FLASH,
  FLASH_CANDLE_MS,
  FLASH_PROFILES,
  FLASH_STRATEGY_ID,
  FLASH_TRIANGULAR_ROUTES,
  evaluateFlashRebound,
  evaluateFlashSniper15m,
  evaluateLiveTriangularArb,
  getFlashProfile,
  pickCoins,
  planFlashEntries,
  simulateFear100Scenario
} from './flash.js';
import { TRACKED_SYMBOLS, TIER1_RADAR_GEMS } from './binance.js';
import { StrategyTrader } from './strategy-trader.js';

const CROSS_ARB_SYMBOLS = FLASH_TRIANGULAR_ROUTES.map((r) => r.cross);

export function createFlashState() {
  return {
    paused: null,
    lastCandle5m: 0,
    lastWaveBucket: 0,
    lastSniperBar15m: 0,
    lastSignalAt: null,
    arbCapturesCount: 0,
    arbNetUsdt: 0,
    coins: null,
    vetoes: {},
    cooldowns: {}
  };
}

export class FlashTrader extends StrategyTrader {
  constructor(engine) {
    super(engine, {
      strategyId: FLASH_STRATEGY_ID,
      stateKey: 'flash',
      drawdownKey: 'flashMaxDrawdownPct',
      label: 'Turbo Flash Bidireccional',
      tag: 'FLASH',
      icon: '🚀',
      resumeNote: 'reanudado. Vigila en milisegundos oportunidades de COMPRA, VENTA 1x y arbitraje triangular.'
    });
    this.reboundMarket = null;
    this.sniperMarket = null;
    this.arbMarket = null;
    this.cachedCandles5m = {};
    this.lastLiveCheckAt = 0;
    this.lastArbCheckAt = 0;
    this.lastCrossFetchAt = 0;
    this.arbRouteCooldowns = new Map();
    this.liveTickBusy = false;
  }

  get profileId() {
    return getFlashProfile(this.engine.state.settings.flashProfile).id;
  }

  get profile() {
    return getFlashProfile(this.engine.state.settings.flashProfile);
  }

  canTrade() {
    const { mode, autoPaperExecute } = this.engine.state.settings;
    if (!this.isEnabled()) return false;
    return mode === 'PAPER_PRO' ? autoPaperExecute : ['TESTNET_SPOT', 'TESTNET_FUTURES', 'LIVE_SPOT'].includes(mode);
  }

  isSpotOnlyMode() {
    const { mode } = this.engine.state.settings;
    return mode === 'LIVE_SPOT' || mode === 'TESTNET_SPOT';
  }

  isBtcBullish() {
    const trendFrac = this.engine.trend?.signal?.targetFraction ?? 0;
    if (trendFrac >= 0.5) return true;
    const c1h = this.engine.lastMarketSnapshot?.candlesBySymbolTf?.BTCUSDT?.['1h'];
    if (Array.isArray(c1h) && c1h.length >= 55) {
      const slice = c1h.slice(-52, -1);
      const avg50 = slice.reduce((acc, b) => acc + b.close, 0) / slice.length;
      return c1h[c1h.length - 1].close > avg50;
    }
    return false;
  }

  /** Ciclo completo cada 5 minutos (y al iniciar/sincronizar): actualiza las 24 monedas líquidas, evalúa Gear 1 + Gear 2 y gestiona salidas por tiempo. */
  async run() {
    const { market } = this.engine;
    const coins = await this.refreshCoins();
    const allNeeded = [...new Set([...coins, ...this.positions.map((p) => p.symbol)])];
    const [candles5m, crossBooks] = await Promise.all([
      market.fetchRecentCandles(allNeeded),
      market.fetchBookTickers ? market.fetchBookTickers([...allNeeded, ...CROSS_ARB_SYMBOLS]).catch(() => ({})) : Promise.resolve({})
    ]);
    if (crossBooks && Object.keys(crossBooks).length) {
      Object.assign(this.engine.lastMarketSnapshot.bookTickers, crossBooks);
      this.lastCrossFetchAt = Date.now();
    }
    this.cachedCandles5m = candles5m;

    const nowOpen = Math.max(0, ...Object.values(candles5m).map((list) => list.at(-1)?.openTime || 0));
    if (!nowOpen) throw new Error('no llegan las velas de 5 minutos desde Binance; reintentando en 15 segundos.');
    return this.engine.withOrderLock(() => this.decideCycle(coins, candles5m, nowOpen));
  }

  async decideCycle(coins, candles5m, nowOpen) {
    const { engine, state } = this;
    const unsettled = await engine.settlePendingBuy().then(() => null, (err) => err);
    const closedOpenTime = nowOpen - FLASH_CANDLE_MS;
    const isNew5m = closedOpenTime > (state.lastCandle5m || 0);
    const byCoin5m = Object.fromEntries(coins.map((s) => [s, candles5m[s] || []]));
    const feeRate = engine.getFeeRate();

    const reboundEval = evaluateFlashRebound({
      candles5mBySymbol: byCoin5m,
      openTime: closedOpenTime,
      btcBull: this.isBtcBullish(),
      allowShort: Boolean(engine.state.settings.allowShort) && !this.isSpotOnlyMode(),
      feeRate,
      profile: this.profileId
    });
    this.reboundMarket = { ...reboundEval, closedAt: nowOpen };

    const sniperEval = await this.evaluateSniperGear(feeRate);
    this.sniperMarket = sniperEval;

    const rate = engine.lastMarketSnapshot.colombia?.usdtCopRate || engine.state.referenceUsdtCopRate || 3500;
    this.arbMarket = evaluateLiveTriangularArb({
      bookTickers: engine.lastMarketSnapshot.bookTickers,
      feeRate,
      capitalUsdt: Math.max(10, engine.state.cashUsdt),
      usdtCopRate: rate,
      profile: this.profileId
    });

    if (this.canTrade()) {
      await engine.syncPositions();
      await this.settleMissedPaperCandles(candles5m, nowOpen);
      await this.closeExpiredPositions(Date.now());
      await this.checkBrake();

      if (state.paused) {
        await this.closePaused();
      } else if (!unsettled) {
        const combinedCandidates = [];
        if (isNew5m && reboundEval.triggered && state.lastWaveBucket !== closedOpenTime) {
          combinedCandidates.push(...reboundEval.candidates);
        }
        const latest15mBar = Math.max(0, ...sniperEval.candidates.map((c) => c.barOpenTime || 0));
        if (sniperEval.candidates.length && latest15mBar > (state.lastSniperBar15m || 0)) {
          combinedCandidates.push(...sniperEval.candidates);
        }
        combinedCandidates.sort((a, b) => b.score - a.score);

        if (combinedCandidates.length) {
          const opened = await this.executePlannedEntries(combinedCandidates);
          if (opened > 0) {
            state.lastSignalAt = Date.now();
            if (reboundEval.triggered) state.lastWaveBucket = closedOpenTime;
            if (latest15mBar > (state.lastSniperBar15m || 0)) state.lastSniperBar15m = latest15mBar;
          }
        } else {
          await this.checkCash();
        }
      }
    }

    if (unsettled) throw unsettled;
    if (reboundEval.windows.every((w) => w.marketPct === null)) {
      throw new Error('faltan las velas de la mayoría de las monedas líquidas.');
    }
    if (isNew5m) {
      state.lastCandle5m = closedOpenTime;
      await engine.persistState();
    }
    return isNew5m;
  }

  async evaluateSniperGear(feeRate) {
    const { engine } = this;
    const snap = engine.lastMarketSnapshot;
    const symbols15m = [...TRACKED_SYMBOLS, ...TIER1_RADAR_GEMS].filter((s) => s !== 'PAXGUSDT');
    const candles15mBySymbol = {};
    const candles4hBySymbol = {};

    const missing15m = [];
    for (const s of symbols15m) {
      const existing15 = snap.candlesBySymbolTf?.[s]?.['15m'];
      if (Array.isArray(existing15) && existing15.length >= 210) candles15mBySymbol[s] = existing15;
      else if (engine.market.fetchKlines) missing15m.push(s);

      const existing4h = snap.candles4hBySymbol?.[s];
      if (Array.isArray(existing4h) && existing4h.length >= 60) candles4hBySymbol[s] = existing4h;
    }

    if (missing15m.length && engine.market.fetchKlines) {
      const fetched = await Promise.all(missing15m.map((s) => engine.market.fetchKlines(s, '15m', 240).catch(() => [])));
      missing15m.forEach((s, idx) => {
        if (fetched[idx]?.length >= 210) {
          candles15mBySymbol[s] = fetched[idx];
          if (!snap.candlesBySymbolTf[s]) snap.candlesBySymbolTf[s] = {};
          snap.candlesBySymbolTf[s]['15m'] = fetched[idx];
        }
      });
    }

    return evaluateFlashSniper15m({
      candles15mBySymbol,
      candles4hBySymbol,
      allowShort: Boolean(engine.state.settings.allowShort) && !this.isSpotOnlyMode(),
      feeRate,
      profile: this.profileId
    });
  }

  /**
   * Reacción Sub-Segundo desde WebSocket `@bookTicker`:
   * 1) Captura arbitraje triangular atómico de 3 patas en milisegundos cuando el spread neto supera las 3 comisiones + colchón.
   * 2) Detecta desplomes sincronizados intra-vela cada 4 segundos para comprar en el piso de la mecha sin esperar al cierre de 5m.
   */
  async onRealtimeBookTick() {
    if (!this.isEnabled() || this.liveTickBusy) return;
    const now = Date.now();
    if (now - this.lastArbCheckAt < 2000 && now - this.lastLiveCheckAt < 4000) return;

    this.liveTickBusy = true;
    try {
      const { engine, state } = this;
      const feeRate = engine.getFeeRate();
      const rate = engine.lastMarketSnapshot.colombia?.usdtCopRate || engine.state.referenceUsdtCopRate || 3500;

      // Refrescar cotizaciones cruzadas BTC/ETH/BNB cada 15s en segundo plano para mantener vivo el radar triangular
      if (now - this.lastCrossFetchAt >= 15_000 && engine.market.fetchBookTickers) {
        this.lastCrossFetchAt = now;
        engine.market
          .fetchBookTickers(CROSS_ARB_SYMBOLS)
          .then((books) => Object.assign(engine.lastMarketSnapshot.bookTickers, books))
          .catch(() => {});
      }

      // 1. Gear 3: Arbitraje Triangular Sub-Segundo
      if (now - this.lastArbCheckAt >= 2000) {
        this.lastArbCheckAt = now;
        const arb = evaluateLiveTriangularArb({
          bookTickers: engine.lastMarketSnapshot.bookTickers,
          feeRate,
          capitalUsdt: Math.max(10, engine.state.cashUsdt),
          usdtCopRate: rate,
          profile: this.profileId
        });
        this.arbMarket = arb;

        if (arb.actionableRoutes.length && this.canTrade() && !state.paused && engine.state.settings.mode === 'PAPER_PRO') {
          const top = arb.actionableRoutes[0];
          const coolUntil = this.arbRouteCooldowns.get(top.id) || 0;
          if (now >= coolUntil && engine.state.cashUsdt >= 10) {
            this.arbRouteCooldowns.set(top.id, now + FLASH.arb.cooldownMs);
            await engine.withOrderLock(() => this.bookPaperTriangularArb(top, feeRate, rate));
          }
        }
      }

      // 2. Gear 1 Vivo: Gatillo intra-vela de caída rápida sincronizada sin esperar 5 minutos
      if (now - this.lastLiveCheckAt >= 4000 && Object.keys(this.cachedCandles5m).length >= 6) {
        this.lastLiveCheckAt = now;
        const liveBucket = Math.floor(now / FLASH_CANDLE_MS) * FLASH_CANDLE_MS;
        const livePrices = {};
        for (const [sym, b] of Object.entries(engine.lastMarketSnapshot.bookTickers)) {
          if (b?.askPrice > 0) livePrices[sym] = b.askPrice;
        }
        const liveRebound = evaluateFlashRebound({
          candles5mBySymbol: this.cachedCandles5m,
          livePrices,
          btcBull: this.isBtcBullish(),
          allowShort: Boolean(engine.state.settings.allowShort) && !this.isSpotOnlyMode(),
          feeRate,
          profile: this.profileId
        });
        this.reboundMarket = { ...liveRebound, closedAt: now };

        if (
          liveRebound.triggered &&
          liveRebound.candidates.length &&
          this.canTrade() &&
          !state.paused &&
          state.lastWaveBucket !== liveBucket &&
          !engine.state.pendingBuy
        ) {
          await engine.withOrderLock(async () => {
            if (state.lastWaveBucket === liveBucket || state.paused || engine.state.pendingBuy) return;
            const opened = await this.executePlannedEntries(liveRebound.candidates);
            if (opened > 0) {
              state.lastWaveBucket = liveBucket;
              state.lastSignalAt = Date.now();
              await engine.persistState();
            }
          });
        }
      }
    } finally {
      this.liveTickBusy = false;
    }
  }

  async bookPaperTriangularArb(routeInfo, feeRate, rate) {
    const { engine, state } = this;
    if (engine.state.cashUsdt < 10) return;
    const summary = engine.computePortfolioSummary();
    if (!summary.riskStatus.tradingAllowed) return;

    const deployUsdt = Math.min(engine.state.cashUsdt * 0.85, 45);
    const totalFeesUsdt = deployUsdt * (1 - (1 - feeRate) ** 3);
    const netProfitUsdt = (deployUsdt * routeInfo.netProfitPct) / 100;
    if (!(netProfitUsdt > 0)) return;

    const netPnlCop = Math.round(netProfitUsdt * rate * 100) / 100;
    engine.state.cashUsdt += netProfitUsdt;
    engine.state.realizedPnlUsdt += netProfitUsdt;
    engine.state.totalFeesPaidUsdt += totalFeesUsdt;
    state.arbCapturesCount = (state.arbCapturesCount || 0) + 1;
    state.arbNetUsdt = Math.round(((state.arbNetUsdt || 0) + netProfitUsdt) * 10000) / 10000;
    state.lastSignalAt = Date.now();

    const nowIso = new Date().toISOString();
    const closedTrade = {
      id: `ARB-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      mode: engine.state.settings.mode,
      symbol: routeInfo.primarySymbol,
      side: 'ARB_3P',
      strategyId: FLASH_STRATEGY_ID,
      entryTime: nowIso,
      exitTime: nowIso,
      entryPrice: 1,
      exitPrice: Number((1 + routeInfo.netProfitPct / 100).toFixed(6)),
      quantity: Number(deployUsdt.toFixed(4)),
      tp1Hit: true,
      feesUsdt: Math.round(totalFeesUsdt * 10000) / 10000,
      netPnlUsdt: Math.round(netProfitUsdt * 10000) / 10000,
      netPnlCop,
      pnlPct: routeInfo.netProfitPct,
      exitType: 'TRIANGULAR_ARB_3LEG',
      reason: `Arbitraje triangular atómico (${routeInfo.route}) neto tras 3 comisiones.`
    };
    engine.state.closedTrades.push(closedTrade);
    engine.logEvent(
      'PROFIT',
      `[${closedTrade.mode}] Arbitraje 3 patas (${routeInfo.route}) capturado en milisegundos | Neto: +$${Math.round(netPnlCop).toLocaleString('es-CO')} COP (+${routeInfo.netProfitPct}%).`
    );
    await engine.persistState();
    engine.broadcastStreamEvent('trade', { type: 'CLOSE', trade: closedTrade, portfolio: engine.computePortfolioSummary() });
  }

  async executePlannedEntries(candidates) {
    const { engine } = this;
    const { mode, allowShort, riskGuards } = engine.state.settings;
    const freeUsdt = await engine.syncCash();
    const now = Date.now();
    const portfolio = engine.computePortfolioSummary();
    if (!portfolio.riskStatus.tradingAllowed) return 0;

    // Alinear límite global de posiciones con los 3 slots de Turbo Flash
    const maxAllowed = Math.max(riskGuards.maxOpenPositions || 2, FLASH.slots);
    if (engine.state.positions.length >= maxAllowed) return 0;

    const plan = planFlashEntries({
      candidates,
      openPositions: engine.state.positions,
      vetoedSymbols: this.vetoedSymbols(now),
      cooldowns: this.state.cooldowns || {},
      now,
      equityUsdt: portfolio.totalEquityUsdt,
      cashUsdt: Math.min(engine.state.cashUsdt, freeUsdt),
      maxOrderUsdt: engine.maxOrderUsdt(),
      allowShort: Boolean(allowShort),
      isSpotMode: this.isSpotOnlyMode(),
      profile: this.profileId
    });
    if (!plan.length) return 0;

    const books = await engine.market.fetchBookTickers(plan.map((p) => p.symbol)).catch(() => ({}));
    Object.assign(engine.lastMarketSnapshot.bookTickers, books);

    const prevMaxOpen = riskGuards.maxOpenPositions;
    if (prevMaxOpen < FLASH.slots) riskGuards.maxOpenPositions = FLASH.slots;

    let opened = 0;
    try {
      for (const item of plan) {
        if (engine.state.positions.length >= FLASH.slots) break;
        try {
          const pos = await engine.executeOpen({
            symbol: item.symbol,
            side: item.side,
            amountUsdt: item.usdt,
            strategyId: FLASH_STRATEGY_ID,
            tp1: item.tp1,
            tp2: item.tp2,
            stopLoss: item.stopLoss,
            trailAtrMult: item.trailAtrMult || 2.0,
            tp1Fraction: item.tp1Fraction,
            initialRiskDist: item.initialRiskDist || null,
            gear: item.gear,
            openedAt: now,
            exitAt: now + (item.maxHoldMs || FLASH.reboundMaxHoldMs),
            reason: item.reason,
            bookTickersOverride: engine.lastMarketSnapshot.bookTickers
          });
          if (pos) opened += 1;
        } catch (err) {
          if (err.unknownStatus) throw err;
          await engine.reportProblem(`flash-open-${item.symbol}`, `Turbo Flash: no se pudo abrir ${item.side} en ${item.symbol} (${err.message}).`);
        }
      }
    } finally {
      riskGuards.maxOpenPositions = prevMaxOpen;
    }

    if (opened > 0) await engine.persistState();
    return opened;
  }

  /**
   * En `PAPER_PRO`, si el computador estuvo suspendido durante varias velas de 5m, verifica honestamente
   * qué ocurrió en esas velas cerradas (Stop-Loss verificado SIEMPRE antes que TP1/TP2).
   */
  async settleMissedPaperCandles(candles5m, nowOpen) {
    const { engine } = this;
    for (const pos of [...this.positions]) {
      if (pos.mode !== 'PAPER_PRO' || !pos.openedAt) continue;
      const fromTs = pos.lastCheckedCandleTs || pos.openedAt;
      const closedBars = (candles5m[pos.symbol] || []).filter((c) => c.openTime >= fromTs && c.openTime < nowOpen);
      if (!closedBars.length) continue;
      pos.lastCheckedCandleTs = closedBars.at(-1).openTime + FLASH_CANDLE_MS;

      for (const bar of closedBars) {
        const isShort = pos.side === 'SHORT';
        const hitSl = isShort ? bar.high >= pos.stopLoss : bar.low <= pos.stopLoss;
        if (hitSl) {
          await engine.executeClose(pos.id, {
            exitType: pos.tp1Hit ? 'TRAILING_BE_PROFIT' : 'STOP_LOSS',
            reason: 'Stop alcanzado durante vela cerrada de 5m.',
            bookTickersOverride: { [pos.symbol]: { bidPrice: pos.stopLoss, askPrice: pos.stopLoss } }
          });
          break;
        }
        const hitTp2 = pos.tp2 && (isShort ? bar.low <= pos.tp2 : bar.high >= pos.tp2);
        if (hitTp2) {
          await engine.executeClose(pos.id, {
            exitType: 'TAKE_PROFIT_2',
            reason: 'Objetivo TP2 alcanzado durante vela cerrada de 5m.',
            bookTickersOverride: { [pos.symbol]: { bidPrice: pos.tp2, askPrice: pos.tp2 } }
          });
          break;
        }
        const hitTp1 = !pos.tp1Hit && pos.tp1 && (isShort ? bar.low <= pos.tp1 : bar.high >= pos.tp1);
        if (hitTp1) {
          await engine.harvestPartialTp1(pos, pos.tp1);
          if (!engine.state.positions.includes(pos)) break;
        }
      }
    }
  }

  async runFear100Stress() {
    if (Object.keys(this.cachedCandles5m).length < 6 && this.engine.market.fetchRecentCandles) {
      const coins = await this.refreshCoins();
      this.cachedCandles5m = await this.engine.market.fetchRecentCandles(coins).catch(() => ({}));
    }
    const rate = this.engine.lastMarketSnapshot.colombia?.usdtCopRate || this.engine.state.referenceUsdtCopRate || 3400;
    return simulateFear100Scenario({
      candles5mBySymbol: this.cachedCandles5m,
      capitalCop: this.engine.state.initialCapitalCop || 150000,
      usdtCopRate: rate,
      feeRate: this.engine.getFeeRate()
    });
  }

  async closeExpiredPositions(now = Date.now()) {
    const expired = this.positions.filter((p) => p.exitAt && now >= p.exitAt && !p.pendingSell);
    if (!expired.length) return;
    const books = await this.engine.market.fetchBookTickers(expired.map((p) => p.symbol)).catch(() => ({}));
    Object.assign(this.engine.lastMarketSnapshot.bookTickers, books);
    await this.engine.closeEach(expired, {
      exitType: 'FLASH_TIME',
      reason: 'Tiempo máximo de rotación rápida cumplido: libera capital para la siguiente señal.',
      bookTickersOverride: this.engine.lastMarketSnapshot.bookTickers
    });
  }

  async refreshCoins() {
    const { state } = this;
    const month = new Date().toISOString().slice(0, 7);
    if (state.coins?.month !== month || !state.coins?.symbols?.length) {
      try {
        const volumes = this.engine.market.fetchVolumes30d
          ? await this.engine.market.fetchVolumes30d(Date.parse(`${month}-01`))
          : {};
        const symbols = pickCoins(volumes, FLASH.coins);
        if (!symbols.length) {
          state.coins = { month, symbols: [...TRACKED_SYMBOLS.filter((s) => s !== 'PAXGUSDT'), ...TIER1_RADAR_GEMS] };
        } else {
          state.coins = { month, symbols };
        }
      } catch (err) {
        if (!state.coins?.symbols?.length) {
          state.coins = { month, symbols: [...TRACKED_SYMBOLS.filter((s) => s !== 'PAXGUSDT'), ...TIER1_RADAR_GEMS] };
        }
      }
    }
    return state.coins.symbols;
  }

  async checkCash() {
    const { engine } = this;
    const { missing } = await engine.readSpotCash();
    if (missing < 1) engine.reportedProblems.delete('flash-cash');
    else {
      await engine.reportProblem(
        'flash-cash',
        `Turbo Flash: faltan $${missing.toFixed(2)} USDT en tu billetera Spot frente a la cartera registrada.`
      );
    }
  }

  onClose(pos, exitType) {
    const now = Date.now();
    this.state.cooldowns = this.state.cooldowns || {};
    if (exitType === 'STOP_LOSS') {
      this.state.vetoes[pos.symbol] = now + FLASH.vetoStopMs;
      this.state.cooldowns[pos.symbol] = now + FLASH.lossCooldownMs;
    } else if (exitType === 'MANUAL' || exitType === 'EXTERNAL') {
      this.state.vetoes[pos.symbol] = now + FLASH.manualVetoMs;
    } else {
      this.state.cooldowns[pos.symbol] = now + FLASH.winCooldownMs;
    }
  }

  vetoedSymbols(now = Date.now()) {
    return Object.keys(this.state.vetoes || {}).filter((s) => this.state.vetoes[s] > now);
  }

  recomputeCachedStatus() {
    const feeRate = this.engine.getFeeRate();
    const rate = this.engine.lastMarketSnapshot.colombia?.usdtCopRate || this.engine.state.referenceUsdtCopRate || 3500;
    if (Object.keys(this.cachedCandles5m).length >= 4) {
      const livePrices = {};
      for (const [sym, b] of Object.entries(this.engine.lastMarketSnapshot.bookTickers)) {
        if (b?.askPrice > 0) livePrices[sym] = b.askPrice;
      }
      this.reboundMarket = {
        ...evaluateFlashRebound({
          candles5mBySymbol: this.cachedCandles5m,
          livePrices: Object.keys(livePrices).length ? livePrices : null,
          btcBull: this.isBtcBullish(),
          allowShort: Boolean(this.engine.state.settings.allowShort) && !this.isSpotOnlyMode(),
          feeRate,
          profile: this.profileId
        }),
        closedAt: Date.now()
      };
    }
    this.arbMarket = evaluateLiveTriangularArb({
      bookTickers: this.engine.lastMarketSnapshot.bookTickers,
      feeRate,
      capitalUsdt: Math.max(10, this.engine.state.cashUsdt),
      usdtCopRate: rate,
      profile: this.profileId
    });
  }

  status() {
    const prof = this.profile;
    return {
      enabled: this.isEnabled(),
      profile: prof.id,
      profileLabel: prof.label,
      profileShortLabel: prof.shortLabel,
      slotSharePct: Math.round(prof.slotShare * 100),
      profilesCatalog: Object.values(FLASH_PROFILES).map(
        ({ id, label, shortLabel, slotShare, slots, defaultMaxDdPct, simulationOnly }) => ({
          id,
          label,
          shortLabel,
          slotSharePct: Math.round(slotShare * 100),
          slots,
          defaultMaxDdPct,
          simulationOnly: Boolean(simulationOnly)
        })
      ),
      canTrade: this.canTrade(),
      isSpotOnly: this.isSpotOnlyMode(),
      allowShort: Boolean(this.engine.state.settings.allowShort) && !this.isSpotOnlyMode(),
      paused: this.state.paused,
      problem: this.engine.reportedProblems.get('flash') || this.engine.reportedProblems.get('flash-cash') || null,
      coins: this.state.coins?.symbols?.length || 0,
      trackedSymbols: this.state.coins?.symbols || [],
      lastSignalAt: this.state.lastSignalAt,
      arbCapturesCount: this.state.arbCapturesCount || 0,
      arbNetUsdt: this.state.arbNetUsdt || 0,
      vetoes: this.vetoedSymbols(),
      maxDrawdownPct: this.maxDrawdownPct,
      reboundGear: this.reboundMarket,
      sniperGear: this.sniperMarket
        ? {
            ready: this.sniperMarket.ready,
            regime: this.sniperMarket.regime,
            btcChop14: this.sniperMarket.btcChop14,
            bullCount: this.sniperMarket.bullCount,
            bearCount: this.sniperMarket.bearCount,
            totalCoins: this.sniperMarket.totalCoins,
            leaders: this.sniperMarket.leaders,
            laggards: this.sniperMarket.laggards,
            activeSignals: this.sniperMarket.candidates?.length || 0,
            topCandidates: (this.sniperMarket.candidates || []).slice(0, 3)
          }
        : null,
      arbGear: this.arbMarket
        ? {
            totalScanned: this.arbMarket.totalScanned,
            actionableCount: this.arbMarket.actionableCount,
            bestRoute: this.arbMarket.bestRoute
          }
        : null
    };
  }
}
