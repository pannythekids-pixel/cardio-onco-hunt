'use strict';
const { one, run, nowIso, audit } = require('./db');
const U = require('./util');
const { html } = U;
const { page, flash } = require('./layout');

const COOKIE = 'coh_s';
const AGE_SEC = 60 * 60 * 24 * 14;

function currentStaff(req) {
  const token = U.parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = one(`SELECT st.* FROM staff_sessions ss JOIN staff st ON st.id = ss.staff_id
                 WHERE ss.token_hash = ? AND ss.expires_at > ? AND st.active = 1`, U.sha256(token), nowIso());
  if (!s) return null;
  if (!s.last_seen_at || Date.now() - Date.parse(s.last_seen_at) > 60e3) {
    s.last_seen_at = nowIso();
    run('UPDATE staff SET last_seen_at = ? WHERE id = ?', s.last_seen_at, s.id);
  }
  return s;
}

function loginPage(res, { error = '', email = '', setup = false } = {}) {
  const body = html`
<section class="card narrow">
  <p class="eyebrow">${setup ? 'First-time setup' : 'Judges & admin'}</p>
  <h1>${setup ? 'Create the first admin account' : 'Sign in'}</h1>
  ${setup ? html`<p class="muted">No staff accounts exist yet. The account you create here is an admin and can invite judges.</p>` : ''}
  ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
  <form method="post" action="${setup ? '/admin/setup' : '/admin/login'}" class="stack">
    ${setup && process.env.SETUP_CODE ? html`<label>Setup code <span class="muted">(the SETUP_CODE you set on the server)</span><input name="setup_code" required autocomplete="off"></label>` : ''}
    ${setup ? html`<label>Name <input name="name" required autocomplete="name"></label>` : ''}
    <label>Email <input name="email" type="email" required autocomplete="username" value="${email}"></label>
    <label>Password <input name="password" type="password" required minlength="${setup ? 8 : 1}" autocomplete="${setup ? 'new-password' : 'current-password'}"></label>
    <button class="btn primary">${setup ? 'Create admin account' : 'Sign in'}</button>
  </form>
  ${setup ? '' : html`<p class="small muted">Accounts are created by an admin under Staff. Google sign-in can be added once the site has its public address.</p>`}
</section>`;
  U.sendHtml(res, page({ title: setup ? 'Setup' : 'Sign in', body }), error ? 400 : 200);
}

function startStaffSession(req, res, staffId) {
  const token = U.newToken();
  run('INSERT INTO staff_sessions(token_hash, staff_id, created_at, expires_at) VALUES (?,?,?,?)',
    U.sha256(token), staffId, nowIso(), new Date(Date.now() + AGE_SEC * 1000).toISOString());
  U.setCookie(res, req, COOKIE, token, AGE_SEC);
}

async function handleAuth(req, res, url) {
  const p = url.pathname;
  const noStaff = !one('SELECT id FROM staff LIMIT 1');

  if (p === '/admin/setup') {
    if (!noStaff) return U.redirect(res, '/admin/login');
    if (req.method === 'GET') return loginPage(res, { setup: true });
    if (!U.sameOrigin(req)) return U.send(res, 403, 'Forbidden', 'text/plain');
    const f = await U.readForm(req);
    const email = String(f.email || '').trim().toLowerCase();
    if (process.env.SETUP_CODE) {
      const ip = U.clientIp(req);
      if (U.tooMany(`setup:${ip}`, 10, 15 * 60e3)) return loginPage(res, { setup: true, email, error: 'Too many attempts. Wait 15 minutes.' });
      if (String(f.setup_code || '').trim() !== process.env.SETUP_CODE) {
        U.recordAttempt(`setup:${ip}`);
        return loginPage(res, { setup: true, email, error: 'Wrong setup code.' });
      }
    } else if (require('./db').ON_CLOUD) {
      return loginPage(res, { setup: true, email, error: 'For safety on a public server, set a SETUP_CODE environment variable on the server first, then reload this page.' });
    }
    if (!email || String(f.password || '').length < 8) return loginPage(res, { setup: true, email, error: 'Email and a password of at least 8 characters are required.' });
    const r = run('INSERT INTO staff(email, name, role, password_hash, created_at) VALUES (?,?,?,?,?)',
      email, String(f.name || '').trim(), 'admin', U.hashPassword(f.password), nowIso());
    audit(r.lastInsertRowid, 'setup', email);
    startStaffSession(req, res, r.lastInsertRowid);
    return U.redirect(res, '/admin');
  }

  if (p === '/admin/login') {
    if (noStaff) return U.redirect(res, '/admin/setup');
    if (req.method === 'GET') {
      if (currentStaff(req)) return U.redirect(res, '/admin');
      return loginPage(res);
    }
    if (!U.sameOrigin(req)) return U.send(res, 403, 'Forbidden', 'text/plain');
    const f = await U.readForm(req);
    const email = String(f.email || '').trim().toLowerCase();
    const ip = U.clientIp(req);
    if (U.tooMany(`staff:${ip}`, 10, 15 * 60e3)) return loginPage(res, { email, error: 'Too many attempts. Wait 15 minutes.' });
    const s = one('SELECT * FROM staff WHERE email = ? AND active = 1', email);
    if (!s || !U.verifyPassword(String(f.password || ''), s.password_hash)) {
      U.recordAttempt(`staff:${ip}`);
      return loginPage(res, { email, error: 'Wrong email or password, or the account is not active.' });
    }
    startStaffSession(req, res, s.id);
    audit(s.id, 'login', ip);
    return U.redirect(res, '/admin');
  }

  if (p === '/admin/logout' && req.method === 'POST') {
    const token = U.parseCookies(req)[COOKIE];
    if (token) run('DELETE FROM staff_sessions WHERE token_hash = ?', U.sha256(token));
    U.setCookie(res, req, COOKIE, '', 0);
    return U.redirect(res, '/admin/login');
  }
  return false;
}

module.exports = { currentStaff, handleAuth, flash };
