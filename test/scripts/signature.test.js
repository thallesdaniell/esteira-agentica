'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMessage, errorSignature } = require('../../scripts/lib/signature');

test('remove números de linha e coluna', () => {
  assert.equal(
    normalizeMessage('src/app.js:12:5 no-unused-vars x is unused'),
    normalizeMessage('src/app.js:98:1 no-unused-vars x is unused'),
  );
  assert.equal(normalizeMessage('Error at line 42, column 7: boom'), normalizeMessage('Error at line 3, column 1: boom'));
  assert.equal(normalizeMessage('boom (10:2)'), 'boom');
});

test('remove caminhos temporários e do runner', () => {
  const a = '/home/runner/work/esteira-agentica/esteira-agentica/src/app.js: falhou';
  const b = '/tmp/build-123abc/src/app.js: falhou';
  const c = '/private/var/folders/xy/abc123/T/tmp-999/src/app.js: falhou';
  const d = 'C:\\Users\\dev\\AppData\\Local\\Temp\\job42\\src/app.js: falhou';
  const n = normalizeMessage(a);
  assert.equal(n, 'src/app.js: falhou');
  assert.equal(normalizeMessage(b), n);
  assert.equal(normalizeMessage(c), n);
  assert.equal(normalizeMessage(d), n);
});

test('remove o diretório de trabalho informado em roots', () => {
  assert.equal(normalizeMessage('/srv/ci/repo/src/x.js:1 erro', { roots: ['/srv/ci/repo'] }), 'src/x.js erro');
});

test('remove timestamps, durações, uuids e hashes, mas mantém IDs de CVE e regras', () => {
  const a = '2026-12-17T10:00:00Z CVE-2024-12345 em lodash (took 120ms) run 3f2a9c1e-1111-2222-3333-444455556666 commit 0123456789abcdef0123';
  const b = '2027-01-01T23:59:59.123Z CVE-2024-12345 em lodash (took 7 s) run aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee commit fedcba9876543210fedc';
  assert.equal(normalizeMessage(a), normalizeMessage(b));
  assert.match(normalizeMessage(a), /cve-2024-12345/);
  assert.notEqual(errorSignature('CVE-2024-12345 lodash'), errorSignature('CVE-2024-99999 lodash'));
});

test('ordem das linhas e espaços não mudam a assinatura', () => {
  assert.equal(errorSignature(['b  erro', 'a erro']), errorSignature('a erro\n\n  B erro  '));
});

test('assinatura é hex de 16 caracteres e null sem erro', () => {
  assert.match(errorSignature('qualquer coisa'), /^[0-9a-f]{16}$/);
  assert.equal(errorSignature(''), null);
  assert.equal(errorSignature(null), null);
  assert.equal(errorSignature([]), null);
});

test('mensagens diferentes geram assinaturas diferentes', () => {
  assert.notEqual(errorSignature('eslint no-unused-vars'), errorSignature('eslint eqeqeq'));
});
