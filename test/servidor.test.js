import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

import { PulsoQuantEngine } from '../src/engine.js';
import { createAppServer } from '../src/server.js';
import { isRemoteRequest } from '../src/security.js';

const PIN = 'TESTPIN8';
const TUNNEL = { 'cf-connecting-ip': '186.154.10.22' };

async function startServer(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-servidor-'));
  const engine = new PulsoQuantEngine({ dataDir, marketClient: {} });
  await engine.init();
  engine.lastMarketSnapshot.lastScanAt = new Date().toISOString();
  const server = createAppServer({ engine, productionPin: PIN });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  /** Petición cruda: a diferencia de fetch, permite fingir cualquier Host u Origin. */
  const request = (method, url, headers = {}, body = null) =>
    new Promise((resolve, reject) => {
      const req = http.request({ port: server.address().port, method, path: url, headers }, (res) => {
        const done = (text) => {
          const isJson = /json/.test(res.headers['content-type']);
          resolve({ status: res.statusCode, headers: res.headers, body: isJson ? JSON.parse(text) : text });
        };
        if (/event-stream/.test(res.headers['content-type'])) return done('');
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => done(text));
      });
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  return { engine, request, port: server.address().port };
}

const PRIVATE_READS = ['/api/dashboard', '/api/production-readiness', '/api/export/trades.csv', '/api/stream'];

test('en este computador el panel se lee sin PIN; por el túnel hace falta', async (t) => {
  const { request } = await startServer(t);
  for (const url of PRIVATE_READS) {
    assert.equal((await request('GET', url)).status, 200, url);
    assert.equal((await request('GET', url, TUNNEL)).status, 401, url);
    assert.equal((await request('GET', url, { ...TUNNEL, 'x-pulso-pin': PIN })).status, 200, url);
  }
  assert.equal((await request('GET', '/api/health', TUNNEL)).status, 200);
  assert.equal((await request('GET', '/', TUNNEL)).status, 200);
});

test('otro equipo de la red cuenta como acceso remoto aunque no pase por el túnel', () => {
  const req = (host, remoteAddress) => ({ headers: { host }, socket: { remoteAddress } });
  assert.equal(isRemoteRequest(req('192.168.1.5:3847', '192.168.1.20')), true);
  assert.equal(isRemoteRequest(req('localhost:3847', '192.168.1.20')), true);
  assert.equal(isRemoteRequest(req('localhost:3847', '::1')), false);
  assert.equal(isRemoteRequest(req('127.0.0.1:3847', '::ffff:127.0.0.1')), false);
});

test('una página externa que se hace pasar por local no obtiene el PIN ni los datos', async (t) => {
  const { request } = await startServer(t);
  const rebinding = { host: 'pagina-maliciosa.com' };
  assert.equal((await request('GET', '/api/production-info', rebinding)).body.data.productionPin, null);
  assert.equal((await request('GET', '/api/dashboard', rebinding)).status, 401);
});

test('otra página abierta en el mismo navegador no puede dar órdenes', async (t) => {
  const { request, engine, port } = await startServer(t);
  const reset = (origin) => request('POST', '/api/portfolio/reset', { origin, 'content-type': 'text/plain' }, { capitalCop: 90_000 });
  assert.equal((await reset('https://pagina-maliciosa.com')).status, 403);
  assert.equal((await reset('null')).status, 403);
  assert.equal(engine.state.initialCapitalCop, 150_000);
  assert.equal((await reset(`http://localhost:${port}`)).status, 200);
  assert.equal(engine.state.initialCapitalCop, 90_000);
});

test('el PIN deja una cookie para el stream y las descargas, pero dar órdenes siempre exige el PIN', async (t) => {
  const { request } = await startServer(t);
  assert.equal((await request('POST', '/api/auth/verify-pin', TUNNEL, { pin: 'OTRO' })).headers['set-cookie'], undefined);
  const ok = await request('POST', '/api/auth/verify-pin', { ...TUNNEL, 'x-forwarded-proto': 'https' }, { pin: PIN });
  const [setCookie] = ok.headers['set-cookie'];
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(setCookie.includes(flag), flag);
  const cookie = setCookie.split(';')[0];
  assert.equal((await request('GET', '/api/stream', { ...TUNNEL, cookie })).status, 200);
  assert.equal((await request('GET', '/api/export/trades.csv', { ...TUNNEL, cookie })).status, 200);
  assert.equal((await request('POST', '/api/trade/panic-close', { ...TUNNEL, cookie })).status, 401);
});

test('desde el panel se reanuda la estrategia elegida, y solo esa', async (t) => {
  const { request, engine } = await startServer(t);
  const paused = { at: 'hoy', reason: 'prueba' };
  for (const [strategyEngine, active, other] of [['btc_trend', 'trend', 'rebound'], ['panic_rebound', 'rebound', 'trend']]) {
    await engine.updateSettings({ strategyEngine });
    Object.assign(engine.state.trend, { paused });
    Object.assign(engine.state.rebound, { paused });
    const res = await request('POST', '/api/strategy/resume');
    assert.equal(res.status, 200);
    assert.equal(res.body.data[active].paused, null);
    assert.deepEqual(res.body.data[other].paused, paused);
  }
});

test('el reloj atiende cada cierre de vela de 5 minutos y, si algo falla, repite a los 15 segundos', async (t) => {
  const { engine } = await startServer(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 28, 15, 3) });
  const results = [true, false, new Error('sin conexión'), true, true];
  const calls = [];
  engine.runReboundCycle = async () => {
    calls.push(new Date().toISOString().slice(11, 19));
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result;
  };
  await engine.startReboundClock();
  for (let i = 0; i < 480; i++) {
    t.mock.timers.tick(1000);
    await new Promise(setImmediate);
  }
  assert.deepEqual(calls, ['15:03:00', '15:05:01', '15:05:16', '15:05:31', '15:10:01']);
});

/** Abre el servidor de verdad en una carpeta aparte y espera a que se cierre solo. */
async function startAndExit(t, port, savedState) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pulso-arranque-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  if (savedState != null) {
    await fs.mkdir(path.join(cwd, 'data'));
    await fs.writeFile(path.join(cwd, 'data', 'state.json'), savedState);
  }
  const child = spawn(process.execPath, [path.resolve('src/server.js')], { cwd, env: { ...process.env, PORT: port, HOME: cwd, USERPROFILE: cwd } });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const timer = setTimeout(() => child.kill(), 10_000);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(timer);
  return { cwd, code, stderr };
}

test('si la cartera guardada está dañada, no arranca y lo explica sin volcar código', async (t) => {
  const { code, stderr } = await startAndExit(t, 3998, '{"cashUsdt": 4');
  assert.equal(code, 1);
  assert.match(stderr, /state\.json/);
  assert.doesNotMatch(stderr, /\n\s+at /);
});

test('no arranca si ya hay otro servidor en el puerto: dos a la vez operarían la misma cartera', async (t) => {
  const { port } = await startServer(t);
  const { cwd, code, stderr } = await startAndExit(t, port);
  assert.equal(code, 1);
  assert.match(stderr, /Ya hay un servidor/);
  assert.deepEqual(await fs.readdir(cwd), []);
});
