'use strict';
// End-to-end smoke test. Starts its own server on a temporary database.
//   npm test
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coh-test-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

class Browser {
  constructor() { this.jar = {}; }
  async req(method, p, body, type) {
    const headers = { Origin: BASE };
    const c = Object.entries(this.jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
    if (c) headers.Cookie = c;
    let payload;
    if (body !== undefined) {
      if (type === 'json') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
    }
    const r = await fetch(BASE + p, { method, headers, body: payload, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) {
      const [kv] = sc.split(';'); const i = kv.indexOf('=');
      this.jar[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
    }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch {}
    return { status: r.status, location: r.headers.get('location'), text, json };
  }
  get(p) { return this.req('GET', p); }
  form(p, b) { return this.req('POST', p, b); }
  json(p, b) { return this.req('POST', p, b, 'json'); }
}

async function main() {
  const srv = spawn(process.execPath, ['--no-warnings', '--experimental-sqlite', path.join(__dirname, '..', 'server.js')],
    { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => { srv.stdout.on('data', d => { if (String(d).includes('running')) res(); }); srv.on('exit', rej); });
  let step = '';
  const t = name => { step = name; process.stdout.write(`  · ${name}\n`); };
  try {
    const admin = new Browser();
    t('first admin setup');
    let r = await admin.form('/admin/setup', { name: 'Admin', email: 'Admin@Test.org', password: 'secret123' });
    assert.equal(r.location, '/admin');
    r = await admin.get('/admin'); assert.equal(r.status, 200); assert.match(r.text, /Overview/);
    // tests must not depend on today's date: keep Set 1 open far into the future
    r = await admin.form('/admin/settings?set=1', { open_at: '', close_at: '2099-01-01T12:00', mode: 'auto', base_url: '' });
    r = await new Browser().form('/admin/setup', { email: 'x@y.z', password: '12345678' });
    assert.equal(r.location, '/admin/login', 'setup must be closed once an admin exists');

    t('cross-site POST is rejected');
    r = await admin.req('POST', '/admin/participants/demo', {}, undefined);
    const evil = new Browser(); evil.jar = { ...admin.jar };
    const er = await fetch(BASE + '/admin/participants/demo', { method: 'POST', headers: { Origin: 'http://evil.example', Cookie: Object.entries(evil.jar).map(([k, v]) => `${k}=${v}`).join('; ') }, redirect: 'manual' });
    assert.equal(er.status, 403);

    t('demo participants + import with duplicates');
    r = await admin.json('/admin/participants/import', { rows: [
      { code: 'A001', name: 'Alice', phone: '081-234-5678' },
      { code: 'A002', name: 'Bob', phone: '+66 81 234 5679' },
      { code: 'A003', name: 'Dup', phone: '0812345678' },
      { code: 'A004', name: 'Bad', phone: '12' },
      { code: 'A005', name: 'Cancelled', phone: '0899999999', status: 'ยกเลิก' }
    ] });
    assert.equal(r.json.report.added, 3); assert.equal(r.json.report.skipped.length, 2);

    t('demo set seeded: 12 questions with images and correct answers');
    r = await admin.get('/admin/questions?set=1'); assert.match(r.text, /Questions · Set 1 – Rehearsal \(demo\) <span class="muted">\(12\)/);
    assert.equal((r.text.match(/Correct: <b>/g) || []).length, 12);

    t('question image upload');
    r = await admin.json('/admin/questions/1/upload', { data: PNG.toString('base64'), name: 'q.png' });
    assert.ok(r.json.ok, r.text);
    r = await admin.json('/admin/questions/2/upload', { data: Buffer.from('not an image').toString('base64') });
    assert.equal(r.json.ok, false);
    r = await admin.get('/admin/questions/1'); assert.match(r.text, /Version 2/);
    t('remove an image');
    assert.ok((await admin.json('/admin/questions/2/upload', { data: PNG.toString('base64') })).json.ok);
    r = await admin.get('/admin/questions/2'); assert.match(r.text, /Remove image/);
    r = await admin.form('/admin/questions/2/remove-image', {}); assert.match(decodeURIComponent(r.location), /Image removed/);
    r = await admin.get('/admin/questions/2'); assert.match(r.text, /No image yet/);

    t('QR links use secret codes; numbers are not guessable');
    r = await admin.get('/admin/qr');
    const Q = [null, ...[...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].map(x => x[1])];
    assert.equal(Q.length, 13, 'one secret code per question');
    assert.equal((await new Browser().get('/q/01')).status, 404, 'number links must not work for players');
    assert.equal((await new Browser().get('/q/2')).status, 404);
    assert.equal((await admin.get('/q/01')).location, `/q/${Q[1]}`, 'staff preview by number still works');
    assert.equal((await new Browser().get('/q/zzzzzzzzzz')).status, 404);

    t('unknown phone is refused; registration works and returns to the scanned question');
    const alice = new Browser();
    r = await alice.get(`/q/${Q[1]}`); assert.equal(r.location, `/register?next=/q/${Q[1]}`);
    r = await alice.form('/register', { phone: '0800000000', next: `/q/${Q[1]}` }); assert.equal(r.status, 400);
    r = await alice.form('/register', { phone: '0812345678', next: `/q/${Q[1]}` }); assert.equal(r.status, 200);
    assert.match(r.text, /recovery code/i); assert.ok(r.text.includes(`href="/q/${Q[1]}"`));
    const code = /class="big-code"[^>]*>(\d{3}) (\d{3})</.exec(r.text).slice(1).join('');
    r = await alice.get(`/q/${Q[1]}`); assert.match(r.text, /Tap your answer/);
    assert.equal((r.text.match(/data-choice="[1-4]"/g) || []).length, 4, 'four answer buttons');
    r = await alice.get(`/img/${Q[1]}`); assert.equal(r.status, 200);
    assert.equal((await alice.get('/img/1')).status, 404, 'players cannot fetch images by number');
    assert.equal((await new Browser().get(`/img/${Q[1]}`)).status, 401, 'images need a session');
    r = await alice.get(`/q/${Q[2]}`); assert.match(r.text, /Not ready yet/);
    r = await alice.get('/q/13'); assert.equal(r.status, 404);
    r = await alice.get('/q/1'); assert.equal(r.status, 404, 'signed-in players still cannot use number links');

    t('cancelled registration cannot sign in');
    r = await new Browser().form('/register', { phone: '0899999999', next: '/' }); assert.match(r.text, /not active/);

    t('answer validation, submit once, duplicate blocked');
    r = await alice.json('/api/answer', { code: Q[1], answer: '   ' }); assert.equal(r.status, 400);
    for (const bad of ['0', '5', '12', 'a', '2.', '1,2', ' ']) {
      r = await alice.json('/api/answer', { code: Q[1], answer: bad }); assert.equal(r.status, 400, `answer "${bad}" must be rejected`);
    }
    r = await alice.json('/api/answer', { code: Q[2], answer: '1' }); assert.equal(r.status, 400, 'no image => not answerable');
    r = await alice.json('/api/answer', { qid: 1, answer: '1' }); assert.equal(r.status, 400, 'number-based answers are rejected');
    r = await alice.json('/api/answer', { code: Q[1], answer: ' 2 ' }); assert.equal(r.json.ok, true); assert.ok(!r.json.already);
    r = await alice.json('/api/answer', { code: Q[1], answer: '3' }); assert.equal(r.json.already, true);
    r = await alice.get(`/api/status/${Q[1]}`); assert.equal(r.json.submitted, true);
    r = await alice.get(`/q/${Q[1]}`); assert.match(r.text, /Already submitted/);
    r = await alice.get('/'); assert.match(r.text, /1 <span class="of">\/ 12/);

    t('second browser is blocked; recovery code moves the account');
    const phone2 = new Browser();
    r = await phone2.form('/register', { phone: '081 234 5678', next: '/' }); assert.match(r.text, /Recovery code/);
    r = await phone2.form('/recover', { phone: '0812345678', code: '000000' === code ? '111111' : '000000', next: '/' }); assert.match(r.text, /Incorrect recovery code/);
    r = await phone2.form('/recover', { phone: '0812345678', code, next: `/q/${Q[1]}` }); assert.equal(r.location, `/q/${Q[1]}`);
    r = await alice.get('/'); assert.match(r.text, /Sign in with your phone/, 'old browser must be signed out');
    r = await phone2.get(`/q/${Q[1]}`); assert.match(r.text, /Already submitted/);

    t('second player, grouping, grading, audit');
    const bob = new Browser();
    await bob.form('/register', { phone: '0812345679', next: '/' });
    r = await bob.json('/api/answer', { code: Q[1], answer: '2' }); assert.ok(r.json.ok);
    r = await admin.get('/admin/grading/1?show=all'); assert.match(r.text, /2 answers in 1 group/);
    assert.match(r.text, /correct \(1\)<\/span> <span class="tag auto">auto/, 'demo key 2 → auto-graded correct');
    const norm = /name="norm" value="([^"]*)"/.exec(r.text)[1];
    assert.equal(norm, '2');
    r = await admin.form('/admin/grading/1/group', { norm: norm.replace(/&amp;/g, '&'), grade: 'correct', back: '/admin/grading/1' });
    assert.match(decodeURIComponent(r.location), /2 answer\(s\) marked correct/);
    r = await admin.get('/admin/grading/1?show=all'); assert.match(r.text, /history \(1\)/);

    t('judge account: can grade, cannot edit questions');
    r = await admin.form('/admin/staff/add', { email: 'judge@test.org', name: 'Judge', role: 'grader', password: 'judgepass1' });
    const judge = new Browser();
    r = await judge.form('/admin/login', { email: 'judge@test.org', password: 'judgepass1' }); assert.equal(r.location, '/admin');
    assert.equal((await judge.get('/admin/questions')).status, 403);
    r = await admin.get('/admin/staff');
    assert.match(r.text, /judge@test\.org[\s\S]*?\(last seen \d{2} \w{3} \d{4}, \d{2}:\d{2}\)/, 'staff page shows last seen');
    assert.equal((await judge.get('/admin/grading/1')).status, 200);
    const sid = /name="sid" value="(\d+)"/.exec((await judge.get('/admin/grading/1?show=all')).text)[1];
    r = await judge.form('/admin/grading/1/one', { sid, grade: 'incorrect', back: '/admin/grading/1?show=all' });
    assert.match(decodeURIComponent(r.location), /1 answer\(s\) marked incorrect/);

    t('half marks: 0.5 points, shown in results and CSV');
    assert.ok((await admin.json('/admin/questions/4/upload', { data: PNG.toString('base64') })).json.ok);
    r = await admin.get('/admin/qr?set=1');
    const Qh = [null, ...[...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].map(x => x[1])];
    r = await phone2.json('/api/answer', { code: Qh[4], answer: '1' }); assert.ok(r.json.ok, r.text);
    r = await admin.get('/admin/grading/4?show=all');
    const normH = /name="norm" value="([^"]*)"/.exec(r.text)[1];
    assert.match(r.text, /½ Half/);
    r = await admin.form('/admin/grading/4/group', { norm: normH.replace(/&amp;/g, '&'), grade: 'partial', back: '/admin/grading/4' });
    assert.match(decodeURIComponent(r.location), /1 answer\(s\) marked half \(0\.5\)/);
    r = await admin.form('/admin/grading/4/group', { norm: 'x', grade: 'bogus', back: '/admin/grading/4' });
    assert.match(decodeURIComponent(r.location), /Choose correct, half or incorrect/);
    r = await admin.get('/admin/grading?set=1'); assert.match(r.text, /<th class="num">Half<\/th>/);
    r = await admin.get('/admin/results?set=1');
    // Bob: Q1 correct = 1 → rank 1.  Alice: Q1 marked incorrect by the judge + Q3 half = 0.5 → rank 2
    assert.match(r.text, /<b>1<\/b><\/td>\s*<td>A002[\s\S]*?<b>1<\/b><\/td><td class="num">1<\/td><td class="num">0<\/td>/);
    assert.match(r.text, /<b>2<\/b><\/td>\s*<td>A001[\s\S]*?<b>0\.5<\/b><\/td><td class="num">0<\/td><td class="num">1<\/td>/);
    r = await admin.get('/admin/export/results.csv?set=1'); assert.match(r.text, /2,A001,Alice,0812345678,0\.5,0,1,/);
    assert.match(r.text, /Prize 2/);
    r = await admin.get('/admin/results?set=1'); assert.match(r.text, /🏆 Prize 1/); assert.match(r.text, /🏆 Prize 2/);
    r = await admin.get('/admin/export/answers.csv?set=1'); assert.match(r.text, /,04,A001,Alice,1,2,.*,partial,0\.5,admin@test\.org/);

    t('image lock while open');
    r = await admin.json('/admin/questions/1/upload', { data: PNG.toString('base64') });
    assert.equal(r.status, 409);

    t('deadline enforced on the server');
    r = await admin.json('/admin/questions/3/upload', { data: PNG.toString('base64') }); assert.ok(r.json.ok, 'unanswered question image can still be replaced');
    r = await admin.form('/admin/settings', { open_at: '', close_at: '2099-01-01T12:00', mode: 'force_closed', base_url: '' });
    r = await bob.json('/api/answer', { code: Q[3], answer: '1' }); assert.equal(r.status, 409);
    r = await bob.get(`/q/${Q[1]}`); assert.match(r.text, /Already submitted/);

    t('ranking + finalize');
    r = await admin.get('/admin/results'); assert.match(r.text, /Finalize results/);
    r = await admin.form('/admin/results/finalize', {}); assert.match(decodeURIComponent(r.location), /finalized/);
    r = await admin.get('/admin/export/results.csv'); assert.match(r.text, /rank,participant_id/); assert.match(r.text, /A00[12]/);
    r = await admin.get('/admin/export/answers.csv'); assert.match(r.text, /,01,A001,Alice,2,2,/);

    t('export question set');
    r = await admin.get('/admin/export/questions.json');
    const set = JSON.parse(r.text);
    assert.equal(set.questions.length, 12); assert.ok(set.questions[0].image_base64); assert.equal(set.questions[0].correct_choices, '2');
    globalThis.__SET = set;

    t('reset after testing');
    r = await admin.form('/admin/settings/clear', { what: 'answers', confirm: 'RESET' });
    r = await admin.get('/admin'); assert.match(r.text, /<b>0<\/b><span>Answers received/);

    t('import refused while answers exist, accepted after reset');
    r = await admin.json('/admin/questions/import', { data: globalThis.__SET });
    assert.equal(r.json.ok, true, r.text); assert.equal(r.json.images, 11);

    // ===================================================== ECG sets
    t('sets: create Set 2 (3 questions) — not live yet');
    r = await admin.form('/admin/sets/add', { name: 'Set 2 – Rehearsal', count: '3' });
    assert.match(r.location, /^\/admin\/questions\?set=2&msg=/);
    r = await admin.get('/admin/settings?set=2');
    const close2 = /name="close_at" value="([^"]+)"/.exec(r.text)[1];
    assert.ok(Date.parse(close2 + ':00+07:00') > Date.now() + 29 * 86400e3, 'new set closes ~30 days from now');
    r = await admin.get('/admin/questions?set=2');
    assert.match(r.text, /Questions · Set 2 – Rehearsal <span class="muted">\(3\)/);
    const s2ids = [...new Set([...r.text.matchAll(/href="\/admin\/questions\/(\d+)"/g)].map(x => +x[1]))];
    assert.equal(s2ids.length, 3);
    for (const id of s2ids) assert.ok((await admin.json(`/admin/questions/${id}/upload`, { data: PNG.toString('base64') })).json.ok);
    r = await admin.get('/admin/qr?set=2');
    const Q2 = [null, ...[...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].map(x => x[1])];
    assert.equal(Q2.length, 4); assert.match(r.text, /is not live/);
    r = await admin.get('/admin/qr?set=1');
    const Q1 = [null, ...[...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].map(x => x[1])];
    assert.deepEqual(Q1, Q, 'Set 1 QR codes unchanged by adding a set');
    r = await new Browser().get(`/q/${Q2[1]}`); assert.equal(r.status, 404); assert.match(r.text, /not in use/);

    t('sets: separate participant lists — same phone allowed in two sets');
    r = await admin.form('/admin/participants/demo?set=2', {});
    assert.match(decodeURIComponent(r.location), /Set 2 – Rehearsal: 10 demo player\(s\) added \(DEMO01–DEMO10\)/);
    r = await admin.form('/admin/participants/demo?set=2', { count: '3' });
    assert.match(decodeURIComponent(r.location), /3 demo player\(s\) added \(DEMO11–DEMO13\)\. Sign in with 099-000-0011 … 099-000-0013/);
    r = await admin.form('/admin/participants/demo?set=2', { count: '0' }); assert.match(decodeURIComponent(r.location), /between 1 and 500/);
    r = await admin.get('/admin/participants?set=2'); assert.match(r.text, /13 imported/);
    r = await admin.get('/admin/participants?set=1'); assert.match(r.text, /DEMO|A00/);
    r = await admin.json('/admin/participants/import?set=2', { rows: [{ code: 'A001', name: 'Alice', phone: '0812345678' }] });
    assert.equal(r.json.report.added, 1, 'Alice can be on Set 2 list too');

    t('sets: make Set 2 live — Set 1 QR stops, players sign in to Set 2');
    const carol = new Browser();
    await carol.form('/register', { phone: '0812345679', next: '/' }); // Bob's phone, Set 1 session
    assert.match((await carol.get('/')).text, /<span class="of">\/ 12/);
    r = await admin.form('/admin/sets/2/activate', {}); assert.match(decodeURIComponent(r.location), /now live/);
    r = await carol.get(`/q/${Q[1]}`); assert.equal(r.status, 404); assert.match(r.text, /not in use/);
    r = await carol.get('/'); assert.match(r.text, /Sign in with your phone/, 'Set 1 sign-in does not count for Set 2');
    assert.match(r.text, /Find 3 questions/);
    r = await carol.form('/register', { phone: '0812345679', next: '/' }); assert.match(r.text, /not in the registration list/, 'Bob is not on the Set 2 list');
    const ali = new Browser();
    r = await ali.form('/register', { phone: '081-234-5678', next: `/q/${Q2[1]}` }); assert.equal(r.status, 200);
    r = await ali.get('/'); assert.match(r.text, /0 <span class="of">\/ 3<\/span>/);
    r = await ali.get(`/q/${Q2[2]}`); assert.match(r.text, /Question 02 of 3/);
    r = await ali.json('/api/answer', { code: Q2[1], answer: '4' }); assert.ok(r.json.ok, r.text);
    r = await ali.json('/api/answer', { code: Q[3], answer: '1' }); assert.equal(r.status, 400, 'cannot answer Set 1 while Set 2 is live');
    assert.equal((await ali.get(`/img/${Q[1]}`)).status, 404, 'cannot load Set 1 images');
    assert.equal((await ali.get(`/img/${Q2[1]}`)).status, 200);

    t('sets: grading, results and timing are per set');
    r = await admin.get('/admin/grading?set=2'); assert.match(r.text, /Grading · Set 2/); assert.match(r.text, /1 answer\(s\) still ungraded/);
    r = await admin.get('/admin/results?set=1'); assert.match(r.text, /Results · Set 1/);
    r = await admin.get('/admin/export/answers.csv?set=2'); assert.match(r.text, /Set 2 – Rehearsal,01,A001,Alice,4,/); assert.doesNotMatch(r.text, /Set 1/);
    r = await admin.form('/admin/settings?set=2', { open_at: '', close_at: '2099-01-05T17:00', mode: 'force_closed', base_url: '' });
    r = await ali.json('/api/answer', { code: Q2[2], answer: '1' }); assert.equal(r.status, 409, 'Set 2 closed');
    r = await admin.form('/admin/settings?set=2', { open_at: '', close_at: '2099-01-05T17:00', mode: 'auto', base_url: '' });
    r = await admin.get('/admin/settings?set=1'); assert.match(r.text, /value="2099-01-01T12:00"/, 'Set 1 timing untouched');

    t('sets: resize — only unanswered questions at the end can be removed');
    r = await admin.form('/admin/sets/2', { name: 'Set 2 – Rehearsal', count: '2' }); assert.match(decodeURIComponent(r.location), /2 questions/);
    r = await admin.form('/admin/sets/2', { name: 'Set 2 – Rehearsal', count: '0' }); assert.match(decodeURIComponent(r.location), /between 1 and 60/);
    r = await ali.json('/api/answer', { code: Q2[2], answer: '2' }); assert.ok(r.json.ok, r.status + ' ' + r.text);
    r = await admin.form('/admin/sets/2', { name: 'Set 2 – Rehearsal', count: '1' });
    assert.match(decodeURIComponent(r.location), /err=Question 02 already have answers/, 'answered question cannot be removed');
    r = await admin.form('/admin/sets/2', { name: 'Set 2 – Rehearsal', count: '4' });
    r = await admin.get('/admin/questions?set=2'); assert.match(r.text, /<span class="muted">\(4\)/);
    r = await ali.get("/"); assert.match(r.text, /2 <span class="of">\/ 4<\/span>/);

    t('sets: copy a set via export/import; delete rules');
    r = await admin.get('/admin/export/questions.json?set=2'); const set2 = JSON.parse(r.text);
    assert.equal(set2.app, 'cardio-onco-qr-hunt'); assert.equal(set2.questions.length, 4);
    r = await admin.form('/admin/sets/add', { name: 'Set 3 – Real', count: '15' });
    r = await admin.json('/admin/questions/import?set=3', { data: set2 }); assert.ok(r.json.ok, r.text); assert.equal(r.json.questions, 4);
    r = await admin.get('/admin/questions?set=3'); assert.match(r.text, /<span class="muted">\(4\)/);
    r = await admin.json('/admin/questions/import?set=2', { data: set2 }); assert.equal(r.status, 409, 'Set 2 has answers');
    r = await admin.form('/admin/sets/2/delete', {}); assert.match(decodeURIComponent(r.location), /live set cannot be deleted/);
    r = await admin.form('/admin/sets/3/delete', {}); assert.match(decodeURIComponent(r.location), /Set 3 – Real deleted/);

    t('sets: switch back to Set 1 — its answers and QR codes still work');
    r = await admin.form('/admin/sets/1/activate', {});
    r = await new Browser().get(`/q/${Q[1]}`); assert.equal(r.location, `/register?next=/q/${Q[1]}`);
    r = await admin.get('/admin/grading?set=1'); assert.match(r.text, /Grading · Set 1/);
    r = await new Browser().get(`/q/${Q2[1]}`); assert.match(r.text, /not in use/);

    // ===================================================== multiple-choice auto-grading
    t('auto-grading: correct choice saved, answers graded on submit');
    r = await admin.form('/admin/settings?set=1', { open_at: '', close_at: '2099-01-05T17:00', mode: 'auto', base_url: '' });
    r = await admin.form('/admin/questions/5', { topic: 'T5', question_text: '', answer_key: 'why', credit: '', correct_3: '1' });
    assert.match(decodeURIComponent(r.location), /msg=Saved\. Correct answer: 3\./);
    r = await admin.get('/admin/questions/5'); assert.match(r.text, /name="correct_3" value="1" checked/); assert.doesNotMatch(r.text, /name="correct_2" value="1" checked/);
    r = await admin.get('/admin/qr?set=1');
    const QA = [null, ...[...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].map(x => x[1])];
    const players = [['0899999996', '3'], ['0899999997', '1'], ['0899999998', '2']];
    r = await admin.json('/admin/participants/import?set=1', { rows: [{ code: 'A007', name: 'Eve', phone: '0899999996' }, { code: 'A008', name: 'Fay', phone: '0899999997' }, { code: 'A009', name: 'Dan', phone: '0899999998' }] });
    assert.equal(r.json.report.added, 3, JSON.stringify(r.json));
    for (const [ph, ans] of players) {
      const b = new Browser();
      r = await b.form('/register', { phone: ph, next: '/' }); assert.equal(r.status, 200, ph);
      r = await b.json('/api/answer', { code: QA[5], answer: ans }); assert.ok(r.json.ok, r.text);
    }
    r = await admin.get('/admin/grading/5?show=all');
    assert.match(r.text, /<h3>Correct answer<\/h3>\s*<div class="key"><b>3<\/b>/, 'correct answer shown to judges');
    assert.match(r.text, /Choice 1[\s\S]*Choice 2[\s\S]*Choice 3/, 'groups in choice order');
    assert.equal((r.text.match(/correct \(1\)<\/span> <span class="tag auto">auto/g) || []).length, 1);
    assert.equal((r.text.match(/incorrect \(0\)<\/span> <span class="tag auto">auto/g) || []).length, 2);
    r = await admin.get('/admin/grading?set=1'); assert.match(r.text, /0 answer\(s\) still ungraded/);

    t('auto-grading: changing the key re-grades; judge grades are kept');
    r = await admin.get('/admin/grading/5?show=all');
    const dan = /A009[\s\S]*?name="sid" value="(\d+)"/.exec(r.text)[1];
    r = await admin.form('/admin/grading/5/one', { sid: dan, grade: 'correct', back: '/admin/grading/5?show=all' });
    r = await admin.form('/admin/questions/5', { topic: 'T5', question_text: '', answer_key: 'why', credit: '', correct: '1' });
    assert.match(decodeURIComponent(r.location), /Re-graded 2 answer\(s\): 1 correct, 1 incorrect\. 1 answer\(s\) graded by hand were kept\./);
    r = await admin.get('/admin/grading/5?show=all');
    assert.match(r.text, /A009[\s\S]*?correct \(1\)<\/span><br><span class="small muted">admin@test\.org/, 'judge grade kept');
    r = await admin.form('/admin/questions/5', { topic: 'T5', question_text: '', answer_key: 'why', credit: '', correct_1: '1', correct_3: '1' });
    assert.match(decodeURIComponent(r.location), /Correct answer: 1 or 3\. Re-graded 2 answer\(s\): 2 correct, 0 incorrect/);
    r = await admin.form('/admin/questions/5', { topic: 'T5', question_text: '', answer_key: 'why', credit: '' });
    assert.match(decodeURIComponent(r.location), /No correct answer set — this question is graded by hand\. 2 answer\(s\) now wait for a judge/);
    r = await admin.get('/admin'); assert.match(r.text, /1 question\(s\) have no correct answer set/);
    r = await admin.form('/admin/questions/5', { topic: 'T5', question_text: '', answer_key: 'why', credit: '', correct: '3' });
    r = await admin.form('/admin/grading/autograde-all?set=1', {}); assert.match(decodeURIComponent(r.location), /for 12 question\(s\)/);
    r = await admin.get('/admin/export/answers.csv?set=1'); assert.match(r.text, /graded_via,auto_note/); assert.match(r.text, /,auto,auto: chose 3/);
    r = await admin.get('/admin/export/questions.json?set=1'); assert.equal(JSON.parse(r.text).questions[4].correct_choices, '3');

    t('results: answers per question');
    r = await admin.get('/admin/results?set=1');
    assert.match(r.text, /Answers per question/);
    assert.match(r.text, /<td>05<\/td><td>T5<\/td>(?:[\s\S]*?<\/td>){2}<td class="barcell is-key">1 <span class="small muted">\(33%\)/);

    t('questions: add one, delete one, renumber; answered questions cannot be deleted');
    r = await admin.form('/admin/questions/add?set=1', {});
    assert.match(decodeURIComponent(r.location), /Question 13 added/);
    const newId = +/\/admin\/questions\/(\d+)/.exec(r.location)[1];
    r = await admin.get('/admin/questions?set=1'); assert.match(r.text, /\(13\)/);
    r = await admin.form('/admin/questions/5/delete', {}); assert.match(decodeURIComponent(r.location), /err=This question already has answers/);
    r = await admin.form('/admin/questions/6/delete', {}); assert.match(decodeURIComponent(r.location), /Question 06 deleted/);
    r = await admin.get(`/admin/questions/${newId}`); assert.match(r.text, /Question 12<\/h1>/, 'later questions move up one number');
    r = await admin.get('/admin/qr?set=1');
    assert.equal([...r.text.matchAll(/data-qr-path="\/q\/([a-z0-9]{10})"/g)].length, 12);
    assert.ok(r.text.includes(`/q/${QA[7]}`), 'QR codes of moved questions keep working');

    t('participants list shows the recovery code next to the phone');
    r = await admin.get('/admin/participants?set=1&q=0899999996');
    assert.match(r.text, /<th>Recovery code<\/th>/);
    assert.match(r.text, /089-999-9996<\/td><td><span class="rcode"[^>]*>\d{6}<\/span>/);
    r = await judge.get('/admin/participants?set=1&q=Eve');
    assert.match(r.text, /089-xxx-9996<\/td><td><span class="rcode"[^>]*>\d{6}<\/span>/, 'judges see it too (phone masked)');

    console.log('\n  All smoke tests passed ✔\n');
  } catch (e) {
    console.error(`\n  FAILED at: ${step}\n`, e);
    process.exitCode = 1;
  } finally {
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
main();
