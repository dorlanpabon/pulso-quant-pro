# PULSO QUANT PRO v3.0 — Tiempo Real (5m / 15m / 30m / 1h) · 8 Traders Legendarios · IA Dual · Producción HTTPS

Panel y bot en **tiempo real** para operar en **Binance Colombia (COP / USDT)**, en simulación o con dinero real.

## Estrategias automáticas

- **Rebote de pánico (`src/rebound.js`)**: corto plazo; es la que usa una cartera nueva, en simulación, en Testnet o con dinero real. Cada 5 minutos revisa las 30 monedas más negociadas: si más de la mitad cae 3.5% en 15 minutos, 5% en 30 o 6% en 60, compra las que más cayeron (hasta 4 a la vez) y las vende al recuperar la mitad de la caída o a las 4 horas, con un stop 30% abajo. Si BTC supera 2 o más de sus promedios de 50, 100, 150 y 200 días, también compra caídas de 3% en 60 minutos.
  - Con 0.10% de comisión y 0.05% de deslizamiento por orden, en periodos que no se usaron para elegir la regla $44 terminaron en **$88 (2025–2026)** y **$89 (julio de 2018 a 2019)**, con caídas de 36% y 25%. Con los años con los que se eligió (2020–2024) la peor caída fue de 40%.
  - Comprando 5 minutos tarde y con 0.25% de costo por orden: $49 y $69.
  - **La ganancia puede ser suerte**: en 2025–2026 un solo día (10 de octubre de 2025) dio más de la mitad; sin él, $44 terminaron en $64 (t = 1.58 en esos dos años; 2.52 juntando los dos periodos).
  - Solo compra y vende mientras el computador esté encendido y sin suspenderse.
- **Tendencia diaria de BTC (`src/trend.js`)**: en simulación, en Testnet o con dinero real en Binance Spot. Con cada cierre diario (7 p. m. en Colombia) tiene en BTC una cuarta parte del capital por cada promedio de 50, 100, 150 y 200 días que el precio supera, y el resto en USDT.
  - De marzo de 2018 a diciembre de 2026, con 0.10% de comisión y 0.05% de deslizamiento: **37.9% al año con una caída máxima de 49.0%**; comprar BTC y esperar dio 17.9% y 76.6%.
  - De 2023 en adelante, datos que no se usaron para elegir la regla: **37.3% y 28.1%**, frente a 31.5% y 65.4%.
  - Perdió en 2018 (-29.0%), 2022 (-21.6%) y 2025 (-4.9%). El pasado no asegura el futuro.
- **Omega (`src/autonomous-omega.js`)**: señales de 1h, solo en simulación. De 2021 a 2026 perdió 34.7% con comisión BNB.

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
   - Se conecta a **`LIVE_SPOT`**, **`TESTNET_SPOT`** o **`TESTNET_FUTURES`** con el asistente «Activar Capital Piloto», que revisa la llave, el permiso de retiros y el saldo. Los futuros con dinero real están desactivados.
   - El servidor solo acepta conexiones de este computador; para abrirlo a tu red define `HOST=0.0.0.0`. Desde fuera (red local, Docker, túnel o Render) todo exige el **PIN de Producción**: está en `data/production-access.json` o en la variable `PULSO_PIN`.
   - Listo para **Docker (`docker-compose up -d`)**, **Render**, **Railway** y **Cloudflare HTTPS Tunnel (`npm run prod`)**.

## Datos guardados

`data/state.json` es la cartera del bot y `data/state.json.bak` la copia del guardado anterior. Si la cartera no se puede leer, el servidor no arranca y lo dice en vez de empezar una nueva: reemplázala por la copia y compara las posiciones con Binance antes de seguir.

## Comandos

```powershell
cd C:\Users\-\.gemini\antigravity\scratch\pulso-quant-pro
npm test          # Pruebas unitarias, tiempo real, SSE y seguridad PIN
npm run backtest  # Torneo Walk-Forward en vivo sobre 5m, 15m, 30m y 1h
npm start         # Servidor tiempo real en http://localhost:3847
npm run prod      # Producción local + túnel público HTTPS Cloudflare
```
