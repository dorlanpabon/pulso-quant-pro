/**
 * BINANCE REALTIME WEBSOCKET HUB (Node v24 WebSocket Nativo)
 * Recibe ticks sub-segundo de @bookTicker y velas en vivo @kline_5m/15m/30m/1h
 * para los 8 activos + USDTCOP, con reconexión automática exponencial y watchdog.
 */

import { ALL_AUTONOMOUS_SYMBOLS, TIMEFRAMES } from './binance.js';
import { FLASH_TRIANGULAR_ROUTES } from './flash.js';

const DEFAULT_BOOK_ONLY_SYMBOLS = FLASH_TRIANGULAR_ROUTES.map((r) => r.cross);

export class BinanceRealtimeHub {
  constructor({
    symbols = ALL_AUTONOMOUS_SYMBOLS,
    bookOnlySymbols = DEFAULT_BOOK_ONLY_SYMBOLS,
    timeframes = TIMEFRAMES,
    onBookTick,
    onKline
  } = {}) {
    this.symbols = symbols;
    this.bookOnlySymbols = new Set(bookOnlySymbols.filter((s) => !symbols.includes(s)));
    this.timeframes = timeframes;
    this.onBookTick = onBookTick || (() => {});
    this.onKline = onKline || (() => {});

    this.ws = null;
    this.stopped = false;
    this.connected = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.watchdogTimer = null;

    this.ticksReceived = 0;
    this.ticksWindowCount = 0;
    this.ticksPerSecond = 0;
    this.lastTickAt = null;
    this.tpsTimer = null;
  }

  buildStreamUrl() {
    const streams = [];
    for (const sym of this.symbols) {
      const lower = sym.toLowerCase();
      streams.push(`${lower}@bookTicker`);
      for (const tf of this.timeframes) {
        streams.push(`${lower}@kline_${tf}`);
      }
    }
    for (const sym of this.bookOnlySymbols) {
      streams.push(`${sym.toLowerCase()}@bookTicker`);
    }
    streams.push('usdtcop@bookTicker');
    return `wss://stream.binance.com:9443/stream?streams=${streams.join('/')}`;
  }

  addBookSymbols(extraSymbols = []) {
    let added = false;
    for (const sym of extraSymbols) {
      if (!sym || this.symbols.includes(sym) || this.bookOnlySymbols.has(sym)) continue;
      this.bookOnlySymbols.add(sym);
      added = true;
    }
    if (added && !this.stopped && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.close(); // reconecta automáticamente con los nuevos pares @bookTicker incluidos
      } catch {
        // noop
      }
    }
    return added;
  }

  start() {
    this.stopped = false;
    if (!this.tpsTimer) {
      this.tpsTimer = setInterval(() => {
        this.ticksPerSecond = this.ticksWindowCount;
        this.ticksWindowCount = 0;
      }, 1000);
      this.tpsTimer.unref();
    }
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    if (typeof WebSocket === 'undefined') return;

    const url = this.buildStreamUrl();
    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws.addEventListener('open', () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      this.resetWatchdog();
    });

    this.ws.addEventListener('message', (event) => {
      this.resetWatchdog();
      let parsed;
      try {
        parsed = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }

      const stream = parsed.stream || '';
      const data = parsed.data;
      if (!data) return;

      this.ticksReceived += 1;
      this.ticksWindowCount += 1;
      this.lastTickAt = Date.now();

      if (stream.endsWith('@bookTicker')) {
        const bidPrice = Number(data.b);
        const bidQty = Number(data.B);
        const askPrice = Number(data.a);
        const askQty = Number(data.A);
        const qtySum = bidQty + askQty;
        this.onBookTick(data.s, {
          symbol: data.s,
          bidPrice,
          bidQty,
          askPrice,
          askQty,
          orderbookImbalance: qtySum > 0 ? Math.round(((bidQty - askQty) / qtySum) * 10000) / 10000 : 0,
          spreadPct: askPrice > 0 ? Math.round(((askPrice - bidPrice) / askPrice) * 10000) / 10000 : 0,
          ts: this.lastTickAt
        });
      } else if (stream.includes('@kline_') && data.k) {
        const k = data.k;
        const volume = Number(k.v) || 0;
        const takerBuyVolume = Number(k.V) || 0;
        this.onKline(
          k.s,
          k.i,
          {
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
          },
          Boolean(k.x)
        );
      }
    });

    this.ws.addEventListener('close', () => {
      this.connected = false;
      this.clearWatchdog();
      if (!this.stopped) this.scheduleReconnect();
    });

    this.ws.addEventListener('error', () => {
      this.connected = false;
    });
  }

  resetWatchdog() {
    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.close();
        } catch {
          // noop
        }
      }
    }, 25000);
    this.watchdogTimer.unref();
  }

  clearWatchdog() {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(12000, 1500 * 2 ** Math.min(3, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  getStatus() {
    return {
      connected: this.connected,
      ticksReceived: this.ticksReceived,
      ticksPerSecond: this.ticksPerSecond,
      lastTickAt: this.lastTickAt ? new Date(this.lastTickAt).toISOString() : null,
      reconnectAttempts: this.reconnectAttempts
    };
  }

  stop() {
    this.stopped = true;
    this.connected = false;
    this.clearWatchdog();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.tpsTimer) {
      clearInterval(this.tpsTimer);
      this.tpsTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // noop
      }
      this.ws = null;
    }
  }
}
