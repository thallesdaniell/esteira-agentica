# Base de eventos (CloudEvents 1.0, `schemaversion` 1)

Uma base só, fora do cluster efêmero, gravada enquanto a esteira roda. Ela alimenta o dashboard
(deploys, gates, canary, rollbacks e DORA) e é a memória de falhas e incidentes da Entrega 3. Desde
a Entrega 1.5 o branch `learning-data` está congelado: o histórico dele foi importado pelo backfill
(ver [learning-data.md](learning-data.md)).

| Peça | Onde |
|---|---|
| Schema (fonte única, usado pelo Worker **e** pelos testes do repo) | [`events/schema/event.v1.json`](../events/schema/event.v1.json) |
| Montagem do envelope e ids determinísticos (compartilhado Worker/Node) | [`events/src/lib/events.js`](../events/src/lib/events.js) |
| Ingestão, API de leitura e dashboard (Cloudflare Worker) | [`events/src/`](../events/src) |
| Tabela (Cloudflare D1) | [`events/migrations/0001_events.sql`](../events/migrations/0001_events.sql) |
| Emissor usado nos workflows (retry, NDJSON, reenvio) | [`scripts/emit-event.js`](../scripts/emit-event.js), [`scripts/lib/events.js`](../scripts/lib/events.js) |
| Backfill (learning-data + GitHub Deployments) | [`scripts/backfill-events.js`](../scripts/backfill-events.js) |
| DORA calculado dos eventos | [`events/src/lib/dora.js`](../events/src/lib/dora.js) (`GET /api/dora`, lido por `scripts/dora.js`) |

## Envelope

CloudEvents 1.0, formato JSON (structured mode). Campos fora desta lista são recusados (`400`).

| Atributo | Obrigatório | Valor |
|---|---|---|
| `specversion` | sim | `"1.0"` |
| `id` | sim | hash determinístico (sha256, 32 hex) das partes que identificam o fato (tabela abaixo). Repetir o id não duplica |
| `source` | sim | `https://github.com/<repo>/actions/workflows/<arquivo do workflow>` (repo + workflow) |
| `type` | sim | um dos tipos abaixo |
| `time` | sim | RFC 3339; o Worker guarda em UTC |
| `subject` | sim | SHA do commit de código (`source_commit`, o da `main` ou o head do PR) |
| `datacontenttype` | sim | `"application/json"` |
| `deployid` | nos `deploy.*` | `<run_id>-<12 primeiros do commit de promoção em env/sandbox>`; no histórico, `gh-<id do GitHub Deployment>` |
| `runid`, `runattempt` | quando há run | `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT` |
| `pr` | quando há PR | número do PR |
| `env` | sim | `"sandbox"` |
| `schemaversion` | sim | `"1"` (mudança incompatível sobe para `"2"`; campos novos opcionais não sobem) |
| `data` | sim | objeto do tipo (abaixo) |

### Ids determinísticos

| Tipo | Partes do hash |
|---|---|
| `pipeline.gate.finished` | tipo, repo, run, tentativa, estágio, gate (o backfill do learning-data gera o mesmo id para o mesmo gate) |
| `pipeline.run.finished` | tipo, repo, run, tentativa, workflow |
| `deploy.started` | tipo, deployid (o promote e o e2e geram o mesmo) |
| `deploy.canary.step` | tipo, deployid, tentativa, peso (20/50/100) |
| `deploy.rollback`, `deploy.finished` | tipo, deployid, tentativa |

Duas fontes registram o canary: o **Argo Rollouts notifications** (webhook `POST /hooks/argo-rollouts`)
e o **e2e** (`scripts/e2e.sh`, que observa Rollout e AnalysisRun pelo runner porque o cluster de CI
morre no fim do job). As duas geram o mesmo id para o mesmo fato, então a duplicata não cria linha.
Regra de gravação: `INSERT ... ON CONFLICT(id)`: o id repetido é ignorado, **exceto** quando a cópia
nova do mesmo fato (mesmo id e tipo) tem mais campos medidos. Ex.: o Argo não conhece a taxa de erro
da análise; o e2e conhece. Se o Argo chegar primeiro, a cópia do e2e substitui a dele; se chegar
depois, é ignorada. Nenhuma outra linha é alterada ou apagada.

## Tipos

Campos obrigatórios = o necessário para responder **o que, por quê e quando**. `null` é explícito
quando a fonte não sabe o valor.

### `pipeline.gate.finished`
Um por gate por run (PR, release, imagem e o G9 do deploy). Origem: `gates-report/<gate>.json`
([evidence-schema.md](evidence-schema.md)).

| Campo | Obrig. | Descrição |
|---|---|---|
| `gate` | sim | `G1`…`G9`, `W1`…`W3` |
| `status` | sim | `pass`, `fail`, `warn`, `skip` (status `error` do relatório, ferramenta quebrada, vira `fail` com `tool_error: true`) |
| `reason` | sim | o porquê, legível: `measured.display` + até 3 achados (`errors`) |
| `measured` | sim | `measured.value` (número ou `null`) |
| `threshold` | sim | limite numérico quando existe (G3 `80`, W2 `150`, G9 `0.05`); senão o critério em texto |
| `error_signature` | sim | mesma regra do learning-data ([learning-data.md](learning-data.md#assinatura-do-erro)); `null` se passou |
| `duration_s` | sim | duração do gate |
| `stage` | sim | `pr`, `release`, `deploy` (G9) ou `local` |
| `evidence_url` | sim | URL do artifact `gates-report-*` (output `artifact-url` do upload); sem ela, o link do job |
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
Gravado pelo job `promote` do release (e de novo pelo e2e, mesmo id; cobre os cenários manuais).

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
Uma por etapa do canary (20%, 50%, 100%) por tentativa.

| Campo | Obrig. | Descrição |
|---|---|---|
| `step` | sim | 1, 2, 3 |
| `weight` | sim | `20`, `50`, `100` |
| `analysis_status` | sim | fase da AnalysisRun em minúsculas (`successful`, `failed`, `error`, `inconclusive`…) |
| `error_rate` | sim | maior taxa de erro 5xx medida na análise (0–1); `null` quando a fonte não mede (Argo notifications) |
| `healthz` | sim | `ok`, `fail` ou `null` |
| `threshold` (0.05), `analysis_run`, `observed_by` (`e2e` ou `argo-notifications`) | não | |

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
    "error_rate": 0.593,
    "healthz": "ok",
    "threshold": 0.05,
    "analysis_run": "web-7c9d-3",
    "observed_by": "e2e"
  }
}
```

### `deploy.rollback`
| Campo | Obrig. | Descrição |
|---|---|---|
| `trigger` | sim | `"G9"` |
| `error_rate` | sim | a taxa que disparou (máxima do G9) |
| `threshold` | sim | `0.05` |
| `from_version` / `to_version` | sim | commit de promoção (12) da versão ruim / da estável (Argo: pod-template-hash) |
| `restored_at` | sim | rollback concluído (estável 100% pronta, canary zerado); `null` se não confirmado |
| `aborted_at`, `started_at`, `reason`, `observed_by` | não | |

```json
{
  "specversion": "1.0",
  "id": "d79cd6840d25aca07378b1b8a9de9b22",
  "source": "https://github.com/thallesdaniell/esteira-agentica/actions/workflows/release.yml",
  "type": "deploy.rollback",
  "time": "2026-12-18T11:02:03.000Z",
  "subject": "5afd4fad6a1fdc43fde72e9e0af4bf2a9b59d7de",
  "datacontenttype": "application/json",
  "deployid": "50281090895-59fbc4f60935",
  "runid": 50281090895,
  "runattempt": 1,
  "env": "sandbox",
  "schemaversion": "1",
  "data": {
    "trigger": "G9",
    "error_rate": 0.593,
    "threshold": 0.05,
    "from_version": "59fbc4f60935",
    "to_version": "5c07e30a98c9",
    "restored_at": "2026-12-18T11:02:03Z",
    "aborted_at": "2026-12-18T11:01:59Z",
    "started_at": "2026-12-18T11:01:23Z",
    "reason": "rollback G9: passo 2: métrica error-rate failed",
    "observed_by": "e2e"
  }
}
```

### `deploy.finished`
Gravado no fim do e2e, junto com o GitHub Deployment (que continua existindo).

| Campo | Obrig. | Descrição |
|---|---|---|
| `result` | sim | `success` (canary promovido), `aborted` (G9 abortou e o rollback terminou), `failure` (timeout, sincronização recusada, rollback não confirmado) |
| `lead_time_s` | sim | primeiro commit do PR até o deploy com sucesso (mesma definição do DORA; sem PR, data do commit); `null` se não houve sucesso |
| `restored_at` | sim | igual ao do rollback; `null` sem rollback |
| `started_at`, `duration_s`, `error_rate`, `version`, `source_commit`, `github_deployment_id`, `log_url`, `observed_by`, `backfill` | não | |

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
| `POST /events` | `Authorization: Bearer $EVENTS_TOKEN` | um evento ou lista (até 500, 1 MB). Lote atômico: um inválido rejeita tudo com `400 {"field": "data.gate", "index": 1, ...}`. `202 {"accepted","written","ignored"}` |
| `POST /hooks/argo-rollouts` | Bearer | corpo do template de [`cluster/rollouts-notifications.yaml`](../cluster/rollouts-notifications.yaml); vira `deploy.canary.step`, `deploy.rollback` ou `deploy.finished` |
| `GET /`, `GET /api/dora\|deploys\|deploys/<deployid>\|gates\|ai\|meta?days=7\|30\|90` | sessão (senha) ou Cloudflare Access; a API também aceita o Bearer (dora.js no CI) | dashboard e dados |
| `GET /healthz` | nenhuma | |

## Quem grava o quê

| Momento | Quem | Eventos |
|---|---|---|
| PR | `gates.yml` (passo "Base de eventos"), `pr.yml` job `events` | `pipeline.gate.finished` ×N, `pipeline.run.finished` |
| Release | job `promote`; job `events` | `deploy.started`; gates G1-G8/W* com `deploy_commit`; `pipeline.run.finished` |
| Canary | `scripts/e2e.sh` e Argo Rollouts notifications | `deploy.canary.step`, `deploy.rollback`, G9 |
| Fim do e2e | `scripts/e2e.sh` | `deploy.finished` (+ GitHub Deployment) |
| Uma vez | `scripts/backfill-events.js` | histórico do learning-data e dos GitHub Deployments |

### Quando a base falha

Os gates decidem sozinhos: gravar evento nunca reprova nem libera nada. `emit-event.js` tenta 4 vezes
com backoff exponencial e jitter (1 s, 2 s, 4 s; `400` não é repetido). Se não conseguir, grava
`events-pending/<tipo>-<run>-<tentativa>-<ts>.ndjson`, imprime `::warning::`, escreve o aviso no job
summary e sai com 0. O arquivo sobe como artifact `events-pending-*`; o job `events` do mesmo run
baixa todos e reenvia (`emit-event.js resend`). O que ainda falhar fica no artifact
`events-pending-retry` (30 dias) e pode ser reenviado à mão:

```bash
gh run download <run> -p 'events-pending-*' -D pendentes
EVENTS_URL=... EVENTS_TOKEN=... node scripts/emit-event.js resend --dir pendentes
```

Evento fora do schema (bug do emissor) vai para `events-pending/invalid-*.ndjson` com aviso, sem envio.

## Backfill

```bash
git fetch origin learning-data
EVENTS_URL=... EVENTS_TOKEN=... GITHUB_TOKEN=... GITHUB_REPOSITORY=thallesdaniell/esteira-agentica \
  node scripts/backfill-events.js --deployments github     # ou --deployments-json docs/dora.json (offline)
node scripts/backfill-events.js --out backfill.ndjson     # só gera o arquivo
```

Ids determinísticos: rodar de novo não duplica (testado em `test/scripts/backfill.test.js` e
`events/test/backfill.test.js`). O learning-data não guardou o texto dos achados, só a assinatura;
o `reason` desses gates diz isso e aponta a evidência.

## DORA

Mesmas definições de antes (ver [dora.md](dora.md)), agora a partir dos eventos: o `deploy.finished`
mais recente de cada `deployid` decide o desfecho; frequência = sucessos ÷ dias observados (do
primeiro deploy até agora, mín. 1, máx. a janela); lead time = mediana de `lead_time_s`; taxa de
falha = (`failure` + `aborted`) ÷ total; restauração = início do deploy com falha até `restored_at`.
`test/scripts/backfill.test.js` confere que o cálculo pelos eventos dá o mesmo resultado que o
cálculo antigo pelos GitHub Deployments. `docs/dora.md` continua gerado (`dora.yml`), lendo
`/api/dora` quando `EVENTS_URL`/`EVENTS_TOKEN` existem e caindo para os GitHub Deployments se a base
não responder.

## Portabilidade

O contrato é o envelope CloudEvents + `event.v1.json`, não o D1. Para trocar de base:

- **Postgres**: a mesma tabela (`event jsonb`, `id text primary key`), `INSERT ... ON CONFLICT (id) DO
  UPDATE ... WHERE excluded.completeness > events.completeness`; as consultas usam `event->'data'->>'gate'`
  no lugar de `json_extract`.
- **BigQuery**: tabela particionada por `DATE(time)`, coluna `event JSON`; carga por `MERGE` no `id`
  (ou streaming com `insertId = id` e dedup na leitura por `ROW_NUMBER() OVER (PARTITION BY id ORDER BY completeness DESC)`).
- O Worker (rotas e auth) e os emissores não mudam; só `events/src/store.js`. O NDJSON pendente é o
  mesmo envelope, então serve de formato de exportação/importação entre bases.
