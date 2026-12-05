'use strict';
// Multiple-choice grading. Every question shows 4 choices inside its image;
// players tap 1, 2, 3 or 4. The admin sets the correct choice (or several, e.g. "2,3"
// when a question turns out to have two defensible answers).

const CHOICES = ['1', '2', '3', '4'];

// "2", "2,3", "3 2", ["2","3"] → ['2','3'] (sorted, unique, only 1–4)
function parseKey(v) {
  const parts = Array.isArray(v) ? v : String(v ?? '').split(/[^0-9]+/);
  return [...new Set(parts.map(s => String(s).trim()).filter(s => CHOICES.includes(s)))].sort();
}
const keyText = v => parseKey(v).join(',');

// A player's answer is valid only if it is exactly one of 1–4.
function parseChoice(v) {
  const s = String(v ?? '').trim();
  return CHOICES.includes(s) ? s : null;
}

// → null when the question has no correct choice yet (left for a judge)
function grade(key, answer) {
  const k = parseKey(key);
  if (!k.length) return null;
  const a = parseChoice(answer);
  return k.includes(a)
    ? { grade: 'correct', note: `auto: chose ${a}` }
    : { grade: 'incorrect', note: `auto: chose ${a ?? '?'}, correct ${k.join(' or ')}` };
}

module.exports = { CHOICES, parseKey, keyText, parseChoice, grade };
