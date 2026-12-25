import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BOT_PATCH_FIELDS, botEndpointAllowed, filterBotPatch, isBotApiRequest, isPrivatePeer } from '../src/bot-api.js';

const VALID_TOKEN = 't'.repeat(40);

function makeReq(remoteAddress, headers = {}) {
  return { socket: { remoteAddress }, headers };
}

test('isPrivatePeer accepts only direct loopback and RFC1918/ULA addresses', () => {
  for (const addr of ['127.0.0.1', '127.255.255.254', '::ffff:127.0.0.1', '::FFFF:192.168.1.5', '::1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', 'fc00::1', 'fd12:3456:789a::1']) {
    assert.equal(isPrivatePeer(makeReq(addr)), true, `expected private: ${addr}`);
  }
  for (const addr of ['', '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.64.0.1', '169.254.1.1', '0.0.0.0', 'fc::1', '2001:db8::1', '127.notanip']) {
    assert.equal(isPrivatePeer(makeReq(addr, { 'x-forwarded-for': '127.0.0.1', 'cf-connecting-ip': '127.0.0.1', 'x-real-ip': '127.0.0.1' })), false, `expected non-private: ${addr}`);
  }
});

test('isBotApiRequest is disabled when unconfigured or shorter than 32 chars', () => {
  const req = makeReq('127.0.0.1', { 'x-aegis-bot-token': 'x'.repeat(31) });
  assert.equal(isBotApiRequest(req, ''), false);
  assert.equal(isBotApiRequest(req, undefined), false);
  assert.equal(isBotApiRequest(req, 'x'.repeat(31)), false);
  assert.equal(isBotApiRequest(makeReq('127.0.0.1', { 'x-aegis-bot-token': VALID_TOKEN }), VALID_TOKEN), true);
});

test('isBotApiRequest rejects wrong token, non-string header, and non-private peers even with spoofed headers', () => {
  assert.equal(isBotApiRequest(makeReq('127.0.0.1', { 'x-aegis-bot-token': 'wrong' }), VALID_TOKEN), false);
  assert.equal(isBotApiRequest(makeReq('127.0.0.1', { 'x-aegis-bot-token': [VALID_TOKEN] }), VALID_TOKEN), false);
  assert.equal(isBotApiRequest(makeReq('203.0.113.10', {
    'x-aegis-bot-token': VALID_TOKEN,
    'x-forwarded-for': '127.0.0.1',
    'cf-connecting-ip': '127.0.0.1',
    'x-real-ip': '127.0.0.1',
  }), VALID_TOKEN), false);
});

test('botEndpointAllowed enforces minimal-privilege whitelist', () => {
  for (const [method, rel] of [
    ['GET', '/routes'],
    ['GET', '/dashboard'],
    ['GET', '/access'],
    ['GET', '/agents'],
    ['GET', '/notifications'],
    ['GET', '/diagnostics/abc123'],
    ['POST', '/diagnostics/abc123'],
    ['POST', '/routes/abc123/reminder-complete'],
    ['PATCH', '/routes/abc123'],
  ]) {
    assert.equal(botEndpointAllowed(method, rel), true, `expected allowed: ${method} ${rel}`);
  }

  for (const [method, rel] of [
    ['GET', '/account'],
    ['POST', '/account/password'],
    ['PUT', '/notifications'],
    ['GET', '/routes/abc123'],
    ['GET', '/routes/abc123/credentials'],
    ['POST', '/routes'],
    ['DELETE', '/routes/abc123'],
    ['POST', '/routes/abc123/rotate-key'],
    ['GET', '/routes/abc123/channels'],
    ['POST', '/routes/abc123/channels'],
    ['PATCH', '/agents/local'],
    ['DELETE', '/agents/a1'],
    ['POST', '/panel-update'],
    ['GET', '/export'],
    ['POST', '/import'],
    ['GET', '/shared-domains'],
    ['POST', '/probe'],
    ['POST', '/login'],
    ['GET', '/diagnostics/a/b'],
    ['PUT', '/routes/abc123'],
  ]) {
    assert.equal(botEndpointAllowed(method, rel), false, `expected denied: ${method} ${rel}`);
  }
});

test('filterBotPatch keeps only allowlisted fields and safely handles non-objects', () => {
  const filtered = filterBotPatch({
    reminderDays: 20,
    notes: 'keep',
    enabled: false,
    favorite: true,
    tags: ['home'],
    speedLimitMbps: 50,
    monthlyQuotaGB: 100,
    accessAlertThreshold: 5,
    upstreams: ['https://evil.example'],
    upstream: 'https://evil.example',
    alias: 'hack',
    accessMode: 'alias_only',
    accessKey: 'secret',
    allowPrivate: true,
    tlsVerify: false,
    icon: 'evil.png',
    __proto__: { polluted: true },
  });
  assert.deepEqual(Object.keys(filtered).sort(), [...BOT_PATCH_FIELDS].sort());
  assert.equal(filtered.reminderDays, 20);
  assert.equal(filtered.upstreams, undefined);
  assert.equal(filtered.alias, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(filtered, '__proto__'), false);
  assert.deepEqual(filterBotPatch(null), {});
  assert.deepEqual(filterBotPatch(undefined), {});
  assert.deepEqual(filterBotPatch(['reminderDays']), {});
  assert.deepEqual(filterBotPatch('invalid'), {});
});

test('server wires bot auth strictly before requireAuth and filters only PATCH /routes/:id', () => {
  const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /const botAuth = isBotApiRequest\(req, BOT_API_TOKEN\);/);
  assert.match(server, /if \(botAuth && !botEndpointAllowed\(req\.method, rel\)\) return json\(res, 403, \{ error: 'bot token scope denied' \}\);/);
  assert.match(server, /const session = botAuth \? \{ sid: 'bot', csrf: '', bot: true \} : requireAuth\(req\);/);
  const routePatchIdx = server.indexOf('const m=rel.match(/^\\/routes\\/([^/]+)$/);');
  const agentPatchIdx = server.indexOf('const agentMatch=rel.match(/^\\/agents\\/([^/]+)$/);');
  const filterIdx = server.indexOf('filterBotPatch(rawB)');
  assert.ok(routePatchIdx > 0 && agentPatchIdx > 0 && filterIdx > routePatchIdx, 'filterBotPatch must sit inside /routes/:id PATCH');
});
