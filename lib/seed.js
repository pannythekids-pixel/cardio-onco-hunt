'use strict';
// Demo set for rehearsal: 12 simple cardio-oncology questions. Each image (demo/qNN.png) shows
// the question and its 4 choices, with "DEMO — rehearsal only" on top. Replace them with the
// real questions in a new set before the event.
const fs = require('node:fs');
const path = require('node:path');
const { one, run, nowIso, ensureSlugs } = require('./db');

const DEMO = [
  { topic: "Anthracycline cardiotoxicity", correct: '2' },
  { topic: "Trastuzumab", correct: '3' },
  { topic: "ICI myocarditis", correct: '1' },
  { topic: "5-FU", correct: '4' },
  { topic: "BTK inhibitor", correct: '2' },
  { topic: "QT prolongation", correct: '1' },
  { topic: "VEGF inhibitors", correct: '3' },
  { topic: "Cardioprotection", correct: '2' },
  { topic: "Ponatinib", correct: '1' },
  { topic: "GLS", correct: '4' },
  { topic: "Cyclophosphamide", correct: '2' },
  { topic: "Radiation heart disease", correct: '3' }
];

// Only a brand-new database gets the demo questions (as Set 1). Existing data is never touched.
function seedQuestions() {
  if (!one('SELECT 1 FROM questions LIMIT 1')) {
    run("UPDATE sets SET name = 'Set 1 – Rehearsal (demo)' WHERE id = 1 AND name = 'Set 1'");
    DEMO.forEach((q, i) => {
      const num = i + 1;
      const file = path.join(__dirname, '..', 'demo', `q${String(num).padStart(2, '0')}.png`);
      const img = fs.existsSync(file) ? fs.readFileSync(file) : null;
      run(`INSERT INTO questions(id, set_id, num, topic, question_text, correct_choices, answer_key, image, image_mime, image_version, image_origin, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, num, 1, num, q.topic, '', q.correct, 'Demo question for rehearsal.',
        img, img ? 'image/png' : null, img ? 1 : 0, img ? 'demo' : '', nowIso());
    });
  }
  ensureSlugs();
}

module.exports = { seedQuestions, DEMO };
