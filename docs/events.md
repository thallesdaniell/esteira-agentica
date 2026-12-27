# Base de eventos (CloudEvents 1.0, `schemaversion` 1)

Uma base só, fora do cluster efêmero, gravada enquanto a esteira roda. Ela alimenta o dashboard
(deploys, gates, canary, rollbacks e DORA) e é a memória de falhas e incidentes da Entrega 3. O branch
`learning-data` continua sendo gravado em paralelo (o DORA publicado o confere, como cache, contra o
artefato de cada run); o histórico anterior à base foi importado pelo backfill (ver [learning-data.md](learning-data.md)).

| Peça | Onde |
|---|---|
| Schema (fonte única, usado pelo Worker **e** pelos testes do repo) | [`events/schema/event.v1.json`](../events/schema/event.v1.json) |
| Montagem do envelope e ids determinísticos (compartilhado Worker/Node) | [`events/src/lib/events.js`](../events/src/lib/events.js) |
| Ingestão, API de leitura e dashboard (Cloudflare Worker) | [`events/src/`](../events/src) |
| Tabelas (Cloudflare D1): `events`, `event_repeats` (duplicatas e conflitos), `login_failures` | [`events/migrations/0001_events.sql`](../events/migrations/0001_events.sql) |
| Emissor usado nos workflows (retry, NDJSON, reenvio) | [`scripts/emit-event.js`](../scripts/emit-event.js), [`scripts/lib/events.js`](../scripts/lib/events.js) |
| URL da base (versionada, não é segredo; placeholder → workflows pulam o envio com aviso) | [`events/config/events-url.txt`](../events/config/events-url.txt), lida por [`scripts/events-url.sh`](../scripts/events-url.sh) |
| Backfill (learning-data + `docs/dora.json` do branch `dora`) | [`scripts/backfill-events.js`](../scripts/backfill-events.js) |
| DORA calculado dos eventos | [`events/src/lib/dora.js`](../events/src/lib/dora.js) (`GET /api/dora`, lido por `scripts/dora.js --source events`) |

## Envelope

CloudEvents 1.0, formato JSON (structured mode). Campos fora desta lista são recusados (`400`).

| Atributo | Obrigatório | Valor |
|---|---|---|
| `specversion` | sim | `"1.0"` |
| `id` | sim | hash determinístico (sha256, 32 hex) das partes que identificam o fato (tabela abaixo). Ver a [regra de gravação](#regra-de-gravação-append-only) |
| `source` | sim | `https://github.com/<repo>/actions/workflows/<arquivo do workflow>` (repo + workflow) |
| `type` | sim | um dos tipos abaixo |
| `time` | sim | RFC 3339; o Worker guarda em UTC |
| `subject` | sim | SHA do commit de código (`source_commit`, o da `main` ou o head do PR) |
| `datacontenttype` | sim | `"application/json"` |
| `deployid` | nos `deploy.*` | `<run_id>-<12 primeiros do commit de promoção em env/sandbox>`; no histórico, `gh-<id do GitHub Deployment>` quando ele é conhecido |
| `runid`, `runattempt` | quando há run | `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` |
| `pr` | quando há PR | número do PR |
| `simulated` | não (extensão) | `true` quando a falha foi **injetada de propósito**: cenário `incident` do e2e, deploy a partir de `incident/<run>` ou `FAULT_RATE` > 0 no commit de ambiente. Ausente = real (os emissores nunca gravam `false`). Ver [Real e simulado](#real-e-simulado) |
| `env` | sim | `"sandbox"` |
| `schemaversion` | sim | `"1"` (mudança incompatível sobe para `"2"`; campos novos opcionais e valores novos aceitos não sobem: `simulated`, `data.occurred_at` e o gate `G10` entraram sem subir, ver [histórico do schema](#histórico-do-schema-v1)) |
| `data` | sim | objeto do tipo (abaixo) |

### Histórico do schema v1

Mudanças aditivas: um evento válido antes continua válido, e quem lê ignora o que não conhece.

| Data | Mudança | Onde |
|---|---|---|
| 2026-12-18 | extensão `simulated` (falha injetada de propósito) | envelope |
| 2026-12-18 | `data.occurred_at` (hora do fato, ordena a linha do tempo) | `pipeline.gate.finished` |
| 2026-12-26 | `data.gate` aceita `G10` (prova de comportamento do G9, `gates-report-g10`) | `pipeline.gate.finished` |

### Ids determinísticos

| Tipo | Partes do hash |
|---|---|
| `pipeline.gate.finished` | tipo, repo, run, tentativa, estágio, gate (o backfill do learning-data gera o mesmo id para o mesmo gate) |
| `pipeline.run.finished` | tipo, repo, run, tentativa, workflow |
| `deploy.started` | tipo, deployid |
| `deploy.canary.step`, `deploy.canary.measured` | tipo, deployid, tentativa, peso (20/50/100) |
| `deploy.rollback`, `deploy.finished` | tipo, deployid, tentativa |

## Regra de gravação (append-only)

A base é memória e auditoria: **nenhum evento muda depois de gravado**. O Worker grava com
`INSERT OR IGNORE` e nunca faz `UPDATE`/`DELETE` em `events`.

| Chega um id que… | Resposta | O que fica gravado |
|---|---|---|
| não existe | `202`, conta em `written` | a linha nova, com `body_hash` e o canal (`api` ou `argo-hook`) |
| já existe com o **mesmo corpo** | `202`, conta em `ignored` (idempotente) | nada muda em `events`; uma linha `duplicate` em `event_repeats` |
| já existe com **outro corpo** | `409 {"conflicts": [{"index","id","type"}], ...}` | nada muda em `events`; a cópia recusada inteira numa linha `conflict` em `event_repeats` |

"Corpo" = o envelope inteiro **menos o `time`**, em JSON canônico (chaves ordenadas), resumido em
sha256 (`bodyHash` em [`events/src/lib/events.js`](../events/src/lib/events.js)). O `time` fica de fora
porque duas fontes veem o mesmo fato em instantes um pouco diferentes; vale o da primeira cópia. Num
lote com conflito, os outros eventos são gravados normalmente (o `409` lista só os recusados).

**Informação que chega depois vira evento novo que aponta para o primeiro**, nunca uma alteração:

- a taxa de erro e o `/healthz` de cada etapa vêm em `deploy.canary.measured` (`step_event_id` →
  `deploy.canary.step`);
- a taxa que disparou o rollback e o `restored_at` vêm no `deploy.finished` (`rollback_event_id` →
  `deploy.rollback`).

O dashboard e o DORA juntam os eventos por `deployid` (e `subject`) na leitura.

### Duas fontes do canary

O canary é registrado por duas fontes: o **Argo Rollouts notifications** (webhook
`POST /hooks/argo-rollouts`, canal `argo-hook`) e o **observador do runner** (`scripts/e2e.sh`, que
lê Rollout e AnalysisRun porque o cluster de CI morre no fim do job; canal `api`). Para o mesmo fato,
as duas geram o mesmo id **e o mesmo corpo**:

- `deploy.canary.step` leva só o que as duas sabem: `step`, `weight`, `analysis_status`, `threshold`;
- `deploy.rollback` leva `trigger`, `threshold`, `from_version`, `to_version` (commits de ambiente);
- `source`, `runid`, `runattempt` e `deployid` vêm do mesmo lugar: o e2e escreve o `context` do
  Argo com `emit-event.js argo-context`, que usa o mesmo `eventContext` do runner.

A segunda cópia é sempre uma duplicata ignorada; `event_repeats` mostra que ela chegou e por qual
canal. O `deploy.finished` e as medições são só do runner. Um `409` aqui é bug de um dos emissores e
aparece no cabeçalho do dashboard, ao lado da hora da atualização ("Atenção: N conflito(s) de id em 30 dias").

**Hoje só o runner está ligado.** Desde a correção 11 (main), o G7 exige `cluster/` só com os arquivos
de `policy/data/g9.json` (`tree_whitelist`) e igual a `policy/data/cluster.json`. O ConfigMap do
notifications e o bloco `notifications` de `cluster/values-rollouts.yaml` ficaram fora da integração da
E1.5 para não mudar a lista branca sem aprovação do dono. O template continua versionado em
[`events/config/rollouts-notifications.yaml`](../events/config/rollouts-notifications.yaml) (nada o
aplica) e o Worker continua aceitando `POST /hooks/argo-rollouts`. Para ligar: o dono aprova a entrada
nova em `policy/data/cluster.json` e em `tree_whitelist`, o arquivo volta para `cluster/` e o
`scripts/bootstrap.sh` volta a aplicá-lo com o Secret. O `verify_events=true` do `e2e-cluster.yml`
fica vermelho até lá, porque não chega nada pelo canal `argo-hook`.

### Real e simulado

`simulated` é uma extensão CloudEvents opcional e aditiva (`schemaversion` continua `"1"`; um evento
real não muda de corpo, porque o atributo só aparece quando é `true`). Quem grava:

| Origem | Como marca |
|---|---|
| `scripts/e2e.sh` | liga `EVENTS_SIMULATED=1` no cenário `incident`, com alvo `incident/<run>` ou com `FAULT_RATE` > 0 no `deploy/rollout.yaml` do alvo; `emit-event.js` põe `simulated: true` em todos os eventos do run (deploy, canary, rollback, G9) |
| Argo Rollouts notifications | o `context` que o e2e escreve leva `simulated: "true"`; o Worker grava o mesmo `simulated: true`, então as duas fontes continuam com o mesmo corpo |
| Backfill | deploys, rollbacks e o G9 de runs com branch `incident/<run>` (o e2e publica um por incidente) ou com `FAULT_RATE` > 0 no commit de ambiente (`git show <commit>:deploy/rollout.yaml`); e os deploys de teste do QA de [`policy/data/dora-simulated.json`](../policy/data/dora-simulated.json); `--incident-runs` dá a lista sem git e sem esse arquivo |

O DORA (dashboard, `/api/dora`, `docs/dora.md` do branch `dora`) usa só os reais e mostra os simulados à parte
("Taxa de falha real 0 %; simulados: 4 rollbacks de teste"). Detalhes no [dora.md do branch `dora`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md).

### Ordem causal na linha do tempo

A linha do tempo de um deploy é ordenada pelo **momento do fato**, não pelo da gravação
(`causalCompare` em [`events/src/lib/events.js`](../events/src/lib/events.js), aplicado pela API):

| Evento | Momento do fato |
|---|---|
| `pipeline.gate.finished` | `data.occurred_at` quando existe (G9 reprovado: hora em que a AnalysisRun falhou; no histórico, o instante do abort do mesmo run, limite superior, porque o learning-data não guardou a hora da análise); senão `time` |
| `deploy.rollback` | `time` = instante do abort (`status.abortedAt` do Rollout, nas duas fontes) |
| demais | `time` |

Empate no mesmo instante: `pipeline.gate.finished`, depois `deploy.rollback`, depois `deploy.finished`.
A API devolve `at` (momento do fato) e `time` (gravação) em cada item; o dashboard mostra o `at` e,
quando a gravação foi 2 s ou mais depois, "gravado hh:mm:ss".

## Tipos

Campos obrigatórios = o necessário para responder **o que, por quê e quando**. `null` é explícito
quando a fonte não sabe o valor.

### `pipeline.gate.finished`
Um por gate por run (PR, release, imagem e o G9 do deploy). Origem: `gates-report/<gate>.json`
([evidence-schema.md](evidence-schema.md)).

| Campo | Obrig. | Descrição |
|---|---|---|
| `gate` | sim | `G1`…`G10`, `W1`…`W3` (`G10` desde 2026-12-26, aditivo) |
| `status` | sim | `pass`, `fail`, `warn`, `skip` (status `error` do relatório, ferramenta quebrada, vira `fail` com `tool_error: true`) |
| `reason` | sim | o porquê, legível: `measured.display` + até 3 achados (`errors`) |
| `measured` | sim | `measured.value` (número ou `null`) |
| `threshold` | sim | limite numérico quando existe (G3 `80`, W2 `150`, G9 `0.05`); senão o critério em texto |
| `error_signature` | sim | mesma regra do learning-data ([learning-data.md](learning-data.md#assinatura-do-erro)); `null` se passou |
| `duration_s` | sim | duração do gate |
| `stage` | sim | `pr`, `release`, `deploy` (G9) ou `local` |
| `evidence_url` | sim | URL do artifact `gates-report-*` (output `artifact-url` do upload); sem ela, o link do job |
| `occurred_at` | não | momento do fato quando difere do `time` (G9 reprovado: hora em que a análise falhou). Ver [ordem causal](#ordem-causal-na-linha-do-tempo) |
| `name`, `blocking`, `unit`, `log_url`, `deploy_commit`, `tool_error`, `backfill` | não | contexto |

```json
{
  "specversion": "1.0",
  "id": "a68d611e17342a14789ed6a62fa2c977",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/pr.yml",
  "type": "pipeline.gate.finished",
  "time": "2026-12-18T10:40:02.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "runid": 50279000001,
  "runattempt": 1,
  "pr": 9,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "gate": "G2",
    "status": "fail",
    "reason": "2 erro(s): no-unused-vars src/server.js:10; eqeqeq src/loadgen.js:4",
    "measured": 2,
    "threshold": "eslint sem nenhum erro",
    "error_signature": "5f105521743cc100",
    "duration_s": 3.4,
    "stage": "pr",
    "evidence_url": "https://github.com/thallesdaniell/esteira-agentica/actions/runs/50279000001/artifacts/123",
    "name": "Lint",
    "blocking": true,
    "unit": "erros"
  }
}
```

### `pipeline.run.finished`
Um por run de `pr.yml`, `release.yml` e `e2e-cluster.yml` (rodado sozinho), gravado pelo job `events`.

| Campo | Obrig. | Descrição |
|---|---|---|
| `workflow` | sim | arquivo do workflow |
| `conclusion` | sim | `success`, `failure`, `cancelled`, `skipped`, `timed_out`, `neutral`, `action_required` |
| `duration_s` | sim | de `run_started_at` (API do GitHub) até o job `events` |
| `run_url`, `event`, `jobs` (resultado de cada job) | não | |

```json
{
  "specversion": "1.0",
  "id": "e7da02c8bec712a1a8fcaae799f9a27f",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/pr.yml",
  "type": "pipeline.run.finished",
  "time": "2026-12-18T10:43:10.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "runid": 50279000001,
  "runattempt": 1,
  "pr": 9,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "workflow": "pr.yml",
    "conclusion": "failure",
    "duration_s": 212,
    "run_url": "https://github.com/thallesdaniell/esteira-agentica/actions/runs/50279000001",
    "jobs": {
      "gates": "failure"
    }
  }
}
```

### `deploy.started`
Gravado pelo job `promote` do release. Nos cenários manuais (`e2e-cluster` por dispatch: incident, canary avulso) quem grava é o e2e; chamado pelo release, o e2e não grava de novo (o corpo seria outro e daria `409`).

| Campo | Obrig. | Descrição |
|---|---|---|
| `version` | sim | `sandbox-<sha7>` (mesmo nome do GitHub Release do SBOM) |
| `image_digest` | sim | `sha256:…` publicado no GHCR (`null` no histórico com tag) |
| `source_commit` | sim | código (main) |
| `deploy_commit` | sim | commit assinado em `env/sandbox` que o Argo CD aplica |
| `image`, `scenario`, `github_deployment_id`, `backfill` | não | |

```json
{
  "specversion": "1.0",
  "id": "3952b86894dd0682e83c3a3c3a9b7f5f",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.started",
  "time": "2026-12-18T10:59:40.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "version": "sandbox-5afd4fa",
    "image_digest": "sha256:8bd2527d4d2706d313650785cc94a150cfd7892efe46b6311be89398598f8a8e",
    "image": "ghcr.io/thallesdaniell/esteira-agentica@sha256:8bd2527d4d2706d313650785cc94a150cfd7892efe46b6311be89398598f8a8e",
    "source_commit": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
    "deploy_commit": "59fbc4f6093547d922828a2d421acc13ef030d32",
    "scenario": "release"
  }
}
```

### `deploy.canary.step`
Uma por etapa do canary (20%, 50%, 100%) por tentativa. Fato comum às duas fontes; nenhum campo além destes.

| Campo | Obrig. | Descrição |
|---|---|---|
| `step` | sim | 1, 2, 3 |
| `weight` | sim | `20`, `50`, `100` |
| `analysis_status` | sim | resultado da AnalysisRun: `successful`, `failed`, `error`, `inconclusive` (o Argo manda os três primeiros) |
| `threshold` | sim | `0.05` |

```json
{
  "specversion": "1.0",
  "id": "c3a6df230278013d2d11f78c80585a78",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.canary.step",
  "time": "2026-12-18T11:01:58.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "step": 2,
    "weight": 50,
    "analysis_status": "failed",
    "threshold": 0.05
  }
}
```

### `deploy.canary.measured`
O que só o runner mede numa etapa. Aponta para a etapa (`step_event_id`).

| Campo | Obrig. | Descrição |
|---|---|---|
| `step`, `weight` | sim | como na etapa |
| `error_rate` | sim | maior taxa de erro 5xx medida na análise (0–1) ou `null` |
| `healthz` | sim | `ok`, `fail` ou `null` |
| `step_event_id` | sim | id do `deploy.canary.step` |
| `threshold`, `analysis_status`, `analysis_run` | não | |

```json
{
  "specversion": "1.0",
  "id": "0b4c6f0d0f4fd1a7f7a3a1b2c9e8d7f6",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.canary.measured",
  "time": "2026-12-18T11:01:58.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "step": 2,
    "weight": 50,
    "error_rate": 0.593,
    "healthz": "ok",
    "threshold": 0.05,
    "analysis_status": "failed",
    "analysis_run": "web-7c9d-3",
    "step_event_id": "c3a6df230278013d2d11f78c80585a78"
  }
}
```

### `deploy.rollback`
O fato "o G9 abortou o canary e o tráfego volta para a versão estável". `time` = instante do abort.
Fato comum às duas fontes; nenhum campo além destes.

| Campo | Obrig. | Descrição |
|---|---|---|
| `trigger` | sim | `"G9"` |
| `threshold` | sim | `0.05` |
| `from_version` / `to_version` | sim | commit de promoção (12) da versão ruim / da estável |
| `backfill` | não | só no histórico importado |

A taxa que disparou e o `restored_at` chegam depois, no `deploy.finished` (que aponta para este id).

```json
{
  "specversion": "1.0",
  "id": "d79cd6840d25aca07378b1b8a9de9b22",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.rollback",
  "time": "2026-12-18T11:01:59.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "trigger": "G9",
    "threshold": 0.05,
    "from_version": "59fbc4f60935",
    "to_version": "5c07e30a98c9"
  }
}
```

### `deploy.finished`
Gravado no fim do e2e (autor único: o runner; ou o backfill), junto com o GitHub Deployment (que continua existindo).

| Campo | Obrig. | Descrição |
|---|---|---|
| `result` | sim | `success` (canary promovido), `aborted` (G9 abortou e o rollback terminou), `failure` (timeout, sincronização recusada, rollback não confirmado) |
| `lead_time_s` | sim | primeiro commit do PR até o deploy com sucesso (mesma definição do DORA; sem PR, data do commit); `null` se não houve sucesso |
| `restored_at` | sim | rollback concluído (estável 100% pronta, canary zerado); `null` sem rollback ou se não confirmado |
| `error_rate` | não | maior taxa de erro do G9 (a que disparou o rollback, quando houve) |
| `rollback_event_id` | não | id do `deploy.rollback` deste run (sempre que houve rollback) |
| `started_at`, `duration_s`, `version`, `source_commit`, `github_deployment_id`, `log_url`, `observed_by` (`e2e`/`backfill`), `backfill` | não | |

```json
{
  "specversion": "1.0",
  "id": "15ff353f672dec653e9bf047c89edd7a",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.finished",
  "time": "2026-12-18T11:02:06.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "result": "aborted",
    "lead_time_s": null,
    "restored_at": "2026-12-18T11:02:03Z",
    "started_at": "2026-12-18T11:01:23Z",
    "duration_s": 43,
    "error_rate": 0.593,
    "source_commit": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
    "github_deployment_id": 8660984322,
    "rollback_event_id": "d79cd6840d25aca07378b1b8a9de9b22",
    "observed_by": "e2e"
  }
}
```

### Reservados (Entregas 2 e 3, ainda NÃO aceitos pelo `POST /events`)

O dashboard já lê `ai.*` (bloco "Recomendações da IA", vazio até a Entrega 2). Para aceitar um
reservado basta acrescentar o tipo e o `$defs` dele no schema (sem subir `schemaversion`).

| Tipo | Campos previstos |
|---|---|
| `ai.recommendation` | `id`, `gate`, `summary`, `model`, `tokens_in`, `tokens_out`, `cost_usd` |
| `ai.feedback` | `recommendation_id`, `useful` (bool), `by` |
| `incident.opened` / `incident.closed` | `incident_id`, `deployid`, `error_signature`, `opened_at`/`closed_at`, `summary` (memória de incidentes da Entrega 3) |
| `pipeline.proposal` | proposta de mudança na esteira feita pela IA (Entrega 3; a definir) |

## Ingestão e leitura

| Rota | Auth | |
|---|---|---|
| `POST /events` | `Authorization: Bearer $EVENTS_TOKEN` | um evento ou lista (até 500, 1 MB). Validação atômica: um inválido rejeita tudo com `400 {"field": "data.gate", "index": 1, ...}`. `202 {"accepted","written","ignored"}`; `409` com `conflicts` quando um id já existe com outro corpo ([regra](#regra-de-gravação-append-only)) |
| `POST /hooks/argo-rollouts` | Bearer | corpo do template de [`events/config/rollouts-notifications.yaml`](../events/config/rollouts-notifications.yaml) (hoje não aplicado, ver [Duas fontes do canary](#duas-fontes-do-canary)); vira `deploy.canary.step` (step-completed de análise, analysis-run-failed/error) ou `deploy.rollback` (rollout-aborted). Mesmas respostas do `/events` |
| `GET /`, `GET /api/dora\|deploys\|deploys/<deployid>\|gates\|ai\|meta?days=7\|30\|90` | sessão (senha) ou Cloudflare Access; a API também aceita o Bearer (dora.js no CI) | dashboard e dados |
| `GET /api/deploys/<deployid>/deliveries` | idem | canal da 1ª cópia de cada evento e as repetições (`duplicate`/`conflict`, com canal); usado por `scripts/verify-events.js` |
| `GET /api/gates?days=` | idem | contagens por gate (`gates`), reprovações com motivo (`failures`), antigas sem motivo (`failures_without_reason`) e, aditivos, o último estado de cada gate (`last`, real ou simulado) e o último estado real (`last_real`) ([abaixo](#apigates-último-estado-de-cada-gate)) |
| `GET /login`, `POST /login`, `POST /logout` | – | modo senha: 5 erros do mesmo IP (ou 50 no total) em 15 min bloqueiam o login com `429` + `Retry-After` |
| `GET /healthz` | nenhuma | |
| `GET /fonts/geologica-latin.woff2` | nenhuma | fonte do dashboard (Geologica, SIL OFL 1.1, [`events/src/fonts/`](../events/src/fonts)), servida pelo Worker com cache longo; o CSP só aceita fonte e script de `self` |

## Quem grava o quê

| Momento | Quem | Eventos |
|---|---|---|
| PR | `gates.yml` (passo "Base de eventos"), `pr.yml` job `events` | `pipeline.gate.finished` ×N, `pipeline.run.finished` |
| Release | job `promote`; job `events` | `deploy.started`; gates G1-G8/W* com `deploy_commit`; `pipeline.run.finished` |
| Canary | `scripts/e2e.sh` (runner) e Argo Rollouts notifications | `deploy.canary.step`, `deploy.rollback` (as duas fontes, mesmo corpo); `deploy.canary.measured` e G9 (só o runner) |
| Fim do e2e | `scripts/e2e.sh` | `deploy.finished` (+ GitHub Deployment) |
| Uma vez | `scripts/backfill-events.js` | histórico do learning-data e do `docs/dora.json` do branch `dora` |

### Quando a base falha

Os gates decidem sozinhos: gravar evento nunca reprova nem libera nada. `emit-event.js` tenta 4 vezes
com backoff exponencial e jitter (1 s, 2 s, 4 s; `400` não é repetido). Se não conseguir, grava
`events-pending/<tipo>-<run>-<tentativa>-<ts>.ndjson`, imprime `::warning::`, escreve o aviso no job
summary e sai com 0. O arquivo sobe como artifact `events-pending-*`; o job `events` do mesmo run
baixa todos e reenvia (`emit-event.js resend`). O que ainda falhar fica no artifact
`events-pending-retry` (30 dias) e pode ser reenviado à mão:

```bash
gh run download <run> -p 'events-pending-*' -D pendentes
EVENTS_URL=$(scripts/events-url.sh) EVENTS_TOKEN=... node scripts/emit-event.js resend --dir pendentes
```

Evento fora do schema (bug do emissor) vai para `events-pending/invalid-*.ndjson` com aviso, sem envio.
`409` (id já gravado com outro conteúdo) não é repetido nem vira pendente: o resto do lote foi
gravado e a cópia recusada já está em `event_repeats`; o emissor só avisa (`::warning::` + summary).

## Backfill

```bash
git fetch origin     # learning-data, dora, env/sandbox e incident/*
EVENTS_URL=$(scripts/events-url.sh) EVENTS_TOKEN=... GITHUB_REPOSITORY=thallesdaniell/esteira-agentica \
  node scripts/backfill-events.js
node scripts/backfill-events.js --out backfill.ndjson     # só gera o arquivo
```

Os deploys vêm do `docs/dora.json` do branch `dora`, um por promoção assinada de `env/sandbox`
(`git show origin/dora:docs/dora.json`; outro ref com `--dora-ref`, um arquivo com `--deployments-json`).
Desde o PR #41 `docs/dora.*` não existe mais na `main`. Sem o ref, o backfill avisa e segue só com o
learning-data. O `id` de cada evento do arquivo é o commit da promoção (correção 14): o backfill acha a linha do
learning-data pelo `deployment_id` ou pelo par run + commit, e uma promoção sem linha entra com o `deployid` do emissor.
`--deployments github` lê a API de Deployments, que é só exibição, em vez do arquivo.

Ids determinísticos: rodar de novo não duplica (testado em `test/scripts/backfill.test.js` e
`events/test/backfill.test.js`). Se o código do backfill mudar a ponto de gerar outro corpo para um
id já importado, a base responde `409` e mantém o original: corrigir histórico é evento novo, não
reimportação. O learning-data não guardou o texto dos achados, só a assinatura;
o `reason` desses gates diz isso e aponta a evidência. No dashboard essas reprovações antigas sem motivo
ficam numa linha só, recolhível ("N reprovações antigas sem motivo registrado (histórico anterior à
base)"); em destaque só as reprovações com motivo (`/api/gates`: `failures` e `failures_without_reason`).

### `/api/gates`: último estado de cada gate

Campos aditivos `last` e `last_real`: os campos `days`, `gates`, `failures` e
`failures_without_reason` não mudam. Cada um tem um item por gate da esteira, sempre os 13 do
catálogo na ordem G1 a G10, W1 a W3 (um gate fora da lista que apareça nos eventos entra no fim),
derivado do último `pipeline.gate.finished` de cada gate na janela `?days=`, pela hora do fato
(`data.occurred_at` quando existe, senão `time`; empate pelo id).

- `last`: o último evento do gate, real ou simulado (`simulated: true` quando foi falha injetada,
  cenário `incident`, `FAULT_RATE`).
- `last_real`: o último evento **real** do gate, ignorando os simulados; mesmo formato. Se o gate só
  teve eventos simulados na janela, vem com `ran: false`. Quando o último evento já é real, os dois
  itens são iguais.

O G10 (prova de comportamento do G9, que roda em todo release da `main`) chega pelo job `events` do
`release.yml`, que baixa o artifact da tentativa usada (`needs.g10.outputs.report_artifact`,
`gates-report-g10-a<tentativa>`) e grava o `G10.json` como `pipeline.gate.finished` com `stage`
`release` e o `evidence_url` do artifact. O backfill também importa as linhas `G10` do learning-data.
Sem execução na janela, vem com `ran: false`.

| Campo | Valor |
|---|---|
| `gate` | `G1`…`G10`, `W1`…`W3` |
| `ran` | `false` quando o gate não rodou na janela; aí os outros campos são `null` (`has_reason` e `simulated` ficam `false`) |
| `status` | `pass`, `fail`, `warn` ou `skip` do último evento |
| `at` / `time` | hora do fato / hora do evento gravado (ISO 8601) |
| `stage` | `pr`, `release` ou `deploy` |
| `reason` | o `data.reason` gravado, só quando há motivo registrado (`has_reason`); no histórico do backfill, que só guardou a assinatura do erro, fica `null` |
| `run_url` | `data.evidence_url` (ou `data.log_url`) gravado, só se for `https`; senão `null` |
| `runid`, `pr`, `simulated` | do evento |

Nada novo é gravado: motivo e link são os mesmos dados que `failures` já devolve. O dashboard usa
`last_real` na grade "Saúde dos gates" (estado, hora, link do run no nome do gate, motivo no título e
na tabela "Ver números em tabela") e conta só os reais no resumo "N de M aprovados"; quando o último
evento (`last`) foi simulado, a célula mostra o selo Simulado em neutro ao lado do último estado real.

O backfill também marca `simulated: true` nos deploys de incidente e põe `occurred_at` no G9 reprovado
(acima). Esses campos mudam o corpo de eventos do histórico em relação à versão anterior do backfill:
como a base publicada ainda não recebeu o backfill, basta rodá-lo uma vez com esta versão. Numa base
que já tivesse a versão antiga, a reimportação daria `409` nesses ids (append-only) e a correção seria
evento novo.

## DORA

Só deploys **reais** entram nas métricas (os `simulated` ficam em `simulated` na resposta) e, com
amostra pequena (menos de 14 dias observados ou menos de 10 deploys reais, constante `SMALL_SAMPLE` em
[`events/src/lib/dora.js`](../events/src/lib/dora.js)), a classe dá lugar a "amostra pequena (N deploys
em D dias)" (a faixa calculada fica em `band`). Mesmas definições de antes (ver o [dora.md do branch `dora`](https://github.com/thallesdaniell/esteira-agentica/blob/dora/docs/dora.md)), agora a partir dos eventos, juntados por
`deployid`: o `deploy.finished` mais recente decide o desfecho e traz `started_at`/`restored_at`; o
`deploy.rollback` dá o instante do abort; frequência = sucessos ÷ dias observados (do
primeiro deploy até agora, mín. 1, máx. a janela); lead time = mediana de `lead_time_s`; taxa de
falha = (`failure` + `aborted`) ÷ total; restauração = início do deploy com falha até `restored_at`.
`test/scripts/backfill.test.js` confere que o cálculo pelos eventos dá o mesmo resultado que o
`scripts/lib/dora.js` para os mesmos deploys. `docs/dora.md` continua gerado pelo `dora.yml` e publicado só
no branch `dora`. A fonte do DORA publicado é a das [correções 13 a 15](gates.md#fonte-do-dora-correções-13-a-15):
promoções assinadas de `env/sandbox`, passos do job deploy, artefato do run e `policy/data/dora-simulated.json`. O `scripts/dora.js` só lê `/api/dora` com
`--source events`, para comparar: a base recebeu o histórico do learning-data pelo backfill, sem a conferência
com o artefato, então não é o padrão nem substitui a fonte em caso de erro. Os números do dashboard
diferem dos do `docs/dora.md` no histórico: o learning-data traz também os deploys de promoções assinadas por chave
revogada, que o DORA publicado não conta.

## Portabilidade

O contrato é o envelope CloudEvents + `event.v1.json`, não o D1. Para trocar de base:

- **Postgres**: as mesmas tabelas (`event jsonb`, `id text primary key`, `body_hash text`),
  `INSERT ... ON CONFLICT (id) DO NOTHING` e, para as linhas não gravadas, a mesma comparação de
  `body_hash` (duplicata ou conflito em `event_repeats`); as consultas usam `event->'data'->>'gate'`
  no lugar de `json_extract`.
- **BigQuery**: tabela particionada por `DATE(time)`, coluna `event JSON`; carga por `MERGE` no `id`
  com `WHEN NOT MATCHED THEN INSERT` (nunca `UPDATE`), conflitos detectados comparando `body_hash`.
- O Worker (rotas e auth) e os emissores não mudam; só `events/src/store.js`. O NDJSON pendente é o
  mesmo envelope, então serve de formato de exportação/importação entre bases.

## Verificação com as duas fontes (depois da publicação)

As notificações do Argo só existem num cluster com acesso ao Worker publicado, então a conferência
é no kind do e2e no Actions:

```bash
gh workflow run e2e-cluster.yml -f scenario=canary -f verify_events=true
gh workflow run e2e-cluster.yml -f scenario=incident -f verify_events=true
```

O passo "Verificar a base de eventos" roda `scripts/verify-events.js --deploy-id <id> --scenario <cenário>`,
que lê `/api/deploys/<id>/deliveries` (repetindo por até 3 min, as notificações são assíncronas) e
confere: (1) chegaram eventos do runner; (2) chegaram eventos do Argo Rollouts notifications;
(3) o mesmo fato (`deploy.canary.step` no canary, `deploy.rollback` no incident) chegou pelas duas e a
segunda cópia foi ignorada como duplicata; (4) nenhum conflito. Imprime a tabela de cada evento com
o canal da primeira cópia e as repetições, e ✅/❌ por item, no log e no job summary. Falha (vermelho)
se algum item não passar. Não é gate: o release não usa `verify_events`.
