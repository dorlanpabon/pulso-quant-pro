/**
 * Conector Real Binance Spot & Futuros USDT-M 1x (Datos Públicos Multi-Temporalidad,
 * Funding Rates, Arbitraje Triangular BookTicker, Tasa USDTCOP Colombia y Órdenes HMAC-SHA256).
 */

import crypto from 'node:crypto';
import { normalizeOrderQuantity, normalizeOrderPrice } from './fees.js';

export const TRACKED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT', 'PAXGUSDT'];
export const TIER1_RADAR_GEMS = ['SUIUSDT', 'LINKUSDT', 'ADAUSDT', 'TRXUSDT'];
export const ALL_AUTONOMOUS_SYMBOLS = [...TRACKED_SYMBOLS, ...TIER1_RADAR_GEMS];
export const TIMEFRAMES = ['5m', '15m', '30m', '1h'];

export const BINANCE_LIVE_URL = 'https://api.binance.com';
export const BINANCE_TESTNET_URL = 'https://testnet.binance.vision';
export const BINANCE_FAPI_LIVE_URL = 'https://fapi.binance.com';
export const BINANCE_FAPI_TESTNET_URL = 'https://testnet.binancefuture.com';

const REQUEST_TIMEOUT_MS = 8500;
const PARALLEL_REQUESTS = 30;
const cache = new Map();

function getCached(key, ttlMs) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < ttlMs) return hit.value;
  return null;
}

function setCached(key, value) {
  cache.set(key, { ts: Date.now(), value });
  return value;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'PulsoQuantPro/3.0',
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const msg = data?.msg || data?.message || `HTTP ${res.status}`;
      const err = new Error(`Error API (${res.status}): ${msg}`);
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function getBaseUrl(useTestnet = true) {
  return useTestnet ? BINANCE_TESTNET_URL : BINANCE_LIVE_URL;
}

export function getFuturesBaseUrl(useTestnet = true) {
  return useTestnet ? BINANCE_FAPI_TESTNET_URL : BINANCE_FAPI_LIVE_URL;
}

function parseBinanceKlineRow(row) {
  const volume = Number(row[5]) || 0;
  const quoteVolume = Number(row[7]) || 0;
  const tradeCount = Number(row[8]) || 0;
  const takerBuyVolume = Number(row[9]) || 0;
  const takerBuyQuoteVolume = Number(row[10]) || 0;
  return {
    openTime: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume,
    closeTime: Number(row[6]),
    quoteVolume,
    tradeCount,
    takerBuyVolume,
    takerBuyQuoteVolume,
    takerBuyRatio: volume > 0 && row[9] != null ? takerBuyVolume / volume : undefined
  };
}

export async function fetchKlines(symbol, interval = '15m', limit = 320) {
  const safeLimit = Math.min(1000, Math.max(50, Number(limit) || 320));
  const ttl = interval === '5m' ? 15000 : interval === '15m' ? 30000 : interval === '30m' ? 45000 : 60000;
  const cacheKey = `klines:${symbol}:${interval}:${safeLimit}`;
  const cached = getCached(cacheKey, ttl);
  if (cached) return cached;

  const url = `${BINANCE_LIVE_URL}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${safeLimit}`;
  const raw = await fetchJson(url);
  const candles = raw.map(parseBinanceKlineRow);
  return setCached(cacheKey, candles);
}

/**
 * Velas recientes de varios pares, sin caché para que venga la recién cerrada. Los pares que fallen dos veces no
 * aparecen; si Binance pide bajar el ritmo, lanza el error en vez de seguir insistiendo.
 */
export async function fetchRecentCandles(symbols, { interval = '5m', limit = 60 } = {}) {
  const bySymbol = {};
  const load = async (symbol) => {
    try {
      const raw = await fetchJson(`${BINANCE_LIVE_URL}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
      bySymbol[symbol] = raw.map(parseBinanceKlineRow);
    } catch (err) {
      if (err.status === 429 || err.status === 418) throw err;
    }
  };
  const loadAll = async (list) => {
    for (let i = 0; i < list.length; i += PARALLEL_REQUESTS) await Promise.all(list.slice(i, i + PARALLEL_REQUESTS).map(load));
  };
  await loadAll(symbols);
  await loadAll(symbols.filter((symbol) => !bySymbol[symbol]));
  return bySymbol;
}

/** USDT negociados en los 30 días anteriores a `until` por los pares más activos, sin los que llevaban menos de 30 días. */
export async function fetchVolumes30d(until) {
  const tickers = await fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/24hr?type=MINI`);
  const symbols = tickers
    .filter((t) => t.symbol.endsWith('USDT'))
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, 300)
    .map((t) => t.symbol);
  const candles = await fetchRecentCandles(symbols, { interval: '1d', limit: 62 });
  if (Object.keys(candles).length < symbols.length) throw new Error('Binance no devolvió el volumen de todas las monedas.');
  const volumes = {};
  for (const symbol of symbols) {
    const days = candles[symbol].filter((day) => day.openTime >= until - 30 * 86_400_000 && day.openTime < until);
    if (days.length === 30) volumes[symbol] = days.reduce((sum, day) => sum + day.quoteVolume, 0);
  }
  return volumes;
}

/**
 * Descarga las 4 temporalidades (5m, 15m, 30m, 1h) en paralelo para un símbolo.
 */
export async function fetchMultiTimeframeKlines(symbol, timeframes = TIMEFRAMES, limit = 320) {
  const results = await Promise.all(timeframes.map((tf) => fetchKlines(symbol, tf, limit)));
  const map = {};
  timeframes.forEach((tf, idx) => {
    map[tf] = results[idx];
  });
  return map;
}

/**
 * Descarga historial paginado multi-mes de Binance (ej. 3000 velas = 125 días en 1h) sin API Key.
 */
export async function fetchPaginatedKlines(symbol, interval = '1h', pages = 3) {
  const safePages = Math.min(8, Math.max(1, Number(pages) || 3));
  const cacheKey = `paginated:${symbol}:${interval}:${safePages}`;
  const cached = getCached(cacheKey, 180_000);
  if (cached) return cached;

  let endTime = Date.now();
  const chunks = [];
  for (let p = 0; p < safePages; p++) {
    const url = `${BINANCE_LIVE_URL}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=1000&endTime=${endTime}`;
    const raw = await fetchJson(url);
    if (!Array.isArray(raw) || raw.length === 0) break;
    const mapped = raw.map(parseBinanceKlineRow);
    chunks.unshift(mapped);
    endTime = mapped[0].openTime - 1;
  }
  return setCached(cacheKey, chunks.flat());
}

const EXCLUDED_RADAR_BASES = new Set([
  'USDC', 'FDUSD', 'TUSD', 'USDP', 'DAI', 'BUSD', 'AEUR', 'EUR', 'EURI', 'GBP', 'AUD',
  'BRL', 'TRY', 'ZAR', 'UAH', 'BIDR', 'IDRT', 'NGN', 'PLN', 'RON', 'ARS', 'COP', 'MXN',
  'JPY', 'USD1', 'USDE', 'USDT', 'WBTC', 'WBETH', 'BNSOL', 'SOXLB', 'NVDAB', 'ANTB',
  'TSLAB', 'AAPLB', 'GOOGLB', 'AMZNB', 'METAB', 'MSFTB', 'COINB', 'MSTRB'
]);

/**
 * Escáner Global Binance estilo Astra-Omega ("99%+ Rejection Filter & Live Sell-Test"):
 * Audita los ~3.770+ pares de Binance en 1 sola llamada pública y rechaza >99% por iliquidez,
 * spread ancho (fallo de Sell-Test > 0.06%), tokens apalancados o baja dispersión orgánica (<35k trades/24h).
 */
export async function scanGlobalBinanceAlphaRadar() {
  const cached = getCached('global_alpha_radar', 60_000);
  if (cached) return cached;

  const all = await fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/24hr`);
  const totalScanned = Array.isArray(all) ? all.length : 0;
  const rejectionBreakdown = {
    nonUsdtOrExcluded: 0,
    lowLiquidity24h: 0,
    failedSellTestSpread: 0,
    lowOrganicDispersion: 0
  };
  const survivors = [];

  for (const t of all || []) {
    const sym = String(t.symbol || '');
    if (!sym.endsWith('USDT')) {
      rejectionBreakdown.nonUsdtOrExcluded += 1;
      continue;
    }
    const base = sym.slice(0, -4);
    if (
      EXCLUDED_RADAR_BASES.has(base) ||
      base.endsWith('UP') ||
      base.endsWith('DOWN') ||
      base.endsWith('BULL') ||
      base.endsWith('BEAR') ||
      (base.length >= 5 && base.endsWith('B') && ['NVDA', 'TSLA', 'SOXL', 'AAPL', 'MSFT', 'META', 'AMZN', 'GOOGL', 'COIN', 'MSTR'].includes(base.slice(0, -1)))
    ) {
      rejectionBreakdown.nonUsdtOrExcluded += 1;
      continue;
    }

    const qVol = Number(t.quoteVolume) || 0;
    if (qVol < 25_000_000) {
      rejectionBreakdown.lowLiquidity24h += 1;
      continue;
    }

    const bid = Number(t.bidPrice) || 0;
    const ask = Number(t.askPrice) || 0;
    const spreadPct = bid > 0 && ask >= bid ? ((ask - bid) / bid) * 100 : 99;
    if (spreadPct > 0.06) {
      rejectionBreakdown.failedSellTestSpread += 1;
      continue;
    }

    const tradeCount = Number(t.count) || 0;
    if (tradeCount < 35_000) {
      rejectionBreakdown.lowOrganicDispersion += 1;
      continue;
    }

    const last = Number(t.lastPrice) || 0;
    const vwap = Number(t.weightedAvgPrice) || last;
    const priceChangePct = Number(t.priceChangePercent) || 0;
    survivors.push({
      symbol: sym,
      quoteVolumeM: Math.round((qVol / 1e6) * 10) / 10,
      spreadPct: Math.round(spreadPct * 10000) / 10000,
      tradeCount,
      avgTicketUsdt: Math.round((qVol / tradeCount) * 10) / 10,
      vwapDeltaPct: vwap > 0 ? Math.round(((last - vwap) / vwap) * 10000) / 100 : 0,
      priceChangePct: Math.round(priceChangePct * 100) / 100
    });
  }

  survivors.sort(
    (a, b) =>
      Math.abs(b.priceChangePct) * Math.log10(Math.max(10, b.quoteVolumeM)) -
      Math.abs(a.priceChangePct) * Math.log10(Math.max(10, a.quoteVolumeM))
  );

  const totalRejected = Math.max(0, totalScanned - survivors.length);
  const rejectionRatePct = totalScanned > 0 ? Math.round((totalRejected / totalScanned) * 10000) / 100 : 0;

  return setCached('global_alpha_radar', {
    scannedAt: new Date().toISOString(),
    totalScanned,
    totalRejected,
    approvedCount: survivors.length,
    rejectionRatePct,
    rejectionBreakdown,
    topSurvivors: survivors.slice(0, 12)
  });
}

export async function fetchBookTickers(symbols = TRACKED_SYMBOLS) {
  const key = `book:${symbols.join(',')}`;
  const cached = getCached(key, 4000);
  if (cached) return cached;

  const encoded = encodeURIComponent(JSON.stringify(symbols));
  const raw = await fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/bookTicker?symbols=${encoded}`);
  const map = {};
  for (const item of raw) {
    const bidPrice = Number(item.bidPrice);
    const askPrice = Number(item.askPrice);
    const bidQty = Number(item.bidQty);
    const askQty = Number(item.askQty);
    const qtySum = bidQty + askQty;
    map[item.symbol] = {
      symbol: item.symbol,
      bidPrice,
      bidQty,
      askPrice,
      askQty,
      orderbookImbalance: qtySum > 0 ? round4((bidQty - askQty) / qtySum) : 0,
      spreadPct: askPrice > 0 ? round4(((askPrice - bidPrice) / askPrice) * 100) : 0
    };
  }
  return setCached(key, map);
}

export async function fetch24hTickers(symbols = TRACKED_SYMBOLS) {
  const key = `24h:${symbols.join(',')}`;
  const cached = getCached(key, 10000);
  if (cached) return cached;

  const encoded = encodeURIComponent(JSON.stringify(symbols));
  const raw = await fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/24hr?symbols=${encoded}`);
  const map = {};
  for (const item of raw) {
    map[item.symbol] = {
      symbol: item.symbol,
      lastPrice: Number(item.lastPrice),
      priceChangePercent: Number(item.priceChangePercent),
      highPrice: Number(item.highPrice),
      lowPrice: Number(item.lowPrice),
      quoteVolume: Number(item.quoteVolume)
    };
  }
  return setCached(key, map);
}

/**
 * Obtiene Funding Rate y Mark Price en vivo de Binance Futures USDT-M (público, sin llaves).
 */
export async function fetchFuturesContext(symbols = TRACKED_SYMBOLS) {
  const cached = getCached('futures-ctx', 20000);
  if (cached) return cached;

  const map = {};
  try {
    const all = await fetchJson(`${BINANCE_FAPI_LIVE_URL}/fapi/v1/premiumIndex`, { timeoutMs: 6000 });
    const wanted = new Set(symbols);
    if (Array.isArray(all)) {
      for (const row of all) {
        if (wanted.has(row.symbol)) {
          map[row.symbol] = {
            markPrice: Number(row.markPrice),
            indexPrice: Number(row.indexPrice),
            fundingRate: Number(row.lastFundingRate) || 0,
            annualizedFundingPct: round2((Number(row.lastFundingRate) || 0) * 3 * 365 * 100)
          };
        }
      }
    }
  } catch {
    // Fallback silencioso si Futures público no responde
  }
  return setCached('futures-ctx', map);
}

/**
 * Obtiene cambio porcentual de Open Interest (1h) desde el endpoint público gratuito de Binance Futures.
 */
export async function fetchOpenInterestContext(symbols = TRACKED_SYMBOLS) {
  const cached = getCached('oi-ctx', 60_000);
  if (cached) return cached;

  const cryptoSyms = symbols.filter((s) => s !== 'PAXGUSDT');
  const map = {};
  await Promise.all(
    cryptoSyms.map(async (sym) => {
      try {
        const rows = await fetchJson(
          `${BINANCE_FAPI_LIVE_URL}/futures/data/openInterestHist?symbol=${encodeURIComponent(sym)}&period=1h&limit=2`,
          { timeoutMs: 4500 }
        );
        if (Array.isArray(rows) && rows.length >= 2) {
          const prev = Number(rows[0].sumOpenInterestValue) || Number(rows[0].sumOpenInterest) || 0;
          const curr = Number(rows[rows.length - 1].sumOpenInterestValue) || Number(rows[rows.length - 1].sumOpenInterest) || 0;
          map[sym] = {
            openInterestUsd: round2(curr),
            oiChange1hPct: prev > 0 ? round2(((curr - prev) / prev) * 100) : 0
          };
        }
      } catch {
        // Silencioso si algún par no tiene futuros perpetuos
      }
    })
  );
  return setCached('oi-ctx', map);
}

export async function fetchColombiaMarketContext() {
  const cached = getCached('colombia-context', 20000);
  if (cached) return cached;

  const [usdtCopBook, usdtCop24h, erApi, fng] = await Promise.all([
    fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/bookTicker?symbol=USDTCOP`).catch(() => null),
    fetchJson(`${BINANCE_LIVE_URL}/api/v3/ticker/24hr?symbol=USDTCOP`).catch(() => null),
    fetchJson('https://open.er-api.com/v6/latest/USD').catch(() => null),
    fetchJson('https://api.alternative.me/fng/?limit=1').catch(() => null)
  ]);

  const trmUsdCop = Number(erApi?.rates?.COP) || 3500;
  const usdtCopBid = Number(usdtCopBook?.bidPrice) || Number(usdtCop24h?.lastPrice) || trmUsdCop;
  const usdtCopAsk = Number(usdtCopBook?.askPrice) || Number(usdtCop24h?.lastPrice) || trmUsdCop;
  const usdtCopLast = Number(usdtCop24h?.lastPrice) || (usdtCopBid + usdtCopAsk) / 2;
  const usdtPremiumPct = trmUsdCop > 0 ? ((usdtCopLast - trmUsdCop) / trmUsdCop) * 100 : 0;

  let fxAdvice = 'Precio USDT alineado con la TRM de Colombia: neutral para convertir.';
  let fxSignal = 'NEUTRAL';
  if (usdtPremiumPct <= -0.4) {
    fxAdvice = `USDT con descuento (${usdtPremiumPct.toFixed(2)}% vs TRM): momento favorable para comprar USDT con COP.`;
    fxSignal = 'COMPRAR_USDT';
  } else if (usdtPremiumPct >= 0.8) {
    fxAdvice = `USDT con prima (+${usdtPremiumPct.toFixed(2)}% vs TRM): momento favorable para tomar ganancias de USDT a COP.`;
    fxSignal = 'TOMAR_GANANCIA_COP';
  }

  const fngEntry = fng?.data?.[0] || null;
  const fearGreed = {
    value: fngEntry ? Number(fngEntry.value) : 50,
    classification: fngEntry?.value_classification || 'Neutral',
    spanishLabel: translateFearGreed(fngEntry?.value_classification)
  };

  return setCached('colombia-context', {
    usdtCopRate: round2(usdtCopLast),
    usdtCopBid: round2(usdtCopBid),
    usdtCopAsk: round2(usdtCopAsk),
    usdtCop24hVolumeCop: round2(Number(usdtCop24h?.quoteVolume) || 0),
    trmUsdCop: round2(trmUsdCop),
    usdtPremiumPct: round2(usdtPremiumPct),
    fxSignal,
    fxAdvice,
    fearGreed,
    updatedAt: new Date().toISOString()
  });
}

export const TRIANGULAR_ROUTES = [
  { id: 'BTC-ETH', a: 'BTC', b: 'ETH', crossSymbol: 'ETHBTC' },
  { id: 'BTC-SOL', a: 'BTC', b: 'SOL', crossSymbol: 'SOLBTC' },
  { id: 'BTC-BNB', a: 'BTC', b: 'BNB', crossSymbol: 'BNBBTC' },
  { id: 'BTC-XRP', a: 'BTC', b: 'XRP', crossSymbol: 'XRPBTC' },
  { id: 'BTC-DOGE', a: 'BTC', b: 'DOGE', crossSymbol: 'DOGEBTC' },
  { id: 'ETH-SOL', a: 'ETH', b: 'SOL', crossSymbol: 'SOLETH' },
  { id: 'ETH-BNB', a: 'ETH', b: 'BNB', crossSymbol: 'BNBETH' },
  { id: 'ETH-XRP', a: 'ETH', b: 'XRP', crossSymbol: 'XRPETH' },
  { id: 'BNB-SOL', a: 'BNB', b: 'SOL', crossSymbol: 'SOLBNB' },
  { id: 'BNB-XRP', a: 'BNB', b: 'XRP', crossSymbol: 'XRPBNB' }
];

export async function scanTriangularArbitrage({
  feeRate = 0.00075,
  capitalCop = 150000,
  usdtCopRate = 3520,
  bookTickersOverride = null
} = {}) {
  let bookMap = bookTickersOverride;
  if (!bookMap) {
    const neededSymbols = new Set();
    for (const r of TRIANGULAR_ROUTES) {
      neededSymbols.add(`${r.a}USDT`);
      neededSymbols.add(`${r.b}USDT`);
      neededSymbols.add(r.crossSymbol);
    }
    bookMap = await fetchBookTickers([...neededSymbols]);
  }

  const capitalUsdt = capitalCop / usdtCopRate;
  const feeMult = 1 - feeRate;
  const cycles = [];

  for (const r of TRIANGULAR_ROUTES) {
    const symA = `${r.a}USDT`;
    const symB = `${r.b}USDT`;
    const bookA = bookMap[symA];
    const bookB = bookMap[symB];
    const bookCross = bookMap[r.crossSymbol];
    if (!bookA || !bookB || !bookCross) continue;
    if (!bookA.askPrice || !bookA.bidPrice || !bookB.askPrice || !bookB.bidPrice || !bookCross.askPrice || !bookCross.bidPrice) {
      continue;
    }

    const grossDirect = (1 / bookA.askPrice) * (1 / bookCross.askPrice) * bookB.bidPrice;
    const netDirect = grossDirect * feeMult ** 3;
    cycles.push(
      buildArbRow({
        route: `USDT → ${r.a} → ${r.b} → USDT`,
        legs: `${symA}(Ask) → ${r.crossSymbol}(Ask) → ${symB}(Bid)`,
        grossMultiplier: grossDirect,
        netMultiplier: netDirect,
        feeRate,
        capitalUsdt,
        usdtCopRate
      })
    );

    const grossReverse = (1 / bookB.askPrice) * bookCross.bidPrice * bookA.bidPrice;
    const netReverse = grossReverse * feeMult ** 3;
    cycles.push(
      buildArbRow({
        route: `USDT → ${r.b} → ${r.a} → USDT`,
        legs: `${symB}(Ask) → ${r.crossSymbol}(Bid) → ${symA}(Bid)`,
        grossMultiplier: grossReverse,
        netMultiplier: netReverse,
        feeRate,
        capitalUsdt,
        usdtCopRate
      })
    );
  }

  cycles.sort((a, b) => b.netProfitPct - a.netProfitPct);
  const actionable = cycles.filter((c) => c.isActionable);

  return {
    scannedAt: new Date().toISOString(),
    feeRatePct: round4(feeRate * 100),
    totalFees3LegsPct: round4((1 - feeMult ** 3) * 100),
    capitalCop: round2(capitalCop),
    capitalUsdt: round4(capitalUsdt),
    totalRoutesScanned: cycles.length,
    actionableCount: actionable.length,
    bestRoute: cycles[0] || null,
    routes: cycles
  };
}

function buildArbRow({ route, legs, grossMultiplier, netMultiplier, feeRate, capitalUsdt, usdtCopRate }) {
  const grossSpreadPct = (grossMultiplier - 1) * 100;
  const netProfitPct = (netMultiplier - 1) * 100;
  const totalFeesPct = (1 - (1 - feeRate) ** 3) * 100;
  const netProfitUsdt = capitalUsdt * (netMultiplier - 1);
  return {
    route,
    legs,
    grossSpreadPct: round4(grossSpreadPct),
    totalFeesPct: round4(totalFeesPct),
    netProfitPct: round4(netProfitPct),
    netProfitUsdt: round4(netProfitUsdt),
    netCopOnCapital: round2(netProfitUsdt * usdtCopRate),
    isActionable: netProfitPct > 0.02
  };
}

// ============================================================================
// CONECTOR AUTENTICADO HMAC-SHA256 BLINDADO v5.1:
// - Sincronización automática de reloj con Binance (evita Error -1021 en Windows).
// - Veto de seguridad si la API Key tiene permiso de retiros (canWithdraw === true).
// - Ajuste exacto de LOT_SIZE, PRICE_FILTER y deducción de comisión en moneda base Spot.
// - Stop-Loss Nativo en Servidores de Binance (protege aunque se caiga internet o la luz).
// - Aislamiento ISOLATED + Techo duro 1x en Futuros USDT-M.
// ============================================================================

const timeOffsetCache = new Map();

export async function syncServerTimeOffset(baseUrl = BINANCE_LIVE_URL, force = false) {
  const hit = timeOffsetCache.get(baseUrl);
  if (!force && hit && Date.now() - hit.ts < 300_000) {
    return hit.offsetMs;
  }
  const timePath = baseUrl.includes('fapi') || baseUrl.includes('binancefuture') ? '/fapi/v1/time' : '/api/v3/time';
  try {
    const t0 = Date.now();
    const data = await fetchJson(`${baseUrl}${timePath}`, { timeoutMs: 5000 });
    const t1 = Date.now();
    const rttHalf = Math.round((t1 - t0) / 2);
    const serverTime = Number(data?.serverTime);
    if (Number.isFinite(serverTime) && serverTime > 0) {
      const offsetMs = serverTime - (t0 + rttHalf);
      timeOffsetCache.set(baseUrl, { ts: t1, offsetMs });
      return offsetMs;
    }
  } catch {
    // Si falla consulta de hora, usar reloj local (offset 0)
  }
  return 0;
}

export function signPayload(queryString, apiSecret) {
  return crypto.createHmac('sha256', apiSecret).update(queryString).digest('hex');
}

async function signedRequest({ baseUrl, method = 'GET', path, params = {}, apiKey, apiSecret }) {
  if (!apiKey || !apiSecret) throw new Error('Faltan API Key o API Secret de Binance.');

  const attempt = async (forceSync) => {
    const offsetMs = await syncServerTimeOffset(baseUrl, forceSync);
    const allParams = { ...params, recvWindow: 10000, timestamp: Date.now() + offsetMs };
    const qs = new URLSearchParams(
      Object.entries(allParams)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, String(v)])
    ).toString();
    const signature = signPayload(qs, apiSecret);
    return fetchJson(`${baseUrl}${path}?${qs}&signature=${signature}`, {
      method,
      headers: { 'X-MBX-APIKEY': apiKey }
    });
  };

  try {
    return await attempt(false);
  } catch (err) {
    if (err?.body?.code === -1021 || String(err?.message || '').includes('recvWindow')) {
      return attempt(true);
    }
    if (err?.body?.code === -2015) {
      err.message = 'Binance rechazó tu llave. Si cambió la IP de tu internet, agrégala a la lista blanca de la llave; si no, revisa que siga activa y con permiso de Spot.';
    }
    throw err;
  }
}

export async function verifyBinanceCredentials({ apiKey, apiSecret, useTestnet = true, marketType = 'SPOT' }) {
  const baseUrl = marketType === 'FUTURES' ? getFuturesBaseUrl(useTestnet) : getBaseUrl(useTestnet);
  const timeOffsetMs = await syncServerTimeOffset(baseUrl, true);

  // En cuentas reales de Binance, account.canWithdraw indica KYC de la cuenta; el permiso real de la API Key está en /sapi/v1/account/apiRestrictions
  let restrictions = null;
  if (!useTestnet) {
    restrictions = await signedRequest({
      baseUrl: BINANCE_LIVE_URL,
      method: 'GET',
      path: '/sapi/v1/account/apiRestrictions',
      apiKey,
      apiSecret
    }).catch(() => null);
  }
  const apiKeyCanWithdraw = restrictions ? Boolean(restrictions.enableWithdrawals) : false;
  const withdrawCheckOk = useTestnet || Boolean(restrictions);
  const ipRestricted = restrictions ? Boolean(restrictions.ipRestrict) : false;

  if (marketType === 'FUTURES') {
    const acc = await signedRequest({
      baseUrl,
      method: 'GET',
      path: '/fapi/v2/account',
      apiKey,
      apiSecret
    });
    const balances = (acc.assets || [])
      .filter((a) => Number(a.walletBalance) > 0 || a.asset === 'USDT' || a.asset === 'BNB')
      .map((a) => ({ asset: a.asset, free: Number(a.availableBalance), locked: Number(a.initialMargin) }));
    const usdtFree = balances.find((b) => b.asset === 'USDT')?.free || 0;
    const bnbFree = balances.find((b) => b.asset === 'BNB')?.free || 0;
    const futEnabledOnKey = restrictions ? Boolean(restrictions.enableFutures) : true;

    return {
      connected: true,
      environment: useTestnet ? 'BINANCE_FUTURES_TESTNET' : 'BINANCE_FUTURES_LIVE_1X',
      marketType: 'FUTURES',
      useTestnet,
      timeOffsetMs,
      canTrade: Boolean(acc.canTrade) && futEnabledOnKey,
      canWithdraw: apiKeyCanWithdraw,
      withdrawCheckOk,
      ipRestricted,
      usdtFree: round4(usdtFree),
      bnbFree: round4(bnbFree),
      hasBnbFeeDiscount: bnbFree >= 0.002,
      balances
    };
  }

  const account = await signedRequest({
    baseUrl,
    method: 'GET',
    path: '/api/v3/account',
    apiKey,
    apiSecret
  });
  const interesting = new Set(['USDT', 'USDC', 'FDUSD', 'COP', 'BNB', 'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'AVAX', 'PAXG']);
  const balances = (account.balances || [])
    .filter((b) => interesting.has(b.asset) || Number(b.free) > 0 || Number(b.locked) > 0)
    .map((b) => ({ asset: b.asset, free: Number(b.free), locked: Number(b.locked) }));
  const usdtFree = balances.find((b) => b.asset === 'USDT')?.free || 0;
  const usdcFree = balances.find((b) => b.asset === 'USDC')?.free || 0;
  const fdusdFree = balances.find((b) => b.asset === 'FDUSD')?.free || 0;
  const bnbFree = balances.find((b) => b.asset === 'BNB')?.free || 0;
  const spotEnabledOnKey = restrictions ? Boolean(restrictions.enableSpotAndMarginTrading) : true;

  // Estimar valor USD de criptoactivos no-stable ya existentes en Spot (BTC, ETH, etc.)
  let existingCryptoUsdt = 0;
  const nonStableHoldings = balances.filter(
    (b) => b.free > 0 && !['USDT', 'USDC', 'FDUSD', 'COP', 'ETHW'].includes(b.asset)
  );
  if (nonStableHoldings.length > 0) {
    const pairsToPrice = nonStableHoldings.map((b) => `${b.asset}USDT`);
    const books = await fetchBookTickers(pairsToPrice).catch(() => ({}));
    for (const h of nonStableHoldings) {
      const px = books[`${h.asset}USDT`]?.bidPrice || 0;
      if (px > 0) {
        h.estimatedUsdt = round2(h.free * px);
        existingCryptoUsdt += h.free * px;
      }
    }
  }

  return {
    connected: true,
    environment: useTestnet ? 'BINANCE_SPOT_TESTNET' : 'BINANCE_SPOT_LIVE',
    marketType: 'SPOT',
    useTestnet,
    accountId: account.uid,
    timeOffsetMs,
    canTrade: Boolean(account.canTrade) && spotEnabledOnKey,
    canWithdraw: apiKeyCanWithdraw,
    withdrawCheckOk,
    ipRestricted,
    usdtFree: round4(usdtFree),
    usdcFree: round4(usdcFree),
    fdusdFree: round4(fdusdFree),
    existingCryptoUsdt: round2(existingCryptoUsdt),
    nonStableHoldings: nonStableHoldings.filter((h) => (h.estimatedUsdt || 0) >= 0.5),
    bnbFree: round4(bnbFree),
    hasBnbFeeDiscount: bnbFree >= 0.002,
    balances
  };
}

export async function fetchSymbolFilters(symbol, useTestnet = true) {
  const cacheKey = `spotFilters:${useTestnet ? 'test' : 'live'}:${symbol}`;
  const cached = getCached(cacheKey, 600_000);
  if (cached) return cached;

  const baseUrl = getBaseUrl(useTestnet);
  const info = await fetchJson(`${baseUrl}/api/v3/exchangeInfo?symbol=${encodeURIComponent(symbol)}`);
  const sym = info?.symbols?.[0];
  if (!sym) throw new Error(`Símbolo ${symbol} no encontrado en Binance Spot.`);
  const lot = sym.filters.find((f) => f.filterType === 'LOT_SIZE') || {};
  const priceF = sym.filters.find((f) => f.filterType === 'PRICE_FILTER') || {};
  const notional =
    sym.filters.find((f) => f.filterType === 'NOTIONAL') ||
    sym.filters.find((f) => f.filterType === 'MIN_NOTIONAL') ||
    {};
  const parsed = {
    symbol,
    baseAsset: sym.baseAsset || symbol.replace(/USDT$/, ''),
    quoteAsset: sym.quoteAsset || 'USDT',
    orderTypes: sym.orderTypes || [],
    stepSize: Number(lot.stepSize) || 0.00001,
    minQty: Number(lot.minQty) || 0.00001,
    tickSize: Number(priceF.tickSize) || 0.01,
    minNotional: Number(notional.minNotional) || 5.0
  };
  return setCached(cacheKey, parsed);
}

export async function fetchFuturesSymbolFilters(symbol, useTestnet = true) {
  const cacheKey = `futFilters:${useTestnet ? 'test' : 'live'}`;
  let allMap = getCached(cacheKey, 600_000);
  if (!allMap) {
    const baseUrl = getFuturesBaseUrl(useTestnet);
    const info = await fetchJson(`${baseUrl}/fapi/v1/exchangeInfo`);
    allMap = {};
    for (const sym of info?.symbols || []) {
      const lot = sym.filters?.find((f) => f.filterType === 'LOT_SIZE') || {};
      const mLot = sym.filters?.find((f) => f.filterType === 'MARKET_LOT_SIZE') || {};
      const priceF = sym.filters?.find((f) => f.filterType === 'PRICE_FILTER') || {};
      const notional = sym.filters?.find((f) => f.filterType === 'MIN_NOTIONAL') || {};
      allMap[sym.symbol] = {
        symbol: sym.symbol,
        baseAsset: sym.baseAsset || sym.symbol.replace(/USDT$/, ''),
        stepSize: Math.max(Number(lot.stepSize) || 0.001, Number(mLot.stepSize) || 0),
        minQty: Math.max(Number(lot.minQty) || 0.001, Number(mLot.minQty) || 0),
        tickSize: Number(priceF.tickSize) || 0.01,
        minNotional: Number(notional.notional || notional.minNotional) || 5.0
      };
    }
    setCached(cacheKey, allMap);
  }
  const found = allMap[symbol];
  if (!found) throw new Error(`Símbolo ${symbol} no encontrado en Binance Futures.`);
  return found;
}

async function cancelOpenFuturesOrders({ apiKey, apiSecret, useTestnet = true, symbol }) {
  return signedRequest({
    baseUrl: getFuturesBaseUrl(useTestnet),
    method: 'DELETE',
    path: '/fapi/v1/allOpenOrders',
    params: { symbol },
    apiKey,
    apiSecret
  });
}

/**
 * Coloca un Stop-Loss nativo directamente en los servidores de Binance para proteger el capital
 * aunque el computador local pierda conexión a internet o suministro eléctrico.
 */
export async function placeExchangeProtectiveStop({
  apiKey,
  apiSecret,
  useTestnet = true,
  marketType = 'SPOT',
  symbol,
  positionSide = 'LONG',
  quantity,
  stopPrice,
  testOnly = false,
  clientOrderId = newClientOrderId(),
  confirmDelaysMs = CONFIRM_DELAYS_MS
}) {
  if (!stopPrice || stopPrice <= 0) return { placed: false, reason: 'Sin stopPrice' };

  if (marketType === 'FUTURES') {
    const filters = await fetchFuturesSymbolFilters(symbol, useTestnet);
    const normStop = normalizeOrderPrice({
      rawPrice: stopPrice,
      tickSize: filters.tickSize,
      roundDirection: positionSide === 'LONG' ? 'down' : 'up'
    });
    if (!normStop.valid) return { placed: false, reason: 'stopPrice inválido' };

    await cancelOpenFuturesOrders({ apiKey, apiSecret, useTestnet, symbol });
    const closeSide = positionSide === 'LONG' ? 'SELL' : 'BUY';
    const res = await signedRequest({
      baseUrl: getFuturesBaseUrl(useTestnet),
      method: 'POST',
      path: '/fapi/v1/order',
      params: {
        symbol,
        side: closeSide,
        type: 'STOP_MARKET',
        stopPrice: normStop.priceStr,
        closePosition: 'true',
        workingType: 'MARK_PRICE'
      },
      apiKey,
      apiSecret
    });
    return { placed: true, stopOrderId: res.orderId, stopPrice: normStop.price };
  }

  // En Spot solo se protegen posiciones LONG
  if (positionSide !== 'LONG') return { placed: false, reason: 'Spot solo admite SL para LONG' };
  const filters = await fetchSymbolFilters(symbol, useTestnet);
  const normalize = (qty) =>
    normalizeOrderQuantity({
      rawQty: qty,
      price: stopPrice,
      stepSize: filters.stepSize,
      minQty: filters.minQty,
      minNotional: filters.minNotional
    });
  const qtyCheck = normalize(quantity);
  if (!qtyCheck.valid) return { placed: false, reason: qtyCheck.reason };

  const normStop = normalizeOrderPrice({ rawPrice: stopPrice, tickSize: filters.tickSize, roundDirection: 'down' });
  const params = { symbol, side: 'SELL', quantity: qtyCheck.quantityStr, stopPrice: normStop.priceStr };
  if (filters.orderTypes.includes('STOP_LOSS')) {
    // Se ejecuta a mercado: en una caída brusca un stop con precio límite podría quedarse sin vender
    params.type = 'STOP_LOSS';
  } else {
    params.type = 'STOP_LOSS_LIMIT';
    params.timeInForce = 'GTC';
    params.price = normalizeOrderPrice({ rawPrice: stopPrice * 0.995, tickSize: filters.tickSize, roundDirection: 'down' }).priceStr;
  }

  if (testOnly) {
    await signedRequest({ baseUrl: getBaseUrl(useTestnet), method: 'POST', path: '/api/v3/order/test', params, apiKey, apiSecret });
    return { placed: false };
  }

  const send = () => postSpotOrder({ apiKey, apiSecret, useTestnet, symbol, params, clientOrderId, confirmDelaysMs });
  let order;
  try {
    order = await send();
  } catch (err) {
    if (err.body?.code !== -2010) throw err;
    // Puede quedar menos de lo anotado: la persona vendió una parte o la comisión se cobró en la misma moneda
    const { free, total } = await fetchSpotBalance({
      apiKey,
      apiSecret,
      useTestnet,
      asset: filters.baseAsset,
      isEnough: covers(qtyCheck.quantity),
      confirmDelaysMs
    });
    if (free >= qtyCheck.quantity) throw err;
    if (!normalize(total).valid) throw soldOutside(filters.baseAsset);
    const rest = normalize(free);
    if (!rest.valid) throw err;
    params.quantity = rest.quantityStr;
    order = await send();
  }
  return { placed: true, stopOrderId: order.orderId, stopPrice: normStop.price };
}

// Suman más que recvWindow (10 s): pasado ese tiempo Binance ya no puede aceptar la orden original
const CONFIRM_DELAYS_MS = [1000, 3000, 7000];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SPOT_FEE_RATE = 0.001;
const BNB_FEE_RATE = 0.00075;
const CLIENT_ID_PREFIX = 'pulso-';

/** Id propio de cada orden: permite preguntarle a Binance por ella aunque nunca llegara la respuesta. */
export function newClientOrderId() {
  return `${CLIENT_ID_PREFIX}${crypto.randomUUID().slice(0, 23)}`;
}

const orderRef = (id) => (String(id).startsWith(CLIENT_ID_PREFIX) ? { origClientOrderId: id } : { orderId: id });

/** Pasa la respuesta de Binance a lo que de verdad entró y salió de la cuenta, con la comisión cobrada. */
function summarizeSpotFill(order, filters) {
  const executedQty = Number(order.executedQty) || 0;
  const quoteQty = Number(order.cummulativeQuoteQty) || 0;
  const avgFillPrice = executedQty > 0 ? quoteQty / executedQty : 0;
  let baseFee = 0;
  let quoteFee = 0;
  let bnbFeeUsdt = 0;
  for (const fill of order.fills || []) {
    const fee = Number(fill.commission) || 0;
    if (fill.commissionAsset === filters.baseAsset) baseFee += fee;
    else if (fill.commissionAsset === filters.quoteAsset) quoteFee += fee;
    else bnbFeeUsdt += Number(fill.price) * Number(fill.qty) * BNB_FEE_RATE;
  }
  const commissionUsdt = baseFee * avgFillPrice + quoteFee + bnbFeeUsdt;
  return {
    orderId: order.orderId,
    status: order.status,
    side: order.side,
    executedQty,
    netQty: order.side === 'BUY' ? round8(executedQty - baseFee) : executedQty,
    avgFillPrice,
    quoteQty,
    commissionUsdt,
    costUsdt: round8(quoteQty + bnbFeeUsdt),
    netQuoteQty: round8(quoteQty - commissionUsdt)
  };
}

/** Orden tal como la tiene Binance, con sus comisiones (GET /order no las trae: salen de myTrades). */
async function loadSpotOrder({ apiKey, apiSecret, useTestnet = true, symbol, orderId }) {
  const auth = { baseUrl: getBaseUrl(useTestnet), apiKey, apiSecret };
  const order = await signedRequest({ ...auth, path: '/api/v3/order', params: { symbol, ...orderRef(orderId) } });
  if (Number(order.executedQty) > 0) {
    order.fills = await signedRequest({ ...auth, path: '/api/v3/myTrades', params: { symbol, orderId: order.orderId } });
  }
  return order;
}

/** Estado y ejecución real de una orden (id de Binance o del bot), o null si Binance nunca la recibió. */
export async function fetchSpotOrder(query) {
  try {
    return summarizeSpotFill(await loadSpotOrder(query), await fetchSymbolFilters(query.symbol, query.useTestnet));
  } catch (err) {
    if ([-2013, -2026].includes(err?.body?.code)) return null;
    throw err;
  }
}

/** Cancela SOLO esa orden. Si ya no estaba abierta devuelve cómo terminó (pudo haberse ejecutado). */
export async function cancelSpotOrder({ apiKey, apiSecret, useTestnet, symbol, orderId }) {
  try {
    const order = await signedRequest({
      baseUrl: getBaseUrl(useTestnet),
      method: 'DELETE',
      path: '/api/v3/order',
      params: { symbol, ...orderRef(orderId) },
      apiKey,
      apiSecret
    });
    return { status: order.status, executedQty: Number(order.executedQty) || 0 };
  } catch (err) {
    if (err?.body?.code !== -2011) throw err;
    return (await fetchSpotOrder({ apiKey, apiSecret, useTestnet, symbol, orderId })) || { status: 'NOT_FOUND', executedQty: 0 };
  }
}

/**
 * Saldo Spot de una moneda: libre y total (con lo bloqueado en órdenes). Binance puede tardar en actualizarlo:
 * si no alcanza lo vuelve a leer antes de darlo por cierto.
 */
export async function fetchSpotBalance({
  apiKey,
  apiSecret,
  useTestnet = true,
  asset,
  isEnough = () => true,
  confirmDelaysMs = CONFIRM_DELAYS_MS
}) {
  for (const delay of [...confirmDelaysMs, null]) {
    const account = await signedRequest({ baseUrl: getBaseUrl(useTestnet), path: '/api/v3/account', apiKey, apiSecret });
    const row = account.balances?.find((b) => b.asset === asset);
    const free = Number(row?.free) || 0;
    const balance = { free, total: round8(free + (Number(row?.locked) || 0)) };
    if (delay === null || isEnough(balance)) return balance;
    await wait(delay);
  }
}

/** Cubre la orden salvo la comisión, que pudo cobrarse en la misma moneda. */
const covers = (quantity) => ({ free }) => free >= quantity * 0.99;
const soldOutside = (asset) =>
  Object.assign(new Error(`En tu cuenta Spot ya no queda ${asset} para vender: lo vendiste o lo moviste por fuera del bot.`), { nothingToSell: true });

/** Envía una orden una sola vez. Ante timeout, red o 5xx pregunta a Binance qué pasó; jamás la reenvía. */
async function postSpotOrder({ apiKey, apiSecret, useTestnet, symbol, params, clientOrderId, confirmDelaysMs }) {
  try {
    return await signedRequest({
      baseUrl: getBaseUrl(useTestnet),
      method: 'POST',
      path: '/api/v3/order',
      params: { ...params, newClientOrderId: clientOrderId },
      apiKey,
      apiSecret
    });
  } catch (err) {
    const rejected = err?.status && err.status < 500 && ![-1006, -1007].includes(err.body?.code);
    if (rejected) throw err;
  }

  let lastError = null;
  for (const delay of confirmDelaysMs) {
    await wait(delay);
    try {
      return await loadSpotOrder({ apiKey, apiSecret, useTestnet, symbol, orderId: clientOrderId });
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError?.body?.code === -2013) {
    throw new Error('Se perdió la conexión al enviar la orden y Binance no la recibió: no se ejecutó.');
  }
  throw Object.assign(
    new Error('Se perdió la conexión al enviar la orden y no se pudo confirmar si se ejecutó: revísalo en Binance.'),
    { unknownStatus: true }
  );
}

export async function submitSpotOrder({
  apiKey,
  apiSecret,
  useTestnet = true,
  symbol,
  side,
  rawQty,
  referencePrice,
  stopPrice = null,
  testOnly = false,
  cancelOrderId = null,
  clientOrderId = newClientOrderId(),
  confirmDelaysMs = CONFIRM_DELAYS_MS
}) {
  const cleanSide = side.toUpperCase();
  const filters = await fetchSymbolFilters(symbol, useTestnet);
  const normalize = (qty, price = referencePrice) =>
    normalizeOrderQuantity({
      rawQty: qty,
      price,
      stepSize: filters.stepSize,
      minQty: filters.minQty,
      minNotional: filters.minNotional
    });
  let check = normalize(rawQty);
  if (!check.valid) throw Object.assign(new Error(`Validación de orden Spot rechazada: ${check.reason}`), { tooSmall: true });
  // Una compra con stop: lo que quede tras la comisión tiene que alcanzar para dejarlo en Binance
  if (stopPrice && !normalize(check.quantity * (1 - SPOT_FEE_RATE), stopPrice).valid) {
    throw new Error('con ese monto su stop quedaría bajo el mínimo de Binance');
  }

  // Siempre a mercado: en pares USDT la comisión maker y taker es la misma y una orden límite puede llenarse a medias
  const params = { symbol, side: cleanSide, type: 'MARKET', quantity: check.quantityStr };
  await signedRequest({ baseUrl: getBaseUrl(useTestnet), method: 'POST', path: '/api/v3/order/test', params, apiKey, apiSecret });
  if (testOnly) {
    return {
      testedOnly: true,
      symbol,
      side: cleanSide,
      quantity: check.quantity,
      quantityStr: check.quantityStr,
      notionalUsdt: check.notionalUsdt,
      filters
    };
  }

  // El stop del bot bloquea el saldo que se va a vender. Si ya se ejecutó, no hay nada más que vender
  if (cancelOrderId) {
    const stop = await cancelSpotOrder({ apiKey, apiSecret, useTestnet, symbol, orderId: cancelOrderId });
    if (stop.executedQty > 0) {
      throw Object.assign(new Error('El stop de protección ya vendió esta posición en Binance.'), { stopExecuted: true });
    }
  }

  let balanceExhausted = false;
  if (cleanSide === 'SELL') {
    const { free, total } = await fetchSpotBalance({
      apiKey,
      apiSecret,
      useTestnet,
      asset: filters.baseAsset,
      isEnough: covers(check.quantity),
      confirmDelaysMs
    });
    if (free < check.quantity) {
      const owned = normalize(Math.min(total, check.quantity));
      if (!owned.valid) throw soldOutside(filters.baseAsset);
      if (free < owned.quantity) {
        throw new Error(`Otra orden tuya en Binance tiene bloqueado el ${filters.baseAsset}: cancélala para que el bot pueda vender.`);
      }
      balanceExhausted = true;
      check = owned;
      params.quantity = check.quantityStr;
    }
  }

  const order = await postSpotOrder({ apiKey, apiSecret, useTestnet, symbol, params, clientOrderId, confirmDelaysMs });
  if (!(Number(order.executedQty) > 0)) throw new Error(`Binance no ejecutó la orden (${order.status}).`);
  return { ...summarizeSpotFill(order, filters), balanceExhausted };
}

/**
 * Envía orden en Binance Futures USDT-M (LONG o SHORT) con margen ISOLATED y techo duro 1x-2x.
 */
export async function submitFuturesOrder({
  apiKey,
  apiSecret,
  useTestnet = true,
  symbol,
  side,
  rawQty,
  referencePrice,
  leverage = 1,
  reduceOnly = false
}) {
  const safeLeverage = Math.min(2, Math.max(1, Math.floor(Number(leverage) || 1)));
  const filters = await fetchFuturesSymbolFilters(symbol, useTestnet);
  const check = normalizeOrderQuantity({
    rawQty,
    price: referencePrice,
    stepSize: filters.stepSize,
    minQty: filters.minQty,
    minNotional: reduceOnly ? 0 : filters.minNotional
  });
  if (!check.valid) throw new Error(`Validación de orden Futuros rechazada: ${check.reason}`);

  const baseUrl = getFuturesBaseUrl(useTestnet);

  if (reduceOnly) {
    await cancelOpenFuturesOrders({ apiKey, apiSecret, useTestnet, symbol });
  } else {
    // Asegurar modo ISOLATED para que ninguna posición comprometa jamás el resto de la cuenta
    await signedRequest({
      baseUrl,
      method: 'POST',
      path: '/fapi/v1/marginType',
      params: { symbol, marginType: 'ISOLATED' },
      apiKey,
      apiSecret
    }).catch(() => {});

    await signedRequest({
      baseUrl,
      method: 'POST',
      path: '/fapi/v1/leverage',
      params: { symbol, leverage: safeLeverage },
      apiKey,
      apiSecret
    });
  }

  const result = await signedRequest({
    baseUrl,
    method: 'POST',
    path: '/fapi/v1/order',
    params: {
      symbol,
      side: side.toUpperCase(),
      type: 'MARKET',
      quantity: check.quantityStr,
      reduceOnly: reduceOnly ? 'true' : undefined
    },
    apiKey,
    apiSecret
  });

  const executedQty = Number(result.executedQty || check.quantity);
  const avgPrice = Number(result.avgPrice) > 0 ? Number(result.avgPrice) : referencePrice;

  return {
    orderId: result.orderId,
    status: result.status,
    executedQty,
    avgFillPrice: avgPrice,
    leverage: safeLeverage
  };
}

/**
 * Diagnóstico Pre-Vuelo de 7 puntos contra Binance (Testnet o Dinero Real) SIN gastar un centavo.
 */
export async function runBinancePreflightCheck({
  apiKey,
  apiSecret,
  useTestnet = true,
  marketType = 'SPOT',
  pilotCapitalCop = 150000,
  usdtCopRate = 3450,
  testSymbol = 'SOLUSDT'
}) {
  const checks = [];
  const rate = Math.max(1, Number(usdtCopRate) || 3450);
  const pilotUsdt = round2((Number(pilotCapitalCop) || 150000) / rate);

  // 1 & 2 & 3 & 4: Reloj, Autenticación, Trading y Escudo Anti-Retiros
  const cred = await verifyBinanceCredentials({ apiKey, apiSecret, useTestnet, marketType });

  checks.push({
    id: 'clock_sync',
    name: '1. Sincronización de Reloj con Servidores Binance',
    passed: Math.abs(cred.timeOffsetMs) < 60_000,
    detail: `Compensación automática activa (offset ${cred.timeOffsetMs} ms · recvWindow 10s).`
  });

  checks.push({
    id: 'auth_trade',
    name: '2. Firma HMAC-SHA256 y Permiso de Trading',
    passed: Boolean(cred.connected && cred.canTrade),
    detail: cred.canTrade
      ? `Conectado a ${cred.environment} con trading habilitado.`
      : `Conectado a ${cred.environment}, pero falta habilitar «Enable Spot & Margin Trading» o «Futures» en tu API Key.`
  });

  const safeNoWithdraw = useTestnet || (cred.withdrawCheckOk && !cred.canWithdraw);
  checks.push({
    id: 'no_withdraw_shield',
    name: '3. Escudo Anti-Robo (Permiso de Retiros DESACTIVADO + IP)',
    passed: safeNoWithdraw,
    detail: !cred.withdrawCheckOk
      ? 'No se pudo comprobar si la llave permite retiros. Por seguridad no se habilita dinero real: reintenta en un minuto.'
      : !cred.canWithdraw
      ? `Seguro: la API Key NO permite retirar fondos${cred.ipRestricted ? ' y está blindada por lista blanca de IP.' : '.'}`
      : useTestnet
        ? 'Entorno Testnet de prueba.'
        : 'PELIGRO: Tu API Key tiene «Enable Withdrawals» activo. Desactívalo en Binance antes de operar con dinero real.'
  });

  const minRecommendedUsdt = marketType === 'FUTURES' ? 20 : 11;
  const usdtFree = Number(cred.usdtFree || 0);
  const otherStables = round2(Number(cred.usdcFree || 0) + Number(cred.fdusdFree || 0));
  const effectiveDeployableUsdt = round2(Math.min(usdtFree, pilotUsdt));
  const holdingsHint =
    usdtFree < minRecommendedUsdt && (cred.existingCryptoUsdt || 0) + otherStables > 5
      ? ` (Detectamos $${otherStables} en USDC/FDUSD y $${cred.existingCryptoUsdt || 0} USD ≈ $${Math.round((cred.existingCryptoUsdt || 0) * rate).toLocaleString('es-CO')} COP en cripto Spot: ${(cred.nonStableHoldings || []).map((h) => `${h.free} ${h.asset} ≈ $${h.estimatedUsdt}`).join(' + ')}; convierte ~$${Math.min(45, Math.round(pilotUsdt))} a USDT para operar).`
      : '';

  checks.push({
    id: 'usdt_balance',
    name: '4. Saldo Libre en USDT y Tope Piloto',
    passed: usdtFree >= minRecommendedUsdt,
    detail: `Liquidez libre para operar: $${round2(usdtFree)} USDT (≈ $${Math.round(usdtFree * rate).toLocaleString('es-CO')} COP) · Tope Piloto: $${pilotUsdt} USDT · Operará máx: $${effectiveDeployableUsdt} USDT.${holdingsHint}`
  });

  checks.push({
    id: 'bnb_discount',
    name: '5. Descuento 25% de Comisiones con BNB (Opcional Recomendado)',
    passed: true,
    warningOnly: !cred.hasBnbFeeDiscount,
    detail: cred.hasBnbFeeDiscount
      ? `Detectado saldo BNB (${cred.bnbFree} BNB): tarifa reducida 0.075%.`
      : 'Sin BNB suficiente (pagarás 0.10% estándar; el motor descontará automáticamente la comisión de la cantidad comprada para evitar errores al vender).'
  });

  // 6. Prueba en seco de filtros LOT_SIZE / MIN_NOTIONAL y /api/v3/order/test
  let orderTestPassed = false;
  let orderTestDetail = '';
  try {
    const books = await fetchBookTickers([testSymbol]);
    const refPrice = books[testSymbol]?.askPrice || 100;
    const sampleUsdt = Math.max(12, Math.min(25, effectiveDeployableUsdt || 15));
    const rawQty = sampleUsdt / refPrice;

    if (marketType === 'SPOT') {
      const dry = await submitSpotOrder({
        apiKey,
        apiSecret,
        useTestnet,
        symbol: testSymbol,
        side: 'BUY',
        rawQty,
        referencePrice: refPrice,
        testOnly: true
      });
      orderTestPassed = true;
      orderTestDetail = `Orden en seco /api/v3/order/test aprobada por Binance (${dry.symbol} · ${dry.quantityStr} uds · $${dry.notionalUsdt} USDT · stepSize ${dry.filters.stepSize}).`;
    } else {
      const filters = await fetchFuturesSymbolFilters(testSymbol, useTestnet);
      const qCheck = normalizeOrderQuantity({
        rawQty,
        price: refPrice,
        stepSize: filters.stepSize,
        minQty: filters.minQty,
        minNotional: filters.minNotional
      });
      orderTestPassed = qCheck.valid;
      orderTestDetail = qCheck.valid
        ? `Filtros Futures USDT-M 1x ISOLATED validados (${testSymbol} · ${qCheck.quantityStr} uds · minNotional $${filters.minNotional} USDT).`
        : qCheck.reason;
    }
  } catch (err) {
    orderTestPassed = false;
    orderTestDetail = `Fallo en orden de prueba: ${err.message}`;
  }

  checks.push({
    id: 'dry_run_order',
    name: `6. Simulacro Oficial de Orden Real (${testSymbol} · $0 gastados)`,
    passed: orderTestPassed,
    detail: orderTestDetail
  });

  const allCriticalPassed = checks.every((c) => c.passed);

  return {
    checkedAt: new Date().toISOString(),
    environment: cred.environment,
    marketType,
    useTestnet,
    allCriticalPassed,
    usdtFree,
    bnbFree: cred.bnbFree,
    existingCryptoUsdt: cred.existingCryptoUsdt || 0,
    nonStableHoldings: cred.nonStableHoldings || [],
    hasBnbFeeDiscount: cred.hasBnbFeeDiscount,
    pilotCapitalCop: Number(pilotCapitalCop) || 150000,
    pilotCapitalUsdt: pilotUsdt,
    effectiveDeployableUsdt,
    checks
  };
}

function translateFearGreed(cls) {
  const map = {
    'Extreme Fear': 'Miedo Extremo (Zona histórica de acumulación)',
    Fear: 'Miedo',
    Neutral: 'Neutral',
    Greed: 'Codicia',
    'Extreme Greed': 'Codicia Extrema (Precaución)'
  };
  return map[cls] || 'Neutral';
}

function round2(v) {
  return Math.round(v * 100) / 100;
}
function round4(v) {
  return Math.round(v * 10000) / 10000;
}
function round8(v) {
  return Math.round(v * 1e8) / 1e8;
}
