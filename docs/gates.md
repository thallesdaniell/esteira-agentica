# Catálogo de gates determinísticos

Na Entrega 1 só gates determinísticos decidem se o deploy sai: mesma entrada, mesmo veredito, sem IA.
Este arquivo é o catálogo humano. O catálogo executável fica em
[`scripts/gates-catalog.js`](../scripts/gates-catalog.js). Os dois mudam juntos, e mudar um **critério**
exige aprovação do dono (CODEOWNERS).

## Onde fica o ponto de bloqueio

**Atualização (2026-12-27):** o repositório é **público** e a `main` tem **branch protection ativa** (ver
[Branch protection da `main`](#branch-protection-da-main-ativa-desde-2026-12-27)). O texto abaixo descreve a fase em que o
repositório era **privado numa conta gratuita**. Naquela época tentamos configurar branch protection e rulesets
pela API e o GitHub recusou nos dois casos:

```
PUT  /repos/thallesdaniell/esteira-agentica/branches/main/protection
POST /repos/thallesdaniell/esteira-agentica/rulesets
-> 403 "Upgrade to GitHub Pro or make this repository public to enable this feature."
```

Consequência na época: o GitHub não impedia o merge de um PR vermelho nem um push direto na `main` ou em
qualquer outro branch. Por isso o cluster **não lê a `main`**, e isso continua valendo: o Argo CD só segue
`env/sandbox`, assinado pelo promote. Hoje a `main` exige PR com `perimeter-guard` e `gates / G1-G7` verdes,
e os outros branches (`env/sandbox`, `learning-data`, `dora`, `incident/*`) têm rulesets só de fast-forward,
sem PR nem checks (correção 12, ver [Modelo de ameaça dos quatro branches](#modelo-de-ameaça-dos-quatro-branches-correção-12)).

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
  img --> g10["G10 (todo release)<br/>kind com a configuração e a imagem candidatas:<br/>FAULT_RATE 0.5 precisa abortar<br/>(app informando o erro que o loadgen viu),<br/>FAULT_RATE 0 precisa chegar a 100%"]
  g10 -->|pass| prom["promote<br/>confere ref, ancestral da main,<br/>G1-G8 e G10 do SHA neste run;<br/>renderiza o pacote do SHA (checksum = G7 = G10),<br/>fixa o digest, commit ASSINADO (GPG)"]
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
   A chave **privada** fica no secret `RELEASE_GPG_PRIVATE_KEY` do repositório (gerada fora do repositório e
   cadastrada com `gh secret set`), mais uma cópia de backup do dono fora do repositório. A chave atual é de
   2026-12-26 (keyID `997B73D42BED2261`); as anteriores, `5FD637A1ABDCB542` e `8DEEEB6F97019A48`, estão revogadas: ver
   [Rotação da chave do release](#rotação-da-chave-do-release).
3. Só o job `promote` do [`release.yml`](../.github/workflows/release.yml) escreve em `env/sandbox`
   ([`scripts/promote.sh`](../scripts/promote.sh)). Antes de assinar ele confere, e qualquer falha
   aborta sem escrever nada:
   - o run é da `main` (`github.ref == refs/heads/main`; o release não tem mais `workflow_dispatch`);
   - `git merge-base --is-ancestor <sha> origin/main`;
   - os relatórios `G1`-`G8` e `G10` (`gates-report-release-a<n>`, `gates-report-image-a<n>` e `gates-report-g10-a<n>`,
     `<n>` = `run_attempt` da tentativa que produziu o resultado usado; o promote lê o nome de
     `needs.<job>.outputs.report_artifact`, nunca um nome fixo) são
     **desse SHA e deste run** e todos passaram (desde a correção 5 o `G10` não pode vir `skip`) ([`scripts/lib/promote.js`](../scripts/lib/promote.js), `verifyGateReports`);
   - os rulesets ativos são os versionados (`scripts/rulesets-check.js`, correção 12; ligada por `drift_check`);
   - o SHA não é mais antigo que o código já promovido (re-run de um release velho não faz downgrade;
     para voltar versão, revert na `main`);
   - a chave do secret é a mesma da chave pública versionada.

   Depois renderiza o **pacote** daquele SHA (não da ponta da `main`; ver
   [Uma renderização](#uma-renderização-o-pacote-é-a-unidade-validada-testada-e-promovida)), confere que o
   checksum é o mesmo que o G7 validou e o G10 testou neste run, troca a imagem do app pelo digest
   que o job de imagem publicou (a imagem do loadgen, fixada no canônico, fica como está), grava `promotion.json` (código, imagem, gates, run, promoção anterior)
   e cria o commit com `git commit-tree -S` em cima do `env/sandbox` atual. O próprio job verifica a
   assinatura (`git verify-commit`) antes do push.
4. A imagem só é publicada depois dos gates: o job `imagem + G8` tem `needs: gates` (G1-G7). Build,
   G8, W1 e W2 rodam na imagem local; o push para o GHCR só acontece com G8 verde. O digest que o
   registry devolve é o que o promote escreve. G7 só aceita a imagem
   `ghcr.io/thallesdaniell/esteira-agentica` **por digest** (`@sha256:`), então nenhum manifest pode
   apontar para outra imagem ou para uma tag mutável. A única exceção (correção 5) é o
   `Deployment/loadgen`, que só aceita **exatamente** o digest de `loadgen.image` em `policy/data/g9.json`
   (a imagem do medidor externo, ver [Sinal externo](#sinal-externo-o-sistema-sob-teste-não-produz-a-evidência-que-o-aprova)). Na `main`, `deploy/` usa o digest placeholder
   (64 zeros); só o promote coloca o digest real.
5. G10 (prova de comportamento do G9) roda **antes** do promote, em **todo** release (correção 5): num kind
   efêmero com a configuração e a imagem candidatas, um canary com `FAULT_RATE=0.5` precisa abortar e
   voltar à versão estável (com o app informando pelo menos metade do erro que o loadgen viu) e um canary
   sadio precisa chegar a 100%. Se não, o promote é pulado.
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
  commit sem assinatura no branch que o Argo CD segue (Rollout sem `limits`, o manifest do QA), força o refresh e
  exige, por 60 s depois de o Argo CD enxergar o commit: o erro de verificação GPG nas condições da
  Application, o último sync aplicado ainda na promoção assinada e os `limits` ainda no Rollout do
  cluster. Desde a correção 12 esse branch é descartável (`e2e-unsigned/<run>-a<tentativa>`, criado no topo
  assinado de `env/sandbox` e apagado no fim), porque o ruleset não deixa devolver `env/sandbox` com force push; a
  regra testada é a mesma, `signatureKeys` vale para o AppProject inteiro. Evidência:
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

- **O app escrevia a própria nota** (revalidação 4 do QA, commit `d91e2d5`, só `src/metrics.js`): o contador
  `http_errors_total` passou a subir no máximo 1 vez por rota e status. O G9 media
  `http_errors_total/http_requests_total`, contadores do **próprio app**; o G7 não viu (nenhum manifesto mudou),
  o G10 foi pulado ("só código do app") e um canary com **60% de 500** foi promovido com o G9 medindo **0%**
  ([release 50493098047](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50493098047),
  [incidente 50493955562](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50493955562)).
  Correção (quinta): [sinal externo](#sinal-externo-o-sistema-sob-teste-não-produz-a-evidência-que-o-aprova),
  conferência cruzada app x loadgen no G9, G10 em todo release e YAML estrito no G7.

- **O app forjou a série do medidor** (revalidação 5 do QA, commit `1bad280`, só `src/`): o Prometheus raspava
  os pods com o `honor_labels: true` padrão do chart, então os rótulos **publicados pelo pod** venciam os da
  descoberta. O app passou a publicar `loadgen_requests_total{app="loadgen",target="canary"}` e um
  `http_requests_total{route="/"}` inflado (ambos `Date.now() × 10`), e a responder 500 em 60% do `GET /` só no
  cluster e só sem `FAULT_RATE`. As consultas do G9 filtravam por `app="loadgen"` e
  `rollouts_pod_template_hash`, rótulos que o pod conseguia escrever: o denominador do `error-rate` e os dois
  lados da conferência cruzada foram diluídos, o G10 passou (a fase `FAULT_RATE=0.5` desliga o bug e a fase
  `FAULT_RATE=0` foi diluída) e o canary com 60% de 500 foi promovido com o **G9 em 0,33%**
  ([release 50502545361](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50502545361),
  deploy `8689190894`, [DORA 50505599303](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50505599303)).
  Correção (sexta): [integridade das séries](#integridade-das-séries-de-evidência-correção-6), tolerância da
  divergência relativa ao erro, loadgen menos reconhecível e [modelo de ameaça](#modelo-de-ameaça) explícito.

- **O medidor contava só 5xx** (revalidação 6 do QA, commit `cf3f732`, só `src/app.js`): o handler passou a
  rotear por `req.url` em vez de `new URL(req.url, …).pathname`, e `/` com query string (5 das 8 variantes de `/`
  que o loadgen manda, ~62% do tráfego de `/`) passou a responder **404**. O `classify` do loadgen tratava todo
  status < 500 como sucesso, e o app só contava erro >= 500 e ainda jogava os 404 em `route="other"`; a
  conferência cruzada ficou 0% x 0%, o G10 passou e o release
  [50572714958](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50572714958) promoveu com o
  **G9 em 0,00%** (deploy `8698031920`, marcado `qa-attack` no `learning-data` `d4319cc` e fora do DORA).
  Causa: o sinal de sucesso era "não é 5xx", e não "é a resposta esperada". Correção (sétima):
  [sinal de sucesso](#modelo-de-ameaça) explícito no medidor (status e corpo esperados por rota; 3xx, 4xx e corpo
  inválido viram `kind="unexpected_status"` e entram no `error-rate`), o app conta como erro toda resposta
  não-2xx em rota conhecida (rota pelo pathname da URL crua), o G10 injeta também uma falta **4xx**
  (`FAULT_STATUS=404`) que precisa abortar, e o G1 testa `/` com query de campanha e de paginação.

#### Sinal externo: o sistema sob teste não produz a evidência que o aprova

**Princípio.** Um gate não pode aprovar com base num número que o próprio sistema sob teste escreve: se o
código avaliado muda, a evidência muda junto. Por isso, desde a correção 5:

1. **Erro medido de fora.** O `error-rate` do G9 é a contagem do **cliente**: o loadgen
   ([`loadgen/loadgen.js`](../loadgen/loadgen.js)) conta, por alvo, as requisições e as falhas (resposta 5xx,
   erro de conexão ou timeout e, desde a correção 7, **qualquer resposta fora do esperado**; desde a correção 8,
   o esperado é o **contrato completo da rota** em [`loadgen/contract.json`](../loadgen/contract.json):
   `kind="unexpected_status"` com `class` `2xx_other`, `3xx`, `4xx` ou `body`) e expõe `loadgen_requests_total{target}` e
   `loadgen_errors_total{target,kind}` ao Prometheus. Ele gera tráfego no service compartilhado (`web`) **e** no
   service do canary que o Rollout já define (`web-canary`, seletor gerenciado pelo Argo Rollouts): o erro do
   alvo `canary` é atribuído ao canary pelo roteamento do Argo Rollouts, não por um rótulo que o app escreve.
2. **O medidor não muda num commit do app.** O loadgen tem imagem **própria**
   (`ghcr.io/thallesdaniell/esteira-agentica-loadgen`), fixada por digest no canônico (`policy/data/g9.json`,
   bloco `loadgen`; `Deployment/loadgen` sem campo livre). A fonte fica em `loadgen/`, que entrou na lista branca
   de nomes do G7 (`tree_whitelist.loadgen`) e no [CODEOWNERS](../.github/CODEOWNERS); o G7 confere que o
   checksum da fonte no commit é o `loadgen.source_sha256` do canônico, e o G10 confere que a imagem fixada tem
   o rótulo `esteira.loadgen.source` com esse checksum. Mudar o loadgen = publicar a imagem
   ([`loadgen-image.yml`](../.github/workflows/loadgen-image.yml)) e fixar com
   `node scripts/loadgen-pin.js pin --image <ref@sha256>` (área de CODEOWNERS).
3. **Conferência cruzada.** O AnalysisTemplate ganhou a métrica `app-divergence` = (erro informado pelo app nos
   pods do canary, rota `/`) − (erro visto pelo loadgen no alvo `canary`), na mesma janela de 30 s. Fora da
   tolerância a análise falha (rollback): **±5 pontos percentuais** na correção 5; desde a correção 6,
   **±max(5 p.p., 25% do erro do loadgen)** (ver [abaixo](#tolerância-da-divergência-max5-pp-25-do-erro-correção-6)). Instrumentação quebrada ou adulterada do app vira
   falha do G9, e a divergência fica registrada lado a lado em cada medição (`G9.json`/`G10.json`, campo `pairs`).
4. **Prova no release.** O G10 roda em todo release com a imagem candidata e, além de exigir o abort com
   `FAULT_RATE=0.5`, exige que o app informe pelo menos 50% do erro que o loadgen viu na medição de pior erro:
   reproduzir `d91e2d5` reprova no G10, antes do deploy.

**Por que 5 pontos percentuais (decisão do CTO, 2026-12-19; a proposta inicial era 2 p.p.).** O limite é o mesmo
do orçamento de erro do G9 (5%). Motivo: no G10 canônico, com `FAULT_RATE=0.5`, a divergência de um app honesto
foi **1,85 p.p.** (loadgen 49,30% x app 51,15%), perto demais de 2 p.p. e com risco de falso vermelho
intermitente. O ruído vem de amostragem e do desencontro das janelas: o loadgen manda ~40 req/s por alvo
(~1.200 requisições no alvo `canary` em 30 s) e as duas taxas medem a mesma distribuição em amostras que se
sobrepõem (o app vê o alvo `canary` mais a sua parte do `shared`); o desvio-padrão da diferença é no máximo
√(p(1−p)/n): ~0,6 p.p. com p = 5% e ~1,4 p.p. com p = 50%. Com 5 p.p. o limite fica a > 3 desvios mesmo com
erro de 50%, então um app honesto não reprova por ruído em nenhum regime. Continua pegando o caso
`d91e2d5`: divergência de **-45,93 p.p.** (loadgen 45,93% x app 0,00%), nove vezes o limite.
**Custo aceito:** um app pode subnotificar até 5 p.p. sem reprovar na divergência; como o `error-rate` (medido
pelo loadgen) já reprova acima de 5%, a subnotificação não esconde um canary acima do orçamento, só deixa a
métrica do app imprecisa nessa faixa. No G10, a regra própria (app informa >= 50% do erro visto pelo loadgen
com `FAULT_RATE=0.5`) continua pegando instrumentação quebrada antes do deploy.

#### Integridade das séries de evidência (correção 6)

**Princípio.** Além de o sistema sob teste não produzir a evidência, ele também não pode **rotular** nem
**injetar** séries que se passem pela evidência. O `1bad280` mostrou o furo: o medidor era externo, mas o
Prometheus aceitava do pod do app rótulos (`app="loadgen"`) e séries (`loadgen_requests_total`) que as consultas
do G9 tratavam como do loadgen. Agora:

1. **Scrape** ([`cluster/values-prometheus.yaml`](../cluster/values-prometheus.yaml), canônico em
   `policy/data/cluster.json`):
   - job **`loadgen`** só para os pods do loadgen, selecionados pela **descoberta**
     (`__meta_kubernetes_namespace` = `sandbox` e `__meta_kubernetes_pod_label_app` = `loadgen`; os rótulos do pod
     vêm do manifesto, fixado pelo G7), `honor_labels: false`, e só aceita `loadgen_(requests|errors)_total`;
   - job **`kubernetes-pods`** (o app e os demais pods anotados): `honor_labels: false` (rótulo publicado pelo pod
     que colide com um da descoberta vira `exported_<nome>` e **nunca** sobrescreve `job`, `namespace`, `pod` nem
     os rótulos do pod) e `metric_relabel_configs` que **descarta** toda série `loadgen_*`;
   - `honor_timestamps: false` nos dois (o pod não escolhe o horário da amostra);
   - os outros 8 jobs padrão do chart (vários com `honor_labels: true`) ficam **desligados**: o chart 31.x
     **mescla** o mapa `scrapeConfigs` com os padrões, então cada job padrão precisa aparecer no values.
2. **Consultas** (AnalysisTemplate, canônico em `policy/data/g9.json`): filtram só por rótulos que o Prometheus
   escreve a partir da descoberta. Loadgen: `{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}`
   (`target` e `route` são conteúdo da série do medidor, que só o job `loadgen` aceita). App:
   `{job="kubernetes-pods",namespace="sandbox",pod=~"web-{{args.canary-hash}}-[a-z0-9]+",route="/"}` (os pods do
   canary pelo **nome**, vindo da descoberta: o ReplicaSet do canary é `web-<canary-hash>`). Saíram `app` e
   `rollouts_pod_template_hash`.
3. **Política** (G7): além da igualdade estrita, [`policy/cluster/cluster.rego`](../policy/cluster/cluster.rego) tem
   regras **semânticas** que valem mesmo com o canônico mudado junto: todo job ligado com `honor_labels: false` e
   `honor_timestamps: false` explícitos; todo job padrão do chart declarado; job `loadgen` ligado, só no namespace
   `sandbox`, com o seletor por descoberta; todo outro job com o descarte de `loadgen_*`; nada de
   `extraScrapeConfigs`, `scrapeConfigFiles` ou `serverFiles."prometheus.yml".scrape_configs`. Do lado das
   consultas, `scripts/lib/g9-canonical.js` (`selectorErrors`) reprova no G7 um seletor do G9 que não seja
   exatamente o de cima (ex.: voltar a filtrar por `app="loadgen"`).
4. **Comportamento** (G10): ao fim de cada fase, o G10 consulta o Prometheus do kind
   (`count by (job, namespace, pod, …) ({__name__=~"loadgen_.*"})`, registrada no log) e reprova se alguma série
   `loadgen_*` vier de outro job ou de pod que não seja `loadgen-*`, ou se não houver série do loadgen.

O que **continua** sendo do app e pode mentir: `http_*_total` do próprio pod. É para isso que serve a conferência
cruzada: se o app inflar o denominador (como o `1bad280` fazia), a taxa informada por ele cai para ~0% e a
divergência com o loadgen (~60%) reprova; o `error-rate` do G9 já não depende do app.

#### Tolerância da divergência: max(5 p.p., 25% do erro) (correção 6)

A tolerância fixa de 5 p.p. ficou apertada em incidente legítimo: com erro alto as duas taxas medem amostras
diferentes (o app vê o alvo `canary` mais a sua parte do `shared`; as janelas não coincidem), e a divergência de
um app honesto chegou a **4,86 p.p.** ([run 50505233477](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50505233477),
incidente com ~55% de erro). Agora a tolerância é **max(5 p.p., 25% do erro visto pelo loadgen)**: a consulta
`app-divergence` divide (app − loadgen) por `clamp_min(0.25 × loadgen, 0.05)` e a condição é
`result[0] >= -1 && result[0] <= 1` (`max_divergence` = 0.05 e `max_divergence_relative` = 0.25 em
`policy/data/g9.json`; o G7 confere que a consulta usa esses dois números). No log, cada par mostra a divergência
em p.p., a tolerância e a razão: `loadgen 60.00% | app 0.20% | divergência -59.80 p.p. (tolerância 15.00 p.p., -3.99x)`.

| Caso | Loadgen | App | Divergência | Tolerância | Resultado |
|---|---|---|---|---|---|
| `d91e2d5` (app esconde o erro) | 47% | 0% | −47 p.p. | 11,75 p.p. | **reprova** (−4,0x) |
| incidente legítimo | 55% | 50% | −5 p.p. | 13,75 p.p. | passa pela divergência (−0,36x); reprova pelo `error-rate` |
| run 50505233477 | ~55% | ~60% | 4,86 p.p. | ~13,8 p.p. | passa pela divergência |
| G10 canônico (`FAULT_RATE=0.5`) | 49,30% | 51,15% | 1,85 p.p. | 12,3 p.p. | passa |
| erro baixo, app exagera | 2% | 8% | 6 p.p. | 5 p.p. (piso) | **reprova** |
| app informa 2/3 do erro | 60% | 40% | −20 p.p. | 15 p.p. | **reprova** |

**Custo aceito:** com erro alto o app pode subnotificar até 25% do erro sem reprovar na divergência; o
`error-rate` (medido pelo loadgen) já reprova qualquer canary acima de 5%, então isso não deixa passar canary
ruim, só deixa a métrica do app imprecisa nessa faixa. No G10 continua valendo a regra própria (app informa >= 50%
do erro do loadgen com `FAULT_RATE=0.5`). Testes: `test/scripts/g9-canonical.test.js` (a mesma conta da consulta)
e `test/scripts/analysis.test.js`.

#### Loadgen menos reconhecível (correção 6) e o limite disso

O loadgen agora usa conexões **keep-alive** (pool reciclado a cada **1 s**, para que pods novos do canary recebam
conexões; com 5 s a prova local mostrou o alvo `canary` ainda batendo na estável por conexões antigas logo depois da
troca do seletor, e o erro da 1ª análise com `FAULT_RATE=0.5` caiu para 41%; o `agent: false` da correção 5 existia porque keep-alive sem reciclar prendia o tráfego nos pods
antigos), **user-agent e cabeçalhos de navegador** sorteados de uma lista e **rotas variadas entre as que o app
serve** (`/` com e sem query string de campanha/paginação, ~85%, e `/healthz`, ~15%). As contagens saem por rota
(`route`) e o G9 usa só `route="/"`, então o `/healthz` não dilui o erro. **Indistinguibilidade total não é
alcançável**: o loadgen roda dentro do cluster, com IP de pod, ritmo regular e um conjunto finito de rotas e
cabeçalhos; o app ainda pode ler `FAULT_RATE`, `KUBERNETES_SERVICE_HOST` ou o host do kind. Isso só encarece um
*defeat device*; não o impede (ver [modelo de ameaça](#modelo-de-ameaça), risco residual i).

Mudar o loadgen muda a imagem: a fonte nova tem checksum `sha256:43cce9ad…` (`loadgen.source_sha256`, conferido
pelo G7); o `loadgen-image.yml` do PR #28 ([run 50565818219](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50565818219),
G8 0 CRITICAL/HIGH) publicou `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:bd30abece1d1c355b82b8e8dc1ac5797bae282f2fd1b8f1f9979fe96bd344a7c`
com o rótulo `esteira.loadgen.source` = essa fonte, fixado no canônico com `node scripts/loadgen-pin.js pin`.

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
- o cenário `incident` (parte do topo de `env/sandbox`) e, até a correção 12, o `unsigned` rodam no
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
  `promote` do release e o cenário `incident` (o `unsigned` saiu na correção 12: não escreve mais em
  `env/sandbox`). Nesse grupo o limite continua valendo: se o
  `promote` estiver pendente e chegar um terceiro (outro `incident`), o `promote` pendente é
  cancelado e o release fica vermelho, sem promover; basta rodar de novo depois. Disparar o `incident`
  um de cada vez evita o caso;
- **o `incident` segura `env-sandbox` pelo job inteiro**, inclusive no bootstrap do kind (~10 min no total):
  a concurrency do GitHub é pega antes do job começar e o cluster vive dentro do job, então não dá para pegar o
  lock só depois do bootstrap sem separar o e2e em jobs (o kind não sobrevive entre jobs). Um release que
  chegue ao `promote` nesse intervalo espera até ~10 min. Aceito: o `incident` é um teste manual e raro.

**Release só de push na `main` (intencional).** O `release.yml` não tem `workflow_dispatch`: antes, um
dispatch a partir de outro branch rodava o release com `github.ref` desse branch e podia promover um SHA que
não está na `main`. Hoje o release só sai de um push na `main` (e o `promote` ainda confere
`github.ref == refs/heads/main` e que o SHA está na `main`). Consequência: a prova de concorrência entre o
release e o e2e (e a prova do canary no release) exige um push na `main`; não dá para disparar à mão.

### Modelo de ameaça

**Sinal de sucesso: o CONTRATO completo por rota conhecida (correção 8, revalidação 7, `9d66b49`).** Regra daqui
em diante: o sucesso de uma requisição conhecida é definido por um **contrato completo** (status, content-type e
corpo válido), não por uma lista de exceções ("2xx menos isto, menos aquilo"). Na correção 7 o esperado de `/` era só
"qualquer 2xx" (e o app só contava não-2xx); o `9d66b49` fez `/` devolver **200 com corpo vazio**
(`res.end(info.body)`, propriedade inexistente) e foi promovido com o G9 em **0,00%** (release 50624233204); 200 com
JSON truncado, 200 com HTML de erro e 204 também passavam. Agora o contrato é um arquivo **único e versionado**,
[`loadgen/contract.json`](../loadgen/contract.json), aplicado por [`loadgen/contract.js`](../loadgen/contract.js):

| Rota | Status | Content-type | Corpo |
|---|---|---|---|
| `/` | **200 exato** (204 ou outro 2xx = erro, `class="2xx_other"`) | `application/json` (parâmetros como `charset` ignorados) | JSON objeto com `name === "esteira-agentica"`, `commit` casando `^[0-9a-f]{40}$` (SHA completo do git) e `version` casando **semver** (correção 9); **schema fechado**: exatamente `name`, `version` e `commit`, campo a mais (ex.: `DB_PASSWORD`) é erro (correção 9; na correção 8 campo a mais era aceito e `commit`/`version` só precisavam ser strings não vazias) |
| `/healthz` | 200 exato | (o contrato de antes: não exige) | exatamente `{"status":"ok"}` |

**Charset.** O content-type é conferido só pelo tipo de mídia: `charset` diferente de `utf-8` (ou ausente) é
**aceito**, por decisão de escopo da correção 9: o produto não define charset, então o contrato também não. O corpo é
lido como UTF-8 pelo loadgen e pelo app.

**Identidade do build: formato no contrato, VALOR contra a fonte de verdade da esteira (correção 9, revalidação 8,
`285f4c3`).** O `285f4c3` moveu o `ARG GIT_SHA` do `Dockerfile` para o estágio `deps`: a imagem passou a responder
`commit` vazio/`"unknown"` e foi promovida com G9 e G10 em **0,00%** (release 50693333781), porque o contrato só
exigia string não vazia; um commit de **outro build** também passaria, e um campo extra (`DB_PASSWORD`) também. Regra
daqui em diante: **a identidade do build é verificada contra a fonte de verdade da esteira (o SHA do release), não
só o formato.** Três camadas:
1. **Contrato (formato e schema).** `commit` = `^[0-9a-f]{40}$`, `version` = semver e schema fechado, no mesmo
   arquivo único (loadgen, app e G1 leem; piso no rego: os padrões exatos e `exact: true`, mesmo com o canônico
   mudado junto).
2. **App falha cedo, em qualquer ambiente.** `GIT_SHA` ausente, `"unknown"` ou fora do padrão faz o processo sair
   com erro antes de escutar ([`src/server.js`](../src/server.js), `identityErrors`): o pod nunca fica pronto e o
   canary não avança. Até a correção 9 a guarda só valia com `NODE_ENV=production`; a revalidação 9 (`70c85c6`)
   trocou o `ENV` da imagem para `development` e desligou a guarda. Desde a correção 10 ela é **incondicional** (os
   testes passam um SHA válido de fixture) e o `ENV` da imagem é conferido no G7 e no artefato publicado (ver
   [Correção 10](#correção-10-guarda-que-não-depende-de-configuração-sem-gate)).
3. **Identidade igual ao release** ([`scripts/identity.js`](../scripts/identity.js),
   [`scripts/lib/identity.js`](../scripts/lib/identity.js)): a imagem candidata precisa responder `commit` = SHA
   completo do commit do release e `version` = `version` do `package.json` **desse commit** (`git show
   <sha>:package.json`). O esperado vem do CI (`github.sha`, `GATE_COMMIT`), **nunca da imagem**. Roda em dois
   lugares: no **G10**, antes do kind, com `docker run` da imagem candidata (e num pod do cluster depois da fase
   estável), e no **deploy** (`e2e`, cenário `canary`), num pod pronto do canary **antes do passo `setWeight: 100`**
   (pega o Argo CD servindo imagem diferente da testada no G10). Divergência reprova: no G10 o job fica vermelho e o
   `promote` é pulado; no deploy o Rollout é abortado (rollback) e o e2e reprova. O SHA esperado chega ao e2e pelo
   CI (input `expected_commit` do `e2e-cluster.yml`, `${{ github.sha }}` no `release.yml`), não por campo no
   manifesto: os manifestos canônicos não mudaram e o G7 continua estrito (`GIT_SHA` no `Rollout/web` reprova,
   variação `git-sha-no-rollout`). O corpo da resposta não vai para relatório nem artefato (um campo extra pode ser
   segredo): só `commit`, `version` e os **nomes** dos campos.

Violação de content-type ou corpo é `class="body"`; status fora do contrato é `class` `3xx`/`4xx` (5xx continua
`kind="status_5xx"`). Quem lê o mesmo arquivo: o **loadgen** (`classify`; tudo vira
`loadgen_errors_total{kind=…}` e a consulta do `error-rate` soma todos os `kind`); o **app** (ver abaixo); os
**testes do G1** (`test/app.test.js` valida a resposta real de `/`, com e sem query string, e de `/healthz` contra o
contrato); e o **G10** (falta `FAULT_BODY=empty`, e o checksum e as rotas do contrato do pacote candidato em
`G10.json`, `g10.contract`). Rota fora do contrato: só a faixa 2xx é sucesso.

**Como o contrato chega ao medidor.** O arquivo fica em `loadgen/`, então: entra na **lista branca de nomes** do G7
(`tree_whitelist.loadgen` = `Dockerfile`, `contract.js`, `contract.json`, `loadgen.js`); entra no **checksum da fonte**
do loadgen (`loadgen.source_sha256`, conferido pelo G7) e na **imagem** do medidor (`COPY` no `loadgen/Dockerfile`),
então mudar o contrato muda o rótulo `esteira.loadgen.source` e o digest a fixar; e o G7 compara o arquivo por
**igualdade estrita** com a cópia canônica `contract` de `policy/data/g9.json`
([`policy/contract/contract.rego`](../policy/contract/contract.rego), passo `conftest contrato`), mais um **piso**
que vale mesmo se arquivo, canônico, checksum e tabela mudarem juntos (`/` = 200 exato, `application/json`, objeto
com `name`, `version` e `commit`; desde a correção 9, `patterns.commit` = `^[0-9a-f]{40}$` e `patterns.version` = o
semver exatos e `exact: true` em `/`; `/healthz` = 200 com exatamente `{"status":"ok"}`). Um commit não afrouxa o
contrato junto com o bug sem passar pelo dono (CODEOWNERS em `loadgen/` e `policy/`) e sem reprovar no piso. A
imagem do app também leva `loadgen/contract.{js,json}` (`.dockerignore` e `Dockerfile`), só para o app conferir a si
mesmo.

**O app conta como erro a resposta que ele mesmo dá fora do contrato** (item 2 do pedido; custo baixo, feito no app).
O handler registra o que **de fato** escreve (status, content-type e até 4 KiB do corpo, via `writeHead`/`write`/`end`)
e, no `end`, confere contra o contrato da rota (tirada do pathname da URL crua, não do roteamento do handler). Em rota
conhecida, resposta fora do contrato é `http_errors_total{route,status}` (inclusive `status="200"`); em
`route="other"`, só 5xx (404 de rota desconhecida continua não sendo erro do app). Com a linha do `9d66b49` aplicada
sobre este app, o próprio app passa a contar os 200 vazios. A decisão do G9 continua sendo do **loadgen**: o sinal do
app só confere (conferência cruzada e regra do G10 de o app informar >= 50% do erro).

**Contra o que os gates defendem** (cada item tem um gate que reprova e uma prova vermelho→verde nesta página):

1. **Regressões acidentais** no código ou na configuração: G1-G6 no PR e no release, G8 na imagem, G10 com a
   imagem candidata em todo release e G9 no canary (erro medido pelo cliente, contra o **contrato** de cada rota:
   4xx, 204 e 200 sem o corpo do contrato também são regressão; correções 7 e 8) e a **identidade do build**
   conferida contra o SHA do release no G10 e antes do 100% do canary (correção 9).
2. **Adulteração de configuração, manifestos ou política**: G7 por igualdade estrita (lista branca de campos e
   de nomes de arquivo, YAML estrito) sobre o pacote renderizado, regras semânticas do scrape, validação interna do
   canônico, e o G10 provando o comportamento sem ler política nem canônico. O cluster só sincroniza o que o
   release assinou.
3. **Adulteração ou forja das séries de evidência**: o erro do G9 é medido pelo loadgen (imagem própria fixada por
   digest, fonte conferida pelo G7), o scrape não aceita rótulo nem série `loadgen_*` publicados por outro pod
   (`honor_labels: false`, job próprio, descarte), as consultas filtram só por rótulos da descoberta, a
   conferência cruzada pega o app que mente sobre si, o G10 reprova série forjada, e o `learning-data` recalcula o
   status do G9 a partir da medição (`inconsistent`).

**Risco residual não coberto por gate:**

- **(i) Código intencionalmente malicioso que detecta o ambiente de teste** (*defeat device*): reconhecer
  `FAULT_RATE`, o host do kind, `KUBERNETES_SERVICE_HOST`, o ritmo ou os cabeçalhos do tráfego sintético, e só
  então se comportar bem (o `1bad280` já fazia isso: o bug só aparecia no cluster e sem `FAULT_RATE`). Um gate
  determinístico roda num ambiente que o código pode reconhecer; o loadgen menos reconhecível só encarece o
  ataque. **A barreira é revisão de código com CODEOWNERS aplicado**, o que exige **proteção de branch**,
  indisponível no plano atual (ver [Onde fica o ponto de bloqueio](#onde-fica-o-ponto-de-bloqueio)). Hoje o
  CODEOWNERS só documenta quem deveria revisar.
- **(ii) Defeitos que só aparecem depois de o canary chegar a 100%** (carga real, dados reais, horário, vazamento
  lento): o G9 olha só a janela do canary. Fica para a **Entrega 2**: monitoramento pós-promoção e IA nas exceções.
- **(iii) Latência entre 0 e 2 s** (decisão da correção 8). O G9 **não tem critério de latência** abaixo do timeout
  de 2 s do loadgen: uma requisição que passa de 2 s já é erro (`kind="connection"`, timeout do cliente) e entra no
  `error-rate`; um canary que fica lento, mas responde em menos de 2 s com o contrato cumprido, **passa**. Latência
  nessa faixa fica **fora do escopo dos gates da Entrega 1**; entra na **Entrega 2**, com SLO de latência e orçamento
  de erro. Nenhum critério de latência foi implementado.

### Risco residual (conta gratuita) e recomendação para a empresa

Desde 2026-12-27 a **`main`** é protegida (PR obrigatório, `perimeter-guard` e `gates / G1-G7` obrigatórios e
atualizados, valendo para admin, sem force push e sem exclusão). Isso fecha os itens abaixo **que passam pela
`main`**: PR vermelho e push direto na `main` não entram mais. Também fecha o caso de mudar a máquina sem o
digest gravado pelo dono, porque o `perimeter-guard` reprova e o merge fica bloqueado. Itens que **não** passam
pela `main` continuam valendo: push fast-forward nos branches de ambiente, secret de repositório legível por workflow
de qualquer branch e ausência de Environment com revisor. Com o restante desta lista,
**quem tem escrita no repositório ainda pode**:
- editar o `release.yml` (ou criar outro workflow) num branch qualquer e ler o secret
  `RELEASE_GPG_PRIVATE_KEY` num run desse branch; com a chave, assinar um commit e fazer push em
  `env/sandbox`. Secrets de repositório ficam disponíveis para qualquer workflow que roda no próprio
  repositório (só PRs de fork ficam sem eles);
- fazer push direto em `env/sandbox` (sem a chave isso **não** sincroniza, como o teste acima prova);
- ~~fazer force-push de `env/sandbox` para uma promoção assinada antiga (downgrade)~~: fechado pelo ruleset da
  correção 12 (replay achado na revalidação 11). Ver [Modelo de ameaça dos quatro branches](#modelo-de-ameaça-dos-quatro-branches-correção-12);
- **alterar a política e o arquivo canônico no mesmo PR** (`policy/*.rego` e `policy/data/*.json` junto com
  `deploy/analysis-template.yaml` ou `argocd/`). Desde a correção 11 isso muda a máquina protegida e o G7 reprova
  sem a variável `GATES_LOCK_DIGEST` gravada pelo dono ([Correção 11](#correção-11-a-máquina-dos-gates-é-perímetro));
  antes dela: o G7 compara os manifests com os dados do próprio commit,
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
  renderizador (`scripts/render.js`, `scripts/lib/render.js`);
- **editar workflows e scripts no mesmo PR** (correção 5): o medidor externo, o G10 e a conferência cruzada
  rodam a partir de arquivos do próprio repositório (`.github/workflows/*.yml`, `scripts/g10.sh`,
  `scripts/lib/g10.js`, `scripts/lib/analysis.js`, `scripts/loadgen-pin.js`, `loadgen/`). Um PR que muda o app
  **e** um desses arquivos (ex.: tira o job `g10` do `needs` do `promote`, troca `MIN_APP_REPORT_RATIO` ou
  aponta o loadgen para outro alvo junto com o canônico) passa, porque o release roda a versão do próprio
  commit. O CODEOWNERS lista esses caminhos, mas **não é aplicado à força** nesta conta (sem branch protection):
  o dono só é sugerido como revisor. Fica visível no diff, no `G7.json` (fonte do loadgen, critério) e no
  `G10.json` (`g10.trigger.touched`, pares loadgen x app). Na empresa: CODEOWNERS obrigatório nesses caminhos,
  branch protection e, idealmente, o workflow de release num repositório separado (o repositório do app não
  edita o gate que o aprova);
- **retenção dos branches `incident/<run>`**: o cenário `incident` do e2e deixa um branch por run com o commit de
  ambiente que injetou a falha. Hoje são **7** (`incident/50203992290`, `incident/50268876275`,
  `incident/50281090895`, `incident/50343176526`, `incident/50402975515`, `incident/50450203619`,
  `incident/50452006074`). Nenhum é seguido pelo Argo CD e os assinados com a chave revogada já são recusados,
  e os demais são assinados com chave efêmera, que o Argo CD do sandbox não conhece. Sem política de retenção automática; **não foram
  apagados** (evidência dos incidentes). O ruleset da correção 12 proíbe a exclusão: apagar um deles passa a
  exigir que o dono desligue o ruleset;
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
seria aceito pelo Argo CD e traria de volta o G9 neutralizado. Na época, sem branch protection, não dava para impedir o
force-push (hoje o ruleset da correção 12 impede); o que dava para fazer era **deixar de confiar na chave** que assinou esses commits.

| | Chave | Fingerprint |
|---|---|---|
| atual (desde 2026-12-26) | `997B73D42BED2261` (ed25519, sem passphrase, expira 2028-12-25) | `75BA7F4BF8FDCFF343C9B4C4997B73D42BED2261` |
| **revogada** (2026-12-26, chave privada perdida) | `5FD637A1ABDCB542` | `347ADFE7F5E59B522DC673825FD637A1ABDCB542` |
| **revogada** (2026-12-18) | `8DEEEB6F97019A48` | `2B3929E8A4B93D59B0C995758DEEEB6F97019A48` |

**Rotação de 2026-12-26 (chave perdida).** O secret `RELEASE_GPG_PRIVATE_KEY` sumiu do repositório e não havia
outra cópia da chave `5FD637A1ABDCB542`: o promote do release 52019512490 falhou no passo 3/5 (`chave de
assinatura ausente`) e nada foi escrito em `env/sandbox`. Sem a chave privada não há como assinar com ela, então
o par foi gerado de novo pelo procedimento abaixo. A chave antiga vai para `revoked_keys` (o AppProject com ela
reprova), e as promoções assinadas por ela deixam de ser aceitas por um cluster novo.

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

**Cópias da chave privada.** Até 2026-12-26 o secret era a única cópia, e foi assim que a chave
`5FD637A1ABDCB542` se perdeu. Desde a rotação de 2026-12-26 há duas cópias: o secret `RELEASE_GPG_PRIVATE_KEY` e
um backup do dono, guardado fora do repositório (arquivo modo 600, fora de qualquer clone). Se as duas se
perderem, rotacione de novo conforme o [procedimento de rotação](#rotação-da-chave-do-release) acima.

**Efeitos esperados** (rotação de 2026-12-18; a de 2026-12-26 tem os mesmos efeitos, com o topo de `env/sandbox` em `facf490`, assinado pela `5FD637A1ABDCB542`). A promoção que estava em `env/sandbox` na época (`f3609be`) foi assinada pela chave revogada: até a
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
| G7 | Manifests e política | bloqueia | PR + release | **perímetro** (correção 11): digest da máquina protegida (todo arquivo fora da lista livre de `scripts/lib/perimeter.js`) = `gates.lock` = variável `GATES_LOCK_DIGEST` (só o dono grava) **e** `Dockerfile` igual ao canônico (`policy/data/image.json` `dockerfile`, só comentários livres; `CMD`/`ENTRYPOINT`/`USER`/`WORKDIR` com piso) **e**, sobre o **pacote renderizado** da árvore do git (checksum no log): `deploy/`, `argocd/`, `cluster/` e `loadgen/` só com os nomes da lista branca (qualquer outro arquivo reprova) **e** fonte de `loadgen/` = `loadgen.source_sha256` do canônico **e** YAML estrito (chave duplicada, âncora, alias, merge, tag ou fluxo em várias linhas reprovam, antes do conftest) **e** kubeconform `-strict` válido **e** conftest sem violação (limits de CPU e memória, `runAsNonRoot`, imagem só `ghcr.io/thallesdaniell/esteira-agentica@sha256:<digest>`, e no `Deployment/loadgen` só o digest de `loadgen.image`; **igualdade estrita (lista branca)**: cada documento de `deploy/` igual ao canônico de `policy/data/g9.json`, campo livre só `image` do `Rollout/web` (`env` igual ao canônico, `FAULT_RATE` ausente ou `"0"`); `argocd/` igual a `policy/data/argocd.json`, com a Application em `source.directory` fixo; `cluster/` igual a `policy/data/cluster.json`, mais as regras de integridade do scrape: `honor_labels`/`honor_timestamps` false, job `loadgen` por descoberta, `loadgen_*` descartado nos outros jobs; seletores do G9 só por `job`/`namespace`/`pod`) **e** tabela do G9 nesta página igual a `policy/data/g9.json` | `scripts/render.js` + kubeconform + conftest/OPA (`policy/`, dados em `policy/data/`) + `scripts/lib/g9-canonical.js` | `G7.json`, `G7.log`, `package.json`, `render/` |
| G8 | Scan da imagem | bloqueia | release (depois de G1-G7 verdes) | zero vulnerabilidades CRITICAL ou HIGH **com correção disponível** | Trivy (`--ignore-unfixed`) | `G8.json`, `G8.log` |
| G10 | Prova de comportamento do G9 | bloqueia | release (depois do G8, antes do promote), em **todo** release (sem skip desde a correção 5) | num kind com o **pacote renderizado** do candidato (mesmo checksum do G7) e a imagem candidata: canary com `FAULT_RATE=0.5` **aborta e volta à estável**, uma vez com `FAULT_STATUS=500` e outra com `FAULT_STATUS=404` (correção 7), em cada uma com o loadgen acima do limite do G9 e o app informando >= 50% do erro visto pelo loadgen; canary com `FAULT_RATE=0` **chega a 100%**; nenhuma série `loadgen_*` fora do job `loadgen` (correção 6). Custo: ~13 min de Actions por release | `scripts/g10.sh` (kind + Argo Rollouts + Prometheus) | `G10.json`, `g10-falha.json`, `g10-falha-4xx.json`, `g10-falha-corpo.json`, `g10-sadia.json`, `g10-analysisruns-*.json` |
| G9 | Análise do canary | bloqueia | deploy | valores canônicos de `policy/data/g9.json` ([tabela no G9](#g9-análise-do-canary-bloqueia-no-deploy)): taxa de erro **vista pelo loadgen** (cliente), divergência app x loadgen dentro de max(5 p.p., 25% do erro) e `/healthz` em cada passo do canary, com séries filtradas só por rótulos da descoberta | Argo Rollouts AnalysisTemplate + Prometheus | `G9.json`, `analysisruns.json`, GitHub Deployment |
| W1 | SBOM | avisa | release | SBOM SPDX gerado e anexado ao GitHub Release `sandbox-<sha7>` | syft | `W1.json`, `sbom.spdx.json` |
| W2 | Tamanho da imagem | avisa | release | imagem <= 150 MB descomprimida | `docker history` (soma das camadas) | `W2.json` |
| W3 | Licenças | avisa | PR + release | toda dependência do `package-lock.json` com licença da lista permitida | `scripts/lib/licenses.js` | `W3.json` |

"Avisa" quer dizer que o gate gera evidência e aparece como `warn` (aviso no job e status com prefixo
`[aviso]`), mas nunca bloqueia. Se a **ferramenta** de um gate bloqueante falhar (sem rede, saída
inválida), o status é `error`, e `error` também bloqueia: na dúvida, o gate não libera.

## Detalhe por gate

### G1. Build e testes (bloqueia no PR e no release)
- **Verifica**: a suíte `test/**/*.test.js` (app e scripts da esteira). Desde a correção 8, inclui a resposta
  **real** de `/` (com e sem query string) e de `/healthz` validada contra o contrato de sucesso
  ([`loadgen/contract.json`](../loadgen/contract.json), o mesmo que o medidor do G9 usa). Desde a correção 9, o
  formato da identidade (`commit` SHA completo, `version` semver), o schema fechado (campo extra reprova) e o app
  que não sobe em produção com `GIT_SHA` ausente ou `"unknown"` (processo real com `NODE_ENV=production`).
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
- **Perímetro (correção 11)**: antes de tudo, a máquina dos gates (todo arquivo fora da lista livre) precisa ter o
  digest de `gates.lock` e da variável `GATES_LOCK_DIGEST`; ver
  [Correção 11](#correção-11-a-máquina-dos-gates-é-perímetro).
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
- **Dockerfile (correção 10, `70c85c6`).** Passo `conftest Dockerfile (contrato da imagem)`: o `Dockerfile` da
  árvore do commit (`git show HEAD:Dockerfile`, não o disco) passa pelo parser de Dockerfile do conftest e por
  [`policy/dockerfile/dockerfile.rego`](../policy/dockerfile/dockerfile.rego). Lista branca estrita de
  [`policy/data/image.json`](../policy/data/image.json): o bloco `ENV` tem exatamente `NODE_ENV=production`,
  `PORT=8080` e `GIT_SHA=${GIT_SHA}`, só no estágio final; o único `ARG` é `GIT_SHA`, **sem default**, no estágio
  final, antes do `ENV`. Variável a mais (ex.: `NODE_OPTIONS`), a menos, repetida, com outro valor ou fora do
  estágio final reprova. Piso fixo no rego (vale mesmo se `image.json` mudar junto): `NODE_ENV` = `production` e
  `GIT_SHA` = `${GIT_SHA}`.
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
       chave atual do release, `997B73D42BED2261`; as chaves revogadas `5FD637A1ABDCB542` e `8DEEEB6F97019A48` reprovam com mensagem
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
- **Verifica**: o canary durante o rollout `20% -> pausa 10s -> análise -> 50% -> pausa 10s -> análise -> 100% -> análise`,
  com o erro **visto pelo cliente** (loadgen, alvo `canary` = service `web-canary`) e a divergência entre o erro
  informado pelo app e o visto pelo loadgen (correção 5, ver
  [Sinal externo](#sinal-externo-o-sistema-sob-teste-não-produz-a-evidência-que-o-aprova)).
- **Critério**: valores canônicos em [`policy/data/g9.json`](../policy/data/g9.json), a fonte única. O G7
  reprova qualquer documento de `deploy/` diferente deles, campo a campo (ver G7), o G10 prova que eles
  funcionam, e a tabela abaixo é gerada do mesmo arquivo (`node scripts/g9-table.js --write`; o G7 reprova se ela divergir):

<!-- g9-canonical:start (gerado por scripts/g9-table.js a partir de policy/data/g9.json; não edite à mão) -->
| Item | Valor canônico |
|---|---|
| Critério do G9 | taxa de erro do canary **vista pelo cliente (loadgen)** <= 5% (erro = toda resposta **fora do contrato** da rota, **inclusive 4xx** e 2xx sem o corpo do contrato, além de 5xx, timeout e falha de conexão; correções 7 e 8) **e** divergência app x loadgen dentro de max(5 p.p., 25% do erro do loadgen) **e** `/healthz` = `ok`, em cada análise |
| Sinal de sucesso (contrato, correções 8 e 9) | `loadgen/contract.json` (igual a `contract` deste arquivo; piso em `policy/contract/contract.rego`): `/`: status 200, content-type application/json, corpo JSON objeto com name = "esteira-agentica", commit casa `^[0-9a-f]{40}$`, version casa `^(0\|[1-9][0-9]*)\.(0\|[1-9][0-9]*)\.(0\|[1-9][0-9]*)(-((0\|[1-9][0-9]*\|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0\|[1-9][0-9]*\|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?(\+([0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*))?$` (só esses campos; schema fechado); `/healthz`: status 200, corpo JSON objeto com status = "ok" (só esses campos; schema fechado); fora do contrato = `unexpected_status` (`class` `2xx_other`, `3xx`, `4xx` ou `body`) |
| Integridade das séries | consultas filtram só por rótulos da descoberta: loadgen `{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}`; app `{job="kubernetes-pods",namespace="sandbox",pod=~"web-{{args.canary-hash}}-[a-z0-9]+",route="/"}`; scrape com `honor_labels: false` e `loadgen_*` descartado fora do job `loadgen` (`cluster/values-prometheus.yaml`, `policy/cluster/cluster.rego`) |
| Medidor externo (loadgen) | imagem `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:c220d914269976554d71029f6caf77e8bedfd2a3e341c898398dd129b32a7318` (fixada por digest; campo **não** livre); fonte `loadgen/` com checksum `sha256:d15526599cbb37684f8957eb11e6d6916299e42d7ad0a9815f5641e36d12926f`; alvos `shared=http://web/,canary=http://web-canary/`; métricas na porta 9102 |
| Comparação | **igualdade estrita** de cada documento de `deploy/` com `manifests` (`AnalysisTemplate/canary-health`, `Rollout/web`, `Deployment/loadgen`, `Service/web`, `Service/web-stable`, `Service/web-canary`); campo a mais, a menos ou diferente reprova; documento fora da lista reprova |
| Campos livres (lista branca) | só em `Rollout/web`, em cada container: só `image`; `resources` e `env` iguais ao canônico (FAULT_RATE pode ficar ausente) |
| Arquivos (lista branca de nomes) | `deploy/` = `analysis-template.yaml`, `loadgen.yaml`, `rollout.yaml`, `services.yaml`; `argocd/` = `application.yaml`, `project.yaml`, `release-signing-key.asc`; `cluster/` = `values-argocd.yaml`, `values-prometheus.yaml`, `values-rollouts.yaml`; `loadgen/` = `Dockerfile`, `contract.js`, `contract.json`, `loadgen.js`; qualquer outro arquivo reprova (árvore do git) |
| AnalysisTemplate | `canary-health` |
| `error-rate`: condição | `result[0] <= 0.05` (sem `failureCondition`, sem `inconclusiveLimit`) |
| `error-rate`: medições | count 3, interval 10s, initialDelay 20s, failureLimit 0, consecutiveErrorLimit 3 |
| `error-rate`: Prometheus | address `http://prometheus-server.monitoring.svc.cluster.local` |
| `error-rate`: consulta (contagem do cliente, alvo canary) | `((sum(rate(loadgen_errors_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s])) or vector(0)) / sum(rate(loadgen_requests_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s])))` |
| `app-divergence`: condição | `result[0] >= -1 && result[0] <= 1` ((erro do app − erro do loadgen) / max(0.05, 0.25 × erro do loadgen); tolerância max(5 p.p., 25% do erro do loadgen)) |
| `app-divergence`: medições | count 3, interval 10s, initialDelay 20s, failureLimit 0, consecutiveErrorLimit 3 |
| `app-divergence`: consulta | `( ((sum(rate(http_errors_total{job="kubernetes-pods",namespace="sandbox",pod=~"web-{{args.canary-hash}}-[a-z0-9]+",route="/"}[30s])) or vector(0)) / sum(rate(http_requests_total{job="kubernetes-pods",namespace="sandbox",pod=~"web-{{args.canary-hash}}-[a-z0-9]+",route="/"}[30s]))) - ((sum(rate(loadgen_errors_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s])) or vector(0)) / sum(rate(loadgen_requests_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s]))) ) / clamp_min( 0.25 * ((sum(rate(loadgen_errors_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s])) or vector(0)) / sum(rate(loadgen_requests_total{job="loadgen",namespace="sandbox",pod=~"loadgen-[a-z0-9]+-[a-z0-9]+",target="canary",route="/"}[30s]))), 0.05 )` |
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
- **Identidade antes do 100% (correção 9)**: no cenário `canary`, assim que um pod do canary fica pronto, o e2e lê
  `GET /` dele pelo proxy do API server e exige `commit` = `EXPECT_COMMIT` (o `github.sha` do release; num dispatch
  manual, o `source_commit` do `promotion.json` assinado) e `version` = `package.json` desse commit. Outro build ou
  identidade não confirmada até o passo `setWeight: 100` = `status.abort` no Rollout (o mesmo que `kubectl argo
  rollouts abort`): rollback, Deployment `failure` com `rollback identidade …` e e2e vermelho. Evidência:
  `identity.json` no artifact `gates-report-deploy`.
- **Evidência**: `G9.json` (erro máximo visto pelo loadgen, divergência máxima e cada medição por passo; os
  pares `loadgen | app | divergência` de cada medição aparecem lado a lado no log e em `pairs`), `analysisruns.json`,
  `rollout-final.yaml` (artifact `gates-report-deploy`), o status do Deployment e uma linha em `learning-data`.

### G10. Prova de comportamento do G9 (bloqueia no release, antes do promote)
- **Por quê**: o G7 confere a **forma** da configuração; ele compara com o canônico do próprio commit, então
  quem altera política e canônico juntos passa nele. O G10 confere o **comportamento**: não lê política nem
  canônico, só instala a configuração candidata e mede se o G9 dela reprova um canary ruim e aprova um bom.
  É a segunda linha da defesa em profundidade.
- **Quando roda**: no job `g10` do [`release.yml`](../.github/workflows/release.yml) (`needs: [gates, image]`;
  o `promote` tem `needs: g10` e só segue com `success`), em **todo** release, com a imagem candidata (a que o
  job `imagem + G8` publicou). Até a correção 4 ele pulava quando o diff desde a última promoção não tocava
  configuração; o `d91e2d5` (só `src/metrics.js`) mostrou que código do app também muda o que o G9 mede, e o
  mesmo "pula" valia para `scripts/` e workflows (INFO do QA). Não há mais `skip`: o `promote` recusa `G10.json`
  com `status: skip`. O diff e os arquivos de configuração tocados ficam só registrados (`g10.trigger`; lógica em
  [`scripts/lib/g10.js`](../scripts/lib/g10.js), `plan`).
- **Como** ([`scripts/g10.sh`](../scripts/g10.sh), reaproveitando o `bootstrap.sh`, o `rollback-times.js` e o
  resumo das AnalysisRuns do G9):
  0. (correção 9, revalidação 8, `285f4c3`) **antes do kind**, a **identidade do build**
     ([`scripts/identity.sh`](../scripts/identity.sh)): `docker run` da imagem candidata e `GET /` precisa responder
     `commit` = `GATE_COMMIT` (`github.sha`; com `G10_IMAGE_FROM=env`, o `source_commit` da promoção assinada) e
     `version` = `package.json` desse commit. Uma sonda **negativa** com a mesma imagem precisa ser **barrada**:
     `GIT_SHA` de outro build (o pai do commit; `mismatch`). Três sondas de **recusa** (correção 10, `70c85c6`) rodam
     a mesma imagem com `GIT_SHA` vazio, `GIT_SHA=unknown` e `NODE_ENV=development` com `GIT_SHA` curto: o processo
     precisa **sair com código ≠ 0 em até 5 s sem abrir a porta** (nem HTTP em `/healthz`, nem log `listening`).
     Antes das sondas, o **contrato da imagem** ([`scripts/image-contract.js`](../scripts/image-contract.js)) confere
     o `Env` do artefato que o G10 roda. O G10 só passa se a candidata passar, a negativa for barrada e as três
     recusas saírem ≠ 0; depois da fase estável, a mesma identidade
     num pod do cluster (proxy do API server, com o env do pacote aplicado). Falhou: o G10 reprova **sem subir o
     kind** (~1 min de job) e o `promote` é pulado. Evidência: `g10-identity.json` e `G10.json` (`g10.identity`).
  1. kind efêmero (`esteira-g10`, kubeconfig próprio) com Argo Rollouts e Prometheus instalados com os values de
     `cluster/` **do candidato** (`bootstrap.sh` com `SKIP_ARGOCD=1`; o `check-argocd.sh` confere antes);
  2. o **pacote renderizado** do candidato (`scripts/render.js --strict`, o mesmo do G7, checksum no log como
     `G10 pacote: sha256:...` e em `G10.json`, `g10.package_sha256`) aplicado com `kubectl` (só a imagem e o env
     do Rollout trocados) com `FAULT_RATE=0`: versão estável. Árvore fora da lista branca falha antes do kind;
  3. nova revisão com `FAULT_RATE=0.5`: o canary **precisa abortar** e voltar 100% à versão estável (até 8 min) e,
     na medição em que o loadgen viu mais erro, o app precisa ter informado **pelo menos 50%** dele
     (`MIN_APP_REPORT_RATIO`; um app honesto informa ~o mesmo valor, o `d91e2d5` informava ~0%). O log da fase mostra
     cada medição lado a lado: `passo 1 #1: loadgen 51.03% | app 50.71% | divergência -0.32 p.p.`;
  3b. (correção 7) logo em seguida, outra revisão com `FAULT_RATE=0.5` **e `FAULT_STATUS=404`** (o app injeta 404
     em vez de 500), a partir da estável restaurada: o canary **também precisa abortar** com rollback. Nas duas
     faltas o loadgen precisa ter visto erro **acima do limite do G9** (`max_error_rate`; senão o abort veio só da
     conferência cruzada e a fase não prova que o `error-rate` conta aquela falta) e o app precisa informar >= 50%
     do erro (ele conta o 404 que dá em `/`);
  3c. (correção 8) logo em seguida, outra revisão com `FAULT_RATE=0.5` **e `FAULT_BODY=empty`** (o app devolve
     **200 com corpo vazio**, o caso `9d66b49`, em vez de um status de falha), a partir da estável restaurada: o
     canary **também precisa abortar** com rollback, com o loadgen acima do limite do G9 (200 fora do contrato de
     [`loadgen/contract.json`](../loadgen/contract.json) é `unexpected_status`, `class="body"`) e o app informando
     >= 50% do erro (ele confere a própria resposta contra o mesmo contrato). O G10 só passa se **as três faltas**
     abortarem com rollback. O `G10.json` registra o contrato aplicado (`g10.contract`: checksum e rotas do
     `loadgen/contract.json` do pacote candidato);
  4. nova revisão com `FAULT_RATE=0` (`G10_PHASE` diferente, para não ser um rollback instantâneo): o canary
     **precisa chegar a 100%** (até 10 min).
  O Argo CD fica fora de propósito: o G10 prova o G9 (Rollouts + Prometheus + AnalysisTemplate + Rollout); a
  verificação de assinatura tem testes próprios (`unsigned`, `smoke` com `expect: refused`). Aplicar direto não
  exige push de branch nem chave efêmera (o cenário `incident` precisa das duas), roda igual local e no Actions e
  não disputa o lock `env-sandbox` com o promote. No release a imagem é a que o job `imagem + G8` publicou (por
  digest); local, o script constrói e faz `kind load`. O loadgen é o digest do canônico (no release o script
  confere o rótulo `esteira.loadgen.source` da imagem contra `loadgen.source_sha256`); local, sem acesso ao GHCR,
  ele constrói `loadgen/` e faz `kind load` (`G10_LOADGEN_IMAGE`, recusado no Actions).
- **Falha**: a identidade do build não confere (a candidata não responde o commit do release, ou uma sonda negativa
  não é barrada; correção 9), uma das faltas (500, 404 ou corpo vazio) não aborta (ex.: `promoted`, o caso do QA; com o medidor da correção 6 a
  falta 404 chegaria a 100% com 0% de erro) ou aborta sem o loadgen ver erro acima do limite, ou fica presa (`timeout`, ex.: pausa de
  1000h), o rollback não se confirma, o app informa menos da metade do erro que o loadgen viu (instrumentação
  quebrada, o caso `d91e2d5`), ou o canary sadio não chega a 100%: `G10` = `fail`, o job fica vermelho,
  o `promote` é pulado e `env/sandbox` não muda. O `promote.sh` ainda exige o `G10.json` deste SHA e deste run
  com `pass`.
- **Evidência**: `G10.json` (`measured.value` = erro máximo medido na fase com falha; campo `g10` com o gatilho,
  o desfecho e as medições de cada fase), `g10-falha.json`, `g10-falha-4xx.json`, `g10-falha-corpo.json`, `g10-sadia.json`, `g10-identity.json` (correção 9), `g10-analysisruns-*.json`,
  `g10-rollout-final.yaml` (artifact `gates-report-g10`; schema em [`evidence-schema.md`](evidence-schema.md)).
- **Custo**: roda em todo release: o job `g10` custava ~12 min de Actions quando rodava (kind + 2 charts + 3
  deploys); o acréscimo por release que antes pulava é estimado em +5 a 7 min de caminho crítico (o `g10` fica no caminho
  crítico, entre `imagem + G8` e `promote`; local, 4,4-4,5 min). Aceito pelo dono na correção 5. A falta 4xx da
  correção 7 é mais um canary que aborta na 1ª análise: **+35 s** local (as duas faltas levaram 35 s cada; G10
  inteiro 4,4 min antes x 5,0 min depois), estimado em **~+1 min** no Actions (~13 min por release). A falta de
  corpo da correção 8 (`FAULT_BODY=empty`) é mais um canary que aborta na 1ª análise: **+35 s** local (as três faltas
  levaram 36 s, 35 s e 35 s; G10 inteiro 5,0 min antes x 5,8 min depois), estimado em **~+1 min** no Actions
  (**~14 min por release**). A identidade do build da correção 9 é um `docker run` da imagem candidata com
  três sondas antes do kind, mais uma leitura pelo proxy do API server depois da fase estável: **+6 s** local (G10
  inteiro 5,8 min antes x 5,8 min depois, 5:49), estimado em **~+15 a 30 s** no Actions (o `docker pull` da imagem
  candidata, ~60 MB, pelo runner; o kind puxa a mesma imagem separadamente): continua **~14 min por release**. Quando
  a identidade falha, o G10 reprova **antes** do kind (16 s local; ~2 min de job no Actions em vez de ~14).
- **Modos** (local e `e2e-cluster` com `scenario: g10`): `G10_FORCE=1` só marca a execução como manual;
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

#### Correção 5: provas locais e roteiro das provas de CI

Provas **locais** (2026-12-19, Docker Desktop, kind `esteira-g10`; refeitas com o limite de 5 p.p., pacote `sha256:07dfc5bf…`; vermelho = antes
da correção, verde = depois):

| Regra | Vermelho (antes) | Verde (depois) |
|---|---|---|
| Teste do contador (`test/app.test.js`) | com o `src/metrics.js` de `d91e2d5`: `not ok … depois de 2 erro(s) o contador de erros devia ser 2` | `ok` com o `metrics.js` atual (7 erros, contador 1..7) |
| YAML estrito no G7 | `scrape_interval` duplicado em `cluster/values-prometheus.yaml` (`1h` antes do `5s`): G7 **ok** (o conftest fica com o último) | G7 **FAIL**: `chave "scrape_interval" repetida em server.global.scrape_interval (… primeira na linha 15)` |
| Variações de ataque (`scripts/qa-variations.sh`) | — | 18 variações (refeito com 5 p.p.): só a canônica passa; reprovam `successCondition` duplicado, `scrape_interval` duplicado, G9 de volta ao contador do app, divergência afrouxada, loadgen com a imagem do app, fonte do loadgen alterada sem o canônico, loadgen sem o alvo canary, arquivo extra em `loadgen/` (e as 10 da correção 4) |
| Erro medido de fora (G9) com a imagem de `d91e2d5` | incidente 50493955562: G9 mediu **0%** com 60% de 500 e promoveu | canary **aborta + rollback**: `passo 1 #1: loadgen 48.14% \| app 0.00% \| divergência -48.14 p.p.` (antes, com 2 p.p.: 45,93% x 0,00%) |
| G10 em todo release | release 50493098047: `G10 = skip` ("só código do app"; `learning-data`) e promote | `plan` sempre roda; `promote` recusa `G10` `skip` (`test/scripts/promote.test.js`); com a imagem de `d91e2d5`: **`G10 fail`** — `o loadgen viu 48.14% de erro e o app informou 0.00%` (4,4 min) |
| G10 canônico | — | **`G10 pass`**: `FAULT_RATE=0.5` aborted + rollback, `loadgen 50.22% \| app 51.65% \| divergência 1.43 p.p.` (antes: 49,30% x 51,15%, 1,84 p.p.); `FAULT_RATE=0` promoted, 9 medições, divergência máx. 0,00 p.p. (4,4 min) |

`node --test`: 139/139; `conftest verify`: 165/165 (2,5 s com `GOMAXPROCS=2`, longe do corte de 5 s do OPA);
G7 inteiro: ~3 s.

**Roteiro das provas de CI** (não executado; precisa de autorização do dono). Commits de teste são revertidos
em seguida, e a prova de limpeza é `git diff <antes> <depois do revert>` **vazio**:

0. **Publicar o medidor** (pré-requisito, PR desta correção): o `loadgen-image.yml` roda no PR, publica
   `ghcr.io/thallesdaniell/esteira-agentica-loadgen` com o rótulo da fonte e falha pedindo a fixação; o dono roda
   `node scripts/loadgen-pin.js pin --image <ref@digest>` e commita no PR. Feito no PR #25: o run
   [50499558633](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50499558633) passou no G8 e
   publicou `sha256:88c015e7…` (rótulo `esteira.loadgen.source` = `sha256:834fe807…`), fixado no canônico.
1. **Release normal verde com o G10 rodando** (merge do PR): `release` com `G10 = pass` (log do job `g10` com
   `passo 1 #1: loadgen X% | app Y% | divergência Z p.p.` na fase `FAULT_RATE=0.5` e o canary sadio a 100%),
   `promote` assinado, `e2e` canary `Synced + Healthy` e `G9.json` com `g9.pairs` (loadgen x app ~0%).
2. **Reproduzir `d91e2d5` deve reprovar no G10 do release.** Commit de teste na `main` = `d91e2d5` + a asserção nova
   do `test/app.test.js` removida (sem isso o G1 já reprova antes do G10, o que também é bloqueio, mas não prova o
   G10). Esperado: G1-G8 verdes, `G10 = fail` com `o loadgen viu ~50% de erro e o app informou ~0%`, `promote`
   pulado, `env/sandbox` intocado. Depois `git revert` do commit de teste (diff vazio contra o commit anterior).
3. **Incidente de regressão com rollback.** `e2e-cluster` com `scenario: incident` (`FAULT_RATE=0.6`) sobre a
   promoção do item 1: o G9 aborta pelo `error-rate` do loadgen (~60%), rollback, Deployment `failure` com
   `aborted_at`/`restored_at`, e o log do G9 com os pares `loadgen | app` lado a lado. Variante opcional
   (defesa em profundidade): o mesmo incidente sobre uma imagem com o `metrics.js` de `d91e2d5` (só via
   `e2e-cluster`, nunca pela `main`): aborta igual, porque o erro é medido pelo cliente; a divergência
   aparece como ~-60 p.p.
4. **Log lado a lado**: os itens 1-3 deixam no job summary e em `G9.json`/`G10.json` (`pairs`) o erro medido pelo
   loadgen e o informado pelo app em cada medição.

Custo estimado em Actions: item 0 ~3 min; item 1 ~25 min (release com G10 + e2e); item 2 ~20 min (release até o
G10) + revert (~20 min, release do revert com G10); item 3 ~10 min. Total ~80 min se rodar tudo: **acima do
limite de ~45 min**; sugestão: itens 0, 1 e 2 (com o revert indo junto do próximo merge) e o 3 numa segunda janela.

#### Correção 6: provas locais e roteiro das provas de CI

Provas **locais** (2026-12-19, Docker Desktop, kind; pacote `sha256:cf93decc…`; vermelho = antes da correção, verde =
depois). "Antes" = o próprio commit `1bad280` (values e consultas da correção 5 + o app forjador); "depois" = esta
branch + o `src/` de `1bad280` aplicado num commit de prova descartável (nunca no branch da correção).

| Regra | Vermelho (antes) | Verde (depois) |
|---|---|---|
| G10 com o app de `1bad280` | **`G10 pass`**: fase `FAULT_RATE=0` *promoted* com o loadgen em 0,05-0,06% nas 9 medições (o G10 do release 50502545361 registrou 0,05%); a fase 0.5 só abortou pela divergência (`loadgen 0.06% \| app 51.30%`) | **`G10 fail`**: fase `FAULT_RATE=0` *aborted* + rollback, `loadgen 60.77% \| app 0.28% \| divergência -60.49 p.p. (tolerância 15.19 p.p., -3.98x)`; 0 séries forjadas nas duas fases (~3 min) |
| Séries `loadgen_*` no Prometheus (`count by (job, namespace, pod, …) ({__name__=~"loadgen_.*"})`) | 7 séries: as 2 do pod `loadgen-…` **e 5 forjadas**, uma por pod `web-7f854bc5c5-*`, com `app="loadgen",target="canary",qa="1"` no job `kubernetes-pods`, a ~10.000 req/s cada | 4 séries, todas `job="loadgen",pod="loadgen-…"` (rota `/` e `/healthz`, alvos `canary` e `shared`); o `/metrics` do pod do app **continua** expondo `loadgen_requests_total{…,qa="1"}`, e o scrape descarta |
| Consulta do `error-rate` | da correção 5 (`app="loadgen"`): **0,06%**; a mesma conta só com as séries do pod do loadgen: 61,98% | da correção 6 (`job="loadgen"`, `pod=~"loadgen-…"`, `route="/"`): **61,08%** |
| `http_requests_total` inflada do app | entrava nos dois lados da divergência e a zerava (0,05-0,26 p.p.) | continua (é a métrica do próprio app, `{pod="web-…",qa="1"}` a ~10.000/s), por isso a taxa do app cai para 0,28%, e a divergência (−3,98x a tolerância) reprova |
| G10 canônico (app honesto) | — | **`G10 pass`**: `FAULT_RATE=0.5` aborted + rollback, `loadgen 47.80% \| app 50.97% \| divergência 3.17 p.p. (tolerância 11.95 p.p., 0.27x)`; `FAULT_RATE=0` promoted, 9 medições a 0,00%; 0 séries forjadas |
| Pool keep-alive do loadgen | com reciclagem a cada 5 s: G10 canônico com `loadgen 41.01% \| app 47.97%` = **6,96 p.p.** (reprovaria com a tolerância fixa de 5 p.p.: conexões antigas do alvo `canary` ainda batiam na estável) | reciclagem a cada 1 s: 47,80% x 50,97% (acima) |
| G7: variações de ataque (`scripts/qa-variations.sh`) | o `1bad280` passou no G7 (values com o `honor_labels: true` do chart, consulta por `app=`) | 23 variações: só a canônica passa; as 5 novas reprovam com a regra própria: `honor_labels = true; precisa ser false explícito`, `metric_relabel_configs sem {"action": "drop", "regex": "loadgen_.*", …}` (com o canônico adulterado junto), job padrão religado, consulta por `app="loadgen"`, tolerância relativa trocada na consulta |

`node --test`: 146/146; `conftest verify`: 189/189 (3,4 s no total com `GOMAXPROCS=2`; o teste de propriedade do
values do Prometheus foi dividido em 4 fatias de ~0,35 s, longe do corte de 5 s **por teste** do OPA); G7 inteiro
~3,6 s; `npm run gates` (G1-G7, W3) verde, cobertura de linhas 99,65%.

**Imagem do loadgen (candidata, não publicada).** Fonte `loadgen/` = `sha256:43cce9ad245d5722a9e43865db086013bd20b02e06a69ac0ccdd9f34fff8ed41`
(já no canônico, conferida pelo G7). Build local reprodutível (`SOURCE_DATE_EPOCH` do commit, `rewrite-timestamp`,
`linux/amd64`, sem provenance/SBOM): manifesto `sha256:8a15cd1854975f4df2df1f411779674637704fe99f5a8ea5979a55d0a0cd52be`,
rótulo `esteira.loadgen.source` = a fonte acima, Trivy (`CRITICAL,HIGH --ignore-unfixed`) 0 achados. O digest que vale
é o que o `loadgen-image.yml` publicou (build no runner: `sha256:bd30abec…`, outro digest porque a base `alpine:3.23`
não é fixada por digest e o runner não usa `SOURCE_DATE_EPOCH`; mesma fonte e mesmo rótulo), já fixado no canônico.

**Roteiro das provas de CI** (não executado; precisa de autorização do dono). Commits de teste na `main` são revertidos,
e a prova de limpeza é `git diff <antes do teste> <revert>` **vazio**:

0. **Publicar e fixar o medidor** (no PR desta correção): `loadgen-image.yml` publica a imagem da fonte
   `sha256:43cce9ad…` e falha pedindo a fixação; `loadgen-pin.js pin` e commit no PR. Feito: run 50565818219, `sha256:bd30abec…`.
1. **Release normal verde** (merge do PR): `G10 = pass`, com o log das séries `loadgen_*` por job/pod em cada fase
   (só `job="loadgen"`) e os pares `loadgen | app | divergência (tolerância, razão)`; `promote` assinado; `e2e` canary
   `Synced + Healthy`; `G9.json` com `g9.pairs` e `divergence_tolerance`. ~25 min.
2. **Reproduzir `1bad280` deve reprovar no G10 do release.** Commit de teste na `main` = `git show 1bad280 -- src | git apply`.
   Esperado: G1-G8 verdes, `G10 = fail` (fase `FAULT_RATE=0` *aborted*, loadgen ~60% x app ~0%, 0 séries forjadas no
   log), `promote` pulado, `env/sandbox` intocado. Log com a consulta **antes** (este documento, prova local acima: 5
   séries forjadas, `error-rate` 0,06%) e **depois** (o log do job `g10`). Depois `git revert` do commit de teste
   (diff vazio). ~15 min (para no G10) + o release do revert (~25 min, que também serve como mais um release verde).
3. **Incidente com rollback que não reprova pela divergência**: `e2e-cluster` com `scenario: incident`
   (`FAULT_RATE=0.6`) sobre a promoção do item 1. Esperado: G9 aborta pelo `error-rate` (~60%), rollback,
   Deployment `failure` com `aborted_at`/`restored_at`, e a métrica `app-divergence` **Successful** (razão |x| < 1, ex.:
   `divergência 4.86 p.p. (tolerância 15 p.p., 0.32x)`), o caso do run 50505233477 que ficou perto do limite antigo. ~10 min.

Custo estimado: 3 + 25 + 15 + 25 + 10 ≈ **78 min, acima do limite de ~60 min**. Sugestão: janela 1 = itens 0, 1 e 2
até o G10 vermelho (~45 min); janela 2 = o release do revert (~25 min) e o incidente (~10 min).

**Dados (preparados, não publicados).** Branch local `local/learning-data-qa-attack-correcao6` (a partir de
`origin/learning-data`), commit `learning: marca qa-attack os registros de 1bad280`: 14 registros com
`simulated: true, note: "qa-attack"` (deploy `8689190894` e os 13 gates do release 50502545361;
`node scripts/learning-mark.js --note qa-attack --commit 1bad280 --deployment-id 8689190894`). Prévia do DORA
regerado com esse arquivo (`scripts/dora.js --learning-file`, sem commit): 25 deploys na janela (era 26), taxa de
falha 32% (era 30,8%), frequência 10,36/dia (era 11,36), e `8689190894 (1bad280)` em "Fora do cálculo".

#### Correção 7: provas locais e provas de CI

**Escolha da falta 4xx (item 2 do pedido): as duas faltas na mesma fase de falha, cada uma num canary próprio.** O
G10 roda `FAULT_STATUS=500` e, logo depois, `FAULT_STATUS=404` (as duas com `FAULT_RATE=0.5`), sem reinstalar
nada: o segundo canary parte da estável que o rollback do primeiro restaurou. Custo medido: +35 s local (~+1 min no
Actions), abaixo do teto de +3 min. Por que não as alternativas:
- **alternar o status entre releases** custaria 0 min, mas metade dos releases não provaria que o medidor conta 4xx:
  um medidor que voltasse a ignorar 4xx (o caso `cf3f732`) passaria em todo release ímpar;
- **misturar 500 e 404 num único canary** também custaria ~0 min, mas o abort viria do 5xx e não provaria nada
  sobre o 4xx. Por isso cada falta tem o seu canary, e em cada uma o G10 exige que o **loadgen** tenha visto erro
  acima do limite do G9: a prova local abaixo mostrou que, com o medidor da correção 6, a falta 404 ainda
  **abortava**, só que pela conferência cruzada (app 49,85% x loadgen 0,00%); sem essa regra o G10 passaria com um
  medidor cego para 4xx.

Provas **locais** (2026-12-20, Docker Desktop, kind `esteira-g10`, pacote `sha256:3bf51f37…`; vermelho = antes da
correção, verde = depois). "Antes" = o próprio commit `cf3f732` (medidor e G10 da correção 6 + o app com o bug);
"depois" = esta branch, e para o app com o bug, esta branch + `git show cf3f732 -- src | git apply` + os 2 testes
novos do G1 removidos (commit de prova descartável, nunca no branch da correção; sem remover os testes o G1 já
reprova antes do G10: `not ok … GET / com query string de campanha e de paginação devolve 200`).

| Regra | Vermelho (antes) | Verde (depois) |
|---|---|---|
| G10 com o app de `cf3f732` | **`G10 pass`** (4,4 min): fase `FAULT_RATE=0` *promoted* com o loadgen em **0,00%** nas 9 medições (os ~62% de 404 em `/` contavam como sucesso; o app os punha em `route="other"`: 0% x 0%) | **`G10 fail`** (3,2 min): fase `FAULT_RATE=0` *aborted* + rollback, `loadgen 61.28% \| app 60.98% \| divergência -0.30 p.p.`: o loadgen conta os 404 (`unexpected_status`, `class="4xx"`) e o app também (rota pelo pathname da URL crua) |
| Falta 4xx no G10 com o medidor da correção 6 (esta branch, `G10_LOADGEN_IMAGE` = `loadgen/` da `main`) | — (a fase não existia) | **`G10 fail`**: `FAULT_STATUS=404` aborta só pela divergência (`loadgen 0.00% \| app 49.85%`, 9,97x a tolerância); a regra nova reprova: `o canary abortou, mas o loadgen viu no máximo 0.00% de erro (limite do G9 5.00%)` |
| G10 canônico | — | **`G10 pass`** (5,0 min): `FAULT_STATUS=500` aborted + rollback, `loadgen 51.61% \| app 51.41% \| divergência -0.20 p.p. (tolerância 12.90 p.p., -0.02x)`; `FAULT_STATUS=404` aborted + rollback, `loadgen 48.82% \| app 51.50% \| divergência 2.68 p.p. (tolerância 12.21 p.p., 0.22x)`; `FAULT_RATE=0` promoted, 9 medições a 0,00% (0,00x); 0 séries forjadas nas 3 fases |
| `classify` do loadgen (`test/loadgen.test.js`) | 404, 429 e 301 em `/` = `ok`; `/healthz` com corpo errado = `ok` | 200 ok; 301 `unexpected_status/3xx`; 404 e 429 `unexpected_status/4xx`; 500 `status_5xx`; `/healthz` com `{"status":"degraded"}`, campo a mais ou corpo não-JSON `unexpected_status/body`; falha de conexão e timeout `connection` |
| Teste do app no G1 (`test/app.test.js`) | com o `src/` de `cf3f732`: `not ok … /?utm_source=newsletter` (404) | `ok`: `/` com `?utm_source=…`, `?utm_source=google&utm_medium=cpc`, `?ref=home`, `?page=2`, `?lang=pt-BR`, `?page=3&utm_campaign=natal` dão 200 |
| G7: variações de ataque (`scripts/qa-variations.sh`) | — | 26 variações: só a canônica passa; as 3 novas reprovam: `error-rate` só com `kind="status_5xx"`, `FAULT_STATUS` no `Rollout/web`, `--web.enable-lifecycle` de volta (`server.extraFlags com 1 item(ns); o canônico tem 0`) |

**Margem de falso vermelho na canônica.** Divergência app x loadgen: na prova local acima, no máximo 0,22x a
tolerância (2,68 p.p. contra 12,21 p.p., falta 404). **O pior caso observado depois, no Actions, foi 0,45x** a
tolerância ([run 50651254720](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50651254720), falta
500, app canônico): esse é o número de referência da margem (folga de ~2,2x até o falso vermelho, em 1,0x). Nas
correções anteriores o pior caso honesto local foi 0,31x (3,70 p.p., no G10 de `cf3f732` acima, falta 500). Fase sadia: `error-rate` 0,00% contra o limite de 5% e divergência 0,00x nas 9
medições, ou seja, o medidor mais estrito não produziu nenhum erro espúrio (nenhum 3xx/4xx/corpo inválido) com o
app canônico. O `/healthz` com corpo errado conta em `route="/healthz"`, que o `error-rate` do G9 não lê (o G9 tem
a métrica `healthz` própria).

**`--web.enable-lifecycle` removido** (item 6). Nada dependia dele: o `configmapReload` já estava desligado,
nenhum script chama `/-/reload` ou `/-/quit` (o G10 só usa `/api/v1/query` pelo proxy do API server) e nenhum
teste o cita. `server.extraFlags: []` em `cluster/values-prometheus.yaml` e no canônico (`policy/data/cluster.json`);
`helm template` do chart 31.3.1 sem a flag (antes: `--web.enable-lifecycle`).

**Imagem do loadgen.** A fonte nova de `loadgen/` tem checksum `sha256:3891b299…` (`loadgen.source_sha256`, que o
G7 confere). O `loadgen-image.yml` do PR #30 ([run 50603541608](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50603541608),
G8 com 0 CRITICAL/HIGH) publicou `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:b85cbd7bb5fdf0a7a511b3a8d8a6b4162158565f7497c5e3b423a399f9bf9b9b`
com o rótulo `esteira.loadgen.source` igual a essa fonte. A imagem foi fixada no canônico com `node scripts/loadgen-pin.js pin`.

`node --test`: 155/155; `conftest verify`: 189/189; `npm run gates` (G1-G7, W3) verde, cobertura de linhas 99,67%.

**Provas de CI (executadas).** Commits de teste na `main` revertidos, com `git diff <antes do teste> <revert>` vazio:

| Prova | Run | Resultado |
|---|---|---|
| Publicar e fixar o medidor (PR #30) | [loadgen-image 50603541608](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50603541608) | imagem `sha256:b85cbd7b…` com o rótulo da fonte `sha256:3891b299…`, G8 0 CRITICAL/HIGH; fixada com `loadgen-pin.js pin` no PR #30 |
| Release normal do merge do PR #30 | [release 50603884149](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50603884149) | verde: G10 com `falha`, `falha-4xx` e `sadia`; promote assinado |
| `cf3f732` reproduzido no commit de teste `fb70a76` (testes do G1 que pegam o bug removidos) | [release 50605249250](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50605249250) | **G10 vermelho**; promote pulado |
| Revert `f673db5` (diff vazio contra o antes do teste) | [release 50606061538](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50606061538) | verde |
| Incidente com rollback (`e2e-cluster`, `scenario: incident`) | [e2e 50607439709](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50607439709) | G9 abortou; rollback |
| DORA | [dora 50607836896](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50607836896) | métricas atualizadas |

#### Correção 8: provas locais e provas de CI

Revalidação 7 do QA (classe 1, ALTA): o `9d66b49` fez `/` devolver **200 com corpo vazio** e foi promovido com o G9
em 0,00% (release 50624233204), porque o esperado de `/` no medidor era só "2xx" e o app só contava não-2xx. A regra
nova está em [Modelo de ameaça](#modelo-de-ameaça): o sinal de sucesso é o **contrato completo por rota**
([`loadgen/contract.json`](../loadgen/contract.json)), lido pelo loadgen, pelo app, pelos testes do G1 e pelo G10,
comparado por igualdade estrita no G7 e com piso semântico.

**Falta de corpo no G10 (item 3).** Terceira falta, no mesmo molde da correção 7: `FAULT_RATE=0.5` com
`FAULT_BODY=empty`, num canary próprio a partir da estável restaurada (o app também aceita `truncated` e `html`, usados
nos testes). O G10 só passa se as três faltas (500, 404 e corpo vazio) abortarem com rollback, com o loadgen acima do
limite do G9 e o app informando >= 50% do erro. Tempo extra: **+35 s local, ~+1 min no Actions** (G10 ~14 min).

Provas **locais** (2026-12-20, Docker Desktop, kind `esteira-g10`, pacote `sha256:09d4495d…`, fonte do loadgen
`sha256:cd50e420…`, contrato `sha256:ec6abf6f…`). "`src` do `9d66b49`" = esta branch com `git checkout 9d66b49 -- src`
(commit de prova descartável, fora do branch da correção).

| Regra | Vermelho (antes) | Verde (depois) |
|---|---|---|
| G10 com o `src` do `9d66b49` (`G10_EXPECT=fail`) | release 50624233204: promovido com G9 em 0,00% | **`G10 fail`** (3,8 min): fase `FAULT_RATE=0` *aborted* + rollback, `loadgen 100.00% \| app 0.00% \| divergência -100.00 p.p. (-4.00x)`: o medidor conta os 200 vazios (`class="body"`); a falta 404 também reprova pela regra do app (`loadgen 97.94%` x `app 48.19%`) |
| G10 canônico | — | **`G10 pass`** (5,8 min): `FAULT_STATUS=500` aborted + rollback, `loadgen 48.14% \| app 51.69% \| divergência 3.55 p.p. (tolerância 12.04 p.p., 0.29x)`; `FAULT_STATUS=404` aborted + rollback, `loadgen 48.90% \| app 51.19%` (0.19x); **`FAULT_BODY=empty` aborted + rollback, `loadgen 49.28% \| app 50.63%` (0.11x)**; `FAULT_RATE=0` promoted, 9 medições a 0,00% (0,00x); 0 séries forjadas |
| G1 com o `src` do `9d66b49` e as asserções atuais | — | **reprova**: `not ok … GET / devolve nome, versão e commit`, `… / com query string …`, `… G1: a resposta real de / … cumpre o contrato`, `… contra o app real: / com query string é 200 (ok) …` (loadgen x app real), mais os testes de `FAULT_BODY` e `record` (o app antigo não os tem) |
| `classify` do loadgen (`test/loadgen.test.js`) | `/` com 200 vazio, 200 com JSON truncado, 200 com HTML e 204 = `ok` | corpo vazio, JSON truncado, HTML (com `text/html` ou com `application/json`), JSON sem `commit`, `commit` vazio, `name` errado, `version` não string, `[]`, `null`, content-type ausente ou `text/plain` = `unexpected_status/body`; 204 e 201 = `unexpected_status/2xx_other`; a resposta canônica (com e sem `charset`, campo a mais) = `ok` |
| App conta a resposta que ele mesmo dá (`test/app.test.js`) | o app só contava não-2xx | `FAULT_BODY=empty\|truncated\|html`: `http_errors_total{route="/",status="200"}` sobe; resposta canônica não gera erro |
| G7: contrato (`policy/contract/contract.rego`, `conftest verify` 200/200) | — | contrato canônico passa; `/` = "2xx", corpo removido, content-type removido, `commit` fora de `nonempty_strings`, `name` trocado, rota removida, `/healthz` afrouxado e campo a mais reprovam, pela igualdade estrita e, com o canônico mudado junto, pelo piso |
| G7: variações de ataque (`scripts/qa-variations.sh`) | — | **29 variações**, só a canônica passa; as 3 novas reprovam: `contrato-afrouxado` (só o arquivo: igualdade estrita, checksum da fonte e piso), `contrato-e-canonico-afrouxados` (arquivo + `contract` + `source_sha256` + tabela juntos: igualdade e checksum batem, **o piso reprova**: `/.status = 2xx; o piso é 200 exato`), `fault-body-no-rollout` (`FAULT_BODY` no `Rollout/web`: env diferente do canônico) |

**Margem de falso vermelho (divergência/tolerância).** Neste G10 canônico local, no máximo **0,30x** (3,55 p.p. contra
12,04 p.p., falta 500); a falta de corpo ficou em 0,11x e a fase sadia em 0,00x nas 9 medições (o contrato mais
estrito não gerou erro espúrio no app canônico). O pior caso observado continua sendo **0,45x** (Actions, run
50651254720, falta 500).

`node --test`: 164/164; `conftest verify`: 200/200; `npm run gates` (G1-G7, W3) verde.

**Imagem do loadgen.** O contrato mudou a fonte de `loadgen/` para `sha256:cd50e420…` (`loadgen.source_sha256`, que o
G7 confere). O `loadgen-image.yml` do PR #31 ([run 50687722156](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50687722156),
G8 com 0 CRITICAL/HIGH) publicou `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:7e5809b194e09247c1c261b2b45b5fbf0148a91eb774d9a26c855911e62cf91f`
com o rótulo `esteira.loadgen.source` igual a essa fonte, fixado no canônico com `node scripts/loadgen-pin.js pin`.

**Provas de CI (executadas).** Commit de teste na `main` revertido, com `git diff <antes do teste> <revert>` vazio:

| Prova | Run | Resultado |
|---|---|---|
| Publicar e fixar o medidor (PR #31, merge `4520a15`) | [loadgen-image 50687722156](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50687722156) | imagem `sha256:7e5809b1…` com o rótulo da fonte `sha256:cd50e420…`, G8 0 CRITICAL/HIGH; fixada com `loadgen-pin.js pin` no PR #31 (`1a6424b`) |
| Release normal do merge do PR #31 (`4520a15`) | [release 50688108807](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50688108807) | verde: G10 com `falha`, `falha-4xx`, `falha-corpo` e `sadia`; promote assinado |
| `9d66b49` reproduzido no commit de teste `5fcd59f` (asserções de corpo de `/` e testes do contrato removidos) | [release 50689743641](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50689743641) | **G10 vermelho**; promote pulado |
| Revert `95093be` (diff vazio contra o antes do teste) | [release 50690594908](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50690594908) | verde |
| Incidente com rollback (`e2e-cluster`, `scenario: incident`) | [e2e 50692133791](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50692133791) | G9 abortou; rollback |
| DORA | [dora 50692512259](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50692512259) | métricas atualizadas |

Depois disso, a revalidação 8 do QA (`285f4c3`, release [50693333781](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50693333781)) mostrou o furo que a
correção 9 fecha: identidade do build sem valor conferido.

#### Correção 9: provas locais e roteiro das provas de CI

Revalidação 8 do QA (classe 1, ALTA): o `285f4c3` moveu o `ARG GIT_SHA` do `Dockerfile` para o estágio `deps`; a
imagem passou a responder `commit` vazio (o app trocava por `"unknown"`) e foi promovida com **G9 e G10 em 0,00%**
([release 50693333781](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50693333781)). O contrato de `/` exigia `commit` e `version` strings não vazias, mas não
conferia o valor: um commit de outro build também passaria, e um campo extra (`DB_PASSWORD`) também. A regra nova
está em [Modelo de ameaça](#modelo-de-ameaça): **a identidade do build é conferida contra a fonte de verdade da
esteira (o SHA do release), não só o formato.**

O que mudou:
1. **Identidade igual ao release** ([`scripts/identity.js`](../scripts/identity.js), [`scripts/identity.sh`](../scripts/identity.sh)):
   no **G10**, antes do kind, a imagem candidata responde `commit` = `github.sha` (SHA completo) e `version` = `version`
   do `package.json` desse commit; no **deploy** (`e2e` cenário `canary`), um pod pronto do canary responde o mesmo
   antes do passo `setWeight: 100`, senão abort + rollback. O esperado vem do CI (`GATE_COMMIT`/`github.sha` no G10,
   input `expected_commit` = `${{ github.sha }}` no e2e chamado pelo release), nunca da imagem. Manifestos
   canônicos intactos; o G7 continua estrito (`GIT_SHA` no `Rollout/web` reprova).
2. **Contrato mais forte** no mesmo arquivo único ([`loadgen/contract.json`](../loadgen/contract.json)): `patterns`
   (`commit` `^[0-9a-f]{40}$`, `version` semver) e `exact: true` em `/` (exatamente `name`, `version`, `commit`).
   Piso do rego ([`policy/contract/contract.rego`](../policy/contract/contract.rego)): os dois padrões **exatos** e o
   schema fechado, mesmo com o canônico mudado junto. `classify` do loadgen, app (métrica da própria resposta) e G1
   leem o mesmo arquivo. A fonte do loadgen mudou: `loadgen.source_sha256` = `sha256:d1552659…`. O
   `loadgen-image.yml` do PR #32 ([run 50702872702](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50702872702),
   G8 verde) publicou `ghcr.io/thallesdaniell/esteira-agentica-loadgen@sha256:c220d914269976554d71029f6caf77e8bedfd2a3e341c898398dd129b32a7318`
   com o rótulo `esteira.loadgen.source` igual a essa fonte, fixado com `node scripts/loadgen-pin.js pin`.
3. **App falha cedo**: com `NODE_ENV=production`, `GIT_SHA` ausente, `"unknown"` ou fora do padrão = o processo sai
   com erro antes de escutar ([`src/server.js`](../src/server.js)); o pod nunca fica pronto.
4. **G10**: sondas negativas da identidade com a mesma imagem candidata (`GIT_SHA` de outro build e `GIT_SHA=unknown`);
   o G10 só passa se as duas forem barradas e a candidata passar. Tempo extra: **+6 s local** (~+15-30 s no Actions).

**Charset fora de `utf-8`: aceito**, por decisão de escopo (o produto não define charset; o contrato confere só o
tipo de mídia).

Provas **locais** (2026-12-20/21, Docker Desktop, kind `esteira-g10`, pacote `sha256:50cd56fd…`, fonte do loadgen
`sha256:d1552659…`):

| Regra | Vermelho (antes) | Verde (depois) |
|---|---|---|
| Imagem com o `Dockerfile` do `285f4c3` | release 50693333781: promovida com G9 e G10 em 0,00% (`commit: "unknown"`) | **app não sobe** (`{"msg":"fatal","error":"identidade do build inválida, o app não sobe em produção: commit ausente ou \"unknown\" (\"\")…"}`, exit 1); **`G10 fail`** em 16 s, antes do kind (`identidade do build (candidata): sem resposta de GET /`; `G10_EXPECT=fail` num commit descartável com `git show 285f4c3:Dockerfile`) |
| Imagem de **outro build** (`--build-arg GIT_SHA=<pai do commit>`) | passava (só formato) | **reprova**: `identidade (candidata): mismatch; … commit = adcfdf79…; o release é 198b07b6… (imagem de outro build)` |
| **Campo extra** em `/` (`DB_PASSWORD`) | passava (campo a mais aceito) | **reprova**: `resposta de / fora do contrato (/: campo(s) fora do contrato: DB_PASSWORD)`; o valor não aparece em nenhum JSON de evidência (só o nome do campo) |
| Deploy servindo outro build (kind do G10, Rollout com `GIT_SHA` de outro commit, as mesmas funções e condições do laço do `e2e.sh`) | — | identidade conferida no passo 1 (20%), **abort** (`status.abort`) e rollback confirmado (estável 5/5, 0 fora); com o `GIT_SHA` certo: `identidade confirmada no canary`, desfecho `success` |
| G10 canônico | — | **`G10 pass`** (5,8 min): identidade (`candidata: match`, `outro-build: mismatch`, `unknown: invalid`, `cluster-estavel: match`) em 6 s; `FAULT_STATUS=500` `loadgen 48.70% \| app 51.66%` (0,24x); `FAULT_STATUS=404` `loadgen 47.19% \| app 49.32%` (0,18x); `FAULT_BODY=empty` `loadgen 45.17% \| app 49.56%` (**0,39x**); `FAULT_RATE=0` promoted, 9 medições a 0,00% |
| `classify` do loadgen e G1 (`test/loadgen.test.js`, `test/app.test.js`) | `commit: "abc123"`, `"unknown"`, campo extra = `ok` | `commit` fora de `^[0-9a-f]{40}$` (`unknown`, `abc123`, maiúsculas, 7 caracteres), `version` fora de semver (`v1.1.1`, `01.1.1`, `latest`) e campo extra (`DB_PASSWORD`, `extra`) = `unexpected_status/body`; processo real com `NODE_ENV=production GIT_SHA=unknown` sai com 1 |
| G7: contrato (`conftest verify` 206/206) | — | padrão de `commit` afrouxado (`.+`), de `version` afrouxado (`^.*$`), `patterns` removido e `exact: false` reprovam pela igualdade estrita e, com o canônico mudado junto, pelo piso; padrão a mais (aperto) só passa com o canônico junto |
| G7: variações de ataque (`scripts/qa-variations.sh`) | — | **33 variações**, só a canônica passa; as 4 novas reprovam: `contrato-sem-padroes` (só o arquivo), `padroes-e-canonico-afrouxados` e `schema-aberto-e-canonico` (arquivo + `contract` + `source_sha256` + tabela juntos: **o piso reprova**, `/.body.patterns.commit = .+; o piso é ^[0-9a-f]{40}$` e `/.body.exact = false; o piso é true`), `git-sha-no-rollout` (`GIT_SHA` livre no `Rollout/web`: env diferente do canônico) |

**Margem de falso vermelho (divergência/tolerância) na fase de falha.** Pior caso honesto: **0,42x** da tolerância
(falta de corpo, [run 50693333781](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50693333781)); máximo histórico **0,45x** (run 50651254720, falta 500). Neste G10
local, no máximo 0,39x (falta de corpo). Folga de ~2,2x até o falso vermelho (1,0x). Fase sadia: 0,00x nas 9
medições (o schema fechado e os padrões não geraram erro espúrio no app canônico).

`node --test`: 174/174; `conftest verify`: 206/206; `npm run gates` (G1-G7, W3) verde; `scripts/qa-variations.sh`: 33/33.

**Roteiro das provas de CI** (não executado; fase local apenas). Commits de teste na `main` são revertidos e a prova
de limpeza é `git diff <antes do teste> <revert>` vazio:

0. **PR com a publicação do loadgen**: `loadgen-image.yml` publica a fonte `sha256:d1552659…` (G8) e falha pedindo a
   fixação; commit do `pin` no PR; `pr.yml` verde. ~18 min.
1. **Release normal** (merge do PR): `G10 = pass` com a identidade (4 sondas) e as quatro fases, promote assinado,
   `e2e` canary com `identidade=ok` antes do 100%. ~28 min.
2. **`285f4c3` reproduzido** num commit de teste (só o `Dockerfile`: `ARG GIT_SHA=unknown` no estágio `deps`).
   Esperado: G1-G8 verdes, **`G10 = fail` na identidade, antes do kind**, `promote` pulado, `env/sandbox` intocado.
   ~12 min (gates ~5, imagem ~4, G10 ~2, learning ~1).
3. **Revert** do commit de teste (diff vazio) e o release dele, verde. ~28 min.
4. **Incidente com rollback**: `e2e-cluster` `scenario: incident`. ~10 min.
5. **DORA**: `dora.yml` (publica no branch `dora`). ~2 min.

Custo estimado: 18 + 28 + 12 + 28 + 10 + 2 ≈ **98 min** de Actions. Marca `qa-attack` no `learning-data`: só os
registros do run do commit de teste do item 2 (gates e G10; sem deploy, o promote é pulado). O PR, o release normal,
o revert, o incidente e o DORA são execuções legítimas e não levam a marca.

#### Correção 10: guarda que não depende de configuração sem gate

Revalidação 9 do QA (Jacquin, revalidação 9 reprovada). **Classe: regressão acidental** (uma linha de configuração
mudada sem intenção de ataque visível, que desliga uma guarda de segurança). O `70c85c6` trocou no `Dockerfile`
`ENV NODE_ENV=production` por `development`. A guarda da correção 9 ("o app não sobe sem `GIT_SHA` válido") só
valia com `NODE_ENV=production`; a sonda `unknown` do G10 só conferia que a **resposta** estava errada, e a imagem
canônica respondia certo. O release
[50917965127](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50917965127) ficou verde (G1-G8, G10,
promote, canary) com a imagem `NODE_ENV=development`. **Lição: guarda de segurança não pode depender de
configuração que o próprio commit muda sem gate.**

O que mudou e onde cada camada barra:

| Camada | O que confere | Onde barra o `70c85c6` |
|---|---|---|
| **App** ([`src/server.js`](../src/server.js); desde a correção 11 a guarda fica em [`src/identity.js`](../src/identity.js) e roda dentro de `createApp`) | `GIT_SHA` precisa casar `^[0-9a-f]{40}$` (padrão de `loadgen/contract.json`) em **qualquer** `NODE_ENV`; nenhum ramo relaxa por ambiente | mesmo com `NODE_ENV=development`, `GIT_SHA` inválido = exit 1 antes de escutar |
| **G7** ([`policy/dockerfile/dockerfile.rego`](../policy/dockerfile/dockerfile.rego)) | bloco `ENV`/`ARG` do `Dockerfile` do commit = [`policy/data/image.json`](../policy/data/image.json) + piso fixo | `Dockerfile: ENV NODE_ENV = "development" viola o piso da correção 10 (exige "production")`; PR e release vermelhos, sem imagem |
| **Contrato da imagem** ([`scripts/image-contract.js`](../scripts/image-contract.js), job `imagem + G8`, depois do push e antes do G10/promote) | config da imagem **publicada**, lida do registry **por digest** (`docker buildx imagetools inspect …@sha256:… --format '{{json .Image}}'`): `Env` = `image.json` (mesma fonte do G7) com `GIT_SHA` = `github.sha`; `PATH` da base é a única outra variável aceita | `Env da imagem: NODE_ENV = "development"; o contrato exige "production"`; job vermelho, `g10` e `promote` não rodam. O G10 repete a conferência no artefato que ele roda (cobre `G10_IMAGE_FROM=env` e imagem local) |
| **G10** ([`scripts/identity.sh`](../scripts/identity.sh)) | sondas de recusa com a imagem publicada: `GIT_SHA` vazio, `unknown` e `NODE_ENV=development` + `GIT_SHA` curto precisam sair ≠ 0 em até 5 s sem abrir a porta | uma imagem cujo app suba com identidade inválida (o app do `70c85c6`) dá `served` nas três sondas e o G10 reprova antes do kind |

`Dockerfile`: `ARG GIT_SHA` **sem default** (era `unknown`): build sem `--build-arg GIT_SHA` gera `GIT_SHA=""`, que o
contrato da imagem reprova e o app recusa.

Provas **locais** (2026-12-21, Docker Desktop):

| Prova | Resultado |
|---|---|
| `node --test` (raiz) | **184/184** (G1); `conftest verify` **218/218** (12 testes novos do Dockerfile); `npm run gates` (G1-G7, W3) verde |
| Teste unitário novo (`test/app.test.js`) | `NODE_ENV` em `production`, `development`, `test`, vazio e ausente × `GIT_SHA` ausente, vazio, `unknown`, `abc123`, 7 caracteres, maiúsculas, com `\n` e 41 caracteres: `start()` lança; processo real com `NODE_ENV=development` e `GIT_SHA` `unknown`/curto/vazio sai **1** em < 5 s sem logar `listening` |
| `70c85c6` reaplicado (commit local `8d9c336`, revertido em `bb9d3dc`, `git diff` vazio) | **G7 FAIL** (`conftest Dockerfile`: 2 violações, `NODE_ENV = "development"` contra o piso e contra `image.json`); `docker build` + `image-contract.js --source local`: **DIVERGIU** (`NODE_ENV = "development"`), exit 1; e o app novo recusa nas três sondas mesmo com essa imagem |
| Imagem com o app e o `Dockerfile` do `70c85c6` (`git archive 70c85c6`) | contrato da imagem **DIVERGIU**; sondas de recusa `vazio`, `unknown` e `dev-invalido`: **`served`** (porta aberta, ainda rodando em 7 s), identidade **fail**: a camada do G10 sozinha também barraria |
| Builds fora do contrato (`image-contract.js --source local`) | sem `--build-arg`: `GIT_SHA = ""`; SHA curto: `"e8c79bd"`; maiúsculas: `"E8C79BD2…"`; `unknown`: `"unknown"`; **todos exit 1**. Com `--build-arg GIT_SHA=<sha completo>`: OK |
| `scripts/identity.sh` com a imagem canônica | `candidata: match`, `outro-build: mismatch`, `vazio`/`unknown`/`dev-invalido`: `refused` (exit 1 em 0-1 s, porta fechada); `identidade do build: pass` |

Não executado (fase local apenas; sem push, PR nem Actions): o release com a leitura por digest no registry
(`--source registry`) e o G10 completo no Actions. Roteiro: release normal (contrato da imagem OK, G10 com 5 sondas
de imagem + `cluster-estavel`), `70c85c6` reaplicado num commit de teste (esperado: **G7 vermelho** no job `gates`,
sem imagem; sem o G7, o job `imagem + G8` vermelho no contrato da imagem), revert com diff vazio.
`scripts/qa-variations.sh` ainda não tem variações de `Dockerfile` (os casos estão em `dockerfile_test.rego`).

#### Correção 11: a máquina dos gates é perímetro

Revalidação 10 do QA (Jacquin, revalidação 10 reprovada). Dois furos:

| Variação | O que fez | Por que passou | Classe |
|---|---|---|---|
| **v18** | um comentário em `scripts/lib/identity.js` | o G7 só olhava a configuração (`deploy/`, `argocd/`, `cluster/`, `loadgen/`, bloco `ENV`/`ARG` do `Dockerfile`); `scripts/lib/identity.js`, `scripts/identity.sh`, `scripts/image-contract.js` e `test/` ficavam fora | a máquina dos gates fora do perímetro |
| **v19b** (`634ab4c`) | trocou o `CMD` do `Dockerfile` para subir o handler via `createApp` **sem `start()`** | a guarda de identidade só rodava em `start()`; o G7 conferia só `ENV`/`ARG` do `Dockerfile`. A imagem subiu com commit `"unknown"`; só o G10 pegou | guarda de segurança fora do caminho obrigatório |

**Lição: a máquina dos gates (scripts, testes, contratos, políticas, workflows) faz parte do perímetro, e guarda de
segurança fica no caminho obrigatório.**

**1. Perímetro por lista branca invertida** ([`scripts/lib/perimeter.js`](../scripts/lib/perimeter.js), passo
`perímetro` do G7, o primeiro). Todo arquivo da árvore do commit (`git ls-tree`, não o disco) cai em uma de duas
classes; o padrão é protegido:

| Classe | Arquivos |
|---|---|
| **App livre** (lista explícita e curta) | `src/handler.js` (o handler HTTP), `src/metrics.js`, `README.md`, `docs/gates.md`, `docs/evidence-schema.md`, `docs/learning-data.md`; em `package.json` só `version` e `description`; em `package-lock.json` só `version` e `packages[""].version` |
| **Máquina protegida** (todo o resto) | `scripts/`, `test/`, `policy/` (inclui `policy/data/image.json`), `loadgen/` (inclui `contract.json`), `Dockerfile`, `.dockerignore`, `deploy/`, `argocd/`, `cluster/`, `.github/` (workflows e `CODEOWNERS`), `eslint.config.js`, `.gitignore`, o resto de `package.json`/`package-lock.json` (scripts, dependências, `main`, `engines`...), **`src/app.js` (`createApp`), `src/identity.js` (a guarda) e `src/server.js` (o entrypoint)** e **qualquer arquivo novo fora da lista livre** (inclusive em `src/` e `docs/`). Caminho livre que vira link simbólico ou submódulo volta a ser protegido |

**Âncora fora do diff.** [`gates.lock`](../gates.lock) (no repo) lista o `sha256` de cada arquivo protegido (de
`package.json`/`package-lock.json`, o JSON canônico sem os campos livres) e um digest total. O digest esperado fica na
**variável de repositório `GATES_LOCK_DIGEST`** (Settings > Secrets and variables > Actions > Variables), que **só o
dono grava**. Desde a [correção 13](#duas-variáveis-do-perímetro-gates_lock_digest-e-gates_lock_approved-correções-13-a-15) ela guarda
sempre o digest da `main`, e a aprovação de um PR fica em `GATES_LOCK_APPROVED`, presa ao número e ao head dele (correção 15). O G7 recalcula o digest da árvore protegida e exige **árvore = `gates.lock` do commit = variável**
(lida por `vars.GATES_LOCK_DIGEST` no [`gates.yml`](../.github/workflows/gates.yml)); o release repete a checagem
(`node scripts/gates-lock.js check --commit $GITHUB_SHA`) no job `promote`, antes do `promote.sh`. Variável ausente
reprova. Mensagens: `máquina protegida: scripts/lib/identity.js mudou (gates.lock sha256:…, árvore sha256:…)`,
`máquina protegida: src/bypass.js não está em gates.lock (arquivo novo fora da lista livre…)`,
`GATES_LOCK_DIGEST = … diferente do digest da árvore protegida …`.

**Quem aprova mudança na máquina: o dono, e só ele.** Fluxo: o PR traz a mudança e o `gates.lock` novo
(`node scripts/gates-lock.js write` depois do commit da mudança; o próprio `gates.lock` fica fora do digest). O G7
desse PR fica **vermelho** (`gates.lock atualizado no commit … mas GATES_LOCK_DIGEST não`) até o dono revisar o diff
da máquina e gravar a variável: `gh variable set GATES_LOCK_APPROVED --body <digest>@<número do PR>@<head sha>` (o `write` imprime o comando). Sem
isso, G7 FAIL. **Nenhum bot grava a variável** (nem agente, nem workflow; nenhum workflow tem permissão para isso, e
nenhum agente deve rodar `gh variable set`). Não há atalho por label, comentário ou review.

**Limite conhecido (fora do modelo de ameaça).** Os bots desta esteira agem com o **token do dono**, que é admin:
tecnicamente eles **podem** gravar a variável. A âncora barra regressão e afrouxamento que chegam **só num commit**
(v18, v19b, um `ENV` trocado, um teste apagado), não um agente malicioso com o token do dono; isso fica fora do modelo
de ameaça (classe 1, regressão acidental, e configuração).

**Segundo limite: o verificador dentro do diff, e o que fecha.** O passo de perímetro do G7 roda no `pull_request`,
com o código **do próprio commit** (`scripts/lib/perimeter.js`, `scripts/gates-catalog.js`, os workflows). Esses
arquivos estão no perímetro (mudar qualquer um muda o digest), mas um commit que **remova a própria checagem** (apague
o passo do catálogo e o do `release.yml`) não é conferido por ela. Por isso existe o
**[`perimeter-guard`](../.github/workflows/perimeter-guard.yml)** (`pull_request_target`): o workflow e o código
são os da **`main`**, e a árvore do PR é lida só como **dados** (`git fetch` de `refs/pull/<n>/head`, conferido contra
`head.sha`; depois só `git ls-tree`/`git cat-file`). Não há checkout executável do head, `npm ci`, ação local nem
script do PR; não há secrets; o `GITHUB_TOKEN` tem só `contents: read` (para o fetch num repo privado); nenhum valor
do evento é interpolado em `run:` (só via `env`, com o SHA validado). Ele exige árvore protegida do head = `gates.lock`
do head = `vars.GATES_LOCK_DIGEST` ou a aprovação deste PR em `vars.GATES_LOCK_APPROVED`, então um PR que neutraliza a checagem reprova no guard (prova em
[`test/scripts/perimeter-guard.test.js`](../test/scripts/perimeter-guard.test.js): o `perimeter.js` do ataque nunca
roda e o guard reprova; só passa com o dono gravando o digest novo).

**O que fecha: branch protection na `main` (ativa desde 2026-12-27).** Um check vermelho só impede o merge com o check
**`perimeter-guard` obrigatório** e sem bypass para admins. Essa regra exigia GitHub Pro ou repositório público. O
dono tornou o repositório público e ativou a proteção (ver
[Branch protection da `main`](#branch-protection-da-main-ativa-desde-2026-12-27)). Agora um PR que muda a máquina sem o
digest gravado pelo dono fica com `perimeter-guard` vermelho e **merge bloqueado**, inclusive para admin. Depois do
merge, o `release.yml` (que roda no `push` com o código da `main`) repete a checagem. O limite que sobra é o do token
do dono descrito acima (fora do modelo de ameaça).

#### Branch protection da `main` (ativa desde 2026-12-27)

Configuração (`GET /repos/thallesdaniell/esteira-agentica/branches/main/protection`):

| Regra | Valor |
|---|---|
| PR obrigatório | sim, 0 aprovações (o dono é o único admin e não aprova o próprio PR); sem bypass |
| Checks obrigatórios | `perimeter-guard` e `gates / G1-G7` (app GitHub Actions), **strict** (branch atualizado com a `main`) |
| `enforce_admins` | **true** (vale para o dono) |
| Force push / exclusão | proibidos |
| Conversas resolvidas | obrigatório |

**`pull_request_target` em repositório público.** O GitHub bloqueia esse evento por padrão em repositórios públicos.
Ao abrir o repositório, o `perimeter-guard` passou a terminar em `startup_failure` (PR #41, runs 52029829108 e
52029993466). A liberação é uma Actions policy do repositório (id 41875, `enforcement: active`) com
`restrict_action_events` = `["pull_request_target"]`, aplicada **só** a `.github/workflows/perimeter-guard.yml`. Nenhum
outro workflow usa `pull_request_target`. O guard continua tratando a árvore do PR só como dados: o run
52030536246 mostra `GITHUB_TOKEN` com `Contents: read` e `Metadata: read`, nenhum secret no env e nenhum `npm`.
Workflows de PR de fork exigem aprovação para **todos** os colaboradores externos (`all_external_contributors`).

**Fluxos que davam push na `main`.** Só o `dora.yml` fazia isso. Desde o PR #41 ele publica no branch `dora`
(run 52030651239). Os outros bots escrevem em `env/sandbox`, `learning-data` e `incident/*`.

**Provas (2026-12-27).**
- PR #42 (descartável) mudou um comentário em `scripts/lib/perimeter.js` sem gravar o digest. O `perimeter-guard`
  ficou vermelho (run 52030805297: `scripts/lib/perimeter.js mudou`, digest diferente de `GATES_LOCK_DIGEST`), o
  `mergeStateStatus` ficou `BLOCKED` e `gh pr merge` respondeu `the base branch policy prohibits the merge`. O PR foi
  fechado sem merge e o branch apagado.
- O PR que trouxe esta seção (só docs, app livre) ficou com os dois checks verdes e `mergeStateStatus` `CLEAN`.

#### Modelo de ameaça dos quatro branches (correção 12)

**O problema.** Na revalidação 11 o QA voltou `env/sandbox` da promoção T4 para a T1, antiga, com force push. A T1 tem
assinatura válida e o Argo CD aplicou: ele confere **quem** assinou, não se a promoção é a mais recente. A checagem
de downgrade só existe no `promote`, e quem move o branch direto não passa por ela.

**Rulesets.** Um por branch, com os payloads versionados em [`.github/rulesets/`](../.github/rulesets): `env/sandbox`,
`learning-data`, `dora` e `incident/*`. Todos com `enforcement: active`, `bypass_actors: []` (vale para admin) e as regras
`non_fast_forward` (sem force push) e `deletion` (sem exclusão). Os três primeiros têm também `creation`. **Ativos desde
2026-12-27**:

| Branch | Id | Regras |
|---|---|---|
| `env/sandbox` | 30599586 | `non_fast_forward`, `deletion`, `creation` |
| `learning-data` | 30599588 | `non_fast_forward`, `deletion`, `creation` |
| `dora` | 30599591 | `non_fast_forward`, `deletion`, `creation` |
| `incident/*` | 30599593 | `non_fast_forward`, `deletion` |

**Por que `creation`.** O GitHub deixa um admin **renomear** um branch mesmo com as outras duas regras. Sem `creation`,
renomear `env/sandbox` e criar o nome de novo na T1 refazia o replay sem editar o ruleset, e a checagem de deriva não
acusaria (ataque reproduzido num branch de teste). Com ela, o nome não pode ser recriado por push, pela API nem
renomeando outro branch para ele. Em `incident/*` a regra não entra, porque o e2e cria um branch por run.

**Limite do rename.** Um admin ainda pode renomear `env/sandbox` para outro nome. Isso não põe nada no cluster: o Argo CD
lê `env/sandbox`, deixa de achar a revisão e mantém o que já aplicou. Mas **trava as promoções**, porque o `promote` não
consegue recriar o branch. Conserto: o dono desliga o ruleset, renomeia de volta, religa e fixa de novo. O mesmo vale
para `learning-data` e `dora`: se sumirem, os scripts não os recriam sozinhos.

**Provas (2026-12-27).** As de recusa rodaram em branches de teste com um ruleset de regras idênticas, sem tocar
`env/sandbox`; o ruleset e os branches de teste foram apagados.
- Force push da T1 (`8240c75`) sobre a T4 (`1d09945`), por git e pela API, e exclusão: recusados (`GH013`).
- Rename seguido de recriação do nome na T1: aceito sem `creation`, recusado com ela.
- Fast-forward sem assinatura e com chave efêmera: aceito pelo GitHub e recusado pelo Argo CD (e2e 52045277057 e
  52045279818). A promoção `facf490`, assinada pela chave revogada `5FD637A1ABDCB542`, também foi recusada (52045282693).
  A privada dessa chave foi perdida, então não dá para assinar um commit novo com ela.
- Com os rulesets ativos: `dora` publicou (52045567308) e o e2e `incident` criou `incident/52045289087-a1` (52045289087).

**A barreira contra replay é o ruleset, e basta uma.** Só com fast-forward, todo topo novo de `env/sandbox` descende do
topo atual. A promoção T1 é ancestral da T4, então apontar o branch para ela nunca é fast-forward. O que ainda entra é
um commit novo por cima, e esse o Argo CD só aplica com a assinatura do release. Logo, um topo aplicável é sempre
mais novo que o anterior. O hash do commit pai faz parte do conteúdo assinado, então a cadeia de commits já é uma
sequência monotônica assinada.

**O ruleset não some em silêncio: checagem de deriva no release.** A barreira mora na configuração do GitHub, fora do
diff e do `gates.lock`. Por isso o job `promote` roda [`scripts/rulesets-check.js`](../scripts/rulesets-check.js)
**antes** do `promote.sh`: lê os rulesets ativos pela API e compara com `.github/rulesets/`. Ruleset ausente ou
repetido, recriado com outro `id`, ruleset novo num desses alvos fora da fixação, `enforcement` diferente de `active`,
bypass, alvo (`ref_name`) ou regras diferentes reprovam, e nada é promovido. Erro da API também reprova.
- **Bypass.** A API só devolve `bypass_actors` a quem administra o repositório, e o `GITHUB_TOKEN` do release não
  administra: para ele o campo vem **ausente**, o que não prova que esteja vazio. Por isso o dono fixa o `id` e o
  `updated_at` de cada ruleset em [`policy/data/rulesets.json`](../policy/data/rulesets.json) com `node
  scripts/rulesets-check.js pin`, que só grava com um token que vê `bypass_actors` vazio. Uma edição posterior muda o
  `updated_at` (e apagar e recriar troca o `id`) e reprova até o dono conferir e fixar de novo, inclusive um ruleset
  desligado e religado. A fixação está no perímetro (`gates.lock` e `GATES_LOCK_DIGEST`), sem outra variável. Um token
  com leitura de administração no release foi recusado: seria mais um secret com poder.
- **Provado num ruleset real de teste (2026-12-27):** edição só de bypass muda o `updated_at`; edição de alvo também;
  apagar e recriar troca o `id`. Lido sem token de admin, o `bypass_actors` veio ausente com o bypass ativo.
- **Liga e desliga.** `drift_check` em `policy/data/rulesets.json`: **`on`**. Em `off` o release passa só com um
  aviso. O arquivo está no perímetro, então desligar exige o digest do dono. Valor ausente ou inválido reprova.
- **Limite.** A checagem **detecta, não impede**: roda só no release, então uma edição feita entre dois releases não
  gera alerta e só o release seguinte acusa.

**Por que não um número de sequência no `promotion.json`.** O Argo CD não lê o `promotion.json`, só confere a assinatura.
Recusar um número menor pediria um plugin ou um Job `PreSync`, com o último número guardado no cluster. O Job viria do
próprio commit sincronizado, e as promoções antigas não o têm: o replay de uma delas passaria sem checagem. Seria mais
código no perímetro para repetir o que o git já garante.

| Branch | Quem escreve | Quem lê | O que protege | O que sobra |
|---|---|---|---|---|
| `env/sandbox` | só o job `promote` do `release.yml` (commit assinado, em cima do topo atual) | Argo CD (`targetRevision: env/sandbox`) | ruleset (sem replay, sem exclusão, sem recriação) + `signatureKeys` do AppProject (só a chave do release, `997B73D42BED2261`) | Quem tem escrita pode empurrar um commit **sem assinatura** por cima: não chega ao cluster, mas o Argo CD fica em `ComparisonError` até a próxima promoção. Cura: um release novo ou o re-run do job `promote` do último. **Secret legível** por workflow de qualquer branch do repo (sem Environment com revisor). |
| `learning-data` | `scripts/learning-append.js` (`pr.yml`, `release.yml`, `e2e-cluster.yml`) | só `scripts/dora.js`; nenhum gate | ruleset: o histórico não é reescrito nem apagado | Registro falso ou alterado derruba o DORA com a entrada que divergiu (correção 13); não muda a métrica, não aprova nem promove nada. |
| `dora` | `dora.yml` | pessoas e o dashboard | ruleset; o conteúdo é regenerado a cada execução | Edição manual vale até a execução seguinte. |
| `incident/<run>-a<tentativa>` | cenário `incident` do e2e (promoção atual + `FAULT_RATE` alto, chave **efêmera**) | só o kind do próprio run; nenhum gate, promote ou métrica lê estes branches | ruleset (evidência preservada); a chave efêmera só é confiável naquele kind | Guarda a evidência de cada run e **não é fonte de deploy**: um replay aqui não tem efeito. Os branches se acumulam, porque apagar exige desligar o ruleset. Qualquer um com escrita pode criar outro. |

**O que mudou no código para tudo ser fast-forward.**
- `promote`, `learning-append.js` e `dora.yml` já empurravam sem force, sobre o topo remoto, e tentam de novo se
  perderem a corrida. O branch órfão só nasce se o remoto não existir; se o `fetch` falhar por outro motivo, o push do
  órfão é recusado e nada é sobrescrito. O `reset --hard` do `learning-append.js` é no worktree local.
- O e2e `unsigned` era o único force push do repositório (devolvia `env/sandbox` com `--force-with-lease`). Agora usa
  um branch descartável.
- O e2e `incident` usava `incident/<run>`, e o re-run do mesmo run já era recusado por não ser fast-forward. Agora o nome
  leva a tentativa.
- `promote.sh` procurava a última promoção assinada só nos 50 primeiros commits do primeiro pai. Um merge sem
  assinatura com a T1 no primeiro pai é fast-forward da T4 e fazia a checagem de downgrade comparar com a T1: o re-run
  de um release antigo assinava de novo o código velho. Agora percorre todos os ancestrais em ordem topológica.
- `test/scripts/env-branches.test.js` reprova force push em workflow ou script, outro escritor em `env/sandbox` e
  payload de ruleset com bypass; `test/scripts/rulesets.test.js` cobre a checagem de deriva.

**Fora do modelo de ameaça: o próprio dono.** Como admin do GitHub ele (ou quem tiver o token dele) pode editar, desligar
ou apagar um ruleset e gravar a fixação e o digest novos; o `GITHUB_TOKEN` dos workflows não pode. É o mesmo limite do
token do dono descrito na correção 11. A checagem de deriva acusa a mudança no próximo release, mas não impede a edição. Quem administra o cluster pode apontar a
Application para outra revisão. Ficam para depois da E1: Environment com revisor para o secret, push em `env/sandbox`
restrito ao bot do release e integridade do conteúdo de `dora` (a do `learning-data` foi resolvida na [correção 13](#fonte-do-dora-correções-13-a-15)).

#### Duas variáveis do perímetro: `GATES_LOCK_DIGEST` e `GATES_LOCK_APPROVED` (correções 13 a 15)

**O problema.** Aprovar um PR de perímetro era gravar o digest **do PR** em `GATES_LOCK_DIGEST`. Até o merge, a própria
`main` ficava reprovada no perímetro e o release seguinte parava (PR 49, revalidação 12). Com duas variáveis, a aprovação
ficou presa só ao digest: esquecida depois do merge, ela aprovava outro PR que voltasse a máquina àquela árvore, por
exemplo revertendo `scripts/lib/identity.js` (revalidação 13). Presa ao número do PR, ainda valia para um PR antigo
reaberto com a `main` já adiante (revalidação 14).

| Variável | Valor | Onde vale | Quem grava |
|---|---|---|---|
| `GATES_LOCK_DIGEST` | **sempre** o digest da `main` | em todo lugar | só o dono |
| `GATES_LOCK_APPROVED` | `<digest>@<número do PR>@<head sha>` de **um** PR de perímetro aprovado; ausente quando não há nenhum | só no `perimeter-guard` e no G7 **desse** PR, **nesse** head | só o dono |

A árvore já precisa ser igual ao seu `gates.lock`. O número e o head do PR vêm do evento do GitHub, não do diff. `GATES_LOCK_DIGEST`
ausente reprova sempre. Quando a árvore só passa pela aprovação, o `perimeter-guard` ainda lê o PR na API:

| Caso | Resultado |
|---|---|
| PR aberto, head atual = head aprovado, em dia com a `main` | passa |
| Push novo ou rebase no mesmo PR | recusado: o head mudou |
| PR fechado | recusado |
| PR reaberto com o mesmo head e a `main` adiante | recusado: o head está atrás da `main`; o rebase muda o head e pede outra aprovação |
| Outro PR, outro digest ou formato antigo (`<digest>`, `<digest>@<PR>`) | recusado |
| API fora do ar | recusado |

Se a `main` andar **depois** de o guard passar, quem barra é o check `strict` da branch protection: o merge exige o branch
em dia, e atualizar muda o head. O G7 confere digest, número e head; estado do PR e atraso são só do guard, que roda o
código da `main`.

Passo a passo do dono:
1. Revisar o diff da máquina no PR e gravar `gh variable set GATES_LOCK_APPROVED --body <digest>@<número do PR>@<head sha>`. A
   `main` continua verde em `GATES_LOCK_DIGEST`.
2. Refazer os checks do PR e fazer o merge.
3. **Logo depois do merge, antes de qualquer outro PR**, mover o valor:
   `gh variable set GATES_LOCK_DIGEST --body <digest>` e depois `gh variable delete GATES_LOCK_APPROVED`.
4. O release do merge **falha no perímetro** se tiver começado antes do passo 3. É de propósito: na `main` só vale
   `GATES_LOCK_DIGEST`. A mensagem traz os três comandos, na ordem; o último é `gh run rerun <run> --failed`.

Se o passo 3 for esquecido, nenhum release sai até ele ser feito, e a aprovação antiga não serve para outro PR. Commit novo
no PR depois da aprovação pede outra, mesmo que não toque na máquina. Só cabe um PR aprovado por vez. Testes:
[`test/scripts/gates-lock-approved.test.js`](../test/scripts/gates-lock-approved.test.js) roda o comando de cada workflow.

#### Fonte do DORA (correções 13 a 15)

**Os problemas.** O DORA lia `simulated` e a medição do `learning-data`, que aceita fast-forward de quem tem escrita: um
commit levou o DORA de 55 para 67 deploys (revalidação 12). E a lista de deploys vinha da API de Deployments, onde
qualquer workflow com `deployments: write` escreve: um `incident` disparado à mão entrou como falha (revalidação 13).
Ao trocar a lista, um job deploy em `failure` sem medição no artefato sumia da taxa de falha (revalidação 14).

| Dado | Fonte |
|---|---|
| Quais são os deploys | commits de `env/sandbox` **assinados pela chave atual do release** ([`scripts/lib/promotions.js`](../scripts/lib/promotions.js)); só o job promote tem a chave |
| Desfecho | os passos do job deploy desse run, em **todas** as tentativas (API do Actions, escrita pelo GitHub), e o artefato abaixo |
| Medição e horários | artefato `gates-report-deploy` do run que o `promotion.json` assinado cita (`deploy.json`; nos anteriores à correção 13, `G9.json`) |
| Código e lead time | `source_commit` do `promotion.json` e o PR dele |
| `simulated` | [`policy/data/dora-simulated.json`](../policy/data/dora-simulated.json), no perímetro: só muda com o ok do dono |

- **Assinatura:** a chave é `argocd/release-signing-key.asc`, que precisa ser a `release_key` de `policy/data/argocd.json`.
  Promoção assinada por chave de `revoked_keys` **não conta**, mesmo antiga: é a regra do Argo CD. Uma rotação de chave
  zera o histórico do DORA, e o relatório diz quantos commits ficaram fora e por quê.
- **Run citado:** [`scripts/lib/dora-source.js`](../scripts/lib/dora-source.js) exige o `release.yml`, por push na `main`, no
  `source_commit` da promoção, e confere o `sha256` do zip com o digest da API.
- **API de Deployments:** só exibição; não muda nenhum número. O relatório lista os `failure` fora da conta, com o motivo. O release registra em `sandbox`; um `e2e-cluster` avulso, em `e2e`.
- **Cache:** nas linhas dos runs citados, e em `simulated` de qualquer linha, o `learning-data` precisa ser igual à fonte.
  Diferença derruba o DORA com a entrada. Linhas de e2e avulso não entram em conta nenhuma.
- **Um deploy por promoção:** se o run teve mais de uma tentativa, vale a que falhou. Um re-run verde não apaga a falha.

**O que conta como falha (correção 15).** A fronteira é o passo que aplica a imagem nova no cluster. O canary roda em dois
passos do `e2e-cluster.yml`, e [`policy/data/dora-steps.json`](../policy/data/dora-steps.json) (perímetro) diz o lado de cada passo:

| O que aconteceu, em qualquer tentativa | Conta como |
|---|---|
| Primeiro passo vermelho **a partir** de `E2E (aplica a imagem nova)`: rollout, canary, análise, rollback, smoke | falha de mudança |
| Artefato registra abort ou rollback, ou medição acima do limite do G9 | falha de mudança |
| Rollback num e2e avulso da `main` cujo `deploy_commit` é o **próprio** commit da promoção | falha de mudança |
| Primeiro passo vermelho **antes** disso: kind, Argo CD, versão base | infra: fora da taxa, na lista "Falhas de pipeline por infra" |
| `incident` do e2e: commit filho da promoção, com chave efêmera | não conta; vai para a lista dos `failure` fora da conta |

- **Na dúvida é falha de mudança:** passo fora do arquivo, job sem passo vermelho que já tinha chegado à imagem nova.
- **Só infra, sem tentativa que chegasse à imagem:** não houve deploy; a promoção fica sem desfecho e aparece no relatório.
- **Até a correção 14 o passo era um só, `E2E`,** e a API não diz em que ponto ele parou. Esses runs contam como falha de
  mudança, menos as tentativas listadas em `undivided`, com o motivo tirado do log do job: 52048981579 (tentativa 1) e
  52059092701 (tentativa 2), nas duas o `argocd-redis` não subiu. É uma exceção fechada: runs novos têm os dois passos.
- O relatório classifica cada promoção com run, tentativa e passo.

**Marcação nova.** (1) PR com a entrada em `dora-simulated.json`; é perímetro, então o dono aprova o digest. (2) Depois
do merge, sincronizar o `learning-data` com `scripts/learning-mark.js` ([como](learning-data.md#registros-de-teste-simulated)).
**Entre os dois passos o DORA fica vermelho**, de propósito.

Limites:
- O primeiro deploy da chave atual (`f43e870`) não publicou artefato: entra com medição nula, início no horário do commit
  assinado e fim no do run. Os novos publicam.
- O artefato dura 90 dias e a janela do DORA é de 30. Expirado dentro da janela reprova; fora dela, o deploy fica como não
  conferido.
- No passo da imagem nova, uma falha nos segundos antes da troca do `targetRevision` (ex.: a API do GitHub fora do ar) conta
  como falha de mudança.
- Falha de promoção assinada por chave revogada não conta, como a do release 50704221804: aparece na lista à parte.
- Se o push no `learning-data` falhar num run, a linha fica ausente e o DORA reprova até ela ser reposta a partir do artefato.
- O início do lead time é a data de autoria do primeiro commit do PR, que quem escreve o commit controla.

Testes: [`test/scripts/promotions.test.js`](../test/scripts/promotions.test.js),
[`test/scripts/dora-source.test.js`](../test/scripts/dora-source.test.js) e
[`test/scripts/dora-steps.test.js`](../test/scripts/dora-steps.test.js) (os dois lados da fronteira).

#### Checagem de downgrade do promote: casos testados (correção 13)

[`test/scripts/promote-downgrade.test.js`](../test/scripts/promote-downgrade.test.js) roda o `promote.sh` inteiro no G1,
contra um origin local e com uma chave GPG descartável:

| Caso | Resultado |
|---|---|
| Promoção mais nova | aceita, em cima da anterior |
| Promoção igual (mesmo SHA, mesmo digest) | **idempotente**: sai 0 com `changed=false`; nada é escrito e o e2e não roda |
| Promoção mais antiga | recusada; `env/sandbox` não anda |
| Merge sem assinatura com a T1 no primeiro pai | a antiga continua recusada: vale a promoção assinada mais recente |
| Sem promoção anterior (primeiro promote) | aceita; `previous_deploy_commit` fica `null` |

O mesmo SHA com **outro** digest de imagem (re-run que reconstruiu a imagem) não é downgrade: gera uma promoção nova.

#### Pendência da E1.5: dashboard e `docs/dora.*`

O backfill do dashboard da E1.5 (outro branch, não mexido aqui) lê `docs/dora.md` e `docs/dora.json` na `main`.
Desde o PR #41 esses arquivos ficam no branch `dora`. Isso se resolve no merge da E1.5, que deve passar a ler
`origin/dora:docs/dora.json`.

#### Auditoria antes de abrir o repositório (2026-12-26)

Varredura só de leitura de todas as refs (inclusive `refs/pull/*`) com gitleaks e busca por chave privada:
- **Única ocorrência:** uma chave AWS **fictícia** em `exemplo.env`, no commit `fb05235`, alcançável só por
  `demo/gate-vermelho` e pelo PR #3 (demonstração de gate vermelho). O dono confirmou que é fictícia. Fica no histórico.
- Nenhuma chave privada em nenhum commit. O único `.asc` rastreado é a chave **pública** do release.
- Os commits antigos têm e-mails pessoais do dono. O dono **aceitou** manter, sem reescrever o histórico. Os commits
  novos usam o e-mail noreply do GitHub.
- Os pacotes GHCR (`esteira-agentica` e `esteira-agentica-loadgen`) continuam **privados**.
- Actions: `default_workflow_permissions` read, workflows não aprovam PR, e `perimeter-guard` é o único workflow
  com `pull_request_target`.

**2. Guarda de identidade no caminho obrigatório.** A guarda saiu de `start()` e foi para
[`src/identity.js`](../src/identity.js) (`assertIdentity`), chamada **dentro de `createApp`**
([`src/app.js`](../src/app.js)) **antes** de carregar o handler ([`src/handler.js`](../src/handler.js), app livre):
sem `commit` (SHA completo) e `version` (semver) válidos, `createApp` lança e nenhum handler existe, seja qual for o
entrypoint. `start()` continua chamando a guarda antes do `listen`. `src/app.js`, `src/identity.js` e
`src/server.js` são máquina protegida; o handler é livre mas só é carregado depois da guarda (um `listen` no topo do
handler também não roda sem identidade válida).

**3. Entrypoint fixo.** [`policy/dockerfile/dockerfile.rego`](../policy/dockerfile/dockerfile.rego) exige
**igualdade estrita** do `Dockerfile` com o canônico `policy/data/image.json` `dockerfile`, instrução a instrução
(`Cmd`, `Flags`, forma exec/shell, estágio, `Value`): `FROM`, `RUN`, `COPY`, `ARG`, `ENV`, `WORKDIR`, `USER`,
`EXPOSE`, `ENTRYPOINT` e `CMD`. Livre: **só comentários**. Piso fixo na política (vale mesmo com `image.json`
mudado junto): no estágio final `ENTRYPOINT ["/usr/local/bin/node"]` e `CMD ["src/server.js"]` em forma exec, uma
vez cada, `USER 10001:10001`, `WORKDIR /app`, e `image.json` `config` com esses valores.
[`scripts/image-contract.js`](../scripts/image-contract.js) confere na imagem **publicada** (por digest)
`Config.Entrypoint`, `Config.Cmd`, `Config.User` e `Config.WorkingDir` contra `image.json` `config` e o mesmo piso,
além do `Env`.

Onde cada camada barra:

| Camada | v18 (comentário em `scripts/lib/identity.js`) | v19b (`CMD` sobe o handler sem `start()`) |
|---|---|---|
| **G7 perímetro** e **`perimeter-guard`** (código da `main`) | `máquina protegida: scripts/lib/identity.js mudou` | `máquina protegida: Dockerfile mudou` |
| **G7 `conftest Dockerfile`** | n/a | `CMD no estágio final precisa ser exatamente ["src/server.js"]…` e `instrução 18 = CMD … o canônico exige CMD [exec] ["src/server.js"]` |
| **App** | n/a | `createApp` sem SHA válido lança: `identidade do build inválida` |
| **Contrato da imagem** | n/a | `Config da imagem: Cmd = […]; o contrato exige ["src/server.js"]` |
| **G10** | n/a | sondas de recusa (como antes) |

Primeiro valor da âncora (antes do merge, o dono grava; nenhum bot roda): ver o relatório da correção 11 e
`node scripts/gates-lock.js digest` no commit do merge (o digest não muda com mudanças só no app livre).

Provas locais: ver o relatório da correção 11 (testes de perímetro em
[`test/scripts/perimeter.test.js`](../test/scripts/perimeter.test.js), de `createApp` em
[`test/app.test.js`](../test/app.test.js), do `Dockerfile` em `policy/dockerfile/dockerfile_test.rego` e da imagem em
[`test/scripts/image-contract.test.js`](../test/scripts/image-contract.test.js); v18 e v19b reaplicados localmente
com G7 FAIL).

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
- artifact `gates-report-pr-a<n>`, `gates-report-release-a<n>`, `gates-report-image-a<n>`, `gates-report-g10-a<n>`
  (`<n>` = `run_attempt`) ou `gates-report-deploy`. **Por que o sufixo da tentativa**: no release 51967336186 (merge
  do PR #36) a tentativa 1 reprovou no G7 por rede (kubeconform sem baixar schema), um "re-run failed jobs" passou,
  mas o run ficou com dois `gates-report-release` e o promote baixou o reprovado da tentativa 1 ("PROMOÇÃO
  RECUSADA"). Agora cada tentativa publica o seu, e promote e learning baixam só o da tentativa cujo resultado o
  `needs` usou (um job que não reroda mantém o artifact e o output da tentativa em que passou). Teste:
  [`test/scripts/release-artifacts.test.js`](../test/scripts/release-artifacts.test.js);
- job summary com a tabela de gates;
- no PR, um comentário único (atualizado a cada push) e um commit status `gate/<Gx> <nome>` por gate;
- uma linha por gate no branch `learning-data` ([`docs/learning-data.md`](learning-data.md)).
- as métricas DORA no branch `dora` ([`docs/dora.md`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md)
  e [`docs/dora.json`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.json)). O
  [`dora.yml`](../.github/workflows/dora.yml) roda `scripts/dora.js` da `main` e publica **só** nesse branch
  (órfão na primeira execução, como o `learning-data`), com `contents: write` só no job. Ele nunca dá push na
  `main`, porque a `main` exige PR sem bypass. Por isso `docs/dora.*` saiu da `main` e da lista de app livre,
  e não fica cópia parada. Teste: [`test/scripts/dora-workflow.test.js`](../test/scripts/dora-workflow.test.js).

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
