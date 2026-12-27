'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { APP_IMAGE_REPO, PLACEHOLDER_DIGEST, digestRef, pinImages, verifyGateReports, verifyPackage, promotionRecord } = require('../../scripts/lib/promote');

const D1 = `sha256:${'a'.repeat(64)}`;
const SHA = 'c'.repeat(40);
const PKG = `sha256:${'d'.repeat(64)}`;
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
  const lg = `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:${'c'.repeat(64)}`;
  const withLoadgen = pinImages(`${yaml}\n  image: ${lg}\n`, ref, { allowed: [lg] });
  assert.equal(withLoadgen.count, 2, 'a imagem do loadgen não é trocada');
  assert.deepEqual(withLoadgen.stray, []);
  assert.ok(withLoadgen.text.includes(lg));
  assert.deepEqual(pinImages(`  image: ${lg}\n`, ref).stray, [lg], 'sem allowed a imagem do loadgen é estranha');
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

test('verifyGateReports: G10 é obrigatório e precisa PASSAR (skip não vale desde a correção 5), nunca fail', () => {
  const noG10 = verifyGateReports(allPass().filter((r) => r.gate !== 'G10'), { sha: SHA, runId: 7 });
  assert.deepEqual(noG10.errors, ['G10: relatório ausente']);
  // revalidação 4: d91e2d5 (só código do app) teve G10 skip e foi promovido
  const skip = verifyGateReports(allPass().map((r) => (r.gate === 'G10' ? { ...r, status: 'skip' } : r)), { sha: SHA, runId: 7 });
  assert.equal(skip.ok, false);
  assert.match(skip.errors.join(), /G10: status skip \(bloqueante\)/);
  const fail = verifyGateReports(allPass().map((r) => (r.gate === 'G10' ? { ...r, status: 'fail' } : r)), { sha: SHA, runId: 7 });
  assert.match(fail.errors.join(), /G10: status fail \(bloqueante\)/);
  // G7 skip também bloqueia
  const g7skip = verifyGateReports(allPass().map((r) => (r.gate === 'G7' ? { ...r, status: 'skip' } : r)), { sha: SHA, runId: 7 });
  assert.match(g7skip.errors.join(), /G7: status skip/);
});

test('promotionRecord liga código, imagem, run e promoção anterior', () => {
  const rec = promotionRecord({ sourceCommit: SHA, digest: D1, runId: '7', runUrl: 'u', previousDeployCommit: 'p', gates: { G1: 'pass' }, packageSha256: PKG, promotedAt: new Date('2026-12-18T00:00:00Z') });
  assert.deepEqual(rec, {
    schema_version: '1.1',
    environment: 'sandbox',
    package_sha256: PKG,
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

// correção 4: o promote grava o MESMO pacote que o G7 validou e o G10 testou
test('verifyPackage: aceita só o pacote com o checksum registrado pelo G7 (e pelo G10) deste run', () => {
  const rendered = { commit: SHA, sha256: PKG, files: [], errors: [] };
  const g7 = { origin: 'reports/release', data: { commit: SHA, sha256: PKG } };
  const g10 = { origin: 'reports/g10', data: { commit: SHA, sha256: PKG } };
  assert.equal(verifyPackage(rendered, [g7, g10], { sha: SHA, required: ['reports/release'] }).ok, true);
  // G10 testou outro pacote
  const other = verifyPackage(rendered, [g7, { ...g10, data: { commit: SHA, sha256: `sha256:${'e'.repeat(64)}` } }], { sha: SHA, required: ['reports/release'] });
  assert.equal(other.ok, false);
  assert.match(other.errors.join(), /reports\/g10: pacote sha256:e+ diferente do renderizado agora/);
  // sem o registro do G7: recusa (falha fechada)
  assert.match(verifyPackage(rendered, [g10], { sha: SHA, required: ['reports/release'] }).errors.join(), /reports\/release: package.json ausente/);
  // registro de outro commit
  assert.match(verifyPackage(rendered, [{ ...g7, data: { commit: 'x', sha256: PKG } }], { sha: SHA, required: ['reports/release'] }).errors.join(), /pacote do commit x/);
  // árvore fora da lista branca (deploy/Kustomization): recusa mesmo com checksum igual
  assert.match(verifyPackage({ ...rendered, errors: ['deploy/Kustomization: arquivo fora da lista branca'] }, [g7], { sha: SHA, required: ['reports/release'] }).errors.join(), /Kustomization/);
  assert.throws(() => verifyPackage(rendered, [g7], { sha: SHA }), /required/);
});
