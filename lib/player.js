'use strict';
const { one, all, run, tx, nowIso, eventState, activeSet, questionCount } = require('./db');
const U = require('./util');
const { html } = U;
const { page } = require('./layout');

const COOKIE = 'ecg_p';
const COOKIE_AGE = 60 * 60 * 24 * 60; // 60 days
const MAX_LEN = 256;
const pad = n => String(n).padStart(2, '0');

// The signed-in player for this browser (any set).
function currentPlayer(req) {
  const token = U.parseCookies(req)[COOKIE];
  if (!token) return null;
  return one(`SELECT s.id AS session_id, s.recovery_code, p.*
              FROM participant_sessions s JOIN participants p ON p.id = s.participant_id
              WHERE s.token_hash = ? AND s.revoked_at IS NULL`, U.sha256(token)) || null;
}
// Each set has its own participant list. A sign-in from another set (e.g. the rehearsal)
// does not count for the set that is active now — the player simply signs in again.
function activePlayer(req, set) {
  const p = currentPlayer(req);
  return p && p.set_id === set.id ? p : null;
}
const closesText = st => st.closeAt ? `answers accepted until ${U.fmtTime(st.closeAt, false).replace(/ \d{4},/, ',')}` : 'answers accepted';

function startSession(req, res, participantId) {
  const token = U.newToken();
  const code = U.recoveryCode();
  run(`INSERT INTO participant_sessions(participant_id, token_hash, recovery_code, created_at) VALUES (?,?,?,?)`,
    participantId, U.sha256(token), code, nowIso());
  U.setCookie(res, req, COOKIE, token, COOKIE_AGE);
  return code;
}

// ---------------- pages ----------------
function registerPage(res, { next = '/', error = '', phone = '', needCode = false } = {}) {
  const set = activeSet();
  const st = eventState(set);
  const n = questionCount(set.id);
  const body = html`
<section class="card hero">
  <p class="eyebrow">ECG Challenge</p>
  <h1>Find ${n} ECG${n === 1 ? '' : 's'} hidden around the hall</h1>
  <p class="muted">Scan each QR code, read the ECG on your phone and type your diagnosis. One answer per ECG — choose carefully.</p>
</section>
<section class="card">
  <h2>${needCode ? 'Move to this browser' : 'Sign in with your phone number'}</h2>
  ${needCode
    ? html`<p class="muted">This number is already active on another browser. Enter the 6-digit recovery code you received at sign-in to move here. The other browser will be signed out.</p>`
    : html`<p class="muted">Use the mobile number you registered for the conference.</p>`}
  ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
  <form method="post" action="${needCode ? '/recover' : '/register'}" class="stack" data-once>
    <input type="hidden" name="next" value="${next}">
    <label>Mobile number
      <input name="phone" type="tel" inputmode="tel" autocomplete="tel" required placeholder="08x-xxx-xxxx" value="${phone}">
    </label>
    ${needCode ? html`<label>Recovery code
      <input name="code" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="one-time-code" required placeholder="6 digits">
    </label>` : ''}
    <button class="btn primary">${needCode ? 'Move to this browser' : 'Start the hunt'}</button>
  </form>
  ${needCode ? html`<p class="small muted">Lost the code? Please find a moderator at the registration desk.</p>` : ''}
</section>
${!st.open ? html`<p class="center small muted">Activity status: ${st.label}</p>` : ''}`;
  U.sendHtml(res, page({ title: 'Sign in', body, scripts: ['/static/player.js?v=5'] }), error ? 400 : 200);
}

function welcomePage(res, player, code, next) {
  const body = html`
<section class="card hero">
  <p class="eyebrow">You're in</p>
  <h1>Welcome${player.name ? `, ${player.name}` : ''}</h1>
  <p class="muted">Participant ID <strong>${player.code}</strong></p>
</section>
<section class="card code-card">
  <h2>Your recovery code</h2>
  <p class="big-code" aria-label="Recovery code">${code.slice(0, 3)} ${code.slice(3)}</p>
  <p class="muted">Take a screenshot. If a QR opens in a different app or browser, enter this code to continue there. It is also shown on your progress page.</p>
</section>
<a class="btn primary block" href="${next}">${next === '/' ? 'See my progress' : 'Continue to the ECG'}</a>`;
  U.sendHtml(res, page({ title: 'Welcome', body }));
}

function dashboard(res, player, set) {
  const st = eventState(set);
  const qs = all('SELECT id, num FROM questions WHERE set_id = ? ORDER BY num', set.id);
  const TOTAL = qs.length || 1;
  const subs = new Set(all(`SELECT s.question_id FROM submissions s JOIN questions q ON q.id = s.question_id
                            WHERE s.participant_id = ? AND q.set_id = ?`, player.id, set.id).map(r => r.question_id));
  const done = subs.size;
  const body = html`
<section class="card hero">
  <p class="eyebrow">Participant ${player.code}</p>
  <h1>${done} <span class="of">/ ${qs.length}</span> submitted</h1>
  <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${qs.length}" aria-valuenow="${done}"><span style="width:${Math.round(done / TOTAL * 100)}%"></span></div>
  <p class="status ${st.open ? 'open' : 'closed'}"><span class="dot"></span>${st.open ? `Open — ${closesText(st)}` : st.label}</p>
</section>
<section class="card">
  <h2>Your ECGs</h2>
  <ul class="chips">
    ${qs.map(q => html`<li class="${subs.has(q.id) ? 'done' : ''}"><span>${pad(q.num)}</span><small>${subs.has(q.id) ? 'Submitted' : 'To find'}</small></li>`)}
  </ul>
  <p class="small muted">Scan the QR codes around the hall in any order. Scores and answers are not shown during the activity.</p>
</section>
<section class="card subtle">
  <h2>Recovery code</h2>
  <p class="mid-code">${player.recovery_code.slice(0, 3)} ${player.recovery_code.slice(3)}</p>
  <p class="small muted">Use it only if a QR code opens in another app or browser.</p>
</section>`;
  U.sendHtml(res, page({ title: 'My progress', body }));
}

function messagePage(res, { title, eyebrow, text, status = 200, qnum }) {
  const body = html`
<section class="card hero">
  ${eyebrow ? html`<p class="eyebrow">${eyebrow}</p>` : ''}
  <h1>${title}</h1>
  <p class="muted">${text}</p>
</section>
<a class="btn block" href="/">My progress</a>`;
  U.sendHtml(res, page({ title: qnum ? `ECG ${qnum}` : title, body }), status);
}

function submittedPage(res, num, fresh) {
  messagePage(res, {
    eyebrow: `ECG ${pad(num)}`,
    title: fresh ? 'Answer submitted!' : 'Already submitted',
    text: fresh ? 'Your answer has been recorded successfully. Find the next QR code to continue your ECG Hunt.'
      : 'You have already answered this ECG. Find the next QR code to continue your ECG Hunt.',
    qnum: pad(num)
  });
}

function questionPage(res, q) {
  const num = pad(q.num);
  const body = html`
<section class="q-head">
  <p class="eyebrow">ECG ${num} of ${questionCount(q.set_id)}</p>
  <h1>${q.question_text}</h1>
</section>
<figure class="ecg">
  <button type="button" class="ecg-open" data-zoom aria-label="Open ECG full screen">
    <img src="/ecg/${q.slug}?v=${q.image_version}" alt="ECG ${num}" decoding="async">
    <span class="zoom-hint">Tap to zoom</span>
  </button>
  ${q.credit ? html`<figcaption>${q.credit}</figcaption>` : ''}
</figure>
<form class="card answer" data-answer data-code="${q.slug}" data-max="${MAX_LEN}">
  <label for="answer">Your diagnosis</label>
  <p class="hint">Put your main diagnosis first — you may add differentials after it.</p>
  <textarea id="answer" name="answer" rows="3" maxlength="512" required placeholder="Type your answer (Thai or English)"></textarea>
  <div class="row between">
    <span class="small muted">One answer only — cannot be changed.</span>
    <span class="counter" aria-live="polite"><b>0</b>/${MAX_LEN}</span>
  </div>
  <p class="error" role="alert" hidden></p>
  <button class="btn primary block" type="submit">Submit answer</button>
</form>
<div class="viewer" hidden>
  <div class="viewer-bar">
    <button type="button" data-z="-1" aria-label="Zoom out">−</button>
    <button type="button" data-z="0">Fit</button>
    <button type="button" data-z="1" aria-label="Zoom in">+</button>
    <button type="button" data-close class="close">Close</button>
  </div>
  <div class="viewer-scroll"><img alt="ECG ${num} enlarged"></div>
</div>`;
  U.sendHtml(res, page({ title: `ECG ${num}`, body, scripts: ['/static/player.js?v=5'] }));
}

// ---------------- handlers ----------------
async function handle(req, res, url) {
  const p = url.pathname;

  const set = activeSet();

  if (p === '/' && req.method === 'GET') {
    const player = activePlayer(req, set);
    if (!player) return registerPage(res, { next: '/' });
    return dashboard(res, player, set);
  }

  if (p === '/register' && req.method === 'GET') {
    if (activePlayer(req, set)) return U.redirect(res, U.safeNext(url.searchParams.get('next')));
    return registerPage(res, { next: U.safeNext(url.searchParams.get('next')) });
  }

  if ((p === '/register' || p === '/recover') && req.method === 'POST') {
    if (!U.sameOrigin(req)) return U.send(res, 403, 'Forbidden', 'text/plain');
    const f = await U.readForm(req);
    const next = U.safeNext(f.next);
    const ip = U.clientIp(req);
    if (activePlayer(req, set)) return U.redirect(res, next);
    if (U.tooMany(`ip:${ip}`, 60, 15 * 60e3)) {
      return registerPage(res, { next, error: 'Too many attempts. Please wait 15 minutes or ask a moderator.' });
    }
    const phone = U.normalizePhone(f.phone);
    const participant = phone ? one('SELECT * FROM participants WHERE set_id = ? AND phone = ?', set.id, phone) : null;
    if (!participant) {
      U.recordAttempt(`ip:${ip}`);
      return registerPage(res, { next, phone: f.phone, error: 'This number is not in the registration list. Please check it, or ask a moderator.' });
    }
    if (participant.reg_status !== 'registered') {
      return registerPage(res, { next, error: 'This registration is not active. Please ask a moderator.' });
    }
    const active = one('SELECT * FROM participant_sessions WHERE participant_id = ? AND revoked_at IS NULL', participant.id);

    if (p === '/register') {
      if (active) return registerPage(res, { next, phone: f.phone, needCode: true });
      const code = startSession(req, res, participant.id);
      return welcomePage(res, participant, code, next);
    }
    // /recover — move the account to this browser with the 6-digit code
    if (!active) {
      const code = startSession(req, res, participant.id);
      return welcomePage(res, participant, code, next);
    }
    if (U.tooMany(`code:${participant.id}`, 5, 15 * 60e3)) {
      return registerPage(res, { next, phone: f.phone, needCode: true, error: 'Too many wrong codes. Please ask a moderator to reset your account.' });
    }
    if (String(f.code || '').trim() !== active.recovery_code) {
      U.recordAttempt(`code:${participant.id}`);
      U.recordAttempt(`ip:${ip}`);
      return registerPage(res, { next, phone: f.phone, needCode: true, error: 'Incorrect recovery code.' });
    }
    // Keep the same recovery code so screenshots stay valid.
    const token = U.newToken();
    tx(() => {
      run(`UPDATE participant_sessions SET revoked_at = ?, revoked_reason = 'moved' WHERE id = ?`, nowIso(), active.id);
      run(`INSERT INTO participant_sessions(participant_id, token_hash, recovery_code, created_at) VALUES (?,?,?,?)`,
        participant.id, U.sha256(token), active.recovery_code, nowIso());
    });
    U.setCookie(res, req, COOKIE, token, COOKIE_AGE);
    return U.redirect(res, next);
  }

  let m = /^\/q\/([A-Za-z0-9]{1,32})\/?$/.exec(p);
  if (m && req.method === 'GET') {
    const code = m[1].toLowerCase();
    const found = one('SELECT id, slug, set_id, num FROM questions WHERE slug = ?', code);
    if (!found) {
      // Number links (/q/01) only work for judges/admins previewing a question of the active set.
      if (/^\d{1,2}$/.test(code) && require('./staffauth').currentStaff(req)) {
        const q = one('SELECT slug FROM questions WHERE set_id = ? AND num = ?', set.id, parseInt(code, 10));
        if (q) return U.redirect(res, `/q/${q.slug}`);
      }
      return messagePage(res, { title: 'QR code not recognised', text: 'Please scan a QR code posted around the conference hall.', status: 404 });
    }
    // QR codes of a set that is not running now (e.g. last week's rehearsal) do nothing.
    if (found.set_id !== set.id) {
      return messagePage(res, { title: 'QR code not in use', text: 'This QR code belongs to an ECG Hunt that is not running now. Please scan the QR codes posted for the current activity.', status: 404 });
    }
    const qid = found.id, num = found.num;
    const self = `/q/${found.slug}`;
    const player = activePlayer(req, set);
    if (!player) return U.redirect(res, `/register?next=${self}`);
    const sub = one('SELECT id FROM submissions WHERE participant_id = ? AND question_id = ?', player.id, qid);
    if (sub) return submittedPage(res, num, url.searchParams.has('done'));
    const st = eventState(set);
    if (!st.open) {
      return messagePage(res, {
        eyebrow: `ECG ${pad(num)}`, qnum: pad(num),
        title: st.reason === 'not_started' ? 'Not open yet' : 'Activity closed',
        text: st.reason === 'not_started' ? 'The ECG Hunt has not started yet. Please come back later.' : 'The ECG Hunt is closed. No more answers are accepted.'
      });
    }
    const q = one('SELECT id, set_id, num, slug, question_text, credit, image_version, image IS NOT NULL AS has_image FROM questions WHERE id = ?', qid);
    if (!q || !q.has_image) return messagePage(res, { eyebrow: `ECG ${pad(num)}`, qnum: pad(num), title: 'Not ready yet', text: 'This ECG has not been published yet. Please try again later.' });
    return questionPage(res, q);
  }

  if (p === '/api/answer' && req.method === 'POST') {
    if (!U.sameOrigin(req)) return U.sendJson(res, { ok: false, error: 'Forbidden' }, 403);
    const player = activePlayer(req, set);
    if (!player) return U.sendJson(res, { ok: false, code: 'no_session', error: 'Your session has ended. Please sign in again.' }, 401);
    const f = await U.readForm(req);
    // Answers are addressed by the secret link code, never by question number,
    // and only to questions of the set that is running now.
    const q = typeof f.code === 'string' ? one('SELECT id, image_version, image IS NOT NULL AS has_image FROM questions WHERE slug = ? AND set_id = ?', f.code.toLowerCase(), set.id) : null;
    const qid = q && q.id;
    if (!q || !q.has_image) return U.sendJson(res, { ok: false, error: 'Unknown question.' }, 400);
    const st = eventState(set); // server clock decides
    if (!st.open) return U.sendJson(res, { ok: false, code: 'closed', error: 'The activity is closed. Your answer was not recorded.' }, 409);
    const answer = String(f.answer ?? '').replace(/\r\n/g, '\n').trim();
    if (!answer) return U.sendJson(res, { ok: false, error: 'Please type an answer.' }, 400);
    if (U.charLen(answer) > MAX_LEN) return U.sendJson(res, { ok: false, error: `Maximum ${MAX_LEN} characters.` }, 400);
    let subId;
    try {
      subId = Number(run(`INSERT INTO submissions(participant_id, question_id, answer, norm, image_version, submitted_at) VALUES (?,?,?,?,?,?)`,
        player.id, qid, answer, U.normalizeAnswer(answer), q.image_version, nowIso()).lastInsertRowid);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return U.sendJson(res, { ok: true, already: true });
      throw e;
    }
    // Auto-grade right away when the ECG has rules. The answer is already saved,
    // so a grading problem can never lose it — a judge grades it by hand instead.
    try { require('./ranking').autoGradeQuestion(qid, { onlyIds: [subId] }); }
    catch (e) { console.error('auto-grade failed', qid, subId, e.message); }
    return U.sendJson(res, { ok: true });
  }

  m = /^\/api\/status\/([a-z0-9]{6,32})$/.exec(p);
  if (m && req.method === 'GET') {
    const player = activePlayer(req, set);
    if (!player) return U.sendJson(res, { ok: false, code: 'no_session' }, 401);
    const q = one('SELECT id FROM questions WHERE slug = ? AND set_id = ?', m[1], set.id);
    const sub = q && one('SELECT id FROM submissions WHERE participant_id = ? AND question_id = ?', player.id, q.id);
    return U.sendJson(res, { ok: true, submitted: !!sub });
  }

  return false; // not handled
}

module.exports = { handle, currentPlayer, activePlayer, MAX_LEN, pad };
