/**
 * Script CLI v3.0: Audita las 4 temporalidades (5m, 15m, 30m, 1h) sobre velas reales de Binance
 * con operación Bidireccional (LONG + SHORT 1x) + Cosecha Parcial TP1 (60% + Break-Even).
 */

import { TRACKED_SYMBOLS, fetchKlines, fetchColombiaMarketContext } from './binance.js';
import { runTournament } from './backtest.js';
import { getEffectiveFeeRate } from './fees.js';
import { TIMEFRAMES } from './ai-brain.js';

async function main() {
  const capitalCop = Number(process.argv[2]) || 150000;
  const feeRate = getEffectiveFeeRate('bnb_discount', 'taker');
  const ctx = await fetchColombiaMarketContext();

  console.log('=== PULSO QUANT PRO v3.0 — TORNEO MULTI-TEMPORALIDAD (5m · 15m · 30m · 1h) ===');
  console.log(`Capital base: $${capitalCop.toLocaleString('es-CO')} COP | USDTCOP: $${ctx.usdtCopRate} COP | Fear & Greed: ${ctx.fearGreed.value}`);
  console.log('Modo: Bidireccional (LONG + SHORT 1x) + Cosecha Parcial TP1 (60% + Stop Break-Even)\n');

  const summaryRows = [];

  for (const tf of TIMEFRAMES) {
    const klinesArr = await Promise.all(TRACKED_SYMBOLS.map((sym) => fetchKlines(sym, tf, 500)));
    const klinesBySymbol = {};
    TRACKED_SYMBOLS.forEach((sym, idx) => {
      klinesBySymbol[sym] = klinesArr[idx];
    });

    const t = runTournament({
      klinesBySymbol,
      interval: tf,
      capitalCop,
      usdtCopRate: ctx.usdtCopRate,
      feeRate,
      slippageRate: 0.0003,
      allowShort: true,
      enablePartialTp1: true
    });

    const w = t.winner;
    summaryRows.push({
      Temp: tf,
      Aprobadas: `${t.approvedCount}/${t.totalCombinations}`,
      MejorPar: w?.symbol || '--',
      Estrategia: w?.shortName || '--',
      Ops: w?.totalTrades ?? 0,
      'WinRate%': `${w?.winRatePct ?? 0}%`,
      'Neto COP': `${(w?.netPnlCop ?? 0) >= 0 ? '+' : ''}$${Math.round(w?.netPnlCop ?? 0).toLocaleString('es-CO')}`,
      'Ret%': `${(w?.netReturnPct ?? 0) >= 0 ? '+' : ''}${w?.netReturnPct ?? 0}%`,
      'OOS%': `${(w?.outOfSample?.netReturnPct ?? 0) >= 0 ? '+' : ''}${w?.outOfSample?.netReturnPct ?? 0}%`,
      PF: w?.profitFactor ?? 0,
      Veredicto: w?.verdict || '--'
    });
  }

  console.table(summaryRows);
}

main().catch((err) => {
  console.error('Error ejecutando torneo MTF:', err.message);
  process.exitCode = 1;
});
