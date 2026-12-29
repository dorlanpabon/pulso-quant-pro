const DAY = 86_400_000;

/** Velas diarias a partir de cierres; cada día abre donde cerró el anterior. */
export function dailyCandles(closes, start = Date.UTC(2024, 0, 1)) {
  return closes.map((close, i) => {
    const open = i ? closes[i - 1] : close;
    return { openTime: start + i * DAY, closeTime: start + (i + 1) * DAY - 1, open, close, high: Math.max(open, close), low: Math.min(open, close) };
  });
}

/** Historial cuyo último cierre (`price`) supera exactamente las primeras `averagesAbove` medias. `day` avanza el calendario. */
export function candlesWithTrend(averagesAbove, price, day = 0) {
  const block = (i, days) => Array.from({ length: days }, () => price * (i < averagesAbove ? 0.8 : 2));
  const closes = [...block(3, 50), ...block(2, 50), ...block(1, 50), ...block(0, 49), price, price];
  return dailyCandles(closes, Date.UTC(2024, 0, 1) + day * DAY);
}
