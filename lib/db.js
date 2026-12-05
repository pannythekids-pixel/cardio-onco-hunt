'use strict';
// SQLite storage (Node built-in, no npm packages needed).
// All SQL lives in this file so it can be ported to Postgres later in one place.
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const ON_CLOUD = !!(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data');
const PERSISTENT = !ON_CLOUD || !!(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH);
if (!PERSISTENT) console.warn('\n  WARNING: running on a cloud host without a persistent disk — data will be LOST on every redeploy. Attach a volume.\n');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'hunt.db');

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  open_at TEXT NOT NULL DEFAULT '',
  close_at TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'auto',
  finalized_at TEXT NOT NULL DEFAULT '',
  finalized_by TEXT NOT NULL DEFAULT '',
  final_results TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  set_id INTEGER NOT NULL DEFAULT 1,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  reg_status TEXT NOT NULL DEFAULT 'registered',
  created_at TEXT NOT NULL,
  UNIQUE (set_id, code),
  UNIQUE (set_id, phone)
);

CREATE TABLE IF NOT EXISTS participant_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  recovery_code TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_session
  ON participant_sessions(participant_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  topic TEXT NOT NULL DEFAULT '',
  question_text TEXT NOT NULL DEFAULT '',
  answer_key TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  credit TEXT NOT NULL DEFAULT '',
  image BLOB,
  image_mime TEXT,
  image_version INTEGER NOT NULL DEFAULT 0,
  image_origin TEXT NOT NULL DEFAULT '',
  image_needs_review INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  answer TEXT NOT NULL,
  norm TEXT NOT NULL,
  image_version INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT NOT NULL,
  grade TEXT CHECK (grade IN ('correct','partial','incorrect')),
  graded_by INTEGER REFERENCES staff(id),
  graded_at TEXT,
  first_graded_at TEXT,
  UNIQUE (participant_id, question_id)
);

CREATE TABLE IF NOT EXISTS grade_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  old_grade TEXT,
  new_grade TEXT,
  staff_id INTEGER REFERENCES staff(id),
  via TEXT NOT NULL DEFAULT 'single',
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','grader')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_bucket ON attempts(bucket, at);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
`);

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}
const one = (sql, ...p) => stmt(sql).get(...p);
const all = (sql, ...p) => stmt(sql).all(...p);
const run = (sql, ...p) => stmt(sql).run(...p);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

const nowIso = () => new Date().toISOString();

// Each question gets a random, unguessable link code used in its QR (/q/<code>),
// so players cannot reach other questions by editing the number in the address.
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function newSlug() {
  const bytes = require('node:crypto').randomBytes(10);
  return Array.from(bytes, b => SLUG_ALPHABET[b % SLUG_ALPHABET.length]).join('');
}
if (!db.prepare("SELECT 1 FROM pragma_table_info('questions') WHERE name = 'slug'").get()) {
  db.exec('ALTER TABLE questions ADD COLUMN slug TEXT');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS questions_slug ON questions(slug)');

// When each judge/admin last used the admin pages (shown on the Staff page).
if (!db.prepare("SELECT 1 FROM pragma_table_info('staff') WHERE name = 'last_seen_at'").get()) {
  db.exec('ALTER TABLE staff ADD COLUMN last_seen_at TEXT');
  db.exec(`UPDATE staff SET last_seen_at = (SELECT MAX(at) FROM audit_log a WHERE a.staff_id = staff.id AND a.action IN ('login','setup'))`);
}
function ensureSlugs() {
  for (const q of db.prepare('SELECT id FROM questions WHERE slug IS NULL').all()) {
    db.prepare('UPDATE questions SET slug = ? WHERE id = ?').run(newSlug(), q.id);
  }
}
function regenerateSlugs(setId) {
  for (const q of db.prepare('SELECT id FROM questions WHERE set_id = ?').all(setId)) {
    db.prepare('UPDATE questions SET slug = ? WHERE id = ?').run(newSlug(), q.id);
  }
}

// ---- settings (global) ----
const DEFAULT_CLOSE = '2026-12-13T10:00:00.000Z'; // 13 Dec 2026 17:00 Asia/Bangkok
const DEFAULT_SETTINGS = {
  open_at: '',                              // legacy (pre-sets) — copied into Set 1 once
  close_at: DEFAULT_CLOSE,
  mode: 'auto',
  ecg_unlocked: '0',
  base_url: '',
  finalized_at: '',
  finalized_by: '',
  final_results: '',
  active_set: '1'
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  run('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)', k, v);
}
function getSetting(k) { const r = one('SELECT value FROM settings WHERE key = ?', k); return r ? r.value : ''; }
function setSetting(k, v) { run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v ?? '')); }

// ---- migration: ECG sets ----
// Before sets existed there was one list of questions/participants and one timing.
// Everything that already exists becomes "Set 1" — question ids, QR codes, answers
// and sessions are kept exactly as they are.
(function migrateToSets() {
  if (!one('SELECT 1 FROM sets LIMIT 1')) {
    run(`INSERT INTO sets(id, name, open_at, close_at, mode, finalized_at, finalized_by, final_results, created_at)
         VALUES (1, 'Set 1', ?, ?, ?, ?, ?, ?, ?)`,
      getSetting('open_at'), getSetting('close_at') || DEFAULT_CLOSE, getSetting('mode') || 'auto',
      getSetting('finalized_at'), getSetting('finalized_by'), getSetting('final_results'), nowIso());
    setSetting('active_set', '1');
  }
  if (!one("SELECT 1 FROM pragma_table_info('questions') WHERE name = 'set_id'")) {
    db.exec('ALTER TABLE questions ADD COLUMN set_id INTEGER NOT NULL DEFAULT 1');
    db.exec('ALTER TABLE questions ADD COLUMN num INTEGER');
  }
  db.exec('UPDATE questions SET num = id WHERE num IS NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS questions_set_num ON questions(set_id, num)');
  // participants: phone/ID were unique overall; now unique within a set (each set has its own list)
  if (!one("SELECT 1 FROM pragma_table_info('participants') WHERE name = 'set_id'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE participants_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          set_id INTEGER NOT NULL DEFAULT 1,
          code TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL,
          reg_status TEXT NOT NULL DEFAULT 'registered',
          created_at TEXT NOT NULL,
          UNIQUE (set_id, code),
          UNIQUE (set_id, phone)
        );
        INSERT INTO participants_new(id, set_id, code, name, phone, reg_status, created_at)
          SELECT id, 1, code, name, phone, reg_status, created_at FROM participants;
        DROP TABLE participants;
        ALTER TABLE participants_new RENAME TO participants;
        COMMIT;`);
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length) throw new Error('Migration check failed: ' + JSON.stringify(bad.slice(0, 3)));
  }
})();

// ---- migration: half marks ----
// Older databases only allowed 'correct'/'incorrect'. Rebuild the table to also allow
// 'partial' (0.5 points). All answers, grades and ids are copied unchanged.
(function allowPartialGrades() {
  const sql = (one("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'submissions'") || {}).sql || '';
  if (sql.includes("'partial'")) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE submissions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
        question_id INTEGER NOT NULL REFERENCES questions(id),
        answer TEXT NOT NULL,
        norm TEXT NOT NULL,
        image_version INTEGER NOT NULL DEFAULT 0,
        submitted_at TEXT NOT NULL,
        grade TEXT CHECK (grade IN ('correct','partial','incorrect')),
        graded_by INTEGER REFERENCES staff(id),
        graded_at TEXT,
        first_graded_at TEXT,
        UNIQUE (participant_id, question_id)
      );
      INSERT INTO submissions_new(id, participant_id, question_id, answer, norm, image_version, submitted_at, grade, graded_by, graded_at, first_graded_at)
        SELECT id, participant_id, question_id, answer, norm, image_version, submitted_at, grade, graded_by, graded_at, first_graded_at FROM submissions;
      DROP TABLE submissions;
      ALTER TABLE submissions_new RENAME TO submissions;
      COMMIT;`);
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON'); }
  const bad = db.prepare('PRAGMA foreign_key_check').all();
  if (bad.length) throw new Error('Migration check failed: ' + JSON.stringify(bad.slice(0, 3)));
})();

// ---- multiple choice: the correct choice(s) of each question, e.g. "2" or "2,3" ('' = graded by hand) ----
if (!one("SELECT 1 FROM pragma_table_info('questions') WHERE name = 'correct_choices'")) {
  db.exec("ALTER TABLE questions ADD COLUMN correct_choices TEXT NOT NULL DEFAULT ''");
}
if (!one("SELECT 1 FROM pragma_table_info('submissions') WHERE name = 'graded_via'")) {
  db.exec('ALTER TABLE submissions ADD COLUMN graded_via TEXT');  // 'auto' | 'manual' (NULL = manual, before auto-grading existed)
  db.exec('ALTER TABLE submissions ADD COLUMN auto_note TEXT');   // why the auto-grader decided, or why it left it for a judge
}

// Points per grade (shown everywhere as 1 / 0.5 / 0)
const POINTS = { correct: 1, partial: 0.5, incorrect: 0 };

// ---- sets ----
const getSet = id => one('SELECT * FROM sets WHERE id = ?', id) || null;
const allSets = () => all('SELECT * FROM sets ORDER BY id');
function activeSetId() {
  const id = parseInt(getSetting('active_set'), 10);
  return getSet(id) ? id : (one('SELECT MIN(id) AS id FROM sets').id || 1);
}
const activeSet = () => getSet(activeSetId());
const setQuestions = setId => all('SELECT * FROM questions WHERE set_id = ? ORDER BY num', setId);
const questionCount = setId => one('SELECT COUNT(*) AS n FROM questions WHERE set_id = ?', setId).n;

function addQuestions(setId, howMany) {
  let num = one('SELECT COALESCE(MAX(num), 0) AS n FROM questions WHERE set_id = ?', setId).n;
  for (let i = 0; i < howMany; i++) {
    num++;
    run(`INSERT INTO questions(set_id, num, slug, updated_at) VALUES (?,?,?,?)`, setId, num, newSlug(), nowIso());
  }
}
function createSet(name, howMany) {
  // new sets close 30 days after they are created (admins set the real time in Settings)
  const close = new Date(Date.now() + 30 * 86400e3).toISOString();
  const r = run(`INSERT INTO sets(name, close_at, created_at) VALUES (?,?,?)`, name, close, nowIso());
  addQuestions(r.lastInsertRowid, howMany);
  return Number(r.lastInsertRowid);
}
// Grow or shrink a set to `target` questions. Only unanswered questions at the end are removed.
function resizeSet(setId, target) {
  const have = questionCount(setId);
  if (target > have) { addQuestions(setId, target - have); return { ok: true }; }
  if (target < have) {
    const drop = all('SELECT id, num FROM questions WHERE set_id = ? AND num > ? ORDER BY num', setId, target);
    const answered = drop.filter(q => one('SELECT 1 FROM submissions WHERE question_id = ? LIMIT 1', q.id));
    if (answered.length) return { ok: false, error: `Question ${answered.map(q => String(q.num).padStart(2, '0')).join(', ')} already have answers and cannot be removed.` };
    for (const q of drop) run('DELETE FROM questions WHERE id = ?', q.id);
  }
  return { ok: true };
}
// Delete one unanswered question anywhere in a set; the questions after it move up one number.
// Their secret QR codes do not change, only the number printed on the poster.
function deleteQuestion(id) {
  const q = one('SELECT id, set_id, num FROM questions WHERE id = ?', id);
  if (!q) return { ok: false, error: 'Unknown question.' };
  if (one('SELECT 1 FROM submissions WHERE question_id = ? LIMIT 1', id)) return { ok: false, error: 'This question already has answers and cannot be deleted.' };
  if (questionCount(q.set_id) <= 1) return { ok: false, error: 'A set needs at least one question.' };
  run('DELETE FROM questions WHERE id = ?', id);
  for (const r of all('SELECT id FROM questions WHERE set_id = ? AND num > ? ORDER BY num', q.set_id, q.num)) {
    run('UPDATE questions SET num = num - 1 WHERE id = ?', r.id);
  }
  return { ok: true, setId: q.set_id, num: q.num };
}

// ---- event status per set (always server time) ----
function eventState(set, now = Date.now()) {
  if (typeof set === 'number') set = getSet(set);
  if (!set) return { open: false, reason: 'closed', label: 'Closed' };
  const { mode, open_at: openAt, close_at: closeAt } = set;
  if (mode === 'force_closed') return { open: false, reason: 'closed', label: 'Closed' };
  if (mode === 'force_open') return { open: true, reason: 'open', label: 'Open', closeAt };
  if (openAt && now < Date.parse(openAt)) return { open: false, reason: 'not_started', label: 'Not started yet', openAt };
  if (closeAt && now >= Date.parse(closeAt)) return { open: false, reason: 'closed', label: 'Closed' };
  return { open: true, reason: 'open', label: 'Open', closeAt };
}
// A question image is locked once its set has started AND someone has answered it,
// unless an admin explicitly unlocks. (Before anyone answers, swapping it harms no one.)
function ecgLocked(questionId) {
  if (getSetting('ecg_unlocked') === '1') return false;
  const q = one('SELECT set_id FROM questions WHERE id = ?', questionId);
  if (!q || eventState(q.set_id).reason === 'not_started') return false;
  return !!one('SELECT 1 FROM submissions WHERE question_id = ? LIMIT 1', questionId);
}

function audit(staffId, action, detail) {
  run('INSERT INTO audit_log(staff_id, action, detail, at) VALUES (?,?,?,?)', staffId ?? null, action, detail ? String(detail) : null, nowIso());
}

module.exports = {
  POINTS, getSet, allSets, activeSetId, activeSet, setQuestions, questionCount, addQuestions, createSet, resizeSet, deleteQuestion, newSlug,
  ensureSlugs, regenerateSlugs, ON_CLOUD, PERSISTENT, db, one, all, run, tx, nowIso, getSetting, setSetting, eventState, ecgLocked, audit, DB_FILE };
