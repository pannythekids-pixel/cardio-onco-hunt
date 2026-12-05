'use strict';
// Rule-based auto-grading (not AI): the admin writes simple rules per ECG.
//
//   must: AFL                          ← first must line = the main diagnosis
//   must: 2:1 | 2 to 1                 ← further must lines = extra details (anywhere in the answer)
//   never: AF | SVT                    ← wrong diagnoses
//
// Players are told: "Put your main diagnosis first — you may add differentials after it."
// So the FIRST diagnosis the player wrote decides:
//
//   main diagnosis within the first words (≤ LEAD words before it), no wrong diagnosis before it,
//   and every extra detail present                                      → correct (1)
//      e.g. "AFL 1:1", "AFL น่าจะ 1:1", "Rhythm: AFL", "AFL ddx AF"
//   a wrong diagnosis written before the main one, or the main one far
//   from the start, or an extra detail missing, or a near spelling      → left for a judge
//      e.g. "AF ddx AFL ddx SVT", "SVT or AFL", "atrial fluter"
//   main diagnosis not written at all (only wrong ones, or nothing)     → incorrect (0)
//      e.g. "AF", "SVT"
//
// Matching ignores case, spacing and punctuation; letters split by dots/dashes are joined
// (A-FL, A.F.L. → AFL). Latin terms match whole words only ("VT" never matches inside "SVT").
// Thai terms match anywhere. Common ECG abbreviations and their full names are treated as the
// same term (AFL = atrial flutter), so the admin only has to write one of them.

const LEAD = 3; // words allowed before the main diagnosis ("Rhythm:", "Dx", "น่าจะเป็น", "ECG shows")
const THAI = /[฀-๿]/;

// Groups of interchangeable names. Any one of them in a rule accepts all of them.
const SYNONYMS = [
  ['afl', 'atrial flutter', 'a flutter', 'aflutter'],
  ['af', 'atrial fibrillation', 'afib', 'a fib'],
  ['vt', 'ventricular tachycardia', 'v tach', 'vtach'],
  ['vf', 'ventricular fibrillation', 'vfib', 'v fib'],
  ['svt', 'supraventricular tachycardia'],
  ['avnrt', 'av nodal reentrant tachycardia', 'av nodal re entrant tachycardia', 'atrioventricular nodal reentrant tachycardia', 'atrioventricular nodal re entrant tachycardia'],
  ['avrt', 'av reentrant tachycardia', 'atrioventricular reentrant tachycardia', 'atrioventricular re entrant tachycardia'],
  ['mat', 'multifocal atrial tachycardia'],
  ['wpw', 'wolff parkinson white', 'pre excitation', 'preexcitation'],
  ['chb', 'complete heart block', 'complete av block', 'third degree av block', '3rd degree av block', '3rd degree avb', 'third degree heart block', '3rd degree heart block'],
  ['mobitz 1', 'mobitz i', 'mobitz type 1', 'mobitz type i', 'wenckebach', 'second degree av block type 1', '2nd degree av block type 1'],
  ['mobitz 2', 'mobitz ii', 'mobitz type 2', 'mobitz type ii', 'second degree av block type 2', '2nd degree av block type 2'],
  ['1st degree av block', 'first degree av block', '1st degree avb', 'first degree avb'],
  ['lbbb', 'left bundle branch block'],
  ['rbbb', 'right bundle branch block'],
  ['lafb', 'left anterior fascicular block', 'lahb', 'left anterior hemiblock'],
  ['lpfb', 'left posterior fascicular block', 'lphb', 'left posterior hemiblock'],
  ['stemi', 'st elevation myocardial infarction', 'st elevation mi'],
  ['nstemi', 'non st elevation myocardial infarction', 'non st elevation mi'],
  ['omi', 'occlusion myocardial infarction', 'occlusion mi'],
  ['lvh', 'left ventricular hypertrophy'],
  ['rvh', 'right ventricular hypertrophy'],
  ['tdp', 'torsades de pointes', 'torsade de pointes', 'torsades', 'torsade'],
  ['arvc', 'arvd', 'arrhythmogenic right ventricular cardiomyopathy', 'arrhythmogenic right ventricular dysplasia', 'arrhythmogenic cardiomyopathy'],
  ['hcm', 'hocm', 'hypertrophic cardiomyopathy', 'hypertrophic obstructive cardiomyopathy'],
  ['pe', 'pulmonary embolism'],
  ['pac', 'premature atrial complex', 'premature atrial contraction', 'apc'],
  ['pvc', 'premature ventricular complex', 'premature ventricular contraction', 'vpc'],
  ['aivr', 'accelerated idioventricular rhythm'],
  ['hyperkalemia', 'hyperkalaemia', 'hyper k'],
  ['hypokalemia', 'hypokalaemia', 'hypo k'],
];

function normalize(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    // join letters split by dots or dashes when every piece is 1–2 letters: A-FL, A.F.L. → afl
    // (longer pieces stay separate, so "ST-elevation" and "AF-RVR" keep their words)
    .replace(/\b[a-z]{1,2}(?:[.\-][a-z]{1,2})+\b\.?/g, m => m.replace(/[.\-]/g, ''))
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SYN = new Map();
for (const group of SYNONYMS) {
  const g = group.map(normalize);
  for (const t of g) SYN.set(t, g);
}
// a rule alternative plus every synonym of it
function expand(alts) {
  const out = new Map();
  for (const a of alts) {
    out.set(a.norm, a.raw);
    for (const s of SYN.get(a.norm) || []) if (!out.has(s)) out.set(s, a.raw);
  }
  return [...out.entries()].map(([norm, raw]) => ({ norm, raw }));
}

function parseRules(text) {
  const must = [], never = [], errors = [];
  String(text ?? '').split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^(must|never)\s*:\s*(.*)$/i.exec(line);
    if (!m) { errors.push(`Line ${i + 1}: start with "must:" or "never:"`); return; }
    const alts = m[2].split('|').map(a => ({ raw: a.trim(), norm: normalize(a) })).filter(a => a.norm);
    if (!alts.length) { errors.push(`Line ${i + 1}: no words after "${m[1]}:"`); return; }
    (m[1].toLowerCase() === 'must' ? must : never).push(expand(alts));
  });
  return { must, never, errors, active: must.length > 0 };
}

// Damerau-Levenshtein distance, stopping early once it is clearly above `max`
function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

// Where does `term` first appear? Returns { kind: 'exact'|'near', pos: word index } or null.
function findTerm(words, term) {
  if (THAI.test(term)) {
    // Thai has no spaces between words: search the answer with spaces removed,
    // then convert the character offset back to a word number
    const joined = words.join(''), t = term.replace(/ /g, '');
    const at = joined.indexOf(t);
    if (at < 0) return null;
    let chars = 0;
    for (let i = 0; i < words.length; i++) { chars += words[i].length; if (chars > at) return { kind: 'exact', pos: i }; }
    return { kind: 'exact', pos: words.length - 1 };
  }
  const tw = term.split(' ');
  for (let i = 0; i + tw.length <= words.length; i++) {
    if (tw.every((w, k) => words[i + k] === w)) return { kind: 'exact', pos: i };
  }
  // near: one typo per term of 6+ letters (two for 12+); short abbreviations must be exact
  const letters = term.replace(/ /g, '').length;
  if (letters < 6) return null;
  const allowed = letters >= 12 ? 2 : 1;
  for (let i = 0; i + tw.length <= words.length; i++) {
    if (editDistance(words.slice(i, i + tw.length).join(' '), term, allowed) <= allowed) return { kind: 'near', pos: i };
  }
  return null;
}
// earliest exact match and earliest near match among a line's alternatives
function findLine(words, alts) {
  let exact = null, near = null;
  for (const a of alts) {
    const f = findTerm(words, a.norm);
    if (!f) continue;
    if (f.kind === 'exact' && (!exact || f.pos < exact.pos)) exact = { ...f, raw: a.raw };
    if (f.kind === 'near' && (!near || f.pos < near.pos)) near = { ...f, raw: a.raw };
  }
  return { exact, near };
}

function grade(rulesText, answer) {
  const rules = typeof rulesText === 'string' ? parseRules(rulesText) : rulesText;
  if (!rules.active || rules.errors.length) return null; // no usable rules → manual grading only
  const norm = normalize(answer);
  const words = norm ? norm.split(' ') : [];
  const mainName = rules.must[0][0].raw;

  const main = findLine(words, rules.must[0]);
  let wrong = null; // earliest wrong diagnosis
  for (const alts of rules.never) {
    const f = findLine(words, alts).exact;
    if (f && (!wrong || f.pos < wrong.pos)) wrong = f;
  }
  const extras = rules.must.slice(1).map(alts => ({ name: alts[0].raw, ...findLine(words, alts) }));

  if (!main.exact) {
    if (main.near) return { grade: null, note: `needs review: near spelling of “${mainName}”` };
    if (wrong) return { grade: 'incorrect', note: `auto: “${wrong.raw}” without “${mainName}”` };
    if (extras.some(e => e.exact || e.near)) return { grade: null, note: `needs review: “${mainName}” missing, details present` };
    return { grade: 'incorrect', note: `auto: “${mainName}” not found` };
  }
  if (wrong && wrong.pos < main.exact.pos) {
    return { grade: null, note: `needs review: “${wrong.raw}” is written before “${mainName}”` };
  }
  if (main.exact.pos > LEAD) {
    return { grade: null, note: `needs review: “${mainName}” is not at the start (word ${main.exact.pos + 1})` };
  }
  const missing = extras.filter(e => !e.exact);
  if (missing.length) {
    return { grade: null, note: `needs review: ${missing.map(e => (e.near ? 'near spelling of ' : 'missing ') + `“${e.name}”`).join('; ')}` };
  }
  return { grade: 'correct', note: `auto: “${mainName}” first${extras.length ? ' + all details' : ''}` };
}

module.exports = { parseRules, grade, normalize, editDistance, LEAD, SYNONYMS };
