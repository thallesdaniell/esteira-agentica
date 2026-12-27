'use strict';

// Release 51967336186 (merge do PR 36): um "re-run failed jobs" deixou dois artifacts
// gates-report-release no run (tentativa 1 com G7 fail por rede, tentativa 2 pass) e o
// promote baixou o da tentativa 1. Agora cada artifact de evidência tem nome único por
// tentativa (run_attempt) e quem consome lê o nome do output do job que produziu o
// resultado usado (needs.<job>.outputs.report_artifact), nunca um nome fixo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const gates = read('gates.yml');
const release = read('release.yml');

// blocos "- uses: actions/<upload|download>-artifact" com o bloco with: seguinte
function artifactSteps(text, kind) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    if (!l.includes(`actions/${kind}-artifact@`)) return;
    const indent = l.search(/\S/);
    const block = [l];
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent - 2 && !/^\s*- /.test(lines[j])); j++) block.push(lines[j]);
    out.push(block.join('\n'));
  });
  return out;
}

// artifacts da base de eventos (NDJSON pendente, docs/events.md) não são evidência dos gates
const isEvents = (b) => /events-pending/.test(b);
const evidence = (text, kind) => artifactSteps(text, kind).filter((b) => !isEvents(b));

test('release-artifacts: gates.yml publica gates-report-<stage>-a<run_attempt> e expõe o nome como output', () => {
  assert.match(gates, /run: echo "name=gates-report-\$\{GATE_STAGE\}-a\$\{GITHUB_RUN_ATTEMPT\}" >> "\$GITHUB_OUTPUT"/);
  const up = evidence(gates, 'upload');
  assert.equal(up.length, 1);
  assert.match(up[0], /name: \$\{\{ steps\.report\.outputs\.name \}\}/);
  assert.match(gates, /outputs:\n\s+report_artifact: \$\{\{ steps\.report\.outputs\.name \}\}/);
  assert.match(gates, /report_artifact:\n\s+description: .*\n\s+value: \$\{\{ jobs\.gates\.outputs\.report_artifact \}\}/);
});

test('release-artifacts: todo upload de gates-report no release tem nome por tentativa', () => {
  const up = evidence(release, 'upload');
  assert.equal(up.length, 2, 'imagem e G10');
  for (const b of up) assert.match(b, /name: \$\{\{ steps\.report\.outputs\.name \}\}/);
  for (const k of ['image', 'g10']) assert.match(release, new RegExp(`echo "name=gates-report-${k}-a\\$\\{GITHUB_RUN_ATTEMPT\\}" >> "\\$GITHUB_OUTPUT"`), k);
  assert.ok(!/name: gates-report-[a-z0-9]+\s*$/m.test(release), 'nenhum nome fixo de gates-report');
});

test('release-artifacts: promote e learning baixam só o artifact de needs.<job>.outputs.report_artifact', () => {
  const down = evidence(release, 'download');
  assert.equal(down.length, 9, '3 no promote, 3 no learning e 3 no events');
  for (const b of down) {
    assert.match(b, /name: \$\{\{ needs\.(gates|image|g10)\.outputs\.report_artifact \}\}/, b);
    assert.ok(!/pattern:/.test(b), 'sem pattern (pegaria todas as tentativas)');
  }
  for (const job of ['gates', 'image', 'g10']) {
    assert.equal(down.filter((b) => b.includes(`needs.${job}.outputs.report_artifact`)).length, 3, job);
  }
  // os jobs que produzem os artifacts expõem o nome
  assert.match(release, /report_artifact: \$\{\{ steps\.report\.outputs\.name \}\}[^]*report_artifact: \$\{\{ steps\.report\.outputs\.name \}\}/);
  assert.match(release, /REPORT_DIRS: reports\/release reports\/image reports\/g10/);
  assert.match(release, /for d in reports\/release reports\/image reports\/g10; do/);
  // o NDJSON pendente da base de eventos só entra por pattern events-pending-*
  for (const b of artifactSteps(release, 'download').filter(isEvents)) assert.match(b, /pattern: events-pending-\*/);
});
