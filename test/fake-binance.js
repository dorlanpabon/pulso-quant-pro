/**
 * Binance Spot en memoria para pruebas: ejecuta órdenes a mercado, guarda stops y responde como la API real.
 * No es un mock de llamadas: las pruebas comprueban el saldo y las órdenes que quedan en la cuenta.
 */
export function createFakeBinance({ price = 50_000, usdt = 100, btc = 0, feeAsset = 'BTC' } = {}) {
  const prices = { BTCUSDT: price };
  const coins = { BTC: btc };
  const ex = {
    prices,
    coins,
    get price() { return prices.BTCUSDT; },
    set price(value) { prices.BTCUSDT = value; },
    get btc() { return coins.BTC; },
    set btc(value) { coins.BTC = value; },
    usdt,
    feeAsset, // 'BTC': se cobra en la moneda comprada
    candles: {}, // velas de 5 min por par
    dailyVolumes: {}, // USDT negociados por día en cada par
    stepSizes: {}, // lote mínimo de los pares que no usan 0.00001
    orders: [],
    offline: false,
    keyRejected: false, // la IP cambió o la llave ya no sirve
    failNextOrder: null, // 'timeout-ejecutada' | 'timeout-perdida' | 'corte' (ejecuta y se cae la red) | 'rechazo-stop'
    staleBalances: 0, // lecturas de saldo que todavía muestran la cuenta de antes de cancelar una orden
    tradesDelayed: false, // myTrades aún no publica las comisiones
    uid: 1,
    withdrawalsEnabled: false,
    restrictionsDown: false
  };
  let nextId = 1000;
  const dailyRow = (openTime, volume) => [openTime, '1', '1', '1', '1', '1', openTime + 86_399_999, String(volume), 1, '1', '1'];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const fail = (code, msg, status = 400) => json({ code, msg }, status);
  const view = (o) => ({
    symbol: o.symbol,
    orderId: o.orderId,
    clientOrderId: o.clientOrderId,
    side: o.side,
    type: o.type,
    status: o.status,
    origQty: String(o.qty),
    executedQty: String(o.executedQty),
    cummulativeQuoteQty: String(o.quote)
  });

  const baseOf = (symbol) => symbol.replace('USDT', '');
  ex.execute = (o, px = prices[o.symbol]) => {
    const base = baseOf(o.symbol);
    o.executedQty = o.qty;
    o.quote = Number((o.qty * px).toFixed(8));
    o.status = 'FILLED';
    const inBase = o.side === 'BUY' && ex.feeAsset === 'BTC';
    const fee = ex.feeAsset === 'BNB' ? 0.00001 : inBase ? o.qty * 0.001 : o.quote * 0.001;
    const asset = ex.feeAsset === 'BNB' ? 'BNB' : inBase ? base : 'USDT';
    o.fills = [{ price: String(px), qty: String(o.qty), commission: fee.toFixed(8), commissionAsset: asset }];
    if (o.side === 'BUY') {
      ex.usdt -= o.quote;
      coins[base] = (coins[base] || 0) + o.qty - (asset === base ? Number(fee.toFixed(8)) : 0);
    } else {
      ex.usdt += o.quote - (asset === 'USDT' ? Number(fee.toFixed(8)) : 0);
      coins[base] -= o.qty;
    }
  };
  ex.triggerStops = (px, symbol = 'BTCUSDT') => {
    prices[symbol] = px;
    for (const o of ex.orders) if (o.symbol === symbol && o.status === 'NEW' && o.stopPrice >= px) ex.execute(o, px);
  };
  ex.openOrders = () => ex.orders.filter((o) => o.status === 'NEW');
  ex.filled = (side) => ex.orders.filter((o) => o.status === 'FILLED' && o.side === side);

  const locked = (base) => ex.openOrders().reduce((a, o) => a + (o.side === 'SELL' && baseOf(o.symbol) === base ? o.qty : 0), 0);
  const account = () => ({
    uid: ex.uid,
    canTrade: true,
    canWithdraw: true,
    balances: [
      { asset: 'USDT', free: String(ex.usdt), locked: '0' },
      ...Object.keys(coins).map((asset) => ({ asset, free: String(coins[asset] - locked(asset)), locked: String(locked(asset)) }))
    ]
  });
  let accountBeforeCancel = null;
  const find = (p) =>
    ex.orders.find((o) => (p.orderId ? String(o.orderId) === p.orderId : o.clientOrderId === p.origClientOrderId));

  const routes = {
    'GET /api/v3/time': () => json({ serverTime: Date.now() }),
    'GET /api/v3/exchangeInfo': (p) =>
      json({
        symbols: [
          {
            symbol: p.symbol,
            baseAsset: p.symbol.replace('USDT', ''),
            quoteAsset: 'USDT',
            orderTypes: ['LIMIT', 'LIMIT_MAKER', 'MARKET', 'STOP_LOSS', 'STOP_LOSS_LIMIT'],
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.01000000' },
              { filterType: 'LOT_SIZE', minQty: ex.stepSizes[p.symbol] || '0.00001000', stepSize: ex.stepSizes[p.symbol] || '0.00001000' },
              { filterType: 'NOTIONAL', minNotional: '5.00000000' }
            ]
          }
        ]
      }),
    'GET /api/v3/ticker/bookTicker': (p) =>
      json(JSON.parse(p.symbols).map((symbol) => ({ symbol, bidPrice: String(prices[symbol]), askPrice: String(prices[symbol]), bidQty: '1', askQty: '1' }))),
    'GET /api/v3/ticker/24hr': () => json(Object.entries(ex.dailyVolumes).map(([symbol, volume]) => ({ symbol, quoteVolume: String(volume) }))),
    'GET /api/v3/klines': (p) => {
      if (p.interval === '1d') {
        const today = Math.floor(Date.now() / 86_400_000);
        return json(Array.from({ length: Number(p.limit) }, (_, i) => dailyRow((today - Number(p.limit) + 1 + i) * 86_400_000, ex.dailyVolumes[p.symbol])));
      }
      return json((ex.candles[p.symbol] || []).slice(-Number(p.limit)).map((c) => [c.openTime, c.open, c.high, c.low, c.close, 1, c.openTime + 299_999, 1, 1, 1, 1].map((v, i) => (i % 6 ? String(v) : v))));
    },
    'GET /sapi/v1/account/apiRestrictions': () =>
      ex.restrictionsDown
        ? fail(-1000, 'down', 500)
        : json({ enableWithdrawals: ex.withdrawalsEnabled, ipRestrict: true, enableSpotAndMarginTrading: true }),
    'GET /api/v3/account': () => {
      if (!accountBeforeCancel || !ex.staleBalances) return json(account());
      ex.staleBalances -= 1;
      return json(accountBeforeCancel);
    },
    'POST /api/v3/order/test': () => json({}),
    'POST /api/v3/order': (p) => {
      const mode = ex.failNextOrder;
      if (mode === 'rechazo-stop' && p.type.startsWith('STOP')) {
        ex.failNextOrder = null;
        return fail(-1013, 'Filter failure');
      }
      if (mode === 'timeout-perdida') {
        ex.failNextOrder = null;
        throw new DOMException('timeout', 'AbortError');
      }
      if (p.type.startsWith('STOP') && Number(p.stopPrice) >= prices[p.symbol]) return fail(-2010, 'Stop price would trigger immediately.');
      const o = {
        symbol: p.symbol,
        orderId: ++nextId,
        clientOrderId: p.newClientOrderId || `auto-${nextId}`,
        side: p.side,
        type: p.type,
        qty: Number(p.quantity),
        stopPrice: Number(p.stopPrice) || null,
        executedQty: 0,
        quote: 0,
        status: 'NEW',
        fills: []
      };
      if (p.side === 'SELL' && o.qty > (coins[baseOf(p.symbol)] || 0) - locked(baseOf(p.symbol)) + 1e-10) return fail(-2010, 'Account has insufficient balance for requested action.');
      if (p.side === 'BUY' && o.qty * prices[p.symbol] > ex.usdt + 1e-8) return fail(-2010, 'Account has insufficient balance for requested action.');
      ex.orders.push(o);
      if (o.type === 'MARKET') ex.execute(o);
      if (mode === 'timeout-ejecutada' || mode === 'corte') {
        ex.failNextOrder = null;
        ex.offline = mode === 'corte';
        throw new DOMException('timeout', 'AbortError');
      }
      return json({ ...view(o), fills: o.fills });
    },
    'GET /api/v3/order': (p) => (find(p) ? json(view(find(p))) : fail(-2013, 'Order does not exist.')),
    'DELETE /api/v3/order': (p) => {
      const o = find(p);
      if (!o || o.status !== 'NEW') return fail(-2011, 'Unknown order sent.');
      accountBeforeCancel = account();
      o.status = 'CANCELED';
      return json(view(o));
    },
    'GET /api/v3/myTrades': (p) => json(((!ex.tradesDelayed && find(p)?.fills) || []).map((f) => ({ ...f, orderId: Number(p.orderId) })))
  };

  ex.fetch = async (url, { method = 'GET' } = {}) => {
    const u = new URL(url);
    if (ex.offline) throw new TypeError('fetch failed');
    if (ex.keyRejected && u.searchParams.has('signature')) return fail(-2015, 'Invalid API-key, IP, or permissions for action.', 401);
    const route = routes[`${method} ${u.pathname}`];
    if (!route) throw new Error(`Llamada inesperada a Binance: ${method} ${u.pathname}`);
    return route(Object.fromEntries(u.searchParams));
  };
  return ex;
}
