import test from 'node:test';
import assert from 'node:assert/strict';

import { fetchRecentCandles } from '../src/binance.js';
import { CANDLE_MS, REBOUND, evaluatePanic, exitReason, pickCoins, planPurchases, reboundTarget } from '../src/rebound.js';

const NOW = Date.UTC(2026, 0, 5, 12, 0); // apertura de la vela en curso
const LAST = NOW - CANDLE_MS; // última vela cerrada

/** 20 velas planas en 100 y luego un cierre por cada valor; la última de la lista es la última cerrada. */
function coin(...closes) {
  const all = [...Array(20 - closes.length).fill(100), ...closes];
  const candles = all.map((close, i) => {
    const open = i ? all[i - 1] : 100;
    return { openTime: LAST - (all.length - 1 - i) * CANDLE_MS, open, close, high: Math.max(open, close), low: Math.min(open, close) };
  });
  return [...candles, { openTime: NOW, open: all.at(-1), close: 1, high: all.at(-1), low: 1 }]; // vela en curso: no cuenta
}
const market = (coins) => Object.fromEntries(coins.map((candles, i) => [`C${i}USDT`, candles]));

test('una moneda que se hunde sola no es pánico: no se compra', () => {
  const { panic, candidates } = evaluatePanic(market([coin(80, 60, 40), coin(), coin(), coin(), coin()]), LAST);
  assert.equal(panic, false);
  assert.deepEqual(candidates, []);
});

test('pánico: compra primero lo que más cayó y solo lo que cayó tanto como el límite del mercado', () => {
  const { panic, windows, candidates } = evaluatePanic(market([coin(96), coin(94), coin(90), coin(96.4), coin(99)]), LAST);
  assert.equal(panic, true);
  assert.deepEqual(windows.map((w) => [w.minutes, w.dropPct, Math.round(w.marketPct * 10) / 10, w.panic]), [[15, 3.5, -4, true], [30, 5, -4, false], [60, 6, -4, false], [60, 3, -4, false]]);
  assert.deepEqual(candidates.map((c) => c.symbol), ['C2USDT', 'C1USDT', 'C0USDT', 'C3USDT']);
  assert.equal(Math.round(candidates[0].dropPct), -10);
});

test('una caída lenta cuenta en la ventana de una hora', () => {
  const slow = coin(99.4, 98.9, 98.4, 97.9, 97.4, 96.9, 96.4, 95.9, 95.4, 94.9, 94.4, 93.9);
  const { windows } = evaluatePanic(market([slow, slow, slow]), LAST);
  assert.deepEqual(windows.map((w) => w.panic), [false, false, true, false]);
});

test('una caída más suave (3% en una hora) solo es señal con BTC sobre 2 o más de sus 4 promedios', () => {
  const soft = market([coin(97.1), coin(96.8), coin(96.5), coin(99), coin(96.9)]);
  const signal = (btcTrend) => {
    const { panic, windows, candidates } = evaluatePanic(soft, LAST, btcTrend);
    return [panic, windows[3].active, candidates.map((c) => c.symbol)];
  };
  assert.deepEqual(signal(0.5), [true, true, ['C2USDT', 'C1USDT', 'C4USDT']]);
  assert.deepEqual(signal(0.25), [false, false, []]);
  assert.deepEqual(signal(undefined), [false, false, []], 'sin saber cómo está BTC no compra');
});

test('sin velas de la mayoría de las monedas no hay señal', () => {
  const old = coin(90).map((c) => ({ ...c, openTime: c.openTime - CANDLE_MS * 5 }));
  assert.equal(evaluatePanic(market([coin(90), old, old]), LAST).panic, false);
  const gap = coin(90).filter((c) => c.openTime !== LAST - 3 * CANDLE_MS); // falta una vela: el cambio de 15 min no se puede medir
  assert.equal(evaluatePanic(market([gap, gap, gap]), LAST).windows[0].marketPct, null);
});

test('velas: vuelve a pedir la moneda que falló, pero no insiste si Binance pide bajar el ritmo', async (t) => {
  const asked = [];
  let failures = [500];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const symbol = new URL(url).searchParams.get('symbol');
    asked.push(symbol);
    const status = (symbol === 'XRPUSDT' && failures.shift()) || 200;
    return new Response(status === 200 ? '[[0,"1","1","1","1"]]' : '{}', { status });
  });
  assert.deepEqual(Object.keys(await fetchRecentCandles(['BTCUSDT', 'XRPUSDT'])).sort(), ['BTCUSDT', 'XRPUSDT']);
  assert.deepEqual(asked, ['BTCUSDT', 'XRPUSDT', 'XRPUSDT']);
  failures = [429];
  await assert.rejects(fetchRecentCandles(['XRPUSDT']), /429/);
  assert.equal(asked.length, 4);
});

test('objetivo: recuperar la mitad de lo caído desde el máximo de la última hora', () => {
  const [candidate] = evaluatePanic(market([coin(104, 96, 90), coin(90), coin(90)]), LAST).candidates;
  assert.equal(candidate.high, 104);
  assert.equal(reboundTarget({ entryPrice: 90, high: 104 }), 97);
});

test('vende al cerrar sobre el objetivo o a las 4 horas', () => {
  const position = { target: 97, exitAt: NOW + REBOUND.maxHoldMs };
  assert.equal(exitReason(position, { close: 96.9, high: 99 }, NOW + CANDLE_MS), null);
  assert.equal(exitReason(position, { close: 97 }, NOW + CANDLE_MS), 'REBOUND_TARGET');
  assert.equal(exitReason(position, { close: 80 }, NOW + REBOUND.maxHoldMs), 'REBOUND_TIME');
  assert.equal(exitReason(position, null, NOW + REBOUND.maxHoldMs), 'REBOUND_TIME', 'sin vela también vence');
});

test('compras: 4 partes iguales, máximo 2 por vela, sin repetir moneda ni usar las vetadas', () => {
  const candidates = ['A', 'B', 'C', 'D', 'E'].map((symbol) => ({ symbol }));
  const plan = (o) => planPurchases({ candidates, heldSymbols: [], vetoedSymbols: [], equityUsdt: 100, cashUsdt: 100, ...o }).map((p) => [p.symbol, p.usdt]);
  assert.deepEqual(plan(), [['A', 25], ['B', 25]]);
  assert.deepEqual(plan({ heldSymbols: ['A'], vetoedSymbols: ['B'], cashUsdt: 75 }), [['C', 25], ['D', 25]]);
  assert.deepEqual(plan({ heldSymbols: ['X', 'Y', 'Z'], cashUsdt: 20 }), [['A', 20]], 'usa lo que queda');
  assert.deepEqual(plan({ heldSymbols: ['W', 'X', 'Y', 'Z'], cashUsdt: 25 }), []);
  assert.deepEqual(plan({ maxOrderUsdt: 12 }), [['A', 12], ['B', 12]], 'respeta el máximo por orden');
  assert.deepEqual(plan({ maxOrderUsdt: 7 }), []);
});

test('con poco capital abre menos posiciones, porque su stop debe llegar al mínimo de Binance', () => {
  const candidates = ['A', 'B', 'C'].map((symbol) => ({ symbol }));
  const plan = (equityUsdt) => planPurchases({ candidates, heldSymbols: [], vetoedSymbols: [], equityUsdt, cashUsdt: equityUsdt }).map((p) => p.usdt);
  assert.deepEqual(plan(44), [11, 11]);
  assert.deepEqual(plan(20), [10, 10]);
  assert.deepEqual(plan(12), [12]);
  assert.deepEqual(plan(7), []);
});

test('monedas: las más negociadas en USDT, sin dólares o euros digitales, oro, copias de BTC ni acciones', () => {
  const volumes = { ETHBTC: 999, BTCUSDT: 900, USDCUSDT: 800, RWUSDUSDT: 790, BNBUSDT: 700, NVDABUSDT: 640, PAXGUSDT: 630, EURUSDT: 620, WBTCUSDT: 500, SHIBUSDT: 400, SYRUPUSDT: 300, NEUROUSDT: 200 };
  assert.deepEqual(pickCoins(volumes, 10), ['BTCUSDT', 'BNBUSDT', 'SHIBUSDT', 'SYRUPUSDT', 'NEUROUSDT']);
  assert.deepEqual(pickCoins(volumes, 2), ['BTCUSDT', 'BNBUSDT']);
});
