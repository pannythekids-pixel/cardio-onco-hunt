'use strict';
// Unit tests for multiple-choice grading:  node test/mcq.test.js
const assert = require('node:assert/strict');
const { parseKey, keyText, parseChoice, grade } = require('../lib/mcq');

assert.deepEqual(parseKey('2'), ['2']);
assert.deepEqual(parseKey('3, 2'), ['2', '3']);
assert.deepEqual(parseKey(['4', '1', '4']), ['1', '4']);
assert.deepEqual(parseKey('0,5,9,x'), []);
assert.deepEqual(parseKey(''), []);
assert.equal(keyText('3 1'), '1,3');

for (const ok of ['1', '2', '3', '4', ' 4 ']) assert.equal(parseChoice(ok), ok.trim());
for (const bad of ['', '0', '5', '12', 'a', '1,2', '2.', null, undefined]) assert.equal(parseChoice(bad), null, String(bad));

assert.equal(grade('', '2'), null, 'no key → left for a judge');
assert.equal(grade('2', '2').grade, 'correct');
assert.equal(grade('2', '3').grade, 'incorrect');
assert.equal(grade('2,3', '3').grade, 'correct', 'several accepted answers');
assert.equal(grade('2', 'x').grade, 'incorrect');
assert.match(grade('2', '4').note, /chose 4, correct 2/);

console.log('  mcq: all tests passed ✔');
