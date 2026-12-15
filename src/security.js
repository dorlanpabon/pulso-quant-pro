/**
 * Seguridad de Producción para Acceso Remoto HTTPS (Cloudflare Tunnel / Proxy):
 * - Genera PIN persistente de 8 caracteres en data/production-access.json.
 * - Protege mutaciones remotas (POST /api/*) exigiendo cabecera X-Pulso-Pin.
 * - Rate-limiting por IP (120 req/min) y cabeceras de endurecimiento HTTP.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

export function isRemoteRequest(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  const xff = req.headers['x-forwarded-for'];
  return Boolean(cfIp || xff);
}

export function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (cfIp) return String(cfIp).split(',')[0].trim();
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

export function checkMutationAuth(req, expectedPin) {
  if (!isRemoteRequest(req)) {
    return { allowed: true, isRemote: false };
  }
  const provided = String(req.headers['x-pulso-pin'] || '').trim().toUpperCase();
  if (provided && provided === String(expectedPin).trim().toUpperCase()) {
    return { allowed: true, isRemote: true };
  }
  return {
    allowed: false,
    isRemote: true,
    requiresPin: true,
    error: 'Acceso remoto protegido: ingresa tu PIN de Producción para ejecutar órdenes o cambiar ajustes.'
  };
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
}
