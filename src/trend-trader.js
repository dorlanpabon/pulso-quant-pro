/**
 * Lleva la regla de tendencia BTC (trend.js) a la cartera: decide una vez por vela diaria cerrada, compra o vende
 * lo necesario y deja un stop de emergencia en Binance. Es la misma lógica en simulación, Testnet y dinero real.
 */

import { MIN_POSITION_USDT, TREND_STOP_PCT, TREND_STRATEGY_ID, TREND_SYMBOL, evaluateTrend, planTrendRebalance, simulateTrend } from './trend.js';
import { BINANCE_MIN_NOTIONAL_USDT } from './fees.js';
import { StrategyTrader } from './strategy-trader.js';

const HISTORY_DAYS = 260;
const AUDIT_PAGES = 4; // 4.000 días: todo el historial de BTC en Binance
const AUDIT_SLIPPAGE = 0.0005;
const BUY_MARGIN = 1.002; // la orden va por cantidad: deja aire por si el precio sube antes de ejecutarse

export function createTrendState() {
  return { paused: null, lastCloseTime: null, dustQty: 0 };
}

export class TrendTrader extends StrategyTrader {
  constructor(engine) {
    super(engine, {
      strategyId: TREND_STRATEGY_ID,
      stateKey: 'trend',
      drawdownKey: 'trendMaxDrawdownPct',
      label: 'Tendencia BTC',
      tag: 'TREND',
      icon: '📈',
      resumeNote: 'reanudada. Actuará con el último cierre diario de BTC.'
    });
    this.signal = null;
    this.audit = null;
  }

  get position() {
    return this.positions[0];
  }

  /** Un ciclo completo. Se llama en cada escaneo, pero solo opera con una vela diaria cerrada que no haya atendido. */
  async run() {
    const { market } = this.engine;
    this.signal = evaluateTrend(await market.fetchKlines(TREND_SYMBOL, '1d', HISTORY_DAYS));
    if (!this.canTrade() || this.position?.pendingSell) return;

    const book = (await market.fetchBookTickers([TREND_SYMBOL]))[TREND_SYMBOL];
    if (!(book?.bidPrice > 0) || !(book?.askPrice > 0)) throw new Error('sin precio de BTC.');
    this.engine.lastMarketSnapshot.bookTickers[TREND_SYMBOL] = book;
    await this.checkBrake();
    if (this.state.paused) return this.closePaused();
    if (this.signal.ready && this.signal.closeTime !== this.state.lastCloseTime) await this.rebalance(book);
  }

  async rebalance(book) {
    const { engine, signal } = this;
    const heldUsdt = (this.position?.quantity || 0) * book.bidPrice;
    const freeUsdt = await engine.syncCash();
    const plan = planTrendRebalance({ targetFraction: signal.targetFraction, cashUsdt: engine.state.cashUsdt, heldUsdt });
    const reason = `BTC cerró en $${signal.close} y supera ${signal.averages.filter((a) => a.above).length} de ${signal.averages.length} medias.`;

    try {
      if (plan?.side === 'BUY') {
        const usdt = Math.min(plan.usdt, engine.maxOrderUsdt(), freeUsdt);
        if (heldUsdt + usdt >= MIN_POSITION_USDT) await this.buy(usdt, book.askPrice, reason);
        else await this.announce(`no operó hoy. Solo puede comprar $${usdt.toFixed(2)} y con menos de $${MIN_POSITION_USDT} su stop no llegaría al mínimo de Binance: revisa tu máximo por orden y tu USDT libre.`);
      }
      if (plan?.side === 'SELL') await this.reduce(plan.usdt / book.bidPrice, book.bidPrice, reason);
      if (plan?.side === 'SELL_ALL') await this.exit(book, 'TREND_EXIT', reason);
    } catch (err) {
      if (!err.tooSmall) throw err;
      await this.announce(`no operó hoy. ${err.message}`);
    } finally {
      // Con una orden sin confirmar no se sabe cuánto BTC hay: el stop se mueve cuando se aclare
      if (this.position && !this.position.pendingSell && !engine.state.pendingBuy) await this.moveStop();
    }
    this.state.lastCloseTime = signal.closeTime;
    await engine.persistState();
  }

  /** Stop de emergencia bajo el último cierre. Si en Binance ya está así, no lo toca. */
  async moveStop() {
    const { engine, position, signal } = this;
    const stopLoss = Math.round(signal.close * (100 - TREND_STOP_PCT)) / 100;
    if (position.stopLoss === stopLoss && !position.stopPending) return;
    position.stopLoss = stopLoss;
    await engine.protectPosition(position);
  }

  async buy(usdt, price, reason) {
    const { engine } = this;
    const { mode } = engine.state.settings;
    const quantity = usdt / (price * BUY_MARGIN);
    const order = { symbol: TREND_SYMBOL, strategyId: TREND_STRATEGY_ID, mode, reason };
    if (mode !== 'PAPER_PRO') return engine.buyOnSpot(order, { quantity, price });
    const commissionUsdt = quantity * price * engine.getFeeRate();
    const fill = { avgFillPrice: price, netQty: quantity - commissionUsdt / price, costUsdt: quantity * price, commissionUsdt };
    return this.bookBuy(fill, order);
  }

  async bookBuy(fill, { mode, reason }) {
    const { engine } = this;
    const { state } = engine;
    const spareQty = await this.spareBtc(fill, mode);
    state.pendingBuy = null; // desde aquí nada espera: la orden pendiente se cambia por la posición de una vez
    let pos = this.position;
    if (!pos) {
      pos = {
        id: `POS-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        symbol: TREND_SYMBOL,
        side: 'LONG',
        mode,
        strategyId: TREND_STRATEGY_ID,
        entryTime: new Date().toISOString(),
        firstEntryPrice: fill.avgFillPrice,
        avgEntryPrice: 0,
        highestPrice: 0,
        quantity: 0,
        initialCostBasisUsdt: 0,
        costBasisUsdt: 0,
        partialRealizedUsdt: 0,
        feesUsdt: 0,
        tp1: null,
        tp2: null,
        tp1Hit: false,
        stopLoss: fill.avgFillPrice * (1 - TREND_STOP_PCT / 100),
        exchangeStopOrderId: null
      };
      state.positions.push(pos);
    }
    const quantity = pos.quantity + fill.netQty;
    pos.avgEntryPrice = (pos.avgEntryPrice * pos.quantity + fill.avgFillPrice * fill.netQty) / quantity;
    pos.quantity = Math.round((quantity + spareQty) * 1e8) / 1e8;
    pos.costBasisUsdt += fill.costUsdt;
    pos.initialCostBasisUsdt = Math.max(pos.initialCostBasisUsdt, pos.costBasisUsdt); // lo máximo invertido en el ciclo
    pos.feesUsdt += fill.commissionUsdt;
    pos.lastPrice = fill.avgFillPrice;
    pos.highestPrice = Math.max(pos.highestPrice, fill.avgFillPrice);
    pos.stopPending = mode !== 'PAPER_PRO';
    pos.reason = reason;
    this.state.dustQty = 0;
    state.cashUsdt -= fill.costUsdt;
    state.totalFeesPaidUsdt += fill.commissionUsdt;
    await this.announce(`compró $${fill.costUsdt.toFixed(2)} de BTC a $${Math.round(fill.avgFillPrice)}. ${reason}`);
  }

  /** Resto de BTC de ventas anteriores que todavía está en la cuenta (la persona pudo haberlo convertido). */
  async spareBtc(fill, mode) {
    const { dustQty } = this.state;
    if (!dustQty || mode === 'PAPER_PRO') return dustQty;
    const { engine } = this;
    const { free } = await engine.market.fetchSpotBalance({ ...engine.exchangeAuth(mode), asset: 'BTC' }).catch(() => ({ free: 0 }));
    return Math.max(0, Math.min(dustQty, free - fill.netQty));
  }

  async reduce(quantity, price, reason) {
    const { engine, position } = this;
    if (position.mode === 'PAPER_PRO') {
      engine.applySale(position, { quantity, price, fee: quantity * price * engine.getFeeRate() });
    } else if (await engine.sellOnSpot(position, { quantity, price, exitType: 'TREND_EXIT', reason })) {
      return;
    }
    await this.announce(`vendió $${(quantity * price).toFixed(2)} de BTC a $${Math.round(price)}. ${reason}`);
  }

  exit(book, exitType, reason) {
    return this.engine.executeClose(this.position.id, { exitType, reason, bookTickersOverride: { [TREND_SYMBOL]: book } });
  }

  async resume() {
    this.state.lastCloseTime = null; // vuelve a decidir con el último cierre
    await super.resume();
  }

  /** Resultado histórico de la misma regla con los datos y costos de Binance; se recalcula una vez por vela diaria. */
  async refreshAudit() {
    const { market, state } = this.engine;
    if (!market.fetchPaginatedKlines || !this.signal?.ready || this.audit?.closeTime === this.signal.closeTime) return;
    const result = simulateTrend({
      candles: await market.fetchPaginatedKlines(TREND_SYMBOL, '1d', AUDIT_PAGES),
      capitalUsdt: Math.max(state.initialCapitalUsdt, BINANCE_MIN_NOTIONAL_USDT * 4),
      feeRate: this.engine.getFeeRate(),
      slippageRate: AUDIT_SLIPPAGE
    });
    if (result) this.audit = { ...result, closeTime: this.signal.closeTime };
  }

  status() {
    const { totalEquityUsdt, openPositions, closedTrades } = this.engine.computePortfolioSummary();
    const heldUsdt = openPositions.find((p) => p.id === this.position?.id)?.netValueUsdt || 0;
    const lastTrade = closedTrades.find((trade) => trade.strategyId === TREND_STRATEGY_ID);
    return {
      enabled: this.isEnabled(),
      canTrade: this.canTrade(),
      signal: this.signal,
      paused: this.state.paused,
      // El stop vendió después del último cierre: todo sigue en USDT hasta la próxima decisión, aunque la regla pida BTC
      stoppedOut: !this.position && lastTrade?.exitType === 'STOP_LOSS' && Date.parse(lastTrade.exitTime) > this.signal?.closeTime,
      btcPct: totalEquityUsdt > 0 ? Math.round((heldUsdt / totalEquityUsdt) * 100) : 0,
      problem: this.engine.reportedProblems.get('trend') || null,
      stopPct: TREND_STOP_PCT,
      maxDrawdownPct: this.maxDrawdownPct,
      audit: this.audit
    };
  }
}
