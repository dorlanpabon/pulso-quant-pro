/**
 * Motor exacto de comisiones, conversión COP/USDT y filtros Binance Spot Colombia.
 */

export const FEE_TIERS = {
  standard: {
    id: 'standard',
    label: 'Binance Spot Estándar (0.10%)',
    maker: 0.001,
    taker: 0.001
  },
  bnb_discount: {
    id: 'bnb_discount',
    label: 'Descuento 25% con BNB (0.075%)',
    maker: 0.00075,
    taker: 0.00075
  },
  zero_maker: {
    id: 'zero_maker',
    label: 'Orden Límite Maker Promo (0.00% / 0.075%)',
    maker: 0.0,
    taker: 0.00075
  }
};

export const BINANCE_MIN_NOTIONAL_USDT = 5.0;
export const DEFAULT_SLIPPAGE_PCT = 0.03; // 0.03% por lado en pares líquidos Spot
export const USDTCOP_SPREAD_PCT = 0.12; // Spread típico del par USDTCOP Spot

export function getFeeTier(tierId = 'bnb_discount') {
  return FEE_TIERS[tierId] || FEE_TIERS.bnb_discount;
}

export function getEffectiveFeeRate(tierId = 'bnb_discount', sideType = 'taker') {
  const tier = getFeeTier(tierId);
  return sideType === 'maker' ? tier.maker : tier.taker;
}

/**
 * Calcula un ciclo completo (compra + venta) con comisiones reales de Binance Spot,
 * slippage y conversión opcional COP -> USDT.
 */
export function calculateRoundTrip({
  capitalCop = 150000,
  usdtCopRate = 3520,
  movePct = 1.5,
  feeTier = 'bnb_discount',
  slippagePct = DEFAULT_SLIPPAGE_PCT,
  startsInCop = false,
  orderType = 'taker'
} = {}) {
  const safeCapitalCop = Math.max(0, Number(capitalCop) || 0);
  const safeRate = Math.max(1, Number(usdtCopRate) || 3520);
  const safeMove = Number(movePct) || 0;
  const tier = getFeeTier(feeTier);
  const feeRate = orderType === 'maker' ? tier.maker : tier.taker;
  const slipRate = orderType === 'maker' ? 0 : Math.max(0, Number(slippagePct) || 0) / 100;

  const grossInitialUsdt = safeCapitalCop / safeRate;

  // Si empieza en COP dentro de Binance, primero convierte COP -> USDT (fee taker + spread)
  let fxConversionCostUsdt = 0;
  let tradingCapitalUsdt = grossInitialUsdt;
  if (startsInCop) {
    const fxFeeRate = tier.taker + USDTCOP_SPREAD_PCT / 100;
    fxConversionCostUsdt = grossInitialUsdt * fxFeeRate;
    tradingCapitalUsdt = grossInitialUsdt - fxConversionCostUsdt;
  }

  // Entrada a cripto
  const entrySlippageUsdt = tradingCapitalUsdt * slipRate;
  const entryFeeUsdt = tradingCapitalUsdt * feeRate;
  const deployedNetUsdt = Math.max(0, tradingCapitalUsdt - entryFeeUsdt - entrySlippageUsdt);

  // Movimiento del activo
  const grossExitUsdt = deployedNetUsdt * (1 + safeMove / 100);

  // Salida a USDT
  const exitSlippageUsdt = grossExitUsdt * slipRate;
  const exitFeeUsdt = grossExitUsdt * feeRate;
  const finalUsdt = Math.max(0, grossExitUsdt - exitFeeUsdt - exitSlippageUsdt);

  const totalFeesUsdt = entryFeeUsdt + exitFeeUsdt + fxConversionCostUsdt;
  const slippageCostUsdt = entrySlippageUsdt + exitSlippageUsdt;
  const totalCostsUsdt = totalFeesUsdt + slippageCostUsdt;
  const totalCostsCop = totalCostsUsdt * safeRate;

  const netPnlUsdt = finalUsdt - grossInitialUsdt;
  const finalCop = finalUsdt * safeRate;
  const netPnlCop = finalCop - safeCapitalCop;
  const netRoiPct = safeCapitalCop > 0 ? (netPnlCop / safeCapitalCop) * 100 : 0;

  // Movimiento mínimo % para quedar en 0 (break-even exacto)
  const fxFactor = startsInCop ? 1 - (tier.taker + USDTCOP_SPREAD_PCT / 100) : 1;
  const entryFactor = 1 - feeRate - slipRate;
  const exitFactor = 1 - feeRate - slipRate;
  const combinedRetention = fxFactor * entryFactor * exitFactor;
  const breakEvenMovePct = combinedRetention > 0 ? (1 / combinedRetention - 1) * 100 : 999;

  const meetsMinNotional = tradingCapitalUsdt >= BINANCE_MIN_NOTIONAL_USDT;
  const maxValidTranches = Math.max(1, Math.min(6, Math.floor(tradingCapitalUsdt / (BINANCE_MIN_NOTIONAL_USDT * 1.1))));

  return {
    capitalCop: round2(safeCapitalCop),
    usdtCopRate: round2(safeRate),
    movePct: round4(safeMove),
    feeTier: tier.id,
    feeTierLabel: tier.label,
    feeRatePct: round4(feeRate * 100),
    slippagePct: round4(slipRate * 100),
    startsInCop: Boolean(startsInCop),
    initialUsdt: round4(grossInitialUsdt),
    tradingCapitalUsdt: round4(tradingCapitalUsdt),
    fxConversionCostUsdt: round4(fxConversionCostUsdt),
    entryFeeUsdt: round4(entryFeeUsdt),
    exitFeeUsdt: round4(exitFeeUsdt),
    slippageCostUsdt: round4(slippageCostUsdt),
    totalCostsUsdt: round4(totalCostsUsdt),
    totalCostsCop: round2(totalCostsCop),
    finalUsdt: round4(finalUsdt),
    finalCop: round2(finalCop),
    netPnlUsdt: round4(netPnlUsdt),
    netPnlCop: round2(netPnlCop),
    netRoiPct: round4(netRoiPct),
    breakEvenMovePct: round4(breakEvenMovePct),
    meetsMinNotional,
    minNotionalUsdt: BINANCE_MIN_NOTIONAL_USDT,
    maxValidTranches
  };
}

/**
 * Construye tabla comparativa para múltiples movimientos porcentuales
 * comparando Estándar (0.10%) vs BNB (0.075%) y empezando en COP vs USDT.
 */
export function buildFeeComparisonTable({
  capitalCop = 150000,
  usdtCopRate = 3520,
  feeTier = 'bnb_discount',
  startsInCop = false,
  slippagePct = DEFAULT_SLIPPAGE_PCT
} = {}) {
  const moves = [-3, -1, 0, 0.5, 1, 2, 3, 5, 10];
  return moves.map((movePct) => {
    const selected = calculateRoundTrip({ capitalCop, usdtCopRate, movePct, feeTier, slippagePct, startsInCop });
    const inUsdtStandard = calculateRoundTrip({ capitalCop, usdtCopRate, movePct, feeTier: 'standard', slippagePct, startsInCop: false });
    const inUsdtBnb = calculateRoundTrip({ capitalCop, usdtCopRate, movePct, feeTier: 'bnb_discount', slippagePct, startsInCop: false });
    const inCopBnb = calculateRoundTrip({ capitalCop, usdtCopRate, movePct, feeTier: 'bnb_discount', slippagePct, startsInCop: true });
    return {
      movePct,
      selectedNetCop: selected.netPnlCop,
      selectedNetRoiPct: selected.netRoiPct,
      usdtStandardNetCop: inUsdtStandard.netPnlCop,
      usdtBnbNetCop: inUsdtBnb.netPnlCop,
      copBnbNetCop: inCopBnb.netPnlCop,
      bnbSavingsCop: round2(inUsdtBnb.netPnlCop - inUsdtStandard.netPnlCop)
    };
  });
}

/**
 * Ajusta una cantidad cruda a los filtros LOT_SIZE y NOTIONAL de Binance Spot.
 */
export function normalizeOrderQuantity({
  rawQty,
  price,
  stepSize = 0.00001,
  minQty = 0.00001,
  minNotional = BINANCE_MIN_NOTIONAL_USDT
}) {
  const qtyNum = Number(rawQty);
  const priceNum = Number(price);
  const stepNum = Number(stepSize) || 0.00001;
  const minQtyNum = Number(minQty) || 0.00001;
  const minNotionalNum = Number(minNotional) || BINANCE_MIN_NOTIONAL_USDT;

  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || !Number.isFinite(priceNum) || priceNum <= 0) {
    return { valid: false, quantity: 0, notionalUsdt: 0, reason: 'Cantidad o precio inválido.' };
  }

  const decimals = countDecimals(stepNum);
  const steps = Math.floor((qtyNum + 1e-12) / stepNum);
  const quantityStr = (steps * stepNum).toFixed(decimals);
  const normalized = Number(quantityStr);
  const notionalUsdt = normalized * priceNum;

  if (normalized < minQtyNum) {
    return {
      valid: false,
      quantity: normalized,
      quantityStr,
      notionalUsdt: round4(notionalUsdt),
      reason: `Cantidad (${quantityStr}) menor al mínimo LOT_SIZE (${minQtyNum}).`
    };
  }

  if (minNotionalNum > 0 && notionalUsdt < minNotionalNum) {
    return {
      valid: false,
      quantity: normalized,
      quantityStr,
      notionalUsdt: round4(notionalUsdt),
      reason: `Valor nocional ($${round2(notionalUsdt)} USDT) menor al mínimo de Binance ($${minNotionalNum} USDT).`
    };
  }

  return {
    valid: true,
    quantity: normalized,
    quantityStr,
    notionalUsdt: round4(notionalUsdt),
    reason: 'OK'
  };
}

/**
 * Ajusta un precio (ej. Stop-Loss en Exchange) al tickSize oficial de PRICE_FILTER sin ruido flotante.
 */
export function normalizeOrderPrice({ rawPrice, tickSize = 0.01, roundDirection = 'nearest' }) {
  const p = Number(rawPrice);
  const t = Number(tickSize) || 0.01;
  if (!Number.isFinite(p) || p <= 0) return { valid: false, price: 0, priceStr: '0' };
  const decimals = countDecimals(t);
  const ratio = p / t;
  const ticks =
    roundDirection === 'down'
      ? Math.floor(ratio + 1e-12)
      : roundDirection === 'up'
        ? Math.ceil(ratio - 1e-12)
        : Math.round(ratio);
  const priceStr = (ticks * t).toFixed(decimals);
  return {
    valid: Number(priceStr) > 0,
    price: Number(priceStr),
    priceStr
  };
}

function countDecimals(num) {
  const s = String(num);
  if (s.includes('e-')) {
    return parseInt(s.split('e-')[1], 10);
  }
  const idx = s.indexOf('.');
  return idx === -1 ? 0 : s.length - idx - 1;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}
