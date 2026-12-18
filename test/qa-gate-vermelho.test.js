'use strict';
// QA (Jaquin): arquivo temporário para provar que G2 (lint) bloqueia. Será revertido.
const test = require('node:test');
const assert = require('node:assert/strict');

const variavelNaoUsada = 42;

test('qa: teste trivial que passa', () => {
  assert.equal(1 + 1, 2);
});
