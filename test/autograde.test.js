'use strict';
const assert = require('node:assert/strict');
const { grade, parseRules } = require('../lib/autograde');

function check(rules, cases) {
  for (const [ans, want] of cases) {
    const r = grade(rules, ans);
    const got = r ? (r.grade || 'review') : 'none';
    assert.equal(got, want, `rules ${JSON.stringify(rules)} · “${ans}” → expected ${want}, got ${got} (${r && r.note})`);
  }
}

// --- the AFL example: first diagnosis decides ---
check('must : AFL\nnever : AF', [
  ['AFL 1:1', 'correct'],
  ['AFL น่าจะ 1:1', 'correct'],
  ['AFL', 'correct'],
  ['afl', 'correct'],
  ['A-FL', 'correct'],
  ['A.F.L.', 'correct'],
  ['AFl with 2:1 block', 'correct'],
  ['atrial flutter', 'correct'],            // synonym
  ['Atrial flutter 2:1', 'correct'],
  ['Rhythm: AFL', 'correct'],               // prefix words allowed
  ['Dx AFL with 2:1 block', 'correct'],
  ['น่าจะเป็น AFL', 'correct'],
  ['ECG shows AFL', 'correct'],
  ['AFL ddx AF', 'correct'],                // main first, differential after
  ['AF', 'incorrect'],
  ['atrial fibrillation', 'incorrect'],     // synonym of the never term
  ['SVT', 'incorrect'],
  ['', 'incorrect'],
  ['AF ddx AFL ddx SVT', 'review'],         // wrong one first
  ['atrial fibrillation or atrial flutter', 'review'],
  ['I think it is probably AFL', 'review'], // main diagnosis not at the start
  ['narrow complex tachycardia rate 150 regular, AFL', 'review'],
  ['atrial fluter', 'review'],              // near spelling
]);

// a listed wrong diagnosis written first always goes to a judge
check('must: AFL\nnever: AF | SVT', [
  ['SVT ddx AFL', 'review'],                // listed wrong diagnosis first
  ['AFL ddx SVT', 'correct'],
]);

// --- main diagnosis + extra detail ---
check('must: VT | ventricular tachycardia\nmust: negative concordance | concordant negative\nnever: SVT | supraventricular', [
  ['VT, negative concordance', 'correct'],
  ['vt with NEGATIVE concordance.', 'correct'],
  ['Ventricular tachycardia — negative-concordance (ARVC)', 'correct'],
  ['V-tach, negative concordance', 'correct'], // synonym of VT
  ['VT', 'review'],                          // detail missing → judge
  ['negative concordance', 'review'],
  ['ventricular tachycardai, negative concordance', 'review'],
  ['SVT with aberrancy, negative concordance', 'incorrect'],
  ['NSVT negative concordance', 'review'],  // "VT" must not match inside "NSVT"
  ['atrial fibrillation', 'incorrect'],
]);

// Thai rules and answers
check('must: หัวใจเต้นเร็ว | VT', [
  ['คิดว่าเป็นหัวใจเต้นเร็วชนิด ventricular', 'correct'],
  ['น่าจะเป็น หัวใจเต้นเร็ว', 'correct'],
  ['ไม่แน่ใจ ขอคิดก่อน นะ แต่คงเป็น หัวใจเต้นเร็ว', 'review'], // 4 words before → judge
]);
// short abbreviations never get typo-matching ("AF" vs "AV")
check('must: AF', [['AV block', 'incorrect']]);
// "ST-elevation" keeps its words
check('must: STEMI', [['ST-elevation MI inferior', 'correct'], ['inferior STEMI', 'correct']]);
// no rules / broken rules → no auto grade
assert.equal(grade('', 'anything'), null);
assert.equal(grade('VT only', 'VT'), null);
assert.equal(parseRules('must: a\nfoo\nnever:').errors.length, 2);
console.log('  autograde unit tests passed ✔');
