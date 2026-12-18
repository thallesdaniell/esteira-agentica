'use strict';

/**
 * Parsers puros: recebem a saída das ferramentas e devolvem
 * { status, value, display, errors } sem efeitos colaterais.
 * status: pass | fail | warn | error (ferramenta não produziu saída válida).
 */

function toolError(message) {
  return { status: 'error', value: null, display: 'ferramenta falhou', errors: [message] };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** G1: saída TAP do node --test. Critério: 100% dos testes passando. */
function parseNodeTestTap(stdout) {
  const num = (key) => {
    const m = stdout.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tests = num('tests');
  const pass = num('pass');
  const fail = num('fail');
  if (tests === null || pass === null || fail === null) return toolError('saída TAP sem resumo (# tests/# pass/# fail)');
  const errors = stdout
    .split('\n')
    .filter((l) => /^\s*not ok \d+/.test(l))
    .map((l) => l.trim().replace(/^not ok \d+ - /, 'not ok - '));
  const pct = tests === 0 ? 0 : (pass / tests) * 100;
  const ok = tests > 0 && fail === 0 && pass === tests;
  return {
    status: ok ? 'pass' : 'fail',
    value: Number(pct.toFixed(2)),
    display: `${pass}/${tests} testes passando`,
    errors: ok ? [] : errors.length ? errors : [`${fail} teste(s) falhando`],
  };
}

/** G3: tabela de cobertura do node --test (TAP). Critério: linhas >= threshold. */
function parseNodeCoverage(stdout, threshold = 80) {
  const m = stdout.match(/^# all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/m);
  if (!m) return toolError('relatório de cobertura não encontrado');
  const lines = Number(m[1]);
  const ok = lines >= threshold;
  return {
    status: ok ? 'pass' : 'fail',
    value: lines,
    display: `linhas ${lines}% (branches ${m[2]}%, funções ${m[3]}%)`,
    errors: ok ? [] : [`cobertura de linhas ${lines}% abaixo de ${threshold}%`],
  };
}

/** G2: eslint --format json. Critério: zero erros. */
function parseEslint(stdout) {
  const data = safeJson(stdout);
  if (!Array.isArray(data)) return toolError('eslint não produziu JSON');
  let errors = 0;
  let warnings = 0;
  const msgs = [];
  for (const file of data) {
    errors += file.errorCount;
    warnings += file.warningCount;
    for (const m of file.messages) {
      if (m.severity === 2) msgs.push(`${file.filePath}:${m.line}:${m.column} ${m.ruleId || 'fatal'} ${m.message}`);
    }
  }
  return {
    status: errors === 0 ? 'pass' : 'fail',
    value: errors,
    display: `${errors} erro(s), ${warnings} aviso(s)`,
    errors: msgs,
  };
}

/** G4: semgrep --json. Critério: zero achados com severidade ERROR. */
function parseSemgrep(stdout) {
  const data = safeJson(stdout);
  if (!data || !Array.isArray(data.results)) return toolError('semgrep não produziu JSON');
  const bySeverity = { ERROR: 0, WARNING: 0, INFO: 0 };
  const msgs = [];
  for (const r of data.results) {
    const sev = (r.extra && r.extra.severity) || 'INFO';
    bySeverity[sev] = (bySeverity[sev] || 0) + 1;
    if (sev === 'ERROR') msgs.push(`${r.check_id} ${r.path}:${r.start && r.start.line}`);
  }
  return {
    status: bySeverity.ERROR === 0 ? 'pass' : 'fail',
    value: bySeverity.ERROR,
    display: `${bySeverity.ERROR} ERROR, ${bySeverity.WARNING} WARNING, ${bySeverity.INFO} INFO`,
    errors: msgs,
  };
}

/** G5: npm audit --json. Critério: zero vulnerabilidades high/critical. */
function parseNpmAudit(stdout) {
  const data = safeJson(stdout);
  const v = data && data.metadata && data.metadata.vulnerabilities;
  if (!v) return toolError('npm audit não produziu JSON com metadata');
  const high = (v.high || 0) + (v.critical || 0);
  const msgs = [];
  for (const [name, info] of Object.entries(data.vulnerabilities || {})) {
    if (info.severity === 'high' || info.severity === 'critical') msgs.push(`${name} ${info.severity}`);
  }
  return {
    status: high === 0 ? 'pass' : 'fail',
    value: high,
    display: `${v.critical || 0} critical, ${v.high || 0} high, ${v.moderate || 0} moderate, ${v.low || 0} low`,
    errors: msgs,
  };
}

/** G6: relatório JSON do gitleaks. Critério: zero achados. */
function parseGitleaks(reportText) {
  const data = safeJson(reportText);
  if (!Array.isArray(data)) return toolError('gitleaks não produziu relatório JSON');
  const msgs = data.map((f) => `${f.RuleID} ${f.File}`);
  return {
    status: data.length === 0 ? 'pass' : 'fail',
    value: data.length,
    display: `${data.length} segredo(s) encontrado(s)`,
    errors: msgs,
  };
}

/** G7 (parte 1): kubeconform -output json. */
function parseKubeconform(stdout) {
  const data = safeJson(stdout);
  if (!data || !data.summary) return toolError('kubeconform não produziu JSON');
  const s = data.summary;
  const bad = (s.invalid || 0) + (s.errors || 0);
  const msgs = (data.resources || [])
    .filter((r) => r.status !== 'statusValid' && r.status !== 'statusSkipped')
    .map((r) => `${r.kind || '?'} ${r.name || '?'} ${r.filename}: ${r.msg}`);
  return {
    status: bad === 0 ? 'pass' : 'fail',
    value: bad,
    display: `${s.valid || 0} recurso(s) válido(s), ${bad} inválido(s), ${s.skipped || 0} ignorado(s)`,
    errors: msgs,
  };
}

/** G7 (parte 2): conftest test -o json. */
function parseConftest(stdout) {
  const data = safeJson(stdout);
  if (!Array.isArray(data)) return toolError('conftest não produziu JSON');
  const msgs = [];
  for (const file of data) {
    for (const f of file.failures || []) msgs.push(`${file.filename}: ${f.msg}`);
  }
  return { status: msgs.length === 0 ? 'pass' : 'fail', value: msgs.length, display: `${msgs.length} violação(ões) de política`, errors: msgs };
}

/** G7 (parte 3): conftest verify (testes unitários da própria política). */
function parseConftestVerify(stdout, code) {
  const m = stdout.match(/(\d+) tests?, (\d+) passed, \d+ warnings?, (\d+) failures?/);
  if (!m) return toolError('conftest verify sem resumo');
  const failed = Number(m[3]);
  const ok = code === 0 && failed === 0;
  return {
    status: ok ? 'pass' : 'fail',
    value: failed,
    display: `${m[2]}/${m[1]} testes da política passando`,
    errors: ok ? [] : stdout.split('\n').filter((l) => /FAIL/.test(l)).map((l) => l.trim()),
  };
}

/** G8: trivy image --format json (já filtrado por severidade e --ignore-unfixed). */
function parseTrivy(stdout) {
  const data = safeJson(stdout);
  if (!data || !('Results' in data)) return toolError('trivy não produziu JSON');
  const counts = { CRITICAL: 0, HIGH: 0 };
  const msgs = [];
  for (const r of data.Results || []) {
    for (const v of r.Vulnerabilities || []) {
      if (!v.FixedVersion) continue; // critério: só vulnerabilidades com correção disponível
      if (v.Severity in counts) {
        counts[v.Severity]++;
        msgs.push(`${v.VulnerabilityID} ${v.PkgName} ${v.Severity}`);
      }
    }
  }
  const total = counts.CRITICAL + counts.HIGH;
  return {
    status: total === 0 ? 'pass' : 'fail',
    value: total,
    display: `${counts.CRITICAL} CRITICAL, ${counts.HIGH} HIGH com correção disponível`,
    errors: msgs,
  };
}

/** W1: SBOM SPDX gerado pelo syft. Só avisa. */
function parseSbom(sbomText) {
  const data = safeJson(sbomText);
  if (!data || !Array.isArray(data.packages)) {
    return { status: 'warn', value: 0, display: 'SBOM não gerado', errors: ['SBOM ausente ou inválido'] };
  }
  return { status: 'pass', value: data.packages.length, display: `${data.packages.length} pacotes no SBOM`, errors: [] };
}

/**
 * W2: tamanho descomprimido da imagem. Recebe a saída de
 * `docker history --human=false --format {{.Size}}` (bytes por camada) e soma.
 * Só avisa acima de limitMb.
 */
function parseImageSize(stdout, limitMb = 150) {
  const lines = String(stdout).trim().split(/\s+/).filter(Boolean);
  const bytes = lines.length && lines.every((l) => /^\d+$/.test(l)) ? lines.reduce((n, l) => n + Number(l), 0) : NaN;
  if (!Number.isFinite(bytes) || bytes <= 0) return { status: 'warn', value: null, display: 'tamanho desconhecido', errors: ['não foi possível medir a imagem'] };
  const mb = Number((bytes / 1024 / 1024).toFixed(1));
  const ok = mb <= limitMb;
  return {
    status: ok ? 'pass' : 'warn',
    value: mb,
    display: `${mb} MB`,
    errors: ok ? [] : [`imagem com ${mb} MB acima de ${limitMb} MB`],
  };
}

module.exports = {
  parseNodeTestTap,
  parseNodeCoverage,
  parseEslint,
  parseSemgrep,
  parseNpmAudit,
  parseGitleaks,
  parseKubeconform,
  parseConftest,
  parseConftestVerify,
  parseTrivy,
  parseSbom,
  parseImageSize,
  safeJson,
};
