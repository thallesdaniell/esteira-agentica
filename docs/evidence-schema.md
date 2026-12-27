# Schema da evidência dos gates (v1.1)

Cada gate grava `gates-report/<gate>.json`. O formato é **estável**: é a entrada da IA na Entrega 2.
Mudanças incompatíveis exigem subir `schema_version` (`1.x` só adiciona campos).

Gerado por [`scripts/lib/report.js`](../scripts/lib/report.js) (`buildReport`). O G9 é gerado por
[`scripts/g9-report.js`](../scripts/g9-report.js) com os mesmos campos.

## Campos

| Campo | Tipo | Descrição |
|---|---|---|
| `schema_version` | string | `"1.1"` (1.1 adicionou `context.source_commit` e `context.deploy_commit`; relatórios 1.0 não têm esses campos) |
| `gate` | string | `G1`…`G10`, `W1`…`W3` |
| `name` | string | nome curto do gate |
| `stage` | string | `pr`, `release`, `deploy` ou `local` |
| `blocking` | bool | `true` se o gate pode bloquear |
| `status` | string | `pass`, `fail` (bloqueante reprovado), `warn` (só avisa), `error` (a ferramenta falhou: bloqueia), `skip` |
| `criterion` | string | critério de aprovação, igual ao de `docs/gates.md` |
| `measured.value` | number \| null | valor medido, comparável entre runs (ex.: `92.5` para cobertura, `0` erros, `0.48` de taxa de erro) |
| `measured.unit` | string | unidade de `value` (`% linhas`, `erros`, `segredos`…) |
| `measured.display` | string | resumo legível (ex.: `"57/58 testes passando"`) |
| `tool.name` / `tool.version` | string | ferramenta e versão que mediram |
| `errors` | string[] | até 50 achados normalizados por linha (regra + arquivo:linha). Segredos aparecem redigidos |
| `error_signature` | string \| null | sha256 (16 hex) dos `errors` normalizados (sem números de linha, caminhos temporários, timestamps nem hashes). Igual entre runs para a mesma causa. `null` quando `pass` |
| `log_url` | string \| null | link do log: URL do job no Actions (ou do run, se a API não responder) |
| `log_file` | string | caminho do log bruto dentro do artifact (`gates-report/G1.log`) |
| `context.repository` | string | `dono/repo` |
| `context.commit` | string | SHA avaliado (no PR, o head do PR; no G9, o código implantado) |
| `context.source_commit` | string | o código: commit da `main` (ou do PR) avaliado. Igual a `commit` |
| `context.deploy_commit` | string \| null | commit de promoção em `env/sandbox` que o Argo CD aplicou (só no G9; nos gates de PR e release é `null`, a promoção ainda não existe) |
| `context.pr` | number \| null | número do PR |
| `context.ref` | string | ref do evento |
| `context.workflow` | string | nome do workflow |
| `context.run_id` / `context.run_attempt` | number | identificam o run e a tentativa (rerun = `run_attempt > 1`) |
| `context.image` | string \| null | imagem avaliada (G8, W1, W2, G9) |
| `started_at` / `finished_at` | ISO-8601 | início e fim |
| `duration_ms` | number | duração |
| `analysis_steps` | object[] | **só no G9**: cada AnalysisRun com as medições de `error-rate` (loadgen, alvo canary), `app-divergence` e `healthz` |
| `g9` | object | **só no G9** (correção 5, compatível): `max_divergence` (maior divergência app − loadgen, em fração, com sinal) e `pairs` (uma entrada por medição: `step`, `measurement`, `loadgen` = erro visto pelo cliente, `app` = erro informado pelo app = `loadgen + divergence`, `divergence`; desde a correção 6 também `tolerance` = max(0.05, 0.25 × loadgen) e `ratio` = valor medido de `app-divergence`, em unidades da tolerância, com `divergence = ratio × tolerance`), `max_divergence_ratio` e `divergence_tolerance` (`abs`, `rel`) (correção 6) |
| `occurred_at` | ISO-8601 | **só no G9 reprovado**: hora em que a análise falhou (`completedAt` da primeira AnalysisRun `Failed`/`Error`; sem ele, a última medição que falhou). Vira `data.occurred_at` no evento e ordena a linha do tempo ([events.md](events.md#ordem-causal-na-linha-do-tempo)) |
| `g10` | object | **só no G10** (campo adicionado na 1.1, compatível): `trigger` (`run`, `reason`, `base` = `source_commit` da última promoção assinada, `touched` = arquivos de configuração no diff), `skip_g7` (bool: configuração instalada sem o G7, modo de defesa em profundidade), `fault_rate` (número), `fault_statuses` (correção 7: `[500, 404]`, as faltas injetadas), `series` (correção 6: `falha`, `falha-4xx` (correção 7) e `sadia`, cada uma com `query`, `total`, `forged`, `series` e `lines`: as séries `loadgen_*` por job/pod no fim da fase; `forged > 0` reprova), `phases.fault` (`FAULT_STATUS=500`), `phases.fault_4xx` (correção 7, `FAULT_STATUS=404`) e `phases.ok` (cada uma: `outcome` = `aborted`/`promoted`/`timeout`, `rolled_back`, `max_error_rate`, `max_divergence`, `analysis`, `analysis_errors`, `pairs` (loadgen x app, como no G9), `steps` com as medições de cada AnalysisRun, `since`). No G10, `measured.value` é o erro máximo visto pelo loadgen nas fases com `FAULT_RATE` alto (as duas faltas). Desde a correção 5 o G10 roda em todo release e nunca é `skip` (`trigger.run` é sempre `true`; `touched` fica só como informação) |

## Exemplo (G6 reprovado)

```json
{
  "schema_version": "1.1",
  "gate": "G6",
  "name": "Segredos",
  "stage": "pr",
  "blocking": true,
  "status": "fail",
  "criterion": "gitleaks sem nenhum achado (histórico git completo + árvore de trabalho)",
  "measured": { "value": 2, "unit": "segredos", "display": "histórico: 1 segredo(s) encontrado(s); árvore: 1 segredo(s) encontrado(s)" },
  "tool": { "name": "gitleaks", "version": "8.30.1" },
  "errors": ["aws-access-token config/exemplo.env", "aws-access-token config/exemplo.env"],
  "error_signature": "5f0c6a1e9b2d7c44",
  "log_url": "https://github.com/thallesdaniell/esteira-agentica/actions/runs/123/job/456",
  "log_file": "gates-report/G6.log",
  "context": { "repository": "thallesdaniell/esteira-agentica", "commit": "…", "source_commit": "…", "deploy_commit": null, "pr": 3, "ref": "refs/pull/3/merge", "workflow": "pr", "run_id": 123, "run_attempt": 1, "image": null },
  "started_at": "2026-12-17T12:00:00.000Z",
  "finished_at": "2026-12-17T12:00:01.200Z",
  "duration_ms": 1200
}
```

## Arquivos auxiliares no artifact

- `<gate>.log`: comando, exit code, stdout e stderr de cada passo.
- `summary.md`: a tabela publicada no job summary e no comentário do PR.
- `gitleaks-git.json`, `gitleaks-dir.json` (redigidos), `sbom.spdx.json` (W1).
- No deploy: `analysisruns.json`, `rollout-final.yaml`.
- No teste `unsigned`: `unsigned.json` (resultado `blocked`/`fail`, branch descartável, commit não assinado, topo assinado,
  mensagem de erro do Argo CD, `limits` vivos no cluster) e `unsigned-application-status.yaml`.
- No cenário `incident`: `incident-ephemeral-key.asc` (pública da chave efêmera do teste).
- No G10 (artifact `gates-report-g10-a<run_attempt>`): `G10.json`, `g10-falha.json`, `g10-falha-4xx.json` (correção 7: a falta
  com `FAULT_STATUS=404`), `g10-falha-corpo.json` (correção 8: a falta com `FAULT_BODY=empty`, 200 com corpo fora
  do contrato) e `g10-sadia.json` (resultado de cada fase), `g10-analysisruns-falha.json`,
  `g10-analysisruns-falha-4xx.json`, `g10-analysisruns-falha-corpo.json`, `g10-analysisruns-sadia.json`,
  `g10-series-*.json` e `g10-rollout-final.yaml`. No `G10.json`, o campo `g10` traz `phases` (`fault`,
  `fault_4xx`, `fault_body`, `ok`), `fault_statuses`, `fault_bodies` e `contract` (correção 8: `file`, `sha256` e
  `routes` do `loadgen/contract.json` do pacote candidato, o contrato que o medidor aplicou) e `identity`
  (correção 9: `expected` {`commit`, `version`} vindo do CI, `status`, `errors` e `probes`, cada sonda com `name`
  (`candidata`, `outro-build`, `unknown`, `cluster-estavel`), `expect` (`pass`/`fail`) e `result` {`ok`, `verdict`
  `match`/`mismatch`/`invalid`, `errors`, `observed` {`commit`, `version`, `fields`}}; o corpo da resposta não é
  gravado). A mesma estrutura vai em `g10-identity.json`.
- No deploy (cenário `canary`, artifact `gates-report-deploy`): `identity.json` (correção 9), a sonda do pod do canary
  antes do passo de 100%, no formato de uma sonda acima.

## `promotion.json` (raiz de cada commit em `env/sandbox`)

Escrito pelo job promote ([`scripts/lib/promote.js`](../scripts/lib/promote.js), `promotionRecord`):

| Campo | Descrição |
|---|---|
| `source_commit` | commit da `main` aprovado em G1-G8 de onde `deploy/` foi copiado |
| `image`, `digest` | `ghcr.io/thallesdaniell/esteira-agentica@sha256:…` publicado pelo mesmo run |
| `gates` | status de cada gate (`G1`…`G8`, `W1`…`W3`) conferido antes de assinar |
| `run_id`, `run_url` | run do release que promoveu |
| `previous_deploy_commit` | promoção assinada anterior (a versão estável do canary) |
| `promoted_at` | ISO-8601 |
