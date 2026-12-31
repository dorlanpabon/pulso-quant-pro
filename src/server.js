/**
 * Servidor HTTP de Producción v3.0 + Server-Sent Events (SSE Tiempo Real)
 * + Seguridad PIN para Túnel Público HTTPS + WebSocket Binance Hub.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PulsoQuantEngine } from './engine.js';
import { BinanceRealtimeHub } from './realtime.js';
import { calculateRoundTrip, buildFeeComparisonTable, FEE_TIERS } from './fees.js';
import {
  loadOrCreateProductionPin,
  readPublicProductionUrl,
  isRemoteRequest,
  getClientIp,
  isValidPin,
  checkReadAuth,
  checkMutationAuth,
  buildPinCookie,
  createRateLimiter,
  applySecurityHeaders
} from './security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

export function createAppServer({ engine, productionPin = 'LOCALDEV', publicDir = DEFAULT_PUBLIC_DIR } = {}) {
  const startedAt = Date.now();
  const allowIp = createRateLimiter({ maxPerMinute: 240 });

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(res);
      const ip = getClientIp(req);
      if (!allowIp(ip)) {
        return sendJson(res, 429, { ok: false, error: 'Demasiadas solicitudes. Intenta en unos segundos.' });
      }

      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (pathname === '/api/stream' && method === 'GET') {
        const auth = checkReadAuth(req, productionPin);
        if (!auth.allowed) return sendJson(res, auth.status, { ok: false, requiresPin: true, error: auth.error });
        handleSseStream(req, res, engine);
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApiRequest({ req, res, pathname, method, url, engine, productionPin, startedAt });
        return;
      }

      await serveStatic({ res, pathname, publicDir });
    } catch (err) {
      sendJson(res, err.status || 500, {
        ok: false,
        error: err.message || 'Error interno del servidor'
      });
    }
  });

  return server;
}

function handleSseStream(req, res, engine) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const writeEvent = (name, data) => {
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  writeEvent('tick', engine.buildCompactTickPayload());
  const unsubscribe = engine.addStreamListener(writeEvent);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15_000);
  heartbeat.unref();

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

async function handleApiRequest({ req, res, pathname, method, url, engine, productionPin, startedAt }) {
  // Endpoints públicos de lectura / salud / verificación de PIN
  if (method === 'GET' && pathname === '/api/health') {
    const publicUrl = await readPublicProductionUrl(engine.dataDir);
    return sendJson(res, 200, {
      ok: true,
      data: {
        status: 'PRODUCTION_LIVE',
        version: '5.0.0',
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        mode: engine.state?.settings?.mode,
        realtime: engine.realtimeStatusProvider(),
        publicUrl,
        isRemote: isRemoteRequest(req)
      }
    });
  }

  if (method === 'GET' && pathname === '/api/production-info') {
    const remote = isRemoteRequest(req);
    const publicUrl = await readPublicProductionUrl(engine.dataDir);
    return sendJson(res, 200, {
      ok: true,
      data: {
        version: '3.0.0',
        isRemote: remote,
        publicUrl,
        localUrl: `http://localhost:${process.env.PORT || 3847}`,
        // JAMÁS exponer el PIN por acceso remoto público
        productionPin: remote ? null : productionPin,
        pinProtectedForRemote: true,
        realtime: engine.realtimeStatusProvider()
      }
    });
  }

  if (method === 'POST' && pathname === '/api/auth/verify-pin') {
    const body = await readJsonBody(req);
    const valid = isValidPin(body.pin || req.headers['x-pulso-pin'], productionPin);
    if (valid) res.setHeader('Set-Cookie', buildPinCookie(req, productionPin));
    return sendJson(res, valid ? 200 : 401, {
      ok: valid,
      data: { authorized: valid },
      error: valid ? null : 'PIN de Producción incorrecto.'
    });
  }

  // Todo lo demás muestra o mueve la cartera: desde fuera de este computador exige el PIN
  const auth = method === 'GET' ? checkReadAuth(req, productionPin) : checkMutationAuth(req, productionPin);
  if (!auth.allowed) {
    return sendJson(res, auth.status, { ok: false, requiresPin: auth.requiresPin, error: auth.error });
  }

  if (method === 'GET' && pathname === '/api/production-readiness') {
    return sendJson(res, 200, { ok: true, data: engine.getProductionReadiness() });
  }

  if (method === 'GET' && pathname === '/api/dashboard') {
    if (!engine.lastMarketSnapshot.lastScanAt) {
      await engine.scanMarketAndManage().catch(() => {});
    }
    return sendJson(res, 200, { ok: true, data: engine.getDashboardPayload() });
  }

  if (method === 'GET' && pathname === '/api/arbitrage') {
    const data = await engine.runArbitrageScan();
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'GET' && pathname === '/api/omega/radar') {
    const radar =
      engine.lastMarketSnapshot.globalRadar ||
      (engine.market.scanGlobalBinanceAlphaRadar ? await engine.market.scanGlobalBinanceAlphaRadar() : null);
    return sendJson(res, 200, { ok: true, data: radar });
  }

  if (method === 'POST' && pathname === '/api/fees/calculate') {
    const body = await readJsonBody(req);
    const rate = Number(body.usdtCopRate) || engine.lastMarketSnapshot.colombia?.usdtCopRate || 3520;
    const summary = calculateRoundTrip({
      capitalCop: Number(body.capitalCop) || 150000,
      usdtCopRate: rate,
      movePct: Number(body.movePct ?? 1.5),
      feeTier: body.feeTier || 'bnb_discount',
      slippagePct: Number(body.slippagePct ?? 0.03),
      startsInCop: Boolean(body.startsInCop),
      orderType: body.orderType || 'taker'
    });
    const table = buildFeeComparisonTable({
      capitalCop: summary.capitalCop,
      usdtCopRate: rate,
      feeTier: summary.feeTier,
      startsInCop: summary.startsInCop,
      slippagePct: Number(body.slippagePct ?? 0.03)
    });
    return sendJson(res, 200, { ok: true, data: { summary, table, tiers: Object.values(FEE_TIERS) } });
  }

  if (method === 'GET' && pathname === '/api/export/trades.csv') {
    const source = url.searchParams.get('source') || 'live';
    const csv = engine.buildTradesCsv(source);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="pulso-quant-operaciones-${source}.csv"`
    });
    res.end(csv);
    return;
  }

  if (method === 'POST' && pathname === '/api/scan') {
    const data = await engine.scanMarketAndManage();
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'POST' && pathname === '/api/ai/analyze') {
    const body = await readJsonBody(req);
    const data = await engine.analyzeSymbolWithAi(body.symbol || 'BTCUSDT');
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'POST' && pathname === '/api/tournament') {
    const body = await readJsonBody(req);
    const data = await engine.runLiveTournament({
      interval: body.interval || '15m',
      limit: Number(body.limit) || 500,
      capitalCop: body.capitalCop ? Number(body.capitalCop) : undefined,
      feeTier: body.feeTier || undefined,
      allowShort: body.allowShort !== false
    });
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'POST' && pathname === '/api/forward-test') {
    const body = await readJsonBody(req);
    const data = await engine.runLiveForwardSuite({
      strategyId: body.strategyId || undefined,
      limit: Math.min(1000, Math.max(260, Number(body.limit) || 600))
    });
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'POST' && pathname === '/api/omega/audit-125d') {
    const body = await readJsonBody(req);
    const data = await engine.runOmegaMultiMonthAudit({
      pages1h: Math.min(5, Math.max(1, Number(body.pages1h) || 3))
    });
    return sendJson(res, 200, { ok: true, data });
  }

  if (method === 'POST' && pathname === '/api/trade/open') {
    const body = await readJsonBody(req);
    const pos = await engine.openPosition({
      symbol: body.symbol,
      side: body.side || 'LONG',
      amountCop: body.amountCop != null ? Number(body.amountCop) : null,
      amountUsdt: body.amountUsdt != null ? Number(body.amountUsdt) : null,
      strategyId: body.strategyId || null,
      tp1: body.tp1 ? Number(body.tp1) : null,
      tp2: body.tp2 ? Number(body.tp2) : null,
      stopLoss: body.stopLoss ? Number(body.stopLoss) : null,
      reason: body.reason || 'Orden ejecutada desde Terminal Pulso Quant Pro v3'
    });
    return sendJson(res, 200, { ok: true, data: { position: pos, dashboard: engine.getDashboardPayload() } });
  }

  if (method === 'POST' && pathname === '/api/trade/close') {
    const body = await readJsonBody(req);
    const trade = await engine.closePosition(body.positionId, { reason: body.reason || 'Cierre manual desde terminal' });
    return sendJson(res, 200, { ok: true, data: { trade, dashboard: engine.getDashboardPayload() } });
  }

  if (method === 'POST' && pathname === '/api/trade/panic-close') {
    const closed = await engine.panicCloseAll();
    return sendJson(res, 200, { ok: true, data: { closedCount: closed.length, dashboard: engine.getDashboardPayload() } });
  }

  if (method === 'POST' && pathname === '/api/strategy/resume') {
    await engine.resumeStrategy();
    return sendJson(res, 200, { ok: true, data: engine.getDashboardPayload() });
  }

  if (method === 'POST' && pathname === '/api/flash/stress-fear100') {
    const report = await engine.flash.runFear100Stress();
    return sendJson(res, 200, { ok: true, data: report });
  }

  if (method === 'POST' && pathname === '/api/portfolio/reset') {
    const body = await readJsonBody(req);
    const dashboard = await engine.resetPortfolio(Number(body.capitalCop) || 150000);
    return sendJson(res, 200, { ok: true, data: dashboard });
  }

  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const settings = await engine.updateSettings(body);
    return sendJson(res, 200, { ok: true, data: { settings, dashboard: engine.getDashboardPayload() } });
  }

  if (method === 'POST' && pathname === '/api/binance/verify') {
    const body = await readJsonBody(req);
    const result = await engine.verifyBinance({
      useTestnet: body.useTestnet !== false,
      marketType: body.marketType || 'SPOT'
    });
    return sendJson(res, 200, { ok: true, data: result });
  }

  if (method === 'POST' && pathname === '/api/binance/preflight') {
    const body = await readJsonBody(req);
    const result = await engine.runPreflight({
      useTestnet: Boolean(body.useTestnet),
      marketType: body.marketType || 'SPOT',
      pilotCapitalCop: body.pilotCapitalCop ? Number(body.pilotCapitalCop) : undefined,
      testSymbol: body.testSymbol || undefined
    });
    return sendJson(res, 200, { ok: true, data: result });
  }

  if (method === 'POST' && pathname === '/api/binance/activate-live-pilot') {
    const body = await readJsonBody(req);
    const result = await engine.activateLivePilot({
      mode: body.mode || 'LIVE_SPOT',
      pilotCapitalCop: Number(body.pilotCapitalCop) || 150000,
      maxOrderCop: Number(body.maxOrderCop) || 75000,
      confirmRiskAcknowledgement: Boolean(body.confirmRiskAcknowledgement)
    });
    return sendJson(res, 200, { ok: true, data: result });
  }

  if (method === 'POST' && pathname === '/api/telegram/test') {
    const result = await engine.sendTelegramAlert(
      '✅ *Pulso Quant Pro v3.0 (Tiempo Real) conectado.*\nRecibirás alertas instantáneas al abrir, asegurar TP1 Break-Even o cerrar operaciones.'
    );
    return sendJson(res, 200, { ok: result.sent, data: result, error: result.sent ? null : result.reason });
  }

  sendJson(res, 404, { ok: false, error: `Ruta no encontrada: ${method} ${pathname}` });
}

async function serveStatic({ res, pathname, publicDir }) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(publicDir, rel);
  if (!fullPath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const content = await fs.readFile(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Archivo no encontrado');
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Cuerpo de solicitud demasiado grande.');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('JSON inválido en el cuerpo de la petición.');
    err.status = 400;
    throw err;
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

// Arranque directo en producción (`node src/server.js`)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3847;
  const host = process.env.HOST || '127.0.0.1';
  // Windows deja abrir dos servidores en el mismo puerto: dos a la vez operarían la misma cartera
  const isBusy = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
  if (isBusy) {
    console.error(`Ya hay un servidor de Pulso Quant activo en el puerto ${port}. Ciérralo antes de abrir otro.`);
    process.exit(1);
  }
  const engine = new PulsoQuantEngine();
  try {
    await engine.init();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const productionPin = process.env.PULSO_PIN || (await loadOrCreateProductionPin(engine.dataDir));

  const hub = new BinanceRealtimeHub({
    onBookTick: (sym, tick) => {
      engine.handleRealtimeBookTick(sym, tick).catch(() => {});
    },
    onKline: (sym, interval, kline, isClosed) => {
      engine.handleRealtimeKline(sym, interval, kline, isClosed).catch(() => {});
    }
  });
  engine.attachRealtimeStatusProvider(() => hub.getStatus());
  engine.startStreamBroadcaster();

  const server = createAppServer({ engine, productionPin });
  server.listen(port, host, () => {
    console.log(`Pulso Quant Pro v8.0 (Turbo Flash Bidireccional · Tiempo Real) activo en http://localhost:${port}`);
    engine.runBackgroundScan().then(() => {
      if (engine.flash?.state?.coins?.symbols?.length) {
        hub.addBookSymbols(engine.flash.state.coins.symbols);
      }
      hub.start();
    });
    engine.startReboundClock();
    engine.startFlashClock().then(() => {
      if (engine.flash?.state?.coins?.symbols?.length) {
        hub.addBookSymbols(engine.flash.state.coins.symbols);
      }
    });

    // Sincronización de respaldo (tasas Colombia TRM, Fear&Greed, Funding) cada 90s
    const backupTimer = setInterval(() => {
      engine.runBackgroundScan();
      if (engine.flash?.state?.coins?.symbols?.length) {
        hub.addBookSymbols(engine.flash.state.coins.symbols);
      }
    }, 90_000);
    backupTimer.unref();
  });
}
