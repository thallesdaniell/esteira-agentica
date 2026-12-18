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
  Esse teste negativo agora termina **verde** quando confirma a recusa: `e2e-cluster` com
  `scenario: smoke`, `target_ref: <ref sem a assinatura do release>` e **`expect: refused`**. Ele passa
  quando o Argo CD mostra o erro de verificação por 60 s e nada daquela revisão é aplicado (evidência
  `refused.json` e `refused-application-status.yaml`), e fica vermelho se a revisão sincronizar ou se o alvo
  tiver a assinatura do release (aí não há recusa a provar). Sem `expect: refused` o smoke continua
  exigindo Synced + Healthy.
- **Configuração de deploy afrouxada num PR** (o cenário do QA, PR #11): G7 reprova com um `deny` por
  regra, cada um com o motivo (ver [G7](#g7-manifests-e-política-bloqueia-no-pr-e-no-release)).

#### Concorrência entre o e2e e o promote

O e2e `unsigned` [50337947540](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50337947540)
falhou por timeout: ele resolveu `env/sandbox` em `5c07e30`, o release
[50337946522](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50337946522) promoveu
`11855f8` durante o setup do cluster, o Argo CD sincronizou `11855f8` e o teste esperou `5c07e30` por 15
minutos. Correções:
- os cenários `unsigned` (push em `env/sandbox`) e `incident` (parte do topo de `env/sandbox`) rodam no
  grupo de concurrency `env-sandbox`, o mesmo do job `promote`, com `cancel-in-progress: false`: um espera o
  outro terminar, ninguém cancela o que já roda;
- antes de esperar a sincronização o e2e busca de novo o topo de `env/sandbox`: se andou e o topo novo tem a
  assinatura do release, o teste segue o topo novo; se não tem, falha na hora com a causa. Durante a espera,
  se o Argo CD sincronizar outra revisão, falha em 30 s dizendo que o branch mudou (em vez de 15 min de
  timeout). O canary também confere o topo na hora de trocar o `targetRevision`.

**Limite do GitHub e por que um grupo por run.** Um grupo de concurrency tem no máximo **um** run (ou job)
em execução e **um** pendente; quando chega outro, o pendente anterior é cancelado, com qualquer valor de
`cancel-in-progress` (essa opção só protege o que já está rodando). Com o grupo único `e2e-cluster` no nível
do workflow, um e2e manual disparado enquanto outro rodava podia cancelar o canary pendente chamado pelo
release, e o deploy ficava sem G9. Por isso:
- `e2e-cluster.yml` usa `e2e-cluster-${{ github.run_id }}` (no `workflow_call` o `run_id` é o do release que
  chamou): cada run tem o seu grupo e não há fila entre e2e;
- o job `e2e` do canary e do smoke usa `e2e-<run_id>`, também próprio do run: não entra na fila de ninguém,
  então nenhum e2e pendente o cancela;
- só quem escreve em ou parte de `env/sandbox` compartilha `env-sandbox` (`cancel-in-progress: false`): o job
  `promote` do release e os cenários `unsigned` e `incident`. Nesse grupo o limite continua valendo: se o
  `promote` estiver pendente e chegar um terceiro (outro `unsigned`/`incident`), o `promote` pendente é
  cancelado e o release fica vermelho, sem promover; basta rodar de novo depois. Disparar esses cenários
  um de cada vez evita o caso;
- **o `unsigned` segura `env-sandbox` pelo job inteiro**, inclusive no bootstrap do kind (~10 min no total):
  a concurrency do GitHub é pega antes do job começar e o cluster vive dentro do job, então não dá para pegar o
  lock só depois do bootstrap sem separar o e2e em jobs (o kind não sobrevive entre jobs). Um release que
  chegue ao `promote` nesse intervalo espera até ~10 min. Aceito: o `unsigned` é um teste manual e raro.

**Release só de push na `main` (intencional).** O `release.yml` não tem `workflow_dispatch`: antes, um
dispatch a partir de outro branch rodava o release com `github.ref` desse branch e podia promover um SHA que
não está na `main`. Hoje o release só sai de um push na `main` (e o `promote` ainda confere
`github.ref == refs/heads/main` e que o SHA está na `main`). Consequência: a prova de concorrência entre o
release e o e2e (e a prova do canary no release) exige um push na `main`; não dá para disparar à mão.

### Risco residual (conta gratuita) e recomendação para a empresa

Sem branch protection nem environments protegidos, **quem tem escrita no repositório ainda pode**:
- editar o `release.yml` (ou criar outro workflow) num branch qualquer e ler o secret
  `RELEASE_GPG_PRIVATE_KEY` num run desse branch; com a chave, assinar um commit e fazer push em
  `env/sandbox`. Secrets de repositório ficam disponíveis para qualquer workflow que roda no próprio
  repositório (só PRs de fork ficam sem eles);
- fazer push direto em `env/sandbox` (sem a chave isso **não** sincroniza, como o teste acima prova);
- **fazer force-push de `env/sandbox` para uma promoção assinada antiga** (downgrade): o commit antigo tem a
  assinatura do release, então o Argo CD aceita e sincroniza a versão velha. O promote recusa downgrade, mas
  um push direto não passa pelo promote. Mitigação na empresa: branch protection (ou ruleset) em
  `env/sandbox` **impedindo force-push** e permitindo push só ao app/bot do release, mais o Environment
  `sandbox` protegido (item 1 abaixo). **Sem branch protection não há mitigação técnica** nesta conta; o
  `promotion.json` de cada commit e o histórico do Argo CD mostram o downgrade depois do fato;
- **alterar a política e o arquivo canônico no mesmo PR** (`policy/*.rego` e `policy/data/*.json` junto com
  `deploy/analysis-template.yaml` ou `argocd/`): o G7 compara os manifests com os dados do próprio commit,
  então um PR que afrouxa os dois passa. Fica **visível** no diff e na evidência (a tabela do G9 nesta página
  é regenerada do arquivo canônico e o G7 reprova se ela divergir; o critério no `G7.json`/`G9.json` mostra o
  valor novo), mas **não é bloqueado** sem CODEOWNERS obrigatório e branch protection. Na empresa:
  CODEOWNERS em `policy/`, `deploy/analysis-template.yaml`, `deploy/rollout.yaml` e `argocd/`, com review
  obrigatório do dono (o [`.github/CODEOWNERS`](../.github/CODEOWNERS) já lista esses caminhos; a regra só é
  aplicada com branch protection).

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

### Imagens de commits reprovados no GHCR (impacto baixo)

Até a correção da Entrega 1 o job de imagem rodava em paralelo com G1-G7 e publicava a imagem mesmo com um
gate vermelho. Hoje a imagem só é publicada com G1-G7 verdes (`needs: gates`) e G8 verde. Levantamento
**somente leitura** (feito pelos logs dos runs do `release`: o token local não tem `read:packages`, então
a API do pacote não foi consultada; nada foi apagado):

| Tag (commit) | Digest | Run do release | Situação |
|---|---|---|---|
| `8f81af3b6c832f2916f1cf17450aedb4bb164719` | `sha256:dd5b147de43e7a1682d7f6d36b259d8c67beb939d486ca999e351106b1063dde` | [50202536609](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50202536609) | **G6 vermelho** (segredo de exemplo); imagem publicada pelo pipeline antigo |
| `2a710f23f37e61e6779d47bc80d4a1f285b77939` | `sha256:7cc6f9b14f90a8332f71cf12b0926500dc83218c9e4190bcf361ceafd1c495c1` | [50267247369](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50267247369) | **G2 e G7 vermelhos** (merge do QA, Rollout sem limits); imagem publicada pelo pipeline antigo |

As outras versões publicadas vieram de release com G1-G8 verdes: `578eb6f` (`sha256:bc2622f4…`), `167fcb9`
(`sha256:bd846f1e…`), `d296548` (`sha256:08578d77…`), `7da0beb` (`sha256:4883ffd9…`), do pipeline antigo, e
`4cdbd8c` (`sha256:6845b876…`), `5afd4fa` (`sha256:8bd2527d…`) e `8f2d7ed` (`sha256:137e35e4…`), promovidas
e assinadas em `env/sandbox`. Os releases reprovados depois da correção (`92b0825`, `ec9594b`) não publicaram
imagem. Versões enviadas fora do `release` (push manual) não aparecem nesse levantamento; para conferir,
rode com um token com `read:packages`:
`gh api --paginate /user/packages/container/esteira-agentica/versions --jq '.[] | [.name, (.metadata.container.tags|join(","))] | @tsv'`.

O impacto é baixo: o promote **sempre reescreve** a imagem com o digest que o próprio run publicou depois de
G1-G8 (`scripts/promote.js pin`), o G7 só aceita a imagem por digest e o Argo CD só aplica commit assinado
pelo release. Para uma dessas imagens rodar no cluster seria preciso um commit assinado apontando para ela.
Apagar as duas versões é decisão do dono (não feito aqui).

## Resumo

| Gate | O que verifica | Tipo | Onde roda | Critério de aprovação | Ferramenta | Evidência |
|---|---|---|---|---|---|---|
| G1 | Build e testes | bloqueia | PR + release | 100% dos testes `node --test` passando (e pelo menos 1) | `node --test` (TAP) | `G1.json`, `G1.log` |
| G2 | Lint | bloqueia | PR + release | eslint com zero erros | eslint 10 (flat config) | `G2.json`, `G2.log` |
| G3 | Cobertura | bloqueia | PR + release | linhas >= 80% em `src/` e `scripts/lib/` | cobertura nativa do Node (`--experimental-test-coverage`) | `G3.json`, `G3.log` |
| G4 | SAST | bloqueia | PR + release | zero achados de severidade ERROR | Semgrep, regras `p/javascript` | `G4.json`, `G4.log` |
| G5 | Dependências | bloqueia | PR + release | `npm audit --audit-level=high` sem high/critical | npm audit | `G5.json`, `G5.log` |
| G6 | Segredos | bloqueia | PR + release | zero achados | gitleaks (histórico do commit avaliado + árvore) | `G6.json`, `G6.log`, `gitleaks-*.json` (redigidos) |
| G7 | Manifests e política | bloqueia | PR + release | kubeconform `-strict` válido **e** conftest sem violação (limits de CPU e memória, `runAsNonRoot`, imagem só `ghcr.io/thallesdaniell/esteira-agentica@sha256:<digest>`; **integridade da configuração de deploy**: AnalysisTemplate e Rollout iguais aos valores canônicos do G9, `FAULT_RATE` ausente ou `"0"`, AppProject com `signatureKeys` = chave do release, Application em `env/sandbox`) **e** tabela do G9 nesta página igual a `policy/data/g9.json` | kubeconform + conftest/OPA (`policy/`, dados em `policy/data/`) + `scripts/lib/g9-canonical.js` | `G7.json`, `G7.log` |
| G8 | Scan da imagem | bloqueia | release (depois de G1-G7 verdes) | zero vulnerabilidades CRITICAL ou HIGH **com correção disponível** | Trivy (`--ignore-unfixed`) | `G8.json`, `G8.log` |
| G9 | Análise do canary | bloqueia | deploy | valores canônicos de `policy/data/g9.json` ([tabela no G9](#g9-análise-do-canary-bloqueia-no-deploy)): taxa de erro e `/healthz` em cada passo do canary | Argo Rollouts AnalysisTemplate + Prometheus | `G9.json`, `analysisruns.json`, GitHub Deployment |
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
- **Verifica**: `deploy/` e `argocd/`, mais a tabela do G9 desta página.
- **Critério** (cada passo reprova sozinho; a mensagem de cada `deny` traz o valor encontrado, o esperado,
  o **motivo** da regra e a fonte do valor canônico, e vai para `G7.json`/`G7.log`):
  1. `kubeconform -strict` sem recurso inválido. Os CRDs do Argo (Rollout, AnalysisTemplate,
     Application) usam os schemas do CRDs-catalog.
  2. `conftest verify --data policy/data`: os testes da própria política (`policy/**/*_test.rego`) passam.
  3. `conftest test deploy/ argocd/ --data policy/data` sem nenhum `deny`, um documento por vez:
     - [`policy/workloads.rego`](../policy/workloads.rego): em todo Pod, Deployment, StatefulSet, DaemonSet,
       ReplicaSet, Rollout, Job e CronJob (containers e initContainers): `resources.limits.cpu` e
       `resources.limits.memory`; `runAsNonRoot: true` (no pod ou no container, sem override para false); e
       imagem **só** `ghcr.io/thallesdaniell/esteira-agentica` referenciada por digest (`@sha256:` + 64 hex).
       Tag (inclusive `latest` ou o SHA do commit), tag + digest ou outro repositório: reprovado. Por isso o
       gerador de carga (`deploy/loadgen.yaml`) roda `src/loadgen.js` na mesma imagem do app.
     - [`policy/deploy_integrity.rego`](../policy/deploy_integrity.rego), contra
       [`policy/data/g9.json`](../policy/data/g9.json):
       AnalysisTemplate com o nome canônico; `error-rate` com `successCondition` **exatamente** o critério do
       G9 (`result[0] <= 0.05`) e a consulta Prometheus canônica; `healthz` presente, consultando o
       `/healthz` do serviço canary; em cada métrica `count >= 3` e `failureLimit: 0`; sem `dryRun`.
       Rollout canary com `setWeight` exatamente 20, 50 e 100, cada um seguido do passo de análise canônico
       (mesmo template e argumento, sem `dryRun`/`clusterScope`) antes do próximo peso; nenhuma pausa sem
       duração (pausa infinita = promoção manual no lugar da análise). `FAULT_RATE` em qualquer workload de
       `deploy/` só ausente ou o literal `"0"` (nada de `valueFrom`, ConfigMap com outro valor ou Secret).
       O cenário `incident` do e2e continua injetando `FAULT_RATE` alto, mas no branch `incident/<run>`,
       fora da `main` e fora do G7.
     - [`policy/argocd.rego`](../policy/argocd.rego), contra [`policy/data/argocd.json`](../policy/data/argocd.json):
       AppProject `sandbox` com `signatureKeys` contendo **exatamente** a chave do release (`8DEEEB6F97019A48`;
       nem vazio, nem chave extra, nem outra chave); Application `web` com `targetRevision: env/sandbox`,
       `repoURL` deste repositório, `project: sandbox`, `path: deploy`, destino `sandbox` e sem `sources`
       (multi-source contornaria a checagem).
     - Falha fechada: sem `--data policy/data` (ou com o arquivo canônico apagado) **todo** documento reprova.
  4. `conftest test deploy/ argocd/ --combine --namespace presence`
     ([`policy/combined/presence.rego`](../policy/combined/presence.rego)): o AnalysisTemplate canônico, o
     Rollout, o AppProject e a Application existem **exatamente uma vez** (apagar o arquivo também é afrouxar).
  5. Tabela do G9 (`scripts/lib/g9-canonical.js`): o bloco gerado em [G9](#g9-análise-do-canary-bloqueia-no-deploy)
     é igual ao que `policy/data/g9.json` gera, e o arquivo é coerente (`successCondition` = `max_error_rate`,
     `failureLimit` 0, `count` >= 3, pesos terminando em 100, `FAULT_RATE` só `"0"`).
- **Testes**: `conftest verify` (71 testes OPA; um negativo para cada afrouxamento do PR #11 e para cada
  regra de `argocd/`) e `test/scripts/g9-canonical.test.js` (aplica as mudanças do PR #11 numa cópia de
  `deploy/` + `argocd/` e confere que o conftest reprova cada uma, com o motivo).
- O mesmo conjunto de regras de `argocd/` roda no [`bootstrap.sh`](../scripts/bootstrap.sh) e no
  [`e2e.sh`](../scripts/e2e.sh) antes de instalar qualquer coisa ([`scripts/check-argocd.sh`](../scripts/check-argocd.sh)):
  um AppProject sem a chave do release nunca chega a ser registrado, e a mensagem diz qual regra falhou.
- **Mudança de critério (correção da Entrega 1)**: antes a imagem do app precisava de tag = SHA completo
  e outras imagens podiam usar qualquer tag diferente de `latest`. Tag é mutável e não prova que a
  imagem que roda é a que passou no G8; o digest prova. Mudança pedida pela arquitetura (item 3).
- **Mudança de critério (segunda correção da Entrega 1, PR #11)**: o QA abriu o PR
  [#11](https://github.com/thallesdaniell/esteira-agentica/pull/11) com o G9 neutralizado
  (`successCondition: result[0] <= 1.0`), `FAULT_RATE: "0.9"` no Rollout e o AppProject sem `signatureKeys`,
  e G1-G7 passaram ([run 50337454643](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50337454643)):
  o G7 só olhava limits, root e imagem. Agora o G7 é o gate de integridade da configuração de deploy (itens 3
  a 5 acima). Os valores canônicos ficam num arquivo de dados só, e mudá-los é mudar o critério do G9
  (revisão do dono, CODEOWNERS).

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
- **Critério**: valores canônicos em [`policy/data/g9.json`](../policy/data/g9.json), a fonte única. O G7
  reprova qualquer `deploy/analysis-template.yaml` ou `deploy/rollout.yaml` diferente deles (ver G7), e a
  tabela abaixo é gerada do mesmo arquivo (`node scripts/g9-table.js --write`; o G7 reprova se ela divergir):

<!-- g9-canonical:start (gerado por scripts/g9-table.js a partir de policy/data/g9.json; não edite à mão) -->
| Item | Valor canônico |
|---|---|
| Critério do G9 | taxa de erro 5xx do canary <= 5% **e** `/healthz` = `ok`, em cada análise |
| AnalysisTemplate | `canary-health` |
| `error-rate`: condição | `result[0] <= 0.05` |
| `error-rate`: medições | count >= 3, a cada 10s, failureLimit 0 |
| `error-rate`: consulta | `(sum(rate(http_errors_total{namespace="sandbox",app="web",rollouts_pod_template_hash="{{args.canary-hash}}"}[30s])) or vector(0)) / sum(rate(http_requests_total{namespace="sandbox",app="web",rollouts_pod_template_hash="{{args.canary-hash}}"}[30s]))` |
| `healthz`: condição | `result == "ok"` (jsonPath `{$.status}`) |
| `healthz`: medições | count >= 3, a cada 10s, failureLimit 0 |
| `healthz`: URL | `http://web-canary.sandbox.svc.cluster.local/healthz` |
| Rollout: passos com análise | 20%, 50%, 100%; cada `setWeight` seguido do passo de análise canônico (`canary-health`, arg `canary-hash` = hash do canary); pausa sem duração proibida |
| FAULT_RATE em deploy/ | ausente ou `0` |
<!-- g9-canonical:end -->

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

Os únicos critérios alterados foram os do G7: imagem só por digest (correção da Entrega 1, decisão de
arquitetura) e integridade da configuração de deploy (segunda correção, PR #11). O critério do G9 não mudou:
os valores dele só passaram a morar em `policy/data/g9.json`, de onde a tabela do G9 é gerada.
