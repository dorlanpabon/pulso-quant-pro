/**
 * Lleva el rebote de pánico (rebound.js) a la cartera: con cada vela de 5 minutos cerrada primero vende lo que toca y
 * después compra, si todo el mercado se desplomó. Es la misma lógica en simulación y en Binance.
 */

import { CANDLE_MS, REBOUND, REBOUND_STRATEGY_ID, evaluatePanic, exitReason, pickCoins, planPurchases, reboundTarget } from './rebound.js';
import { StrategyTrader } from './strategy-trader.js';

const BUY_MARGIN = 1.01; // la orden va por cantidad: deja aire por si el precio rebota antes de ejecutarse
const MANUAL_VETO_MS = 86_400_000;
const EXIT_REASONS = {
  STOP_LOSS: `Cayó ${REBOUND.stopPct}% desde la compra.`,
  REBOUND_TARGET: 'Recuperó la mitad de la caída.',
  REBOUND_TIME: 'Pasaron 4 horas sin recuperar la mitad de la caída.'
};

const stopPriceOf = (entryPrice) => entryPrice * (1 - REBOUND.stopPct / 100);

export function createReboundState() {
  return { paused: null, lastCandle: 0, lastPanicAt: null, coins: null, vetoes: {} };
}

export class ReboundTrader extends StrategyTrader {
  constructor(engine) {
    super(engine, {
      strategyId: REBOUND_STRATEGY_ID,
      stateKey: 'rebound',
      drawdownKey: 'reboundMaxDrawdownPct',
      label: 'Rebote de pánico',
      tag: 'REBOUND',
      icon: '⚡',
      resumeNote: 'reanudado. Comprará en la próxima caída del mercado.'
    });
    this.market = null;
  }

  /** Atiende la última vela cerrada. Devuelve false si todavía no hay una nueva; repetirlo no compra dos veces. */
  async run() {
    const { market } = this.engine;
    const coins = await this.refreshCoins();
    const candles = await market.fetchRecentCandles([...new Set([...coins, ...this.positions.map((p) => p.symbol)])]);
    const now = Math.max(0, ...Object.values(candles).map((list) => list.at(-1)?.openTime || 0)); // apertura de la vela en curso
    if (!now) throw new Error('no llegan los precios de Binance; lo intenta otra vez cada 15 segundos.');
    return this.engine.withOrderLock(() => this.decide(coins, candles, now));
  }

  async decide(coins, candles, now) {
    const { engine, state } = this;
    const unsettled = await engine.settlePendingBuy().then(() => null, (err) => err);
    const candle = now - CANDLE_MS;
    const isNew = candle > state.lastCandle;
    let unsold = [];
    const byCoin = Object.fromEntries(coins.map((symbol) => [symbol, candles[symbol] || []]));
    const { panic, windows, candidates } = evaluatePanic(byCoin, candle, engine.trend.signal?.targetFraction);
    this.market = { panic, windows, closedAt: now };
    if (panic) state.lastPanicAt = now;

    if (this.canTrade()) {
      await engine.syncPositions();
      await this.refreshPrices();
      unsold = await this.sell(candles, now);
      await this.checkBrake();
      if (state.paused) await this.closePaused();
      else if (isNew && panic && !unsettled) await this.buy(candidates, now); // sin saber qué pasó con la compra anterior no hace otra
      else if (!unsettled) await this.checkCash();
    }
    if (unsettled) throw unsettled;
    if (windows.every((w) => w.marketPct === null)) throw new Error('faltan las velas de la mayoría de las monedas.');
    if (isNew) {
      state.lastCandle = candle;
      await engine.persistState();
    }
    if (unsold.length) throw new Error(`no se pudo vender ${unsold.join(', ')}.`);
    return isNew;
  }

  /** Las monedas se eligen una vez al mes, como en la prueba. Si fallan los datos siguen las del mes anterior. */
  async refreshCoins() {
    const { state } = this;
    const month = new Date().toISOString().slice(0, 7);
    if (state.coins?.month !== month) {
      try {
        const symbols = pickCoins(await this.engine.market.fetchVolumes30d(Date.parse(`${month}-01`)));
        if (!symbols.length) throw new Error('Binance no devolvió el volumen de las monedas.');
        state.coins = { month, symbols };
      } catch (err) {
        if (!state.coins) throw err;
      }
    }
    return state.coins.symbols;
  }

  /** Precio actual de lo comprado: casi ninguna de estas monedas llega por el tiempo real del panel. */
  async refreshPrices() {
    const symbols = this.positions.map((p) => p.symbol);
    if (symbols.length) Object.assign(this.engine.lastMarketSnapshot.bookTickers, await this.engine.market.fetchBookTickers(symbols));
  }

  async sell(candles, now) {
    const { engine } = this;
    const failed = [];
    for (const pos of this.positions) {
      const closed = (candles[pos.symbol] || []).filter((c) => c.openTime >= pos.openedAt && c.openTime < now); // desde la compra
      const last = closed.at(-1);
      // En simulación no hay un stop en Binance que venda solo: se busca en las velas
      const atStop = pos.mode === 'PAPER_PRO' && closed.find((c) => c.low <= pos.stopLoss);
      const exitType = atStop ? 'STOP_LOSS' : exitReason(pos, last?.openTime === now - CANDLE_MS ? last : null, now);
      if (!exitType) continue;
      const book = atStop ? { bidPrice: atStop.low } : engine.lastMarketSnapshot.bookTickers[pos.symbol];
      const result = await engine.closeEach([pos], { exitType, reason: EXIT_REASONS[exitType], bookTickersOverride: { [pos.symbol]: book } });
      failed.push(...result.failed);
    }
    return failed;
  }

  /** Si Binance dejó de aceptar la llave (falla al leer) o faltan USDT, se sabe ya y no en la próxima caída. */
  async checkCash() {
    const { engine } = this;
    const { missing } = await engine.readSpotCash();
    if (missing < 1) engine.reportedProblems.delete('cash');
    else await engine.reportProblem('cash', `Rebote de pánico: faltan $${missing.toFixed(2)} USDT en tu billetera Spot. Si no vuelven antes de la próxima compra, el bot sigue con los que queden.`);
  }

  async buy(candidates, now) {
    const { engine, state } = this;
    const { mode } = engine.state.settings;
    const freeUsdt = await engine.syncCash();
    const plan = planPurchases({
      candidates,
      heldSymbols: engine.state.positions.map((p) => p.symbol),
      vetoedSymbols: this.vetoedSymbols(now),
      equityUsdt: engine.computePortfolioSummary().totalEquityUsdt,
      cashUsdt: Math.min(engine.state.cashUsdt, freeUsdt),
      maxOrderUsdt: engine.maxOrderUsdt()
    });
    if (!plan.length) return;
    const books = await engine.market.fetchBookTickers(plan.map((p) => p.symbol));
    Object.assign(engine.lastMarketSnapshot.bookTickers, books);
    state.lastCandle = now - CANDLE_MS; // esta vela no se repite: tras un corte no compra dos veces
    for (const { symbol, usdt, high, dropPct } of plan) {
      const price = books[symbol]?.askPrice;
      const order = { symbol, strategyId: REBOUND_STRATEGY_ID, mode, high, openedAt: now, reason: `Cayó ${Math.abs(dropPct).toFixed(1)}% con todo el mercado.` };
      try {
        if (!(price > 0)) throw new Error('sin precio');
        if (mode === 'PAPER_PRO') {
          const commissionUsdt = usdt * engine.getFeeRate();
          await this.bookBuy({ avgFillPrice: price, netQty: (usdt - commissionUsdt) / price, costUsdt: usdt, commissionUsdt }, order);
        } else {
          await engine.buyOnSpot(order, { quantity: usdt / (price * BUY_MARGIN), price, stopPrice: stopPriceOf(price) });
        }
      } catch (err) {
        if (err.unknownStatus) throw err; // hasta saber qué pasó con esta compra no hace otra
        await engine.reportProblem(`buy-${symbol}`, `Rebote de pánico: no se pudo comprar ${symbol} (${err.message}).`);
      }
    }
  }

  async bookBuy({ avgFillPrice, netQty, costUsdt, commissionUsdt }, { symbol, mode, high, openedAt, reason }) {
    const { engine } = this;
    const { state } = engine;
    const pos = {
      id: `POS-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      symbol,
      side: 'LONG',
      mode,
      strategyId: REBOUND_STRATEGY_ID,
      entryTime: new Date().toISOString(),
      openedAt, // apertura de la vela en la que compró: desde aquí cuentan las 4 horas
      exitAt: openedAt + REBOUND.maxHoldMs,
      firstEntryPrice: avgFillPrice,
      avgEntryPrice: avgFillPrice,
      lastPrice: avgFillPrice,
      highestPrice: avgFillPrice,
      quantity: Math.round(netQty * 1e8) / 1e8,
      initialCostBasisUsdt: costUsdt,
      costBasisUsdt: costUsdt,
      partialRealizedUsdt: 0,
      feesUsdt: commissionUsdt,
      target: reboundTarget({ entryPrice: avgFillPrice, high }),
      tp1: null,
      tp2: null,
      tp1Hit: false,
      stopLoss: stopPriceOf(avgFillPrice),
      exchangeStopOrderId: null,
      stopPending: mode !== 'PAPER_PRO',
      reason
    };
    state.pendingBuy = null; // desde aquí nada espera: la orden pendiente se cambia por la posición de una vez
    state.positions.push(pos);
    state.cashUsdt -= costUsdt;
    state.totalFeesPaidUsdt += commissionUsdt;
    await engine.protectPosition(pos);
    await this.announce(`compró $${costUsdt.toFixed(2)} de ${symbol.replace('USDT', '')} a $${Number(avgFillPrice.toPrecision(6))}. ${reason}`);
  }

  /** Una moneda que tocó el stop puede estar quebrando; la que vendió la persona no se le vuelve a comprar enseguida. */
  onClose({ symbol }, exitType) {
    const vetoMs = { STOP_LOSS: REBOUND.vetoMs, MANUAL: MANUAL_VETO_MS, EXTERNAL: MANUAL_VETO_MS }[exitType];
    if (vetoMs) this.state.vetoes[symbol] = Date.now() + vetoMs;
  }

  vetoedSymbols(now = Date.now()) {
    return Object.keys(this.state.vetoes).filter((symbol) => this.state.vetoes[symbol] > now);
  }

  status() {
    return {
      enabled: this.isEnabled(),
      canTrade: this.canTrade(),
      paused: this.state.paused,
      problem: this.engine.reportedProblems.get('rebound') || this.engine.reportedProblems.get('cash') || null,
      ...this.market, // panic, windows y closedAt de la última vela
      coins: this.state.coins?.symbols.length || 0,
      lastPanicAt: this.state.lastPanicAt,
      vetoes: this.vetoedSymbols(),
      maxDrawdownPct: this.maxDrawdownPct
    };
  }
}
