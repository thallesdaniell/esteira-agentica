# esteira-agentica

Modelo de referência de uma esteira de CI/CD agêntica. **Entrega 1: gates determinísticos.**
Só gates determinísticos decidem se o deploy sai ou fica bloqueado. A IA entra nas próximas entregas,
e só nas exceções.

- App: serviço HTTP em Node.js 22 sem framework (`GET /`, `/healthz`, `/metrics`; `FAULT_RATE` injeta 500).
- CI: GitHub Actions com os gates G1 a G8 e G10 ([catálogo completo](docs/gates.md)).
- CD: GitOps com Argo CD seguindo o branch de ambiente `env/sandbox` (só commits assinados pelo release),
  canary com Argo Rollouts e análise via Prometheus (G9), tudo num cluster kind.
- Registro: cada deploy é um commit assinado em `env/sandbox`, fonte das métricas [DORA](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md) (branch `dora`); o GitHub Deployment é só exibição.
- Aprendizado: cada gate e cada deploy viram uma linha JSON no branch `learning-data`.
- Eventos: gates, deploys, etapas do canary e rollbacks vão também para uma base única (Cloudflare D1) com
  dashboard privado ([docs/events.md](docs/events.md)).

## Fluxo

```mermaid
flowchart LR
  dev[PR] --> prwf["pr.yml<br/>G1-G7 + W3<br/>status por gate, comentário, summary"]
  prwf -->|merge| main[(main)]
  main --> rel["release.yml<br/>(ponto de bloqueio)"]
  rel --> g17["G1-G7 de novo"]
  g17 -->|verde| img["build da imagem<br/>G8 Trivy, W1 SBOM, W2 tamanho"]
  img -->|G8 ok| push["push GHCR<br/>digest sha256"]
  push --> prom["promote: confere SHA na main e G1-G8 do run,<br/>copia deploy/ do SHA, fixa o digest,<br/>commit ASSINADO (GPG)"]
  prom --> env[(env/sandbox)]
  env --> argo["Argo CD<br/>AppProject signatureKeys"]
  argo --> canary["Argo Rollouts<br/>20% → 50% → 100%"]
  canary -->|"G9: erro ≤ 5% e /healthz ok"| ok["Deployment success"]
  canary -->|"G9 falhou"| rb["abort + rollback<br/>Deployment failure (restored_at)"]
  g17 & img -.->|algum falhou| stop["sem imagem, sem promoção:<br/>env/sandbox não muda"]
  direto["push direto sem assinatura<br/>(main ou env/sandbox)"] -.->|"ComparisonError GIT/GPG"| argo
  ok & rb --> dora["dora.yml → branch dora"]
  prwf & rel & canary -.-> ld[("branch learning-data")]
  prwf & rel & canary -.->|eventos| ev[("base de eventos (D1)<br/>+ dashboard")]
```

Sem branch protection (repositório privado em conta gratuita, a API devolve 403), o GitHub não impede
merge ou push em branch nenhum. Por isso o cluster **não lê a `main`**: o Argo CD segue o branch
`env/sandbox`, que só o job `promote` do release escreve, com commit assinado por uma chave GPG cuja
pública está no AppProject (`signatureKeys`). Um commit sem essa assinatura não sincroniza, nem em push
direto no `env/sandbox`. Detalhes, testes e o risco residual em
[docs/gates.md](docs/gates.md#onde-fica-o-ponto-de-bloqueio).

## Catálogo resumido

| Gate | Verifica | Critério | Bloqueia em |
|---|---|---|---|
| G1 | build e testes | `node --test` 100% passando | PR, release |
| G2 | lint | eslint sem erro | PR, release |
| G3 | cobertura | linhas >= 80% | PR, release |
| G4 | SAST | Semgrep sem ERROR | PR, release |
| G5 | dependências | `npm audit --audit-level=high` limpo | PR, release |
| G6 | segredos | gitleaks sem achados | PR, release |
| G7 | manifests e política | kubeconform válido + OPA (limits, runAsNonRoot, imagem só do app e por digest; **igualdade estrita (lista branca)**: `deploy/` = `policy/data/g9.json`, exceto image/resources/env sem `FAULT_RATE` alto; `argocd/` = `policy/data/argocd.json` com a chave atual do release; `cluster/` = `policy/data/cluster.json`) | PR, release |
| G8 | imagem | Trivy sem CRITICAL/HIGH com correção (só depois de G1-G7 verdes) | release |
| G10 | prova do G9 | em todo release: kind com a configuração candidata, canary com `FAULT_RATE=0.5` aborta e volta (uma vez com 500, outra com 404, correção 7, e outra com 200 de corpo vazio, `FAULT_BODY=empty`, correção 8: sucesso = contrato de `loadgen/contract.json`), canary sadio chega a 100%; antes do kind, a identidade do build: a imagem candidata responde commit = SHA do release, e GIT_SHA de outro build ou `unknown` é barrado (correção 9) (`scripts/g10.sh`, ~14 min) | release, antes do promote |
| G9 | canary | erro <= 5% e `/healthz` ok em cada passo | deploy (rollback automático) |
| W1, W2, W3 | SBOM, tamanho > 150 MB, licenças | só avisam | n/a |

Evidência: `gates-report/<gate>.json` ([schema](docs/evidence-schema.md)) em artifact, job summary,
comentário no PR e commit status por gate. Dados de aprendizado: [docs/learning-data.md](docs/learning-data.md).

## Rodar os gates localmente

```bash
brew install node@22 gitleaks trivy conftest kubeconform syft semgrep   # Linux: scripts/install-tools.sh
npm ci
npm run gates                 # G1-G7 + W3; evidência em gates-report/
node scripts/gate.js check    # sai com 1 se algum bloqueante falhou
docker build -t ghcr.io/thallesdaniell/esteira-agentica:$(git rev-parse HEAD) .   # G8 usa a tag local; o deploy usa o digest
node scripts/gate.js run G8 W1 W2 --image ghcr.io/thallesdaniell/esteira-agentica:$(git rev-parse HEAD)
scripts/g10.sh               # G10 local: kind esteira-g10, imagens do app e do loadgen construídas aqui; G10.json em gates-report/
scripts/qa-variations.sh     # G7 contra as variações de ataque das correções 4 e 5 (todas reprovam, só a canônica passa)
node scripts/loadgen-pin.js source   # checksum da fonte do loadgen (= policy/data/g9.json loadgen.source_sha256)
G10_FORCE=1 G10_SKIP_G7=1 G10_EXPECT=fail scripts/g10.sh   # defesa em profundidade: config neutralizada sem G7
```

## Subir o sandbox (kind + Argo CD + Argo Rollouts + Prometheus)

Pré-requisitos: Docker e `gpg`. O script instala `kind`, `kubectl` e `helm` em `.tools/bin` se faltarem.

```bash
export GH_TOKEN=<token>        # ver "Token" abaixo; NUNCA commite
./scripts/bootstrap.sh         # Argo CD passa a acompanhar deploy/ do branch env/sandbox
kubectl -n sandbox get rollout web -w
kubectl get --raw /api/v1/namespaces/sandbox/services/web:80/proxy/   # versão servida
```

O bootstrap também carrega a chave pública do release ([`argocd/release-signing-key.asc`](argocd/release-signing-key.asc))
no `argocd-gpg-keys-cm`, registra o AppProject `sandbox` com `signatureKeys` e confere que o keyID do
arquivo é o do AppProject.

### Cluster persistente local (auto-sync de verdade)

O e2e do Actions usa um kind **efêmero** e simula o auto-sync (ver abaixo). Para ver o Argo CD
sincronizar sozinho cada promoção do release:

```bash
# 1. token de longa duração (o imagePullSecret precisa continuar válido): PAT com repo + read:packages
export GH_TOKEN=<PAT>
# 2. sobe o kind "esteira" e deixa o Argo CD em env/sandbox (não apague o cluster depois)
./scripts/bootstrap.sh
# 3. acompanhe: a cada push assinado do promote em env/sandbox, o Argo CD sincroniza em até 30 s
#    (timeout.reconciliation) e o Argo Rollouts faz o canary 20/50/100 com a análise G9
kubectl -n argocd get application web -w
kubectl -n sandbox get rollout web -w
# 4. confira a verificação: um commit sem a assinatura do release aparece assim e não é aplicado
kubectl -n argocd get application web -o jsonpath='{range .status.conditions[*]}{.type}: {.message}{"\n"}{end}'
#    ComparisonError: GIT/GPG: Failed verifying revision <sha> by '<autor>': unsigned (key_id=)
# 5. ao reiniciar a máquina o kind volta sozinho; para recomeçar do zero:
kind delete cluster --name esteira && ./scripts/bootstrap.sh
```

Se o PAT expirar, rode o bootstrap de novo com um token novo (ele recria os Secrets). Dá para ver a UI
com `kubectl -n argocd port-forward svc/argocd-server 8080:80` (usuário `admin`, senha em
`kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d`).

**Token.** O repositório e as imagens do GHCR são privados. O `bootstrap.sh` lê o token do ambiente
(`GITHUB_TOKEN` ou `GH_TOKEN`; `GHCR_TOKEN` e `GITOPS_TOKEN` sobrescrevem cada uso) e cria só dentro
do cluster kind:
- o Secret `ghcr-pull` (imagePullSecret, namespace `sandbox`), usado para puxar a imagem;
- o Secret de repositório do Argo CD, usado para ler `deploy/`.

O token precisa de `contents:read` e `packages:read`. Um PAT clássico com `repo` + `read:packages`
serve, assim como um fine-grained com Contents (read) e acesso ao pacote. O token padrão do `gh auth login`
**não** tem `read:packages`; rode `gh auth refresh -s read:packages`. No Actions o workflow usa o
`GITHUB_TOKEN` do próprio run (`packages: read`), que expira quando o job termina. Nada é gravado no repositório.

Apagar o sandbox: `kind delete cluster --name esteira`.

## E2E (o mesmo bootstrap, no Actions)

[`e2e-cluster.yml`](.github/workflows/e2e-cluster.yml) roda `scripts/e2e.sh` num kind **efêmero**
(criado e destruído em cada job). Como o cluster não existia quando o promote fez push, o auto-sync é
**simulado**: o Argo CD sobe sincronizado na promoção anterior (versão estável) e o teste troca o
`targetRevision` para `env/sandbox`, que já tem o commit novo. Verificação de assinatura, sync, canary,
análise e rollback são o comportamento real do Argo CD e do Argo Rollouts. Para auto-sync de verdade,
use o cluster persistente acima.
- **canary**: estável = promoção assinada anterior; alvo = `env/sandbox`; espera 20%, 50% e 100% com análise. É chamado automaticamente pelo release depois do promote.
- **unsigned**: com o Argo CD num branch descartável criado no topo de `env/sandbox`, faz push direto de um commit **sem assinatura** (Rollout sem `limits`) no branch e exige que ele não sincronize e que o Argo CD mostre o erro de verificação; depois apaga o branch.
- **incident**: publica `incident/<run>-a<tentativa>` = promoção atual + `FAULT_RATE` alto, assinado com uma chave **efêmera** confiável só naquele kind, e espera abort + rollback.
- **smoke**: sobe e confere Synced + Healthy em `env/sandbox` (push na `main` que mexa na infraestrutura do sandbox). Com `target_ref` sem a assinatura do release (ex.: um SHA da `main`) o Argo CD recusa e o job falha mostrando o erro.
- **smoke com `expect: refused`** (teste negativo): `target_ref` sem a assinatura do release; o job fica **verde** quando o Argo CD recusa a revisão e nada é aplicado (`refused.json`), e vermelho se ela sincronizar.

Antes de instalar, o `bootstrap.sh` (e portanto o e2e) roda `scripts/check-argocd.sh`: a mesma política do
G7 sobre `argocd/` (AppProject só com a chave do release, Application em `env/sandbox`); se divergir, aborta
com a regra que falhou. `incident` usa o grupo de concurrency `env-sandbox`, o mesmo do
`promote`, e o e2e confere o topo de `env/sandbox` logo antes de esperar a sincronização.

Localmente: `SCENARIO=canary ./scripts/e2e.sh` (ou `unsigned`, `incident`, `smoke`; `SCENARIO=smoke EXPECT=refused TARGET_REF=<sha da main> ./scripts/e2e.sh`). Precisa de `conftest` no PATH.

## Simular falha de gate

```bash
git switch -c demo/gate-vermelho
# teste quebrado (G1):
sed -i '' "s/assert.equal(res.status, 200);/assert.equal(res.status, 201);/" test/app.test.js
# segredo de exemplo (G6): chave com formato AWS, inventada e inválida
# (a chave "...EXAMPLE" da documentação da AWS está na allowlist do gitleaks e não dispara)
printf 'AWS_ACCESS_KEY_ID=AKIA%s\n' "Q3EGRK7ZPLW2MN4X" > exemplo.env
git add exemplo.env
git commit -am "demo: quebra G1 e G6" && git push -u origin HEAD && gh pr create --fill
```

O PR fica com `gate/G1` e `gate/G6` vermelhos, um comentário com a tabela de gates e o job `gates / G1-G7`
falhando. Se alguém fizer merge mesmo assim, o release reprova nos mesmos gates, a imagem nem é
construída, o promote é pulado e `env/sandbox` não muda: o cluster continua na última promoção.

## Simular incidente com rollback

Actions → **e2e-cluster** → Run workflow → `scenario: incident`, `fault_rate: 0.6`. Ou:

```bash
gh workflow run e2e-cluster.yml -f scenario=incident -f fault_rate=0.6
```

O canary com 60% de erro reprova na primeira análise (20%). O Argo Rollouts aborta e volta 100% para a
versão estável, e o GitHub Deployment (environment `e2e`) fica `failure` (`rollback G9 aborted_at=... restored_at=...`).
É um teste, sem promoção assinada: **não entra no DORA**. Num release de verdade, do início do deploy até `restored_at` é o **tempo de restauração (DORA)**; até o próximo deploy com
sucesso é o **tempo até a correção** (os dois aparecem separados no [DORA](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md)).
Esse deploy é **simulado** (falha injetada de propósito): os eventos dele saem com `simulated: true`
e ficam fora das métricas DORA reais, que mostram o rollback de teste à parte
([docs/events.md](docs/events.md#real-e-simulado)).

## DORA

[`dora.yml`](.github/workflows/dora.yml) roda todo dia (e sob demanda) `scripts/dora.js`, que lê as
promoções assinadas de `env/sandbox`, os passos do job deploy e o artefato do run que cada uma cita ([fonte](docs/gates.md#fonte-do-dora-correções-13-a-15)) e regenera
[docs/dora.md](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md) e [docs/dora.json](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.json) do branch `dora` (o `dora.yml` publica só lá, nunca na `main`).
Com `--source events` o mesmo script lê a base de eventos (`GET /api/dora`,
[docs/events.md](docs/events.md#dora)), só para comparar. Métricas:
- frequência de deploy: deploys com sucesso ÷ dias **realmente observados** (do primeiro deploy até
  agora, mínimo 1 dia, máximo a janela), por dia e por semana;
- lead time (primeiro commit do PR até o deploy com sucesso);
- taxa de falha em mudanças: promoções com falha a partir da aplicação da imagem nova, em qualquer tentativa ÷ total (falha antes disso é infra e aparece à parte);
- **tempo de restauração (DORA)**: início do deploy com falha até o Argo Rollouts concluir o rollback
  para a versão estável (`restored_at`);
- **tempo até a correção** (mostrado à parte, sem classe): início do deploy com falha até o próximo
  deploy com sucesso.

A classificação (elite/alta/média/baixa) e as faixas usadas estão escritas no próprio
[docs/dora.md](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md#classificação) (branch `dora`).

Para rodar à mão, depois de `git fetch origin`: `GITHUB_REPOSITORY=thallesdaniell/esteira-agentica GH_TOKEN=$(gh auth token) node scripts/dora.js`.

## Base de eventos e dashboard

Uma base só (Cloudflare D1), fora do cluster efêmero, gravada enquanto a esteira roda, com uma tela
de deploys, gates (aprovados/reprovados com motivo), etapas do canary, rollbacks com a taxa de erro
que os disparou e as métricas DORA. Formato dos eventos (CloudEvents 1.0), regras de gravação,
backfill e portabilidade: [docs/events.md](docs/events.md). Código: [`events/`](events/).

![dashboard](docs/img/dashboard-2027.png)

<sub>Em `wrangler dev --local` só com o backfill real (`origin/learning-data` e `origin/dora:docs/dora.json`,
1.273 eventos, com o G10, sem os eventos de exemplo), na integração com a `main` de 26/12. Celular: [390 px](docs/img/dashboard-2027-mobile-390.png).
Capturas do visual anterior (painel 2027): [360 px](docs/img/dashboard-2027-mobile-360.png), [estado vazio](docs/img/dashboard-2027-vazio.png)
e [falha recente com incidente aberto](docs/img/dashboard-2027-falha-recente.png); saúde dos gates com o
último estado de cada um ([desktop](docs/img/dashboard-2027-gates.png), [390 px](docs/img/dashboard-2027-gates-mobile-390.png)).</sub>

A tela abre com a manchete do estado em palavras ("Esteira saudável. 39 de 41 deploys passaram.") e
três números de apoio (lead time, MTTR, último deploy). Embaixo, uma grade de cartões, cada um com
título, selo de estado, número principal e a origem do dado no rodapé: DORA (anel com a taxa de
deploys reais sem falha e a lista das quatro métricas com a base de comparação, seguindo o filtro
7/30/90), último incidente (linha do tempo em ordem causal: gates, canary, rollback, fim), deploys
por dia nos últimos 14 dias (barras em SVG contadas no navegador a partir dos deploys que a API já
devolve; hoje com moldura, falha real em vermelho, simulado em laranja), reprovações recentes com
motivo, saúde dos 13 gates (G1 a G10, W1 a W3, com o último estado real de cada um; simulados à parte), reprovações antigas agrupadas, deploys e
recomendações da IA. No celular, uma coluna nessa ordem, com Deploys e IA recolhidos.

O que vem do marco 2 e continua valendo:

- **Real e simulado**: deploys com falha injetada (cenário `incident`, `incident/<run>`, `FAULT_RATE`)
  são gravados com `simulated: true` e ficam fora do DORA; o cartão mostra o real em destaque e os
  simulados à parte ("Taxa de falha real 0 %", "4 rollbacks de teste, fora da taxa"), e cada deploy
  simulado tem o chip **Simulado** (contorno tracejado, ícone e palavra).
- **Amostra pequena**: com menos de 14 dias observados ou menos de 10 deploys reais, "amostra pequena
  (N deploys em D dias)" no lugar de Elite/Alta/Média/Baixa ([docs/dora.md do branch `dora`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md)).
- **Ordem causal** na linha do tempo: pela hora do fato (o G9 pela hora em que a análise falhou, o
  rollback pela hora do abort), com "gravado hh:mm:ss" quando a gravação veio depois.
- **Reprovações**: em destaque só as que têm motivo; as antigas sem motivo (histórico anterior à base)
  numa linha recolhível.
- **Seções recolhíveis**: o título fica no `h2` e o botão de abrir dentro dele (`aria-expanded`),
  para o leitor de tela achar a seção pelo título; DORA sempre aberto. 360 px sem rolagem horizontal.

<sub>Visual: tema Vantage da skill [Hallmark](https://github.com/Nutlope/hallmark) (MIT): fundo
azul-preto, molduras só nos cantos, um único sinal lima para seleção e medida, aço para aprovado,
amarelo para aviso, vermelho só para falha e rollback, laranja só para simulado; Geologica (SIL OFL 1.1)
servida pelo próprio Worker, sem CDN. Cinco gráficos com os dados que a tela já carrega: taxa de erro
por deploy, etapas do incidente, reprovações por dia e gate, duração dos deploys e execuções por gate. Todas as cores, fontes, raios, espaçamentos e sombras são
tokens num bloco só (`TOKENS` em [`events/src/dashboard.js`](events/src/dashboard.js)), com os
contrastes AA conferidos no teste. Sem Chart.js: todos os gráficos são SVG próprio. Estados sempre com
ícone e palavra (Sucesso, Aprovado, Reprovado, Rollback, Aviso, Simulado). Capturas anteriores:
[marco 2](docs/img/dashboard-m2.png), [marco 1](docs/img/dashboard-local.png).</sub>

<sub>Crédito do tema: **Vantage**, da skill Hallmark
([github.com/Nutlope/hallmark](https://github.com/Nutlope/hallmark)), licença MIT, Copyright (c) 2026
Hallmark contributors. Texto da licença (o `LICENSE` do repositório Nutlope/hallmark, sem alteração),
também em [NOTICE](NOTICE):</sub>

<details>
<summary>Licença MIT do Hallmark</summary>

```text
MIT License

Copyright (c) 2026 Hallmark contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>

<sub>Crédito: a estrutura da tela (manchete com números de apoio, cartões com selo e origem do dado,
anel com lista ao lado) segue o layout Today da athletedata
([athletedata-health/athlete-dashboards](https://github.com/athletedata-health/athlete-dashboards),
[athletedata.health/mcp/dashboard-2027](https://www.athletedata.health/mcp/dashboard-2027)), usado
como referência com autorização do fundador. Nenhum código, texto ou imagem da athletedata foi copiado.</sub>

A base é **append-only**: nenhum evento muda depois de gravado (`INSERT OR IGNORE`). Mesmo id com o
mesmo conteúdo é duplicata ignorada; mesmo id com outro conteúdo recebe `409` e a cópia recusada fica
registrada, sem sobrescrever. Informação que chega depois (taxa de erro de cada etapa, `restored_at`
do rollback) vira evento novo que aponta para o primeiro; o dashboard e o DORA juntam os eventos por
`deployid`. Regras completas em [docs/events.md](docs/events.md#regra-de-gravação-append-only).

Os gates continuam decidindo sozinhos: falha ao gravar um evento nunca reprova nem libera deploy.
`scripts/emit-event.js` tenta 4 vezes com backoff; se não der, grava NDJSON (artifact
`events-pending-*` + aviso no job summary) e o job `events` do mesmo run reenvia.

### Rodar localmente (sem conta nenhuma)

```bash
cd events && npm ci
npm test                      # 62 testes no runtime de Workers (vitest + miniflare); npm run coverage
cp .dev.vars.example .dev.vars                       # EVENTS_TOKEN e DASHBOARD_PASSWORD locais
npm run migrate:local
npm run dev                                          # http://127.0.0.1:8787 (senha do .dev.vars)
# outro terminal, na raiz do repo:
git fetch origin learning-data
EVENTS_URL=http://127.0.0.1:8787 EVENTS_TOKEN=dev-token-troque node scripts/backfill-events.js   # rode 2x: 0 novos
EVENTS_URL=http://127.0.0.1:8787 EVENTS_TOKEN=dev-token-troque node events/scripts/sample-events.js   # 1x por base
EVENTS_URL=http://127.0.0.1:8787 EVENTS_TOKEN=dev-token-troque node scripts/verify-events.js \
  --deploy-id 900000003-555555555555 --scenario incident --timeout-s 0   # incidente de exemplo: as duas fontes
```

Na raiz, `npm test` cobre emissor, reenvio, backfill e a equivalência do DORA (node --test).

### Publicar (fase de publicação: depende do dono)

Tudo no plano gratuito, sem cartão. Se algum passo pedir cartão, pare: nada aqui precisa dele.
O dono não roda wrangler, não cria D1 nem variável: grava 4 secrets no repositório, informa o
subdomínio workers.dev, e o workflow `events-deploy.yml` (script `events/scripts/deploy.sh`) faz o resto.

1. **Conta Cloudflare** (grátis, só e-mail): <https://dash.cloudflare.com/sign-up>. Anote o *Account ID*
   (Workers & Pages → visão geral). Abrir **Workers & Pages** uma vez registra o subdomínio
   `<conta>.workers.dev`; sem ele o workflow falha dizendo isso. **Informe esse subdomínio** (passo 4).
2. **API token** em *My Profile → API Tokens → Create Custom Token*, escopo na conta, só com
   *Account → Workers Scripts: Edit* e *Account → D1: Edit*.
3. **Os 4 secrets do repositório**:
   ```bash
   R=thallesdaniell/esteira-agentica
   gh secret set CLOUDFLARE_API_TOKEN  --repo $R          # cola o token do passo 2
   gh secret set CLOUDFLARE_ACCOUNT_ID --repo $R          # Account ID do passo 1
   openssl rand -hex 32 | gh secret set EVENTS_TOKEN --repo $R   # Bearer de ingestão (Worker e workflows)
   gh secret set DASHBOARD_PASSWORD    --repo $R          # frase longa; trocar invalida as sessões
   ```
   `EVENTS_TOKEN` é o mesmo secret que `gates.yml`, `pr.yml`, `release.yml` e `e2e-cluster.yml`
   usam para enviar eventos, então o valor do Worker e o dos workflows não divergem.
4. **URL da base no repo** (não é segredo; um único arquivo): a última linha de
   [`events/config/events-url.txt`](events/config/events-url.txt) é
   `https://esteira-events.thallesdaniell.workers.dev` (o `name` do `events/wrangler.toml` + o
   subdomínio do passo 1); se o subdomínio ou o nome mudar, troque essa linha num commit. `gates.yml`, `pr.yml`,
   `release.yml` e `e2e-cluster.yml` leem a URL desse arquivo (`scripts/events-url.sh`). Enquanto
   ele tiver um marcador como `<subdominio>`, os workflows pulam o envio com `::warning::` sem falhar (os
   eventos ficam no artifact `events-pending-*`; o backfill do passo 6 recupera o histórico) e o
   deploy se recusa a publicar.
5. **Deploy pelo Actions**: `gh workflow run events-deploy.yml --repo $R` (ou push na `main` mudando
   `events/`). O job roda os testes e depois, de forma idempotente:
   - falha com mensagem clara se faltar algum dos 4 secrets (diz qual) ou se a conta não tiver
     subdomínio workers.dev (consulta `GET /accounts/<id>/workers/subdomain`, sem pergunta interativa);
   - falha com `::error::` se `events/config/events-url.txt` ainda for placeholder ou divergir de
     `https://<name>.<subdomínio>.workers.dev` (diz a linha exata a commitar), para não publicar num
     lugar e enviar eventos para outro;
   - acha o D1 `esteira-events` por nome (`wrangler d1 list --json`) e cria se não existir
     (`wrangler d1 create`); o id vai para o `wrangler.toml` só na cópia do runner;
   - aplica as migrações (`wrangler d1 migrations apply esteira-events --remote`);
   - grava `EVENTS_TOKEN` e `DASHBOARD_PASSWORD` no Worker (`wrangler secret put`, valor por stdin,
     mascarado; nada de `set -x`);
   - publica (`wrangler deploy`) e escreve a URL no job summary.

Testes: `node --test test/scripts/events-deploy.test.js` (wrangler e curl falsos: D1 existe, D1 não
existe, secret faltando, subdomínio ausente, URL do arquivo coincide/diverge/placeholder, nenhum
valor no log) e `node --test test/scripts/events-url.test.js` (leitura do arquivo e workflows
emissores com placeholder e com URL preenchida).

6. **Backfill** (uma vez): `git fetch origin learning-data && EVENTS_URL=$(scripts/events-url.sh) EVENTS_TOKEN=<valor do secret> GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=thallesdaniell/esteira-agentica node scripts/backfill-events.js --deployments github`.
7. **Conferir**: abrir o dashboard e entrar; abrir um PR e ver os gates chegarem.
8. **Validar as duas fontes do canary** (Argo Rollouts notifications + observador do runner; hoje só o runner,
    ver [Duas fontes do canary](docs/events.md#duas-fontes-do-canary)) no kind
    do e2e, com o Worker publicado:
    ```bash
    gh workflow run e2e-cluster.yml --repo thallesdaniell/esteira-agentica -f scenario=canary -f verify_events=true
    gh workflow run e2e-cluster.yml --repo thallesdaniell/esteira-agentica -f scenario=incident -f verify_events=true
    ```
    O passo "Verificar a base de eventos" mostra, no log e no job summary, a tabela de cada evento do
    deploy com o canal da primeira cópia (`api` = runner, `argo-hook` = Argo) e as repetições, e
    ✅/❌ para: chegaram eventos do runner; chegaram eventos do Argo; a mesma etapa (canary) ou o
    rollback (incident) chegou pelas duas e a segunda foi ignorada como duplicata; nenhum conflito.
    Fica vermelho se algum item falhar. Não é gate: o release não usa `verify_events`.

### Login: senha agora, Access depois

Decisão do CTO: **senha** (`AUTH_MODE = "password"`) por padrão; **Cloudflare Access** fica para
depois (o token do deploy não tem permissão de Access). Os dois caminhos estão implementados e testados.

**Caminho 1, senha** (`AUTH_MODE = "password"`, o padrão). `DASHBOARD_PASSWORD` é secret do Worker,
gravado pelo deploy a partir do secret do repo (passo 3). Login correto gera cookie de sessão assinado (HMAC-SHA256, 7 dias) com `HttpOnly`,
`Secure`, `SameSite=Strict`; comparação da senha em tempo constante. **Limite de tentativas**: 5 erros
do mesmo IP (`CF-Connecting-IP`) em 15 minutos bloqueiam aquele IP, e 50 erros no total bloqueiam
todo login (contra tentativa distribuída); enquanto bloqueado, a resposta é `429` com `Retry-After`
e nem a senha certa é conferida. As falhas ficam na tabela `login_failures` (apagadas depois de 1
dia). Testes em `events/test/auth.test.js` ("limite de tentativas").

**Caminho 2, Cloudflare Access (depois)** (Zero Trust Free, até 50 usuários, login por código no e-mail).
*Zero Trust → Access → Applications → Self-hosted*, domínio do Worker, política "Allow" só com o
e-mail do dono e método *One-time PIN*; crie uma segunda aplicação (ou regra *Bypass*) para os
caminhos `/events`, `/hooks/*` e `/healthz` (protegidos pelo Bearer). Depois: `AUTH_MODE = "access"`
em `wrangler.toml`, `ACCESS_TEAM_DOMAIN` (`<time>.cloudflareaccess.com`) e `ACCESS_AUD`
(Application Audience tag) como vars, e `wrangler deploy`. O Worker confere o JWT
`Cf-Access-Jwt-Assertion` (assinatura RS256, audience, emissor, validade) e desliga o `/login`;
`dora.js` no CI continua usando o Bearer. Testado localmente com chaves geradas no teste
(`events/test/auth.test.js`); falta testar com um time real.

### Custo zero

| Recurso | Limite do plano gratuito* | Uso estimado |
|---|---|---|
| Workers Free | 100.000 requisições/dia, 10 ms de CPU por requisição | ~50-100 POSTs/dia da esteira + ~6 GETs por carga do dashboard; CPU de cada rota fica em poucos ms |
| D1 Free: escrita | 100.000 linhas escritas/dia (índices contam) | ~13 eventos por PR, ~25 por release com canary; 30 runs/dia ≈ 600 eventos ≈ 3.000 linhas com índices (3%) |
| D1 Free: leitura | 5 milhões de linhas lidas/dia | ~15-20 mil linhas por carga do dashboard (janela de 30 dias); 30 cargas/dia ≈ 600 mil (12%). O dashboard atualiza a cada 5 min e só com a aba visível |
| D1 Free: armazenamento | 5 GB | ~1 KB por evento: 1 milhão de eventos ≈ 1 GB (anos de uso) |
| Cloudflare Access (opcional) | Zero Trust Free, 50 usuários | 1 usuário |
| GitHub Actions | 2.000 min/mês (repo privado) | +1 job `events` por run (≤ 1 min), ver tabela abaixo |

<sub>* Limites da página de preços da Cloudflare na data desta entrega; confira de novo na publicação.
Passar do limite gratuito **não gera cobrança** (sem cartão, a requisição recebe erro); se a base
recusar, os eventos vão para NDJSON e nada na esteira muda.</sub>

### Minutos com a base de eventos

| Execução | Antes | Com a base | Medido |
|---|---|---|---|
| `pr` | 1 (1 job) | 2 (gates + job `events`, ~15 s) | pendente (fase de publicação) |
| `release` com canary | 10 | 10 (job `learning` vira `events`; passo novo no promote, segundos) | pendente (fase de publicação) |
| `release` bloqueado por gate | 2 | 2 | pendente (fase de publicação) |
| `e2e-cluster` manual (incident/unsigned) | 4 | 5 (+ job `events`) | pendente (fase de publicação) |
| `e2e-cluster` com `verify_events` (canary/incident) | – | +0,5 a 3 (espera as notificações do Argo, até 3 min) | pendente (fase de publicação) |
| `events-deploy` (só em mudança de `events/`) | – | 1 (npm ci + 47 testes + deploy) | pendente (fase de publicação) |

## Evidência desta entrega

| O que | Onde |
|---|---|
| PR com todos os gates verdes, merge e deploy pelo Argo CD até 100% (canary 20/50/100) | PR [#4](https://github.com/thallesdaniell/esteira-agentica/pull/4) → release [50202975533](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50202975533) (1.0.0 → 1.1.0, Deployment success) |
| PR bloqueado: teste falhando + segredo de exemplo (aberto de propósito) | PR [#3](https://github.com/thallesdaniell/esteira-agentica/pull/3), run [50204057524](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50204057524) |
| Gate bloqueando o release de verdade (G6) | release [50202536609](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50202536609); ver G6 em [docs/gates.md](docs/gates.md) |
| Deploy com `FAULT_RATE=0.6` abortado pela análise, com rollback automático e Deployment `failure` | e2e-cluster [50203992290](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50203992290) |
| Métricas DORA | [docs/dora.md no branch `dora`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md) |

### Correção da reprovação (teste 5): branch de ambiente assinado

| O que | Onde |
|---|---|
| (a) Commit **sem assinatura** com push direto em `env/sandbox` (Rollout sem `limits`) **não sincroniza**; o Argo CD mostra `ComparisonError: GIT/GPG: Failed verifying revision 184a046… unsigned (key_id=)` e os `limits` continuam no cluster | e2e-cluster `unsigned` [50277969876](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50277969876) (`unsigned.json` no artifact `gates-report-deploy`) |
| (b) Cenário do QA: merge na `main` com `deploy/` sem limits (PR [#8](https://github.com/thallesdaniell/esteira-agentica/pull/8), vermelho no G7) | release [50278772444](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50278772444): G7 reprova, `imagem + G8`, `promote` e `deploy` pulados, `env/sandbox` continua em `3ee8287` |
| (b) Segundo passo do QA: e2e apontado direto para o SHA ruim da `main` (`92b0825`) | e2e-cluster [50280546340](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50280546340): o Argo CD recusa (`signed with key not in keyring (key_id=B5690EEEBB952194)`, a assinatura do próprio GitHub no merge), nada é aplicado (`health=Missing`) |
| (c) Deploy completo verde depois da mudança: G1-G7 → imagem/G8 → push por digest → promote assinado `5c07e30` → canary 20/50/100 aprovado pela análise | release [50279232668](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50279232668) (PR [#9](https://github.com/thallesdaniell/esteira-agentica/pull/9)); primeira promoção (sem canary) no release [50277118795](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50277118795) (PR [#7](https://github.com/thallesdaniell/esteira-agentica/pull/7)) |
| Incidente com rollback e `restored_at` (tempo de restauração 0,7 min; abort às 11:01:59, restaurado às 11:02:03) | e2e-cluster `incident` [50281090895](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50281090895), Deployment 8660984322 |

## Minutos de Actions

Conta gratuita, repositório privado: 2.000 min/mês. O GitHub cobra cada job arredondado para cima
em minutos. Medição real (ver [runs](https://github.com/thallesdaniell/esteira-agentica/actions)):

<!-- minutos:inicio -->
| Execução | Jobs (duração real) | Minutos faturados | Run medido |
|---|---|---|---|
| `pr` (G1-G7 + W3) | 1 job, 28-51 s | **1** | [50201299291](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50201299291), [50204057524](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50204057524) |
| `release` com canary | gates 38 s + imagem/G8 76 s + promote 16 s + learning 13 s + e2e canary 287 s | **10** (1 + 2 + 1 + 1 + 5) | [50279232668](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50279232668) |
| `release` primeira promoção (sem canary) | 38 s + 66 s + 15 s + 14 s + 131 s | **8** | [50277118795](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50277118795) |
| `release` bloqueado por gate | gates + learning (imagem, promote e e2e pulados: a imagem agora depende de G1-G7) | **2** (antes 3) | [50278772444](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50278772444) |
| `e2e-cluster` unsigned (manual) | 1 job, 207 s | **4** | [50277969876](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50277969876) |
| `e2e-cluster` incident (manual) | 1 job, 192 s | **4** | [50281090895](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50281090895) |
| `e2e-cluster` smoke sem release publicado | 1 job, 8 s | **1** | [50201522760](https://github.com/thallesdaniell/esteira-agentica/actions/runs/50201522760) |
| `dora` (diário) | 1 job, < 1 min | **1** (~30/mês) | ver Actions → dora |

O GitHub arredonda cada job para cima (minuto inteiro). Em número de bolso: cada PR custa 1 min por push e
cada merge que vira deploy custa ~10 min. Os 2.000 min/mês dão algo como 150 merges com deploy mais
os pushes de PR. O bootstrap do kind (cluster + Argo CD + Rollouts + Prometheus) leva ~1,5-2 min dos 5 min do e2e.
<!-- minutos:fim -->

Economias aplicadas: um job só para G1-G7 (em vez de um por gate); cache de npm, das ferramentas dos gates,
do banco do Trivy, das camadas Docker (`type=gha`) e dos charts Helm; e2e só manual, chamado pelo release
ou em push que mexa na infraestrutura; release ignora mudanças só em docs.

## Estrutura

```
src/                 app (server, handler, métricas)
loadgen/             medidor EXTERNO do G9 (imagem própria, fixada por digest no canônico; CODEOWNERS)
test/                testes (node --test), incluindo os scripts da esteira
scripts/             gate.js, gates-catalog.js, promote.sh/promote.js, emit-event.js, backfill-events.js,
                     learning-append.js, dora.js, record-deployment.js, rollback-times.js, bootstrap.sh,
                     e2e.sh, install-tools.sh; lógica pura em scripts/lib/
events/              base de eventos: Worker (ingestão, API, dashboard), schema, migração D1, testes vitest
deploy/              manifests (Rollout, Services, AnalysisTemplate, loadgen); na main com digest
                     placeholder do app (o loadgen tem o digest dele fixado), copiados para env/sandbox
                     com o digest real do app pelo promote
argocd/              Application (segue env/sandbox), AppProject (signatureKeys) e a chave pública do release
cluster/             values dos charts (Argo CD, Rollouts, Prometheus)
policy/              política OPA do G7 + testes (igualdade estrita: deploy/, argocd/, cluster/; presença);
                     policy/data/ com os documentos canônicos (g9.json gera a tabela do G9 em docs/gates.md)
docs/                gates.md, evidence-schema.md, events.md, learning-data.md (dora.md e dora.json ficam no branch dora)
```

## Próximas entregas

- **Entrega 2: IA nas exceções.** Um agente lê o JSON de evidência ([schema](docs/evidence-schema.md))
  quando um gate falha, explica a causa, propõe a correção ou abre um PR. Os gates continuam sendo
  quem decide; a IA não libera deploy.
- **Entrega 3: incidente e aprendizado.** No rollback do G9, um agente correlaciona `analysis_steps`,
  métricas e o diff da mudança, redige o pós-incidente e usa o histórico da base de eventos ([docs/events.md](docs/events.md), que já importou o `learning-data`)
  (assinaturas de erro recorrentes, reruns, testes instáveis) para sugerir melhorias na própria esteira.
