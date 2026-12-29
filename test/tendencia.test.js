import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateTrend, planTrendRebalance, simulateTrend } from '../src/trend.js';
import { dailyCandles } from './velas.js';

const flat = (days, price) => Array.from({ length: days }, () => price);

test('la vela del día en curso no cuenta para decidir', () => {
  const signal = evaluateTrend(dailyCandles([...flat(250, 100), 120, 50]));
  assert.equal(signal.close, 120);
  assert.equal(signal.targetFraction, 1);
});

test('sin 200 días cerrados no hay señal', () => {
  assert.equal(evaluateTrend(dailyCandles(flat(200, 100))).ready, false);
  assert.equal(evaluateTrend(dailyCandles(flat(201, 100))).ready, true);
});

test('la exposición es la fracción de medias que el cierre supera', () => {
  const fall = Array.from({ length: 201 }, (_, i) => 200 - i * 0.5);
  const signal = evaluateTrend(dailyCandles([...fall, 118, 118]));
  assert.deepEqual(signal.averages.map((a) => a.above), [true, false, false, false]);
  assert.equal(signal.targetFraction, 0.25);
});

test('el plan de órdenes respeta el objetivo, el efectivo y los mínimos de Binance', () => {
  const plan = (targetFraction, cashUsdt, heldUsdt) => planTrendRebalance({ targetFraction, cashUsdt, heldUsdt });
  assert.deepEqual(plan(0.5, 44, 0), { side: 'BUY', usdt: 22 });
  assert.deepEqual(plan(0.25, 22, 22), { side: 'SELL', usdt: 11 });
  assert.deepEqual(plan(0, 22, 22), { side: 'SELL_ALL', usdt: 22 });
  assert.equal(plan(0, 40, 4), null, 'por debajo de $5 Binance no deja vender');
  assert.equal(plan(0.5, 24, 20), null, 'un cambio menor al mínimo no paga comisión');
  assert.equal(plan(0.5, 1040, 960), null, 'un cambio menor al 5% no paga comisión');
  assert.equal(plan(0.25, 30, 0), null, 'con $7.50 su stop, 25% más abajo, no llegaría a los $5 mínimos');
  assert.deepEqual(plan(0.25, 34, 0), { side: 'BUY', usdt: 8.5 });
  assert.deepEqual(plan(0.25, 10, 10), { side: 'SELL_ALL', usdt: 10 });
});

test('la simulación compra al día siguiente de la señal: no gana el salto que la produjo', () => {
  const res = simulateTrend({ candles: dailyCandles([...flat(230, 100), ...flat(30, 200)]), capitalUsdt: 1000, feeRate: 0.001, slippageRate: 0 });
  assert.equal(res.orders, 1);
  assert.ok(res.finalUsdt < 1000 && res.finalUsdt > 995, `final ${res.finalUsdt}`);
});

test('en una caída larga la regla sale a USDT y pierde mucho menos que mantener', () => {
  const up = Array.from({ length: 300 }, (_, i) => 100 * 1.005 ** i);
  const peak = up.at(-1);
  const down = Array.from({ length: 200 }, (_, i) => peak * 0.99 ** (i + 1));
  const res = simulateTrend({ candles: dailyCandles([...up, ...down]), capitalUsdt: 1000 });
  assert.ok(res.total.rule.maxDrawdownPct < 25, `regla ${res.total.rule.maxDrawdownPct}`);
  assert.ok(res.total.hold.maxDrawdownPct > 80, `mantener ${res.total.hold.maxDrawdownPct}`);
});

test('el stop de emergencia vende en un desplome de un solo día', () => {
  const candles = dailyCandles([...flat(230, 100), ...flat(5, 110), 105, 105]);
  candles[234].low = 60;
  const res = simulateTrend({ candles, capitalUsdt: 1000 });
  assert.equal(res.stops, 1);
});
