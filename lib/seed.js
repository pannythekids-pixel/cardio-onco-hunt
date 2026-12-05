'use strict';
// Test set: 15 fellow-level ECG challenges based on topics in the LITFL ECG Library.
// Images are NOT bundled: an admin pulls each one from its source page in Admin → Questions
// (or uploads a file). Answer keys are short grading guides written for the judges.
const { one, run, nowIso, ensureSlugs } = require('./db');

const LITFL_CREDIT = 'ECG: Life in the Fast Lane (LITFL) ECG Library';

const QUESTIONS = [
  {
    topic: 'Atrial flutter with 2:1 block',
    question_text: 'Palpitations. What is the rhythm diagnosis?',
    answer_key: 'Atrial flutter (typical) with 2:1 AV block — regular ~150/min, sawtooth flutter waves (best in II, III, aVF, V1).\nAccept: atrial flutter / AFL (with or without "2:1").\nReject: sinus tachycardia, SVT/AVNRT, atrial tachycardia.',
    source_url: 'https://litfl.com/atrial-flutter-ecg-library/'
  },
  {
    topic: 'Pre-excited atrial fibrillation (AF + WPW)',
    question_text: 'Palpitations, currently stable. What is the rhythm diagnosis?',
    answer_key: 'Atrial fibrillation with an accessory pathway (pre-excited AF / AF with WPW) — irregularly irregular, very fast (often >200/min), broad QRS with beat-to-beat changes in morphology.\nAccept: pre-excited AF, AF + WPW, AF via accessory pathway.\nReject: polymorphic VT/TdP, AF with BBB only, VT.',
    source_url: 'https://litfl.com/atrial-fibrillation-in-pre-excitation/'
  },
  {
    topic: 'Wellens syndrome',
    question_text: 'Chest pain earlier today, now pain-free. What is the ECG diagnosis and its significance?',
    answer_key: 'Wellens syndrome — biphasic (type A) or deep symmetric inverted (type B) T waves in V2–V3, no significant ST elevation, preserved R waves → critical proximal LAD stenosis.\nAccept: Wellens (sign/syndrome/pattern), with or without "proximal LAD".\nReject: non-specific T-wave changes, anterior STEMI, LVH strain only.',
    source_url: 'https://litfl.com/wellens-syndrome-ecg-library/'
  },
  {
    topic: 'de Winter T waves',
    question_text: 'Ongoing chest pain. What is the ECG diagnosis?',
    answer_key: 'de Winter T waves — upsloping ST depression at the J point with tall symmetric T waves in the precordial leads, ± small ST elevation in aVR → acute proximal LAD occlusion (STEMI equivalent).\nAccept: de Winter, or anterior OMI / acute LAD occlusion that clearly identifies this pattern.\nReject: hyperkalaemia, NSTEMI/anterior ischaemia only.',
    source_url: 'https://litfl.com/de-winter-t-wave-ecg-library/'
  },
  {
    topic: 'Brugada syndrome, type 1',
    question_text: 'Syncope. What is the ECG diagnosis?',
    answer_key: 'Brugada type 1 pattern — coved ST elevation ≥2 mm followed by T-wave inversion in V1–V2.\nAccept: Brugada (syndrome/pattern) type 1, coved-type Brugada.\nJudges decide: "Brugada" without type. Reject: type 2/saddleback, RBBB, early repolarisation.',
    source_url: 'https://litfl.com/brugada-syndrome-ecg-library/'
  },
  {
    topic: 'Posterior STEMI',
    question_text: 'Chest pain. What is the ECG diagnosis?',
    answer_key: 'Posterior MI (posterior OMI) — horizontal ST depression V1–V3 with tall broad R waves and upright T waves (R/S >1 in V2); may accompany inferior/lateral STEMI.\nAccept: posterior STEMI/MI/OMI (± inferior/lateral).\nReject: anterior ischaemia/NSTEMI only, RVH, RBBB.',
    source_url: 'https://litfl.com/posterior-myocardial-infarction-ecg-library/'
  },
  {
    topic: 'Hyperkalaemia',
    question_text: 'Chronic kidney disease presenting with weakness. What is the ECG diagnosis?',
    answer_key: 'Severe hyperkalaemia — peaked T waves, widened QRS, flattened/absent P waves, bradycardia; may progress to sine-wave pattern.\nAccept: hyperkalaemia / hyperkalemia (± "severe").\nReject: STEMI/hyperacute T waves, de Winter, VT.',
    source_url: 'https://litfl.com/hyperkalaemia-ecg-library/'
  },
  {
    topic: 'Bidirectional VT',
    question_text: 'Elderly patient on long-term cardiac medication with nausea and visual disturbance. What is the rhythm?',
    answer_key: 'Bidirectional ventricular tachycardia — beat-to-beat alternation of the frontal QRS axis; classic causes digoxin toxicity or CPVT.\nAccept: bidirectional VT (cause optional).\nReject: polymorphic VT/TdP, VT with RBBB alone, SVT with alternans.',
    source_url: 'https://litfl.com/bidirectional-ventricular-tachycardia-bvt-ecg-library/'
  },
  {
    topic: 'Arrhythmogenic right ventricular cardiomyopathy',
    question_text: 'Young athlete with exertional syncope. What is the ECG diagnosis?',
    answer_key: 'ARVC / ARVD — epsilon wave (small notch after QRS in V1–V3), T-wave inversion V1–V3, prolonged terminal activation in V1–V3; may show LBBB-morphology VT.\nAccept: ARVC, ARVD, arrhythmogenic (right ventricular) cardiomyopathy.\nReject: Brugada, RBBB only, PE.',
    source_url: 'https://litfl.com/arrhythmogenic-right-ventricular-dysplasia-arvd/'
  },
  {
    topic: 'Hypertrophic cardiomyopathy',
    question_text: 'Young adult with a family history of sudden cardiac death. What is the ECG diagnosis?',
    answer_key: 'Hypertrophic cardiomyopathy — marked LVH voltage with repolarisation changes, deep narrow ("dagger") Q waves in lateral/inferior leads; apical HCM shows giant precordial T-wave inversion.\nAccept: HCM / HOCM / apical HCM.\nReject: LVH from hypertension alone, old MI, Wellens.',
    source_url: 'https://litfl.com/hypertrophic-cardiomyopathy-ecg-library/'
  },
  {
    topic: 'Complete heart block',
    question_text: 'Dizziness and bradycardia. What is the rhythm?',
    answer_key: 'Complete (third-degree) AV block — complete AV dissociation, atrial rate > ventricular rate, regular junctional or ventricular escape rhythm.\nAccept: complete heart block / CHB / 3rd-degree AV block.\nReject: Mobitz I or II, 2:1 block, high-grade AV block (judges may discuss).',
    source_url: 'https://litfl.com/complete-heart-block-chb-ecg-library/'
  },
  {
    topic: 'Idiopathic fascicular VT',
    question_text: 'Young patient with a structurally normal heart and a regular broad-complex tachycardia. What is the rhythm?',
    answer_key: 'Idiopathic fascicular (left posterior fascicular) VT — relatively narrow QRS (~120–140 ms), RBBB morphology with left axis deviation, may show AV dissociation; verapamil-sensitive.\nAccept: fascicular VT, idiopathic LV VT, Belhassen VT.\nReject: SVT with aberrancy, AVRT, generic "VT" (judges decide).',
    source_url: 'https://litfl.com/idiopathic-fascicular-left-ventricular-tachycardia/'
  },
  {
    topic: 'ST elevation in aVR with diffuse ST depression',
    question_text: 'Chest pain with hypotension. What is the ECG diagnosis?',
    answer_key: 'Diffuse ST depression with ST elevation in aVR — diffuse subendocardial ischaemia; in ACS consider left main / proximal LAD / severe multivessel disease.\nAccept: STE aVR + diffuse STD with LMCA or 3-vessel disease.\nReject: NSTEMI/ischaemia without aVR or LMCA, pericarditis.',
    source_url: 'https://litfl.com/st-elevation-in-avr-ecg-library/'
  },
  {
    topic: 'Sgarbossa-positive LBBB',
    question_text: 'Known LBBB, new chest pain. What is the ECG diagnosis?',
    answer_key: 'Acute MI in LBBB meeting (modified) Sgarbossa criteria — concordant ST elevation ≥1 mm, concordant ST depression ≥1 mm in V1–V3, or excessively discordant ST elevation (ST/S ≥25%).\nAccept: Sgarbossa-positive, STEMI/OMI with LBBB.\nReject: LBBB only.',
    source_url: 'https://litfl.com/sgarbossa-criteria-ecg-library/'
  },
  {
    topic: 'Torsades de pointes',
    question_text: 'Recently started a new medication; brief collapse. What is the rhythm?',
    answer_key: 'Torsades de pointes — polymorphic VT with QRS amplitude twisting around the baseline, in the setting of a prolonged QT.\nAccept: torsades de pointes / TdP / polymorphic VT with long QT.\nReject: VF, monomorphic VT, AF with WPW.',
    source_url: 'https://litfl.com/polymorphic-vt-and-torsades-de-pointes-tdp/'
  }
];

// Only a brand-new database gets the sample questions (as Set 1). Existing data is never touched.
function seedQuestions() {
  if (!one('SELECT 1 FROM questions LIMIT 1')) {
    QUESTIONS.forEach((q, i) => {
      run(`INSERT INTO questions(id, set_id, num, topic, question_text, answer_key, source_url, credit, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?)`, i + 1, 1, i + 1, q.topic, q.question_text, q.answer_key, q.source_url, LITFL_CREDIT, nowIso());
    });
  }
  ensureSlugs();
}

module.exports = { seedQuestions, QUESTIONS };
