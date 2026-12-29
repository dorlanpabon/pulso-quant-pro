import test from 'node:test';
import assert from 'node:assert/strict';

import {
  submitSpotOrder,
  placeExchangeProtectiveStop,
  fetchSpotOrder,
  cancelSpotOrder,
  verifyBinanceCredentials,
  runBinancePreflightCheck
} from '../src/binance.js';
import { createFakeBinance } from './fake-binance.js';

const AUTH = { apiKey: 'k', apiSecret: 's', useTestnet: false, symbol: 'BTCUSDT' };
const SIN_ESPERA = [0, 0, 0];

function setup(t, opts) {
  const ex = createFakeBinance(opts);
  t.mock.method(globalThis, 'fetch', ex.fetch);
  return ex;
}

test('comprar envía una sola orden a mercado y descuenta la comisión cobrada en BTC', async (t) => {
  const ex = setup(t);
  const res = await submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000 });
  assert.deepEqual(ex.orders.map((o) => o.type), ['MARKET']);
  assert.equal(res.netQty, 0.0001998);
  assert.equal(res.costUsdt, 10);
  assert.ok(Math.abs(res.commissionUsdt - 0.01) < 1e-9);
});

test('la comisión pagada en BNB cuenta como costo de la compra', async (t) => {
  setup(t, { feeAsset: 'BNB' });
  const res = await submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000 });
  assert.equal(res.netQty, 0.0002);
  assert.equal(res.costUsdt, 10.0075);
});

test('si se corta la red y Binance sí ejecutó, usa esa ejecución y no compra dos veces', async (t) => {
  const ex = setup(t);
  ex.failNextOrder = 'timeout-ejecutada';
  const res = await submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA });
  assert.equal(ex.filled('BUY').length, 1);
  assert.equal(res.netQty, 0.0001998);
});

test('si se corta la red y la orden nunca llegó, avisa sin reenviarla', async (t) => {
  const ex = setup(t);
  ex.failNextOrder = 'timeout-perdida';
  await assert.rejects(
    submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA }),
    (err) => /no se ejecutó/.test(err.message) && !err.unknownStatus
  );
  assert.equal(ex.orders.length, 0);
});

test('si no se puede saber qué pasó con la orden, lo marca como sin confirmar', async (t) => {
  const ex = setup(t);
  await submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000 });
  const realFetch = ex.fetch;
  globalThis.fetch.mock.mockImplementation(async (url, opts) => {
    if (opts?.method === 'POST' && url.includes('/api/v3/order?')) ex.offline = true;
    return realFetch(url, opts);
  });
  await assert.rejects(
    submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA }),
    (err) => err.unknownStatus === true
  );
});

test('una orden sin confirmar se puede consultar después con el id que puso el bot', async (t) => {
  const ex = setup(t);
  await submitSpotOrder({ ...AUTH, side: 'BUY', rawQty: 0.0002, referencePrice: 50_000, clientOrderId: 'pulso-compra-1' });
  assert.equal((await fetchSpotOrder({ ...AUTH, orderId: 'pulso-compra-1' })).netQty, 0.0001998);
  assert.equal(await fetchSpotOrder({ ...AUTH, orderId: 'pulso-nunca-llego' }), null);
  assert.equal(ex.orders.length, 1);
});

test('vender cancela solo el stop del bot y respeta las órdenes manuales del usuario', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  const manual = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0005, stopPrice: 40_000 });
  const bot = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0002, stopPrice: 37_500 });
  await submitSpotOrder({ ...AUTH, side: 'SELL', rawQty: 0.0002, referencePrice: 50_000, cancelOrderId: bot.stopOrderId });
  assert.deepEqual(ex.openOrders().map((o) => o.orderId), [manual.stopOrderId]);
  assert.equal(ex.filled('SELL').length, 1);
});

test('si el stop ya vendió, no vende otra vez', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  const bot = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0002, stopPrice: 37_500 });
  ex.triggerStops(37_000);
  await assert.rejects(
    submitSpotOrder({ ...AUTH, side: 'SELL', rawQty: 0.0002, referencePrice: 37_000, cancelOrderId: bot.stopOrderId }),
    (err) => err.stopExecuted === true
  );
  assert.equal(ex.filled('SELL').length, 1);
  const order = await fetchSpotOrder({ ...AUTH, orderId: bot.stopOrderId });
  assert.equal(order.executedQty, 0.0002);
  assert.ok(Math.abs(order.netQuoteQty - 7.4 * 0.999) < 1e-9);
});

test('el stop de protección se ejecuta a mercado y se cancela sin tocar los demás', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  const manual = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0005, stopPrice: 38_000 });
  await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0004, stopPrice: 37_500, clientOrderId: 'pulso-stop-1' });
  assert.deepEqual(ex.openOrders().map((o) => o.type), ['STOP_LOSS', 'STOP_LOSS']);
  assert.equal((await cancelSpotOrder({ ...AUTH, orderId: 'pulso-stop-1' })).executedQty, 0);
  assert.deepEqual(ex.openOrders().map((o) => o.orderId), [manual.stopOrderId]);
  assert.equal((await cancelSpotOrder({ ...AUTH, orderId: 'pulso-nunca-llego' })).executedQty, 0);
});

test('si parte del BTC ya se vendió por fuera, vende solo lo que queda y lo dice', async (t) => {
  const ex = setup(t, { btc: 0.0003 });
  const res = await submitSpotOrder({ ...AUTH, side: 'SELL', rawQty: 0.0005, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA });
  assert.equal(ex.filled('SELL')[0].qty, 0.0003);
  assert.equal(res.balanceExhausted, true);
});

test('si ya no queda BTC en la cuenta, no envía la venta', async (t) => {
  const ex = setup(t, { btc: 0 });
  await assert.rejects(
    submitSpotOrder({ ...AUTH, side: 'SELL', rawQty: 0.0005, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA }),
    (err) => err.nothingToSell === true
  );
  assert.equal(ex.orders.length, 0);
});

test('un saldo atrasado no se confunde con BTC vendido por fuera', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  const bot = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.001, stopPrice: 37_500 });
  ex.staleBalances = 1;
  const res = await submitSpotOrder({
    ...AUTH,
    side: 'SELL',
    rawQty: 0.001,
    referencePrice: 50_000,
    cancelOrderId: bot.stopOrderId,
    confirmDelaysMs: SIN_ESPERA
  });
  assert.equal(res.executedQty, 0.001);
  assert.equal(res.balanceExhausted, false);
});

test('si otra orden tuya bloquea el BTC, avisa en vez de darlo por vendido', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.001, stopPrice: 40_000 });
  await assert.rejects(
    submitSpotOrder({ ...AUTH, side: 'SELL', rawQty: 0.001, referencePrice: 50_000, confirmDelaysMs: SIN_ESPERA }),
    (err) => /bloqueado/.test(err.message) && !err.nothingToSell
  );
  assert.equal(ex.filled('SELL').length, 0);
});

test('el stop cubre el BTC que de verdad queda en la cuenta', async (t) => {
  const ex = setup(t, { btc: 0.00084915 });
  const res = await placeExchangeProtectiveStop({ ...AUTH, quantity: 0.0012, stopPrice: 37_500, confirmDelaysMs: SIN_ESPERA });
  assert.equal(res.placed, true);
  assert.equal(ex.openOrders()[0].qty, 0.00084);
});

test('un stop se puede probar sin dejar ninguna orden', async (t) => {
  const ex = setup(t, { btc: 0.001 });
  const probe = (quantity) => placeExchangeProtectiveStop({ ...AUTH, quantity, stopPrice: 37_500, testOnly: true });
  assert.match((await probe(0.0001)).reason, /mínimo de Binance/);
  assert.equal((await probe(0.0002)).reason, undefined);
  assert.equal(ex.orders.length, 0);
});

test('si no se puede comprobar el permiso de retiros, queda como no verificado', async (t) => {
  const ex = setup(t);
  assert.equal((await verifyBinanceCredentials({ ...AUTH })).withdrawCheckOk, true);
  ex.restrictionsDown = true;
  assert.equal((await verifyBinanceCredentials({ ...AUTH })).withdrawCheckOk, false);
});

test('el pre-vuelo falla si no se puede comprobar el permiso de retiros y solo cuenta USDT como saldo', async (t) => {
  const ex = setup(t, { usdt: 44 });
  const check = (res, id) => res.checks.find((c) => c.id === id);
  const args = { ...AUTH, usdtCopRate: 3450, testSymbol: 'BTCUSDT' };
  const ok = await runBinancePreflightCheck(args);
  assert.equal(ok.allCriticalPassed, true);
  assert.equal(ok.usdtFree, 44);
  ex.restrictionsDown = true;
  const unknown = await runBinancePreflightCheck(args);
  assert.equal(check(unknown, 'no_withdraw_shield').passed, false);
  assert.equal(unknown.allCriticalPassed, false);
});
