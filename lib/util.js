'use strict';
const crypto = require('node:crypto');
const { run, one } = require('./db');

// ---------- HTML ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// tagged template that escapes interpolations unless wrapped with raw()
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = s => new Raw(String(s));
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => {
    if (Array.isArray(v)) out += v.map(x => (x instanceof Raw ? x.s : esc(x))).join('');
    else if (v instanceof Raw) out += v.s;
    else if (v === null || v === undefined || v === false) out += '';
    else out += esc(v);
    out += strings[i + 1];
  });
  return raw(out);
}

// ---------- time ----------
const TZ = 'Asia/Bangkok';
function fmtTime(iso, withSeconds = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}), hour12: false
  }).format(d);
}
function fmtTimeMs(iso) {
  if (!iso) return '—';
  return fmtTime(iso) + '.' + String(new Date(iso).getUTCMilliseconds()).padStart(3, '0');
}
// "2026-11-29T12:00" (Bangkok local, from <input type=datetime-local>) -> ISO UTC
function bangkokLocalToIso(v) {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return '';
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 7, +m[5])).toISOString();
}
function isoToBangkokLocal(iso) {
  if (!iso) return '';
  const d = new Date(Date.parse(iso) + 7 * 3600e3);
  return d.toISOString().slice(0, 16);
}

// ---------- crypto ----------
const newToken = () => crypto.randomBytes(32).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return want.length === key.length && crypto.timingSafeEqual(key, want);
}
const recoveryCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');

// ---------- normalisation ----------
// Thai mobile numbers: accept 0812345678, 081-234-5678, +66812345678, 66812345678
function normalizePhone(input) {
  let d = String(input ?? '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('66') && d.length === 11) d = '0' + d.slice(2);
  if (/^\d{9}$/.test(d) && /^[689]/.test(d)) d = '0' + d; // leading 0 lost by Excel
  if (/^0\d{8,9}$/.test(d)) return d;
  return null;
}
// Unicode-aware length, identical on client and server (code points)
const charLen = s => Array.from(String(s ?? '')).length;
// Grouping key: case, width and whitespace insensitive; nothing smarter on purpose
function normalizeAnswer(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。,;:!]+$/u, '')
    .trim();
}

// ---------- rate limiting (persisted) ----------
function tooMany(bucket, max, windowMs) {
  const since = Date.now() - windowMs;
  const r = one('SELECT COUNT(*) AS n FROM attempts WHERE bucket = ? AND at > ?', bucket, since);
  return r.n >= max;
}
function recordAttempt(bucket) {
  run('INSERT INTO attempts(bucket, at) VALUES (?, ?)', bucket, Date.now());
}
function pruneAttempts() {
  run('DELETE FROM attempts WHERE at < ?', Date.now() - 24 * 3600e3);
}

// ---------- HTTP ----------
function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function isHttps(req) {
  return req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';
}
function setCookie(res, req, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeSec !== undefined) parts.push(`Max-Age=${maxAgeSec}`);
  if (isHttps(req)) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [].concat(prev || [], parts.join('; ')));
}
function clientIp(req) {
  // Behind a hosting proxy every request comes from the proxy, so use the forwarded client address.
  if (process.env.TRUST_PROXY === '1' || process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID) {
    const real = String(req.headers['x-real-ip'] || '').trim();
    if (real) return real;
    const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (f) return f;
  }
  return req.socket.remoteAddress || 'unknown';
}
function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readForm(req, limit) {
  const buf = await readBody(req, limit);
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
}
function send(res, status, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}
const sendHtml = (res, body, status = 200) => send(res, status, String(body));
const sendJson = (res, obj, status = 200) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');
function redirect(res, location, status = 303) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}
// Reject cross-site POSTs (CSRF) — same-origin forms and fetches always send a matching Origin/Host.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // old browsers / same-origin navigations without Origin
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function safeNext(next) {
  return typeof next === 'string' && /^\/(q\/[a-z0-9]{6,32}|)$/.test(next) ? next : '/';
}

module.exports = {
  esc, html, raw, Raw, fmtTime, fmtTimeMs, bangkokLocalToIso, isoToBangkokLocal,
  newToken, sha256, hashPassword, verifyPassword, recoveryCode,
  normalizePhone, charLen, normalizeAnswer,
  tooMany, recordAttempt, pruneAttempts,
  parseCookies, setCookie, clientIp, readBody, readForm, send, sendHtml, sendJson, redirect, sameOrigin, safeNext
};
