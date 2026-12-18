# Catálogo de gates determinísticos

Na Entrega 1 só gates determinísticos decidem se o deploy sai: mesma entrada, mesmo veredito, sem IA.
Este arquivo é o catálogo humano. O catálogo executável fica em
[`scripts/gates-catalog.js`](../scripts/gates-catalog.js). Os dois mudam juntos, e mudar um **critério**
exige aprovação do dono (CODEOWNERS).

## Onde fica o ponto de bloqueio

O repositório é **privado numa conta gratuita**. Tentamos configurar branch protection e rulesets
pela API e o GitHub recusou nos dois casos:

```
PUT  /repos/thallesdaniell/esteira-agentica/branches/main/protection
POST /repos/thallesdaniell/esteira-agentica/rulesets
-> 403 "Upgrade to GitHub Pro or make this repository public to enable this feature."
```

Consequência: o GitHub não impede o merge de um PR vermelho, nem um push direto na `main`.
Por isso o bloqueio real fica no **workflow de release** ([`release.yml`](../.github/workflows/release.yml)):

1. A cada push na `main` ele roda **de novo** G1 a G7 (o mesmo workflow reutilizável
   [`gates.yml`](../.github/workflows/gates.yml) do PR), constrói a imagem e roda G8.
2. Só se **todos** os bloqueantes passarem a imagem vai para o GHCR e o job `promote` commita o
   novo tag em `deploy/rollout.yaml`.
3. O Argo CD só aplica o que está em `deploy/`. Sem esse commit, nada muda no cluster, mesmo que
   código quebrado tenha chegado à `main`.
4. G9 (análise do canary) é o último bloqueio, já dentro do cluster.

O workflow de PR ([`pr.yml`](../.github/workflows/pr.yml)) roda os mesmos gates e deixa a evidência
visível no PR (um commit status por gate, comentário e job summary). Ele sinaliza, mas não impede o
merge. Quem faz o bloqueio é o release.

Limitações que continuam valendo enquanto o plano não muda:
- Quem tem permissão de escrita pode editar `deploy/` direto na `main` e o Argo CD aplica (só G7 no
  próximo PR e G9 no cluster pegariam). O CODEOWNERS marca `deploy/`, `.github/` e `policy/` como
  áreas sensíveis, mas sem branch protection a revisão é só sugerida, não obrigatória.
- Quem tem escrita também pode editar o próprio `release.yml`. A mitigação fica para um plano pago
  (rulesets e environments com aprovação) ou para tornar o repositório público.

## Resumo

| Gate | O que verifica | Tipo | Onde roda | Critério de aprovação | Ferramenta | Evidência |
|---|---|---|---|---|---|---|
| G1 | Build e testes | bloqueia | PR + release | 100% dos testes `node --test` passando (e pelo menos 1) | `node --test` (TAP) | `G1.json`, `G1.log` |
| G2 | Lint | bloqueia | PR + release | eslint com zero erros | eslint 10 (flat config) | `G2.json`, `G2.log` |
| G3 | Cobertura | bloqueia | PR + release | linhas >= 80% em `src/` e `scripts/lib/` | cobertura nativa do Node (`--experimental-test-coverage`) | `G3.json`, `G3.log` |
| G4 | SAST | bloqueia | PR + release | zero achados de severidade ERROR | Semgrep, regras `p/javascript` | `G4.json`, `G4.log` |
| G5 | Dependências | bloqueia | PR + release | `npm audit --audit-level=high` sem high/critical | npm audit | `G5.json`, `G5.log` |
| G6 | Segredos | bloqueia | PR + release | zero achados | gitleaks (histórico do commit avaliado + árvore) | `G6.json`, `G6.log`, `gitleaks-*.json` (redigidos) |
| G7 | Manifests e política | bloqueia | PR + release | kubeconform `-strict` válido **e** conftest sem violação (limits de CPU e memória, `runAsNonRoot`, imagem sem `latest`) | kubeconform + conftest/OPA (`policy/`) | `G7.json`, `G7.log` |
| G8 | Scan da imagem | bloqueia | release | zero vulnerabilidades CRITICAL ou HIGH **com correção disponível** | Trivy (`--ignore-unfixed`) | `G8.json`, `G8.log` |
| G9 | Análise do canary | bloqueia | deploy | taxa de erro <= 5% e `/healthz` OK em cada passo (20%, 50%, 100%) | Argo Rollouts AnalysisTemplate + Prometheus | `G9.json`, `analysisruns.json`, GitHub Deployment |
| W1 | SBOM | avisa | release | SBOM SPDX gerado e anexado ao GitHub Release `sandbox-<sha7>` | syft | `W1.json`, `sbom.spdx.json` |
| W2 | Tamanho da imagem | avisa | release | imagem <= 150 MB descomprimida | `docker history` (soma das camadas) | `W2.json` |
| W3 | Licenças | avisa | PR + release | toda dependência do `package-lock.json` com licença da lista permitida | `scripts/lib/licenses.js` | `W3.json` |

"Avisa" quer dizer que o gate gera evidência e aparece como `warn` (aviso no job e status com prefixo
`[aviso]`), mas nunca bloqueia. Se a **ferramenta** de um gate bloqueante falhar (sem rede, saída
inválida), o status é `error`, e `error` também bloqueia: na dúvida, o gate não libera.

## Detalhe por gate

### G1. Build e testes (bloqueia no PR e no release)
- **Verifica**: a suíte `test/**/*.test.js` (app e scripts da esteira).
- **Critério**: `# fail 0` e `# pass == # tests`, com `# tests > 0`.
- **Ferramenta**: `node --test --test-reporter=tap`.
- **Valor medido**: % de testes passando. Os erros são as linhas `not ok`.

### G2. Lint (bloqueia no PR e no release)
- **Verifica**: todo `.js` do repositório com `eslint.config.js` (recommended, mais `eqeqeq`, `no-var`, `prefer-const`).
- **Critério**: soma de `errorCount` = 0. Avisos não bloqueiam.
- **Ferramenta**: `eslint . --format json`.

### G3. Cobertura (bloqueia no PR e no release)
- **Verifica**: cobertura de linhas de `src/**` e `scripts/lib/**`, onde fica a lógica testável
  (normalização, parsers, DORA, análise). Os CLIs finos que só chamam rede, git ou kubectl ficam fora.
- **Critério**: `all files` (linhas) >= 80%.
- **Ferramenta**: cobertura nativa do Node 22 (sem c8/nyc). O teste `test/scripts/all-files.test.js`
  carrega todo arquivo dessas pastas, para que um módulo sem teste apareça como não coberto em vez de sumir do relatório.

### G4. SAST (bloqueia no PR e no release)
- **Verifica**: código JavaScript com as regras do registry `p/javascript`.
- **Critério**: zero resultados com `extra.severity == "ERROR"`. WARNING e INFO aparecem na evidência, mas não bloqueiam.
- **Ferramenta**: `semgrep scan --config p/javascript --json --metrics=off`.

### G5. Dependências (bloqueia no PR e no release)
- **Verifica**: árvore completa do `package-lock.json`, incluindo devDependencies.
- **Critério**: `metadata.vulnerabilities.high + critical == 0`.
- **Ferramenta**: `npm audit --audit-level=high --json`.

### G6. Segredos (bloqueia no PR e no release)
- **Verifica**: todo o histórico do commit avaliado (`gitleaks git --log-opts=HEAD`, com `fetch-depth: 0`)
  e a árvore de trabalho (`gitleaks dir`). No PR, HEAD é o merge do PR com a `main`. No release, é a `main`.
- **Critério**: zero achados nos dois passos.
- **Ferramenta**: gitleaks com `--redact`. O segredo nunca aparece no log nem no JSON.
- Para um falso positivo, use `.gitleaksignore` com o fingerprint. É uma mudança revisável no PR.
- **Lição registrada**: na primeira versão o passo de histórico rodava sem `--log-opts`, e o gitleaks
  usa `git log --all`. Como o checkout com `fetch-depth: 0` traz todos os branches, o segredo de
  exemplo do PR de demonstração (aberto, sem merge) bloqueou o release da `main`
  ([run 50202536609](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50202536609)).
  O gate falhou fechado, que é o comportamento certo para um bloqueante, mas o escopo estava errado. O
  critério não mudou ("zero achados"); mudou só o que é varrido: o histórico do commit que vai para
  produção.

### G7. Manifests e política (bloqueia no PR e no release)
- **Verifica**: `deploy/` e `argocd/`.
- **Critério**:
  1. `kubeconform -strict` sem recurso inválido. Os CRDs do Argo (Rollout, AnalysisTemplate,
     Application) usam os schemas do CRDs-catalog.
  2. `conftest verify`: os testes da própria política (`policy/*_test.rego`) passam.
  3. `conftest test deploy/` sem nenhum `deny`. A política [`policy/workloads.rego`](../policy/workloads.rego)
     exige, em todo Deployment, StatefulSet, DaemonSet, Rollout e Job: `resources.limits.cpu` e
     `resources.limits.memory` em todo container; `runAsNonRoot: true` (no pod ou no container, sem
     override para false); imagem com tag explícita diferente de `latest` (sem tag conta como latest). A
     imagem do próprio app precisa ter como tag o SHA completo do commit (40 caracteres hexadecimais).

### G8. Scan da imagem (bloqueia no release, antes do commit em `deploy/`)
- **Verifica**: a imagem recém-construída (`ghcr.io/thallesdaniell/esteira-agentica:<sha>`), antes do push.
- **Critério**: zero vulnerabilidades CRITICAL ou HIGH com versão corrigida disponível. As sem
  correção não bloqueiam, porque o time não teria como agir.
- **Ferramenta**: `trivy image --severity CRITICAL,HIGH --ignore-unfixed`.
- Se falhar, a imagem não vai para o GHCR e `deploy/` não muda.

### G9. Análise do canary (bloqueia no deploy)
- **Verifica**: os pods canary durante o rollout `20% -> pausa 10s -> análise -> 50% -> pausa 10s -> análise -> 100% -> análise`.
- **Critério** ([`deploy/analysis-template.yaml`](../deploy/analysis-template.yaml)), em cada análise
  (3 medições a cada 10s, `failureLimit: 0`):
  - `error-rate`: `sum(rate(http_errors_total{hash do canary}[30s])) / sum(rate(http_requests_total{hash do canary}[30s])) <= 0.05`;
  - `healthz`: `GET http://web-canary/healthz` responde `{"status":"ok"}`.
- **Falha**: o Argo Rollouts aborta o rollout, zera o canary e mantém 100% do tráfego na versão
  estável (rollback automático). O e2e confirma o rollback e registra o GitHub Deployment como
  `failure` com descrição `rollback: ...`.
- **Evidência**: `G9.json` (erro máximo medido e cada medição por passo), `analysisruns.json`,
  `rollout-final.yaml` (artifact `gates-report-deploy`), o status do Deployment e uma linha em `learning-data`.

### W1, W2, W3 (só avisam)
- **W1 SBOM**: `syft scan <imagem> -o spdx-json`. O arquivo é anexado ao GitHub Release `sandbox-<sha7>` e ao artifact.
- **W2 Tamanho**: soma dos tamanhos **descomprimidos** das camadas (`docker history --human=false`).
  É o espaço que a imagem ocupa no nó. Mede igual em qualquer image store; `docker image inspect .Size`
  variava: o runner do Actions reportava 53 MB (camadas comprimidas) e o Docker Desktop com o
  containerd store, 192 MB (comprimidas + descomprimidas). Mais de 150 MB vira aviso.
- **W3 Licenças**: lê as licenças do `package-lock.json`. Lista permitida: MIT, ISC, Apache-2.0,
  BSD-2-Clause, BSD-3-Clause, 0BSD, BlueOak-1.0.0, CC0-1.0, CC-BY-4.0, Python-2.0 e Unlicense.
  Expressões `OR` e `AND` são avaliadas.

## Evidência

Cada gate grava `gates-report/<gate>.json` no schema documentado em
[`docs/evidence-schema.md`](evidence-schema.md), além do log bruto `gates-report/<gate>.log`. Em todo run:
- artifact `gates-report-pr`, `gates-report-release`, `gates-report-image` ou `gates-report-deploy`;
- job summary com a tabela de gates;
- no PR, um comentário único (atualizado a cada push) e um commit status `gate/<Gx> <nome>` por gate;
- uma linha por gate no branch `learning-data` ([`docs/learning-data.md`](learning-data.md)).

## Ajustes de ferramenta em relação ao pedido original

| Item | Pedido | Usado | Motivo |
|---|---|---|---|
| G3 | "cobertura" (sem ferramenta) | cobertura nativa do Node 22 | evita dependência extra (c8/nyc) |
| G5 | npm audit (ou Trivy fs) | npm audit | o pedido permite; o lockfile já é a fonte |
| W2 | (sem ferramenta) | `docker history` em vez de `docker image inspect` | medida estável entre image stores (ver W2 acima) |
| W3 | (sem ferramenta) | `scripts/lib/licenses.js` (lê o lockfile v3) | zero dependências; o lockfile traz a licença de cada pacote |
| Imagem base | distroless ou alpine | alpine 3.23 com só o binário do node, **sem busybox** | a distroless `nodejs22-debian12` tinha 1 CRITICAL e 7 HIGH corrigíveis (libssl3, libc6) e não passaria no G8. O alpine com busybox tinha 3 HIGH corrigíveis ainda sem pacote publicado. Remover o busybox (o app não usa shell) zerou os achados |

Nenhum critério foi alterado.
