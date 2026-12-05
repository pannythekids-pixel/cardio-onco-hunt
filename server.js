'use strict';
// Cardio-Onco QR Hunt — 1st HFCT Cardio-Oncology (13 Dec 2026)
// Start with:  npm start      (Node.js 22.5+; no npm install needed)
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { one, DB_FILE, activeSet } = require('./lib/db');
const U = require('./lib/util');
const player = require('./lib/player');
const staffAuth = require('./lib/staffauth');
const admin = require('./lib/admin');
const { seedQuestions } = require('./lib/seed');

seedQuestions();

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const STATIC_DIR = path.join(__dirname, 'public');
const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
};

function serveStatic(req, res, p) {
  const file = path.normalize(path.join(STATIC_DIR, p.replace(/^\/static\//, '')));
  if (!file.startsWith(STATIC_DIR + path.sep)) return U.send(res, 404, 'Not found', 'text/plain');
  fs.readFile(file, (err, buf) => {
    if (err) return U.send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
    res.end(buf);
  });
}

// Question images: players fetch them by the secret link code (/img/<code>);
// judges/admins may also use the question id (/img/3).
function serveImage(req, res, key) {
  const isStaff = !!staffAuth.currentStaff(req);
  const pl = isStaff ? null : player.activePlayer(req, activeSet());
  if (!isStaff && !pl) return U.send(res, 401, 'Sign in first', 'text/plain');
  let q;
  if (isStaff) {
    q = /^\d{1,6}$/.test(key) ? one('SELECT image, image_mime FROM questions WHERE id = ?', parseInt(key, 10))
                              : one('SELECT image, image_mime FROM questions WHERE slug = ?', key);
  } else {
    // players: by secret code only, and only images of their own (running) set
    q = /^\d+$/.test(key) ? null : one('SELECT image, image_mime FROM questions WHERE slug = ? AND set_id = ?', key, pl.set_id);
  }
  if (!q || !q.image) return U.send(res, 404, 'No image', 'text/plain');
  res.writeHead(200, { 'Content-Type': q.image_mime, 'Cache-Control': 'private, max-age=86400', 'Content-Length': q.image.length });
  res.end(Buffer.from(q.image));
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return U.send(res, 400, 'Bad request', 'text/plain'); }
  const p = url.pathname;
  try {
    if (p.startsWith('/static/')) return serveStatic(req, res, p);
    if (p === '/healthz') return U.sendJson(res, { ok: true, time: new Date().toISOString() });
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const m = /^\/img\/([a-z0-9]{1,32})$/.exec(p);
    if (m && req.method === 'GET') return serveImage(req, res, m[1]);
    if (p.startsWith('/admin')) {
      if ((await staffAuth.handleAuth(req, res, url)) !== false) return;
      if ((await admin.handle(req, res, url)) !== false) return;
    } else if ((await player.handle(req, res, url)) !== false) return;
    U.send(res, 404, 'Not found', 'text/plain');
  } catch (e) {
    console.error(new Date().toISOString(), req.method, p, e);
    if (!res.headersSent) U.send(res, e.status || 500, e.status === 413 ? 'Upload too large' : 'Something went wrong. Please try again.', 'text/plain; charset=utf-8');
    else res.end();
  }
});

setInterval(() => { try { U.pruneAttempts(); } catch {} }, 3600e3).unref();

server.listen(PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}`);
  console.log('\n  Cardio-Onco QR Hunt is running');
  console.log(`  This computer:            http://localhost:${PORT}`);
  lan.forEach(u => console.log(`  Phones on the same Wi-Fi: ${u}`));
  console.log(`  Admin:                    http://localhost:${PORT}/admin`);
  console.log(`  Database file:            ${DB_FILE}\n  Press Ctrl+C to stop.\n`);
});
