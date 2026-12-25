import net from 'node:net';
import { timingEqual } from './security.js';

export const BOT_PATCH_FIELDS = new Set([
  'reminderDays',
  'notes',
  'enabled',
  'favorite',
  'tags',
  'speedLimitMbps',
  'monthlyQuotaGB',
  'accessAlertThreshold',
]);

export function isPrivatePeer(req) {
  const addr = String(req?.socket?.remoteAddress || '').toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(addr)) {
    const [a, b] = addr.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (net.isIPv6(addr)) {
    return addr === '::1' || /^0(:0){6}:0?1$/.test(addr) || /^f[cd][0-9a-f]{2}:/.test(addr);
  }
  return false;
}

export function isBotApiRequest(req, token = '') {
  const expected = String(token || '').trim();
  if (!expected || expected.length < 32) return false;
  const raw = req?.headers?.['x-aegis-bot-token'];
  const provided = typeof raw === 'string' ? raw : '';
  return Boolean(provided && isPrivatePeer(req) && timingEqual(provided, expected));
}

export function botEndpointAllowed(method, rel) {
  if (method === 'GET' && (rel === '/routes' || rel === '/dashboard' || rel === '/access' || rel === '/agents' || rel === '/notifications')) return true;
  if ((method === 'GET' || method === 'POST') && /^\/diagnostics\/[^/]+$/.test(rel)) return true;
  if (method === 'POST' && /^\/routes\/[^/]+\/reminder-complete$/.test(rel)) return true;
  if (method === 'PATCH' && /^\/routes\/[^/]+$/.test(rel)) return true;
  return false;
}

export function filterBotPatch(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return Object.fromEntries(Object.entries(obj).filter(([k]) => BOT_PATCH_FIELDS.has(k)));
}
