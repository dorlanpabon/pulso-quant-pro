/**
 * Seguridad de Producción para Acceso Remoto HTTPS (Cloudflare Tunnel / Proxy):
 * - Genera PIN persistente de 8 caracteres en data/production-access.json.
 * - Desde fuera de este computador todo /api/* exige el PIN; en local solo se rechazan órdenes enviadas por otras páginas web.
 * - Límite de solicitudes por IP y cabeceras de endurecimiento HTTP.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOCAL_IPS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];
const PIN_COOKIE = 'pulso_pin';
const PIN_COOKIE_SECONDS = 30 * 86_400;

export async function loadOrCreateProductionPin(dataDir) {
  await fs.mkdir(dataDir, { recursive: true });
  const filePath = path.join(dataDir, 'production-access.json');
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.productionPin && String(parsed.productionPin).length >= 6) {
      return String(parsed.productionPin);
    }
  } catch {
    // Crear nuevo PIN
  }

  let pin = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) {
    pin += ALPHABET[bytes[i] % ALPHABET.length];
  }

  await fs.writeFile(
    filePath,
    JSON.stringify({ productionPin: pin, createdAt: new Date().toISOString() }, null, 2),
    'utf8'
  );
  return pin;
}

export async function readPublicProductionUrl(dataDir) {
  try {
    const raw = await fs.readFile(path.join(dataDir, 'production-url.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed?.publicUrl || null;
  } catch {
    return null;
  }
}

/** Local es solo este computador entrando por su propio nombre: un Host ajeno es una página que apunta su dominio aquí. */
export function isRemoteRequest({ headers, socket }) {
  const hostname = String(headers.host || '').replace(/:\d+$/, '').toLowerCase();
  const isProxied = headers['cf-connecting-ip'] || headers['x-forwarded-for'];
  return Boolean(isProxied) || !LOCAL_IPS.includes(socket.remoteAddress) || !LOCAL_HOSTNAMES.includes(hostname);
}

export function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (cfIp) return String(cfIp).split(',')[0].trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

const NEEDS_PIN = {
  allowed: false,
  status: 401,
  requiresPin: true,
  error: 'Acceso remoto protegido: ingresa tu PIN de Producción para ver la cartera, ejecutar órdenes o cambiar ajustes.'
};

export function isValidPin(candidate, expectedPin) {
  return String(candidate || '').trim().toUpperCase() === String(expectedPin).trim().toUpperCase();
}

/** Lectura: desde fuera sirve la cabecera, o la cookie en el stream y las descargas, que no pueden enviar cabeceras. */
export function checkReadAuth(req, expectedPin) {
  if (!isRemoteRequest(req) || isValidPin(req.headers['x-pulso-pin'], expectedPin)) return { allowed: true };
  const cookies = String(req.headers.cookie || '').split(/;\s*/);
  return cookies.includes(`${PIN_COOKIE}=${encodeURIComponent(expectedPin)}`) ? { allowed: true } : NEEDS_PIN;
}

export function checkMutationAuth(req, expectedPin) {
  if (isRemoteRequest(req)) return isValidPin(req.headers['x-pulso-pin'], expectedPin) ? { allowed: true } : NEEDS_PIN;
  const { origin, host } = req.headers;
  if (origin && origin !== `http://${host}`) {
    return { allowed: false, status: 403, requiresPin: false, error: 'Orden bloqueada: la envió otra página web.' };
  }
  return { allowed: true };
}

export function buildPinCookie(req, pin) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${PIN_COOKIE}=${encodeURIComponent(pin)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PIN_COOKIE_SECONDS}${secure}`;
}

export function createRateLimiter({ maxPerMinute = 180 } = {}) {
  const buckets = new Map();
  return function allowRequest(ip) {
    const now = Date.now();
    const entry = buckets.get(ip);
    if (!entry || now - entry.windowStart > 60_000) {
      buckets.set(ip, { windowStart: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= maxPerMinute;
  };
}

export function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}
