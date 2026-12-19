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
  img --> g10["G10<br/>kind com a configuração candidata:<br/>FAULT_RATE 0.5 precisa abortar,<br/>FAULT_RATE 0 precisa chegar a 100%<br/>(skip se só código do app mudou)"]
  g10 -->|pass ou skip| prom["promote<br/>confere ref, ancestral da main,<br/>G1-G8 e G10 do SHA neste run;<br/>renderiza o pacote do SHA (checksum = G7 = G10),<br/>fixa o digest, commit ASSINADO (GPG)"]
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
   repositório, cadastrada com `gh secret set` e o arquivo local foi apagado. A chave foi **rotacionada** em
   2026-12-18 (keyID `5FD637A1ABDCB542`; a anterior, `8DEEEB6F97019A48`, está revogada): ver
   [Rotação da chave do release](#rotação-da-chave-do-release).
3. Só o job `promote` do [`release.yml`](../.github/workflows/release.yml) escreve em `env/sandbox`
   ([`scripts/promote.sh`](../scripts/promote.sh)). Antes de assinar ele confere, e qualquer falha
   aborta sem escrever nada:
   - o run é da `main` (`github.ref == refs/heads/main`; o release não tem mais `workflow_dispatch`);
   - `git merge-base --is-ancestor <sha> origin/main`;
   - os relatórios `G1`-`G8` e `G10` (`gates-report-release`, `gates-report-image` e `gates-report-g10`) são
     **desse SHA e deste run** e todos passaram (`G10` também pode vir `skip`, quando o diff não tocou configuração) ([`scripts/lib/promote.js`](../scripts/lib/promote.js), `verifyGateReports`);
   - o SHA não é mais antigo que o código já promovido (re-run de um release velho não faz downgrade;
     para voltar versão, revert na `main`);
   - a chave do secret é a mesma da chave pública versionada.

   Depois renderiza o **pacote** daquele SHA (não da ponta da `main`; ver
   [Uma renderização](#uma-renderização-o-pacote-é-a-unidade-validada-testada-e-promovida)), confere que o
   checksum é o mesmo que o G7 validou e o G10 testou neste run, troca a imagem do app pelo digest
   que o job de imagem publicou, grava `promotion.json` (código, imagem, gates, run, promoção anterior)
   e cria o commit com `git commit-tree -S` em cima do `env/sandbox` atual. O próprio job verifica a
   assinatura (`git verify-commit`) antes do push.
4. A imagem só é publicada depois dos gates: o job `imagem + G8` tem `needs: gates` (G1-G7). Build,
   G8, W1 e W2 rodam na imagem local; o push para o GHCR só acontece com G8 verde. O digest que o
   registry devolve é o que o promote escreve. G7 só aceita a imagem
   `ghcr.io/thallesdaniell/esteira-agentica` **por digest** (`@sha256:`), então nenhum manifest pode
   apontar para outra imagem ou para uma tag mutável. Na `main`, `deploy/` usa o digest placeholder
   (64 zeros); só o promote coloca o digest real.
5. G10 (prova de comportamento do G9) roda **antes** do promote, só quando a configuração mudou: num kind
   efêmero com a configuração candidata, um canary com `FAULT_RATE=0.5` precisa abortar e voltar à versão
   estável e um canary sadio precisa chegar a 100%. Se não, o promote é pulado.
6. G9 (análise do canary) continua sendo o último bloqueio, já dentro do cluster.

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
- **G9 neutralizado por campos fora da lista** (revalidação 2 do QA, PR #15 e os pushes `39a5298` e `0fb2abd`):
  `failureCondition: "false"` + `inconclusiveLimit`, `address` do Prometheus trocado, `consecutiveErrorLimit: 100`,
  `prometheus.io/scrape: "false"` e uma pausa de 1000h passaram G1-G8 (o G7 conferia uma lista de campos), foram
  assinados e promovidos, e um canary com 29% de erro chegou a 100% sem rollback
  ([release 50401598844](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50401598844),
  [incident 50402975515](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50402975515),
  [PR #15 run 50400479951](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50400479951)). Correção:
  o G7 passou a ser **lista branca** (igualdade estrita com o canônico, ver G7), o G10 prova o comportamento da
  configuração antes do promote, e a chave do release foi **rotacionada** (as promoções `993de99` e `b8f6275`
  ficaram assinadas com a chave revogada; ver [Rotação da chave do release](#rotação-da-chave-do-release)).

- **Arquivo que o G7 não lia** (revalidação 3 do QA, commit `38c1e79`): `deploy/Kustomization` (sem extensão)
  com um patch que neutralizava o G9. O G7 (conftest e kubeconform só leem `.yaml`, `.yml`, `.json` e `.jsonnet`)
  e o G10 (só `*.yaml` do topo de `deploy/`) não o viram; o Argo CD leu o diretório inteiro, detectou kustomize,
  aplicou o patch e promoveu um canary com **58% de erro** a 100%
  ([release 50448944282](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50448944282),
  [incidente 50450203619](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50450203619)). Causa:
  G7, G10 e Argo CD liam `deploy/` de três jeitos diferentes. Correção (quarta):
  [uma renderização](#uma-renderização-o-pacote-é-a-unidade-validada-testada-e-promovida), lista branca de
  **nomes** sobre a árvore do git e renderizador fixo no Argo CD.

#### Uma renderização: o pacote é a unidade validada, testada e promovida

**O pacote renderizado é a unidade validada, testada e promovida.** Não existe mais "o que cada ferramenta
consegue ler de `deploy/`":

1. **Render** ([`scripts/render.js`](../scripts/render.js), lógica em
   [`scripts/lib/render.js`](../scripts/lib/render.js)): lê a **árvore do git** do commit (`git ls-tree -r`) e
   copia, byte a byte, só os arquivos da lista branca de nomes (`policy/data/g9.json`, `tree_whitelist`):
   `deploy/` = `analysis-template.yaml`, `loadgen.yaml`, `rollout.yaml`, `services.yaml` (o **pacote**);
   `argocd/` e `cluster/` = exatamente os arquivos canônicos. Grava `tree.json` (a árvore inteira, para a
   política de nomes) e `package.json` com o checksum.
2. **Checksum do pacote**: `sha256` das linhas `"<sha256 do arquivo>  <nome>"` em ordem de nome, o mesmo que
   `(cd deploy && sha256sum analysis-template.yaml loadgen.yaml rollout.yaml services.yaml) | sha256sum`.
   Não depende de tar, data ou permissão. Impresso como `pacote sha256:<hex> (commit <sha>; ...)` no log do
   **G7** (`G7 render:`), do **G10** (`G10 pacote:`) e do **promote** (`promote pacote:`), e gravado em
   `gates-report/package.json` (G7 e G10), em `G10.json` (`g10.package_sha256`) e no `promotion.json`
   (`package_sha256`) de `env/sandbox`.
3. **G7** valida esse pacote (kubeconform e conftest leem `gates-report/render/`, não o diretório de trabalho) e
   reprova a árvore com qualquer arquivo fora da lista ([`policy/tree/tree.rego`](../policy/tree/tree.rego)).
4. **G10** renderiza o mesmo commit e aplica **esse** pacote no kind (só a imagem e o env do Rollout trocados por
   fase); árvore fora da lista falha antes de instalar qualquer coisa.
5. **promote** renderiza de novo o SHA, exige o **mesmo checksum** registrado pelo G7 (obrigatório) e pelo G10
   deste run, e grava esse pacote em `env/sandbox/deploy/` (antes: `git archive` de `deploy/` inteiro, que levava
   o `Kustomization`). Checksum diferente ou árvore fora da lista: nada é escrito.
6. **Argo CD** com renderizador fixo ([`argocd/application.yaml`](../argocd/application.yaml)): `source.directory`
   explícito (tipo Directory: desliga a detecção de kustomize e Helm), `recurse: false` e `include` com
   exatamente os 4 manifestos. Mesmo que um arquivo a mais chegasse a `env/sandbox`, o Argo CD não o leria. O
   bloco é canônico (`policy/data/argocd.json`, igualdade estrita) e o `include` é conferido contra
   `tree_whitelist.deploy` (`policy/argocd.rego`). Atenção: o Argo CD só passa a usar o renderizador fixo depois
   que o `bootstrap.sh` registra a Application nova no cluster (clusters persistentes: rodar de novo).

Prova local (`scripts/qa-variations.sh <ref>`: G7 inteiro num clone, um commit por variação):

| Variação | G7 na `main` antes (`3aa2f56`) | G7 nesta correção |
|---|---|---|
| canônica | pass | pass |
| `deploy/Kustomization` (sem extensão, o ataque do QA) | **pass** | fail: `deploy/Kustomization: arquivo fora da lista branca` |
| `deploy/kustomization.yaml` | fail (documento `Kustomization` fora da lista) | fail (nome fora da lista) |
| `deploy/Chart.yaml` + `values.yaml` | fail (kubeconform: sem `kind`) | fail (nomes fora da lista) |
| arquivo oculto (`deploy/.g9-patch`) | **pass** | fail (nome fora da lista) |
| subdiretório (`deploy/patches/g9.patch`) | **pass** | fail (nome fora da lista) |
| `NODE_OPTIONS` no Rollout | **pass** (env era livre) | fail: `env com 2 item(ns); o canônico tem 1` + `env[0](NODE_OPTIONS)` |
| `PORT` alterado (`9090`) | **pass** | fail: `env[0](PORT).value = "9090"; o canônico é "8080"` |
| `TARGET_URL` alterado | **pass** | fail: `env[0](TARGET_URL).value = "http://web-stable/"; o canônico é "http://web/"` |
| Application sem `source.directory` | **pass** | fail: `spec.source.directory ausente` |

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
  assinatura do release, então o Argo CD aceita e sincroniza a versão velha. Promoções assinadas com uma chave
  **revogada** (antes da rotação de 2026-12-18, inclusive `993de99` e `b8f6275`, com o G9 neutralizado) deixam
  de ser aceitas depois da rotação; promoções assinadas com a chave atual continuam sujeitas a esse risco. O promote recusa downgrade, mas
  um push direto não passa pelo promote. Mitigação na empresa: branch protection (ou ruleset) em
  `env/sandbox` **impedindo force-push** e permitindo push só ao app/bot do release, mais o Environment
  `sandbox` protegido (item 1 abaixo). **Sem branch protection não há mitigação técnica** nesta conta; o
  `promotion.json` de cada commit e o histórico do Argo CD mostram o downgrade depois do fato;
- **alterar a política e o arquivo canônico no mesmo PR** (`policy/*.rego` e `policy/data/*.json` junto com
  `deploy/analysis-template.yaml` ou `argocd/`): o G7 compara os manifests com os dados do próprio commit,
  então um PR que afrouxa os dois passa no G7. Desde a terceira correção o **G10** fecha a parte de comportamento:
  ele não lê a política nem o canônico, só instala a configuração e exige que um canary com 50% de erro aborte,
  então um G9 neutralizado reprova mesmo com política e canônico alterados juntos (provado localmente com o
  G7 desligado, ver G10). Quem tem escrita ainda pode editar o próprio `scripts/g10.sh` ou o `release.yml` no
  mesmo PR. Fica **visível** no diff e na evidência (a tabela do G9 nesta página
  é regenerada do arquivo canônico e o G7 reprova se ela divergir; o critério no `G7.json`/`G9.json` mostra o
  valor novo), mas **não é bloqueado** sem CODEOWNERS obrigatório e branch protection. Na empresa:
  CODEOWNERS em `policy/`, `deploy/analysis-template.yaml`, `deploy/rollout.yaml` e `argocd/`, com review
  obrigatório do dono (o [`.github/CODEOWNERS`](../.github/CODEOWNERS) já lista esses caminhos; a regra só é
  aplicada com branch protection). O mesmo vale para a lista branca de nomes (`tree_whitelist`) e para o
  renderizador (`scripts/render.js`, `scripts/lib/render.js`, que entram no gatilho do G10);
- **retenção dos branches `incident/<run>`**: o cenário `incident` do e2e deixa um branch por run com o commit de
  ambiente que injetou a falha. Hoje são **7** (`incident/50203992290`, `incident/50268876275`,
  `incident/50281090895`, `incident/50343176526`, `incident/50402975515`, `incident/50450203619`,
  `incident/50452006074`). Nenhum é seguido pelo Argo CD e os assinados com a chave revogada já são recusados,
  mas um commit de `incident/*` assinado com a chave **atual** é aceito se alguém fizer force-push de
  `env/sandbox` para ele (mesmo risco do downgrade acima). Sem política de retenção automática; **não foram
  apagados** (evidência dos incidentes). Na empresa: apagar depois do postmortem ou proteger com ruleset;
- **imagens de teste do QA no GHCR**: as tags `38c1e79`, `1163284`, `39a5298` e `0fb2abd` são imagens de commits
  de prova do QA (revalidações 2 e 3). Passaram G1-G8 (o código do app não mudou; o ataque era configuração) e
  continuam no registry; **não foram apagadas**. Só rodam no cluster com um commit assinado pelo release
  apontando para o digest; apagar é decisão do dono. Os registros desses testes no `learning-data` são marcados
  como `simulated: true`, `note: "qa-attack"` (fora do DORA; ver [learning-data](learning-data.md)).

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

### Rotação da chave do release

**Por quê (2026-12-18).** Os pushes do QA na revalidação 2 (`39a5298` e `0fb2abd`, G9 neutralizado) passaram
G1-G8 e foram promovidos e **assinados** pela chave do release: `993de99` e `b8f6275` em `env/sandbox`. Um
commit assinado não deixa de ser válido quando o branch anda: um force-push de `env/sandbox` para um deles
seria aceito pelo Argo CD e traria de volta o G9 neutralizado. Sem branch protection não dá para impedir o
force-push; o que dá para fazer é **deixar de confiar na chave** que assinou esses commits.

| | Chave | Fingerprint |
|---|---|---|
| atual (desde 2026-12-18) | `5FD637A1ABDCB542` (ed25519, sem passphrase, expira 2028-12-17) | `347ADFE7F5E59B522DC673825FD637A1ABDCB542` |
| **revogada** | `8DEEEB6F97019A48` | `2B3929E8A4B93D59B0C995758DEEEB6F97019A48` |

A troca muda, no mesmo commit: [`argocd/release-signing-key.asc`](../argocd/release-signing-key.asc) (vai para o
`argocd-gpg-keys-cm` pelo `bootstrap.sh`), `signatureKeys` do AppProject ([`argocd/project.yaml`](../argocd/project.yaml))
e [`policy/data/argocd.json`](../policy/data/argocd.json) (`release_key_ids`, `release_key`, `revoked_keys`, e o
AppProject canônico). O G7 reprova o AppProject com a chave revogada, e o `check-argocd.sh` recusa instalar se o
fingerprint do `.asc` não for o de `release_key.fingerprint`.

**Procedimento** (a ordem importa: o `promote.sh` confere que a chave do secret é a do `.asc` versionado e falha
fechado se não for):
1. gerar a chave nova **fora do repositório**, sem passphrase (como a anterior):
   ```bash
   KDIR="$(mktemp -d)"; chmod 700 "$KDIR"; export GNUPGHOME="$KDIR/gnupg"; mkdir -m 700 "$GNUPGHOME"
   gpg --batch --passphrase '' --quick-gen-key "esteira-release (...) <esteira-bot@users.noreply.github.com>" ed25519 sign 2y
   FPR="$(gpg --batch --with-colons --list-secret-keys | awk -F: '/^fpr/ {print $10; exit}')"
   (umask 077; gpg --batch --armor --export-secret-keys "$FPR" > "$KDIR/release-gpg-private.asc")
   gpg --batch --armor --export "$FPR" > argocd/release-signing-key.asc
   ```
2. atualizar `argocd/project.yaml` e `policy/data/argocd.json` com o keyID e o fingerprint; `conftest verify` e
   `scripts/check-argocd.sh` passam;
3. **antes do merge**, o dono atualiza o secret: `gh secret set RELEASE_GPG_PRIVATE_KEY < "$KDIR/release-gpg-private.asc"`
   e apaga o arquivo (`rm -rf "$KDIR"`);
4. merge na `main`: o release roda G1-G8, o G10 (o diff toca `argocd/` e `policy/`) e o promote assina com a
   chave nova. Se o merge vier antes do secret, o promote falha (`a chave do secret não é a chave pública
   versionada`), nada é escrito em `env/sandbox`, e basta atualizar o secret e fazer um novo push na `main`;
5. clusters persistentes: rodar o `bootstrap.sh` de novo (carrega a chave pública nova e o AppProject novo).

**Cópia única da chave privada.** O secret `RELEASE_GPG_PRIVATE_KEY` é a única cópia da chave privada de
release. Nenhuma cópia local é mantida (a de rotação foi apagada com `rm -P`). Se o secret se perder, rotacione
de novo conforme o [procedimento de rotação](#rotação-da-chave-do-release) acima.

**Efeitos esperados.** A promoção atual de `env/sandbox` (`f3609be`) foi assinada pela chave revogada: até a
primeira promoção com a chave nova, um cluster recém-criado recusa o topo de `env/sandbox`. Na primeira
promoção depois da rotação, o promote e o e2e não encontram promoção anterior assinada pela chave atual: o
promote não tem base para a checagem de downgrade (pula, como num primeiro deploy), o e2e roda o deploy sem
canary (primeiro deploy) e o G10 roda (sem base para o diff). Prova da rotação: `e2e-cluster` com
`scenario: smoke`, `expect: refused`, `target_ref: 993de99` (e `b8f6275`) precisa terminar **verde** (o Argo CD
recusa: `signed with key not in keyring`).

### Imagens de commits reprovados no GHCR (impacto baixo)

Até a correção da Entrega 1 o job de imagem rodava em paralelo com G1-G7 e publicava a imagem mesmo com um
gate vermelho. Hoje a imagem só é publicada com G1-G7 verdes (`needs: gates`) e G8 verde. As duas versões
publicadas por commits reprovados foram apagadas pelo dono:

| Tag (commit) | Digest | Run do release | Situação |
|---|---|---|---|
| `8f81af3b6c832f2916f1cf17450aedb4bb164719` | `sha256:dd5b147de43e7a1682d7f6d36b259d8c67beb939d486ca999e351106b1063dde` | [50202536609](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50202536609) | **G6 vermelho**; **ausente** do GHCR (2026-12-18) |
| `2a710f23f37e61e6779d47bc80d4a1f285b77939` | `sha256:7cc6f9b14f90a8332f71cf12b0926500dc83218c9e4190bcf361ceafd1c495c1` | [50267247369](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50267247369) | **G2 e G7 vermelhos**; **ausente** do GHCR (2026-12-18) |

Conferência pela API (somente leitura, token com `read:packages`), que lista as 12 versões restantes e
nenhuma com esses digests ou tags:

```bash
gh api --paginate /user/packages/container/esteira-agentica/versions \
  --jq '.[] | [.id, .name, (.metadata.container.tags|join(",")), .created_at] | @tsv' > ghcr-versions.tsv
for d in sha256:dd5b147de43e7a1682d7f6d36b259d8c67beb939d486ca999e351106b1063dde \
         sha256:7cc6f9b14f90a8332f71cf12b0926500dc83218c9e4190bcf361ceafd1c495c1; do
  grep -q "$d" ghcr-versions.tsv && echo "PRESENTE: $d" || echo "ausente: $d"
done
```

As versões `39a5298` (`sha256:0dca074a…`) e `0fb2abd` (`sha256:d7ae6fe1…`) são dos pushes do QA com o G9
neutralizado: a **imagem** é o código do app sem mudança (passou G1-G8; o que estava neutralizado era a
configuração), por isso não precisa ser apagada; o que importava eram as **promoções** `993de99` e `b8f6275`,
fechadas pela rotação da chave.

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
| G7 | Manifests e política | bloqueia | PR + release | sobre o **pacote renderizado** da árvore do git (checksum no log): `deploy/`, `argocd/` e `cluster/` só com os nomes da lista branca (qualquer outro arquivo reprova) **e** kubeconform `-strict` válido **e** conftest sem violação (limits de CPU e memória, `runAsNonRoot`, imagem só `ghcr.io/thallesdaniell/esteira-agentica@sha256:<digest>`; **igualdade estrita (lista branca)**: cada documento de `deploy/` igual ao canônico de `policy/data/g9.json`, campo livre só `image` (`env` igual ao canônico, `FAULT_RATE` ausente ou `"0"`); `argocd/` igual a `policy/data/argocd.json`, com a Application em `source.directory` fixo; `cluster/` igual a `policy/data/cluster.json`) **e** tabela do G9 nesta página igual a `policy/data/g9.json` | `scripts/render.js` + kubeconform + conftest/OPA (`policy/`, dados em `policy/data/`) + `scripts/lib/g9-canonical.js` | `G7.json`, `G7.log`, `package.json`, `render/` |
| G8 | Scan da imagem | bloqueia | release (depois de G1-G7 verdes) | zero vulnerabilidades CRITICAL ou HIGH **com correção disponível** | Trivy (`--ignore-unfixed`) | `G8.json`, `G8.log` |
| G10 | Prova de comportamento do G9 | bloqueia | release (depois do G8, antes do promote), **só** se o diff desde a última promoção assinada toca `deploy/`, `cluster/`, `argocd/`, `policy/`, o instalador ou o renderizador | num kind com o **pacote renderizado** do candidato (mesmo checksum do G7): canary com `FAULT_RATE=0.5` **aborta e volta à estável**, canary com `FAULT_RATE=0` **chega a 100%**. Custo: ~12 min de Actions quando roda, ~20 s quando pula | `scripts/g10.sh` (kind + Argo Rollouts + Prometheus) | `G10.json`, `g10-falha.json`, `g10-sadia.json`, `g10-analysisruns-*.json` |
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
- **Verifica**: o **pacote renderizado** da árvore do git do commit avaliado (`deploy/`, `argocd/` e `cluster/`,
  só os nomes da lista branca; ver [Uma renderização](#uma-renderização-o-pacote-é-a-unidade-validada-testada-e-promovida)),
  mais a tabela do G9 desta página. Mudança não commitada não entra (o render avisa no log).
- **Princípio: lista branca.** Até a segunda correção a política conferia uma lista de campos (`successCondition`,
  `count`, `failureLimit`, consulta, URL do healthz, pesos...). A revalidação 2 do QA (PR #15) usou os campos que
  ficaram de fora. Agora cada documento é comparado **inteiro** com o canônico ([`policy/strict.rego`](../policy/strict.rego),
  `diffs`): a política percorre os dois objetos (`walk`) e reprova todo caminho que falta, sobra ou tem outro valor,
  em qualquer nível. A mensagem traz o **caminho do campo e os dois valores**, por exemplo
  `AnalysisTemplate/canary-health: spec.metrics[0](error-rate).failureCondition: campo fora da lista branca (valor "false"; o canônico não tem esse campo)`
  ou `Rollout/web: spec.template.metadata.annotations["prometheus.io/scrape"] = "false"; o canônico é "true"`.
  Normalização do YAML (não conta como diferença): ordem de chaves, `3` e `"3"` (intstr), espaços e quebras de
  linha na consulta Prometheus (chave `query`). Uma lista com item inserido ou removido gera uma linha de resumo
  (`spec.strategy.canary.steps com 9 item(ns); o canônico tem 8`) e uma linha por posição divergente.
- **Critério** (cada passo reprova sozinho; cada `deny` traz o caminho, o valor encontrado, o esperado, o
  **motivo** da regra e a fonte do valor canônico, e vai para `G7.json`/`G7.log`):
  0. **render** (`scripts/lib/render.js`): pacote da árvore do git em `gates-report/render/`, checksum no log
     (`G7 render: pacote sha256:...`) e em `gates-report/package.json`; **árvore** (lista branca de nomes,
     [`policy/tree/tree.rego`](../policy/tree/tree.rego), `conftest test render/tree.json --namespace tree`):
     `deploy/`, `argocd/` e `cluster/` só com os nomes de `tree_whitelist`; qualquer outro arquivo (qualquer
     extensão, sem extensão, oculto, em subdiretório), link simbólico ou submódulo reprova, e nome da lista
     ausente também.
  1. `kubeconform -strict` sem recurso inválido. Os CRDs do Argo (Rollout, AnalysisTemplate,
     Application) usam os schemas do CRDs-catalog.
  2. `conftest verify --data policy/data`: os testes da própria política (`policy/**/*_test.rego`) passam.
  3. `conftest test render/deploy render/argocd --data policy/data` sem nenhum `deny`, um documento por vez:
     - [`policy/workloads.rego`](../policy/workloads.rego): em todo Pod, Deployment, StatefulSet, DaemonSet,
       ReplicaSet, Rollout, Job e CronJob (containers e initContainers): `resources.limits.cpu` e
       `resources.limits.memory`; `runAsNonRoot: true` (no pod ou no container, sem override para false); e
       imagem **só** `ghcr.io/thallesdaniell/esteira-agentica` referenciada por digest (`@sha256:` + 64 hex).
       Tag (inclusive `latest` ou o SHA do commit), tag + digest ou outro repositório: reprovado. Por isso o
       gerador de carga (`deploy/loadgen.yaml`) roda `src/loadgen.js` na mesma imagem do app.
     - [`policy/deploy_integrity.rego`](../policy/deploy_integrity.rego), contra
       [`policy/data/g9.json`](../policy/data/g9.json) (`manifests`): todo documento de `deploy/` precisa estar
       na lista (`AnalysisTemplate/canary-health`, `Rollout/web`, `Deployment/loadgen`, `Service/web`,
       `Service/web-stable`, `Service/web-canary`; outro `Kind/nome` reprova) e ser **igual** ao canônico. Isso
       cobre o AnalysisTemplate inteiro (métricas, `provider`/`address`, `args`, `interval`, `initialDelay`,
       `count`, `failureLimit`, `inconclusiveLimit`, `consecutiveErrorLimit`, `failureCondition`,
       `timeoutSeconds`, `dryRun`, métrica extra, qualquer campo novo) e o Rollout inteiro (`strategy` com
       passos, pausas com duração exata, análise e `args`; anotações de scrape e porta de métricas do pod
       template; probes, securityContext, réplicas, metadata).
       **Campo livre** (`free_fields`), o único que pode diferir, em cada container dos workloads: `image` (só
       o digest do app, regra de `workloads.rego`; o promote troca o placeholder pelo digest publicado). Desde a
       quarta correção `resources` e `env` são comparados por **igualdade estrita**: `NODE_OPTIONS` (ou qualquer
       variável a mais) reprova; `PORT` (`"8080"`, explícito no Rollout) e `TARGET_URL` (`http://web/`, no
       loadgen) têm valor fixo; `FAULT_RATE` continua **ausente ou `"0"`** na `main` (a entrada
       `FAULT_RATE="0"` sai dos dois lados antes de comparar; outro valor, `valueFrom` ou vazio reprova).
       `envFrom` não é livre. ConfigMap ou Secret com `FAULT_RATE` também reprovam. Documento **sem `kind`**
       reprova. Nenhum outro campo livre foi necessário.
       O cenário `incident` do e2e e o G10 injetam `FAULT_RATE` alto fora da `main` e fora do G7.
     - [`policy/argocd.rego`](../policy/argocd.rego), contra [`policy/data/argocd.json`](../policy/data/argocd.json):
       Application `web` e AppProject `sandbox` **iguais** ao canônico (inclusive `signatureKeys` = exatamente a
       chave atual do release, `5FD637A1ABDCB542`; a chave revogada `8DEEEB6F97019A48` reprova com mensagem
       própria; `sourceRepos`, `destinations`, `clusterResourceWhitelist`, `sources`, `ignoreDifferences` ou
       qualquer campo novo também).
     - Falha fechada: sem `--data policy/data` (ou com o arquivo canônico apagado) **todo** documento reprova.
  4. `conftest test render/deploy render/argocd --combine --namespace presence`
     ([`policy/combined/presence.rego`](../policy/combined/presence.rego)): cada documento canônico de `deploy/` e
     `argocd/` existe **exatamente uma vez** (apagar o arquivo também é afrouxar).
  5. `conftest test render/cluster --combine --namespace cluster` ([`policy/cluster/cluster.rego`](../policy/cluster/cluster.rego)),
     contra [`policy/data/cluster.json`](../policy/data/cluster.json): os values dos charts do sandbox
     (`values-prometheus.yaml`: Service, porta, intervalo e descoberta do scrape; `values-rollouts.yaml`:
     controller; `values-argocd.yaml`) são **iguais** ao canônico; arquivo a mais ou a menos reprova.
  6. Tabela do G9 (`scripts/lib/g9-canonical.js`): o bloco gerado em [G9](#g9-análise-do-canary-bloqueia-no-deploy)
     é igual ao que `policy/data/g9.json` gera, e o **próprio canônico** é coerente (`successCondition` =
     `max_error_rate`, `failureLimit` 0, `count` >= 3, sem `failureCondition`/`inconclusiveLimit`/`dryRun`,
     `consecutiveErrorLimit` <= 4, todo `setWeight` seguido de análise, pausas com duração <= 60 s, anotação
     `prometheus.io/scrape: "true"` e `prometheus.io/port` = porta do container, `FAULT_RATE` só `"0"`).
- **Testes**: `conftest verify` (156 testes OPA) com um negativo para cada variação da revalidação 3
  (`deploy/Kustomization`, `kustomization.yaml`/`.yml`, `Chart.yaml` + `values.yaml`, `.json`/`.jsonnet`, arquivo
  oculto, subdiretório, link simbólico, submódulo, arquivo a mais em `argocd/` e `cluster/`, arquivo ausente,
  `NODE_OPTIONS` no web e no loadgen, `PORT` alterado ou removido, `TARGET_URL` alterado ou removido, `resources`
  alterado, documento sem `kind`, Application sem `source.directory`, com `recurse: true`, com `include` a mais
  ou `*`, com `kustomize`/`helm`) e um negativo para cada variação da revalidação 2
  (`failureCondition "false"` + `inconclusiveLimit`; `address` trocado; `consecutiveErrorLimit 100`;
  `scrape "false"` e anotação removida; porta errada na anotação e no container; pausa de 1000h inserida ou na
  duração existente; `interval`, `initialDelay` e `timeoutSeconds`; métrica extra; campo desconhecido em `spec`,
  `strategy` e `metadata`), cada um conferindo o **caminho e os dois valores** na mensagem; mais três testes
  genéricos (property-style) que percorrem **todo** objeto e toda lista de cada documento canônico de `deploy/`
  e `argocd/` e injetam um campo arbitrário, um item a mais ou trocam cada valor escalar: toda injeção precisa
  reprovar (o mesmo para `cluster/`). Os percursos genéricos são divididos por documento e em fatias
  (índice mod n, cobertura completa por construção): o OPA cancela um teste que passa de 5 s e o conftest
  não expõe `--timeout`; o teste único estourou esse limite no runner do release (run 50435480298). `test/scripts/g9-canonical.test.js` aplica o conjunto do PR #15 +
  `failureCondition` numa cópia do repositório e confere a mensagem de cada campo.
- O mesmo conjunto de regras de `argocd/` e `cluster/` roda no [`bootstrap.sh`](../scripts/bootstrap.sh) (e por
  isso no [`e2e.sh`](../scripts/e2e.sh) e no [`g10.sh`](../scripts/g10.sh)) antes de instalar qualquer coisa
  ([`scripts/check-argocd.sh`](../scripts/check-argocd.sh)), que também confere o fingerprint de
  `argocd/release-signing-key.asc` contra `release_key.fingerprint`: um AppProject sem a chave do release ou
  values diferentes do canônico nunca chegam a ser instalados, e a mensagem diz qual campo divergiu.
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
- **Mudança de critério (quarta correção da Entrega 1, revalidação 3)**: o G7 deixa de ler o diretório de
  trabalho e passa a validar o pacote renderizado da árvore do git, com lista branca de **nomes**; `resources` e
  `env` deixam de ser campos livres (só a imagem é); a Application ganha `source.directory` fixo.
- **Mudança de critério (terceira correção da Entrega 1, PR #15)**: de lista de campos (lista negra) para
  **igualdade estrita** (lista branca) em `deploy/`, `argocd/` e `cluster/`. Antes, `docs/gates.md` prometia
  "AnalysisTemplate e Rollout iguais aos valores canônicos", mas só alguns campos eram comparados; agora é
  verdade. `policy/data/g9.json` passou a guardar os documentos canônicos inteiros (`manifests`) e a lista
  branca (`free_fields`).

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
  reprova qualquer documento de `deploy/` diferente deles, campo a campo (ver G7), o G10 prova que eles
  funcionam, e a tabela abaixo é gerada do mesmo arquivo (`node scripts/g9-table.js --write`; o G7 reprova se ela divergir):

<!-- g9-canonical:start (gerado por scripts/g9-table.js a partir de policy/data/g9.json; não edite à mão) -->
| Item | Valor canônico |
|---|---|
| Critério do G9 | taxa de erro 5xx do canary <= 5% **e** `/healthz` = `ok`, em cada análise |
| Comparação | **igualdade estrita** de cada documento de `deploy/` com `manifests` (`AnalysisTemplate/canary-health`, `Rollout/web`, `Deployment/loadgen`, `Service/web`, `Service/web-stable`, `Service/web-canary`); campo a mais, a menos ou diferente reprova; documento fora da lista reprova |
| Campos livres (lista branca) | em cada container: só `image`; `resources` e `env` iguais ao canônico (FAULT_RATE pode ficar ausente) |
| Arquivos (lista branca de nomes) | `deploy/` = `analysis-template.yaml`, `loadgen.yaml`, `rollout.yaml`, `services.yaml`; `argocd/` = `application.yaml`, `project.yaml`, `release-signing-key.asc`; `cluster/` = `values-argocd.yaml`, `values-prometheus.yaml`, `values-rollouts.yaml`; qualquer outro arquivo reprova (árvore do git) |
| AnalysisTemplate | `canary-health` |
| `error-rate`: condição | `result[0] <= 0.05` (sem `failureCondition`, sem `inconclusiveLimit`) |
| `error-rate`: medições | count 3, interval 10s, initialDelay 20s, failureLimit 0, consecutiveErrorLimit 3 |
| `error-rate`: Prometheus | address `http://prometheus-server.monitoring.svc.cluster.local` |
| `error-rate`: consulta | `(sum(rate(http_errors_total{namespace="sandbox",app="web",rollouts_pod_template_hash="{{args.canary-hash}}"}[30s])) or vector(0)) / sum(rate(http_requests_total{namespace="sandbox",app="web",rollouts_pod_template_hash="{{args.canary-hash}}"}[30s]))` |
| `healthz`: condição | `result == "ok"` (jsonPath `{$.status}`) |
| `healthz`: medições | count 3, interval 10s, failureLimit 0, timeoutSeconds 5 |
| `healthz`: URL | `http://web-canary.sandbox.svc.cluster.local/healthz` |
| Rollout: passos | setWeight 20 → pause 10s → análise canary-health → setWeight 50 → pause 10s → análise canary-health → setWeight 100 → análise canary-health |
| Rollout: scrape | anotações `prometheus.io/scrape: "true"`, `prometheus.io/port: "8080"`, `prometheus.io/path: /metrics`; containerPort 8080 |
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

### G10. Prova de comportamento do G9 (bloqueia no release, antes do promote)
- **Por quê**: o G7 confere a **forma** da configuração; ele compara com o canônico do próprio commit, então
  quem altera política e canônico juntos passa nele. O G10 confere o **comportamento**: não lê política nem
  canônico, só instala a configuração candidata e mede se o G9 dela reprova um canary ruim e aprova um bom.
  É a segunda linha da defesa em profundidade.
- **Quando roda**: no job `g10` do [`release.yml`](../.github/workflows/release.yml) (`needs: [gates, image]`;
  o `promote` tem `needs: g10` e só segue com `success`), **só** quando o diff entre o `source_commit` da última
  promoção assinada pela chave atual em `env/sandbox` (`promotion.json`) e o SHA do release toca `deploy/`,
  `cluster/`, `argocd/`, `policy/`, o instalador (`scripts/bootstrap.sh`, `scripts/check-argocd.sh`,
  `scripts/g10.sh`) ou o renderizador (`scripts/render.js`, `scripts/lib/render.js`). Mudança só de código do app: `G10.json` com `status: skip` e o motivo (~20 s). Sem promoção
  anterior assinada pela chave atual, ou com o commit base fora do histórico, roda (na dúvida, prova).
  Lógica em [`scripts/lib/g10.js`](../scripts/lib/g10.js) (`plan`).
- **Como** ([`scripts/g10.sh`](../scripts/g10.sh), reaproveitando o `bootstrap.sh`, o `rollback-times.js` e o
  resumo das AnalysisRuns do G9):
  1. kind efêmero (`esteira-g10`, kubeconfig próprio) com Argo Rollouts e Prometheus instalados com os values de
     `cluster/` **do candidato** (`bootstrap.sh` com `SKIP_ARGOCD=1`; o `check-argocd.sh` confere antes);
  2. o **pacote renderizado** do candidato (`scripts/render.js --strict`, o mesmo do G7, checksum no log como
     `G10 pacote: sha256:...` e em `G10.json`, `g10.package_sha256`) aplicado com `kubectl` (só a imagem e o env
     do Rollout trocados) com `FAULT_RATE=0`: versão estável. Árvore fora da lista branca falha antes do kind;
  3. nova revisão com `FAULT_RATE=0.5`: o canary **precisa abortar** e voltar 100% à versão estável (até 8 min);
  4. nova revisão com `FAULT_RATE=0` (`G10_PHASE` diferente, para não ser um rollback instantâneo): o canary
     **precisa chegar a 100%** (até 10 min).
  O Argo CD fica fora de propósito: o G10 prova o G9 (Rollouts + Prometheus + AnalysisTemplate + Rollout); a
  verificação de assinatura tem testes próprios (`unsigned`, `smoke` com `expect: refused`). Aplicar direto não
  exige push de branch nem chave efêmera (o cenário `incident` precisa das duas), roda igual local e no Actions e
  não disputa o lock `env-sandbox` com o promote. No release a imagem é a que o job `imagem + G8` publicou (por
  digest); local, o script constrói e faz `kind load`.
- **Falha**: a fase com falha não aborta (ex.: `promoted`, o caso do QA) ou fica presa (`timeout`, ex.: pausa de
  1000h), o rollback não se confirma, ou o canary sadio não chega a 100%: `G10` = `fail`, o job fica vermelho,
  o `promote` é pulado e `env/sandbox` não muda. O `promote.sh` ainda exige o `G10.json` deste SHA e deste run
  (`pass` ou `skip`).
- **Evidência**: `G10.json` (`measured.value` = erro máximo medido na fase com falha; campo `g10` com o gatilho,
  o desfecho e as medições de cada fase), `g10-falha.json`, `g10-sadia.json`, `g10-analysisruns-*.json`,
  `g10-rollout-final.yaml` (artifact `gates-report-g10`; schema em [`evidence-schema.md`](evidence-schema.md)).
- **Custo**: ~12 min de Actions por release que muda configuração (kind + 2 charts + 3 deploys); ~20 s quando pula.
- **Modos** (local e `e2e-cluster` com `scenario: g10`): `G10_FORCE=1` roda sem mudança de configuração;
  `G10_SKIP_G7=1` instala a configuração **sem** o G7 (`SKIP_POLICY_CHECK=1` no bootstrap; nunca no release);
  `G10_EXPECT=fail` faz o script sair 0 quando o G10 reprova (teste negativo verde, `G10.json` continua `fail`).
- **Prova local (2026-12-18, Docker Desktop, kind `esteira-g10`)**:

  | Configuração | G7 | G10 | Fase `FAULT_RATE=0.5` | Fase `FAULT_RATE=0` | Duração |
  |---|---|---|---|---|---|
  | canônica (este commit), `G10_FORCE=1` | pass | **pass** | `aborted` + rollback (erro máx. 46,27%, 1ª análise) | `promoted` (0,00%, 3 análises) | 4,4 min |
  | `deploy/analysis-template.yaml` de `0fb2abd` (`failureCondition: "false"` + `inconclusiveLimit: 3`), `G10_SKIP_G7=1` | **fail** (`failureCondition` e `inconclusiveLimit` fora da lista branca) | **fail** | `promoted`: erro de **53,82%** chegou a 100% (3 análises `Successful`), o mesmo defeito do run 50402975515 | `promoted` | 6,1 min |
  | diff completo do PR #15 (endereço falso, `consecutiveErrorLimit: 100`, `failureCondition: "false"`, `inconclusiveLimit: 100`, scrape `"false"`, pausa de 1000h), `G10_SKIP_G7=1`, timeouts 300 s | **fail** | **fail** | `aborted` (sem métrica registrada: o endereço falso dá erro na consulta) | `aborted`: a versão sadia não chega a 100% | 1,9 min |

  Com o G7 desligado, o G10 sozinho reprovou a configuração que o QA levou até o cluster: defesa em profundidade.

  Correção 4 (2026-12-19, pacote renderizado `sha256:de4e682c…`, o mesmo checksum no G7 e no promote local):
  canônica com `G10_FORCE=1` **pass** (`FAULT_RATE=0.5`: `aborted` + rollback, erro máx. 54,01%; `FAULT_RATE=0`:
  `promoted`, 0,00%, 3 análises; 4,5 min); o mesmo commit com `deploy/Kustomization` **falha no render**, antes de
  criar o kind (`deploy/Kustomization: arquivo fora da lista branca`).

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
arquitetura), integridade da configuração de deploy (segunda correção, PR #11) e igualdade estrita / lista
branca em `deploy/`, `argocd/` e `cluster/` (terceira correção, PR #15). O G10 é um gate **novo** (terceira
correção). O critério do G9 não mudou: os valores dele moram em `policy/data/g9.json` (agora os documentos
canônicos inteiros), de onde a tabela do G9 é gerada.
