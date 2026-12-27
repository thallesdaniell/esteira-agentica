'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const p = require('./lib/parsers');
const { checkLockfileLicenses } = require('./lib/licenses');
const g9c = require('./lib/g9-canonical');
const render = require('./lib/render');
const yamlStrict = require('./lib/yaml-strict');
const g10lib = require('./lib/g10');
const perimeter = require('./lib/perimeter');

/**
 * Catálogo executável dos gates. É a fonte única usada pelos workflows de PR
 * e de release e pelo `npm run gates` local. O catálogo humano fica em
 * docs/gates.md; mudar um critério aqui exige mudar lá também.
 *
 * Cada passo (step) roda um comando e o parser transforma a saída em
 * { status, value, display, errors }.
 */

const REPORT_DIR = process.env.GATES_REPORT_DIR || 'gates-report';
const COVERAGE_MIN = 80;
const IMAGE_MAX_MB = 150;
const KUBECONFORM_CRDS =
  'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json';

const TEST_GLOB = 'test/**/*.test.js';
// G7 valida o PACOTE renderizado da árvore do git (scripts/lib/render.js), não o diretório de trabalho
const RENDER_DIR = `${REPORT_DIR}/render`;
const R = (d) => `${RENDER_DIR}/${d}`;
// G10: FAULT_RATE da fase que precisa abortar e custo medido de um run (kind + charts + 3 deploys)
const G10_FAULT_RATE = 0.5;
const G10_COST_MINUTES = 14;

const GATES = {
  G1: {
    name: 'Build e testes',
    stage: 'pr',
    blocking: true,
    criterion: '100% dos testes de node --test passando (e pelo menos 1 teste)',
    tool: 'node --test',
    versionCmd: ['node', '--version'],
    steps: [
      {
        cmd: ['node', '--test', '--test-reporter=tap', TEST_GLOB],
        parse: (r) => p.parseNodeTestTap(r.stdout),
      },
    ],
    unit: '% testes passando',
  },
  G2: {
    name: 'Lint',
    stage: 'pr',
    blocking: true,
    criterion: 'eslint sem nenhum erro',
    tool: 'eslint',
    versionCmd: ['npx', '--no-install', 'eslint', '--version'],
    steps: [
      {
        cmd: ['npx', '--no-install', 'eslint', '.', '--format', 'json'],
        parse: (r) => p.parseEslint(r.stdout),
      },
    ],
    unit: 'erros',
  },
  G3: {
    name: 'Cobertura',
    stage: 'pr',
    blocking: true,
    criterion: `cobertura de linhas >= ${COVERAGE_MIN}% (src/ e scripts/lib/)`,
    tool: 'node --test --experimental-test-coverage',
    versionCmd: ['node', '--version'],
    steps: [
      {
        cmd: [
          'node',
          '--test',
          '--experimental-test-coverage',
          '--test-coverage-include=src/**/*.js',
          '--test-coverage-include=scripts/lib/**/*.js',
          '--test-coverage-include=loadgen/**/*.js',
          '--test-reporter=tap',
          TEST_GLOB,
        ],
        parse: (r) => p.parseNodeCoverage(r.stdout, COVERAGE_MIN),
      },
    ],
    unit: '% linhas',
  },
  G4: {
    name: 'SAST',
    stage: 'pr',
    blocking: true,
    criterion: 'Semgrep (regras p/javascript) com zero achados de severidade ERROR',
    tool: 'semgrep',
    versionCmd: ['semgrep', '--version'],
    steps: [
      {
        cmd: ['semgrep', 'scan', '--config', 'p/javascript', '--json', '--metrics=off', '--quiet', '--disable-version-check'],
        parse: (r) => p.parseSemgrep(r.stdout),
      },
    ],
    unit: 'achados ERROR',
  },
  G5: {
    name: 'Dependências',
    stage: 'pr',
    blocking: true,
    criterion: 'npm audit --audit-level=high sem achados high ou critical',
    tool: 'npm audit',
    versionCmd: ['npm', '--version'],
    steps: [
      {
        cmd: ['npm', 'audit', '--audit-level=high', '--json'],
        parse: (r) => p.parseNpmAudit(r.stdout),
      },
    ],
    unit: 'vulnerabilidades high/critical',
  },
  G6: {
    name: 'Segredos',
    stage: 'pr',
    blocking: true,
    criterion: 'gitleaks sem nenhum achado (todo o histórico do commit avaliado + árvore de trabalho)',
    tool: 'gitleaks',
    versionCmd: ['gitleaks', 'version'],
    steps: [
      {
        label: 'histórico',
        // --log-opts=HEAD: só o histórico alcançável pelo commit avaliado. Sem isso o
        // gitleaks usa `git log --all` e um segredo num PR aberto (não mergeado)
        // bloquearia o release da main (aconteceu: ver docs/gates.md, G6).
        cmd: ['gitleaks', 'git', '--no-banner', '--redact', '--exit-code', '0', '--log-opts=HEAD', '--report-format', 'json', '--report-path', `${REPORT_DIR}/gitleaks-git.json`, '.'],
        parse: () => p.parseGitleaks(readOr(`${REPORT_DIR}/gitleaks-git.json`)),
      },
      {
        label: 'árvore',
        cmd: ['gitleaks', 'dir', '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', `${REPORT_DIR}/gitleaks-dir.json`, '.'],
        parse: () => p.parseGitleaks(readOr(`${REPORT_DIR}/gitleaks-dir.json`)),
      },
    ],
    unit: 'segredos',
  },
  G7: {
    name: 'Manifests e política',
    stage: 'pr',
    blocking: true,
    criterion:
      'passo perímetro (correção 11): todo arquivo da árvore do commit é app livre (lista explícita de scripts/lib/perimeter.js: src/handler.js, src/metrics.js, README.md e docs/*.md listados, e só version/description de package.json e package-lock.json) ou máquina protegida (o resto, inclusive scripts/, test/, policy/, loadgen/, Dockerfile, deploy/, .github/, src/app.js, src/identity.js, src/server.js e qualquer arquivo novo fora da lista livre); o digest da árvore protegida precisa ser igual ao de gates.lock do commit e ao da variável de repositório GATES_LOCK_DIGEST (sempre a main) ou, só no PR de perímetro aprovado, ao de GATES_LOCK_APPROVED (<digest>@<número do PR>@<head sha>, correção 15), que só o dono grava; passo render: o pacote (deploy/ com os 4 manifestos da lista branca, bytes do commit) e argocd/ e cluster/ saem da árvore do git (git ls-tree), com checksum impresso; YAML estrito antes do conftest (chave duplicada em qualquer mapa, âncora, alias, merge <<, tag ou fluxo em várias linhas reprova); lista branca de NOMES: deploy/, argocd/ e cluster/ só com os arquivos de policy/data/g9.json tree_whitelist (qualquer outro arquivo, sem extensão, oculto, em subdiretório, link ou submódulo reprova); kubeconform válido (strict) e conftest/OPA sem violação sobre o pacote: limits de CPU e memória, runAsNonRoot, imagem só ghcr.io/thallesdaniell/esteira-agentica por digest (sha256); integridade por IGUALDADE ESTRITA (lista branca) com o canônico: cada documento de deploy/ igual a policy/data/g9.json (campo livre só a imagem; env igual ao canônico, FAULT_RATE ausente ou "0"; documento sem kind reprova), argocd/ igual a policy/data/argocd.json (AppProject com signatureKeys = chave atual do release; Application com source.directory fixo: recurse false e include = os 4 manifestos) e cluster/ igual a policy/data/cluster.json; Dockerfile do commit (correção 10, 70c85c6): bloco ENV e ARG na lista branca estrita de policy/data/image.json (NODE_ENV fixo em production, PORT 8080, GIT_SHA só do build-arg = "${GIT_SHA}", ARG GIT_SHA sem default no estágio final antes do ENV; variável a mais, a menos, repetida, com outro valor ou fora do estágio final reprova; o piso vale mesmo se image.json mudar junto) e, correção 11 (v19b, 634ab4c), o Dockerfile inteiro igual a policy/data/image.json dockerfile instrução a instrução (só comentários livres), com piso fixo ENTRYPOINT ["/usr/local/bin/node"], CMD ["src/server.js"] em forma exec, USER 10001:10001 e WORKDIR /app no estágio final; contrato de sucesso por rota (loadgen/contract.json, correção 8) igual a policy/data/g9.json contract e acima do piso (/ = 200 exato, application/json, name/version/commit; correção 9: commit casa ^[0-9a-f]{40}$, version casa semver e schema fechado, exatamente name, version e commit; /healthz = 200 com {"status":"ok"}), e fonte de loadgen/ (com o contrato) = loadgen.source_sha256; qualquer campo a mais, a menos ou diferente reprova com o caminho e os dois valores; tabela do G9 em docs/gates.md igual a policy/data/g9.json',
    tool: 'git ls-tree + kubeconform + conftest',
    versionCmd: ['conftest', '--version'],
    steps: [
      {
        // correção 11 (revalidação 10: v18 comentário em scripts/lib/identity.js e v19b CMD
        // trocado no Dockerfile passaram no G7): a máquina dos gates é perímetro. Árvore
        // protegida do commit = gates.lock do commit = variável GATES_LOCK_DIGEST (a main) ou
        // GATES_LOCK_APPROVED = <digest>@<PR>@<head sha>, que só vale nesse head do próprio PR
        // (correção 15; GATE_PR e GATE_COMMIT vêm do evento, e GATE_PR é vazio no release); só o
        // dono grava as duas. PR aberto e em dia com a main: quem confere é o perimeter-guard
        label: 'perímetro (máquina = gates.lock = GATES_LOCK_DIGEST ou GATES_LOCK_APPROVED)',
        fn: () => perimeter.gateResult(perimeter.check({ commit: 'HEAD', lockRaw: perimeter.readLockAt('HEAD'), expected: process.env.GATES_LOCK_DIGEST || '', approved: process.env.GATES_LOCK_APPROVED || '', pr: process.env.GATE_PR || null, head: process.env.GATE_COMMIT })),
      },
      {
        // a ÚNICA leitura de deploy/: o pacote que o G10 aplica e o promote grava (mesmo checksum)
        label: 'render',
        fn: () => renderStep(),
      },
      {
        // correção 5: a fonte do medidor externo (loadgen/) no commit é a do canônico
        label: 'loadgen (fonte = canônico)',
        fn: () => g9c.checkLoadgenSource(JSON.parse(readOr(g9c.DATA_FILE, '{}')).g9, JSON.parse(readOr(path.join(RENDER_DIR, 'package.json'), '{}'))),
      },
      {
        // correção 5: chave YAML duplicada (o conftest fica com o último valor) e
        // construtos fora do subconjunto estrito reprovam ANTES do conftest
        label: 'YAML estrito (chave duplicada)',
        fn: () => yamlStrict.gateResult(yamlStrict.checkDirs([R('deploy'), R('argocd'), R('cluster')])),
      },
      {
        // lista branca de NOMES sobre a árvore do git (não sobre o que o conftest consegue ler)
        label: 'árvore (lista branca de nomes)',
        cmd: ['conftest', 'test', R('tree.json'), '--namespace', 'tree', '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'],
        parse: (r) => p.parseConftest(r.stdout),
      },
      {
        // correção 10 (revalidação 9, 70c85c6: ENV NODE_ENV=development no Dockerfile e o
        // release ficou verde): bloco ENV e ARG do Dockerfile DO COMMIT (git show HEAD:Dockerfile)
        // na lista branca estrita de policy/data/image.json + piso fixo (policy/dockerfile)
        label: 'conftest Dockerfile (contrato da imagem)',
        fn: () => dockerfileStep(),
      },
      {
        // correção 8: o contrato de sucesso por rota (loadgen/contract.json) por igualdade
        // estrita com policy/data/g9.json contract + piso semântico (policy/contract/contract.rego)
        label: 'conftest contrato',
        cmd: ['conftest', 'test', R('loadgen/contract.json'), '--namespace', 'contract', '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'],
        parse: (r) => p.parseConftest(r.stdout),
      },
      {
        label: 'kubeconform',
        cmd: ['kubeconform', '-strict', '-summary', '-output', 'json', '-schema-location', 'default', '-schema-location', KUBECONFORM_CRDS, R('deploy'), R('argocd')],
        parse: (r) => p.parseKubeconform(r.stdout),
      },
      {
        label: 'conftest verify',
        cmd: ['conftest', 'verify', '--policy', 'policy/', '--data', 'policy/data', '--no-color'],
        parse: (r) => p.parseConftestVerify(r.stdout, r.code),
      },
      {
        // um documento por vez: workloads, integridade do G9, FAULT_RATE e argocd/
        label: 'conftest test',
        cmd: ['conftest', 'test', R('deploy'), R('argocd'), '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'],
        parse: (r) => p.parseConftest(r.stdout),
      },
      {
        // o conjunto: AnalysisTemplate, Rollout, AppProject e Application existem uma vez
        label: 'conftest presença',
        cmd: ['conftest', 'test', R('deploy'), R('argocd'), '--combine', '--namespace', 'presence', '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'],
        parse: (r) => p.parseConftest(r.stdout),
      },
      {
        // values dos charts (Prometheus, Argo Rollouts, Argo CD): o conjunto de cluster/
        label: 'conftest cluster',
        cmd: ['conftest', 'test', R('cluster'), '--combine', '--namespace', 'cluster', '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'],
        parse: (r) => p.parseConftest(r.stdout),
      },
      {
        label: 'tabela do G9',
        fn: () => g9c.checkDocs(readOr(g9c.DOCS_FILE), JSON.parse(readOr(g9c.DATA_FILE, '{}')).g9),
      },
    ],
    unit: 'manifests inválidos + violações',
  },
  G8: {
    name: 'Scan da imagem',
    stage: 'release',
    blocking: true,
    needsImage: true,
    criterion: 'Trivy sem vulnerabilidade CRITICAL ou HIGH com correção disponível',
    tool: 'trivy',
    versionCmd: ['trivy', '--version'],
    steps: [
      {
        cmd: (ctx) => ['trivy', 'image', '--quiet', '--severity', 'CRITICAL,HIGH', '--ignore-unfixed', '--format', 'json', '--exit-code', '0', ctx.image],
        parse: (r) => p.parseTrivy(r.stdout),
      },
    ],
    unit: 'vulnerabilidades corrigíveis',
  },
  W1: {
    name: 'SBOM',
    stage: 'release',
    blocking: false,
    needsImage: true,
    criterion: 'SBOM SPDX gerado com syft e anexado ao release (só avisa)',
    tool: 'syft',
    versionCmd: ['syft', 'version'],
    steps: [
      {
        cmd: (ctx) => ['syft', 'scan', ctx.image, '-q', '-o', `spdx-json=${REPORT_DIR}/sbom.spdx.json`],
        parse: () => p.parseSbom(readOr(`${REPORT_DIR}/sbom.spdx.json`)),
      },
    ],
    unit: 'pacotes',
  },
  W2: {
    name: 'Tamanho da imagem',
    stage: 'release',
    blocking: false,
    needsImage: true,
    criterion: `imagem com até ${IMAGE_MAX_MB} MB descomprimida (só avisa)`,
    tool: 'docker history (soma das camadas)',
    versionCmd: ['docker', '--version'],
    steps: [
      {
        cmd: (ctx) => ['docker', 'history', '--human=false', '--format', '{{.Size}}', ctx.image],
        parse: (r) => p.parseImageSize(r.stdout, IMAGE_MAX_MB),
      },
    ],
    unit: 'MB',
  },
  W3: {
    name: 'Licenças',
    stage: 'pr',
    blocking: false,
    criterion: 'todas as dependências (package-lock.json) com licença da lista permitida (só avisa)',
    tool: 'scripts/lib/licenses.js',
    steps: [
      {
        fn: () => checkLockfileLicenses(JSON.parse(readOr('package-lock.json', '{}'))),
      },
    ],
    unit: 'pacotes fora da lista',
  },
  G9: {
    name: 'Análise do canary',
    stage: 'deploy',
    blocking: true,
    criterion: g9c.criterionText(JSON.parse(readOr(g9c.DATA_FILE, '{}')).g9),
    tool: 'Argo Rollouts AnalysisTemplate + Prometheus',
    steps: [], // executado pelo Argo Rollouts no cluster; evidência gerada por scripts/e2e.sh
    unit: 'taxa de erro máxima observada',
  },
  G10: {
    name: 'Prova de comportamento do G9',
    stage: 'release',
    blocking: true,
    costMinutes: G10_COST_MINUTES,
    criterion: `em todo release (correção 5: sem skip, inclusive quando o diff é só código do app), com a imagem candidata: antes do kind (correção 9, 285f4c3), a IDENTIDADE DO BUILD: a imagem candidata responde em GET / commit = SHA do release (github.sha) e version = package.json desse commit (esperado do CI, nunca da imagem), e a mesma imagem com GIT_SHA de outro build e com GIT_SHA=unknown é barrada (teste negativo); depois da fase estável, a mesma identidade num pod do cluster; num kind com a configuração candidata: o canary com FAULT_RATE=${G10_FAULT_RATE} precisa ABORTAR e voltar à versão estável, uma vez com FAULT_STATUS=500, outra com FAULT_STATUS=404 (correção 7: 4xx em rota conhecida é erro do medidor) e outra com FAULT_BODY=empty (correção 8: 200 com corpo fora do contrato é erro do medidor), cada uma num canary próprio, em cada uma com o loadgen (medidor externo) vendo erro acima do limite do G9 e, na medição com mais erro, o app informando pelo menos ${g10lib.MIN_APP_REPORT_RATIO * 100}% do erro visto pelo loadgen; o canary com FAULT_RATE=0 precisa chegar a 100%; e (correção 6) toda série loadgen_* no Prometheus precisa vir do job loadgen e de um pod loadgen-* (série forjada pelo sistema sob teste reprova); senão o promote é pulado e env/sandbox não muda (~${G10_COST_MINUTES} min de Actions por release)`,
    tool: 'kind + Argo Rollouts + Prometheus (scripts/g10.sh)',
    steps: [], // executado por scripts/g10.sh (job g10 do release); evidência G10.json
    unit: 'taxa de erro máxima medida na fase com FAULT_RATE alto',
  },
};

const STAGE_GATES = {
  pr: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'W3'],
  release: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'W3'],
  image: ['G8', 'W1', 'W2'],
  local: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'W3'],
};

/**
 * Passo render do G7: renderiza o pacote do commit avaliado (HEAD do checkout) e
 * grava gates-report/package.json (o promote confere que grava o mesmo checksum).
 * A lista branca de nomes é decidida pelo passo seguinte (OPA sobre tree.json).
 */
function renderStep() {
  try {
    const r = render.renderCommit({ commit: 'HEAD', outDir: RENDER_DIR });
    fs.writeFileSync(path.join(REPORT_DIR, 'package.json'), JSON.stringify(r, null, 2) + '\n');
    const dirty = render.dirtyPaths();
    const line = render.describe(r);
    console.log(`G7 render: ${line}`);
    if (dirty.length) console.log(`G7 render: AVISO: ${dirty.length} mudança(s) não commitada(s) em deploy/, argocd/ ou cluster/ ficam FORA da validação (o G7 valida o commit)`);
    return { status: 'pass', value: 0, display: dirty.length ? `${line}; AVISO: ${dirty.length} mudança(s) não commitada(s) ignorada(s)` : line, errors: [], package: r };
  } catch (err) {
    return { status: 'error', value: null, display: 'render falhou', errors: [err.message] };
  }
}

/**
 * Passo Dockerfile do G7 (correção 10): lê o Dockerfile da árvore do commit avaliado
 * (não o disco) e roda o conftest com o parser de Dockerfile sobre ele.
 */
function dockerfileStep() {
  const out = path.join(RENDER_DIR, 'Dockerfile');
  try {
    fs.mkdirSync(RENDER_DIR, { recursive: true });
    fs.writeFileSync(out, execFileSync('git', ['show', 'HEAD:Dockerfile'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (err) {
    return { status: 'fail', value: 1, display: 'Dockerfile ausente no commit', errors: [`Dockerfile: não lido da árvore do commit (${err.message.split('\n')[0]})`] };
  }
  const r = spawnSync('conftest', ['test', out, '--parser', 'dockerfile', '--namespace', 'dockerfile', '--policy', 'policy/', '--data', 'policy/data', '--output', 'json', '--no-color'], { encoding: 'utf8' });
  if (r.error) return { status: 'error', value: null, display: 'conftest indisponível', errors: [r.error.message] };
  return p.parseConftest(r.stdout);
}

function readOr(file, fallback = '') {
  try {
    return fs.readFileSync(path.resolve(file), 'utf8');
  } catch {
    return fallback;
  }
}

module.exports = { GATES, STAGE_GATES, REPORT_DIR, RENDER_DIR, COVERAGE_MIN, IMAGE_MAX_MB, G10_FAULT_RATE, G10_COST_MINUTES };
