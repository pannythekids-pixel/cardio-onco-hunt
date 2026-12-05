'use strict';
const { getSet, allSets, activeSetId, questionCount, createSet, resizeSet, newSlug, regenerateSlugs, ON_CLOUD, PERSISTENT, one, all, run, tx, nowIso, getSetting, setSetting, eventState, ecgLocked, audit } = require('./db');
const U = require('./util');
const { html, raw } = U;
const { page, flash } = require('./layout');
const { currentStaff } = require('./staffauth');
const { findImages, downloadImage, sniffMime, MAX_BYTES } = require('./ecgfetch');
const { MAX_LEN, pad } = require('./player');
const { computeRanking, autoGradeQuestion } = require('./ranking');
const { parseRules, LEAD } = require('./autograde');

// Every admin page works on one "working set", chosen with the switcher at the top.
function setBar(ws, staff, path) {
  const sets = allSets();
  const liveId = activeSetId();
  const base = path.split('/').slice(0, 3).join('/') || '/admin';
  return html`<div class="setbar noprint">
  <form method="get" action="${base}" class="row gap">
    <label class="inline-label">ECG set
      <select name="set" onchange="this.form.submit()">
        ${sets.map(s => html`<option value="${s.id}" ${raw(s.id === ws.id ? 'selected' : '')}>${s.name}${s.id === liveId ? ' — live for players' : ''}</option>`)}
      </select>
    </label>
    <noscript><button class="btn small">Switch</button></noscript>
  </form>
  ${ws.id === liveId
    ? html`<span class="tag ok">Live for players</span>`
    : html`<span class="tag warn">Not live — players currently see “${getSet(liveId).name}”</span>`}
  ${staff.role === 'admin' ? html`<a class="small" href="/admin/sets">Manage sets</a>` : ''}
</div>`;
}
function render(res, staff, active, title, body, opts = {}) {
  const ws = opts.ws;
  const full = ws ? html`${setBar(ws, staff, opts.path || '/admin')}${body}` : body;
  U.sendHtml(res, page({ title, body: full, admin: { staff, active, wsId: ws && ws.id }, wide: true, ...opts }), opts.status || 200);
}
function msgs(url) {
  return [flash(url.searchParams.get('msg'), 'ok'), flash(url.searchParams.get('err'), 'bad')];
}
const back = (res, path, msg, isErr) => U.redirect(res, `${path}${path.includes('?') ? '&' : '?'}${isErr ? 'err' : 'msg'}=${encodeURIComponent(msg)}`);
const forbidden = res => U.send(res, 403, 'Admins only', 'text/plain; charset=utf-8');

// ============================================================ OVERVIEW
function overview(res, staff, url, ws) {
  const st = eventState(ws);
  const c = one(`SELECT
      (SELECT COUNT(*) FROM participants WHERE set_id = ?1) AS participants,
      (SELECT COUNT(DISTINCT ps.participant_id) FROM participant_sessions ps JOIN participants p ON p.id = ps.participant_id WHERE ps.revoked_at IS NULL AND p.set_id = ?1) AS active,
      (SELECT COUNT(*) FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ?1) AS subs,
      (SELECT COUNT(*) FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ?1 AND s.grade IS NULL) AS ungraded,
      (SELECT COUNT(DISTINCT s.participant_id) FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ?1) AS players`, ws.id);
  const qs = all(`SELECT q.id, q.num, q.topic, q.image IS NOT NULL AS has_image, q.image_needs_review,
      (SELECT COUNT(*) FROM submissions s WHERE s.question_id = q.id) AS n,
      (SELECT COUNT(*) FROM submissions s WHERE s.question_id = q.id AND s.grade IS NULL) AS ung
      FROM questions q WHERE q.set_id = ? ORDER BY q.num`, ws.id);
  const missing = qs.filter(q => !q.has_image).length;
  const review = qs.filter(q => q.image_needs_review).length;
  const body = html`
${msgs(url)}
<div class="page-head">
  <h1>Overview · ${ws.name}</h1>
  <p class="status ${st.open ? 'open' : 'closed'}"><span class="dot"></span>${st.label}${st.open && st.closeAt ? ` · closes ${U.fmtTime(st.closeAt, false)}` : ''}</p>
</div>
${!PERSISTENT ? html`<div class="flash bad"><strong>No persistent disk.</strong> Everything on this server will be lost at the next restart. On Render: add a Disk (mount path /var/data) and set DATA_DIR=/var/data.</div>` : ''}
${missing ? html`<div class="flash warn">${missing} question(s) have no ECG image yet — players will see "Not ready yet". ${staff.role === 'admin' ? raw('<a href="/admin/questions">Add ECGs</a>') : ''}</div>` : ''}
${review ? html`<div class="flash warn">${review} ECG image(s) were picked automatically and still need a check. ${staff.role === 'admin' ? raw('<a href="/admin/questions">Review</a>') : ''}</div>` : ''}
<div class="stats">
  <div class="stat"><b>${c.participants}</b><span>Participants imported</span></div>
  <div class="stat"><b>${c.active}</b><span>Signed in (active browser)</span></div>
  <div class="stat"><b>${c.players}</b><span>Have submitted ≥ 1</span></div>
  <div class="stat"><b>${c.subs}</b><span>Answers received</span></div>
  <div class="stat ${c.ungraded ? 'hot' : ''}"><b>${c.ungraded}</b><span>Waiting for grading</span></div>
</div>
<section class="card">
  <h2>Per ECG</h2>
  <table class="tbl">
    <thead><tr><th>#</th><th>Topic (judges only)</th><th>ECG</th><th class="num">Answers</th><th class="num">Ungraded</th><th></th></tr></thead>
    <tbody>${qs.map(q => html`<tr>
      <td>${pad(q.num)}</td><td>${q.topic}</td>
      <td>${q.has_image ? (q.image_needs_review ? html`<span class="tag warn">check</span>` : html`<span class="tag ok">ready</span>`) : html`<span class="tag bad">missing</span>`}</td>
      <td class="num">${q.n}</td><td class="num">${q.ung}</td>
      <td class="right"><a href="/admin/grading/${q.id}">Grade</a></td></tr>`)}</tbody>
  </table>
</section>`;
  render(res, staff, 'overview', 'Overview', body, { ws, path: url.pathname });
}

// ============================================================ QUESTIONS
function questionsList(res, staff, url, ws) {
  const qs = all('SELECT id, num, topic, question_text, image IS NOT NULL AS has_image, image_version, image_needs_review, source_url, (SELECT COUNT(*) FROM submissions s WHERE s.question_id = questions.id) AS n FROM questions WHERE set_id = ? ORDER BY num', ws.id);
  const locked = false;
  const anyLocked = qs.some(q => ecgLocked(q.id));
  const body = html`
${msgs(url)}
<div class="page-head">
  <h1>Questions · ${ws.name} <span class="muted">(${qs.length} ECGs)</span></h1>
  <p class="small muted" style="flex-basis:100%;order:3;margin:0">Change the number of ECGs in <a href="/admin/sets">Sets</a>. To add an ECG: open a question → "Open source page" → right-click the ECG → Copy Image → back on the question page press ⌘ V.</p>
  <div class="row gap">
    ${locked ? '' : html`<form method="post" action="/admin/questions/autofetch?set=${ws.id}" data-confirm="Try to fetch an ECG image from each question's source page (only for questions that have no image yet)? Sites such as LITFL block this — copy & paste always works." data-busy="Fetching ECGs…"><button class="btn">Try auto-fetch</button></form>`}
    <a class="btn" href="/admin/qr">QR codes</a>
  </div>
</div>
${anyLocked ? html`<div class="flash warn">ECGs that players have already answered are locked while the activity runs. Text and answer keys can still be edited. Unlock in <a href="/admin/settings">Settings</a> only if you must replace an image.</div>` : ''}
<div class="qgrid">
  ${qs.map(q => html`<a class="qcard" href="/admin/questions/${q.id}">
    <div class="thumb">${q.has_image ? html`<img src="/ecg/${q.id}?v=${q.image_version}" alt="" loading="lazy">` : html`<span>No ECG yet</span>`}</div>
    <div class="qmeta">
      <p class="eyebrow">ECG ${pad(q.num)} ${q.image_needs_review ? html`<span class="tag warn">check image</span>` : ''}</p>
      <strong>${q.topic || 'Untitled'}</strong>
      <span class="small muted">${q.question_text}</span>
      <span class="small muted">${q.n} answers · image v${q.image_version}</span>
    </div>
  </a>`)}
</div>
${qs.length === 0 ? html`<div class="card empty">This set has no ECGs. Set the number of ECGs in <a href="/admin/sets">Sets</a>.</div>` : ''}`;
  render(res, staff, 'questions', 'Questions', body, { ws, path: url.pathname, scripts: ['/static/admin.js?v=7'] });
}

function questionEdit(res, staff, url, id, ws) {
  const q = one('SELECT id, set_id, num, slug, topic, question_text, answer_key, auto_rules, source_url, credit, image IS NOT NULL AS has_image, image_mime, length(image) AS bytes, image_version, image_origin, image_needs_review, updated_at FROM questions WHERE id = ?', id);
  if (!q) return U.send(res, 404, 'Not found', 'text/plain');
  const n = one('SELECT COUNT(*) AS n FROM submissions WHERE question_id = ?', id).n;
  const locked = ecgLocked(id);
  const body = html`
${msgs(url)}
<div class="page-head">
  <h1>${ws.name} · ECG ${pad(q.num)}</h1>
  <div class="row gap"><a class="btn" href="/admin/questions">All questions</a>${q.set_id === activeSetId() ? html`<a class="btn" href="/q/${q.slug}" target="_blank" rel="noopener">Open player view</a>` : ''}</div>
</div>
<div class="split">
  <section class="card">
    <h2>ECG image</h2>
    ${q.has_image
      ? html`<a href="/ecg/${q.id}?v=${q.image_version}" target="_blank" rel="noopener"><img class="preview" src="/ecg/${q.id}?v=${q.image_version}" alt="ECG ${pad(q.num)}"></a>
        <p class="small muted">Version ${q.image_version} · ${q.image_mime} · ${Math.round(q.bytes / 1024)} KB${q.image_origin ? html` · from <a href="${q.image_origin}" target="_blank" rel="noopener">${shortUrl(q.image_origin)}</a>` : ''}</p>
        ${q.image_needs_review ? html`<div class="flash warn">This image was picked automatically. Check it matches the answer key, then confirm.
          <form method="post" action="/admin/questions/${q.id}/confirm" class="inline"><button class="btn small">Image is correct</button></form></div>` : ''}
        ${locked ? '' : html`<form method="post" action="/admin/questions/${q.id}/remove-image" class="remove-image" data-confirm="Remove the ECG image of ECG ${pad(q.num)}? Players will see “Not ready yet” for this ECG until you add a new image.${n ? ' Answers already given are kept.' : ''}">
          <button class="btn small danger-outline">Remove image</button></form>`}`
      : html`<div class="empty">No ECG image yet</div>`}
    ${locked
      ? html`<p class="flash warn">Locked — players have already answered this ECG. Unlock in <a href="/admin/settings">Settings</a> to replace it.</p>`
      : html`
      ${n ? html`<p class="flash warn">${n} answer(s) were given for image v${q.image_version}. Replacing it creates v${q.image_version + 1}; judges will see which version each player answered.</p>` : ''}
      <h3>Add the ECG image</h3>
      <ol class="howto">
        <li>${q.source_url ? html`<a class="btn small" href="${q.source_url}" target="_blank" rel="noopener">Open source page ↗</a>` : 'Open the page with the ECG'}</li>
        <li>Right-click the ECG (two-finger tap on a trackpad) → <b>Copy Image</b></li>
        <li>Come back here and press <b>⌘ V</b> — or drag an image file onto the box</li>
      </ol>
      <div class="dropzone" data-drop="${q.id}" tabindex="0">
        <strong>Paste (⌘ V) or drop the ECG here</strong>
        <span class="small muted">PNG / JPG — large images are resized automatically to 2400 px (sharp enough to zoom)</span>
      </div>
      <form class="stack" data-upload="${q.id}">
        <input type="file" name="file" accept="image/png,image/jpeg,image/webp" required>
        <button class="btn">Upload a file instead</button>
      </form>
      <details class="more">
        <summary>Try fetching from a link (some sites, including LITFL, block this)</summary>
        <form class="stack" data-find="${q.id}">
          <input type="url" name="url" placeholder="https://… page or direct image link" value="${q.source_url}" required>
          <button class="btn">Find images on this page</button>
        </form>
        <div class="pick" data-pick="${q.id}" hidden></div>
      </details>`}
  </section>
  <section class="card">
    <h2>Text</h2>
    ${q.auto_rules ? html`<form method="post" action="/admin/grading/${q.id}/autograde" class="inline" data-confirm="Re-run auto-grading for ECG ${pad(q.num)}? Answers graded by hand are not changed.">
      <button class="btn small">Re-run auto-grading on ${n} answer(s)</button></form>` : ''}
    <form method="post" action="/admin/questions/${q.id}" class="stack">
      <label>Topic <span class="muted">(judges only)</span><input name="topic" value="${q.topic}"></label>
      <label>Question shown to players<textarea name="question_text" rows="2" required>${q.question_text}</textarea></label>
      <label>Answer key / grading guide <span class="muted">(judges only)</span><textarea name="answer_key" rows="5">${q.answer_key}</textarea></label>
      <label>Auto-grading rules <span class="muted">(leave empty to grade by hand only)</span>
        <textarea name="auto_rules" rows="5" class="mono" placeholder="must: AFL&#10;never: AF | SVT" data-rules="${q.id}">${q.auto_rules}</textarea></label>
      ${rulesErrors(q.auto_rules)}
      <details class="more rules-help"><summary>How the rules work</summary>
        <ul class="small">
          <li><b>First must line = the main diagnosis.</b> Players are told to write their main diagnosis first, so it has to appear within the first ${LEAD + 1} words (“Rhythm: AFL”, “น่าจะเป็น AFL” are fine). Differentials after it are allowed: “AFL ddx AF” → 1.</li>
          <li><b>More must lines</b> = details that must also be somewhere in the answer (e.g. <i>must: negative concordance</i>).</li>
          <li><b>never:</b> wrong diagnoses. Wrong one only → <b>0</b>. Wrong one written <i>before</i> the main one (“AF ddx AFL”) → <b>left for a judge</b>.</li>
          <li>Main diagnosis missing → <b>0</b>. Main diagnosis late in a long answer, a detail missing, or a near spelling → <b>left for a judge</b>.</li>
          <li>Alternatives are separated by <b>|</b>. Common ECG names are understood automatically: AFL = atrial flutter, AF = atrial fibrillation, VT = ventricular tachycardia, CHB = complete heart block, WPW, LBBB, STEMI, TdP, ARVC, HCM … A-FL / A.F.L. count as AFL.</li>
          <li>Case, spaces and punctuation are ignored; abbreviations match whole words only (VT never matches SVT). Thai words work too.</li>
          <li>Judges can always change an auto grade; grades given by hand are never changed by the auto-grader.</li>
        </ul>
      </details>
      <div class="rules-test row gap wrap-row">
        <input type="text" placeholder="Try an answer, e.g. AFL 1:1 ddx AF" data-rules-try="${q.id}">
        <span class="small" data-rules-result></span>
      </div>
      <label>Source page<input name="source_url" type="url" value="${q.source_url}"></label>
      <label>Credit line under the image<input name="credit" value="${q.credit}"></label>
      <button class="btn primary">Save text</button>
      <p class="small muted">Last saved ${U.fmtTime(q.updated_at)}</p>
    </form>
  </section>
</div>`;
  render(res, staff, 'questions', `ECG ${pad(q.num)}`, body, { ws, path: url.pathname, scripts: ['/static/admin.js?v=7'] });
}
function rulesErrors(text) {
  const r = parseRules(text);
  if (r.errors.length) return html`<p class="error small">${r.errors.join(' · ')}</p>`;
  if (!r.active && String(text || '').trim()) return html`<p class="error small">Add at least one “must:” line.</p>`;
  return '';
}
const shortUrl = u => { try { const x = new URL(u); return x.host + x.pathname.slice(0, 40); } catch { return u; } };

function storeImage(staff, id, buf, mime, origin, needsReview) {
  run(`UPDATE questions SET image = ?, image_mime = ?, image_version = image_version + 1, image_origin = ?, image_needs_review = ?, updated_at = ? WHERE id = ?`,
    buf, mime, origin || '', needsReview ? 1 : 0, nowIso(), id);
  audit(staff.id, 'image', `q${id} ${origin || 'upload'} ${buf.length}B`);
}

// ============================================================ GRADING
function gradingList(res, staff, url, ws) {
  const qs = all(`SELECT q.id, q.num, q.topic,
      COUNT(s.id) AS n, SUM(s.id IS NOT NULL AND s.grade IS NULL) AS ung, SUM(s.grade = 'correct') AS ok, SUM(s.grade = 'partial') AS half, SUM(s.graded_via = 'auto') AS auto, SUM(s.grade IS NULL AND s.auto_note LIKE 'needs review%') AS review, COUNT(DISTINCT s.norm) AS groups, (q.auto_rules <> '') AS has_rules
      FROM questions q LEFT JOIN submissions s ON s.question_id = q.id WHERE q.set_id = ? GROUP BY q.id ORDER BY q.num`, ws.id);
  const tot = qs.reduce((a, q) => a + (q.ung || 0), 0);
  const body = html`
${msgs(url)}
<div class="page-head"><h1>Grading · ${ws.name}</h1>
  <div class="row gap wrap-row"><p class="muted" style="margin:0">${tot} answer(s) still ungraded</p>
  <form method="post" action="/admin/grading/autograde-all?set=${ws.id}" data-confirm="Re-run auto-grading for every ECG of ${ws.name} that has rules? Answers graded by hand are not changed.">
    <button class="btn small">Re-run auto-grading (all ECGs)</button></form></div></div>
<table class="tbl">
  <thead><tr><th>#</th><th>Topic</th><th class="num">Answers</th><th class="num">Distinct</th><th class="num">Correct</th><th class="num">Half</th><th class="num">Auto</th><th class="num">Ungraded</th><th></th></tr></thead>
  <tbody>${qs.map(q => html`<tr>
    <td>${pad(q.num)}</td><td>${q.topic}</td><td class="num">${q.n}</td><td class="num">${q.n ? q.groups : 0}</td>
    <td class="num">${q.ok || 0}</td><td class="num">${q.half || 0}</td><td class="num">${q.has_rules ? (q.auto || 0) : html`<span class="small muted">no rules</span>`}</td><td class="num">${q.ung ? html`<span class="tag warn">${q.ung}${q.review ? ` · ${q.review} review` : ''}</span>` : 0}</td>
    <td class="right"><a class="btn small ${q.ung ? 'primary' : ''}" href="/admin/grading/${q.id}">${q.ung ? 'Grade' : 'Review'}</a></td></tr>`)}</tbody>
</table>`;
  render(res, staff, 'grading', 'Grading', body, { ws, path: url.pathname });
}

function gradingQuestion(res, staff, url, id, ws) {
  const q = one('SELECT id, set_id, num, topic, question_text, answer_key, auto_rules, image IS NOT NULL AS has_image, image_version FROM questions WHERE id = ?', id);
  if (!q) return U.send(res, 404, 'Not found', 'text/plain');
  const show = ['open', 'auto', 'all'].includes(url.searchParams.get('show')) ? url.searchParams.get('show') : 'open';
  const onlyOpen = show === 'open';
  const subs = all(`SELECT s.*, p.code, p.name, st.email AS grader
      FROM submissions s JOIN participants p ON p.id = s.participant_id LEFT JOIN staff st ON st.id = s.graded_by
      WHERE s.question_id = ? ORDER BY s.submitted_at`, id);
  const groups = new Map();
  for (const s of subs) {
    if (!groups.has(s.norm)) groups.set(s.norm, []);
    groups.get(s.norm).push(s);
  }
  let list = [...groups.entries()].map(([norm, items]) => {
    const variants = new Map();
    items.forEach(i => variants.set(i.answer, (variants.get(i.answer) || 0) + 1));
    const label = [...variants.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const c = items.filter(i => i.grade === 'correct').length;
    const h = items.filter(i => i.grade === 'partial').length;
    const w = items.filter(i => i.grade === 'incorrect').length;
    return { norm, items, label, c, h, w, u: items.length - c - h - w, variants: variants.size };
  });
  list.sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
  const totalUng = list.reduce((a, g) => a + g.u, 0);
  if (onlyOpen) list = list.filter(g => g.u > 0);
  if (show === 'auto') list = list.filter(g => g.items.some(i => i.graded_via === 'auto'));
  const hist = new Map();
  if (subs.length) {
    for (const h of all(`SELECT h.*, st.email FROM grade_history h LEFT JOIN staff st ON st.id = h.staff_id
                          WHERE h.submission_id IN (SELECT id FROM submissions WHERE question_id = ?) ORDER BY h.at`, id)) {
      if (!hist.has(h.submission_id)) hist.set(h.submission_id, []);
      hist.get(h.submission_id).push(h);
    }
  }
  const prevQ = one('SELECT id, num FROM questions WHERE set_id = ? AND num < ? ORDER BY num DESC LIMIT 1', q.set_id, q.num);
  const nextQ = one('SELECT id, num FROM questions WHERE set_id = ? AND num > ? ORDER BY num LIMIT 1', q.set_id, q.num);
  const backUrl = `${url.pathname}?show=${show}`;
  const gradeBtns = (action, fields, cur) => html`<form method="post" action="${action}" class="grade-btns">
      ${fields.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
      <input type="hidden" name="back" value="${backUrl}">
      <button name="grade" value="correct" class="g ok ${cur === 'correct' ? 'on' : ''}" title="Correct — 1 point">✓ Correct</button>
      <button name="grade" value="partial" class="g half ${cur === 'partial' ? 'on' : ''}" title="Half — 0.5 point">½ Half</button>
      <button name="grade" value="incorrect" class="g bad ${cur === 'incorrect' ? 'on' : ''}" title="Incorrect — 0 points">✗ Incorrect</button>
    </form>`;
  const body = html`
${msgs(url)}
<div class="page-head">
  <h1>Grading · ${ws.name} · ECG ${pad(q.num)}</h1>
  <div class="row gap">
    ${prevQ ? html`<a class="btn small" href="/admin/grading/${prevQ.id}">← ${pad(prevQ.num)}</a>` : ''}
    <a class="btn small" href="/admin/grading">All</a>
    ${nextQ ? html`<a class="btn small" href="/admin/grading/${nextQ.id}">${pad(nextQ.num)} →</a>` : ''}
  </div>
</div>
<div class="split grading">
  <aside class="card sticky">
    ${q.has_image ? html`<a href="/ecg/${q.id}?v=${q.image_version}" target="_blank" rel="noopener"><img class="preview" src="/ecg/${q.id}?v=${q.image_version}" alt="ECG"></a>` : html`<div class="empty">No image</div>`}
    <p class="small muted">Image v${q.image_version} · ${q.topic}</p>
    <p><strong>${q.question_text}</strong></p>
    <h3>Answer key</h3>
    <div class="key">${q.answer_key || '—'}</div>
    <h3>Auto-grading rules</h3>
    ${q.auto_rules ? html`<div class="key mono">${q.auto_rules}</div>
      <form method="post" action="/admin/grading/${q.id}/autograde" data-confirm="Re-run auto-grading for this ECG? Answers graded by hand are not changed." style="margin-top:.5rem">
        <button class="btn small">Re-run auto-grading</button></form>`
      : html`<p class="small muted">None — graded by hand.${staff.role === 'admin' ? raw(` <a href="/admin/questions/${q.id}">Add rules</a>`) : ''}</p>`}
  </aside>
  <section>
    <div class="row between gap wrap-row">
      <p class="muted">${subs.length} answers in ${groups.size} group(s) · <strong>${totalUng}</strong> ungraded. Correct = 1 point · Half = 0.5 · Incorrect = 0. Groups ignore case, spacing and trailing punctuation only.</p>
      <div class="seg">
        <a href="?show=open" class="${show === 'open' ? 'on' : ''}">Needs grading</a>
        <a href="?show=auto" class="${show === 'auto' ? 'on' : ''}">Auto-graded</a>
        <a href="?show=all" class="${show === 'all' ? 'on' : ''}">All groups</a>
      </div>
    </div>
    ${list.length === 0 ? html`<div class="card empty">${subs.length ? 'Everything here is graded. 🎉' : 'No answers yet.'}</div>` : ''}
    ${list.map(g => html`<article class="group card">
      <div class="group-head">
        <div>
          <p class="answer-text">${g.label}${g.items.some(i => i.graded_via === 'auto') ? html` <span class="tag auto">auto</span>` : ''}</p>
          ${g.u && g.items.find(i => !i.grade && i.auto_note) ? html`<p class="small review-note">${g.items.find(i => !i.grade && i.auto_note).auto_note}</p>` : ''}
          <p class="small muted">${g.items.length} player(s)${g.variants > 1 ? ` · ${g.variants} spellings` : ''} ·
            <span class="okc">✓ ${g.c}</span> · <span class="halfc">½ ${g.h}</span> · <span class="badc">✗ ${g.w}</span> · <span>? ${g.u}</span></p>
        </div>
        ${gradeBtns(`/admin/grading/${q.id}/group`, [['norm', g.norm]], g.c === g.items.length ? 'correct' : g.h === g.items.length ? 'partial' : g.w === g.items.length ? 'incorrect' : '')}
      </div>
      <details>
        <summary>Individual answers</summary>
        <table class="tbl compact">
          <thead><tr><th>Player</th><th>Answer as typed</th><th>Submitted</th><th>Grade</th><th></th></tr></thead>
          <tbody>${g.items.map(s => html`<tr>
            <td>${s.code}<br><span class="small muted">${s.name}</span></td>
            <td>${s.answer}${s.image_version !== q.image_version ? html`<br><span class="tag warn">answered image v${s.image_version}</span>` : ''}</td>
            <td class="small">${U.fmtTimeMs(s.submitted_at)}</td>
            <td>${s.grade ? html`<span class="tag ${s.grade === 'correct' ? 'ok' : s.grade === 'partial' ? 'half' : 'bad'}">${GRADE_LABEL[s.grade]}</span>${s.graded_via === 'auto' ? html` <span class="tag auto">auto</span>` : ''}<br><span class="small muted">${s.graded_via === 'auto' ? (s.auto_note || '').replace(/^auto: /, '') : (s.grader || '')}</span>` : html`<span class="tag">ungraded</span>${s.auto_note ? html`<br><span class="small review-note">${s.auto_note}</span>` : ''}`}
              ${hist.get(s.id) ? html`<details class="hist"><summary class="small">history (${hist.get(s.id).length})</summary>
                <ul class="small">${hist.get(s.id).map(h => html`<li>${U.fmtTime(h.at)} · ${h.email || '?'} · ${h.old_grade ? GRADE_LABEL[h.old_grade] : 'none'} → ${h.new_grade ? GRADE_LABEL[h.new_grade] : 'none'} (${h.via})</li>`)}</ul></details>` : ''}</td>
            <td>${gradeBtns(`/admin/grading/${q.id}/one`, [['sid', s.id]], s.grade)}</td>
          </tr>`)}</tbody>
        </table>
      </details>
    </article>`)}
  </section>
</div>`;
  render(res, staff, 'grading', `Grade ECG ${pad(q.num)}`, body, { ws, path: url.pathname });
}

const GRADE_LABEL = { correct: 'correct (1)', partial: 'half (0.5)', incorrect: 'incorrect (0)' };
function applyGrade(staff, subs, grade, via) {
  const now = nowIso();
  let changed = 0;
  tx(() => {
    for (const s of subs) {
      if (s.grade === grade && s.graded_via !== 'auto') continue;
      if (s.grade === grade) { run("UPDATE submissions SET graded_via = 'manual', graded_by = ?, graded_at = ? WHERE id = ?", staff.id, now, s.id); changed++; continue; } // judge confirms an auto grade
      run(`UPDATE submissions SET grade = ?, graded_by = ?, graded_at = ?, graded_via = 'manual', first_graded_at = COALESCE(first_graded_at, ?) WHERE id = ?`, grade, staff.id, now, now, s.id);
      run(`INSERT INTO grade_history(submission_id, old_grade, new_grade, staff_id, via, at) VALUES (?,?,?,?,?,?)`, s.id, s.grade, grade, staff.id, via, now);
      changed++;
    }
  });
  return changed;
}

// ============================================================ PARTICIPANTS
function participantsPage(res, staff, url, ws) {
  const qtext = (url.searchParams.get('q') || '').trim();
  const like = `%${qtext}%`;
  const digits = qtext.replace(/\D/g, '');
  const rows = all(`SELECT p.*,
      (SELECT COUNT(*) FROM submissions s WHERE s.participant_id = p.id) AS n,
      (SELECT created_at FROM participant_sessions ps WHERE ps.participant_id = p.id AND ps.revoked_at IS NULL) AS bound_at,
      (SELECT recovery_code FROM participant_sessions ps WHERE ps.participant_id = p.id AND ps.revoked_at IS NULL) AS rcode
      FROM participants p
      WHERE p.set_id = ? AND (? = '' OR p.code LIKE ? OR p.name LIKE ? OR (? <> '' AND p.phone LIKE ?))
      ORDER BY p.code LIMIT 200`, ws.id, qtext, like, like, digits, `%${digits}%`);
  const total = one('SELECT COUNT(*) AS n FROM participants WHERE set_id = ?', ws.id).n;
  const isAdmin = staff.role === 'admin';
  const body = html`
${msgs(url)}
<div class="page-head"><h1>Participants · ${ws.name}</h1><p class="muted">${total} imported · each set has its own list</p></div>
<form class="row gap search" method="get">
  <input name="q" value="${qtext}" placeholder="Search ID, name or phone" autofocus>
  <button class="btn">Search</button>
</form>
<table class="tbl">
  <thead><tr><th>ID</th><th>Name</th><th>Phone</th><th>Recovery code</th><th>Status</th><th>Browser</th><th class="num">Answers</th><th></th></tr></thead>
  <tbody>${rows.map(r => html`<tr>
    <td>${r.code}</td><td>${r.name}</td><td class="phone-cell">${maskPhone(r.phone, isAdmin)}</td><td>${r.rcode ? html`<span class="rcode" title="Give it only after checking the player's name">${r.rcode}</span>` : html`<span class="small muted">—</span>`}</td>
    <td>${r.reg_status === 'registered' ? html`<span class="tag ok">registered</span>` : html`<span class="tag bad">${r.reg_status}</span>`}</td>
    <td>${r.bound_at ? html`<span class="small">since ${U.fmtTime(r.bound_at, false)}</span>` : html`<span class="small muted">not signed in</span>`}</td>
    <td class="num">${r.n}</td>
    <td class="right">${r.bound_at ? html`<form method="post" action="/admin/participants/${r.id}/reset" data-confirm="Sign ${r.code} out of their current browser? Their answers are kept; they can sign in again on any browser."><button class="btn small">Reset browser</button></form>` : ''}</td>
  </tr>`)}</tbody>
</table>
${rows.length === 200 ? html`<p class="small muted">Showing the first 200 — search to narrow down.</p>` : ''}
${isAdmin ? html`
<div class="split">
<section class="card">
  <h2>Import from Excel / CSV</h2>
  <p class="small muted">The first sheet is read in this browser; you choose which columns hold the ID, name, phone and status before anything is saved. Existing IDs are updated; duplicate or invalid phone numbers are skipped and listed.</p>
  <div data-import>
    <input type="file" accept=".xlsx,.xls,.csv" data-import-file>
    <div data-import-map hidden></div>
  </div>
</section>
<section class="card">
  <h2>Add one participant</h2>
  <form method="post" action="/admin/participants/add?set=${ws.id}" class="stack">
    <label>Participant ID<input name="code" required></label>
    <label>Full name<input name="name"></label>
    <label>Mobile number<input name="phone" type="tel" required></label>
    <button class="btn">Add</button>
  </form>
  <h3>Testing</h3>
  <form method="post" action="/admin/participants/demo?set=${ws.id}" class="row gap wrap-row demo-form" data-confirm="Add demo players to ${ws.name}? They get phone numbers 099-000-xxxx and continue after any demo players already in this set.">
    <label class="inline-label">Number of demo players
      <input name="count" type="number" min="1" max="500" value="10" required>
    </label>
    <button class="btn small">Add demo players</button>
  </form>
  <p class="small muted">Phones 099-000-0001, 099-000-0002, … — adding again continues the numbering.</p>
</section>
</div>` : ''}`;
  render(res, staff, 'participants', 'Participants', body, { ws, path: url.pathname, scripts: isAdmin ? ['https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js', '/static/admin.js?v=7'] : ['/static/admin.js?v=7'] });
}
function maskPhone(p, full) {
  if (full) return p.replace(/^(\d{3})(\d{3})(\d+)$/, '$1-$2-$3');
  return p.slice(0, 3) + '-xxx-' + p.slice(-4);
}

function importParticipants(staff, rows, setId) {
  const report = { added: 0, updated: 0, skipped: [] };
  const seenPhone = new Map(), seenCode = new Set();
  let auto = (one('SELECT COUNT(*) AS n FROM participants WHERE set_id = ?', setId).n || 0);
  tx(() => {
    rows.forEach((r, i) => {
      const line = i + 2; // header is line 1
      let code = String(r.code ?? '').trim();
      const name = String(r.name ?? '').trim();
      const phone = U.normalizePhone(r.phone);
      const statusRaw = String(r.status ?? '').trim();
      const status = /cancel|ยกเลิก|inactive|withdraw|refund/i.test(statusRaw) ? 'cancelled' : 'registered';
      if (!phone) { report.skipped.push(`Row ${line}: invalid phone "${r.phone ?? ''}"`); return; }
      if (seenPhone.has(phone)) { report.skipped.push(`Row ${line}: phone ${phone} duplicates row ${seenPhone.get(phone)}`); return; }
      seenPhone.set(phone, line);
      if (!code) { do { auto++; code = 'P' + String(auto).padStart(4, '0'); } while (one('SELECT 1 FROM participants WHERE set_id = ? AND code = ?', setId, code)); }
      if (seenCode.has(code)) { report.skipped.push(`Row ${line}: ID ${code} appears twice`); return; }
      seenCode.add(code);
      const byPhone = one('SELECT * FROM participants WHERE set_id = ? AND phone = ?', setId, phone);
      if (byPhone && byPhone.code !== code) { report.skipped.push(`Row ${line}: phone ${phone} already belongs to ${byPhone.code}`); return; }
      const byCode = one('SELECT * FROM participants WHERE set_id = ? AND code = ?', setId, code);
      if (byCode) {
        run('UPDATE participants SET name = ?, phone = ?, reg_status = ? WHERE id = ?', name || byCode.name, phone, status, byCode.id);
        report.updated++;
      } else {
        run('INSERT INTO participants(set_id, code, name, phone, reg_status, created_at) VALUES (?,?,?,?,?,?)', setId, code, name, phone, status, nowIso());
        report.added++;
      }
    });
  });
  audit(staff.id, 'import', JSON.stringify({ set: setId, added: report.added, updated: report.updated, skipped: report.skipped.length }));
  return report;
}

// ============================================================ RESULTS
function resultsPage(res, staff, url, ws) {
  const st = eventState(ws);
  const r = computeRanking(ws.id);
  const finalizedAt = ws.finalized_at;
  const canFinalize = !st.open && r.ungraded === 0 && r.totalSubs > 0;
  const isAdmin = staff.role === 'admin';
  const body = html`
${msgs(url)}
<div class="page-head">
  <h1>Results · ${ws.name}</h1>
  <div class="row gap">
    <a class="btn small" href="/admin/export/results.csv?set=${ws.id}">Download ranking (CSV)</a>
    <a class="btn small" href="/admin/export/answers.csv?set=${ws.id}">Download all answers (CSV)</a>
  </div>
</div>
${finalizedAt
  ? html`<div class="flash ok">Finalized on ${U.fmtTime(finalizedAt)} by ${ws.finalized_by}. ${isAdmin ? raw(`<form method="post" action="/admin/results/unfinalize?set=${ws.id}" class="inline" data-confirm="Re-open results for corrections?"><button class="link">Undo finalize</button></form>`) : ''}</div>`
  : html`<div class="flash ${canFinalize ? 'ok' : 'warn'}">
      <strong>Provisional.</strong>
      ${st.open ? ' The activity is still open.' : ''}
      ${r.ungraded ? html` ${r.ungraded} answer(s) are not graded yet.` : ''}
      ${canFinalize && isAdmin ? html`<form method="post" action="/admin/results/finalize?set=${ws.id}" class="inline" data-confirm="Finalize the results? The ranking will be saved as the official result.">
        <button class="btn small primary">Finalize results</button></form>` : ''}
    </div>`}
<p class="muted small">Ranking: highest score first (correct = 1, half = 0.5, incorrect = 0); ties broken by the earliest submission time of the player's last answer that earned points (server time, millisecond precision). Players with 0 points are not ranked. Prize places: ranks 1–5, extended when tied at 5th.</p>
<table class="tbl">
  <thead><tr><th>Rank</th><th>Participant</th><th>Phone</th><th class="num">Score</th><th class="num">Correct</th><th class="num">Half</th><th class="num">Answered</th><th>Last scoring answer</th><th></th></tr></thead>
  <tbody>${r.ranked.map(p => html`<tr class="${p.prize ? 'prize' : ''}">
    <td><b>${p.rank}</b>${p.tied ? html` <span class="tag warn">tie</span>` : ''}</td>
    <td>${p.code}<br><span class="small muted">${p.name}</span></td>
    <td>${maskPhone(p.phone, isAdmin)}</td>
    <td class="num"><b>${p.score}</b></td><td class="num">${p.correct}</td><td class="num">${p.partial}</td><td class="num">${p.submitted}</td>
    <td class="small">${U.fmtTimeMs(p.last_correct)}</td>
    <td>${p.prize ? html`<span class="tag prize-tag p${p.rank}">🏆 Prize ${p.rank}</span>` : ''}${p.ungraded ? html` <span class="tag warn">${p.ungraded} ungraded</span>` : ''}</td>
  </tr>`)}</tbody>
</table>
${r.ranked.length === 0 ? html`<div class="card empty">No scoring answers graded yet.</div>` : ''}
<p class="small muted">${r.unranked} player(s) with answers but 0 points.</p>`;
  render(res, staff, 'results', 'Results', body, { ws, path: url.pathname, scripts: ['/static/admin.js?v=7'] });
}

function csv(rows) {
  const cell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}

// ============================================================ SETTINGS
function settingsPage(res, staff, url, ws) {
  const st = eventState(ws);
  const body = html`
${msgs(url)}
<div class="page-head"><h1>Settings · ${ws.name}</h1><p class="status ${st.open ? 'open' : 'closed'}"><span class="dot"></span>${st.label}</p></div>
<div class="split">
<section class="card">
  <h2>Timing for ${ws.name}</h2>
  <p class="small muted">All times are Bangkok time (UTC+7) and are checked against the server clock. Server time now: ${U.fmtTime(nowIso())}.</p>
  <form method="post" action="/admin/settings?set=${ws.id}" class="stack">
    <label>Opens at <span class="muted">(leave empty to open immediately)</span><input type="datetime-local" name="open_at" value="${U.isoToBangkokLocal(ws.open_at)}"></label>
    <label>Closes at<input type="datetime-local" name="close_at" value="${U.isoToBangkokLocal(ws.close_at)}" required></label>
    <label>Mode
      <select name="mode">
        ${[['auto', 'Automatic — follow the times above'], ['force_open', 'Force OPEN (ignore times)'], ['force_closed', 'Force CLOSED now']].map(([v, l]) => html`<option value="${v}" ${raw(ws.mode === v ? 'selected' : '')}>${l}</option>`)}
      </select>
    </label>
    <p class="small muted">Players only see the set that is live (choose it in <a href="/admin/sets">Sets</a>). The two options below apply to all sets.</p>
    <label>Public address for QR codes<input name="base_url" type="url" placeholder="e.g. https://sice-ecg.vercel.app" value="${getSetting('base_url')}"></label>
    <label class="check"><input type="checkbox" name="ecg_unlocked" value="1" ${raw(getSetting('ecg_unlocked') === '1' ? 'checked' : '')}> Allow replacing ECG images that players have already answered</label>
    <button class="btn primary">Save settings</button>
  </form>
</section>
<section class="card">
  <h2>Move questions &amp; ECGs</h2>
  <p class="small muted">Download or replace the ECGs of <strong>${ws.name}</strong> — images, question text, answer keys and the opening/closing times. Use it as a backup, or to copy a set to another set or another server. Participants, answers and staff are not included.</p>
  <p><a class="btn" href="/admin/export/questions.json?set=${ws.id}">Download ${ws.name}</a></p>
  <form class="stack" data-import-questions>
    <label>Import a question set file (.json) into ${ws.name}<input type="file" accept=".json,application/json" required></label>
    <button class="btn">Import and replace the ECGs of ${ws.name}</button>
    <p class="small muted">Only possible while ${ws.name} has no answers. The set takes the number of ECGs in the file; existing QR codes of this set are kept.</p>
  </form>
</section>
<section class="card danger">
  <h2>Reset ${ws.name}</h2>
  <p class="small muted">Only affects <strong>${ws.name}</strong> — other sets are not touched. Cannot be undone.</p>
  <form method="post" action="/admin/settings/clear?set=${ws.id}" class="stack" data-confirm="Delete ALL answers, grades and player sign-ins of ${ws.name}? Its questions, images and participant list are kept.">
    <input type="hidden" name="what" value="answers">
    <label>Type RESET to confirm<input name="confirm" autocomplete="off" required></label>
    <button class="btn danger">Delete answers &amp; sign-ins of ${ws.name}</button>
  </form>
  <form method="post" action="/admin/settings/clear?set=${ws.id}" class="stack" data-confirm="Delete the participant list of ${ws.name} (and their answers)?">
    <input type="hidden" name="what" value="participants">
    <label>Type RESET to confirm<input name="confirm" autocomplete="off" required></label>
    <button class="btn danger">Delete participants of ${ws.name}</button>
  </form>
</section>
</div>`;
  render(res, staff, 'settings', 'Settings', body, { ws, path: url.pathname, scripts: ['/static/admin.js?v=7'] });
}

// ============================================================ STAFF
function staffPage(res, staff, url) {
  const rows = all('SELECT * FROM staff ORDER BY role, email');
  const body = html`
${msgs(url)}
<div class="page-head"><h1>Staff</h1></div>
<table class="tbl">
  <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Status</th><th></th></tr></thead>
  <tbody>${rows.map(s => html`<tr>
    <td>${s.email}${s.id === staff.id ? html` <span class="tag">you</span>` : ''}
      <br><span class="small muted">(${s.last_seen_at ? `last seen ${U.fmtTime(s.last_seen_at, false)}` : 'never signed in'})</span></td><td>${s.name}</td>
    <td>${s.role === 'admin' ? 'Admin' : 'Judge'}</td>
    <td>${s.active ? html`<span class="tag ok">active</span>` : html`<span class="tag bad">disabled</span>`}</td>
    <td class="right">${s.id === staff.id ? '' : html`<form method="post" action="/admin/staff/${s.id}" class="row gap inline">
      <select name="role"><option value="grader" ${raw(s.role === 'grader' ? 'selected' : '')}>Judge</option><option value="admin" ${raw(s.role === 'admin' ? 'selected' : '')}>Admin</option></select>
      <select name="active"><option value="1" ${raw(s.active ? 'selected' : '')}>Active</option><option value="0" ${raw(s.active ? '' : 'selected')}>Disabled</option></select>
      <input name="password" type="text" placeholder="new password (optional)" minlength="8" autocomplete="off">
      <button class="btn small">Save</button></form>`}</td>
  </tr>`)}</tbody>
</table>
<div class="split">
<section class="card">
  <h2>Add a judge or admin</h2>
  <p class="small muted">Only emails listed here can sign in. Share the temporary password with them; they can change it under "My password".</p>
  <form method="post" action="/admin/staff/add" class="stack">
    <label>Email<input name="email" type="email" required></label>
    <label>Name<input name="name"></label>
    <label>Role<select name="role"><option value="grader">Judge — grade answers, reset player browsers</option><option value="admin">Admin — everything</option></select></label>
    <label>Temporary password<input name="password" type="text" minlength="8" required autocomplete="off" value="${tempPassword()}"></label>
    <button class="btn primary">Add</button>
  </form>
</section>
${myPasswordCard()}
</div>`;
  render(res, staff, 'staff', 'Staff', body);
}
function myPasswordCard() {
  return html`<section class="card">
  <h2>My password</h2>
  <form method="post" action="/admin/account" class="stack">
    <label>Current password<input name="current" type="password" required autocomplete="current-password"></label>
    <label>New password<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
    <button class="btn">Change password</button>
  </form>
</section>`;
}
function tempPassword() {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(require('node:crypto').randomBytes(10), b => a[b % a.length]).join('');
}

// ============================================================ QR
function qrPage(res, staff, req, url, ws) {
  const host = req.headers.host || 'localhost:3000';
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0] || 'http';
  const base = (getSetting('base_url') || `${proto}://${host}`).replace(/\/+$/, '');
  const isLocal = /^(https?:\/\/)?(localhost|127\.)/.test(base);
  const items = [{ path: '/', title: 'START', sub: 'ECG QR Hunt — sign in & progress' },
    ...all('SELECT num, slug FROM questions WHERE set_id = ? ORDER BY num', ws.id).map(q => ({ path: `/q/${q.slug}`, title: `ECG ${pad(q.num)}`, sub: 'Scan to open this ECG challenge' }))];
  const body = html`
${msgs(url)}
<div class="page-head noprint">
  <h1>QR codes · ${ws.name}</h1>
  <div class="row gap"><button class="btn primary" onclick="window.print()">Print ${ws.name}</button></div>
</div>
<div class="card noprint">
  <p>QR codes point to <strong>${base}</strong>. ${getSetting('base_url') ? '' : '(the address you are using right now)'}</p>
  ${isLocal ? html`<p class="flash warn">This address only works on this computer — a phone cannot open it. Open this page using the "Phones on the same Wi-Fi" address printed in the Terminal (e.g. http://192.168.x.x:3000/admin/qr), or set the public address in Settings.</p>` : ''}
  <p class="small muted">Each poster shows only the number — never the ECG. Each QR contains a secret code, so players cannot reach other ECGs by changing the address. Use "PNG" to download a single poster.</p>
  <p class="small">${ws.id === activeSetId() ? 'These QR codes work now.' : html`<strong>${ws.name} is not live</strong> — these QR codes show “not in use” until you make ${ws.name} live in Sets.`}</p>
  <form method="post" action="/admin/qr/regenerate?set=${ws.id}" data-confirm="Create NEW secret codes for all QR codes of ${ws.name}? Every QR of this set you have already printed or shared will STOP working and must be printed again.">
    <button class="btn small">Generate new secret codes</button>
    <span class="small muted">Only if a link has leaked before the event — all printed QR codes must then be reprinted.</span>
  </form>
</div>
<div class="qr-sheet" data-qr-base="${base}">
  ${items.map(it => html`<div class="qr-card" data-qr-path="${it.path}" data-qr-title="${it.title}" data-qr-set="${ws.name}">
    <p class="qr-event">Siriraj Cardiology Essentials 2026</p>
    <h2>${it.title}</h2>
    <div class="qr-box"></div>
    <p class="qr-sub">${it.sub}</p>
    <p class="qr-set">${ws.name}</p>
    <p class="qr-url">${base}${it.path}</p>
    <button class="btn small noprint" data-qr-png>PNG</button>
  </div>`)}
</div>`;
  render(res, staff, 'qr', 'QR codes', body, { ws, path: url.pathname, scripts: ['https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js', '/static/admin.js?v=7'] });
}

// ============================================================ SETS
function setsPage(res, staff, url) {
  const liveId = activeSetId();
  const rows = all(`SELECT st.*,
      (SELECT COUNT(*) FROM questions q WHERE q.set_id = st.id) AS nq,
      (SELECT COUNT(*) FROM questions q WHERE q.set_id = st.id AND q.image IS NOT NULL) AS nimg,
      (SELECT COUNT(*) FROM participants p WHERE p.set_id = st.id) AS np,
      (SELECT COUNT(*) FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = st.id) AS ns
      FROM sets st ORDER BY st.id`);
  const body = html`
${msgs(url)}
<div class="page-head"><h1>ECG sets</h1></div>
<p class="muted">Each set has its own ECGs, QR codes, participant list, timing, grading and results. Players only ever see the set that is <strong>live</strong>; QR codes of other sets show “not in use”.</p>
<div class="sets">
  ${rows.map(s => {
    const st = eventState(s);
    const live = s.id === liveId;
    return html`<article class="card set-card ${live ? 'live' : ''}">
    <div class="row between gap wrap-row">
      <div>
        <h2>${s.name} ${live ? html`<span class="tag ok">Live for players</span>` : ''}</h2>
        <p class="small muted">${s.nq} ECGs (${s.nimg} with image) · ${s.np} participants · ${s.ns} answers · ${st.label}${s.close_at ? ` · closes ${U.fmtTime(s.close_at, false)}` : ''}${s.finalized_at ? ' · results finalized' : ''}</p>
      </div>
      <div class="row gap wrap-row">
        <a class="btn small" href="/admin/questions?set=${s.id}">Work on this set</a>
        ${live ? '' : html`<form method="post" action="/admin/sets/${s.id}/activate" data-confirm="Make “${s.name}” live? Players will immediately see ${s.name} instead of “${getSet(liveId).name}”: its QR codes start working, the others show “not in use”, and players sign in with ${s.name}'s participant list.">
          <button class="btn small primary">Make live</button></form>`}
      </div>
    </div>
    <details>
      <summary>Rename / change number of ECGs${live || s.ns ? '' : ' / delete'}</summary>
      <form method="post" action="/admin/sets/${s.id}" class="row gap wrap-row set-edit">
        <label>Name<input name="name" value="${s.name}" required maxlength="60"></label>
        <label>Number of ECGs<input name="count" type="number" min="1" max="60" value="${s.nq}" required></label>
        <button class="btn small">Save</button>
      </form>
      <p class="small muted">Adding ECGs creates empty questions at the end. Removing only works for ECGs at the end that nobody has answered.</p>
      ${!live && !s.ns && rows.length > 1 ? html`<form method="post" action="/admin/sets/${s.id}/delete" data-confirm="Delete “${s.name}” with its ECGs and participant list? This cannot be undone.">
        <button class="btn small danger">Delete this set</button></form>` : ''}
    </details>
  </article>`;
  })}
</div>
<section class="card">
  <h2>Add a set</h2>
  <form method="post" action="/admin/sets/add" class="row gap wrap-row set-edit">
    <label>Name<input name="name" required maxlength="60" placeholder="e.g. Set ${rows.length + 1} – Rehearsal"></label>
    <label>Number of ECGs<input name="count" type="number" min="1" max="60" value="15" required></label>
    <button class="btn primary">Add set</button>
  </form>
  <p class="small muted">The new set starts empty and not live: add its ECGs, participants and timing, print its QR codes, then press “Make live”.</p>
</section>`;
  render(res, staff, 'sets', 'Sets', body, { scripts: ['/static/admin.js?v=7'] });
}

// ============================================================ ROUTER
async function handle(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/admin')) return false;
  const staff = currentStaff(req);
  if (!staff) {
    if (req.method === 'GET') return U.redirect(res, '/admin/login');
    return U.send(res, 401, 'Please sign in again', 'text/plain');
  }
  const isAdmin = staff.role === 'admin';
  if (req.method === 'POST' && !U.sameOrigin(req)) return U.send(res, 403, 'Forbidden', 'text/plain');
  let m;

  // Working set: ?set=ID (remembered in a cookie), otherwise the live set.
  // Pages about one question always use that question's own set.
  let ws = null;
  const qMatch = /^\/admin\/(?:questions|grading)\/(\d+)/.exec(p);
  if (qMatch) { const q = one('SELECT set_id FROM questions WHERE id = ?', +qMatch[1]); if (q) ws = getSet(q.set_id); }
  if (!ws) ws = getSet(parseInt(url.searchParams.get('set'), 10));
  if (ws) U.setCookie(res, req, 'ecg_ws', String(ws.id), 60 * 60 * 24 * 30);
  else ws = getSet(parseInt(U.parseCookies(req).ecg_ws, 10)) || getSet(activeSetId());

  if (req.method === 'GET') {
    if (p === '/admin' || p === '/admin/') return overview(res, staff, url, ws);
    if (p === '/admin/grading') return gradingList(res, staff, url, ws);
    if ((m = /^\/admin\/grading\/(\d+)$/.exec(p))) return gradingQuestion(res, staff, url, +m[1], ws);
    if (p === '/admin/participants') return participantsPage(res, staff, url, ws);
    if (p === '/admin/results') return resultsPage(res, staff, url, ws);
    if (p === '/admin/account') { render(res, staff, '', 'My password', html`${msgs(url)}${myPasswordCard()}`); return; }
    if (p === '/admin/export/results.csv' || p === '/admin/export/answers.csv') {
      let body;
      if (p.endsWith('results.csv')) {
        const r = computeRanking(ws.id);
        body = csv([['rank', 'participant_id', 'name', 'phone', 'score', 'correct', 'half', 'answered', 'ungraded', 'last_scoring_submitted_at_bangkok', 'last_scoring_iso_utc', 'prize'],
          ...r.ranked.map(x => [x.rank, x.code, x.name, isAdmin ? x.phone : maskPhone(x.phone), x.score, x.correct, x.partial, x.submitted, x.ungraded, U.fmtTimeMs(x.last_correct), x.last_correct, x.prize ? `Prize ${x.rank}` : ''])]);
      } else {
        const rows = all(`SELECT s.*, q.num, p.code, p.name, st.email AS grader FROM submissions s JOIN participants p ON p.id = s.participant_id
                          JOIN questions q ON q.id = s.question_id LEFT JOIN staff st ON st.id = s.graded_by
                          WHERE q.set_id = ? ORDER BY q.num, s.submitted_at`, ws.id);
        body = csv([['set', 'question', 'participant_id', 'name', 'answer', 'image_version', 'submitted_at_bangkok', 'submitted_iso_utc', 'grade', 'points', 'graded_by', 'graded_at_bangkok', 'graded_via', 'auto_note'],
          ...rows.map(s => [ws.name, pad(s.num), s.code, s.name, s.answer, s.image_version, U.fmtTimeMs(s.submitted_at), s.submitted_at, s.grade || '', s.grade ? { correct: 1, partial: 0.5, incorrect: 0 }[s.grade] : '', s.graded_via === 'auto' ? 'auto' : (s.grader || ''), U.fmtTime(s.graded_at), s.grade ? (s.graded_via || 'manual') : '', s.auto_note || ''])]);
      }
      return U.send(res, 200, body, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="ecg-hunt-set${ws.id}-${p.split('/').pop()}"` });
    }
    if (!isAdmin) return forbidden(res);
    if (p === '/admin/questions') return questionsList(res, staff, url, ws);
    if ((m = /^\/admin\/questions\/(\d+)$/.exec(p))) return questionEdit(res, staff, url, +m[1], ws);
    if (p === '/admin/settings') return settingsPage(res, staff, url, ws);
    if (p === '/admin/sets') return setsPage(res, staff, url);
    if (p === '/admin/export/questions.json') {
      const qs = all('SELECT * FROM questions WHERE set_id = ? ORDER BY num', ws.id).map(q => ({
        num: q.num, topic: q.topic, question_text: q.question_text, answer_key: q.answer_key, source_url: q.source_url, credit: q.credit,
        auto_rules: q.auto_rules, image_mime: q.image_mime, image_base64: q.image ? Buffer.from(q.image).toString('base64') : null
      }));
      const body = JSON.stringify({ app: 'ecg-qr-hunt', version: 2, exported_at: nowIso(), set_name: ws.name, settings: { open_at: ws.open_at, close_at: ws.close_at }, questions: qs });
      audit(staff.id, 'export_questions', `set ${ws.id}`);
      const stamp = U.isoToBangkokLocal(nowIso()).replace(/[-:T]/g, '').slice(0, 12);
      return U.send(res, 200, body, 'application/json; charset=utf-8', { 'Content-Disposition': `attachment; filename="ecg-hunt-set${ws.id}-questions-${stamp}.json"` });
    }
    if (p === '/admin/staff') return staffPage(res, staff, url);
    if (p === '/admin/qr') return qrPage(res, staff, req, url, ws);
    return false;
  }

  if (req.method !== 'POST') return false;

  // ---- auto-grading (judges + admins)
  if ((m = /^\/admin\/grading\/(\d+)\/autograde$/.exec(p)) || p === '/admin/grading/autograde-all') {
    const ids = m ? [+m[1]] : all("SELECT id FROM questions WHERE set_id = ? AND auto_rules <> '' ORDER BY num", ws.id).map(r => r.id);
    const tot = { correct: 0, incorrect: 0, review: 0, skipped: 0 };
    for (const id of ids) { const c = autoGradeQuestion(id, { staffId: staff.id }); for (const k in tot) tot[k] += c[k]; }
    if (tot.correct + tot.incorrect) run("UPDATE sets SET finalized_at = '', finalized_by = '' WHERE id = ?", ws.id);
    audit(staff.id, 'autograde', `${m ? 'q' + m[1] : 'set ' + ws.id}: ${JSON.stringify(tot)}`);
    const dest = m ? `/admin/grading/${m[1]}?show=all` : '/admin/grading';
    return back(res, dest, `Auto-grading done${m ? '' : ` for ${ids.length} ECG(s)`}: ${tot.correct} correct (1), ${tot.incorrect} incorrect (0), ${tot.review} left for a judge, ${tot.skipped} graded by hand (unchanged).`);
  }
  if ((m = /^\/admin\/questions\/(\d+)\/test-rules$/.exec(p))) {
    const f = await U.readForm(req);
    const r = parseRules(String(f.rules || ''));
    if (r.errors.length) return U.sendJson(res, { ok: true, result: 'error', note: r.errors.join(' · ') });
    if (!r.active) return U.sendJson(res, { ok: true, result: 'none', note: 'No rules — graded by hand.' });
    const g = require('./autograde').grade(r, String(f.answer || ''));
    return U.sendJson(res, { ok: true, result: g.grade || 'review', note: g.note });
  }

  // ---- grading (judges + admins)
  if ((m = /^\/admin\/grading\/(\d+)\/(group|one)$/.exec(p))) {
    const qid = +m[1];
    const f = await U.readForm(req);
    const grade = ['correct', 'partial', 'incorrect'].includes(f.grade) ? f.grade : null;
    const dest = typeof f.back === 'string' && f.back.startsWith('/admin/grading/') ? f.back : `/admin/grading/${qid}`;
    if (!grade) return back(res, dest, 'Choose correct, half or incorrect.', true);
    const subs = m[2] === 'group'
      ? all('SELECT id, grade, graded_via FROM submissions WHERE question_id = ? AND norm = ?', qid, String(f.norm ?? ''))
      : all('SELECT id, grade, graded_via FROM submissions WHERE question_id = ? AND id = ?', qid, parseInt(f.sid, 10));
    const n = applyGrade(staff, subs, grade, m[2] === 'group' ? 'group' : 'single');
    if (n) run(`UPDATE sets SET finalized_at = '', finalized_by = '' WHERE id = (SELECT set_id FROM questions WHERE id = ?)`, qid);
    return back(res, dest, `${n} answer(s) marked ${GRADE_LABEL[grade]}.`);
  }

  if ((m = /^\/admin\/participants\/(\d+)\/reset$/.exec(p))) {
    const pid = +m[1];
    const r = run(`UPDATE participant_sessions SET revoked_at = ?, revoked_reason = ? WHERE participant_id = ? AND revoked_at IS NULL`, nowIso(), `reset by ${staff.email}`, pid);
    const who = one('SELECT code FROM participants WHERE id = ?', pid);
    audit(staff.id, 'reset_session', who && who.code);
    return back(res, '/admin/participants', r.changes ? `${who.code} was signed out. They can sign in again on any browser.` : 'No active browser.');
  }

  if (p === '/admin/account') {
    const f = await U.readForm(req);
    const me = one('SELECT * FROM staff WHERE id = ?', staff.id);
    if (!U.verifyPassword(String(f.current || ''), me.password_hash)) return back(res, '/admin/account', 'Current password is wrong.', true);
    if (String(f.password || '').length < 8) return back(res, '/admin/account', 'New password must be at least 8 characters.', true);
    run('UPDATE staff SET password_hash = ? WHERE id = ?', U.hashPassword(f.password), staff.id);
    return back(res, '/admin/account', 'Password changed.');
  }

  if (!isAdmin) return forbidden(res);

  // ---- questions
  if ((m = /^\/admin\/questions\/(\d+)$/.exec(p))) {
    const id = +m[1];
    const f = await U.readForm(req);
    const before = one('SELECT auto_rules FROM questions WHERE id = ?', id);
    const rulesText = String(f.auto_rules ?? before.auto_rules).replace(/\r\n/g, '\n').trim();
    run('UPDATE questions SET auto_rules = ? WHERE id = ?', rulesText, id);
    run(`UPDATE questions SET topic = ?, question_text = ?, answer_key = ?, source_url = ?, credit = ?, updated_at = ? WHERE id = ?`,
      String(f.topic || '').trim(), String(f.question_text || '').trim() || 'What is your ECG diagnosis?', String(f.answer_key || '').trim(),
      String(f.source_url || '').trim(), String(f.credit || '').trim(), nowIso(), id);
    audit(staff.id, 'question_text', `q${id}`);
    const nAns = one('SELECT COUNT(*) AS n FROM submissions WHERE question_id = ?', id).n;
    const rulesChanged = rulesText !== before.auto_rules;
    const pr = parseRules(rulesText);
    let msg = 'Saved.';
    if (pr.errors.length) msg += ' The auto-grading rules have a problem, so this ECG is graded by hand until it is fixed.';
    else if (rulesChanged && nAns) msg += ` Rules changed — ${nAns} existing answer(s) keep their old grades until you press “Re-run auto-grading”.`;
    return back(res, `/admin/questions/${id}`, msg, pr.errors.length > 0);
  }
  if ((m = /^\/admin\/questions\/(\d+)\/remove-image$/.exec(p))) {
    const id = +m[1];
    if (ecgLocked(id)) return back(res, `/admin/questions/${id}`, 'Locked — players have already answered this ECG. Unlock in Settings first.', true);
    run(`UPDATE questions SET image = NULL, image_mime = NULL, image_origin = '', image_needs_review = 0, updated_at = ? WHERE id = ?`, nowIso(), id);
    audit(staff.id, 'image_remove', `q${id}`);
    return back(res, `/admin/questions/${id}`, 'Image removed. Players see “Not ready yet” for this ECG until a new image is added.');
  }
  if ((m = /^\/admin\/questions\/(\d+)\/confirm$/.exec(p))) {
    run('UPDATE questions SET image_needs_review = 0 WHERE id = ?', +m[1]);
    return back(res, `/admin/questions/${m[1]}`, 'Image confirmed.');
  }
  if ((m = /^\/admin\/questions\/(\d+)\/(upload|find|pick)$/.exec(p))) {
    const id = +m[1];
    if (!one('SELECT id FROM questions WHERE id = ?', id)) return U.sendJson(res, { ok: false, error: 'Unknown question' }, 404);
    if (m[2] !== 'find' && ecgLocked(id)) return U.sendJson(res, { ok: false, error: 'ECG images are locked while the activity is running. Unlock in Settings.' }, 409);
    const f = await U.readForm(req, 16 * 1024 * 1024); // 10 MB image ≈ 13.4 MB as base64
    try {
      if (m[2] === 'upload') {
        const buf = Buffer.from(String(f.data || ''), 'base64');
        const mime = sniffMime(buf);
        if (!mime || mime === 'image/gif') return U.sendJson(res, { ok: false, error: 'Please choose a PNG, JPG or WebP image.' }, 400);
        if (buf.length > MAX_BYTES) return U.sendJson(res, { ok: false, error: 'Image is larger than 10 MB.' }, 400);
        storeImage(staff, id, buf, mime, String(f.name || 'upload'), false);
        return U.sendJson(res, { ok: true });
      }
      if (m[2] === 'find') {
        const list = await findImages(String(f.url || ''));
        if (String(f.url || '') && !/^https?:\/\/[^/]+\/.+\.(jpe?g|png|webp|gif)/i.test(f.url)) {
          run('UPDATE questions SET source_url = ? WHERE id = ?', String(f.url), id);
        }
        return U.sendJson(res, { ok: true, images: list });
      }
      const { buf, mime } = await downloadImage(String(f.url || ''), String(f.referer || ''));
      storeImage(staff, id, buf, mime, String(f.url), false);
      return U.sendJson(res, { ok: true });
    } catch (e) {
      return U.sendJson(res, { ok: false, error: e.name === 'AbortError' ? 'The site took too long to answer.' : e.message }, 502);
    }
  }
  if (p === '/admin/questions/autofetch') {
    const qs = all('SELECT id, num, source_url FROM questions WHERE image IS NULL AND set_id = ? ORDER BY num', ws.id);
    const done = [], failed = [];
    for (const q of qs) {
      try {
        if (!q.source_url) throw new Error('no source page');
        const list = await findImages(q.source_url);
        const pickOne = list.find(x => /ecg|ekg/i.test(x.url + x.label)) || list[0];
        if (!pickOne) throw new Error('no images found');
        const { buf, mime } = await downloadImage(pickOne.url, q.source_url);
        storeImage(staff, q.id, buf, mime, pickOne.url, true);
        done.push(pad(q.num));
      } catch (e) { failed.push(`${pad(q.num)} (${e.name === 'AbortError' ? 'timeout' : e.message})`); }
    }
    const blocked = failed.filter(f => /blocks automatic/.test(f)).length;
    const msg = blocked === failed.length && failed.length && !done.length
      ? `The source site blocks automatic downloads, so nothing was fetched. Open each question → "Open source page", right-click the ECG → Copy Image, then press ⌘ V on the question page.`
      : `Fetched: ${done.join(', ') || 'none'}.` + (failed.length ? ` Not fetched: ${failed.map(f => f.split(' (')[0]).join(', ')} — use copy & paste for these.` : '') + (done.length ? ' Check each auto-picked image.' : '');
    return back(res, '/admin/questions', msg, done.length === 0 && failed.length > 0);
  }

  if (p === '/admin/qr/regenerate') {
    regenerateSlugs(ws.id);
    audit(staff.id, 'regenerate_qr', `set ${ws.id}`);
    return back(res, '/admin/qr', 'New secret codes created. Print the new QR codes — the old ones no longer work.');
  }
  if (p === '/admin/questions/import') {
    const f = await U.readForm(req, 80 * 1024 * 1024);
    const set = f && f.data;
    if (!set || set.app !== 'ecg-qr-hunt' || !Array.isArray(set.questions)) return U.sendJson(res, { ok: false, error: 'This is not an ECG QR Hunt question set file.' }, 400);
    if (one('SELECT 1 FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ? LIMIT 1', ws.id)) {
      return U.sendJson(res, { ok: false, error: `${ws.name} already has answers. Delete its answers in Settings first, or import into another set.` }, 409);
    }
    // Version 1 files (before sets) number questions by "id", version 2 by "num".
    const incoming = set.questions.map((q, i) => ({ ...q, num: parseInt(q.num ?? q.id, 10) || i + 1 }))
      .filter(q => q.num >= 1 && q.num <= 60).sort((a, b) => a.num - b.num);
    if (!incoming.length) return U.sendJson(res, { ok: false, error: 'The file contains no questions.' }, 400);
    let n = 0, imgs = 0;
    try {
      tx(() => {
        for (const q of incoming) {
          let buf = null, mime = null;
          if (q.image_base64) {
            buf = Buffer.from(String(q.image_base64), 'base64');
            mime = sniffMime(buf);
            if (!mime || buf.length > MAX_BYTES) throw new Error(`ECG ${pad(q.num)}: image is not a valid PNG/JPG under 10 MB.`);
            imgs++;
          }
          // keep the existing question (and its QR code) at this number, or create one
          let row = one('SELECT id FROM questions WHERE set_id = ? AND num = ?', ws.id, q.num);
          if (!row) { run('INSERT INTO questions(set_id, num, slug) VALUES (?,?,?)', ws.id, q.num, newSlug()); row = one('SELECT id FROM questions WHERE set_id = ? AND num = ?', ws.id, q.num); }
          run('UPDATE questions SET auto_rules = ? WHERE id = ?', String(q.auto_rules || ''), row.id);
          run(`UPDATE questions SET topic = ?, question_text = ?, answer_key = ?, source_url = ?, credit = ?, image = ?, image_mime = ?,
               image_version = CASE WHEN ? IS NULL THEN image_version ELSE image_version + 1 END, image_origin = 'imported', image_needs_review = 0, updated_at = ? WHERE id = ?`,
            String(q.topic || ''), String(q.question_text || 'What is your ECG diagnosis?'), String(q.answer_key || ''), String(q.source_url || ''), String(q.credit || ''),
            buf, mime, buf ? 1 : null, nowIso(), row.id);
          n++;
        }
        // the set takes the size of the file
        run('DELETE FROM questions WHERE set_id = ? AND num NOT IN (' + incoming.map(() => '?').join(',') + ')', ws.id, ...incoming.map(q => q.num));
        if (set.settings && set.settings.close_at) run('UPDATE sets SET close_at = ? WHERE id = ?', set.settings.close_at, ws.id);
        if (set.settings) run('UPDATE sets SET open_at = ? WHERE id = ?', set.settings.open_at || '', ws.id);
      });
    } catch (e) { return U.sendJson(res, { ok: false, error: e.message }, 400); }
    audit(staff.id, 'import_questions', `set ${ws.id}: ${n} questions, ${imgs} images`);
    return U.sendJson(res, { ok: true, questions: n, images: imgs });
  }

  // ---- participants
  if (p === '/admin/participants/import') {
    const f = await U.readForm(req);
    const rows = Array.isArray(f.rows) ? f.rows.slice(0, 5000) : [];
    if (!rows.length) return U.sendJson(res, { ok: false, error: 'No rows received.' }, 400);
    return U.sendJson(res, { ok: true, report: importParticipants(staff, rows, ws.id) });
  }
  if (p === '/admin/participants/add') {
    const f = await U.readForm(req);
    const rep = importParticipants(staff, [{ code: f.code, name: f.name, phone: f.phone }], ws.id);
    return back(res, '/admin/participants', rep.skipped.length ? rep.skipped[0].replace('Row 2: ', '') : `Saved ${String(f.code).trim()}.`, rep.skipped.length > 0);
  }
  if (p === '/admin/participants/demo') {
    const f = await U.readForm(req);
    const count = parseInt(f.count ?? '10', 10);
    if (!(count >= 1 && count <= 500)) return back(res, '/admin/participants', 'Number of demo players must be between 1 and 500.', true);
    // continue after the highest demo number already in this set
    const last = all("SELECT code FROM participants WHERE set_id = ? AND code LIKE 'DEMO%'", ws.id)
      .map(r => parseInt(r.code.slice(4), 10)).filter(n => n > 0).reduce((a, b) => Math.max(a, b), 0);
    if (last + count > 9999) return back(res, '/admin/participants', 'Too many demo players in this set (maximum DEMO9999).', true);
    const nums = Array.from({ length: count }, (_, i) => last + i + 1);
    const phone = n => '099' + String(n).padStart(7, '0');
    const rows = nums.map(n => ({ code: `DEMO${String(n).padStart(2, '0')}`, name: `Demo player ${n}`, phone: phone(n) }));
    const rep = importParticipants(staff, rows, ws.id);
    const fmt = n => phone(n).replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
    return back(res, '/admin/participants', `${ws.name}: ${rep.added} demo player(s) added (DEMO${String(nums[0]).padStart(2, '0')}–DEMO${String(nums[nums.length - 1]).padStart(2, '0')}). Sign in with ${fmt(nums[0])} … ${fmt(nums[nums.length - 1])}.${rep.skipped.length ? ' Skipped: ' + rep.skipped.slice(0, 3).join('; ') : ''}`);
  }

  // ---- results
  if (p === '/admin/results/finalize') {
    const st = eventState(ws);
    const r = computeRanking(ws.id);
    if (st.open) return back(res, '/admin/results', `Close ${ws.name} first (Settings → Mode).`, true);
    if (r.ungraded) return back(res, '/admin/results', `${r.ungraded} answer(s) are still ungraded.`, true);
    run('UPDATE sets SET finalized_at = ?, finalized_by = ?, final_results = ? WHERE id = ?', nowIso(), staff.email, JSON.stringify(r.ranked), ws.id);
    audit(staff.id, 'finalize', `set ${ws.id}: ${r.ranked.filter(x => x.prize).length} prize winners`);
    return back(res, '/admin/results', 'Results finalized.');
  }
  if (p === '/admin/results/unfinalize') {
    run("UPDATE sets SET finalized_at = '', finalized_by = '' WHERE id = ?", ws.id);
    audit(staff.id, 'unfinalize', `set ${ws.id}`);
    return back(res, '/admin/results', 'Results re-opened.');
  }

  // ---- settings
  if (p === '/admin/settings') {
    const f = await U.readForm(req);
    const close = U.bangkokLocalToIso(f.close_at);
    if (!close) return back(res, '/admin/settings', 'Closing time is required.', true);
    const open = U.bangkokLocalToIso(f.open_at);
    if (open && Date.parse(open) >= Date.parse(close)) return back(res, '/admin/settings', 'Opening time must be before closing time.', true);
    run('UPDATE sets SET open_at = ?, close_at = ?, mode = ? WHERE id = ?', open, close, ['auto', 'force_open', 'force_closed'].includes(f.mode) ? f.mode : 'auto', ws.id);
    let base = String(f.base_url || '').trim().replace(/\/+$/, '');
    if (base && !/^https?:\/\/[^\s/]+/.test(base)) return back(res, '/admin/settings', 'Public address must start with http:// or https://', true);
    setSetting('base_url', base);
    setSetting('ecg_unlocked', f.ecg_unlocked === '1' ? '1' : '0');
    audit(staff.id, 'settings', JSON.stringify({ set: ws.id, open, close, mode: f.mode, base, unlocked: f.ecg_unlocked === '1' }));
    return back(res, '/admin/settings', `Settings saved for ${ws.name}.`);
  }
  if (p === '/admin/settings/clear') {
    const f = await U.readForm(req);
    if (f.confirm !== 'RESET') return back(res, '/admin/settings', 'Type RESET (capital letters) to confirm.', true);
    tx(() => {
      run('DELETE FROM grade_history WHERE submission_id IN (SELECT s.id FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ?)', ws.id);
      run('DELETE FROM submissions WHERE question_id IN (SELECT id FROM questions WHERE set_id = ?)', ws.id);
      run('DELETE FROM participant_sessions WHERE participant_id IN (SELECT id FROM participants WHERE set_id = ?)', ws.id);
      if (f.what === 'participants') run('DELETE FROM participants WHERE set_id = ?', ws.id);
      run("UPDATE sets SET finalized_at = '', finalized_by = '', final_results = '' WHERE id = ?", ws.id);
    });
    audit(staff.id, 'clear', `set ${ws.id}: ${f.what}`);
    return back(res, '/admin/settings', f.what === 'participants' ? `${ws.name}: participants, answers and sign-ins deleted.` : `${ws.name}: answers, grades and sign-ins deleted.`);
  }

  // ---- sets
  if (p === '/admin/sets/add') {
    const f = await U.readForm(req);
    const name = String(f.name || '').trim().slice(0, 60);
    const count = parseInt(f.count, 10);
    if (!name) return back(res, '/admin/sets', 'Give the set a name.', true);
    if (!(count >= 1 && count <= 60)) return back(res, '/admin/sets', 'Number of ECGs must be between 1 and 60.', true);
    const id = tx(() => createSet(name, count));
    audit(staff.id, 'set_add', `${id} ${name} (${count})`);
    return back(res, `/admin/questions?set=${id}`, `${name} created with ${count} empty ECGs. Add the ECG images here, then participants, timing and QR codes.`);
  }
  if ((m = /^\/admin\/sets\/(\d+)(?:\/(activate|delete))?$/.exec(p))) {
    const s = getSet(+m[1]);
    if (!s) return back(res, '/admin/sets', 'Unknown set.', true);
    if (m[2] === 'activate') {
      setSetting('active_set', String(s.id));
      audit(staff.id, 'set_activate', `${s.id} ${s.name}`);
      return back(res, '/admin/sets', `${s.name} is now live for players.`);
    }
    if (m[2] === 'delete') {
      if (s.id === activeSetId()) return back(res, '/admin/sets', 'The live set cannot be deleted. Make another set live first.', true);
      if (one('SELECT 1 FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ? LIMIT 1', s.id)) return back(res, '/admin/sets', `${s.name} has answers. Delete its answers in Settings first.`, true);
      tx(() => {
        run('DELETE FROM participants WHERE set_id = ?', s.id); // sessions go with them
        run('DELETE FROM questions WHERE set_id = ?', s.id);
        run('DELETE FROM sets WHERE id = ?', s.id);
      });
      audit(staff.id, 'set_delete', `${s.id} ${s.name}`);
      return back(res, '/admin/sets', `${s.name} deleted.`);
    }
    const f = await U.readForm(req);
    const name = String(f.name || '').trim().slice(0, 60) || s.name;
    const count = parseInt(f.count, 10);
    if (!(count >= 1 && count <= 60)) return back(res, '/admin/sets', 'Number of ECGs must be between 1 and 60.', true);
    run('UPDATE sets SET name = ? WHERE id = ?', name, s.id);
    const r = tx(() => resizeSet(s.id, count));
    audit(staff.id, 'set_update', `${s.id} ${name} (${count})`);
    return back(res, '/admin/sets', r.ok ? `${name} saved (${count} ECGs).` : r.error, !r.ok);
  }

  // ---- staff
  if (p === '/admin/staff/add') {
    const f = await U.readForm(req);
    const email = String(f.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return back(res, '/admin/staff', 'Enter a valid email.', true);
    if (String(f.password || '').length < 8) return back(res, '/admin/staff', 'Password must be at least 8 characters.', true);
    if (one('SELECT id FROM staff WHERE email = ?', email)) return back(res, '/admin/staff', 'That email is already listed.', true);
    run('INSERT INTO staff(email, name, role, password_hash, created_at) VALUES (?,?,?,?,?)',
      email, String(f.name || '').trim(), f.role === 'admin' ? 'admin' : 'grader', U.hashPassword(f.password), nowIso());
    audit(staff.id, 'staff_add', email);
    return back(res, '/admin/staff', `${email} added. Temporary password: ${f.password}`);
  }
  if ((m = /^\/admin\/staff\/(\d+)$/.exec(p))) {
    const sid = +m[1];
    if (sid === staff.id) return back(res, '/admin/staff', 'You cannot change your own role here.', true);
    const f = await U.readForm(req);
    run('UPDATE staff SET role = ?, active = ? WHERE id = ?', f.role === 'admin' ? 'admin' : 'grader', f.active === '0' ? 0 : 1, sid);
    if (f.active === '0') run('DELETE FROM staff_sessions WHERE staff_id = ?', sid);
    if (f.password) {
      if (String(f.password).length < 8) return back(res, '/admin/staff', 'Password must be at least 8 characters.', true);
      run('UPDATE staff SET password_hash = ? WHERE id = ?', U.hashPassword(f.password), sid);
    }
    audit(staff.id, 'staff_update', String(sid));
    return back(res, '/admin/staff', 'Saved.');
  }
  return false;
}

module.exports = { handle };
