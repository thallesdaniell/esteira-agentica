# Métricas DORA (sandbox)

> Gerado automaticamente por `scripts/dora.js` em 2026-12-27T04:25:31.764Z. Janela: últimos 30 dias.
> Fonte: GitHub Deployments do ambiente `sandbox` (um por deploy, status success/failure; rollback = failure)
> e runs do GitHub Actions. Não edite à mão.

| Métrica | Valor | Classe | Como é calculada |
|---|---|---|---|
| Frequência de deploy | 4.167/dia · 29.17/semana | elite | deploys com sucesso ÷ dias observados (9.12 dia(s): do primeiro deploy até agora, mín. 1, máx. 30) |
| Lead time para mudanças | 0.43 h (mediana de 23) | elite | primeiro commit do PR → deploy success |
| Taxa de falha em mudanças | 33.3% | média | (failure + rollback) ÷ total de deploys |
| Tempo de restauração (DORA) | 0.7 min (mediana de 16) | elite | início do deploy com falha → rollback concluído (`restored_at`, registrado pelo Argo Rollouts) |
| Tempo até a correção | 122.1 min (mediana de 18) | não classificado | início do deploy com falha → próximo deploy success |

Deploys na janela: 57 (success 38, failure 19, dos quais rollback 19 e inconsistentes 0).

Fora do cálculo (deploys de teste, `policy/data/dora-simulated.json`): 8741610561 (`70c85c6`, simulated (qa-attack)), 8713298428 (`285f4c3`, simulated (qa-attack)), 8704494282 (`9d66b49`, simulated (qa-attack)), 8698031920 (`cf3f732`, simulated (qa-attack)), 8689190894 (`1bad280`, simulated (qa-attack)), 8687992987 (`d91e2d5`, simulated (qa-attack)), 8687919239 (`d91e2d5`, simulated (qa-attack)), 8682259287 (`38c1e79`, simulated (qa-attack)), 8682194374 (`38c1e79`, simulated (qa-attack)), 8676562507 (`0fb2abd`, simulated (qa-attack)), 8676470297 (`0fb2abd`, simulated (qa-attack)), 8676342865 (`39a5298`, simulated (qa-attack)).
3 falha(s) sem `restored_at` (registradas antes da medição pelo Argo Rollouts, ou sem rollback confirmado) ficam fora do tempo de restauração.
Nenhum incidente aberto.

## Classificação

Faixas usadas (State of DevOps / DORA). A classe de cada métrica acima sai desta tabela:

| Métrica | elite | alta | média | baixa |
|---|---|---|---|---|
| Frequência de deploy | >= 1/dia | >= 1/semana | >= 1/mês | < 1/mês |
| Lead time para mudanças | < 1 dia | < 1 semana | < 1 mês | >= 1 mês |
| Taxa de falha em mudanças | <= 15% | <= 30% | <= 45% | > 45% |
| Tempo de restauração (DORA) | < 1 h | < 1 dia | < 1 semana | >= 1 semana |

O tempo até a correção é mostrado à parte e não entra na classificação: inclui o tempo de
escrever, revisar e promover a correção, não só o de devolver o serviço à versão estável.

## Deploys

| Início | Fim | Deployment | Commit | Desfecho | Restaurado em |
|---|---|---|---|---|---|
| 2026-12-27T04:21:42Z | 2026-12-27T04:24:12Z | 8874689453 | `fff761c` | success |  |
| 2026-12-27T03:45:33Z | 2026-12-27T03:46:12Z | 8874265036 | `0369d3f` | failure (rollback) | 2026-12-27T03:46:12.000Z |
| 2026-12-27T03:36:45Z | 2026-12-27T03:39:15Z | 8874166117 | `0369d3f` | success |  |
| 2026-12-27T03:03:53Z | 2026-12-27T03:06:23Z | 8873767621 | `95a5571` | success |  |
| 2026-12-27T02:28:26Z | 2026-12-27T02:30:58Z | 8873354025 | `2b72b74` | success |  |
| 2026-12-27T00:52:01Z | 2026-12-27T00:54:32Z | 8872179143 | `289ef6f` | success |  |
| 2026-12-27T00:30:41Z | 2026-12-27T00:33:12Z | 8871895894 | `e48c834` | success |  |
| 2026-12-26T23:53:27Z | 2026-12-26T23:53:28Z | 8871445274 | `77a445d` | success |  |
| 2026-12-22T14:44:47Z | 2026-12-22T14:45:27Z | 8761564003 | `cc00118` | failure (rollback) | 2026-12-22T14:45:27.000Z |
| 2026-12-22T14:38:41Z | 2026-12-22T14:41:20Z | 8761393779 | `cc00118` | success |  |
| 2026-12-22T10:37:25Z | 2026-12-22T10:40:00Z | 8755257055 | `93de08f` | success |  |
| 2026-12-21T23:21:18Z | 2026-12-21T23:22:01Z | 8742059215 | `e8c79bd` | failure (rollback) | 2026-12-21T23:22:00.000Z |
| 2026-12-21T23:15:24Z | 2026-12-21T23:18:03Z | 8741936046 | `e8c79bd` | success |  |
| 2026-12-21T03:10:03Z | 2026-12-21T03:10:43Z | 8716344572 | `14f2b9a` | failure (rollback) | 2026-12-21T03:10:42.000Z |
| 2026-12-21T03:04:05Z | 2026-12-21T03:06:48Z | 8716257393 | `14f2b9a` | success |  |
| 2026-12-21T01:53:23Z | 2026-12-21T01:56:03Z | 8715259151 | `ee69761` | success |  |
| 2026-12-21T01:09:31Z | 2026-12-21T01:27:41Z | 8714653247 | `8a4d22c` | failure (rollback) |  |
| 2026-12-20T23:46:20Z | 2026-12-20T23:47:01Z | 8713550292 | `edb0a6b` | failure (rollback) | 2026-12-20T23:47:00.000Z |
| 2026-12-20T23:41:09Z | 2026-12-20T23:43:44Z | 8713487342 | `edb0a6b` | success |  |
| 2026-12-20T23:04:51Z | 2026-12-20T23:05:33Z | 8713004020 | `95093be` | failure (rollback) | 2026-12-20T23:05:32.000Z |
| 2026-12-20T22:59:19Z | 2026-12-20T23:01:55Z | 8712928347 | `95093be` | success |  |
| 2026-12-20T22:35:47Z | 2026-12-20T22:38:28Z | 8712632688 | `4520a15` | success |  |
| 2026-12-20T21:33:23Z | 2026-12-20T21:34:05Z | 8711795103 | `94c3e25` | failure (rollback) | 2026-12-20T21:34:04.000Z |
| 2026-12-20T16:47:38Z | 2026-12-20T16:50:12Z | 8707923706 | `94c3e25` | success |  |
| 2026-12-20T09:28:42Z | 2026-12-20T09:29:22Z | 8702250629 | `f673db5` | failure (rollback) | 2026-12-20T09:29:22.000Z |
| 2026-12-20T09:22:49Z | 2026-12-20T09:25:29Z | 8702184176 | `f673db5` | success |  |
| 2026-12-20T09:00:32Z | 2026-12-20T09:03:08Z | 8701906633 | `482bac7` | success |  |
| 2026-12-20T03:24:29Z | 2026-12-20T03:25:10Z | 8698259447 | `f0f0db2` | failure (rollback) | 2026-12-20T03:25:09.000Z |
| 2026-12-20T03:18:49Z | 2026-12-20T03:21:27Z | 8698192282 | `f0f0db2` | success |  |
| 2026-12-20T02:19:05Z | 2026-12-20T02:19:44Z | 8697554838 | `208f412` | failure (rollback) | 2026-12-20T02:19:44.000Z |
| 2026-12-20T02:12:26Z | 2026-12-20T02:15:01Z | 8697476916 | `208f412` | success |  |
| 2026-12-20T01:51:18Z | 2026-12-20T01:53:55Z | 8697249897 | `8f39b69` | success |  |
| 2026-12-19T15:33:17Z | 2026-12-19T15:33:57Z | 8689468943 | `8664fda` | failure (rollback) | 2026-12-19T15:33:56.000Z |
| 2026-12-19T15:27:34Z | 2026-12-19T15:30:06Z | 8689392438 | `8664fda` | success |  |
| 2026-12-19T14:54:15Z | 2026-12-19T14:54:54Z | 8688925369 | `dddb1d6` | failure (rollback) | 2026-12-19T14:54:53.000Z |
| 2026-12-19T14:48:53Z | 2026-12-19T14:51:28Z | 8688859031 | `dddb1d6` | success |  |
| 2026-12-19T13:54:35Z | 2026-12-19T13:55:16Z | 8688169159 | `3225127` | failure (rollback) | 2026-12-19T13:55:15.000Z |
| 2026-12-19T13:48:44Z | 2026-12-19T13:51:20Z | 8688099640 | `3225127` | success |  |
| 2026-12-19T12:02:30Z | 2026-12-19T12:05:06Z | 8686649028 | `36929ae` | success |  |
| 2026-12-19T06:04:19Z | 2026-12-19T06:04:58Z | 8682476777 | `1163284` | failure (rollback) | 2026-12-19T06:04:58.000Z |
| 2026-12-19T05:58:35Z | 2026-12-19T06:01:05Z | 8682409062 | `1163284` | success |  |
| 2026-12-19T03:36:37Z | 2026-12-19T03:39:12Z | 8680777368 | `2eb3141` | success |  |
| 2026-12-19T03:23:49Z | 2026-12-19T03:23:50Z | 8680624279 | `b639c33` | success |  |
| 2026-12-18T22:46:04Z | 2026-12-18T22:48:44Z | 8676694951 | `bd1b821` | success |  |
| 2026-12-18T21:52:44Z | 2026-12-18T21:55:18Z | 8675685233 | `adce2c2` | success |  |
| 2026-12-18T18:48:29Z | 2026-12-18T18:51:03Z | 8671864458 | `f9ef9b6` | success |  |
| 2026-12-18T16:56:29Z | 2026-12-18T16:57:10Z | 8669237446 | `8f2d7ed` | failure (rollback) | 2026-12-18T16:57:10.000Z |
| 2026-12-18T16:46:58Z | 2026-12-18T16:49:37Z | 8669014904 | `8f2d7ed` | success |  |
| 2026-12-18T11:01:23Z | 2026-12-18T11:02:04Z | 8660984322 | `5afd4fa` | failure (rollback) | 2026-12-18T11:02:03.000Z |
| 2026-12-18T10:51:51Z | 2026-12-18T10:54:32Z | 8660790031 | `5afd4fa` | success |  |
| 2026-12-18T10:38:29Z | 2026-12-18T10:38:29Z | 8660497707 | `4cdbd8c` | success |  |
| 2026-12-18T09:45:42Z | 2026-12-18T09:46:27Z | 8659358494 | `7da0beb` | failure (rollback) |  |
| 2026-12-18T09:40:10Z | 2026-12-18T09:42:44Z | 8659245410 | `7da0beb` | success |  |
| 2026-12-18T01:57:45Z | 2026-12-18T02:00:16Z | 8651361608 | `d296548` | success |  |
| 2026-12-18T01:49:20Z | 2026-12-18T01:50:01Z | 8651228361 | `167fcb9` | failure (rollback) |  |
| 2026-12-18T01:43:43Z | 2026-12-18T01:46:17Z | 8651136518 | `167fcb9` | success |  |
| 2026-12-18T01:33:54Z | 2026-12-18T01:33:55Z | 8650978435 | `578eb6f` | success |  |

## Pipeline (GitHub Actions)

| Workflow | Runs na janela | Sucesso | Mediana de duração |
|---|---|---|---|
| dora | 33 | 33 | 0.7 min |
| e2e-cluster | 57 | 49 | 3.2 min |
| loadgen-image | 15 | 10 | 0.5 min |
| perimeter-guard | 24 | 15 | 0.2 min |
| pr | 62 | 42 | 0.9 min |
| release | 60 | 46 | 13.2 min |
