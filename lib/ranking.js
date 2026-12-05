'use strict';
// Ranking rules (spec §9, with half marks):
//  1. highest score — correct = 1 point, partial = 0.5, incorrect = 0
//  2. tie-break: LastCorrectTime = MAX(submitted_at of answers that earned points), earlier wins
//  Players with 0 points are not ranked. Prize = rank 1–5, extended if tied at the cut.
// Scores are kept as whole "half points" internally so 0.5 never causes rounding issues.
const { all, one } = require('./db');
const PRIZES = 5;

function computeRanking(setId) {
  const rows = all(`SELECT p.id, p.code, p.name, p.phone,
      COUNT(s.id) AS submitted,
      SUM(CASE WHEN s.grade = 'correct' THEN 1 ELSE 0 END) AS correct,
      SUM(CASE WHEN s.grade = 'partial' THEN 1 ELSE 0 END) AS partial,
      SUM(CASE WHEN s.grade IS NULL THEN 1 ELSE 0 END) AS ungraded,
      MAX(CASE WHEN s.grade IN ('correct','partial') THEN s.submitted_at END) AS last_correct
    FROM participants p JOIN submissions s ON s.participant_id = p.id
    WHERE p.set_id = ?
    GROUP BY p.id`, setId);
  rows.forEach(r => { r.halves = 2 * r.correct + r.partial; r.score = r.halves / 2; });
  const ranked = rows.filter(r => r.halves > 0);
  // ISO-8601 UTC strings with fixed ms precision sort correctly as text
  ranked.sort((a, b) => b.halves - a.halves || (a.last_correct < b.last_correct ? -1 : a.last_correct > b.last_correct ? 1 : 0) || a.code.localeCompare(b.code));
  ranked.forEach((r, i) => {
    const prev = ranked[i - 1];
    r.rank = prev && prev.halves === r.halves && prev.last_correct === r.last_correct ? prev.rank : i + 1;
  });
  ranked.forEach(r => {
    r.tied = ranked.some(o => o !== r && o.rank === r.rank);
    r.prize = r.rank <= PRIZES;
  });
  const t = one(`SELECT COUNT(*) AS n, SUM(CASE WHEN s.grade IS NULL THEN 1 ELSE 0 END) AS u
                 FROM submissions s JOIN questions q ON q.id = s.question_id WHERE q.set_id = ?`, setId);
  return { ranked, unranked: rows.length - ranked.length, ungraded: t.u || 0, totalSubs: t.n };
}

// Auto-grade answers of one question. Never touches grades a judge gave by hand.
// Returns counts { correct, incorrect, review, skipped }.
function autoGradeQuestion(questionId, { onlyIds, staffId = null } = {}) {
  const { grade, parseRules } = require('./autograde');
  const { run, tx, nowIso } = require('./db');
  const q = one('SELECT auto_rules FROM questions WHERE id = ?', questionId);
  const rules = parseRules(q ? q.auto_rules : '');
  const counts = { correct: 0, incorrect: 0, review: 0, skipped: 0 };
  const subs = all(`SELECT id, answer, grade, graded_via FROM submissions WHERE question_id = ?`, questionId)
    .filter(s => !onlyIds || onlyIds.includes(s.id));
  const now = nowIso();
  tx(() => {
    for (const s of subs) {
      const manual = s.grade && s.graded_via !== 'auto';
      if (manual) { counts.skipped++; continue; }
      const r = rules.active && !rules.errors.length ? grade(rules, s.answer) : null;
      const newGrade = r ? r.grade : null;
      const note = r ? r.note : null;
      if (newGrade) counts[newGrade]++; else if (r) counts.review++;
      if (newGrade !== s.grade) {
        run(`UPDATE submissions SET grade = ?, graded_by = ?, graded_at = ?, graded_via = ?, auto_note = ?, first_graded_at = COALESCE(first_graded_at, ?) WHERE id = ?`,
          newGrade, newGrade ? staffId : null, newGrade ? now : null, newGrade ? 'auto' : null, note, newGrade ? now : null, s.id);
        run(`INSERT INTO grade_history(submission_id, old_grade, new_grade, staff_id, via, at) VALUES (?,?,?,?,?,?)`, s.id, s.grade, newGrade, staffId, 'auto', now);
      } else {
        run('UPDATE submissions SET auto_note = ?, graded_via = CASE WHEN grade IS NULL THEN NULL ELSE graded_via END WHERE id = ?', note, s.id);
      }
    }
  });
  return counts;
}

module.exports = { computeRanking, PRIZES, autoGradeQuestion };
