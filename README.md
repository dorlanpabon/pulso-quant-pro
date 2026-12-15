# PULSO QUANT PRO v3.0 — Tiempo Real (5m / 15m / 30m / 1h) · 8 Traders Legendarios · IA Dual · Producción HTTPS

Plataforma cuantitativa de grado institucional en **tiempo real sub-segundo** para decidir y ejecutar compras (`LONG`) y ventas (`SHORT 1x` / Protección USDT / Oro `PAXGUSDT`) en **Binance Colombia (COP / USDT)**.

## Capacidades Principales v3.0

1. **Streaming en Tiempo Real Sub-Segundo (`src/realtime.js` + `GET /api/stream` SSE)**:
   - WebSocket persistente contra `wss://stream.binance.com:9443/stream` (`@bookTicker` + `@kline_5m/15m/30m/1h` + `usdtcop@bookTicker`).
   - Evalúa `TP1` (60% parcial + bloqueo Break-Even), `TP2` y `Stop-Loss` **tick a tick** en milisegundos y transmite cotizaciones vivas, velas en formación y PnL en COP al navegador mediante Server-Sent Events (`EventSource`).
2. **Matriz Multi-Temporalidad Simultánea (`5m`, `15m`, `30m`, `1h`)**:
   - Evalúa 8 activos líquidos (`BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `DOGE`, `AVAX`, `PAXG` Oro) en las 4 temporalidades al mismo tiempo y exige confluencia + filtro anti-comisiones antes de disparar señales.
3. **El Consejo de los 8 Mejores Traders del Mundo (`src/legends.js`)**:
   - **Paul Tudor Jones** (200-MA Macro), **Dr. Alexander Elder** (Triple Pantalla + Elder-Ray), **Linda Bradford Raschke** (Santo Grial ADX + EMA20), **Larry Connors** (RSI-2 Extremo), **Richard Dennis** (Tortugas Donchian 20/55), **Stan Weinstein & Mark Minervini** (Etapas 1-4 + VCP Squeeze), **Jim Simons** (VWAP Z-Score + Hurst + Flujo Orderbook/Funding) y **Ed Thorp** (Criterio 1/4 Kelly).
4. **Cerebro IA Dual (`src/ai-brain.js`)**:
   - **ML Walk-Forward Online (Regresión Logística L2)** sin sesgo de futuro, activo 24/7 sin llaves externas.
   - **Google Gemini (`gemini-3.8-flash` vía `@google/genai` Interactions API)** opcional al ingresar tu `GEMINI_API_KEY`.
5. **Producción Segura con Dinero de Prueba y Dinero Real**:
   - Opera en vivo desde el primer segundo en **`PAPER_PRO`** (dinero de prueba en producción).
   - Listo para cambiar con 1 clic a **`TESTNET_SPOT`**, **`TESTNET_FUTURES`**, **`LIVE_SPOT`** o **`LIVE_FUTURES_1X`** (techo de seguridad `1x-2x`, validación `LOT_SIZE`/`NOTIONAL` y Guardias de Hierro).
   - Protegido para acceso móvil remoto vía **PIN de Producción (`X-Pulso-Pin`)** + listo para **Docker (`docker-compose up -d`)**, **Render**, **Railway** y **Cloudflare HTTPS Tunnel (`npm run prod`)**.

## Comandos

```powershell
cd C:\Users\-\.gemini\antigravity\scratch\pulso-quant-pro
npm test          # Pruebas unitarias, tiempo real, SSE y seguridad PIN
npm run backtest  # Torneo Walk-Forward en vivo sobre 5m, 15m, 30m y 1h
npm start         # Servidor tiempo real en http://localhost:3847
npm run prod      # Producción local + túnel público HTTPS Cloudflare
```
