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

Consequência: o GitHub não impede o merge de um PR vermelho, nem um push direto na `main` ou em
qualquer outro branch. Por isso o cluster **não lê a `main`**.

### Por que mudou (reprovação do teste 5 da Entrega 1)

Na primeira versão o Argo CD lia `deploy/` direto da `main` e o release só controlava a linha
`image:`. O QA fez merge na `main` de um commit com gates vermelhos (G2 lint e G7 Rollout sem
`limits`): o release bloqueou a imagem
([run 50267247369](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50267247369)),
mas o Argo CD sincronizou o `deploy/` sem limits mesmo assim
([run 50267294814](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50267294814)).
Qualquer mudança em `deploy/`, `argocd/` ou no AnalysisTemplate entrava sem passar pelos gates.

### Como é agora: branch de ambiente promovido só pelo release, com commit assinado

```mermaid
flowchart LR
  main[(main)] --> rel["release.yml"]
  rel --> g17["G1-G7"]
  g17 -->|verde| img["build + G8<br/>push GHCR só se G8 passar<br/>(digest)"]
  img --> prom["promote<br/>confere ref, ancestral da main,<br/>G1-G8 do SHA neste run;<br/>copia deploy/ do SHA, fixa o digest,<br/>commit ASSINADO (GPG)"]
  prom --> env[(env/sandbox)]
  env --> argo["Argo CD<br/>AppProject sandbox<br/>signatureKeys = chave do release"]
  push["push direto<br/>(sem assinatura)"] -.-> env
  argo -->|assinado pelo release| sync["sincroniza"]
  argo -.->|sem assinatura ou outra chave| recusa["ComparisonError GIT/GPG:<br/>não sincroniza"]
```

1. O Argo CD segue o branch **`env/sandbox`** ([`argocd/application.yaml`](../argocd/application.yaml)),
   no AppProject `sandbox` ([`argocd/project.yaml`](../argocd/project.yaml)), que tem `signatureKeys`
   com o keyID da chave do release. O Argo CD só sincroniza uma revisão cujo commit esteja assinado
   por essa chave; o resto aparece como `ComparisonError: GIT/GPG: Failed verifying revision <sha> ... unsigned`
   e o cluster continua na última promoção válida. Isso vale também para push direto em `env/sandbox`.
2. A chave **pública** está em [`argocd/release-signing-key.asc`](../argocd/release-signing-key.asc).
   O [`bootstrap.sh`](../scripts/bootstrap.sh) a carrega no `argocd-gpg-keys-cm` (o repo server importa
   para o keyring dele), registra o AppProject e confere que o keyID do arquivo é o do AppProject.
   A chave **privada** existe só no secret `RELEASE_GPG_PRIVATE_KEY` do repositório: foi gerada fora do
   repositório, cadastrada com `gh secret set` e o arquivo local foi apagado.
3. Só o job `promote` do [`release.yml`](../.github/workflows/release.yml) escreve em `env/sandbox`
   ([`scripts/promote.sh`](../scripts/promote.sh)). Antes de assinar ele confere, e qualquer falha
   aborta sem escrever nada:
   - o run é da `main` (`github.ref == refs/heads/main`; o release não tem mais `workflow_dispatch`);
   - `git merge-base --is-ancestor <sha> origin/main`;
   - os relatórios `G1`-`G8` (`gates-report-release` e `gates-report-image`) são **desse SHA e deste run**
     e todos passaram ([`scripts/lib/promote.js`](../scripts/lib/promote.js), `verifyGateReports`);
   - o SHA não é mais antigo que o código já promovido (re-run de um release velho não faz downgrade;
     para voltar versão, revert na `main`);
   - a chave do secret é a mesma da chave pública versionada.

   Depois copia `deploy/` **daquele SHA** (não da ponta da `main`), troca a imagem do app pelo digest
   que o job de imagem publicou, grava `promotion.json` (código, imagem, gates, run, promoção anterior)
   e cria o commit com `git commit-tree -S` em cima do `env/sandbox` atual. O próprio job verifica a
   assinatura (`git verify-commit`) antes do push.
4. A imagem só é publicada depois dos gates: o job `imagem + G8` tem `needs: gates` (G1-G7). Build,
   G8, W1 e W2 rodam na imagem local; o push para o GHCR só acontece com G8 verde. O digest que o
   registry devolve é o que o promote escreve. G7 só aceita a imagem
   `ghcr.io/thallesdaniell/esteira-agentica` **por digest** (`@sha256:`), então nenhum manifest pode
   apontar para outra imagem ou para uma tag mutável. Na `main`, `deploy/` usa o digest placeholder
   (64 zeros); só o promote coloca o digest real.
5. G9 (análise do canary) continua sendo o último bloqueio, já dentro do cluster.

`argocd/` (Application e AppProject) **não** é sincronizado pelo Argo CD: só `deploy/` de
`env/sandbox` é. Mudar a confiança (a chave ou o branch) exige rodar o `bootstrap.sh` de novo, com
acesso de administrador ao cluster. O AppProject também restringe o destino ao namespace `sandbox` e
não permite recursos de escopo de cluster vindos do Git.

O workflow de PR ([`pr.yml`](../.github/workflows/pr.yml)) roda os mesmos gates e deixa a evidência
visível no PR (um commit status por gate, comentário e job summary). Ele sinaliza, mas não impede o
merge. Quem bloqueia é o release (para publicar) e o Argo CD (para aplicar).

### Testes que provam o bloqueio

- **Commit sem assinatura em `env/sandbox`** (obrigatório, no e2e): `e2e-cluster` com
  `scenario: unsigned`. Com o Argo CD sincronizado na promoção assinada, o teste faz push direto de um
  commit sem assinatura no `env/sandbox` (Rollout sem `limits`, o manifest do QA), força o refresh e
  exige, por 60 s depois de o Argo CD enxergar o commit: o erro de verificação GPG nas condições da
  Application, o último sync aplicado ainda na promoção assinada e os `limits` ainda no Rollout do
  cluster. Depois devolve o branch ao commit assinado (`--force-with-lease`). Evidência:
  `unsigned.json` e `unsigned-application-status.yaml` no artifact `gates-report-deploy`.
  Run: [50277969876](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50277969876).
- **Merge na `main` com manifest reprovado** (o cenário do QA, PR #8): G7 falha no release, o job de
  imagem nem roda, o promote é pulado e `env/sandbox` não muda
  ([release 50278772444](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50278772444)). Apontar o e2e direto para o SHA ruim da `main`
  (o segundo passo do QA) também não aplica nada: o Argo CD recusa a revisão
  (`signed with key not in keyring`; o merge é assinado pelo GitHub, não pelo release)
  ([e2e 50280546340](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50280546340)).

### Risco residual (conta gratuita) e recomendação para a empresa

Sem branch protection nem environments protegidos, **quem tem escrita no repositório ainda pode**:
- editar o `release.yml` (ou criar outro workflow) num branch qualquer e ler o secret
  `RELEASE_GPG_PRIVATE_KEY` num run desse branch; com a chave, assinar um commit e fazer push em
  `env/sandbox`. Secrets de repositório ficam disponíveis para qualquer workflow que roda no próprio
  repositório (só PRs de fork ficam sem eles);
- fazer push direto em `env/sandbox` (sem a chave isso **não** sincroniza, como o teste acima prova).

A assinatura fecha o caminho "merge/push na `main` chega ao cluster" e o caminho "push direto no
branch de ambiente", mas não protege contra um colaborador com escrita que decida extrair a chave.
Na empresa (GitHub Team/Enterprise), a recomendação é:
1. **GitHub Environment `sandbox` protegido** com a chave privada como secret **do environment**
   (não do repositório): o job `promote` declara `environment: sandbox` e só ele recebe a chave;
2. **deployment branch restrito à `main`** nesse environment: um workflow editado em outro branch não
   consegue entrar no environment, logo não lê a chave;
3. **revisor obrigatório** no environment (aprovação humana antes do promote) e branch protection /
   ruleset na `main` (PR com gates verdes obrigatórios, CODEOWNERS para `.github/`, `deploy/`,
   `policy/`, `argocd/`) e em `env/sandbox` (só o app/bot do release pode fazer push);
4. preferir uma chave em KMS/HSM ou assinatura keyless (Sigstore/gitsign com OIDC do workflow) no lugar
   de uma chave privada guardada como secret, e rotacionar a chave (trocar o keyID no AppProject).

## Resumo

| Gate | O que verifica | Tipo | Onde roda | Critério de aprovação | Ferramenta | Evidência |
|---|---|---|---|---|---|---|
| G1 | Build e testes | bloqueia | PR + release | 100% dos testes `node --test` passando (e pelo menos 1) | `node --test` (TAP) | `G1.json`, `G1.log` |
| G2 | Lint | bloqueia | PR + release | eslint com zero erros | eslint 10 (flat config) | `G2.json`, `G2.log` |
| G3 | Cobertura | bloqueia | PR + release | linhas >= 80% em `src/` e `scripts/lib/` | cobertura nativa do Node (`--experimental-test-coverage`) | `G3.json`, `G3.log` |
| G4 | SAST | bloqueia | PR + release | zero achados de severidade ERROR | Semgrep, regras `p/javascript` | `G4.json`, `G4.log` |
| G5 | Dependências | bloqueia | PR + release | `npm audit --audit-level=high` sem high/critical | npm audit | `G5.json`, `G5.log` |
| G6 | Segredos | bloqueia | PR + release | zero achados | gitleaks (histórico do commit avaliado + árvore) | `G6.json`, `G6.log`, `gitleaks-*.json` (redigidos) |
| G7 | Manifests e política | bloqueia | PR + release | kubeconform `-strict` válido **e** conftest sem violação (limits de CPU e memória, `runAsNonRoot`, imagem só `ghcr.io/thallesdaniell/esteira-agentica@sha256:<digest>`) | kubeconform + conftest/OPA (`policy/`) | `G7.json`, `G7.log` |
| G8 | Scan da imagem | bloqueia | release (depois de G1-G7 verdes) | zero vulnerabilidades CRITICAL ou HIGH **com correção disponível** | Trivy (`--ignore-unfixed`) | `G8.json`, `G8.log` |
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
     exige, em todo Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Rollout, Job e CronJob (containers
     e initContainers): `resources.limits.cpu` e `resources.limits.memory`; `runAsNonRoot: true` (no pod ou
     no container, sem override para false); e imagem **só** `ghcr.io/thallesdaniell/esteira-agentica`
     referenciada por digest (`@sha256:` + 64 hex). Tag (inclusive `latest` ou o SHA do commit), tag +
     digest ou outro repositório: reprovado. Por isso o gerador de carga (`deploy/loadgen.yaml`) roda
     `src/loadgen.js` na mesma imagem do app, em vez de `curlimages/curl`.
- **Mudança de critério (correção da Entrega 1)**: antes a imagem do app precisava de tag = SHA completo
  e outras imagens podiam usar qualquer tag diferente de `latest`. Tag é mutável e não prova que a
  imagem que roda é a que passou no G8; o digest prova. Mudança pedida pela arquitetura (item 3).

### G8. Scan da imagem (bloqueia no release, depois de G1-G7 e antes do push)
- **Verifica**: a imagem recém-construída (`ghcr.io/thallesdaniell/esteira-agentica:<sha>`), antes do push.
  O job só começa com G1-G7 verdes (`needs: gates`).
- **Critério**: zero vulnerabilidades CRITICAL ou HIGH com versão corrigida disponível. As sem
  correção não bloqueiam, porque o time não teria como agir.
- **Ferramenta**: `trivy image --severity CRITICAL,HIGH --ignore-unfixed`.
- Se falhar, a imagem não vai para o GHCR e `env/sandbox` não muda. Se passar, o job publica, lê o
  digest que o registry guardou (`docker buildx imagetools inspect`) e o promote escreve esse digest.

### G9. Análise do canary (bloqueia no deploy)
- **Verifica**: os pods canary durante o rollout `20% -> pausa 10s -> análise -> 50% -> pausa 10s -> análise -> 100% -> análise`.
- **Critério** ([`deploy/analysis-template.yaml`](../deploy/analysis-template.yaml)), em cada análise
  (3 medições a cada 10s, `failureLimit: 0`):
  - `error-rate`: `sum(rate(http_errors_total{hash do canary}[30s])) / sum(rate(http_requests_total{hash do canary}[30s])) <= 0.05`;
  - `healthz`: `GET http://web-canary/healthz` responde `{"status":"ok"}`.
- **Falha**: o Argo Rollouts aborta o rollout, zera o canary e mantém 100% do tráfego na versão
  estável (rollback automático). O e2e confirma o rollback e registra o GitHub Deployment como
  `failure` com descrição `rollback G9 aborted_at=<ISO> restored_at=<ISO> (...)`: `aborted_at` é o
  `status.abortedAt` do Rollout e `restored_at` é quando o status do Rollout e dos ReplicaSets mostra a
  versão estável com todas as réplicas prontas e o canary zerado (consulta a cada 2 s). Esses horários
  alimentam o tempo de restauração (DORA) e vão para o `learning-data`.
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

## O e2e simula o auto-sync num kind efêmero

O [`e2e-cluster.yml`](../.github/workflows/e2e-cluster.yml) cria um cluster kind **novo em cada job**
(o runner do Actions não guarda estado). Num cluster assim não existe "o Argo CD já estava
acompanhando o branch quando o promote fez push": o `scripts/e2e.sh` sobe o Argo CD sincronizado na
promoção anterior (versão estável) e então troca o `targetRevision` da Application para `env/sandbox`,
que já contém o commit novo do promote. O que acontece depois (verificação GPG, sync, canary, análise,
rollback) é o comportamento real do Argo CD e do Argo Rollouts; só o gatilho é simulado.

Num **cluster persistente** o Argo CD fica em `env/sandbox` e sincroniza sozinho (a cada 30 s,
`timeout.reconciliation`) quando o promote faz push. Passo a passo para ter um local está no
[README](../README.md#cluster-persistente-local-auto-sync-de-verdade).

## Ajustes de ferramenta em relação ao pedido original

| Item | Pedido | Usado | Motivo |
|---|---|---|---|
| G3 | "cobertura" (sem ferramenta) | cobertura nativa do Node 22 | evita dependência extra (c8/nyc) |
| G5 | npm audit (ou Trivy fs) | npm audit | o pedido permite; o lockfile já é a fonte |
| W2 | (sem ferramenta) | `docker history` em vez de `docker image inspect` | medida estável entre image stores (ver W2 acima) |
| W3 | (sem ferramenta) | `scripts/lib/licenses.js` (lê o lockfile v3) | zero dependências; o lockfile traz a licença de cada pacote |
| Gerador de carga | `curlimages/curl` | `src/loadgen.js` na imagem do app, uma conexão TCP por requisição | G7 agora só aceita a imagem do app por digest. Com keep-alive (o `fetch` do Node) o kube-proxy prende as conexões nos pods antigos e o canary quase não recebia tráfego: no teste local a análise mediu 0% de erro com `FAULT_RATE=0.6` a 20% e 50%. Com `agent: false` voltou a reprovar na primeira análise (60%) |
| `restored_at` | "conclusão do rollback registrada pelo Argo Rollouts" | `status.abortedAt` do Rollout + consulta a cada 2 s do status do Rollout/ReplicaSets | os eventos Kubernetes do Rollout (ScalingReplicaSet) seriam a fonte natural, mas o filtro anti-spam do client-go descarta eventos depois de ~25 por objeto e, no teste local, os eventos de scale do rollback não apareceram. Precisão: 2 s |
| Assinatura do incidente simulado | (não pedido) | chave GPG **efêmera**, gerada no job e confiável só naquele kind | a chave do release só assina promoções aprovadas em G1-G8; o cenário `incident` publica um commit com `FAULT_RATE` alto, que nunca passaria por promoção |
| Imagem base | distroless ou alpine | alpine 3.23 com só o binário do node, **sem busybox** | a distroless `nodejs22-debian12` tinha 1 CRITICAL e 7 HIGH corrigíveis (libssl3, libc6) e não passaria no G8. O alpine com busybox tinha 3 HIGH corrigíveis ainda sem pacote publicado. Remover o busybox (o app não usa shell) zerou os achados |

O único critério alterado foi o do G7 (imagem só por digest), por decisão de arquitetura (correção da
Entrega 1). Os demais não mudaram.
