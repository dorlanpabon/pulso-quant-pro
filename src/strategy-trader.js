/** Lo que comparten las estrategias automáticas: en qué modos operan, la pausa, el freno por caída y los avisos. */

const MODE_LABELS = { PAPER_PRO: 'simulación', TESTNET_SPOT: 'Testnet', LIVE_SPOT: 'dinero real' };

export class StrategyTrader {
  /** `stateKey`: dónde guarda lo suyo en la cartera. `drawdownKey`: su límite en riskGuards. `tag`: prefijo de sus eventos y salidas. */
  constructor(engine, { strategyId, stateKey, drawdownKey, label, tag, icon, resumeNote }) {
    this.engine = engine;
    this.config = { strategyId, stateKey, drawdownKey, label, tag, icon, resumeNote };
  }

  get state() {
    return this.engine.state[this.config.stateKey];
  }

  get positions() {
    return this.engine.state.positions.filter((p) => p.strategyId === this.config.strategyId);
  }

  get maxDrawdownPct() {
    return this.engine.state.settings.riskGuards[this.config.drawdownKey];
  }

  isEnabled() {
    return this.engine.state.settings.strategyEngine === this.config.strategyId;
  }

  canTrade() {
    const { mode, autoPaperExecute } = this.engine.state.settings;
    if (!this.isEnabled()) return false;
    return mode === 'PAPER_PRO' ? autoPaperExecute : ['TESTNET_SPOT', 'LIVE_SPOT'].includes(mode);
  }

  async checkBrake() {
    if (this.state.paused) return;
    const { drawdownPct } = this.engine.computePortfolioSummary();
    if (drawdownPct >= this.maxDrawdownPct) {
      await this.pause(`la cartera cayó ${drawdownPct.toFixed(1)}% desde su máximo (límite ${this.maxDrawdownPct}%)`, { sellAll: true });
    }
  }

  /** En pausa la estrategia sale a USDT. Si la pausó el freno de pérdida, también vende una vez lo comprado a mano. */
  async closePaused() {
    const { engine, config } = this;
    const { reason, sellAll } = this.state.paused;
    const positions = engine.state.positions.filter((p) => sellAll || p.strategyId === config.strategyId);
    const { failed } = await engine.closeEach(positions, { exitType: `${config.tag}_PAUSE`, reason: `${config.label} en pausa: ${reason}.` });
    if (failed.length) throw new Error(`no se pudo vender ${failed.join(', ')}.`);
    this.state.paused.sellAll = false;
  }

  /** En pausa todo queda en USDT hasta que la persona lo reanude. */
  async pause(reason, { sellAll = false } = {}) {
    if (this.state.paused) return; // el primer motivo es el que cuenta
    this.state.paused = { at: new Date().toISOString(), reason, sellAll };
    await this.announce(`en pausa: ${reason}. No volverá a comprar hasta que pulses «Reanudar» en el panel.`);
  }

  async resume() {
    const { engine } = this;
    await engine.settlePendingBuy();
    await engine.syncCash();
    engine.state.peakEquityUsdt = engine.computePortfolioSummary().totalEquityUsdt;
    this.state.paused = null;
    await this.announce(this.config.resumeNote);
  }

  async announce(text) {
    const { engine } = this;
    const { label, tag, icon } = this.config;
    const mode = MODE_LABELS[engine.state.settings.mode];
    engine.logEvent(tag, `${label} (${mode}) ${text}`);
    await engine.persistState();
    engine.broadcastStreamEvent('trade', { type: 'STRATEGY', message: `${label} ${text}`, portfolio: engine.computePortfolioSummary() });
    engine.sendTelegramAlert(`${icon} *${label}* (${mode}) ${text}`);
  }
}
