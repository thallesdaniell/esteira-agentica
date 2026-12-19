'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { APP_IMAGE_REPO, PLACEHOLDER_DIGEST, digestRef, pinImages, verifyGateReports, promotionRecord } = require('../../scripts/lib/promote');

const D1 = `sha256:${'a'.repeat(64)}`;
const SHA = 'c'.repeat(40);
const rep = (gate, status, extra = {}) => ({ gate, status, blocking: gate.startsWith('G'), context: { commit: SHA, run_id: 7 }, ...extra });
const allPass = () => ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G10'].map((g) => rep(g, 'pass')).concat([rep('W1', 'warn'), rep('W3', 'pass')]);

test('digestRef aceita só sha256 de 64 hex e recusa o placeholder', () => {
  assert.equal(digestRef(D1), `${APP_IMAGE_REPO}@${D1}`);
  assert.throws(() => digestRef('sha256:abc'), /inválido/);
  assert.throws(() => digestRef('latest'), /inválido/);
  assert.throws(() => digestRef(PLACEHOLDER_DIGEST), /placeholder/);
});

test('pinImages troca placeholder e digest antigo e aponta linhas estranhas', () => {
  const ref = digestRef(D1);
  const yaml = [
    `  image: ${APP_IMAGE_REPO}@${PLACEHOLDER_DIGEST}`,
    `  - image: "${APP_IMAGE_REPO}@sha256:${'b'.repeat(64)}"`,
    '  name: web',
  ].join('\n');
  const r = pinImages(yaml, ref);
  assert.equal(r.count, 2);
  assert.deepEqual(r.stray, []);
  assert.equal(r.text.split(ref).length, 3);
  const bad = pinImages('  image: curlimages/curl:8.11.1\n', ref);
  assert.deepEqual(bad.stray, ['curlimages/curl:8.11.1']);
  assert.equal(bad.count, 0);
});

test('verifyGateReports exige G1-G8 aprovados, do mesmo SHA e do mesmo run', () => {
  assert.equal(verifyGateReports(allPass(), { sha: SHA, runId: 7 }).ok, true);
  const missing = verifyGateReports(allPass().filter((r) => r.gate !== 'G8'), { sha: SHA, runId: 7 });
  assert.deepEqual(missing.errors, ['G8: relatório ausente']);
  const failed = verifyGateReports(allPass().map((r) => (r.gate === 'G7' ? { ...r, status: 'fail' } : r)), { sha: SHA, runId: 7 });
  assert.match(failed.errors.join(), /G7: status fail/);
  const err = verifyGateReports(allPass().map((r) => (r.gate === 'G4' ? { ...r, status: 'error' } : r)), { sha: SHA });
  assert.equal(err.ok, false);
  const other = verifyGateReports(allPass().map((r) => (r.gate === 'G1' ? { ...r, context: { commit: 'd'.repeat(40), run_id: 7 } } : r)), { sha: SHA, runId: 7 });
  assert.match(other.errors[0], /G1: avaliou o commit d+/);
  const otherRun = verifyGateReports(allPass(), { sha: SHA, runId: 8 });
  assert.equal(otherRun.errors.length, 11);
  const dup = verifyGateReports([...allPass(), rep('G2', 'fail')], { sha: SHA, runId: 7 });
  assert.match(dup.errors.join(), /G2: relatórios conflitantes/);
  assert.equal(verifyGateReports(allPass(), { sha: SHA, runId: 7 }).gates.W1, 'warn');
});

test('verifyGateReports: G10 é obrigatório, pode vir skip (diff sem configuração), nunca fail', () => {
  const noG10 = verifyGateReports(allPass().filter((r) => r.gate !== 'G10'), { sha: SHA, runId: 7 });
  assert.deepEqual(noG10.errors, ['G10: relatório ausente']);
  const skip = verifyGateReports(allPass().map((r) => (r.gate === 'G10' ? { ...r, status: 'skip' } : r)), { sha: SHA, runId: 7 });
  assert.equal(skip.ok, true);
  const fail = verifyGateReports(allPass().map((r) => (r.gate === 'G10' ? { ...r, status: 'fail' } : r)), { sha: SHA, runId: 7 });
  assert.match(fail.errors.join(), /G10: status fail \(bloqueante\)/);
  // skip só vale para o G10: G7 skip continua bloqueando
  const g7skip = verifyGateReports(allPass().map((r) => (r.gate === 'G7' ? { ...r, status: 'skip' } : r)), { sha: SHA, runId: 7 });
  assert.match(g7skip.errors.join(), /G7: status skip/);
});

test('promotionRecord liga código, imagem, run e promoção anterior', () => {
  const rec = promotionRecord({ sourceCommit: SHA, digest: D1, runId: '7', runUrl: 'u', previousDeployCommit: 'p', gates: { G1: 'pass' }, promotedAt: new Date('2026-12-18T00:00:00Z') });
  assert.deepEqual(rec, {
    schema_version: '1.0',
    environment: 'sandbox',
    source_commit: SHA,
    image: `${APP_IMAGE_REPO}@${D1}`,
    digest: D1,
    gates: { G1: 'pass' },
    run_id: 7,
    run_url: 'u',
    previous_deploy_commit: 'p',
    promoted_at: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(promotionRecord({ sourceCommit: SHA, digest: D1 }).run_id, null);
});
