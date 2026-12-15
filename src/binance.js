/**
 * Conector Real Binance Spot & Futuros USDT-M 1x (Datos Públicos Multi-Temporalidad,
 * Funding Rates, Arbitraje Triangular BookTicker, Tasa USDTCOP Colombia y Órdenes HMAC-SHA256).
 */

import crypto from 'node:crypto';
import { normalizeOrderQuantity } from './fees.js';

export const TRACKED_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT', 'PAXGUSDT'];
export const TIMEFRAMES = ['5m', '15m', '30m', '1h'];

export const BINANCE_LIVE_URL = 'https://api.binance.com';
export const BINANCE_TESTNET_URL = 'https://testnet.binance.vision';
export const BINANCE_FAPI_LIVE_URL = 'https://fapi.binance.com';
export const BINANCE_FAPI_TESTNET_URL = 'https://testnet.binancefuture.com';

const REQUEST_TIMEOUT_MS = 8500;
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

export async function fetchKlines(symbol, interval = '15m', limit = 320) {
  const safeLimit = Math.min(1000, Math.max(50, Number(limit) || 320));
  const ttl = interval === '5m' ? 15000 : interval === '15m' ? 30000 : interval === '30m' ? 45000 : 60000;
  const cacheKey = `klines:${symbol}:${interval}:${safeLimit}`;
  const cached = getCached(cacheKey, ttl);
  if (cached) return cached;

  const url = `${BINANCE_LIVE_URL}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${safeLimit}`;
  const raw = await fetchJson(url);
  const candles = raw.map((row) => ({
    openTime: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
    closeTime: Number(row[6])
  }));
  return setCached(cacheKey, candles);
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
// CONECTOR AUTENTICADO HMAC-SHA256: BINANCE SPOT Y FUTUROS USDT-M (1x-2x MAX)
// ============================================================================

export function signPayload(queryString, apiSecret) {
  return crypto.createHmac('sha256', apiSecret).update(queryString).digest('hex');
}

async function signedRequest({ baseUrl, method = 'GET', path, params = {}, apiKey, apiSecret }) {
  if (!apiKey || !apiSecret) throw new Error('Faltan API Key o API Secret de Binance.');
  const allParams = { ...params, recvWindow: 5000, timestamp: Date.now() };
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
}

export async function verifyBinanceCredentials({ apiKey, apiSecret, useTestnet = true, marketType = 'SPOT' }) {
  if (marketType === 'FUTURES') {
    const acc = await signedRequest({
      baseUrl: getFuturesBaseUrl(useTestnet),
      method: 'GET',
      path: '/fapi/v2/account',
      apiKey,
      apiSecret
    });
    return {
      connected: true,
      environment: useTestnet ? 'BINANCE_FUTURES_TESTNET' : 'BINANCE_FUTURES_LIVE_1X',
      canTrade: Boolean(acc.canTrade),
      canWithdraw: Boolean(acc.canWithdraw),
      balances: (acc.assets || [])
        .filter((a) => Number(a.walletBalance) > 0 || a.asset === 'USDT')
        .map((a) => ({ asset: a.asset, free: Number(a.availableBalance), locked: Number(a.initialMargin) }))
    };
  }

  const account = await signedRequest({
    baseUrl: getBaseUrl(useTestnet),
    method: 'GET',
    path: '/api/v3/account',
    apiKey,
    apiSecret
  });
  const interesting = new Set(['USDT', 'COP', 'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'AVAX', 'PAXG']);
  const balances = (account.balances || [])
    .filter((b) => interesting.has(b.asset) || Number(b.free) > 0 || Number(b.locked) > 0)
    .map((b) => ({ asset: b.asset, free: Number(b.free), locked: Number(b.locked) }));

  return {
    connected: true,
    environment: useTestnet ? 'BINANCE_SPOT_TESTNET' : 'BINANCE_SPOT_LIVE',
    canTrade: Boolean(account.canTrade),
    canWithdraw: Boolean(account.canWithdraw),
    balances
  };
}

export async function fetchSymbolFilters(symbol, useTestnet = true) {
  const baseUrl = getBaseUrl(useTestnet);
  const info = await fetchJson(`${baseUrl}/api/v3/exchangeInfo?symbol=${encodeURIComponent(symbol)}`);
  const sym = info?.symbols?.[0];
  if (!sym) throw new Error(`Símbolo ${symbol} no encontrado en Binance.`);
  const lot = sym.filters.find((f) => f.filterType === 'LOT_SIZE') || {};
  const notional =
    sym.filters.find((f) => f.filterType === 'NOTIONAL') ||
    sym.filters.find((f) => f.filterType === 'MIN_NOTIONAL') ||
    {};
  return {
    symbol,
    stepSize: Number(lot.stepSize) || 0.00001,
    minQty: Number(lot.minQty) || 0.00001,
    minNotional: Number(notional.minNotional) || 5.0
  };
}

export async function submitSpotOrder({
  apiKey,
  apiSecret,
  useTestnet = true,
  symbol,
  side,
  rawQty,
  referencePrice,
  testOnly = false
}) {
  const filters = await fetchSymbolFilters(symbol, useTestnet);
  const check = normalizeOrderQuantity({
    rawQty,
    price: referencePrice,
    stepSize: filters.stepSize,
    minQty: filters.minQty,
    minNotional: filters.minNotional
  });
  if (!check.valid) throw new Error(`Validación de orden Spot rechazada: ${check.reason}`);

  const baseUrl = getBaseUrl(useTestnet);
  const orderParams = { symbol, side: side.toUpperCase(), type: 'MARKET', quantity: check.quantity };

  await signedRequest({ baseUrl, method: 'POST', path: '/api/v3/order/test', params: orderParams, apiKey, apiSecret });
  if (testOnly) {
    return { testedOnly: true, symbol, side: orderParams.side, quantity: check.quantity, notionalUsdt: check.notionalUsdt };
  }

  const result = await signedRequest({ baseUrl, method: 'POST', path: '/api/v3/order', params: orderParams, apiKey, apiSecret });
  return {
    testedOnly: false,
    orderId: result.orderId,
    status: result.status,
    executedQty: Number(result.executedQty || check.quantity),
    cummulativeQuoteQty: Number(result.cummulativeQuoteQty || check.notionalUsdt)
  };
}

/**
 * Envía orden en Binance Futures USDT-M (LONG o SHORT) con techo duro de apalancamiento 1x-2x.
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
  const check = normalizeOrderQuantity({
    rawQty,
    price: referencePrice,
    stepSize: 0.001,
    minQty: 0.001,
    minNotional: 5.0
  });
  if (!check.valid) throw new Error(`Validación de orden Futuros rechazada: ${check.reason}`);

  const baseUrl = getFuturesBaseUrl(useTestnet);
  await signedRequest({
    baseUrl,
    method: 'POST',
    path: '/fapi/v1/leverage',
    params: { symbol, leverage: safeLeverage },
    apiKey,
    apiSecret
  });

  const result = await signedRequest({
    baseUrl,
    method: 'POST',
    path: '/fapi/v1/order',
    params: {
      symbol,
      side: side.toUpperCase(),
      type: 'MARKET',
      quantity: check.quantity,
      reduceOnly: reduceOnly ? 'true' : undefined
    },
    apiKey,
    apiSecret
  });

  return {
    orderId: result.orderId,
    status: result.status,
    executedQty: Number(result.executedQty || check.quantity),
    leverage: safeLeverage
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
